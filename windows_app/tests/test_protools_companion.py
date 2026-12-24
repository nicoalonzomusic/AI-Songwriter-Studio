"""Automated tests for Pro Tools 2021 Companion Bridge, Live Loopback DSP Listener,
AAX Plugin Scanner, Session Folder Watcher, and strict audio-storage privacy defaults."""

from __future__ import annotations

import json
import math
import tempfile
import unittest
from pathlib import Path

from app.config import AppPaths
from app.live_dsp_listener import LiveDspListener, analyze_stereo_buffer, format_dsp_metrics_for_ai
from app.protools_bridge import (
    ProToolsBridge,
    parse_protools_session_info_full,
    scan_aax_plugins,
)
from app.voice_library import VoiceLibraryManager

SAMPLE_SESSION_INFO_TXT = """SESSION NAME:\tDark Knight
SAMPLE RATE:\t48000.000000
BIT DEPTH:\t24-bit

P L U G - I N S  L I S T I N G
MANUFACTURER\tPLUG-IN NAME
FabFilter\tPro-Q 3
Universal Audio\tUAD 1176LN Rev E

T R A C K  L I S T I N G
TRACK NAME:\tLead Vocal (Lead Vocal.01)
FORMAT:\tmono
TRACK TYPE:\taudio
INPUT:\tApollo In 1
OUTPUT:\tVox Bus (Stereo)
SEND A:\tPlate Verb Bus
PLUG-INS:\tAuto-Tune Pro, FabFilter Pro-Q 3, UAD 1176LN Rev E
CHANNEL\tEVENT\tCLIP NAME\tSTART TIME\tEND TIME\tDURATION
1\t1\tLeadVox_Chorus_01\t0:12.000\t0:24.000\t0:12.000

TRACK NAME:\tMain Instrumental
FORMAT:\tstereo
TRACK TYPE:\taudio
OUTPUT:\tMix Bus (Stereo)

M A R K E R S  L I S T I N G
#\tLOCATION\tTIME REFERENCE\tUNITS\tNAME
1\t0:12.000\t576000\tSamples\tHook 1
2\t0:48.000\t2304000\tSamples\tVerse 2
"""


class TestProToolsCompanionAndDsp(unittest.TestCase):
    def test_live_dsp_listener_metrics_and_session_isolation(self) -> None:
        sr = 48000
        n = sr  # 1 second stereo
        # Stereo correlated 1 kHz sine @ 0.5 peak
        left_mono = [0.5 * math.sin(2.0 * math.pi * 1000.0 * i / sr) for i in range(n)]
        right_mono = list(left_mono)
        snap_mono = analyze_stereo_buffer((left_mono, right_mono), sample_rate=sr, source="wasapi_loopback")
        self.assertGreater(snap_mono["integratedLufs"], -20.0)
        self.assertLess(snap_mono["integratedLufs"], -2.0)
        self.assertAlmostEqual(snap_mono["truePeakDbtp"], -6.0, delta=0.5)
        self.assertGreater(snap_mono["crestFactorDb"], 2.0)
        self.assertAlmostEqual(snap_mono["phaseCorrelation"], 1.0, delta=0.02)
        self.assertLess(snap_mono["stereoWidth"], 0.05)
        self.assertEqual(len(snap_mono["bands"]), 7)
        for band_key in ("sub", "bass", "lowMid", "mid", "presence", "brilliance", "air"):
            self.assertIn(band_key, snap_mono["bands"])
        self.assertGreater(snap_mono["bands"]["mid"]["pct"], 30.0)

        # Out-of-phase stereo -> correlation near -1.0
        right_inv = [-x for x in left_mono]
        snap_inv = analyze_stereo_buffer((left_mono, right_inv), sample_rate=sr, source="apollo_virtual")
        self.assertLess(snap_inv["phaseCorrelation"], -0.95)
        self.assertGreater(snap_inv["stereoWidth"], 1.0)
        self.assertTrue(any("Phase correlation negative" in w for w in snap_inv["warnings"]))

        # Session isolation check
        listener = LiveDspListener(sample_rate=sr)
        listener.ingest_stereo_samples("sess_a", (left_mono, right_mono))
        listener.ingest_stereo_samples("sess_b", (left_mono, right_inv))
        self.assertGreater(listener.get_latest("sess_a")["phaseCorrelation"], 0.9)
        self.assertLess(listener.get_latest("sess_b")["phaseCorrelation"], -0.9)
        self.assertIsNone(listener.get_latest("sess_never_seen"))

        formatted = format_dsp_metrics_for_ai(listener.get_latest("sess_a"))
        self.assertIn("LUFS", formatted)
        self.assertIn("TruePeak=", formatted)
        self.assertIn("7-BAND SPECTRUM:", formatted)

    def test_protools_session_info_aax_scanner_and_watcher_isolation(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "SongwriterAI"
            paths = AppPaths.from_root(root)
            paths.ensure_managed_dirs()

            # Mock AAX folder with bundles and files
            aax_dir = Path(tmp) / "AvidPlugins"
            (aax_dir / "FabFilter Pro-Q 3.aaxplugin").mkdir(parents=True)
            (aax_dir / "UAD 1176LN Rev E.aaxplugin").mkdir(parents=True)
            (aax_dir / "Valhalla VintageVerb.aaxplugin").write_bytes(b"stub")

            scanned = scan_aax_plugins(aax_dir)
            self.assertTrue(scanned["exists"])
            self.assertEqual(scanned["count"], 3)
            names = [p["name"] for p in scanned["plugins"]]
            self.assertIn("FabFilter Pro-Q 3", names)
            self.assertIn("Valhalla VintageVerb", names)

            parsed = parse_protools_session_info_full(SAMPLE_SESSION_INFO_TXT)
            self.assertEqual(parsed["sessionName"], "Dark Knight")
            self.assertEqual(parsed["trackCount"], 2)
            self.assertIn("Vox Bus (Stereo)", parsed["routingBuses"])
            self.assertIn("Plate Verb Bus", parsed["routingBuses"])
            self.assertEqual(len(parsed["memoryLocations"]), 2)
            self.assertGreaterEqual(len(parsed["detectedAaxPlugins"]), 3)

            # Session A watcher + mock whisper transcription
            sess_a = Path(tmp) / "Sessions" / "DarkKnight"
            sess_b = Path(tmp) / "Sessions" / "OtherTrack"
            (sess_a / "Pro Tools").mkdir(parents=True)
            (sess_a / "Audio Files").mkdir(parents=True)
            (sess_b / "AI Data").mkdir(parents=True)
            (sess_a / "Pro Tools" / "SessionInfo.txt").write_text(SAMPLE_SESSION_INFO_TXT, encoding="utf-8")
            (sess_a / "Audio Files" / "LeadVox_Chorus_01.wav").write_bytes(b"RIFFfake")

            bridge = ProToolsBridge(
                paths,
                aax_plugin_dir=aax_dir,
                transcribe_fn=lambda fpath, _sid: f"Mock vocal lyrics from {fpath.name}",
            )
            changes = bridge.poll_session_folder_once("sess_a", sess_a)
            self.assertTrue(changes["sessionInfoUpdated"])
            self.assertIn("LeadVox_Chorus_01.wav", changes["newTranscripts"])

            # Verify strict per-session isolation
            ctx_a = bridge.build_ai_context_block("sess_a", session_dir=sess_a)
            ctx_b = bridge.build_ai_context_block("sess_b", session_dir=sess_b)
            self.assertIn("Dark Knight", ctx_a)
            self.assertIn("Mock vocal lyrics from LeadVox_Chorus_01.wav", ctx_a)
            self.assertIn("INSTALLED AAX PLUGINS (3)", ctx_a)
            self.assertNotIn("Dark Knight", ctx_b)
            self.assertNotIn("Mock vocal lyrics", ctx_b)

            # Persisted inside Session A AI Data/protools_context.json only
            self.assertTrue((sess_a / "AI Data" / "protools_context.json").is_file())
            self.assertFalse((sess_b / "AI Data" / "protools_context.json").exists())

    def test_voice_auto_speak_default_and_audio_storage_privacy(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            paths = AppPaths.from_root(Path(tmp) / "SongwriterAI")
            paths.ensure_managed_dirs()
            lib = VoiceLibraryManager(paths)
            defaults = lib.get_settings()
            self.assertTrue(defaults["autoSpeakReplies"])
            self.assertFalse(defaults["saveVoiceAudioFiles"])

            updated = lib.update_settings({"autoSpeakReplies": False, "saveVoiceAudioFiles": True})
            self.assertFalse(updated["autoSpeakReplies"])
            self.assertTrue(updated["saveVoiceAudioFiles"])

    def test_windows_static_header_controls_and_magic_wand(self) -> None:
        static_dir = Path(__file__).resolve().parent.parent / "app" / "static"
        html = (static_dir / "index.html").read_text(encoding="utf-8")
        setup_idx = html.find('id="btnToggleSetup"')
        lyrics_idx = html.find('data-tab="studio"')
        studio_idx = html.find('data-tab="daw"')
        ai_idx = html.find('data-tab="ai"')
        pt_idx = html.find('id="btnLaunchProTools"')
        self.assertGreater(setup_idx, 0)
        self.assertLess(setup_idx, lyrics_idx)
        self.assertLess(lyrics_idx, studio_idx)
        self.assertLess(studio_idx, ai_idx)
        self.assertLess(ai_idx, pt_idx)
        self.assertIn('/assets/magic_wand_icon.svg', html)
        self.assertIn('width="24" height="24"', html)
        self.assertIn('id="chkSaveVoiceAudioFiles"', html)
        self.assertIn("/protools_companion.js", html)
        self.assertTrue((static_dir / "assets" / "magic_wand_icon.svg").is_file())
        self.assertTrue((static_dir / "assets" / "protools_icon.svg").is_file())

        comp_js = (static_dir / "protools_companion.js").read_text(encoding="utf-8")
        self.assertIn("ptBtnMin", comp_js)
        self.assertIn("ptBtnClose", comp_js)
        self.assertIn("ptBtnTemp", comp_js)
        self.assertIn("magic-wand-fab", comp_js)
        self.assertIn("songwriter_companion_header_order", comp_js)
        self.assertIn("/assets/magic_wand_icon.svg", comp_js)
        self.assertIn('width="24" height="24"', comp_js)
        self.assertIn(">AI Workspace</button>", comp_js)
        self.assertIn("pt-comp-hdr-btn", comp_js)
        self.assertIn("songwriter_companion_avatar_media_v1", comp_js)
        self.assertIn("SongwriterCompanionAvatars", comp_js)
        self.assertIn("{ passive: false }", comp_js)
        self.assertIn("overflow:visible;padding:2px 4px;", comp_js)
        self.assertIn("rgba(113,113,122,0.7)", comp_js)
        self.assertIn("#161820", comp_js)
        self.assertNotIn("1px solid #38bdf8", comp_js)
        self.assertLess(comp_js.find('id="ptBtnMin"'), comp_js.find('id="ptBtnClose"'))

        ai_js = (static_dir / "ai_workspace.js").read_text(encoding="utf-8")
        self.assertIn("ai-msg-avatar", ai_js)
        self.assertIn("SongwriterCompanionAvatars", ai_js)
        self.assertIn("songwriter:companion-avatars-updated", ai_js)

        css_txt = (static_dir / "styles.css").read_text(encoding="utf-8")
        self.assertIn(".pt-comp-hdr-btn:hover", css_txt)
        self.assertIn(".ai-msg-avatar", css_txt)


if __name__ == "__main__":
    unittest.main()
