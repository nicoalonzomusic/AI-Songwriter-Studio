"""Automated unit & integration tests for offline STT, smart mic detection
(Apollo Twin USB priority + hot-plug), and real-time 7-category session context
& adaptive session memory with strict per-session isolation.
"""
from __future__ import annotations

import json
import sys
import tempfile
import threading
import types
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from unittest import mock

from app.audio_input_manager import AudioInputManager, rank_audio_inputs
from app.config import AppPaths
from app.server import create_server
from app.session_context_engine import SessionContextEngine
from app.session_manager import SessionFolderManager
from app.transcription_engine import (
    TranscriptionEngine,
    build_session_initial_prompt,
    format_lrc,
    format_srt,
)


def _http_json(method: str, url: str, payload: dict | None = None) -> tuple[int, dict]:
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers = {"Content-Type": "application/json"} if payload is not None else {}
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as err:
        raw = err.read().decode("utf-8", errors="replace")
        try:
            body = json.loads(raw)
        except Exception:
            body = {"raw": raw}
        return err.code, body


def _make_fake_wav_bytes() -> bytes:
    # Minimal valid RIFF/WAVE header with silence samples
    import struct

    sr = 16000
    n = 1600
    data = b"\x00\x00" * n
    fmt = struct.pack("<HHIIHH", 1, 1, sr, sr * 2, 2, 16)
    return b"RIFF" + struct.pack("<I", 36 + len(data)) + b"WAVEfmt " + struct.pack("<I", 16) + fmt + b"data" + struct.pack("<I", len(data)) + data


class TestSmartAudioInputManager(unittest.TestCase):
    def test_apollo_twin_usb_ranked_first_above_all_others(self) -> None:
        raw = [
            {"id": "virt", "name": "VB-Audio Virtual Cable Output", "maxInputChannels": 2},
            {"id": "builtin", "name": "Realtek HD Audio Microphone Array", "maxInputChannels": 2},
            {"id": "usb", "name": "Shure MV7 USB Microphone", "maxInputChannels": 1},
            {"id": "focusrite", "name": "Focusrite Scarlett 2i2 USB", "maxInputChannels": 2},
            {"id": "apollo", "name": "Universal Audio Apollo Twin USB", "maxInputChannels": 2},
        ]
        ranked = rank_audio_inputs(raw)
        self.assertEqual(ranked[0]["id"], "apollo")
        self.assertTrue(ranked[0]["isApollo"])
        self.assertEqual(ranked[1]["id"], "focusrite")
        self.assertEqual(ranked[2]["id"], "usb")
        self.assertEqual(ranked[3]["id"], "builtin")
        self.assertEqual(ranked[4]["id"], "virt")
        self.assertIn("Input 1", ranked[0]["channels"])
        self.assertIn("Input 2", ranked[0]["channels"])

    def test_hot_plug_promotes_apollo_and_channel_selection_persists(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            paths = AppPaths.from_root(Path(tmp))
            paths.ensure_managed_dirs()
            connected: list[dict] = [
                {"id": "builtin", "name": "Realtek Internal Mic", "maxInputChannels": 2},
                {"id": "usb", "name": "Blue Yeti USB Mic", "maxInputChannels": 1},
            ]
            mgr = AudioInputManager(paths, device_provider=lambda: list(connected))
            snap1 = mgr.refresh_devices()
            self.assertEqual(snap1["activeDevice"]["id"], "usb")

            # Hot-plug Apollo Twin USB
            connected.append({"id": "apollo", "name": "Apollo Twin USB", "maxInputChannels": 2})
            snap2 = mgr.refresh_devices()
            self.assertEqual(snap2["activeDevice"]["id"], "apollo")
            self.assertIsNotNone(snap2["hotplug"])
            self.assertIn("apollo", snap2["hotplug"]["added"])

            # Select mono Input 2
            res = mgr.select_device(channel="Input 2")
            self.assertTrue(res["ok"])
            self.assertEqual(res["selectedChannel"], "Input 2")

            # Reload from disk confirms persistence
            mgr2 = AudioInputManager(paths, device_provider=lambda: list(connected))
            snap3 = mgr2.refresh_devices()
            self.assertEqual(snap3["selectedChannel"], "Input 2")


class TestTranscriptionEngine(unittest.TestCase):
    def _create_fake_ct2_model(self, paths: AppPaths, folder_name: str = "faster-whisper-large-v3-turbo-int8") -> Path:
        model_dir = paths.models_dir / "stt" / folder_name
        model_dir.mkdir(parents=True, exist_ok=True)
        (model_dir / "model.bin").write_bytes(b"FAKE_CT2_MODEL")
        (model_dir / "config.json").write_text("{}", encoding="utf-8")
        return model_dir

    def test_hot_swap_discovery_finds_ct2_and_whisper_cpp_models(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            paths = AppPaths.from_root(Path(tmp))
            paths.ensure_managed_dirs()
            self._create_fake_ct2_model(paths, "faster-whisper-large-v3-turbo-int8")
            ggml_path = paths.models_dir / "stt" / "ggml-large-v3-turbo.bin"
            ggml_path.parent.mkdir(parents=True, exist_ok=True)
            ggml_path.write_bytes(b"FAKE_GGML")
            gguf_path = paths.models_dir / "stt" / "future-stt-v4.gguf"
            gguf_path.write_bytes(b"FAKE_GGUF")

            eng = TranscriptionEngine(paths)
            models = eng.discover_models()
            names = {m.name for m in models}
            self.assertIn("faster-whisper-large-v3-turbo-int8", names)
            self.assertIn("ggml-large-v3-turbo.bin", names)
            self.assertIn("future-stt-v4.gguf", names)
            # CTranslate2 large-v3-turbo should be prioritized active by default
            active = eng.get_active_model()
            self.assertIsNotNone(active)
            self.assertEqual(active.engine, "faster-whisper")

    def test_faster_whisper_cuda_fallback_vad_vocab_and_session_save(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            paths = AppPaths.from_root(Path(tmp))
            paths.ensure_managed_dirs()
            self._create_fake_ct2_model(paths)
            sessions = SessionFolderManager(paths)
            entry = sessions.create_folder_session("sess_mid", "MidnightCity", str(Path(tmp) / "sessions"))
            sid = entry["id"]

            captured_calls: dict = {"init_devices": [], "transcribe_kwargs": None}

            class _FakeWord:
                def __init__(self, word: str, start: float, end: float, prob: float = 0.98) -> None:
                    self.word = word
                    self.start = start
                    self.end = end
                    self.probability = prob

            class _FakeSeg:
                def __init__(self, start: float, end: float, text: str) -> None:
                    self.start = start
                    self.end = end
                    self.text = text
                    self.words = [_FakeWord(w, start, end) for w in text.split()]

            class _FakeInfo:
                language = "en"
                language_probability = 0.99
                duration = 4.2

            class _FakeWhisperModel:
                def __init__(self, model_path: str, device: str = "cpu", compute_type: str = "int8") -> None:
                    captured_calls["init_devices"].append((device, compute_type))
                    if device == "cuda":
                        raise RuntimeError("CUDA out of memory")

                def transcribe(self, audio_path: str, **kwargs):
                    captured_calls["transcribe_kwargs"] = kwargs
                    return [_FakeSeg(0.0, 2.1, "Neon lights down Apollo Avenue")], _FakeInfo()

            fake_mod = types.ModuleType("faster_whisper")
            fake_mod.WhisperModel = _FakeWhisperModel  # type: ignore[attr-defined]

            eng = TranscriptionEngine(paths, sessions=sessions)
            with mock.patch.dict(sys.modules, {"faster_whisper": fake_mod}), mock.patch(
                "app.transcription_engine._detect_cuda_available", return_value=True
            ):
                res = eng.transcribe_bytes(
                    _make_fake_wav_bytes(),
                    filename="hook_take.wav",
                    project={
                        "title": "Midnight City",
                        "brief": {"subject": "late night drive"},
                        "sheets": [{"lyricsText": "Neon lights down Apollo Avenue"}],
                    },
                    lyricists=[{"name": "J. Vance"}],
                    dictation_refinement=False,
                    session_id=sid,
                    save_to_session=True,
                )

            self.assertTrue(res["ok"])
            self.assertIn("Neon lights down Apollo Avenue", res["text"])
            # Verified CUDA attempted first, then fell back cleanly to CPU int8
            self.assertEqual(captured_calls["init_devices"][0], ("cuda", "int8"))
            self.assertEqual(captured_calls["init_devices"][1], ("cpu", "int8"))
            self.assertEqual(res["device"], "cpu")
            # Verified VAD + word timestamps + session vocabulary prompt
            tk = captured_calls["transcribe_kwargs"]
            self.assertTrue(tk["vad_filter"])
            self.assertTrue(tk["word_timestamps"])
            self.assertIn("Midnight City", tk["initial_prompt"])
            self.assertIn("J. Vance", tk["initial_prompt"])
            # Verified .txt/.lrc/.srt saved strictly inside <SessionDir>/Text/
            saved = res["savedFiles"]
            self.assertEqual(len(saved), 3)
            session_dir = Path(entry["folderPath"])
            for rel in saved:
                self.assertTrue((session_dir / rel).is_file())
            self.assertIn("[00:00.00]Neon lights down Apollo Avenue", res["lrc"])
            self.assertIn("00:00:00,000 --> 00:00:02,100", res["srt"])

    def test_formatters_and_vocab_prompt(self) -> None:
        segs = [{"start": 1.5, "end": 3.25, "text": "Line one"}]
        self.assertIn("[00:01.50]Line one", format_lrc(segs, title="Test"))
        self.assertIn("00:00:01,500 --> 00:00:03,250", format_srt(segs))
        prompt = build_session_initial_prompt(
            project={"title": "Echoes", "sheets": [{"lyricsText": "Starlight boulevard shimmer"}]},
            lyricists=[{"name": "Nova"}],
        )
        self.assertIn("Echoes", prompt)
        self.assertIn("Nova", prompt)
        self.assertIn("Starlight", prompt)


class TestSessionContextAndMemoryIsolation(unittest.TestCase):
    def test_captures_all_7_categories_and_isolates_sessions(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            paths = AppPaths.from_root(Path(tmp))
            paths.ensure_managed_dirs()
            sessions = SessionFolderManager(paths)
            s_a = sessions.create_folder_session("sess_alpha", "SessionAlpha", str(Path(tmp) / "sessions"))
            s_b = sessions.create_folder_session("sess_beta", "SessionBeta", str(Path(tmp) / "sessions"))
            sid_a, sid_b = s_a["id"], s_b["id"]

            # Seed an image inside SessionAlpha/Images only
            img_dir_a = Path(s_a["folderPath"]) / "Images"
            img_dir_a.mkdir(parents=True, exist_ok=True)
            (img_dir_a / "ai_cover_alpha.png").write_bytes(b"PNG_ALPHA")

            ctx_eng = SessionContextEngine(sessions)
            ctx_a = ctx_eng.build_and_save_context(
                sid_a,
                project={
                    "title": "Alpha Anthem",
                    "activeSheetNumber": 2,
                    "brief": {"subject": "late night city drive", "bpm": "140", "key": "F#m"},
                    "sheets": [
                        {"sheetNumber": 1, "title": "Draft 1", "lyricsText": "Sheet one alpha line"},
                        {"sheetNumber": 2, "title": "Main", "lyricsText": "Cruising midnight lights in alpha"},
                        {"sheetNumber": 3, "title": "Alt", "lyricsText": "Sheet three alt hook"},
                    ],
                    "instrumental": {"filename": "alpha_beat.wav", "bpm": 140, "musicalKey": "F#m"},
                    "audioReferences": [{"name": "ref_vox.wav", "transcript": "Alpha ref transcript words"}],
                },
                daw_session={
                    "bpm": 140,
                    "musicalKey": "F#m",
                    "tracks": [
                        {
                            "id": "t1",
                            "name": "Lead Vox",
                            "type": "audio",
                            "clips": [{"name": "take1.wav", "startSec": 0, "durationSec": 4.0}],
                            "inserts": [{"pluginName": "EQ3 7-Band", "bypassed": False}],
                            "sends": [{"target": "Bus 1", "levelDb": -6}],
                        }
                    ],
                },
                lyricists=[{"name": "GhostA", "personality": "dark gritty"}],
                available_plugins=["EQ3 7-Band", "Dyn3 Compressor", "D-Verb"],
                studio_bots=[{"name": "MixCoach", "description": "Vocal chain advisor"}],
                ai_threads=[{"id": "th1", "title": "Hook ideas", "messages": [{"role": "user", "content": "Make it darker"}]}],
                ai_workspace_state={"activeModelMode": "expert", "activeBotName": "MixCoach"},
            )
            cats = ctx_a["categories"]
            self.assertEqual(len(cats["lyricsSheets"]), 3)
            self.assertEqual(cats["setupAndLyricists"]["lyricists"][0]["name"], "GhostA")
            self.assertEqual(cats["mainInstrumental"]["filename"], "alpha_beat.wav")
            self.assertIn("Alpha ref transcript", json.dumps(cats["audioFilesAndReferences"]))
            self.assertTrue(len(cats["images"]["createdOrEdited"]) >= 1)
            self.assertIn("EQ3 7-Band", cats["studioDaw"]["usedPlugins"])
            self.assertIn("D-Verb", cats["studioDaw"]["availableUnusedPlugins"])
            self.assertEqual(cats["aiWorkspaceAndBots"]["studioBots"][0]["name"], "MixCoach")

            # Update adaptive memory for SessionAlpha
            ctx_eng.update_memory_after_turn(
                sid_a,
                user_message="I love this dark gritty melodic vibe with reverb on Apollo Twin USB",
                assistant_text="Kept the moody melodic hook and added spatial vocal reverb.",
                temporary_chat=False,
            )
            # Temporary chat must NOT persist into session_memory.json
            mem_before = ctx_eng.load_memory(sid_a)
            ctx_eng.update_memory_after_turn(
                sid_a,
                user_message="I hate heartbreak party cheesy lines",
                assistant_text="Temp reply",
                temporary_chat=True,
            )
            mem_after = ctx_eng.load_memory(sid_a)
            self.assertEqual(mem_before["turnCount"], mem_after["turnCount"])
            self.assertEqual(mem_before["rejectedEdits"], mem_after["rejectedEdits"])

            # Verify strict ZERO leakage into SessionBeta
            block_a = ctx_eng.build_prompt_context_block(sid_a)
            block_b = ctx_eng.build_prompt_context_block(sid_b)
            self.assertIn("Alpha Anthem", block_a)
            self.assertIn("Apollo Twin USB", block_a)
            self.assertNotIn("Alpha Anthem", block_b)
            self.assertNotIn("GhostA", block_b)
            self.assertNotIn("ai_cover_alpha.png", block_b)
            self.assertNotIn("Apollo Twin USB", block_b)


class TestLiveHttpEndpoints(unittest.TestCase):
    def test_stt_mic_and_context_endpoints(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            paths = AppPaths.from_root(Path(tmp))
            paths.ensure_managed_dirs()
            server, _ctx = create_server(paths, host="127.0.0.1", port=0)
            port = server.server_address[1]
            t = threading.Thread(target=server.serve_forever, daemon=True)
            t.start()
            base = f"http://127.0.0.1:{port}"
            try:
                status, body = _http_json(
                    "POST",
                    f"{base}/api/sessions/create",
                    {"sessionName": "HttpSttSession", "saveRoot": str(Path(tmp) / "sessions")},
                )
                self.assertEqual(status, 201)
                sid = body["entry"]["id"]

                status, stt = _http_json("GET", f"{base}/api/stt/status")
                self.assertEqual(status, 200)
                self.assertIn("availableModels", stt)

                status, inputs = _http_json("GET", f"{base}/api/audio-inputs")
                self.assertEqual(status, 200)
                self.assertIn("devices", inputs)

                status, sel = _http_json("POST", f"{base}/api/audio-inputs/select", {"channel": "Input 2", "autoMode": True})
                self.assertEqual(status, 200)
                self.assertEqual(sel["selectedChannel"], "Input 2")

                status, saved = _http_json(
                    "POST",
                    f"{base}/api/stt/save-transcript",
                    {
                        "sessionId": sid,
                        "filename": "hook_take",
                        "text": "Testing one two",
                        "lrc": "[00:00.00]Testing one two\n",
                        "srt": "1\n00:00:00,000 --> 00:00:01,800\nTesting one two\n",
                    },
                )
                self.assertEqual(status, 200)
                self.assertTrue(saved["ok"])
                self.assertEqual(len(saved["savedFiles"]), 3)

                status, synced = _http_json(
                    "POST",
                    f"{base}/api/ai/sessions/{sid}/context/sync",
                    {
                        "project": {"title": "HTTP Song", "sheets": [{"sheetNumber": 1, "lyricsText": "HTTP lyrics"}]},
                        "availablePlugins": ["EQ3 7-Band", "D-Verb"],
                    },
                )
                self.assertEqual(status, 200)
                self.assertTrue(synced["ok"])

                status, ctx_out = _http_json("GET", f"{base}/api/ai/sessions/{sid}/context")
                self.assertEqual(status, 200)
                self.assertEqual(ctx_out["context"]["categories"]["setupAndLyricists"]["songTitle"], "HTTP Song")

                status, mem_out = _http_json("GET", f"{base}/api/ai/sessions/{sid}/memory")
                self.assertEqual(status, 200)
                self.assertEqual(mem_out["memory"]["sessionId"], sid)
            finally:
                server.shutdown()
                server.server_close()

    def test_voice_call_mode_prompt_and_selected_voice(self) -> None:
        from app.ai_router import build_ai_workspace_messages

        msgs = build_ai_workspace_messages(
            user_message="Tell me straight up what needs work on this verse",
            history=[],
            session_snapshot_text="Song Title: Midnight",
            slots_info={"slots": {"llm": {}, "stt": {}, "tts": {}, "image": {}, "music": {}}},
            voice_personality="Raw honest late-night producer",
            voice_id="kokoro_am_fenrir",
            voice_call_mode=True,
        )
        sys_prompt = msgs[0]["content"]
        self.assertIn("LIVE PHONE-CALL VOICE MODE ACTIVE", sys_prompt)
        self.assertIn("kokoro_am_fenrir", sys_prompt)
        self.assertIn("Raw honest late-night producer", sys_prompt)
        self.assertIn("Midnight", sys_prompt)


if __name__ == "__main__":
    unittest.main()
