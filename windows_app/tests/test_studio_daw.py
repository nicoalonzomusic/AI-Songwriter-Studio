import hashlib
import json
import math
from pathlib import Path
import shutil
import struct
import tempfile
import threading
import unittest
import urllib.error
import urllib.request

from app.config import AppPaths
from app.daw_engine import (
    ALLOWED_BIT_DEPTHS,
    ALLOWED_SAMPLE_RATES,
    CaptureRecorder,
    DawEngine,
    DawError,
    LazyPcmPeakCache,
    MAX_AUDIO_TRACKS,
    MAX_AUX_TRACKS,
    MAX_MASTER_TRACKS,
    apply_micro_fade,
    build_daw_ai_messages,
    default_buses,
    evaluate_track_signal_flow,
    detect_bus_cycle,
    inspect_audio_file_channels,
    write_wav_pcm,
)
from app.diagnostics import collect_diagnostics
from app.ptx_importer import AAX_NOTICE, parse_export_info_text, parse_ptx_binary
from app.server import create_server
from app.project_store import ProjectStore
from app.vst_editor_worker import run_worker


def _make_sine(sr: int, duration_sec: float, freq_hz: float = 440.0, amp: float = 0.5) -> list[float]:
    n = int(round(sr * duration_sec))
    return [amp * math.sin(2.0 * math.pi * freq_hz * i / float(sr)) for i in range(n)]


class StudioDawEngineTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.paths = AppPaths.from_root(self.root)
        self.paths.ensure_managed_dirs()
        shutil.copytree(Path(__file__).resolve().parents[1] / "app" / "static", self.paths.static_dir, dirs_exist_ok=True)
        self.store = ProjectStore(self.paths)
        self.proj = self.store.create_project("Studio DAW Test Song")
        self.pid = self.proj["id"]
        self.daw = DawEngine(self.paths)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_track_capacity_limits_and_unlimited_buses(self) -> None:
        sess = self.daw.default_session(self.pid)
        audio_needed = MAX_AUDIO_TRACKS - sum(1 for t in sess["tracks"] if t["type"] == "audio")
        aux_needed = MAX_AUX_TRACKS - sum(1 for t in sess["tracks"] if t["type"] == "aux")
        master_needed = MAX_MASTER_TRACKS - sum(1 for t in sess["tracks"] if t["type"] == "master")

        self.daw.add_tracks(self.pid, track_type="audio", channel_format="mono", count=audio_needed, project_store=self.store)
        self.daw.add_tracks(self.pid, track_type="aux", channel_format="stereo", count=aux_needed, project_store=self.store)
        self.daw.add_tracks(self.pid, track_type="master", channel_format="stereo", count=master_needed, project_store=self.store)

        with self.assertRaises(DawError):
            self.daw.add_tracks(self.pid, track_type="audio", count=1, project_store=self.store)
        with self.assertRaises(DawError):
            self.daw.add_tracks(self.pid, track_type="aux", count=1, project_store=self.store)
        with self.assertRaises(DawError):
            self.daw.add_tracks(self.pid, track_type="master", count=1, project_store=self.store)

        # Verify unlimited custom buses save cleanly
        loaded = self.daw.load_session(self.pid, project_store=self.store)
        for i in range(1, 200):
            loaded["buses"].append({"id": f"bus-extra-{i}", "name": f"Extra Bus {i}", "width": "stereo"})
        saved = self.daw.save_session(self.pid, loaded)
        self.assertGreaterEqual(len(saved["buses"]), 200)

    def test_original_instrumental_untouched_hash_after_edits_and_bounce(self) -> None:
        inst_path = self.paths.projects_dir / self.pid / "beat_original.wav"
        samples = _make_sine(48000, 0.4, 220.0, 0.4)
        write_wav_pcm(inst_path, [samples, samples], 48000, bit_depth=24)
        before_sha = hashlib.sha256(inst_path.read_bytes()).hexdigest()

        sess = self.daw.load_session(self.pid, project_store=self.store)
        trk0 = sess["tracks"][0]
        trk0["clips"].append({
            "id": "clip-orig",
            "name": "Beat",
            "fileRelPath": f"abs:{inst_path.resolve()}",
            "startSec": 0.0,
            "durationSec": 0.25,
            "trimStartSec": 0.05,
            "gainDb": -3.0,
            "fadeInSec": 0.02,
            "fadeOutSec": 0.02,
            "muted": False,
        })
        self.daw.save_session(self.pid, sess)
        res = self.daw.bounce_to_disk(self.pid, output_filename="TestMix.wav", bit_depth=24, project_store=self.store)
        self.assertTrue(res["ok"])
        after_sha = hashlib.sha256(inst_path.read_bytes()).hexdigest()
        self.assertEqual(before_sha, after_sha)

    def test_mono_vs_stereo_and_mono_to_stereo_insert_switching_and_reversion(self) -> None:
        mono_wav = self.root / "vox_mono.wav"
        st_wav = self.root / "beat_st.wav"
        s1 = _make_sine(48000, 0.25, 330.0, 0.35)
        write_wav_pcm(mono_wav, [s1], 48000, bit_depth=24)
        write_wav_pcm(st_wav, [s1, s1], 48000, bit_depth=24)

        self.assertEqual(inspect_audio_file_channels(mono_wav)["channelFormat"], "mono")
        self.assertEqual(inspect_audio_file_channels(st_wav)["channelFormat"], "stereo")

        trk = {
            "id": "trk-vox",
            "type": "audio",
            "channelFormat": "mono",
            "inserts": [
                {"pluginId": "builtin:eq3", "name": "EQ3", "format": "mono", "bypassed": False},
                {"pluginId": "builtin:dverb", "name": "D-Verb", "format": "mono-to-stereo", "bypassed": False},
            ] + [None] * 8,
        }
        flow = evaluate_track_signal_flow(trk)
        self.assertEqual(flow["baseFormat"], "mono")
        self.assertEqual(flow["effectiveFormat"], "stereo")
        self.assertTrue(flow["isMonoToStereo"])
        self.assertEqual(flow["switchSlotLabel"], "B")

        # Bypass slot B -> cleanly reverts to Mono
        trk["inserts"][1]["bypassed"] = True
        reverted = evaluate_track_signal_flow(trk)
        self.assertEqual(reverted["effectiveFormat"], "mono")
        self.assertFalse(reverted["isMonoToStereo"])
        self.assertIsNone(reverted["switchSlotLabel"])

        # Remove slot B completely -> cleanly Mono
        trk["inserts"][1] = None
        removed = evaluate_track_signal_flow(trk)
        self.assertEqual(removed["effectiveFormat"], "mono")
        self.assertFalse(removed["isMonoToStereo"])

    def test_bus_to_aux_chain_bounce_24_and_32f_and_cycle_blocker(self) -> None:
        vox_wav = self.root / "lead_vox.wav"
        write_wav_pcm(vox_wav, [_make_sine(48000, 0.3, 520.0, 0.45)], 48000, bit_depth=24)

        sess = self.daw.default_session(self.pid)
        buses = list(sess["buses"])
        buses.append({"id": "bus-verb", "name": "Reverb Bus", "width": "stereo"})
        buses.append({"id": "bus-mixbus", "name": "MixBus", "width": "stereo"})

        # Audio -> Bus1 -> Aux1 -> Bus2 -> Aux2 -> Master -> Master Insert
        audio_trk = {
            "id": "trk-a1",
            "name": "Lead Vox",
            "type": "audio",
            "channelFormat": "mono",
            "volumeDb": 0.0,
            "pan": 0.0,
            "outputBusId": "bus-verb",
            "inserts": [{"pluginId": "builtin:eq3", "name": "EQ3", "format": "mono", "bypassed": False}] + [None] * 9,
            "sends": [None] * 10,
            "clips": [{
                "id": "c1",
                "name": "Vox",
                "fileRelPath": f"abs:{vox_wav.resolve()}",
                "startSec": 0.0,
                "durationSec": 0.28,
                "trimStartSec": 0.0,
                "gainDb": 0.0,
                "fadeInSec": 0.005,
                "fadeOutSec": 0.005,
                "muted": False,
            }],
        }
        aux1 = {
            "id": "trk-aux1",
            "name": "Verb Aux",
            "type": "aux",
            "channelFormat": "stereo",
            "inputBusId": "bus-verb",
            "outputBusId": "bus-mixbus",
            "volumeDb": 0.0,
            "pan": 0.0,
            "inserts": [{"pluginId": "builtin:dverb", "name": "D-Verb", "format": "stereo", "bypassed": False}] + [None] * 9,
            "sends": [None] * 10,
            "clips": [],
        }
        aux2 = {
            "id": "trk-aux2",
            "name": "MixBus Aux",
            "type": "aux",
            "channelFormat": "stereo",
            "inputBusId": "bus-mixbus",
            "outputBusId": "master",
            "volumeDb": -1.0,
            "pan": 0.0,
            "inserts": [{"pluginId": "builtin:dyn3", "name": "Dyn3", "format": "stereo", "bypassed": False}] + [None] * 9,
            "sends": [None] * 10,
            "clips": [],
        }
        master = {
            "id": "trk-m",
            "name": "Master Fader",
            "type": "master",
            "channelFormat": "stereo",
            "volumeDb": -0.5,
            "inserts": [{"pluginId": "builtin:maxim", "name": "Maxim", "format": "stereo", "bypassed": False}] + [None] * 9,
            "sends": [],
            "clips": [],
        }
        sess["buses"] = buses
        sess["tracks"] = [audio_trk, aux1, aux2, master]
        self.daw.save_session(self.pid, sess)

        b24 = self.daw.bounce_to_disk(self.pid, output_filename="Chain24.wav", bit_depth=24, export_stems=True, dry_stems=True, project_store=self.store)
        self.assertEqual(b24["bitDepth"], 24)
        self.assertGreater(b24["peakLinear"], 0.01)
        self.assertEqual(len(b24["stemsExported"]), 1)
        info24 = inspect_audio_file_channels(Path(b24["filePath"]))
        self.assertEqual(info24["bitDepth"], 24)
        self.assertEqual(info24["channelFormat"], "stereo")

        b32 = self.daw.bounce_to_disk(self.pid, output_filename="Chain32f.wav", bit_depth=32, project_store=self.store)
        self.assertEqual(b32["bitDepth"], 32)
        raw_header = Path(b32["filePath"]).read_bytes()[:24]
        self.assertEqual(struct.unpack("<H", raw_header[20:22])[0], 3)  # IEEE Float format tag

        # Inject feedback cycle Aux2 -> bus-verb (where Aux1 feeds bus-mixbus feeding Aux2) -> must block!
        aux2["outputBusId"] = "bus-verb"
        cyc = detect_bus_cycle(sess["tracks"], buses)
        self.assertTrue(cyc["hasCycle"])
        with self.assertRaises(DawError):
            self.daw.save_session(self.pid, sess)

    def test_peak_cache_raw_pcm_lru_and_micro_fade(self) -> None:
        wav_path = self.root / "pcm_test.wav"
        sine = _make_sine(48000, 0.2, 1000.0, 0.6)
        write_wav_pcm(wav_path, [sine], 48000, bit_depth=24)

        cache = LazyPcmPeakCache(max_entries=2)
        # Zoomed down to ~10ms -> ~480 samples < max_points(2400) -> exact raw PCM mode
        win = cache.get_sample_window(wav_path, start_sec=0.05, duration_sec=0.01, max_points=2400)
        self.assertEqual(win["mode"], "raw_pcm")
        self.assertEqual(win["channels"], 1)
        self.assertGreater(len(win["samples"][0]), 400)

        # Bounded LRU eviction check
        wav2 = self.root / "w2.wav"
        wav3 = self.root / "w3.wav"
        write_wav_pcm(wav2, [sine], 48000, bit_depth=16)
        write_wav_pcm(wav3, [sine], 48000, bit_depth=16)
        cache.get_peaks(wav_path)
        cache.get_peaks(wav2)
        cache.get_peaks(wav3)
        self.assertLessEqual(len(cache._peaks), 2)

        # 3ms micro-fade start/end click smoothing
        dc = [1.0] * 1000
        faded = apply_micro_fade(dc, 48000, fade_ms=3.0)
        self.assertLess(faded[0], 0.05)
        self.assertLess(faded[-1], 0.05)
        self.assertAlmostEqual(faded[500], 1.0, places=5)

    def test_capture_recorder_peak_clip_xruns_and_discard(self) -> None:
        rec = CaptureRecorder(self.root / "recordings")
        rec.start("lead_take.wav", sample_rate=48000, channels=1, bit_depth=24, simulate_silent_if_no_device=True)
        rec.push_test_frames([[0.25, 1.05, -0.4, 0.1]], simulated_xruns=2)
        st = rec.status()
        self.assertTrue(st["clipped"])
        self.assertGreaterEqual(st["peakLinear"], 1.0)
        self.assertEqual(st["xruns"], 2)
        rec.clear_clip()
        self.assertFalse(rec.status()["clipped"])
        saved = rec.stop(discard=False)
        self.assertFalse(saved["recording"])
        self.assertTrue(Path(saved["outputPath"]).is_file())

        # Discard take leaves no new kept file
        rec2 = CaptureRecorder(self.root / "recordings")
        rec2.start("scratch_take.wav", sample_rate=48000, channels=1, bit_depth=32, simulate_silent_if_no_device=True)
        rec2.push_test_frames([[0.1, 0.2, 0.3]])
        disc = rec2.stop(discard=True)
        self.assertFalse(disc["recording"])
        self.assertFalse(Path(disc["outputPath"]).exists())

    def test_ptx_importer_vst_worker_and_native_import(self) -> None:
        audio_dir = self.root / "Audio Files"
        audio_dir.mkdir(parents=True, exist_ok=True)
        clip_wav = audio_dir / "Hook_Lead.wav"
        write_wav_pcm(clip_wav, [_make_sine(48000, 0.2, 440.0, 0.4)], 48000, bit_depth=24)

        txt_export = (
            "SESSION NAME:\tLate Night Hook\n"
            "SAMPLE RATE:\t48000\n"
            "BIT DEPTH:\t24-bit\n"
            "T R A C K  L I S T I N G\n"
            "TRACK NAME:\tHook Lead\n"
            "FORMAT:\tMono\n"
            "PLUG-INS:\tFabFilter Pro-Q 3, Waves CLA-76\n"
            "1\t1\tHook_Lead\t0:00.000\t0:00.200\t0:00.200\n"
            "M A R K E R S  L I S T I N G\n"
            "1\t0:04.000\tChorus\n"
        )
        parsed_txt = parse_export_info_text(txt_export, audio_files_dir=audio_dir)
        self.assertTrue(parsed_txt["ok"])
        self.assertEqual(parsed_txt["sessionName"], "Late Night Hook")
        self.assertEqual(len(parsed_txt["tracks"]), 1)
        self.assertEqual(len(parsed_txt["memoryLocations"]), 1)
        self.assertGreaterEqual(len(parsed_txt["detectedAaxPlugins"]), 2)
        self.assertEqual(parsed_txt["aaxNotice"], AAX_NOTICE)

        fake_ptx = b"\x030010111100101011" + struct.pack("<I", 48000) + b"\x00Lead Vocal\x00Beat.st\x00Auto-Tune Pro\x00Hook_Lead.wav\x00"
        parsed_bin = parse_ptx_binary(fake_ptx, filename="Hook.ptx", audio_files_dir=audio_dir)
        self.assertTrue(parsed_bin["ok"])
        self.assertEqual(parsed_bin["sourceFormat"], "ptx_binary")
        self.assertTrue(any("auto-tune" in a["pluginName"].lower() for a in parsed_bin["detectedAaxPlugins"]))

        # VST worker rejects missing plugin cleanly without crashing
        vst_res = run_worker(str(self.root / "Missing.vst3"), headless_test=True)
        self.assertFalse(vst_res["ok"])

        # Native session import preserves rawStateB64
        proj2 = self.store.create_project("Destination Song")
        s1 = self.daw.default_session(self.pid)
        s1["tracks"][0]["inserts"][9] = {
            "pluginId": "vst3:C:/Plugins/Dummy.vst3",
            "name": "Dummy",
            "format": "stereo",
            "bypassed": False,
            "rawStateB64": "AQIDBA==",
        }
        self.daw.save_session(self.pid, s1)
        imp = self.daw.import_native_session_items(proj2["id"], self.pid, project_store=self.store)
        self.assertGreaterEqual(imp["importedTracks"], 1)
        dst_s = self.daw.load_session(proj2["id"], project_store=self.store)
        self.assertTrue(any(
            t.get("inserts", [None] * 10)[9] and t["inserts"][9].get("rawStateB64") == "AQIDBA=="
            for t in dst_s["tracks"]
        ))

    def test_live_http_endpoints_diagnostics_and_ai_messages(self) -> None:
        server, _ctx = create_server(self.paths, host="127.0.0.1", port=0)
        port = server.server_address[1]
        th = threading.Thread(target=server.serve_forever, daemon=True)
        th.start()
        try:
            def get_json(p: str):
                with urllib.request.urlopen(f"http://127.0.0.1:{port}{p}") as r:
                    return r.status, json.loads(r.read().decode("utf-8"))

            def post_json(p: str, payload: dict):
                req = urllib.request.Request(
                    f"http://127.0.0.1:{port}{p}",
                    data=json.dumps(payload).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(req) as r:
                    return r.status, json.loads(r.read().decode("utf-8"))

            st, plugs = get_json("/api/daw/plugins")
            self.assertEqual(st, 200)
            self.assertGreaterEqual(len(plugs["plugins"]), 5)

            st, sys_u = get_json(f"/api/daw/system-usage?projectId={self.pid}")
            self.assertEqual(st, 200)
            self.assertIn("ramUsedMb", sys_u)

            st, sess = get_json(f"/api/daw/projects/{self.pid}/session")
            self.assertEqual(st, 200)
            self.assertIn("tracks", sess)

            st, added = post_json(f"/api/daw/projects/{self.pid}/tracks", {"type": "audio", "channelFormat": "mono", "count": 2})
            self.assertIn(st, (200, 201))
            self.assertGreaterEqual(len(added["session"]["tracks"]), len(sess["tracks"]) + 2)

            # Verify static DAW frontend assets serve cleanly and Lyrics Studio projects endpoint still works
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/daw.js") as r:
                self.assertEqual(r.status, 200)
                self.assertIn(b"SongwriterDaw", r.read())
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/daw.css") as r:
                self.assertEqual(r.status, 200)
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/daw_shortcuts.js") as r:
                self.assertEqual(r.status, 200)
            st, projs = get_json("/api/projects")
            self.assertEqual(st, 200)
            self.assertTrue(any(p["id"] == self.pid for p in projs["projects"]))

            # AI prompt builder includes Mono->Stereo & Lyrics context
            msgs = build_daw_ai_messages(
                prompt="Check vocal chain",
                session=sess,
                lyrics_text="[Verse]\nLate night studio lights",
                song_title="Midnight",
                bpm="128",
                musical_key="Am",
            )
            self.assertEqual(len(msgs), 2)
            self.assertIn("Late night studio lights", msgs[1]["content"])

            # Diagnostics checks honest HP OMEN offline acceptance NOT RUN status
            diag = collect_diagnostics(self.paths)
            hw_items = [c for c in diag["components"] if "Hardware & PTX Acceptance" in c["name"]]
            self.assertEqual(len(hw_items), 1)
            self.assertEqual(hw_items[0]["status"], "Offline acceptance not yet tested")

            # MIDI devices endpoint (returns real mido/onnxruntime flags, never fake ports)
            st, midi_devs = get_json("/api/daw/midi-devices")
            self.assertEqual(st, 200)
            self.assertIn("inputs", midi_devs)
            self.assertIn("onnxruntimeInstalled", midi_devs)
        finally:
            server.shutdown()
            server.server_close()

        # Verify SETUP.bat & requirements.txt include pedalboard, sounddevice, soundfile, numpy, onnxruntime, mido, python-rtmidi
        win_dir = Path(__file__).resolve().parents[1]
        req_text = (win_dir / "requirements.txt").read_text(encoding="utf-8")
        for pkg in ("pedalboard", "sounddevice", "soundfile", "numpy", "onnxruntime", "mido", "python-rtmidi"):
            self.assertIn(pkg, req_text)
        setup_text = (win_dir / "SETUP.bat").read_text(encoding="utf-8")
        self.assertIn("requirements.txt", setup_text)
        self.assertIn("PIP_CACHE_DIR", setup_text)

    def test_audio_to_midi_audiosuite_and_midi_track_bounce(self) -> None:
        melody_wav = self.paths.projects_dir / self.pid / "vox_melody.wav"
        # Synthesize A4 (440 Hz) followed by E5 (659.25 Hz)
        s1 = _make_sine(48000, 0.16, 440.0, 0.5)
        s2 = _make_sine(48000, 0.16, 659.25, 0.5)
        write_wav_pcm(melody_wav, [s1 + s2], 48000, bit_depth=24)
        before_sha = hashlib.sha256(melody_wav.read_bytes()).hexdigest()

        a2m = self.daw.convert_audio_to_midi(self.pid, f"abs:{melody_wav.resolve()}", bpm=120.0, project_store=self.store)
        self.assertTrue(a2m["ok"])
        self.assertTrue(a2m["sourceUntouched"])
        pitches = [n["pitch"] for n in a2m["notes"]]
        self.assertTrue(any(abs(p - 69) <= 1 for p in pitches), f"Expected ~A4(69), got {pitches}")
        self.assertTrue(any(abs(p - 76) <= 1 for p in pitches), f"Expected ~E5(76), got {pitches}")

        # AudioSuite normalize writes a separate WAV and leaves original byte-identical
        as_res = self.daw.apply_audiosuite(
            self.pid, f"abs:{melody_wav.resolve()}", operation="normalize", target_peak_db=-1.0, project_store=self.store
        )
        self.assertTrue(as_res["ok"])
        self.assertTrue(as_res["fileRelPath"].startswith("daw_recordings/as_normalize_"))
        self.assertEqual(before_sha, hashlib.sha256(melody_wav.read_bytes()).hexdigest())

        # Instrument track + Audio track bounce uses 64-bit internal summing
        sess = self.daw.add_tracks(self.pid, track_type="instrument", count=1, base_name="SynthLead", project_store=self.store)
        inst_trk = [t for t in sess["tracks"] if t["type"] == "instrument"][0]
        inst_trk["clips"].append({
            "id": "midi-1",
            "name": "Converted MIDI",
            "kind": "midi",
            "startSec": 0.0,
            "durationSec": 0.4,
            "offsetSec": 0.0,
            "gainDb": 0.0,
            "muted": False,
            "midiNotes": a2m["notes"],
        })
        self.daw.save_session(self.pid, sess)
        b_res = self.daw.bounce_to_disk(self.pid, output_filename="MidiSynth64.wav", bit_depth=24, project_store=self.store)
        self.assertEqual(b_res["internalSumming"], "float64")
        self.assertGreater(b_res["peakLinear"], 0.01)


if __name__ == "__main__":
    unittest.main()
