import json
import tempfile
import threading
import unittest
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from app.config import AppPaths
from app.llama_manager import LlamaServerManager
from app.server import create_server


class _MockLlamaHandler(BaseHTTPRequestHandler):
    last_chat_payload: dict | None = None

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
            body_raw = self.rfile.read(length)
            try:
                _MockLlamaHandler.last_chat_payload = json.loads(body_raw.decode("utf-8"))
            except Exception:
                _MockLlamaHandler.last_chat_payload = None
            body_decoded = _MockLlamaHandler.last_chat_payload or {}
            user_prompt_text = ""
            for msg in body_decoded.get("messages") or []:
                if msg.get("role") == "user":
                    user_prompt_text = str(msg.get("content") or "")
            if "MULTI-SHEET TARGETING RULES" in user_prompt_text:
                reply_content = "[SHEET:sheet-1]\nUpdated Verse 1\n[SHEET:sheet-2]\nUpdated Chorus 2\n[SHEET:sheet-3]\nMinimized Sheet Ignored"
            else:
                reply_content = "Rain taps soft against the glass\n---OPTION---\nShadows stretch across the dash"
            raw = json.dumps(
                {
                    "model": "mock-qwen3-4b",
                    "choices": [
                        {
                            "message": {
                                "role": "assistant",
                                "content": reply_content,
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


class TestMockedLlamaIntegration(unittest.TestCase):
    def test_end_to_end_http_and_mocked_llama_bridge(self) -> None:
        mock_llama = ThreadingHTTPServer(("127.0.0.1", 0), _MockLlamaHandler)
        mock_port = mock_llama.server_address[1]
        mock_thread = threading.Thread(target=mock_llama.serve_forever, daemon=True)
        mock_thread.start()

        try:
            with tempfile.TemporaryDirectory() as tmp:
                paths = AppPaths.from_root(Path(tmp) / "SongwriterAI")
                paths.ensure_managed_dirs()
                paths.llama_dir.mkdir(parents=True, exist_ok=True)
                (paths.llama_dir / "llama-server.exe").write_bytes(b"stub")
                paths.default_model_path().write_bytes(b"GGUF-stub")
                # Also write a small source file to test /api/source-review and copy static UI assets
                import shutil

                (paths.root / "README.md").write_text("# Test Readme\n", encoding="utf-8")
                real_static = Path(__file__).resolve().parents[1] / "app" / "static"
                shutil.copytree(real_static, paths.static_dir, dirs_exist_ok=True)

                llama_mgr = LlamaServerManager(paths, host="127.0.0.1", port=mock_port)
                httpd, _ctx = create_server(paths=paths, host="127.0.0.1", port=0, llama_mgr=llama_mgr)
                app_port = httpd.server_address[1]
                app_thread = threading.Thread(target=httpd.serve_forever, daemon=True)
                app_thread.start()

                try:
                    base = f"http://127.0.0.1:{app_port}"

                    # 1. Create project
                    req = urllib.request.Request(
                        f"{base}/api/projects",
                        data=json.dumps({"title": "Mocked Test"}).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    )
                    with urllib.request.urlopen(req) as resp:
                        self.assertEqual(resp.status, 201)
                        proj = json.loads(resp.read().decode("utf-8"))

                    # 2. Run multi-alternative rewrite generation against mocked llama-server
                    gen_req = urllib.request.Request(
                        f"{base}/api/lyrics/generate",
                        data=json.dumps(
                            {
                                "mode": "rewrite",
                                "brief": proj["brief"],
                                "lyricsText": "[Verse 1]\nNeon fades along the road\n",
                                "selectedText": "Neon fades along the road",
                                "lockedLines": [],
                                "numAlternatives": 2,
                                "instruction": "Sharper imagery",
                            }
                        ).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    )
                    with urllib.request.urlopen(gen_req) as resp:
                        self.assertEqual(resp.status, 200)
                        gen = json.loads(resp.read().decode("utf-8"))
                        self.assertEqual(len(gen["suggestions"]), 2)
                        self.assertIn("Rain taps soft", gen["suggestions"][0])

                    # 2b. Run right-click next_line generation with priorContext
                    next_req = urllib.request.Request(
                        f"{base}/api/lyrics/generate",
                        data=json.dumps(
                            {
                                "mode": "next_line",
                                "brief": proj["brief"],
                                "priorContext": "[Verse 1]\nNeon fades along the road\n",
                                "lyricsText": "[Verse 1]\nNeon fades along the road\n\n[Chorus]\n",
                                "lockedLines": [],
                                "numAlternatives": 1,
                                "instruction": "",
                            }
                        ).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    )
                    with urllib.request.urlopen(next_req) as resp:
                        self.assertEqual(resp.status, 200)
                        next_gen = json.loads(resp.read().decode("utf-8"))
                        self.assertEqual(len(next_gen["suggestions"]), 1)

                    # 2c. Upload reference audio with analyzed vibe, stream it, and verify AI prompt applies it
                    from tests.test_unit_projects_and_lyrics import make_minimal_wav

                    ref_upload_req = urllib.request.Request(
                        f"{base}/api/projects/{proj['id']}/references",
                        data=make_minimal_wav(),
                        headers={
                            "X-Filename": "night_synth.wav",
                            "X-Reference-Analysis": urllib.request.quote(
                                json.dumps({"vibeSummary": "~90 BPM · slow / atmospheric · warm / low-mid rich", "estimatedBpm": 90})
                            ),
                        },
                        method="POST",
                    )
                    with urllib.request.urlopen(ref_upload_req) as resp:
                        self.assertEqual(resp.status, 200)
                        proj_with_ref = json.loads(resp.read().decode("utf-8"))
                        self.assertEqual(len(proj_with_ref["audioReferences"]), 1)

                    ref_id = proj_with_ref["audioReferences"][0]["id"]
                    with urllib.request.urlopen(f"{base}/api/projects/{proj['id']}/references/{ref_id}") as resp:
                        self.assertEqual(resp.status, 200)
                        self.assertTrue(resp.read().startswith(b"RIFF"))

                    ref_gen_req = urllib.request.Request(
                        f"{base}/api/lyrics/generate",
                        data=json.dumps(
                            {
                                "mode": "continue",
                                "projectId": proj["id"],
                                "brief": proj["brief"],
                                "lyricsText": "[Verse 1]\nMidnight hums outside\n",
                                "lockedLines": [],
                                "numAlternatives": 1,
                            }
                        ).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    )
                    with urllib.request.urlopen(ref_gen_req) as resp:
                        self.assertEqual(resp.status, 200)
                    captured_prompt = json.dumps(_MockLlamaHandler.last_chat_payload or {})
                    self.assertIn("night_synth.wav", captured_prompt)
                    self.assertIn("slow / atmospheric", captured_prompt)

                    # 2d. Upload Album Artwork image with 3x3 regionNotes, update via PUT, and verify Co-writer prompt receives locked description + 2D crop focus
                    art_req = urllib.request.Request(
                        f"{base}/api/projects/{proj['id']}/image",
                        data=b"\x89PNG\r\n\x1a\n" + b"\x00" * 32,
                        headers={
                            "X-Filename": "midnight_cover.png",
                            "X-Image-Type": "image/png",
                            "X-Image-Analysis": urllib.request.quote(
                                json.dumps(
                                    {
                                        "width": 2048,
                                        "height": 2048,
                                        "dimensionsText": "(2048x2048)",
                                        "description": "moody / dim atmosphere · neon violet & magenta dusk",
                                        "regionNotes": {"top-left": "bright glow, cool blue & cyan"},
                                        "vibeSummary": "moody / dim atmosphere · neon violet & magenta dusk (2048x2048)",
                                    }
                                )
                            ),
                        },
                        method="POST",
                    )
                    with urllib.request.urlopen(art_req) as resp:
                        self.assertEqual(resp.status, 200)
                        proj_with_art = json.loads(resp.read().decode("utf-8"))
                        self.assertEqual(proj_with_art["imageReference"]["status"], "ready")

                    art_put_req = urllib.request.Request(
                        f"{base}/api/projects/{proj['id']}/image",
                        data=json.dumps(
                            {
                                "description": "Neon diner window in pouring rain",
                                "userLockedDescription": True,
                                "displayName": "FORGED_SHOULD_IGNORE.png",
                                "dimensionsText": "(1x1)",
                                "crop": {"zoom": 2.4, "panX": 0.45, "panY": 0.45},
                                "metaOrder": ["description", "filename"],
                            }
                        ).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="PUT",
                    )
                    with urllib.request.urlopen(art_put_req) as resp:
                        self.assertEqual(resp.status, 200)
                        updated_art_proj = json.loads(resp.read().decode("utf-8"))
                        self.assertEqual(updated_art_proj["imageReference"]["displayName"], "midnight_cover.png")
                        self.assertEqual(updated_art_proj["imageReference"]["analysis"]["dimensionsText"], "(2048x2048)")
                        self.assertEqual(updated_art_proj["imageReference"]["analysis"]["description"], "Neon diner window in pouring rain")
                        self.assertTrue(updated_art_proj["imageReference"]["userLockedDescription"])
                        self.assertEqual(updated_art_proj["imageReference"]["metaOrder"], ["description", "filename"])

                    with urllib.request.urlopen(f"{base}/api/projects/{proj['id']}/image") as resp:
                        self.assertEqual(resp.status, 200)
                        self.assertEqual(resp.headers.get("Content-Type"), "image/png")
                        self.assertTrue(resp.read().startswith(b"\x89PNG"))

                    art_gen_req = urllib.request.Request(
                        f"{base}/api/lyrics/generate",
                        data=json.dumps(
                            {
                                "mode": "continue",
                                "projectId": proj["id"],
                                "brief": proj["brief"],
                                "lyricsText": "[Verse 1]\nNeon signs reflect in puddles\n",
                                "lockedLines": [],
                                "numAlternatives": 1,
                            }
                        ).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    )
                    with urllib.request.urlopen(art_gen_req) as resp:
                        self.assertEqual(resp.status, 200)
                    art_prompt = json.dumps(_MockLlamaHandler.last_chat_payload or {})
                    self.assertIn("midnight_cover.png (2048x2048)", art_prompt)
                    self.assertIn("USER-LOCKED DESCRIPTION (STRICTLY AUTHORITATIVE): Neon diner window in pouring rain", art_prompt)
                    self.assertIn("Active Cropped Focus: Zoomed 2.40x", art_prompt)
                    self.assertIn("Focused Cropped Region (top-left): bright glow, cool blue & cyan", art_prompt)

                    # 3. Source review endpoint excludes models and binaries
                    with urllib.request.urlopen(f"{base}/api/source-review") as resp:
                        self.assertEqual(resp.status, 200)
                        review_txt = resp.read().decode("utf-8")
                        self.assertIn("FILE: README.md", review_txt)
                        self.assertNotIn("Qwen3-4B-Q4_K_M.gguf", review_txt)
                        self.assertNotIn("llama-server.exe", review_txt)

                    # 4. Diagnostics reports real inference passed (via mock server)
                    with urllib.request.urlopen(f"{base}/api/diagnostics") as resp:
                        diag = json.loads(resp.read().decode("utf-8"))
                        self.assertEqual(diag["llama"]["state"], "Real inference passed")

                    # 5. Blank project defaults + Instrumental BPM/Key auto-detection + Manual override precedence + FLAC streaming
                    blank_req = urllib.request.Request(
                        f"{base}/api/projects",
                        data=json.dumps({}).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    )
                    with urllib.request.urlopen(blank_req) as resp:
                        self.assertEqual(resp.status, 201)
                        blank_proj = json.loads(resp.read().decode("utf-8"))
                        self.assertEqual(blank_proj["brief"]["title"], "")
                        self.assertEqual(blank_proj["lyricsText"], "")

                    # Upload synthesized 120 BPM C maj WAV instrumental
                    import io
                    import math
                    import struct
                    import wave

                    sr = 22050
                    buf = io.BytesIO()
                    with wave.open(buf, "wb") as wf:
                        wf.setnchannels(1)
                        wf.setsampwidth(2)
                        wf.setframerate(sr)
                        raw_frames = bytearray()
                        for i in range(int(sr * 6.0)):
                            t = i / sr
                            chord = (
                                math.sin(2 * math.pi * 261.63 * t)
                                + math.sin(2 * math.pi * 329.63 * t)
                                + math.sin(2 * math.pi * 392.00 * t)
                            ) / 3.0
                            bp = t % 0.5  # 120 BPM
                            kick = math.sin(2 * math.pi * 65.0 * bp) * math.exp(-bp * 28.0) if bp < 0.25 else 0.0
                            raw_frames.extend(struct.pack("<h", int(max(-0.98, min(0.98, 0.35 * chord + 0.55 * kick)) * 32000)))
                        wf.writeframes(bytes(raw_frames))

                    inst_req = urllib.request.Request(
                        f"{base}/api/projects/{blank_proj['id']}/instrumental",
                        data=buf.getvalue(),
                        headers={"X-Filename": "c_maj_120.wav", "X-Audio-Type": "audio/wav"},
                        method="POST",
                    )
                    with urllib.request.urlopen(inst_req) as resp:
                        inst_proj = json.loads(resp.read().decode("utf-8"))
                        self.assertEqual(inst_proj["instrumental"]["estimatedKey"], "C maj")
                        self.assertLessEqual(abs(inst_proj["instrumental"]["estimatedBpm"] - 120), 2)

                    # Verify detected BPM & Key flow to AI prompt automatically
                    auto_gen = urllib.request.Request(
                        f"{base}/api/lyrics/generate",
                        data=json.dumps(
                            {
                                "mode": "next_line",
                                "projectId": blank_proj["id"],
                                "brief": blank_proj["brief"],
                                "priorContext": "[Verse]\nCold coffee on the kitchen floor\n",
                                "lyricsText": "[Verse]\nCold coffee on the kitchen floor\n",
                                "lockedLines": [],
                            }
                        ).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    )
                    with urllib.request.urlopen(auto_gen) as resp:
                        self.assertEqual(resp.status, 200)
                    auto_prompt = json.dumps(_MockLlamaHandler.last_chat_payload or {})
                    self.assertIn("Auto-detected", auto_prompt)
                    self.assertIn("C maj", auto_prompt)

                    # Now apply Manual BPM & Key override and confirm manual overrides win
                    put_req = urllib.request.Request(
                        f"{base}/api/projects/{blank_proj['id']}",
                        data=json.dumps({"instrumental": {"manualBpm": "84", "manualKey": "Dm"}}).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="PUT",
                    )
                    with urllib.request.urlopen(put_req) as resp:
                        saved_override = json.loads(resp.read().decode("utf-8"))
                        self.assertEqual(saved_override["instrumental"]["manualBpm"], "84")
                        self.assertEqual(saved_override["instrumental"]["manualKey"], "Dm")

                    override_gen = urllib.request.Request(
                        f"{base}/api/lyrics/generate",
                        data=json.dumps(
                            {
                                "mode": "continue",
                                "projectId": blank_proj["id"],
                                "brief": saved_override["brief"],
                                "lyricsText": "[Verse]\nCold coffee on the kitchen floor\n",
                                "lockedLines": [],
                                "numAlternatives": 1,
                            }
                        ).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    )
                    with urllib.request.urlopen(override_gen) as resp:
                        self.assertEqual(resp.status, 200)
                    override_prompt = json.dumps(_MockLlamaHandler.last_chat_payload or {})
                    self.assertIn("Effective BPM: 84 (Manual Override", override_prompt)
                    self.assertIn("Effective Key: Dm (Manual Override", override_prompt)

                    # Verify FLAC reference upload & proper audio/flac streaming header
                    flac_req = urllib.request.Request(
                        f"{base}/api/projects/{blank_proj['id']}/references",
                        data=b"fLaC" + b"\x00" * 64,
                        headers={"X-Filename": "demo.flac", "X-Audio-Type": "audio/flac"},
                        method="POST",
                    )
                    with urllib.request.urlopen(flac_req) as resp:
                        flac_proj = json.loads(resp.read().decode("utf-8"))
                        flac_id = flac_proj["audioReferences"][0]["id"]
                    with urllib.request.urlopen(f"{base}/api/projects/{blank_proj['id']}/references/{flac_id}") as resp:
                        self.assertEqual(resp.status, 200)
                        self.assertEqual(resp.headers.get("Content-Type"), "audio/flac")

                    # 6. Partial Manual BPM lock (keep auto-detected C maj) + multi-line next_line contextual rhyming
                    partial_put = urllib.request.Request(
                        f"{base}/api/projects/{blank_proj['id']}",
                        data=json.dumps({"instrumental": {"manualBpm": "74", "manualKey": ""}}).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="PUT",
                    )
                    with urllib.request.urlopen(partial_put) as resp:
                        partial_proj = json.loads(resp.read().decode("utf-8"))
                        self.assertEqual(partial_proj["instrumental"]["manualBpm"], "74")
                        self.assertEqual(partial_proj["instrumental"]["manualKey"], "")
                        self.assertEqual(partial_proj["instrumental"]["estimatedKey"], "C maj")

                    multi_prior = (
                        "[Verse 1]\n"
                        "Cold coffee on the kitchen floor\n"
                        "Keys hanging by the wooden door\n\n"
                        "[Verse 2]\n"
                        "Streetlamp hums beneath the rain"
                    )
                    next_ctx_req = urllib.request.Request(
                        f"{base}/api/lyrics/generate",
                        data=json.dumps(
                            {
                                "mode": "next_line",
                                "projectId": blank_proj["id"],
                                "brief": partial_proj["brief"],
                                "instrumental": partial_proj["instrumental"],
                                "priorContext": multi_prior,
                                "lyricsText": multi_prior + "\n\n[Outro]\nLine after cursor",
                                "lockedLines": [],
                                "numAlternatives": 1,
                            }
                        ).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    )
                    with urllib.request.urlopen(next_ctx_req) as resp:
                        self.assertEqual(resp.status, 200)
                    ctx_prompt = json.dumps(_MockLlamaHandler.last_chat_payload or {})
                    self.assertIn("Effective BPM: 74 (Manual Override (Locked)", ctx_prompt)
                    self.assertIn("Slow ballad tempo", ctx_prompt)
                    self.assertIn("Effective Key: C maj (Auto-detected", ctx_prompt)
                    self.assertIn("Keys hanging by the wooden door", ctx_prompt)
                    self.assertIn('end-rhyme word: \\"rain\\"', ctx_prompt)
                    self.assertNotIn("Line after cursor", ctx_prompt)

                    # Lock Manual Key as well and test rhymes mode
                    key_put = urllib.request.Request(
                        f"{base}/api/projects/{blank_proj['id']}",
                        data=json.dumps({"instrumental": {"manualBpm": "74", "manualKey": "F#m"}}).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="PUT",
                    )
                    with urllib.request.urlopen(key_put) as resp:
                        key_proj = json.loads(resp.read().decode("utf-8"))
                        self.assertEqual(key_proj["instrumental"]["manualKey"], "F#m")

                    rhyme_req = urllib.request.Request(
                        f"{base}/api/lyrics/generate",
                        data=json.dumps(
                            {
                                "mode": "rhymes",
                                "projectId": blank_proj["id"],
                                "brief": key_proj["brief"],
                                "instrumental": key_proj["instrumental"],
                                "lyricsText": multi_prior,
                                "lockedLines": [],
                            }
                        ).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    )
                    with urllib.request.urlopen(rhyme_req) as resp:
                        self.assertEqual(resp.status, 200)
                    rhyme_prompt = json.dumps(_MockLlamaHandler.last_chat_payload or {})
                    self.assertIn("Effective Key: F#m (Manual Override (Locked)", rhyme_prompt)
                    self.assertIn("Minor tonality (F#m)", rhyme_prompt)
                    self.assertIn('anchoring \\"rain\\"', rhyme_prompt)

                    # Clear manual locks and confirm revert to Auto-detected
                    clear_put = urllib.request.Request(
                        f"{base}/api/projects/{blank_proj['id']}",
                        data=json.dumps({"instrumental": {"manualBpm": "", "manualKey": ""}}).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="PUT",
                    )
                    with urllib.request.urlopen(clear_put) as resp:
                        cleared_proj = json.loads(resp.read().decode("utf-8"))
                        self.assertEqual(cleared_proj["instrumental"]["manualBpm"], "")
                        self.assertEqual(cleared_proj["instrumental"]["manualKey"], "")

                    # 7. Verify static UI serves Enter-to-lock BPM/Key/Title, resize handle, and right-click next-line hooks
                    with urllib.request.urlopen(f"{base}/") as resp:
                        self.assertEqual(resp.status, 200)
                        html_txt = resp.read().decode("utf-8")
                        self.assertIn('id="inputManualBpm"', html_txt)
                        self.assertIn('id="inputManualKey"', html_txt)
                        self.assertIn('id="titleLockItem"', html_txt)
                        self.assertIn('id="bpmLockItem"', html_txt)
                        self.assertIn('id="keyLockItem"', html_txt)
                        self.assertIn('id="lyricWidthResizeHandle"', html_txt)
                        self.assertNotIn('id="tempoLockStatus"', html_txt)
                        self.assertNotIn('id="tempoFallbackText"', html_txt)
                        self.assertNotIn('id="titleLockStatus"', html_txt)
                        self.assertIn('id="ctxGenerateNext"', html_txt)
                    with urllib.request.urlopen(f"{base}/app.js") as resp:
                        self.assertEqual(resp.status, 200)
                        js_txt = resp.read().decode("utf-8")
                        self.assertIn("commitManualTempoAndKey", js_txt)
                        self.assertIn("renderTempoKeySummary", js_txt)
                        self.assertIn('e.key === "Enter"', js_txt)
                        self.assertIn("openAudioRefLyricsModal", js_txt)

                    # 8. Multi-reference upload (up to 3), PUT per-reference locked text, edit isolation, and 1-to-1 AI & Lyricist delivery
                    for fname, payload in [("second_ref.ogg", b"OggS" + b"\x00" * 64), ("third_ref.mp3", b"ID3" + b"\x00" * 64)]:
                        up_req = urllib.request.Request(
                            f"{base}/api/projects/{blank_proj['id']}/references",
                            data=payload,
                            headers={"X-Filename": fname, "X-Audio-Type": "audio/mpeg"},
                            method="POST",
                        )
                        with urllib.request.urlopen(up_req) as resp:
                            self.assertEqual(resp.status, 200)
                            blank_proj = json.loads(resp.read().decode("utf-8"))
                    self.assertEqual(len(blank_proj["audioReferences"]), 3)

                    r_first, r_second, r_third = blank_proj["audioReferences"]
                    ref1_lyrics = "[Verse]\nRain on the freight train roof\nRusty lantern telling the truth"
                    ref3_lyrics = "[Chorus]\nPaperwings above the bay\nBurn the map and sail away"

                    for rid, body_txt in [(r_first["id"], ref1_lyrics), (r_third["id"], ref3_lyrics)]:
                        lock_req = urllib.request.Request(
                            f"{base}/api/projects/{blank_proj['id']}/references/{rid}",
                            data=json.dumps({"lyricsText": body_txt}).encode("utf-8"),
                            headers={"Content-Type": "application/json"},
                            method="PUT",
                        )
                        with urllib.request.urlopen(lock_req) as resp:
                            self.assertEqual(resp.status, 200)
                            blank_proj = json.loads(resp.read().decode("utf-8"))

                    self.assertEqual(blank_proj["audioReferences"][0]["lyricsText"], ref1_lyrics)
                    self.assertEqual(blank_proj["audioReferences"][1]["lyricsText"], "")
                    self.assertEqual(blank_proj["audioReferences"][2]["lyricsText"], ref3_lyrics)

                    # Edit Ref #1 text and confirm GET persists it accurately while leaving Ref #3 untouched
                    ref1_updated = "[Verse]\nSteel tracks humming in the cold\nStories never left untold"
                    edit_req = urllib.request.Request(
                        f"{base}/api/projects/{blank_proj['id']}/references/{r_first['id']}",
                        data=json.dumps({"lyricsText": ref1_updated}).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="PUT",
                    )
                    with urllib.request.urlopen(edit_req) as resp:
                        self.assertEqual(resp.status, 200)
                    with urllib.request.urlopen(f"{base}/api/projects/{blank_proj['id']}") as resp:
                        fetched_proj = json.loads(resp.read().decode("utf-8"))
                    self.assertEqual(fetched_proj["audioReferences"][0]["lyricsText"], ref1_updated)
                    self.assertEqual(fetched_proj["audioReferences"][2]["lyricsText"], ref3_lyrics)

                    # Generate AI lyrics with an active Lyricist persona + 3 Audio References and assert 1-to-1 prompt accuracy
                    ref_ai_req = urllib.request.Request(
                        f"{base}/api/lyrics/generate",
                        data=json.dumps(
                            {
                                "mode": "continue",
                                "projectId": blank_proj["id"],
                                "brief": fetched_proj["brief"],
                                "instrumental": fetched_proj["instrumental"],
                                "lyricists": [
                                    {"id": "lyr_x", "name": "Midnight Poet", "personality": "Rich visual couplets"}
                                ],
                                "lyricsText": "[Verse 1]\nPlatform empty after two",
                                "lockedLines": [],
                                "numAlternatives": 1,
                            }
                        ).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    )
                    with urllib.request.urlopen(ref_ai_req) as resp:
                        self.assertEqual(resp.status, 200)
                    ref_ai_prompt = json.dumps(_MockLlamaHandler.last_chat_payload or {})
                    self.assertIn("Audio Reference #1", ref_ai_prompt)
                    self.assertIn("Audio Reference #2", ref_ai_prompt)
                    self.assertIn("Audio Reference #3", ref_ai_prompt)
                    self.assertIn("Steel tracks humming in the cold", ref_ai_prompt)
                    self.assertIn("Paperwings above the bay", ref_ai_prompt)
                    self.assertIn("AUDIO REFERENCE AWARENESS FOR ALL ACTIVE LYRICIST PERSONAS", ref_ai_prompt)
                    self.assertNotIn("Rain on the freight train roof", ref_ai_prompt)

                    # 9. Unrestricted Ask AI 'prompt' mode via HTTP with & without Lyricists -> max_tokens >= 768 + literal instruction + full 1-to-1 context
                    direct_prompt_req = urllib.request.Request(
                        f"{base}/api/lyrics/generate",
                        data=json.dumps(
                            {
                                "mode": "prompt",
                                "projectId": blank_proj["id"],
                                "brief": fetched_proj["brief"],
                                "instrumental": fetched_proj["instrumental"],
                                "lyricists": [
                                    {"id": "lyr_x", "name": "Midnight Poet", "personality": "Rich visual couplets"}
                                ],
                                "lyricsText": "[Verse 1]\nPlatform empty after two",
                                "priorContext": "[Verse 1]\nPlatform empty after two",
                                "instruction": "Write an entire 8-line Bridge fusing Audio Reference #1 steel tracks with Audio Reference #3 paperwings",
                                "numAlternatives": 1,
                            }
                        ).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    )
                    with urllib.request.urlopen(direct_prompt_req) as resp:
                        self.assertEqual(resp.status, 200)
                    payload_with_lyr = _MockLlamaHandler.last_chat_payload or {}
                    self.assertGreaterEqual(payload_with_lyr.get("max_tokens", 0), 768)
                    dumped_with_lyr = json.dumps(payload_with_lyr)
                    self.assertIn("DIRECT USER PROMPT MODE (100% LITERAL EXECUTION", dumped_with_lyr)
                    self.assertIn("Write an entire 8-line Bridge fusing Audio Reference #1 steel tracks", dumped_with_lyr)
                    self.assertIn("Midnight Poet", dumped_with_lyr)
                    self.assertIn("Steel tracks humming in the cold", dumped_with_lyr)
                    self.assertIn("Paperwings above the bay", dumped_with_lyr)

                    # Without any Lyricist applied
                    direct_no_lyr_req = urllib.request.Request(
                        f"{base}/api/lyrics/generate",
                        data=json.dumps(
                            {
                                "mode": "prompt",
                                "projectId": blank_proj["id"],
                                "brief": fetched_proj["brief"],
                                "instrumental": fetched_proj["instrumental"],
                                "lyricists": [],
                                "lyricsText": "[Verse 1]\nPlatform empty after two",
                                "instruction": "Output 5 unrhymed atmospheric lines referencing ONLY Audio Reference #3",
                                "numAlternatives": 1,
                            }
                        ).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    )
                    with urllib.request.urlopen(direct_no_lyr_req) as resp:
                        self.assertEqual(resp.status, 200)
                    payload_no_lyr = _MockLlamaHandler.last_chat_payload or {}
                    self.assertGreaterEqual(payload_no_lyr.get("max_tokens", 0), 768)
                    dumped_no_lyr = json.dumps(payload_no_lyr)
                    self.assertIn("No Lyricist persona is applied", dumped_no_lyr)
                    self.assertIn("Output 5 unrhymed atmospheric lines referencing ONLY Audio Reference #3", dumped_no_lyr)

                    # 10. PUT /api/projects/<pid>/instrumental & /references/<rid> lock vibes persistently
                    inst_put = urllib.request.Request(
                        f"{base}/api/projects/{blank_proj['id']}/instrumental",
                        data=json.dumps(
                            {
                                "vibeSummary": "108 BPM · Em · deep analog pulse",
                                "userLockedVibe": True,
                                "lyricsText": "[Verse]\nMain beat groove cue",
                            }
                        ).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="PUT",
                    )
                    with urllib.request.urlopen(inst_put) as resp:
                        self.assertEqual(resp.status, 200)
                        locked_inst_proj = json.loads(resp.read().decode("utf-8"))
                        self.assertTrue(locked_inst_proj["instrumental"]["userLockedVibe"])
                        self.assertEqual(locked_inst_proj["instrumental"]["vibeSummary"], "108 BPM · Em · deep analog pulse")
                        self.assertEqual(locked_inst_proj["instrumental"]["lyricsText"], "[Verse]\nMain beat groove cue")

                    ref_vibe_put = urllib.request.Request(
                        f"{base}/api/projects/{blank_proj['id']}/references/{r_first['id']}",
                        data=json.dumps(
                            {
                                "vibeSummary": "92 BPM · Am · gritty tape drums",
                                "userLockedVibe": True,
                            }
                        ).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="PUT",
                    )
                    with urllib.request.urlopen(ref_vibe_put) as resp:
                        self.assertEqual(resp.status, 200)
                        locked_ref_proj = json.loads(resp.read().decode("utf-8"))
                        self.assertTrue(locked_ref_proj["audioReferences"][0]["userLockedVibe"])
                        self.assertEqual(locked_ref_proj["audioReferences"][0]["analysis"]["vibeSummary"], "92 BPM · Am · gritty tape drums")
                        self.assertEqual(locked_ref_proj["audioReferences"][0]["lyricsText"], ref1_updated)

                    # 11. Multi-sheet POST /api/lyrics/generate returns sheetUpdates and strictly excludes minimized sheets
                    multi_sheet_req = urllib.request.Request(
                        f"{base}/api/lyrics/generate",
                        data=json.dumps(
                            {
                                "mode": "prompt",
                                "projectId": blank_proj["id"],
                                "brief": locked_ref_proj["brief"],
                                "activeSheetId": "sheet-1",
                                "visibleSheets": [
                                    {"id": "sheet-1", "sheetNumber": 1, "lyricsText": "[Verse 1]\nOriginal S1", "minimized": False},
                                    {"id": "sheet-2", "sheetNumber": 2, "lyricsText": "[Chorus]\nOriginal S2", "minimized": False},
                                    {"id": "sheet-3", "sheetNumber": 3, "lyricsText": "SECRET MINIMIZED SHEET", "minimized": True},
                                ],
                                "lyricsText": "[Verse 1]\nOriginal S1",
                                "instruction": "Update Sheet 1 and Sheet 2 simultaneously",
                                "numAlternatives": 1,
                            }
                        ).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    )
                    with urllib.request.urlopen(multi_sheet_req) as resp:
                        self.assertEqual(resp.status, 200)
                        multi_res = json.loads(resp.read().decode("utf-8"))
                    self.assertEqual(
                        {u["sheetId"]: u["lyrics"] for u in (multi_res.get("sheetUpdates") or [])},
                        {"sheet-1": "Updated Verse 1", "sheet-2": "Updated Chorus 2"},
                    )
                    multi_payload_dump = json.dumps(_MockLlamaHandler.last_chat_payload or {})
                    self.assertIn("108 BPM", multi_payload_dump)
                    self.assertIn("gritty tape drums", multi_payload_dump)
                    self.assertNotIn("SECRET MINIMIZED SHEET", multi_payload_dump)
                finally:
                    httpd.shutdown()
                    httpd.server_close()
        finally:
            mock_llama.shutdown()
            mock_llama.server_close()


