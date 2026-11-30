import json
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from app.config import AppPaths
from app.llama_manager import LlamaServerManager, build_lyric_messages, extract_apply_mode_and_text
from app.project_store import ProjectError, ProjectStore
from app.server import create_server


class _RecordingLlamaHandler(BaseHTTPRequestHandler):
    requests: list[dict] = []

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
            payload = json.loads(self.rfile.read(length).decode("utf-8"))
            _RecordingLlamaHandler.requests.append(payload)
            raw = json.dumps(
                {
                    "model": "mock-qwen3-4b",
                    "choices": [{"message": {"content": "Silver rain on avenue lights"}}],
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


class TestLyricistFeatureAndPromptMatrix(unittest.TestCase):
    def test_lyricist_store_crud_validation_clamps_and_legacy_migration(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            paths = AppPaths.from_root(Path(tmp) / "SongwriterAI")
            paths.ensure_managed_dirs()
            store = ProjectStore(paths)

            # Empty name or missing personality+references must raise ProjectError
            with self.assertRaises(ProjectError):
                store.create_lyricist("", personality="Moody late-night stories")
            with self.assertRaises(ProjectError):
                store.create_lyricist("Valid Name", personality="", reference_lyrics=[])

            # Personality-only creation clamps at 240 chars and works cleanly
            long_pers = "X" * 310
            l1 = store.create_lyricist("  Atmosphere Writer  ", personality=long_pers)
            self.assertEqual(l1["name"], "Atmosphere Writer")
            self.assertEqual(len(l1["personality"]), 240)
            self.assertEqual(l1["referenceLyrics"], [])
            self.assertTrue(l1["id"].startswith("lyr_"))

            # Reference-lyrics-only creation accepts unlimited items (15+ Browse files + New lyrics)
            many_refs = [
                {"title": f"file_{i}.txt", "source": "file", "text": f"Line {i} under rain"}
                for i in range(15)
            ]
            l2 = store.create_lyricist("Street Poet", personality="", reference_lyrics=many_refs)
            self.assertEqual(len(l2["referenceLyrics"]), 15)
            self.assertEqual(l2["referenceLyrics"][0]["source"], "file")
            self.assertEqual(l2["referenceLyrics"][0]["lineCount"], 1)

            # Legacy sampleLyrics + styleNotes fields remain backward compatible
            l3 = store.create_lyricist(
                "Legacy Voice",
                sample_lyrics="Walking through the fog\nCounting every streetlight",
                style_notes="Observational and sparse",
            )
            self.assertEqual(l3["personality"], "Observational and sparse")
            self.assertEqual(len(l3["referenceLyrics"]), 1)
            self.assertIn("Walking through the fog", l3["sampleLyrics"])

            # Update Lyricist + path traversal guard
            updated = store.update_lyricist(
                l1["id"],
                "Atmosphere Writer v2",
                personality="Crisp imagery, no slang, internal slant rhymes",
                reference_lyrics=[
                    {"title": "Manual Verse", "source": "manual", "text": "Cold harbor mist\nLanterns persist"}
                ],
            )
            self.assertEqual(updated["name"], "Atmosphere Writer v2")
            self.assertEqual(len(updated["referenceLyrics"]), 1)
            with self.assertRaises(ProjectError):
                store.update_lyricist("../escape", "Bad", personality="Oops")

            # Assigning 1 active Lyricist per project & automatic cleanup on delete
            proj = store.create_project("Test Song")
            proj["activeLyricistId"] = updated["id"]
            saved_proj = store.save_project(proj["id"], proj)
            self.assertEqual(saved_proj["activeLyricistId"], updated["id"])

            remaining = store.delete_lyricist(updated["id"])
            self.assertEqual(len(remaining), 2)
            reloaded_proj = store.load_project(proj["id"])
            self.assertIsNone(reloaded_proj["activeLyricistId"])

    def test_universal_text_and_image_reference_ingestion_and_crud(self) -> None:
        import struct
        import zlib

        def _make_png_with_text(width: int, height: int, keyword: str, text_val: str) -> bytes:
            def _chunk(ctype: bytes, data: bytes) -> bytes:
                crc = zlib.crc32(ctype + data) & 0xFFFFFFFF
                return struct.pack(">I", len(data)) + ctype + data + struct.pack(">I", crc)

            ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
            text_chunk = keyword.encode("latin-1") + b"\x00" + text_val.encode("utf-8")
            idat = zlib.compress(b"\x00\x10\x20\x30")
            return b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", ihdr) + _chunk(b"tEXt", text_chunk) + _chunk(b"IDAT", idat) + _chunk(b"IEND", b"")

        with tempfile.TemporaryDirectory() as tmp:
            paths = AppPaths.from_root(Path(tmp) / "SongwriterAI")
            paths.ensure_managed_dirs()
            store = ProjectStore(paths)

            # UTF-16LE BOM .txt
            utf16_ref = store.ingest_uploaded_reference_file(
                "utf16_ballad.txt",
                "Neon puddles on the street\nMissing every heartbeat".encode("utf-16"),
                "text/plain",
            )
            self.assertEqual(utf16_ref["title"], "utf16_ballad.txt")
            self.assertEqual(utf16_ref["source"], "file")
            self.assertIn("Neon puddles", utf16_ref["text"])

            # .lrc timestamps stripped cleanly
            lrc_ref = store.ingest_uploaded_reference_file(
                "synced_hook.lrc",
                b"[ti:Hook]\n[00:12.34]Hold the wheel steady tonight\n[00:16.80]Headlights cutting through the white",
                "text/plain",
            )
            self.assertNotIn("[00:12.34]", lrc_ref["text"])
            self.assertIn("Hold the wheel steady tonight", lrc_ref["text"])

            # .rtf control words stripped cleanly
            rtf_ref = store.ingest_uploaded_reference_file(
                "studio_notes.rtf",
                rb"{\rtf1\ansi {\b Silver rain} \par Cold harbor glow\line}",
                "application/rtf",
            )
            self.assertIn("Silver rain", rtf_ref["text"])
            self.assertIn("Cold harbor glow", rtf_ref["text"])

            # .json lyric fields extracted
            json_ref = store.ingest_uploaded_reference_file(
                "draft.json",
                json.dumps({"lyrics": "Echoes bounce across the bay", "chorus": "Stay until the break of day"}).encode("utf-8"),
                "application/json",
            )
            self.assertIn("Echoes bounce across the bay", json_ref["text"])

            # SVG image extracts <text> + dimensions + persists media file
            svg_bytes = b'<svg width="400" height="300" xmlns="http://www.w3.org/2000/svg"><text x="10" y="20">Midnight velvet horizon</text></svg>'
            svg_ref = store.ingest_uploaded_reference_file("cover_mood.svg", svg_bytes, "image/svg+xml")
            self.assertEqual(svg_ref["source"], "image")
            self.assertIn("Midnight velvet horizon", svg_ref["ocrText"])
            self.assertIn("400x300", svg_ref["vibeSummary"])
            self.assertTrue(store.resolve_lyricist_media_path(svg_ref["mediaFile"]).is_file())

            # PNG image extracts tEXt metadata + IHDR dimensions + optional client vibe analysis
            png_bytes = _make_png_with_text(640, 640, "Lyrics", "velvet moon over silent rails")
            png_ref = store.ingest_uploaded_reference_file(
                "moodboard.png",
                png_bytes,
                "image/png",
                client_analysis={"vibeSummary": "dark / nocturnal shadow · cool midnight blue (640x640)"},
            )
            self.assertEqual(png_ref["source"], "image")
            self.assertIn("velvet moon over silent rails", png_ref["ocrText"])
            self.assertIn("nocturnal shadow", png_ref["vibeSummary"])

            # Update .txt preserves fileName / title when editing text
            edited = store.update_reference_item(
                utf16_ref["id"],
                {"title": "utf16_ballad.txt", "text": "Edited verse line one\nEdited rhyme line two"},
            )
            self.assertEqual(edited["title"], "utf16_ballad.txt")
            self.assertIn("Edited rhyme line two", edited["text"])

            # Delete image also removes underlying media file
            media_path = store.resolve_lyricist_media_path(svg_ref["mediaFile"])
            remaining = store.delete_reference_item(svg_ref["id"])
            self.assertFalse(media_path.exists())
            self.assertFalse(any(r["id"] == svg_ref["id"] for r in remaining))

    def test_prompt_builder_unlimited_refs_and_multi_lyricist_fidelity(self) -> None:
        # 16 references across mixed text files, manual notes, and image vibes
        many_refs = [
            {
                "title": f"track_{i:02d}.txt",
                "source": "file",
                "text": f"RefVerse_{i:02d} rolling under amber lights\nHolding onto faded nights",
            }
            for i in range(14)
        ] + [
            {
                "title": "cover_inspo.png",
                "source": "image",
                "vibeSummary": "dark / nocturnal shadow · cool midnight blue",
                "ocrText": "IMAGE_OCR_CUE_LINE: Midnight diner glass",
                "text": "IMAGE_OCR_CUE_LINE: Midnight diner glass",
            },
            {
                "title": "Chorus pocket",
                "source": "manual",
                "text": "MANUAL_CADENCE_LINE: Hold the line at quarter past two",
            },
        ]
        lyricist = {
            "id": "lyr_test1",
            "name": "Noir Storyteller",
            "personality": "STRICT_PERSONALITY_DIRECTIVE: grounded urban metaphors, no clichés, tight slant rhymes",
            "referenceLyrics": many_refs,
            "voiceProfile": "concise, punchy phrasing · tight end-rhyme structure",
        }
        brief = {
            "title": "Last Train Home",
            "subject": "Late commute after reconciliation",
            "perspective": "First person (I)",
            "emotionalDirection": "quiet relief",
        }
        inst = {
            "displayName": "midnight_beat.wav",
            "estimatedBpm": 118,
            "estimatedKey": "C maj",
            "manualBpm": "84",
            "manualKey": "Em",
        }
        refs = [
            {
                "displayName": "ambient_pad.wav",
                "analysis": {"vibeSummary": "84 BPM · Em · moody pad · warm low-mid", "estimatedBpm": 84, "estimatedKey": "Em"},
            }
        ]
        img = {
            "status": "ready",
            "displayName": "rainy_station.jpg",
            "analysis": {"vibeSummary": "dark / nocturnal shadow · cool midnight blue & cyan (1200x1200)"},
        }

        for mode in ("continue", "next_line", "rewrite", "rhymes", "hook", "shorten", "emotion"):
            msgs = build_lyric_messages(
                mode=mode,
                brief=brief,
                lyrics_text="[Verse 1]\nPlatform bench is cold and wet\nChecking messages you never sent",
                prior_context="[Verse 1]\nPlatform bench is cold and wet\nChecking messages you never sent",
                selected_text="Checking messages you never sent",
                locked_lines=["Platform bench is cold and wet"],
                instrumental_meta=inst,
                audio_references=refs,
                image_reference=img,
                lyricist=lyricist,
            )
            sys_txt = msgs[0]["content"]
            usr_txt = msgs[1]["content"]
            self.assertIn("Active Lyricist Persona", sys_txt)
            self.assertIn("STRICT_PERSONALITY_DIRECTIVE", usr_txt)
            self.assertIn("do NOT copy reference lines verbatim", usr_txt)
            # ALL 14 files + image + manual item must be represented fairly in the prompt
            for i in range(14):
                self.assertIn(f"[track_{i:02d}.txt]", usr_txt)
            self.assertIn("cover_inspo.png", usr_txt)
            self.assertIn("IMAGE_OCR_CUE_LINE", usr_txt)
            self.assertIn("MANUAL_CADENCE_LINE", usr_txt)
            self.assertIn("Last Train Home (Locked)", usr_txt)
            self.assertIn("Effective BPM: 84 (Manual Override (Locked)", usr_txt)
            self.assertIn("Effective Key: Em (Manual Override (Locked)", usr_txt)
            self.assertIn("ambient_pad.wav", usr_txt)
            self.assertIn("rainy_station.jpg", usr_txt)

    def test_http_multi_lyricists_reference_upload_and_multi_song_inference(self) -> None:
        _RecordingLlamaHandler.requests.clear()
        mock_llama = ThreadingHTTPServer(("127.0.0.1", 0), _RecordingLlamaHandler)
        mock_port = mock_llama.server_address[1]
        threading.Thread(target=mock_llama.serve_forever, daemon=True).start()

        try:
            with tempfile.TemporaryDirectory() as tmp:
                paths = AppPaths.from_root(Path(tmp) / "SongwriterAI")
                paths.ensure_managed_dirs()
                llama_mgr = LlamaServerManager(paths, host="127.0.0.1", port=mock_port)
                httpd, _ = create_server(paths=paths, host="127.0.0.1", port=0, llama_mgr=llama_mgr)
                app_port = httpd.server_address[1]
                threading.Thread(target=httpd.serve_forever, daemon=True).start()

                try:
                    base = f"http://127.0.0.1:{app_port}"

                    # 1. Upload 3 diverse reference files over HTTP (/api/lyricist-references/upload + POST)
                    up_txt = urllib.request.Request(
                        f"{base}/api/lyricist-references/upload",
                        data=b"Silver mirror on the dash\nChasing thunder after the crash",
                        headers={"X-Filename": "notes.txt", "X-File-Type": "text/plain"},
                        method="POST",
                    )
                    with urllib.request.urlopen(up_txt) as resp:
                        self.assertEqual(resp.status, 201)
                        ref_txt = json.loads(resp.read().decode("utf-8"))

                    up_svg = urllib.request.Request(
                        f"{base}/api/lyricist-references/upload",
                        data=b'<svg width="320" height="320" xmlns="http://www.w3.org/2000/svg"><text x="5" y="15">Golden Skyline Static</text></svg>',
                        headers={"X-Filename": "skyline.svg", "X-File-Type": "image/svg+xml"},
                        method="POST",
                    )
                    with urllib.request.urlopen(up_svg) as resp:
                        self.assertEqual(resp.status, 201)
                        ref_svg = json.loads(resp.read().decode("utf-8"))
                    with urllib.request.urlopen(f"{base}{ref_svg['imageUrl']}") as media_resp:
                        self.assertEqual(media_resp.status, 200)
                        self.assertIn(b"Golden Skyline Static", media_resp.read())

                    # Edit uploaded .txt over PUT and verify title stays notes.txt
                    edit_req = urllib.request.Request(
                        f"{base}/api/lyricist-references/{ref_txt['id']}",
                        data=json.dumps({"title": "notes.txt", "text": "Silver mirror on the glass\nWatch the highway lanterns pass"}).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="PUT",
                    )
                    with urllib.request.urlopen(edit_req) as resp:
                        self.assertEqual(resp.status, 200)
                        ref_txt = json.loads(resp.read().decode("utf-8"))
                    self.assertEqual(ref_txt["title"], "notes.txt")

                    # 2. Create 3 distinct Lyricists using all features
                    lyricists_payloads = [
                        {
                            "name": "HTTP Test Persona",
                            "personality": "Tight internal rhymes and vivid night imagery",
                            "referenceLyrics": [ref_txt, ref_svg],
                        },
                        {
                            "name": "Acoustic Folk Diary",
                            "personality": "Warm acoustic imagery, unhurried storytelling, clean ABAB end rhymes",
                            "referenceLyrics": [
                                {"title": "porch_song.md", "source": "file", "text": "# Porch\nCedar smoke drifts past the pines\nOld guitar between the lines"}
                            ],
                        },
                        {
                            "name": "Arena Anthem Writer",
                            "personality": "Anthemic singalong choruses, short syllable hooks, bright uplifting resolve",
                            "referenceLyrics": [],
                        },
                    ]
                    created_lyricists = []
                    for lyr_body in lyricists_payloads:
                        req = urllib.request.Request(
                            f"{base}/api/lyricists",
                            data=json.dumps(lyr_body).encode("utf-8"),
                            headers={"Content-Type": "application/json"},
                            method="POST",
                        )
                        with urllib.request.urlopen(req) as resp:
                            self.assertEqual(resp.status, 201)
                            created_lyricists.append(json.loads(resp.read().decode("utf-8")))

                    # 3. Create 2 test songs and apply different Lyricists across modes
                    songs = []
                    for song_title in ("City Overdrive", "Pinewood Porch"):
                        p_req = urllib.request.Request(
                            f"{base}/api/projects",
                            data=json.dumps({"title": song_title}).encode("utf-8"),
                            headers={"Content-Type": "application/json"},
                            method="POST",
                        )
                        with urllib.request.urlopen(p_req) as resp:
                            songs.append(json.loads(resp.read().decode("utf-8")))

                    # Song 1 with Lyricist 1 (continue + rhymes)
                    for idx_mode, (proj_obj, lyr_obj, mode_name, seed_lyrics) in enumerate(
                        [
                            (songs[0], created_lyricists[0], "continue", "Wheels hum on asphalt\nHeadlights find the fault"),
                            (songs[0], created_lyricists[0], "rhymes", "Watch the highway lanterns pass"),
                            (songs[1], created_lyricists[1], "hook", "Porch swing creaking in the dark"),
                            (songs[1], created_lyricists[2], "next_line", "Raise your hands into the sky\nLet the heavy shadows fly"),
                        ]
                    ):
                        save_req = urllib.request.Request(
                            f"{base}/api/projects/{proj_obj['id']}",
                            data=json.dumps(
                                {
                                    "activeLyricistId": lyr_obj["id"],
                                    "lyricsText": seed_lyrics,
                                    "instrumental": {"manualBpm": "93", "manualKey": "C"},
                                }
                            ).encode("utf-8"),
                            headers={"Content-Type": "application/json"},
                            method="PUT",
                        )
                        with urllib.request.urlopen(save_req) as resp:
                            self.assertEqual(resp.status, 200)

                        gen_req = urllib.request.Request(
                            f"{base}/api/lyrics/generate",
                            data=json.dumps(
                                {
                                    "projectId": proj_obj["id"],
                                    "mode": mode_name,
                                    "brief": proj_obj["brief"],
                                    "lyricsText": seed_lyrics,
                                    "selectedText": seed_lyrics.splitlines()[-1],
                                }
                            ).encode("utf-8"),
                            headers={"Content-Type": "application/json"},
                            method="POST",
                        )
                        with urllib.request.urlopen(gen_req) as resp:
                            self.assertEqual(resp.status, 200)

                    self.assertEqual(len(_RecordingLlamaHandler.requests), 4)
                    prompt0 = _RecordingLlamaHandler.requests[0]["messages"][1]["content"]
                    self.assertIn("HTTP Test Persona", prompt0)
                    self.assertIn("[notes.txt]", prompt0)
                    self.assertIn("Golden Skyline Static", prompt0)
                    self.assertIn("Effective BPM: 93", prompt0)

                    prompt2 = _RecordingLlamaHandler.requests[2]["messages"][1]["content"]
                    self.assertIn("Acoustic Folk Diary", prompt2)
                    self.assertIn("Warm acoustic imagery", prompt2)
                    self.assertIn("[porch_song.md]", prompt2)

                    prompt3 = _RecordingLlamaHandler.requests[3]["messages"][1]["content"]
                    self.assertIn("Arena Anthem Writer", prompt3)
                    self.assertIn("Anthemic singalong choruses", prompt3)

                    # Delete Lyricist cleans up project activeLyricistId
                    del_req = urllib.request.Request(f"{base}/api/lyricists/{created_lyricists[0]['id']}", method="DELETE")
                    with urllib.request.urlopen(del_req) as resp:
                        self.assertEqual(resp.status, 200)
                        rem = json.loads(resp.read().decode("utf-8"))
                    self.assertEqual(len(rem["lyricists"]), 2)
                finally:
                    httpd.shutdown()
                    httpd.server_close()
        finally:
            mock_llama.shutdown()
            mock_llama.server_close()

    def test_cursor_continue_rhyme_custom_buttons_and_multi_lyricists_simultaneous(self) -> None:
        _RecordingLlamaHandler.requests.clear()
        mock_llama = ThreadingHTTPServer(("127.0.0.1", 0), _RecordingLlamaHandler)
        mock_port = mock_llama.server_address[1]
        threading.Thread(target=mock_llama.serve_forever, daemon=True).start()

        try:
            with tempfile.TemporaryDirectory() as tmp:
                paths = AppPaths.from_root(Path(tmp) / "SongwriterAI")
                paths.ensure_managed_dirs()
                store = ProjectStore(paths)

                # Validation + CRUD for custom AI buttons
                with self.assertRaises(ProjectError):
                    store.create_custom_button("   ", "Some instruction")
                c1 = store.create_custom_button("Finish Chorus", "Make the hook hit harder with end rhymes")
                c2 = store.create_custom_button("Darker Bridge", "")
                self.assertEqual(len(store.list_custom_buttons()), 2)
                long_updated_instr = "Write an 8-line atmospheric bridge with neon rain metaphors, vivid contrast, and strict end rhymes. " * 4
                updated_c1 = store.update_custom_button(c1["id"], "Finish Chorus v2", long_updated_instr)
                self.assertEqual(updated_c1["label"], "Finish Chorus v2")
                self.assertGreater(len(updated_c1["instruction"]), 300)
                self.assertEqual(extract_apply_mode_and_text("Next line", has_selection=False, lyrics_empty=False, action_mode="continue")[0], "append")
                self.assertEqual(extract_apply_mode_and_text("Tighter line", has_selection=True, lyrics_empty=False, action_mode="rewrite")[0], "replace_selection")
                self.assertEqual(extract_apply_mode_and_text("Tighter song", has_selection=False, lyrics_empty=False, action_mode="shorten")[0], "replace_all")
                self.assertEqual(extract_apply_mode_and_text("Rhyme line", has_selection=False, lyrics_empty=False, action_mode="rhymes")[0], "append")
                remaining_btns = store.delete_custom_button(c2["id"])
                self.assertEqual([b["id"] for b in remaining_btns], [c1["id"]])

                # Prompt builder: mid-song cursor continue stops strictly before cursor + anchors rhyme
                full_song = (
                    "[Verse 1]\nMidnight coffee behind the door\n"
                    "[Chorus]\nLater chorus line far below"
                )
                prior_slice = "[Verse 1]\nMidnight coffee behind the door"
                msgs_cursor = build_lyric_messages(
                    mode="continue",
                    brief={"title": "After Hours"},
                    lyrics_text=full_song,
                    prior_context=prior_slice,
                    instrumental_meta={"manualBpm": "93", "manualKey": "C"},
                )
                usr_cursor = msgs_cursor[1]["content"]
                self.assertIn("PRIOR LYRICS BEFORE CURSOR", usr_cursor)
                self.assertIn("Midnight coffee behind the door", usr_cursor)
                self.assertNotIn("Later chorus line far below", usr_cursor)
                self.assertIn('end-rhyme word: "door"', usr_cursor)
                self.assertIn('CRITICAL RHYME RULE: Every generated line MUST rhyme naturally with the preceding line ending in "door"', usr_cursor)

                # Explicit non-rhyme opt-out honored
                msgs_norhyme = build_lyric_messages(
                    mode="continue",
                    brief={"title": "Spoken Piece"},
                    lyrics_text=prior_slice,
                    prior_context=prior_slice,
                    user_instruction="Write unrhymed free verse with no rhyme",
                )
                self.assertIn("Follow the user's explicit non-rhyming instruction.", msgs_norhyme[1]["content"])

                # Custom button mode + 3 simultaneous Lyricists
                lyr_a = {"id": "la", "name": "Noir Voice", "personality": "Gritty rainy streets", "referenceLyrics": [{"title": "a.txt", "source": "file", "text": "Neon puddle glow"}]}
                lyr_b = {"id": "lb", "name": "Hook Smith", "personality": "Short 4-word refrains", "referenceLyrics": [{"title": "b.txt", "source": "file", "text": "Hold on tight"}]}
                lyr_c = {"id": "lc", "name": "Folk Poet", "personality": "Warm acoustic imagery", "referenceLyrics": [{"title": "c.txt", "source": "file", "text": "Pine smoke rises"}]}
                msgs_custom = build_lyric_messages(
                    mode="custom",
                    brief={"title": "Harbor Run"},
                    lyrics_text=prior_slice,
                    prior_context=prior_slice,
                    lyricists=[lyr_a, lyr_b, lyr_c],
                    button_label="Add Gritty Metaphor",
                    button_instruction="Keep it vivid at 93 BPM",
                )
                usr_custom = msgs_custom[1]["content"]
                self.assertIn("Multiple Lyricists Applied Simultaneously (3 personas", usr_custom)
                self.assertIn("Noir Voice", usr_custom)
                self.assertIn("Hook Smith", usr_custom)
                self.assertIn("Folk Poet", usr_custom)
                self.assertIn('Button Label: "Add Gritty Metaphor"', usr_custom)
                self.assertIn("Keep it vivid at 93 BPM", usr_custom)

                # HTTP API verification for /api/custom-buttons & simultaneous activeLyricistIds
                llama_mgr = LlamaServerManager(paths, host="127.0.0.1", port=mock_port)
                httpd, _ = create_server(paths=paths, host="127.0.0.1", port=0, llama_mgr=llama_mgr)
                app_port = httpd.server_address[1]
                threading.Thread(target=httpd.serve_forever, daemon=True).start()
                try:
                    base = f"http://127.0.0.1:{app_port}"
                    created_lyrs = []
                    for name, pers in [("Writer One", "Punchy rhyming verses"), ("Writer Two", "Moody nocturnal synths")]:
                        req = urllib.request.Request(
                            f"{base}/api/lyricists",
                            data=json.dumps({"name": name, "personality": pers}).encode("utf-8"),
                            headers={"Content-Type": "application/json"},
                            method="POST",
                        )
                        with urllib.request.urlopen(req) as resp:
                            created_lyrs.append(json.loads(resp.read().decode("utf-8")))

                    btn_req = urllib.request.Request(
                        f"{base}/api/custom-buttons",
                        data=json.dumps({"label": "Make It Cinematic", "instruction": "Add widescreen imagery"}).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    )
                    with urllib.request.urlopen(btn_req) as resp:
                        self.assertEqual(resp.status, 201)
                        http_btn = json.loads(resp.read().decode("utf-8"))

                    p_req = urllib.request.Request(
                        f"{base}/api/projects",
                        data=json.dumps({"title": "Dual Persona Track"}).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    )
                    with urllib.request.urlopen(p_req) as resp:
                        proj = json.loads(resp.read().decode("utf-8"))

                    save_req = urllib.request.Request(
                        f"{base}/api/projects/{proj['id']}",
                        data=json.dumps(
                            {"activeLyricistIds": [created_lyrs[0]["id"], created_lyrs[1]["id"]]}
                        ).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="PUT",
                    )
                    with urllib.request.urlopen(save_req) as resp:
                        saved_proj = json.loads(resp.read().decode("utf-8"))
                    self.assertEqual(saved_proj["activeLyricistIds"], [created_lyrs[0]["id"], created_lyrs[1]["id"]])

                    gen_req = urllib.request.Request(
                        f"{base}/api/lyrics/generate",
                        data=json.dumps(
                            {
                                "projectId": proj["id"],
                                "mode": "custom",
                                "buttonLabel": http_btn["label"],
                                "buttonInstruction": http_btn["instruction"],
                                "brief": saved_proj["brief"],
                                "lyricsText": full_song,
                                "priorContext": prior_slice,
                            }
                        ).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    )
                    with urllib.request.urlopen(gen_req) as resp:
                        self.assertEqual(resp.status, 200)

                    sent_prompt = _RecordingLlamaHandler.requests[-1]["messages"][1]["content"]
                    self.assertIn("Writer One", sent_prompt)
                    self.assertIn("Writer Two", sent_prompt)
                    self.assertIn('Button Label: "Make It Cinematic"', sent_prompt)
                    self.assertIn("PRIOR LYRICS BEFORE CURSOR", sent_prompt)
                    self.assertNotIn("Later chorus line far below", sent_prompt)

                    del_btn_req = urllib.request.Request(f"{base}/api/custom-buttons/{http_btn['id']}", method="DELETE")
                    with urllib.request.urlopen(del_btn_req) as resp:
                        self.assertEqual(resp.status, 200)
                finally:
                    httpd.shutdown()
                    httpd.server_close()
        finally:
            mock_llama.shutdown()
            mock_llama.server_close()

    def test_browse_ok_full_song_and_custom_personality_shape_ai_model(self) -> None:
        _RecordingLlamaHandler.requests.clear()
        mock_llama = ThreadingHTTPServer(("127.0.0.1", 0), _RecordingLlamaHandler)
        mock_port = mock_llama.server_address[1]
        threading.Thread(target=mock_llama.serve_forever, daemon=True).start()

        try:
            with tempfile.TemporaryDirectory() as tmp:
                paths = AppPaths.from_root(Path(tmp) / "SongwriterAI")
                paths.ensure_managed_dirs()
                llama_mgr = LlamaServerManager(paths, host="127.0.0.1", port=mock_port)
                httpd, _ = create_server(paths=paths, host="127.0.0.1", port=0, llama_mgr=llama_mgr)
                app_port = httpd.server_address[1]
                threading.Thread(target=httpd.serve_forever, daemon=True).start()

                try:
                    base = f"http://127.0.0.1:{app_port}"
                    full_song_text = "\n".join(
                        [
                            "[Verse 1]",
                            "Sodium streetlights flicker over wet cobblestone",
                            "Checking old voice memos sitting by the payphone",
                            *[f"Filler verse detail line {i} tracing midnight avenues" for i in range(1, 55)],
                            "[Chorus]",
                            "CHORUS_MOTIF_HOLD_THE_SIGNAL through the static haze",
                            "Counting every milestone in these winter days",
                            "[Outro]",
                            "OUTRO_TAGLINE_FADED_RADIO until morning stays",
                        ]
                    )
                    # Simulate Browse -> + Add or write new lyrics -> OK saving manual reference
                    ref_req = urllib.request.Request(
                        f"{base}/api/lyricist-references",
                        data=json.dumps({"title": "Midnight Signal Song", "source": "manual", "text": full_song_text}).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    )
                    with urllib.request.urlopen(ref_req) as resp:
                        self.assertEqual(resp.status, 201)
                        saved_ref = json.loads(resp.read().decode("utf-8"))

                    arbitrary_personality = "CUSTOM_RULE_BLUE_HOUR: 3rd-person observant storytelling, wet neon sensory details, zero clichés"
                    lyr_req = urllib.request.Request(
                        f"{base}/api/lyricists",
                        data=json.dumps(
                            {
                                "name": "Blue Hour Chronicler",
                                "personality": arbitrary_personality,
                                "referenceLyrics": [saved_ref],
                            }
                        ).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    )
                    with urllib.request.urlopen(lyr_req) as resp:
                        self.assertEqual(resp.status, 201)
                        created_lyr = json.loads(resp.read().decode("utf-8"))

                    p_req = urllib.request.Request(
                        f"{base}/api/projects",
                        data=json.dumps({"title": "Rainy Station"}).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    )
                    with urllib.request.urlopen(p_req) as resp:
                        proj = json.loads(resp.read().decode("utf-8"))

                    gen_req = urllib.request.Request(
                        f"{base}/api/lyrics/generate",
                        data=json.dumps(
                            {
                                "projectId": proj["id"],
                                "mode": "hook",
                                "brief": proj["brief"],
                                "lyricsText": "[Verse 1]\nPlatform bench stays cold until the express rolls by",
                                "activeLyricistIds": [created_lyr["id"]],
                                "instruction": "Write a chorus matching my Lyricist personality and uploaded reference song",
                            }
                        ).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    )
                    with urllib.request.urlopen(gen_req) as resp:
                        self.assertEqual(resp.status, 200)

                    msgs = _RecordingLlamaHandler.requests[-1]["messages"]
                    sys_msg = msgs[0]["content"]
                    usr_msg = msgs[1]["content"]
                    self.assertIn("strictly obey EVERY Personality directive", sys_msg)
                    self.assertIn(arbitrary_personality, usr_msg)
                    # Both Verse opening AND Outro/tail of long full-song reference must reach Llama
                    self.assertIn("Sodium streetlights flicker over wet cobblestone", usr_msg)
                    self.assertIn("OUTRO_TAGLINE_FADED_RADIO", usr_msg)
                finally:
                    httpd.shutdown()
                    httpd.server_close()
        finally:
            mock_llama.shutdown()
            mock_llama.server_close()



