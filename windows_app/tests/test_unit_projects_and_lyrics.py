import json
import tempfile
import unittest
from pathlib import Path

from app.config import AppPaths, DEFAULT_MODEL_FILENAME, MAX_AUDIO_UPLOAD_BYTES, apply_process_cache_env
from app.diagnostics import collect_diagnostics, format_text_report
from app.project_store import ProjectError, ProjectStore, validate_audio_bytes


def make_minimal_wav() -> bytes:
    return (
        b"RIFF"
        + (36).to_bytes(4, "little")
        + b"WAVEfmt "
        + (16).to_bytes(4, "little")
        + (1).to_bytes(2, "little")
        + (1).to_bytes(2, "little")
        + (44100).to_bytes(4, "little")
        + (88200).to_bytes(4, "little")
        + (2).to_bytes(2, "little")
        + (16).to_bytes(2, "little")
        + b"data"
        + (0).to_bytes(4, "little")
    )


class TestProjectsAndLyrics(unittest.TestCase):
    def test_create_save_reopen_and_locked_line_preservation_v2(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            paths = AppPaths.from_root(Path(tmp) / "SongwriterAI")
            paths.ensure_managed_dirs()
            apply_process_cache_env(paths)
            store = ProjectStore(paths)

            proj = store.create_project("Midnight Rain")
            pid = proj["id"]
            proj["brief"]["subject"] = "Driving home after a long tour"
            proj["lyricsText"] = "[Verse 1]\nStreetlights blur across the hood\nRadio fading in the pines\n"
            proj["lockedLines"] = ["Streetlights blur across the hood"]
            store.save_project(pid, proj)

            # Attempt to overwrite the locked line while keeping it in lockedLines
            tampered = store.load_project(pid)
            tampered["lyricsText"] = "[Verse 1]\nOVERWRITTEN TEXT\nUpdated unlocked line\n"
            saved = store.save_project(pid, tampered)

            self.assertIn("Streetlights blur across the hood", saved["lyricsText"])
            self.assertIn("Updated unlocked line", saved["lyricsText"])

            exported = store.export_plain_text(pid)
            self.assertIn("Midnight Rain", exported)
            self.assertIn("Streetlights blur across the hood", exported)

    def test_instrumental_upload_remove_missing_and_corrupted(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            paths = AppPaths.from_root(Path(tmp) / "SongwriterAI")
            paths.ensure_managed_dirs()
            store = ProjectStore(paths)
            proj = store.create_project("Audio Check")
            pid = proj["id"]

            with self.assertRaises(ProjectError):
                store.attach_instrumental(pid, "broken.wav", b"not-a-wav")

            with self.assertRaises(ProjectError):
                store.attach_instrumental(pid, "notes.txt", b"hello")

            updated = store.attach_instrumental(pid, "My Beat!.wav", make_minimal_wav())
            rel = updated["instrumental"]["relativePath"]
            self.assertTrue(rel.startswith("media/"))
            self.assertEqual(updated["instrumental"]["status"], "ready")

            # Remove button removes project copy cleanly
            removed = store.remove_instrumental(pid)
            self.assertEqual(removed["instrumental"]["status"], "none")
            self.assertFalse((paths.projects_dir / pid / rel).exists())

            # Re-attach then simulate missing/moved media file
            updated2 = store.attach_instrumental(pid, "My Beat2.wav", make_minimal_wav())
            (paths.projects_dir / pid / updated2["instrumental"]["relativePath"]).unlink()
            reloaded = store.load_project(pid)
            self.assertEqual(reloaded["instrumental"]["status"], "missing")

    def test_upload_limit_enforced(self) -> None:
        with self.assertRaises(ProjectError):
            validate_audio_bytes("huge.wav", b"RIFF" + b"\x00" * MAX_AUDIO_UPLOAD_BYTES)

    def test_diagnostics_integrity_distinction_and_redaction(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            paths = AppPaths.from_root(Path(tmp) / "SongwriterAI")
            paths.ensure_managed_dirs()
            paths.manifests_dir.mkdir(parents=True, exist_ok=True)
            apply_process_cache_env(paths)

            # Create dummy model + recorded checksum WITHOUT expected_sha256
            model_bytes = b"GGUF-TEST-BYTES"
            paths.default_model_path().write_bytes(model_bytes)
            (paths.manifests_dir / "models.json").write_text(
                json.dumps({"default_lyric_model": {"expected_sha256": None}}),
                encoding="utf-8",
            )
            (paths.logs_dir / "model_integrity.json").write_text(
                json.dumps(
                    {
                        "filename": DEFAULT_MODEL_FILENAME,
                        "bytes": len(model_bytes),
                        "sha256": "abc123",
                    }
                ),
                encoding="utf-8",
            )

            store = ProjectStore(paths)
            proj = store.create_project("Secret Song")
            proj["lyricsText"] = "[Verse 1]\nSUPER_SECRET_PRIVATE_LYRIC_LINE\n"
            store.save_project(proj["id"], proj)
            store.attach_instrumental(proj["id"], "secret_demo_track.wav", make_minimal_wav())

            diag = collect_diagnostics(paths)
            report = format_text_report(diag)
            self.assertNotIn("SUPER_SECRET_PRIVATE_LYRIC_LINE", report)
            self.assertNotIn("secret_demo_track", report)
            self.assertIn("Checksum recorded; integrity not verified", report)
            self.assertIn("Offline acceptance not yet tested", report)

            # Now set matching expected_sha256 -> reports Integrity verified
            (paths.manifests_dir / "models.json").write_text(
                json.dumps({"default_lyric_model": {"expected_sha256": "ABC123"}}),
                encoding="utf-8",
            )
            diag_verified = collect_diagnostics(paths)
            model_comp = [c for c in diag_verified["components"] if DEFAULT_MODEL_FILENAME in c["name"]][0]
            self.assertEqual(model_comp["status"], "Integrity verified")

    def test_audio_references_upload_max3_wav_analysis_and_remove(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            paths = AppPaths.from_root(Path(tmp) / "SongwriterAI")
            paths.ensure_managed_dirs()
            store = ProjectStore(paths)
            proj = store.create_project("Ref Vibes")
            pid = proj["id"]

            # Build valid 1-second stereo WAV tone
            import math
            import struct
            import io
            import wave

            buf = io.BytesIO()
            with wave.open(buf, "wb") as wf:
                wf.setnchannels(2)
                wf.setsampwidth(2)
                wf.setframerate(22050)
                frames = bytearray()
                for i in range(2205):
                    val = int(12000 * math.sin(2 * math.pi * 110 * i / 22050))
                    frames.extend(struct.pack("<hh", val, val))
                wf.writeframes(bytes(frames))
            wav_bytes = buf.getvalue()

            p1 = store.attach_audio_reference(pid, "ref1.wav", wav_bytes)
            self.assertEqual(len(p1["audioReferences"]), 1)
            self.assertIn("warm", p1["audioReferences"][0]["analysis"]["toneLabel"])

            for idx in range(2, 9):
                p_latest = store.attach_audio_reference(pid, f"ref{idx}.wav", wav_bytes)
            self.assertEqual(len(p_latest["audioReferences"]), 8)

            with self.assertRaises(ProjectError):
                store.attach_audio_reference(pid, "ref9.wav", wav_bytes)

            first_id = p_latest["audioReferences"][0]["id"]
            self.assertTrue(store.resolve_reference_path(pid, first_id).is_file())
            after_del = store.remove_audio_reference(pid, first_id)
            self.assertEqual(len(after_del["audioReferences"]), 7)

    def test_image_reference_any_format_attach_and_remove(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            paths = AppPaths.from_root(Path(tmp) / "SongwriterAI")
            paths.ensure_managed_dirs()
            store = ProjectStore(paths)
            proj = store.create_project("Artwork Cover")
            pid = proj["id"]

            fake_webp = b"RIFF\x00\x00\x00\x00WEBPVP8 " + b"\x00" * 64
            updated = store.attach_image_reference(
                pid,
                "cover_art.webp",
                fake_webp,
                content_type="image/webp",
                client_analysis={"vibeSummary": "dark / nocturnal shadow · cool midnight blue & cyan (3000x3000)"},
            )
            self.assertEqual(updated["imageReference"]["status"], "ready")
            self.assertIn("nocturnal", updated["imageReference"]["analysis"]["vibeSummary"])
            self.assertEqual(updated["imageReference"]["analysis"]["dimensionsText"], "(3000x3000)")
            self.assertFalse(updated["imageReference"]["userLockedDescription"])
            self.assertEqual(updated["imageReference"]["metaOrder"], ["filename", "description"])

            # Update editable description, 2D crop (clamped), and metadata row order; attempt to spoof displayName/width/dimensionsText
            meta_updated = store.update_image_reference_metadata(
                pid,
                {
                    "description": "Neon rain slick asphalt under purple streetlamp",
                    "userLockedDescription": True,
                    "displayName": "SPOOFED_NAME.png",
                    "dimensionsText": "(999x999)",
                    "width": 999,
                    "crop": {"zoom": 2.0, "panX": 9.0, "panY": -9.0},
                    "metaOrder": ["description", "filename"],
                },
            )
            ref = meta_updated["imageReference"]
            self.assertEqual(ref["displayName"], "cover_art.webp")
            self.assertEqual(ref["analysis"]["dimensionsText"], "(3000x3000)")
            self.assertEqual(ref["analysis"]["description"], "Neon rain slick asphalt under purple streetlamp")
            self.assertTrue(ref["userLockedDescription"])
            self.assertEqual(ref["metaOrder"], ["description", "filename"])
            self.assertEqual(ref["crop"]["zoom"], 2.0)
            self.assertLessEqual(abs(ref["crop"]["panX"]), 0.5)
            self.assertLessEqual(abs(ref["crop"]["panY"]), 0.5)
            self.assertIn("Zoomed 2.00x", ref["crop"]["summary"])

            img_path, ctype = store.resolve_image_reference_path(pid)
            self.assertTrue(img_path.is_file())
            self.assertEqual(ctype, "image/webp")

            # Re-uploading a new image resets crop and userLockedDescription
            reuploaded = store.attach_image_reference(
                pid,
                "new_cover.png",
                b"\x89PNG\r\n\x1a\n" + b"\x00" * 32,
                content_type="image/png",
                client_analysis={"description": "Golden desert horizon at sunset", "dimensionsText": "(1024x1024)", "width": 1024, "height": 1024},
            )
            self.assertFalse(reuploaded["imageReference"]["userLockedDescription"])
            self.assertEqual(reuploaded["imageReference"]["crop"]["zoom"], 1.0)
            self.assertEqual(reuploaded["imageReference"]["crop"]["panX"], 0.0)
            self.assertEqual(reuploaded["imageReference"]["crop"]["panY"], 0.0)

            cleared = store.remove_image_reference(pid)
            self.assertIsNone(cleared["imageReference"])
            self.assertFalse((paths.projects_dir / pid / reuploaded["imageReference"]["relativePath"]).exists())

    def test_blank_project_defaults_and_universal_audio_formats(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            paths = AppPaths.from_root(Path(tmp) / "SongwriterAI")
            paths.ensure_managed_dirs()
            store = ProjectStore(paths)

            proj = store.create_project()
            self.assertEqual(proj["brief"]["title"], "")
            self.assertEqual(proj["lyricsText"], "")
            self.assertEqual(proj["lockedLines"], [])

            valid_samples = [
                ("track.flac", b"fLaC" + b"\x00" * 64),
                ("track.ogg", b"OggS" + b"\x00" * 64),
                ("track.opus", b"OggS" + b"\x00" * 64),
                ("track.aiff", b"FORM\x00\x00\x00\x20AIFF" + b"\x00" * 48),
                ("track.aac", b"\xff\xf1" + b"\x00" * 64),
                ("track.wma", b"\x30\x26\xb2\x75" + b"\x00" * 64),
                ("track.webm", b"\x1a\x45\xdf\xa3" + b"\x00" * 64),
            ]
            for fname, payload in valid_samples:
                updated = store.attach_instrumental(proj["id"], fname, payload)
                self.assertEqual(updated["instrumental"]["status"], "ready")
                ref_up = store.attach_audio_reference(proj["id"], fname, payload)
                self.assertEqual(ref_up["audioReferences"][-1]["status"], "ready")
                store.remove_audio_reference(proj["id"], ref_up["audioReferences"][-1]["id"])

            with self.assertRaises(ProjectError):
                store.attach_instrumental(proj["id"], "bad.flac", b"NOT_FLAC")
            with self.assertRaises(ProjectError):
                store.attach_audio_reference(proj["id"], "bad.ogg", b"NOT_OGG")

    def test_accurate_bpm_and_key_detection_across_tracks(self) -> None:
        import io
        import math
        import struct
        import wave

        def synth_track_wav(bpm: int, freqs: list[float], duration_s: float = 8.0, sr: int = 22050) -> bytes:
            n_frames = int(duration_s * sr)
            beat_period = 60.0 / bpm
            samples = bytearray()
            for i in range(n_frames):
                t = i / sr
                # Musical triad chord sustained with subtle eighth shimmer
                chord = sum(math.sin(2.0 * math.pi * f * t) for f in freqs) / len(freqs)
                beat_pos = t % beat_period
                # Punchy kick drum decaying exponential sine + click on every beat
                kick_env = math.exp(-beat_pos * 28.0) if beat_pos < 0.25 else 0.0
                kick = math.sin(2.0 * math.pi * (55.0 + 70.0 * math.exp(-beat_pos * 40.0)) * beat_pos) * kick_env
                val = max(-0.98, min(0.98, 0.35 * chord + 0.55 * kick))
                samples.extend(struct.pack("<h", int(val * 32000)))
            buf = io.BytesIO()
            with wave.open(buf, "wb") as wf:
                wf.setnchannels(1)
                wf.setsampwidth(2)
                wf.setframerate(sr)
                wf.writeframes(bytes(samples))
            return buf.getvalue()

        with tempfile.TemporaryDirectory() as tmp:
            paths = AppPaths.from_root(Path(tmp) / "SongwriterAI")
            paths.ensure_managed_dirs()
            store = ProjectStore(paths)
            proj = store.create_project()

            cases = [
                # Am: A, C, E + D subtle
                (92, "Am", [220.00, 261.63, 329.63, 440.00]),
                # C maj: C, E, G
                (120, "C maj", [261.63, 329.63, 392.00, 523.25]),
                # F#m: F#, A, C#
                (136, "F#m", [185.00, 220.00, 277.18, 369.99]),
            ]
            for expected_bpm, expected_key, chord_freqs in cases:
                wav_data = synth_track_wav(expected_bpm, chord_freqs)
                updated = store.attach_instrumental(proj["id"], f"beat_{expected_bpm}_{expected_key}.wav", wav_data)
                inst = updated["instrumental"]
                self.assertIsNotNone(inst["estimatedBpm"], f"Missing BPM for {expected_bpm} BPM")
                self.assertLessEqual(
                    abs(inst["estimatedBpm"] - expected_bpm),
                    2,
                    f"BPM mismatch: got {inst['estimatedBpm']}, expected {expected_bpm}",
                )
                self.assertEqual(inst["estimatedKey"], expected_key)

                ref_proj = store.attach_audio_reference(proj["id"], f"ref_{expected_bpm}.wav", wav_data)
                ref = ref_proj["audioReferences"][-1]
                self.assertTrue(
                    ref["analysis"]["vibeSummary"].startswith(f"{ref['analysis']['estimatedBpm']} BPM · {expected_key}"),
                    f"Unexpected vibe summary format: {ref['analysis']['vibeSummary']}",
                )
                store.remove_audio_reference(proj["id"], ref["id"])

    def test_tempo_feel_key_mood_and_rhyme_anchor_helpers(self) -> None:
        from app.llama_manager import _describe_key_mood, _describe_tempo_feel, _extract_rhyme_anchor

        self.assertIn("Slow ballad tempo", _describe_tempo_feel("72 BPM"))
        self.assertIn("Mid-tempo pocket", _describe_tempo_feel("92"))
        self.assertIn("Upbeat mid-fast pulse", _describe_tempo_feel("120"))
        self.assertIn("Fast driving tempo", _describe_tempo_feel("148"))
        self.assertIn("Match lyric cadence", _describe_tempo_feel("Not set"))

        self.assertIn("Minor tonality (Am)", _describe_key_mood("Am"))
        self.assertIn("Minor tonality (F# minor)", _describe_key_mood("F# minor"))
        self.assertIn("Major tonality (C maj)", _describe_key_mood("C maj"))
        self.assertIn("Major tonality (G)", _describe_key_mood("G"))

        self.assertEqual(_extract_rhyme_anchor("[Verse]\n[Chorus]"), ("", ""))
        line, anchor = _extract_rhyme_anchor("[Verse 1]\nNeon lights glow in the 'night'!\n[Chorus]\n")
        self.assertEqual(line, "Neon lights glow in the 'night'!")
        self.assertEqual(anchor, "night")
        _, contraction_anchor = _extract_rhyme_anchor("Say that you won't let go, don't")
        self.assertEqual(contraction_anchor, "don't")

    def test_manual_bpm_key_partial_overrides_and_full_prior_context_rhyme_prompt(self) -> None:
        from app.llama_manager import build_lyric_messages

        brief = {
            "title": "Late Shift",
            "subject": "Driving home in pouring rain",
            "perspective": "First person (I)",
            "emotionalDirection": "tense to hopeful",
        }
        prior = (
            "[Verse 1]\n"
            "Wipers trace a fading line\n"
            "Dashboard glow on half past nine\n\n"
            "[Chorus]\n"
            "Yellow fog along the lane\n"
            "Trying to outrun the rain\n\n"
            "[Verse 2]\n"
            "Exit sign is spinning bright,"
        )
        full_lyrics = prior + "\n\n[Outro]\nThis line is below cursor"

        # Case 1: Only Manual BPM locked (keeps auto-detected Key)
        msgs_bpm_only = build_lyric_messages(
            mode="next_line",
            brief=brief,
            lyrics_text=full_lyrics,
            prior_context=prior,
            instrumental_meta={
                "displayName": "rain_beat.wav",
                "estimatedBpm": 120,
                "estimatedKey": "Am",
                "manualBpm": "74",
                "manualKey": "",
            },
        )
        sys_txt = msgs_bpm_only[0]["content"]
        usr_txt = msgs_bpm_only[1]["content"]
        self.assertIn("Effective BPM: 74 (Manual Override (Locked); detected: 120)", usr_txt)
        self.assertIn("Slow ballad tempo", usr_txt)
        self.assertIn("Effective Key: Am (Auto-detected; detected: Am)", usr_txt)
        self.assertIn("Minor tonality (Am)", usr_txt)
        self.assertIn("PRIOR LYRICS BEFORE CURSOR:", usr_txt)
        self.assertIn("Wipers trace a fading line", usr_txt)
        self.assertIn("Trying to outrun the rain", usr_txt)
        self.assertIn("Exit sign is spinning bright,", usr_txt)
        self.assertNotIn("This line is below cursor", usr_txt)
        self.assertIn('end-rhyme word: "bright"', usr_txt)
        self.assertIn("authoritative", sys_txt)

        # Case 2: Only Manual Key locked (keeps auto-detected BPM)
        msgs_key_only = build_lyric_messages(
            mode="continue",
            brief=brief,
            lyrics_text=prior,
            num_alternatives=2,
            instrumental_meta={
                "displayName": "rain_beat.wav",
                "estimatedBpm": 124,
                "estimatedKey": "C maj",
                "manualBpm": "",
                "manualKey": "F#m",
            },
        )
        usr_key = msgs_key_only[1]["content"]
        self.assertIn("Effective BPM: 124 (Auto-detected; detected: 124)", usr_key)
        self.assertIn("Upbeat mid-fast pulse", usr_key)
        self.assertIn("Effective Key: F#m (Manual Override (Locked); detected: C maj)", usr_key)
        self.assertIn("Minor tonality (F#m)", usr_key)
        self.assertIn("---OPTION---", usr_key)

    def test_chat_completion_strips_qwen_think_blocks(self) -> None:
        import threading
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
        from app.llama_manager import LlamaServerManager

        class _ThinkHandler(BaseHTTPRequestHandler):
            def log_message(self, fmt, *args):
                pass

            def do_GET(self):
                if self.path == "/health":
                    raw = json.dumps({"status": "ok"}).encode("utf-8")
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(raw)))
                    self.end_headers()
                    self.wfile.write(raw)
                    return
                self.send_response(404)
                self.end_headers()

            def do_POST(self):
                if self.path == "/v1/chat/completions":
                    length = int(self.headers.get("Content-Length") or "0")
                    _ = self.rfile.read(length)
                    raw = json.dumps(
                        {
                            "model": "Qwen3-4B-Q4_K_M.gguf",
                            "choices": [
                                {
                                    "message": {
                                        "content": "<think>\nChecking rhyme with bright -> night\nChecking 74 BPM cadence\n</think>\nHeadlights cutting through the night"
                                    }
                                }
                            ],
                        }
                    ).encode("utf-8")
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(raw)))
                    self.end_headers()
                    self.wfile.write(raw)
                    return
                self.send_response(404)
                self.end_headers()

        srv = ThreadingHTTPServer(("127.0.0.1", 0), _ThinkHandler)
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        try:
            with tempfile.TemporaryDirectory() as tmp:
                paths = AppPaths.from_root(Path(tmp) / "SongwriterAI")
                paths.ensure_managed_dirs()
                mgr = LlamaServerManager(paths, host="127.0.0.1", port=srv.server_address[1])
                res = mgr.chat_completion(
                    [{"role": "user", "content": "Next line"}],
                    expected_alternatives=1,
                )
                self.assertEqual(res["text"], "Headlights cutting through the night")
                self.assertEqual(res["suggestions"], ["Headlights cutting through the night"])
        finally:
            srv.shutdown()
            srv.server_close()

    def test_audio_references_individual_lyrics_lock_and_1to1_ai_attribution(self) -> None:
        from app.llama_manager import build_lyric_messages

        wav_header = b"RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x22\x56\x00\x00\x44\xac\x00\x00\x02\x00\x10\x00data\x00\x00\x00\x00"
        with tempfile.TemporaryDirectory() as tmp:
            paths = AppPaths.from_root(Path(tmp) / "SongwriterAI")
            paths.ensure_managed_dirs()
            store = ProjectStore(paths)
            proj = store.create_project()

            p1 = store.attach_audio_reference(
                proj["id"],
                "ref_one.mp3",
                b"ID3" + b"\x00" * 64,
                client_analysis={"estimatedBpm": 92, "estimatedKey": "Am", "vibeSummary": "92 BPM · Am · moody"},
            )
            p2 = store.attach_audio_reference(
                proj["id"],
                "ref_two.wav",
                wav_header,
                client_analysis={"estimatedBpm": 118, "estimatedKey": "C maj", "vibeSummary": "118 BPM · C maj · bright"},
            )
            p3 = store.attach_audio_reference(
                proj["id"],
                "ref_three.m4a",
                b"\x00\x00\x00\x18ftypM4A " + b"\x00" * 64,
                client_analysis={"estimatedBpm": 76, "estimatedKey": "Dm", "vibeSummary": "76 BPM · Dm · acoustic"},
            )
            refs = p3["audioReferences"]
            self.assertEqual(len(refs), 3)
            r1_id, r2_id, r3_id = refs[0]["id"], refs[1]["id"], refs[2]["id"]

            alpha_txt = "[Verse 1]\nNeon dust on cold cement\nEvery mile an argument"
            gamma_txt = "[Chorus]\nHold the ember in your palm\nSing the thunder into calm"
            store.update_audio_reference_text(proj["id"], r1_id, alpha_txt)
            updated = store.update_audio_reference_text(proj["id"], r3_id, gamma_txt)

            self.assertEqual(updated["audioReferences"][0]["lyricsText"], alpha_txt)
            self.assertEqual(updated["audioReferences"][1]["lyricsText"], "")
            self.assertEqual(updated["audioReferences"][2]["lyricsText"], gamma_txt)

            # Regular project save without ref text must NOT clobber existing per-reference locked text
            after_save = store.save_project(proj["id"], {"lyricsText": "[Verse]\nSaved body"})
            self.assertEqual(after_save["audioReferences"][0]["lyricsText"], alpha_txt)
            self.assertEqual(after_save["audioReferences"][1]["lyricsText"], "")
            self.assertEqual(after_save["audioReferences"][2]["lyricsText"], gamma_txt)

            # Edit ref #1 text cleanly without disturbing ref #3
            alpha_v2 = "[Verse 1]\nCopper wire along the ridge\nShadows crossing every bridge"
            edited = store.update_audio_reference_text(proj["id"], r1_id, alpha_v2)
            self.assertEqual(edited["audioReferences"][0]["lyricsText"], alpha_v2)
            self.assertEqual(edited["audioReferences"][2]["lyricsText"], gamma_txt)

            # Remove ref #2 and confirm remaining refs stay isolated and intact
            after_del = store.remove_audio_reference(proj["id"], r2_id)
            self.assertEqual([r["id"] for r in after_del["audioReferences"]], [r1_id, r3_id])

            # Build AI messages with 2 active Lyricists and both remaining Audio References
            msgs = build_lyric_messages(
                mode="continue",
                brief=after_del["brief"],
                lyrics_text="[Verse]\nMidnight station",
                lyricists=[
                    {"id": "l1", "name": "Lyricist A", "personality": "Gritty street imagery"},
                    {"id": "l2", "name": "Lyricist B", "personality": "Anthemic chorus hooks"},
                ],
                audio_references=after_del["audioReferences"],
            )
            user_prompt = msgs[1]["content"]
            sys_prompt = msgs[0]["content"]
            self.assertIn('Audio Reference #1 — File: "ref_one.mp3"', user_prompt)
            self.assertIn('Audio Reference #2 — File: "ref_three.m4a"', user_prompt)
            self.assertIn(alpha_v2, user_prompt)
            self.assertIn(gamma_txt, user_prompt)
            self.assertIn("AUDIO REFERENCE AWARENESS FOR ALL ACTIVE LYRICIST PERSONAS", user_prompt)
            self.assertIn("strictly 1-to-1 with its own numbered file", sys_prompt)
            # Strict 1-to-1 ordering: alpha text appears under Audio Reference #1 BEFORE Audio Reference #2
            idx_r1 = user_prompt.index('Audio Reference #1 — File: "ref_one.mp3"')
            idx_a = user_prompt.index(alpha_v2)
            idx_r2 = user_prompt.index('Audio Reference #2 — File: "ref_three.m4a"')
            idx_g = user_prompt.index(gamma_txt)
            self.assertLess(idx_r1, idx_a)
            self.assertLess(idx_a, idx_r2)
            self.assertLess(idx_r2, idx_g)

    def test_freeform_prompt_mode_unrestricted_full_context_with_and_without_lyricists(self) -> None:
        from app.llama_manager import build_lyric_messages

        sample_brief = {
            "title": "Harbor Static",
            "subject": "Waiting by a foggy pier",
            "perspective": "First person (I)",
            "emotionalDirection": "wistful yet steady",
        }
        inst_meta = {
            "displayName": "harbor_pad.wav",
            "estimatedBpm": 88,
            "estimatedKey": "Em",
            "manualBpm": "96",
            "manualKey": "Dm",
            "vibeSummary": "88 BPM · Em · deep atmospheric pad",
        }
        refs = [
            {
                "id": "r1",
                "displayName": "foghorn.mp3",
                "lyricsText": "Lanterns swaying on the pier rope",
                "analysis": {"vibeSummary": "84 BPM · Em · slow swell"},
            },
            {
                "id": "r2",
                "displayName": "tide_drum.wav",
                "lyricsText": "Salt on every wooden stair",
                "analysis": {"vibeSummary": "96 BPM · Dm · crisp percussion"},
            },
        ]
        artwork = {
            "displayName": "harbor_cover.jpg",
            "userLockedDescription": True,
            "analysis": {"dimensionsText": "(1600x1600)", "description": "Red beacon reflected on dark harbor water"},
            "crop": {"summary": "Zoomed 1.80x focused near center"},
        }
        custom_prompt = "Write a 3-verse ballad using BOTH foghorn.mp3's lanterns and tide_drum.wav's salt stairs, ignoring line caps"

        # With Lyricist applied
        msgs_with_lyr = build_lyric_messages(
            mode="prompt",
            brief=sample_brief,
            lyrics_text="[Intro]\nCold wind blows",
            prior_context="[Intro]\nCold wind blows",
            locked_lines=["Cold wind blows"],
            user_instruction=custom_prompt,
            instrumental_meta=inst_meta,
            audio_references=refs,
            image_reference=artwork,
            lyricists=[{"id": "l1", "name": "Maritime Poet", "personality": "Salty vivid imagery"}],
        )
        usr_with = msgs_with_lyr[1]["content"]
        self.assertIn("DIRECT USER PROMPT MODE (100% LITERAL EXECUTION — ZERO RESTRICTIONS)", usr_with)
        self.assertIn(custom_prompt, usr_with)
        self.assertIn("Harbor Static", usr_with)
        self.assertIn("deep atmospheric pad", usr_with)
        self.assertIn("Effective BPM: 96 (Manual Override (Locked)", usr_with)
        self.assertIn("Effective Key: Dm (Manual Override (Locked)", usr_with)
        self.assertIn("Maritime Poet", usr_with)
        self.assertIn("Lanterns swaying on the pier rope", usr_with)
        self.assertIn("Salt on every wooden stair", usr_with)
        self.assertIn("Red beacon reflected on dark harbor water", usr_with)
        self.assertNotIn("1 to 2 cohesive lines each", usr_with)

        # Without any Lyricist applied
        msgs_without_lyr = build_lyric_messages(
            mode="prompt",
            brief=sample_brief,
            lyrics_text="[Intro]\nCold wind blows",
            prior_context="[Intro]\nCold wind blows",
            locked_lines=[],
            user_instruction="Translate the intro into French and add a 4-line Chorus",
            instrumental_meta=inst_meta,
            audio_references=refs,
            image_reference=artwork,
            lyricists=[],
        )
        usr_without = msgs_without_lyr[1]["content"]
        self.assertIn("DIRECT USER PROMPT MODE (100% LITERAL EXECUTION — ZERO RESTRICTIONS)", usr_without)
        self.assertIn("Translate the intro into French and add a 4-line Chorus", usr_without)
        self.assertIn("No Lyricist persona is applied", usr_without)
        self.assertIn("Lanterns swaying on the pier rope", usr_without)
        self.assertIn("harbor_pad.wav", usr_without)

    def test_instrumental_and_reference_vibe_locking_and_multi_sheet_ai_context(self) -> None:
        from app.llama_manager import build_lyric_messages, parse_multi_sheet_updates

        with tempfile.TemporaryDirectory() as tmp:
            paths = AppPaths.from_root(Path(tmp) / "SongwriterAI")
            paths.ensure_managed_dirs()
            store = ProjectStore(paths)
            proj = store.create_project("Vibe Lock Song")
            pid = proj["id"]

            store.attach_instrumental(pid, "pocket_beat.wav", make_minimal_wav())
            inst_updated = store.update_instrumental_metadata(
                pid,
                {
                    "vibeSummary": "104 BPM · F#m · dark synth bassline",
                    "userLockedVibe": True,
                    "lyricsText": "[Verse]\nMain beat kick pocket",
                },
            )
            inst = inst_updated["instrumental"]
            self.assertTrue(inst["userLockedVibe"])
            self.assertEqual(inst["vibeSummary"], "104 BPM · F#m · dark synth bassline")
            self.assertEqual(inst["estimatedBpm"], 104)
            self.assertEqual(inst["estimatedKey"], "F# min")
            self.assertEqual(inst["lyricsText"], "[Verse]\nMain beat kick pocket")

            reloaded = store.load_project(pid)
            self.assertTrue(reloaded["instrumental"]["userLockedVibe"])
            self.assertEqual(reloaded["instrumental"]["vibeSummary"], "104 BPM · F#m · dark synth bassline")

            ref_proj = store.attach_audio_reference(
                pid,
                "vinyl_ref.wav",
                make_minimal_wav(),
                client_analysis={"estimatedBpm": 80, "estimatedKey": "Am", "vibeSummary": "80 BPM · Am · soft"},
            )
            ref_id = ref_proj["audioReferences"][0]["id"]
            store.update_audio_reference_text(pid, ref_id, "Keep this exact reference lyric line")
            ref_updated = store.update_audio_reference_metadata(
                pid,
                ref_id,
                {"vibeSummary": "88 BPM · Em · warm vinyl cracks", "userLockedVibe": True},
            )
            ref_obj = ref_updated["audioReferences"][0]
            self.assertTrue(ref_obj["userLockedVibe"])
            self.assertEqual(ref_obj["analysis"]["vibeSummary"], "88 BPM · Em · warm vinyl cracks")
            self.assertEqual(ref_obj["analysis"]["estimatedBpm"], 88)
            self.assertEqual(ref_obj["analysis"]["estimatedKey"], "E min")
            self.assertEqual(ref_obj["lyricsText"], "Keep this exact reference lyric line")

            visible_sheets = [
                {"id": "sheet-1", "sheetNumber": 1, "lyricsText": "[Verse 1]\nLine on sheet 1"},
                {"id": "sheet-2", "sheetNumber": 2, "lyricsText": "[Chorus]\nLine on sheet 2"},
            ]
            msgs = build_lyric_messages(
                mode="prompt",
                brief=ref_updated["brief"],
                lyrics_text="[Chorus]\nLine on sheet 2",
                user_instruction="Update Sheet 1 and Sheet 2 together",
                instrumental_meta=ref_updated["instrumental"],
                audio_references=ref_updated["audioReferences"],
                visible_sheets=visible_sheets,
                active_sheet_id="sheet-2",
            )
            usr_txt = msgs[1]["content"]
            self.assertIn("Instrumental USER-LOCKED DESCRIPTION", usr_txt)
            self.assertIn("104 BPM · F#m · dark synth bassline", usr_txt)
            self.assertIn("88 BPM · Em · warm vinyl cracks", usr_txt)
            self.assertIn("Attached Instrumental Reference Notes/Lyrics", usr_txt)
            self.assertIn("DISPLAYED LYRICS SHEETS", usr_txt)
            self.assertIn('[ACTIVE / LAST CLICKED SHEET]', usr_txt)
            self.assertIn("MULTI-SHEET TARGETING RULES", usr_txt)

            parsed = parse_multi_sheet_updates(
                "[SHEET:sheet-1]\nAlpha line\n[SHEET:sheet-2]\nBeta line\n[SHEET:sheet-3]\nMinimized ignored",
                visible_sheets=visible_sheets,
            )
            self.assertEqual(
                {u["sheetId"]: u["lyrics"] for u in parsed},
                {"sheet-1": "Alpha line", "sheet-2": "Beta line"},
            )

            # Verify deleting/clearing an Audio Reference description saves blank ("") & routes directly to audio file telemetry
            cleared_proj = store.update_audio_reference_metadata(
                pid,
                ref_id,
                {"vibeSummary": "", "userLockedVibe": True, "userClearedVibe": True},
            )
            cleared_ref = cleared_proj["audioReferences"][0]
            self.assertTrue(cleared_ref["userClearedVibe"])
            self.assertEqual(cleared_ref["analysis"]["vibeSummary"], "")
            blank_msgs = build_lyric_messages(
                mode="prompt",
                brief=cleared_proj["brief"],
                lyrics_text="",
                user_instruction="Write 2 lines matching vinyl_ref.wav",
                instrumental_meta=cleared_proj["instrumental"],
                audio_references=cleared_proj["audioReferences"],
                visible_sheets=[visible_sheets[0]],
                active_sheet_id="sheet-1",
            )
            blank_usr = blank_msgs[1]["content"]
            self.assertIn("user cleared text description", blank_usr)
            self.assertNotIn("warm vinyl cracks", blank_usr)

    def test_replace_audio_reference_preserves_metadata_and_cleans_old_file(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            paths = AppPaths.from_root(Path(tmp) / "SongwriterAI")
            paths.ensure_managed_dirs()
            store = ProjectStore(paths)
            proj = store.create_project("Persistent Recorder Edits")
            pid = proj["id"]

            orig_wav = make_minimal_wav()
            attached = store.attach_audio_reference(pid, "take_1.wav", orig_wav)
            ref = attached["audioReferences"][0]
            ref_id = ref["id"]
            old_path = store.resolve_reference_path(pid, ref_id)
            self.assertTrue(old_path.is_file())

            store.update_audio_reference_text(pid, ref_id, "Keep exact hook lyrics locked")
            store.update_audio_reference_metadata(
                pid,
                ref_id,
                {"vibeSummary": "96 BPM · Dm · warm analog tape", "userLockedVibe": True},
            )

            import io
            import math
            import struct
            import wave

            buf = io.BytesIO()
            with wave.open(buf, "wb") as wf:
                wf.setnchannels(1)
                wf.setsampwidth(2)
                wf.setframerate(22050)
                frames = bytearray()
                for i in range(4410):
                    val = int(9000 * math.sin(2 * math.pi * 220 * i / 22050))
                    frames.extend(struct.pack("<h", val))
                wf.writeframes(bytes(frames))
            edited_wav = buf.getvalue()

            replaced_proj = store.replace_audio_reference_audio(
                pid,
                ref_id,
                "take_1_edited.wav",
                edited_wav,
                content_type="audio/wav",
            )
            self.assertEqual(len(replaced_proj["audioReferences"]), 1)
            new_ref = replaced_proj["audioReferences"][0]
            self.assertEqual(new_ref["id"], ref_id)
            self.assertEqual(new_ref["lyricsText"], "Keep exact hook lyrics locked")
            self.assertTrue(new_ref["userLockedVibe"])
            self.assertEqual(new_ref["analysis"]["vibeSummary"], "96 BPM · Dm · warm analog tape")
            self.assertNotEqual(new_ref["sha256"], ref["sha256"])
            self.assertFalse(old_path.exists())
            new_path = store.resolve_reference_path(pid, ref_id)
            self.assertTrue(new_path.is_file())
            self.assertEqual(new_path.read_bytes(), edited_wav)





