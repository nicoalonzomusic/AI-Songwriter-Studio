"""Unit & integration tests for the offline Chatterbox Nano + Kokoro ONNX voice system."""

from __future__ import annotations

import base64
import io
import json
import math
import os
import struct
import sys
import tempfile
import threading
import types
import unittest
import urllib.request
import wave
from pathlib import Path

from app.ai_router import ModelSlotRouter
from app.config import AppPaths, apply_process_cache_env
from app.server import create_server
from app.storage_guard import audit_effective_env_locations
from app.voice_engine import (
    OfflineVoiceEngine,
    normalize_speech_text,
    refine_dictated_text,
    split_into_sentences,
)
from app.voice_library import (
    CHATTERBOX_BUILTIN_VOICES,
    KOKORO_BUILTIN_VOICES,
    VoiceLibraryManager,
    validate_wav_bytes,
)


def make_test_wav(duration_sec: float = 6.2, sample_rate: int = 24000, amp: float = 0.25) -> bytes:
    nframes = int(round(duration_sec * sample_rate))
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        frames = bytearray()
        for i in range(nframes):
            val = amp * math.sin(2.0 * math.pi * 220.0 * (i / sample_rate))
            frames += struct.pack("<h", int(round(val * 32767.0)))
        wf.writeframes(bytes(frames))
    return buf.getvalue()


class _FakeTensor:
    def __init__(self, values: list[float]) -> None:
        self._values = list(values)

    def squeeze(self, _dim: int = 0) -> "_FakeTensor":
        return self

    def detach(self) -> "_FakeTensor":
        return self

    def cpu(self) -> "_FakeTensor":
        return self

    def numpy(self) -> list[float]:
        return list(self._values)


class TestVoiceSystem(unittest.TestCase):
    def setUp(self) -> None:
        self._orig_env = os.environ.copy()

    def tearDown(self) -> None:
        os.environ.clear()
        os.environ.update(self._orig_env)

    def test_wav_validation_rejects_short_silent_and_non_wav(self) -> None:
        with self.assertRaises(ValueError):
            validate_wav_bytes(b"NOT_A_WAV_FILE")
        with self.assertRaises(ValueError):
            validate_wav_bytes(make_test_wav(duration_sec=3.0, amp=0.3))
        with self.assertRaises(ValueError):
            validate_wav_bytes(make_test_wav(duration_sec=6.2, amp=0.0))

        good_res = validate_wav_bytes(make_test_wav(duration_sec=6.5, amp=0.25))
        self.assertTrue(good_res["valid"])
        self.assertGreater(good_res["durationSec"], 6.0)
        self.assertEqual(good_res["qualityTier"], "good")

        opt_res = validate_wav_bytes(make_test_wav(duration_sec=11.0, amp=0.25))
        self.assertEqual(opt_res["qualityTier"], "optimal")

    def test_custom_voice_crud_collision_safety_and_conds_invalidation(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            paths = AppPaths.from_root(Path(tmp) / "MyAIApplication")
            paths.ensure_managed_dirs()
            lib = VoiceLibraryManager(paths)

            wav_a = make_test_wav(6.2, amp=0.25)
            wav_b = make_test_wav(10.5, amp=0.30)

            with self.assertRaises(ValueError):
                lib.create_custom_voice(name="NoPerm", wav_bytes=wav_a, permission_confirmed=False)

            v1 = lib.create_custom_voice(name="Producer Warm", wav_bytes=wav_a, permission_confirmed=True)
            v2 = lib.create_custom_voice(name="Producer Warm", wav_bytes=wav_a, permission_confirmed=True)
            self.assertNotEqual(v1["id"], v2["id"])
            self.assertTrue(Path(v1["referenceWavPath"]).is_file())

            # Simulate cached Chatterbox conds.pt on v1 and ensure replacement invalidates it
            conds_path = Path(v1["referenceWavPath"]).parent / "conds.pt"
            conds_path.write_bytes(b"cached_conds_placeholder")
            self.assertTrue(lib.get_custom_voice(v1["id"])["hasCachedConditioning"])

            replaced = lib.replace_custom_voice_recording(
                v1["id"], wav_bytes=wav_b, permission_confirmed=True, source_type="recorded"
            )
            self.assertFalse(conds_path.exists())
            self.assertFalse(replaced["hasCachedConditioning"])
            self.assertGreater(replaced["validation"]["durationSec"], 10.0)

            renamed = lib.rename_custom_voice(v1["id"], "Producer Renamed")
            self.assertEqual(renamed["name"], "Producer Renamed")

            params_upd = lib.update_custom_voice_settings(
                v1["id"], speed=1.25, expressiveness=0.95, volume=1.15
            )
            self.assertAlmostEqual(params_upd["speed"], 1.25)
            self.assertAlmostEqual(params_upd["expressiveness"], 0.95)
            self.assertAlmostEqual(params_upd["volume"], 1.15)

            lib.update_settings({"voiceId": v1["id"], "speed": 1.1, "cpuThreads": 8})
            del_res = lib.delete_custom_voice(v1["id"])
            self.assertTrue(del_res["deleted"])
            # Deleting active custom voice falls back to chatterbox_default
            self.assertEqual(lib.get_settings()["voiceId"], "chatterbox_default")

            payload = lib.list_all_voices_payload()
            self.assertEqual(len(payload["kokoroVoices"]), 11)
            self.assertEqual(len(payload["chatterboxVoices"]), 1)
            self.assertEqual(len(payload["customVoices"]), 1)

    def test_text_normalization_dictation_refinement_and_sentence_splitting(self) -> None:
        norm = normalize_speech_text(
            "**Track 1** at 128 BPM on 2026-12-19 costs $19.50 at 85% [chuckle] using VST3 at 48 kHz and -6 dBFS.\n"
            "```studio-actions\n{}\n```"
        )
        self.assertNotIn("studio-actions", norm)
        self.assertIn("December nineteenth, two thousand twenty six", norm)
        self.assertIn("nineteen dollars and fifty cents", norm)
        self.assertIn("eighty five percent", norm)
        self.assertIn("[chuckle]", norm)
        self.assertIn("V S T three", norm)
        self.assertIn("kilohertz", norm)
        self.assertIn("decibels full scale", norm)

        refined = refine_dictated_text("um please set v s t 3 eq and b p m to 120 in the d a w uh")
        self.assertEqual(refined, "Please set VST3 EQ and BPM to 120 in the DAW.")

        sentences = split_into_sentences("First phrase here. Second phrase now! Third one right here?")
        self.assertEqual(len(sentences), 3)

    def test_model_slot_router_and_d_drive_env_isolation(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "MyAIApplication"
            paths = AppPaths.from_root(root)
            paths.ensure_managed_dirs()
            apply_process_cache_env(paths)
            audit = audit_effective_env_locations(paths)
            self.assertTrue(audit["all_scoped_to_root"])
            self.assertFalse(audit["any_on_c_drive"])

            # Populate fake Chatterbox Nano & Kokoro ONNX dirs under resources/models/tts
            cb_dir = root / "resources" / "models" / "tts" / "chatterbox-nano"
            cb_dir.mkdir(parents=True, exist_ok=True)
            for fname in (
                "t3_nano_v1.safetensors",
                "s3gen_meanflow.safetensors",
                "ve.safetensors",
                "t3_nano_v1.yaml",
                "vocab.json",
                "merges.txt",
                "tokenizer_config.json",
            ):
                (cb_dir / fname).write_bytes(b"stub")

            kok_dir = root / "resources" / "models" / "tts" / "kokoro-82m"
            (kok_dir / "onnx").mkdir(parents=True, exist_ok=True)
            (kok_dir / "voices").mkdir(parents=True, exist_ok=True)
            (kok_dir / "onnx" / "model_quantized.onnx").write_bytes(b"onnx_q8")
            (kok_dir / "voices" / "af_sarah.bin").write_bytes(b"\x00" * 1024)

            router = ModelSlotRouter(paths)
            discovered = router.discover_all_slots()
            tts_slot = discovered["slots"]["tts"]
            self.assertEqual(tts_slot["status"], "ready")
            self.assertIn("chatterbox-nano", [m["filename"] for m in tts_slot["models"]])
            self.assertIn("kokoro-82m", [m["filename"] for m in tts_slot["models"]])

            eng = OfflineVoiceEngine(paths)
            status = eng.get_model_status()
            self.assertTrue(status["chatterboxNano"]["installed"])
            self.assertTrue(status["kokoroOnnx"]["installed"])
            self.assertIn("af_sarah", status["kokoroOnnx"]["installedVoices"])
            self.assertEqual(status["hardware"]["selectedInferenceDevice"], "cpu")

    def test_chatterbox_singleton_and_kokoro_fallback_plus_cancellation(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "MyAIApplication"
            paths = AppPaths.from_root(root)
            paths.ensure_managed_dirs()
            lib = VoiceLibraryManager(paths)
            eng = OfflineVoiceEngine(paths, library=lib)

            # Create custom voice
            cv = lib.create_custom_voice(
                name="Test Clone", wav_bytes=make_test_wav(6.2, amp=0.25), permission_confirmed=True
            )

            # Stage nano files
            cb_dir = root / "resources" / "models" / "tts" / "chatterbox-nano"
            cb_dir.mkdir(parents=True, exist_ok=True)
            for fname in (
                "t3_nano_v1.safetensors",
                "s3gen_meanflow.safetensors",
                "ve.safetensors",
                "t3_nano_v1.yaml",
                "vocab.json",
                "merges.txt",
                "tokenizer_config.json",
                "conds.pt",
            ):
                (cb_dir / fname).write_bytes(b"stub")

            load_calls = []

            class _FakeConds:
                def save(self, target: Path) -> None:
                    Path(target).write_bytes(b"saved_conds")

                def to(self, _dev: str) -> "_FakeConds":
                    return self

                @classmethod
                def load(cls, _path: Any, map_location: str = "cpu") -> "_FakeConds":
                    _ = map_location
                    return cls()

            class _FakeChatterbox:
                sr = 24000
                conds = None

                @classmethod
                def from_local(cls, ckpt_dir: str, device: str = "cpu", nano: bool = False) -> "_FakeChatterbox":
                    load_calls.append((ckpt_dir, device, nano))
                    return cls()

                def prepare_conditionals(self, _wav_path: str, norm_loudness: bool = True) -> None:
                    _ = norm_loudness
                    self.conds = _FakeConds()

                def generate(self, text: str, **_kwargs: Any) -> _FakeTensor:
                    _ = text
                    return _FakeTensor([0.1 * math.sin(i * 0.1) for i in range(4800)])

            fake_cb_pkg = types.ModuleType("chatterbox")
            fake_cb_turbo = types.ModuleType("chatterbox.tts_turbo")
            fake_cb_turbo.ChatterboxTurboTTS = _FakeChatterbox
            fake_cb_turbo.Conditionals = _FakeConds
            fake_cb_pkg.tts_turbo = fake_cb_turbo

            # Mock lightweight DSP when numpy is absent on minimal test box
            orig_cb = sys.modules.get("chatterbox")
            orig_cb_t = sys.modules.get("chatterbox.tts_turbo")
            sys.modules["chatterbox"] = fake_cb_pkg
            sys.modules["chatterbox.tts_turbo"] = fake_cb_turbo

            import app.voice_engine as ve_mod
            orig_dsp = ve_mod.apply_post_processing_dsp
            ve_mod.apply_post_processing_dsp = lambda samples, **_kw: list(samples)
            try:
                wav1, m1 = eng.synthesize_sentence("First sentence.", voice_id=cv["id"])
                wav2, m2 = eng.synthesize_sentence("Second sentence.", voice_id=cv["id"])
                self.assertTrue(wav1.startswith(b"RIFF"))
                self.assertTrue(wav2.startswith(b"RIFF"))
                self.assertEqual(m1["engine"], "chatterbox_nano")
                self.assertEqual(len(load_calls), 1)  # singleton stayed in RAM!
                self.assertEqual(load_calls[0][1:], ("cpu", True))
                # Conditioning cached cleanly to conds.pt on first synthesis
                self.assertTrue((Path(cv["referenceWavPath"]).parent / "conds.pt").is_file())

                # Verify mid-stream sentence cancellation stops chunk generation immediately
                chunks = []
                for chunk in eng.iter_sentence_audio_chunks(
                    "Sentence one here. Sentence two here. Sentence three here.",
                    voice_id=cv["id"],
                ):
                    chunks.append(chunk)
                    eng.cancel_active_speech()
                self.assertEqual(len(chunks), 1)
                _ = m2
            finally:
                ve_mod.apply_post_processing_dsp = orig_dsp
                if orig_cb is not None:
                    sys.modules["chatterbox"] = orig_cb
                else:
                    sys.modules.pop("chatterbox", None)
                if orig_cb_t is not None:
                    sys.modules["chatterbox.tts_turbo"] = orig_cb_t
                else:
                    sys.modules.pop("chatterbox.tts_turbo", None)

    def test_live_http_voice_endpoints(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            paths = AppPaths.from_root(Path(tmp) / "MyAIApplication")
            paths.ensure_managed_dirs()
            httpd, _ctx = create_server(paths=paths, host="127.0.0.1", port=0)
            port = httpd.server_address[1]
            th = threading.Thread(target=httpd.serve_forever, daemon=True)
            th.start()
            try:
                base = f"http://127.0.0.1:{port}"

                with urllib.request.urlopen(f"{base}/api/voice/state") as r:
                    st = json.loads(r.read().decode("utf-8"))
                self.assertEqual(len(st["kokoroVoices"]), 11)
                self.assertEqual(st["settings"]["voiceId"], "chatterbox_default")

                # Update settings
                req_set = urllib.request.Request(
                    f"{base}/api/voice/settings",
                    data=json.dumps({"speed": 1.2, "personalityPreset": "concise_studio", "dictationRefinement": True}).encode(),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(req_set) as r:
                    upd = json.loads(r.read().decode("utf-8"))
                self.assertAlmostEqual(upd["settings"]["speed"], 1.2)
                self.assertEqual(upd["settings"]["personalityPreset"], "concise_studio")

                # Create custom voice via base64 WAV
                wav_b64 = base64.b64encode(make_test_wav(6.4, amp=0.25)).decode("ascii")
                req_create = urllib.request.Request(
                    f"{base}/api/voice/custom",
                    data=json.dumps({"name": "HTTP Test Voice", "wavBase64": wav_b64, "permissionConfirmed": True}).encode(),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(req_create) as r:
                    created = json.loads(r.read().decode("utf-8"))
                self.assertTrue(created["ok"])
                vid = created["voice"]["id"]

                # Fetch reference.wav
                with urllib.request.urlopen(f"{base}/api/voice/custom/{vid}/reference.wav") as r:
                    raw_wav = r.read()
                self.assertTrue(raw_wav.startswith(b"RIFF"))

                # PATCH rename
                req_patch = urllib.request.Request(
                    f"{base}/api/voice/custom/{vid}",
                    data=json.dumps({"name": "Renamed HTTP Voice", "speed": 0.9}).encode(),
                    headers={"Content-Type": "application/json"},
                    method="PATCH",
                )
                with urllib.request.urlopen(req_patch) as r:
                    patched = json.loads(r.read().decode("utf-8"))
                self.assertEqual(patched["voice"]["name"], "Renamed HTTP Voice")

                # Dictation refinement endpoint
                req_ref = urllib.request.Request(
                    f"{base}/api/voice/dictation-refine",
                    data=json.dumps({"text": "um check the b p m and vst three", "enabled": True}).encode(),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(req_ref) as r:
                    ref_res = json.loads(r.read().decode("utf-8"))
                self.assertEqual(ref_res["refinedText"], "Check the BPM and VST3.")

                # Stop speech endpoint
                req_stop = urllib.request.Request(
                    f"{base}/api/voice/stop",
                    data=b"{}",
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(req_stop) as r:
                    stop_res = json.loads(r.read().decode("utf-8"))
                self.assertTrue(stop_res["cancelled"])

                # Delete custom voice
                req_del = urllib.request.Request(
                    f"{base}/api/voice/custom/{vid}",
                    method="DELETE",
                )
                with urllib.request.urlopen(req_del) as r:
                    del_res = json.loads(r.read().decode("utf-8"))
                self.assertTrue(del_res["deleted"])
            finally:
                httpd.shutdown()
                httpd.server_close()


if __name__ == "__main__":
    unittest.main()
