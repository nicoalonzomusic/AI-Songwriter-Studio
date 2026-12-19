import base64
import json
import re
import shutil
import struct
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path

from app.ai_router import inspect_gguf_metadata
from app.config import AppPaths
from app.server import create_server


def _write_synthetic_gguf(
    path: Path,
    *,
    arch: str = "qwen3",
    name: str = "Future-Model-X",
    ctx_len: int = 32768,
    chat_template: str = "{% for m in messages %}<tool_call>{{ m.content }}{% endfor %}",
) -> None:
    """Create a valid minimal GGUF v3 binary header with KV metadata."""
    def _s(txt: str) -> bytes:
        b = txt.encode("utf-8")
        return struct.pack("<Q", len(b)) + b

    kvs = [
        ("general.architecture", 8, _s(arch)),
        ("general.name", 8, _s(name)),
        (f"{arch}.context_length", 4, struct.pack("<I", ctx_len)),
        ("tokenizer.chat_template", 8, _s(chat_template)),
    ]
    buf = bytearray()
    buf += b"GGUF"
    buf += struct.pack("<IQQ", 3, 0, len(kvs))
    for k, vtype, payload in kvs:
        buf += _s(k)
        buf += struct.pack("<I", vtype)
        buf += payload
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(bytes(buf))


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


class AiWorkspaceAndRouterTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name) / "app_root"
        self.paths = AppPaths.from_root(self.root)
        self.paths.ensure_managed_dirs()
        static_src = Path(__file__).resolve().parents[1] / "app" / "static"
        shutil.copytree(static_src, self.paths.static_dir, dirs_exist_ok=True)

        self.captured_prompts: list[list[dict]] = []
        self.httpd, self.ctx = create_server(self.paths, host="127.0.0.1", port=0)

        def _mock_chat(messages, **kwargs):
            self.captured_prompts.append(messages)
            active_model = self.paths.active_model_path().name
            return {
                "text": f"Mocked reply from {active_model}: got {len(messages)} messages.",
                "model": active_model,
            }

        self.ctx.llama.chat_completion = _mock_chat  # type: ignore[assignment]
        self.port = self.httpd.server_address[1]
        self.base = f"http://127.0.0.1:{self.port}"
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()

        self.save_drive = Path(self.tmp.name) / "sessions_E"
        self.save_drive.mkdir(parents=True, exist_ok=True)

    def tearDown(self) -> None:
        self.httpd.shutdown()
        self.httpd.server_close()
        self.thread.join(timeout=5)
        self.tmp.cleanup()

    def test_1_and_7_header_button_placement_theme_and_white_voice_button(self) -> None:
        html = (self.paths.static_dir / "index.html").read_text(encoding="utf-8")
        css = (self.paths.static_dir / "styles.css").read_text(encoding="utf-8")

        # AI header button directly to the right of Studio button
        nav_pattern = re.search(
            r'<button[^>]*data-tab="daw"[^>]*>Studio</button>\s*<button[^>]*data-tab="ai"[^>]*>AI</button>',
            html,
        )
        self.assertIsNotNone(nav_pattern, "AI header button must sit directly to the right of Studio button")

        # 5 sidebar sections + Temporary Chat toggle + #btnAiStartVoice right of #btnAiMic
        self.assertIn('id="btnAiNewChat"', html)
        self.assertIn('id="aiSearchInput"', html)
        self.assertIn('id="aiPinnedList"', html)
        self.assertIn('id="aiRecentsList"', html)
        self.assertIn('id="aiLibraryGrid"', html)
        self.assertIn('id="btnAiTempToggle"', html)

        mic_voice_pattern = re.search(
            r'id="btnAiMic"[\s\S]{1,800}</button>\s*<button id="btnAiStartVoice" class="ai-voice-circle-btn"',
            html,
        )
        self.assertIsNotNone(mic_voice_pattern, "Start Voice circle button must be directly right of Mic button")

        # Vol slider is accent-color: #e4e4e7; Start Voice circle button MUST match #e4e4e7 background
        self.assertRegex(css, r"\.vol-slider\s*\{[^}]*accent-color:\s*#e4e4e7", "Vol bar color changed unexpectedly")
        self.assertRegex(
            css,
            r"\.ai-voice-circle-btn\s*\{[^}]*background:\s*#e4e4e7",
            "Start Voice button must use exact same white color #e4e4e7 as bottom Vol bar",
        )

    def test_2_3_4_session_isolation_sidebar_and_temporary_chat(self) -> None:
        # Create two separate sessions on disk
        st1, s1 = _http_json("POST", f"{self.base}/api/sessions/create", {
            "sessionName": "Session Alpha",
            "saveRoot": str(self.save_drive),
        })
        self.assertEqual(st1, 201)
        sid1 = s1["entry"]["id"]

        st2, s2 = _http_json("POST", f"{self.base}/api/sessions/create", {
            "sessionName": "Session Beta",
            "saveRoot": str(self.save_drive),
        })
        self.assertEqual(st2, 201)
        sid2 = s2["entry"]["id"]

        # Drop an image in Session Alpha chat + send chat turn
        png_1x1 = base64.b64encode(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR").decode("ascii")
        st_c, res_c = _http_json("POST", f"{self.base}/api/ai/chat", {
            "sessionId": sid1,
            "message": "Write a dark hook about neon rain",
            "attachments": [{"name": "cover_alpha.png", "mimeType": "image/png", "base64": png_1x1}],
            "temporaryChat": False,
        })
        self.assertEqual(st_c, 200)
        self.assertTrue(res_c["ok"])
        thr_id = res_c["threadId"]

        # Verify persisted strictly inside Session Alpha\AI Data\ and Session Alpha\Images\
        alpha_dir = Path(s1["folderPath"])
        beta_dir = Path(s2["folderPath"])
        self.assertTrue((alpha_dir / "AI Data" / "ai_workspace.json").is_file())
        self.assertTrue((alpha_dir / "Images" / "cover_alpha.png").is_file())
        self.assertFalse((beta_dir / "AI Data" / "ai_workspace.json").exists())
        self.assertFalse((beta_dir / "Images" / "cover_alpha.png").exists())

        # Pin & Rename in Alpha
        st_p, res_p = _http_json("POST", f"{self.base}/api/ai/sessions/{sid1}/threads", {
            "action": "pin",
            "threadId": thr_id,
            "pinned": True,
        })
        self.assertEqual(st_p, 200)
        self.assertEqual(len(res_p["pinned"]), 1)

        st_r, _ = _http_json("POST", f"{self.base}/api/ai/sessions/{sid1}/threads", {
            "action": "rename",
            "threadId": thr_id,
            "title": "Neon Hook Thread",
        })
        self.assertEqual(st_r, 200)

        # Search within Alpha finds hit; search within Beta finds 0
        _, sr1 = _http_json("GET", f"{self.base}/api/ai/sessions/{sid1}/search?q=neon")
        _, sr2 = _http_json("GET", f"{self.base}/api/ai/sessions/{sid2}/search?q=neon")
        self.assertEqual(len(sr1["results"]), 1)
        self.assertEqual(sr1["results"][0]["title"], "Neon Hook Thread")
        self.assertEqual(len(sr2["results"]), 0)

        # Library Use as Image Reference inside Alpha
        _, lib_res = _http_json("POST", f"{self.base}/api/ai/sessions/{sid1}/use-as-image-reference", {
            "relativePath": "Images/cover_alpha.png",
            "filename": "cover_alpha.png",
        })
        self.assertTrue(lib_res["ok"])

        # Switch to Beta workspace endpoint -> empty sidebar & library (strict isolation)
        _, ws2 = _http_json("GET", f"{self.base}/api/ai/sessions/{sid2}/workspace")
        self.assertEqual(ws2["threads"], [])
        self.assertEqual(ws2["pinned"], [])
        self.assertEqual(ws2["library"], [])

        # Temporary Chat in Beta MUST NOT write AI Data\ or Images\ files
        st_tmp, res_tmp = _http_json("POST", f"{self.base}/api/ai/chat", {
            "sessionId": sid2,
            "message": "Secret scratchpad thought never save to disk",
            "temporaryChat": True,
        })
        self.assertEqual(st_tmp, 200)
        self.assertTrue(res_tmp["temporaryChat"])
        self.assertFalse((beta_dir / "AI Data" / "ai_workspace.json").exists())
        _, ws2_after = _http_json("GET", f"{self.base}/api/ai/sessions/{sid2}/workspace")
        self.assertEqual(ws2_after["threads"], [])

    def test_5_mentions_and_cross_window_snapshot(self) -> None:
        _, s1 = _http_json("POST", f"{self.base}/api/sessions/create", {
            "sessionName": "Mention Song",
            "saveRoot": str(self.save_drive),
        })
        sid = s1["entry"]["id"]

        st, _ = _http_json("POST", f"{self.base}/api/ai/chat", {
            "sessionId": sid,
            "message": "Tighten the hook to match @Verse 1 and @Lead Vocal",
            "project": {
                "brief": {"title": "Midnight Signal", "emotionalDirection": "Urgent"},
                "instrumental": {"manualBpm": "124", "manualKey": "F#m"},
                "sheets": [{"id": "sheet-1", "sheetNumber": 1, "title": "Verse 1", "lyricsText": "City hums at 3am"}],
            },
            "dawSession": {
                "sampleRate": 48000,
                "bitDepth": 24,
                "tracks": [{"id": "t1", "name": "Lead Vocal", "type": "audio", "channelFormat": "mono", "inserts": [{"pluginName": "Pro-Q 3"}]}],
            },
            "mentions": [
                {"type": "Lyrics Sheet", "label": "Verse 1", "contextText": "City hums at 3am"},
                {"type": "DAW Track", "label": "Lead Vocal", "contextText": "Lead Vocal with Pro-Q 3 EQ"},
            ],
        })
        self.assertEqual(st, 200)
        self.assertGreaterEqual(len(self.captured_prompts), 1)
        sys_msg = self.captured_prompts[-1][0]["content"]
        self.assertIn("124 BPM", sys_msg)
        self.assertIn("City hums at 3am", sys_msg)
        self.assertIn("Lead Vocal with Pro-Q 3 EQ", sys_msg)

    def test_6_model_agnostic_gguf_discovery_hotswap_and_transparent_diagnostics(self) -> None:
        llm_dir = self.paths.model_slot_dir("llm")
        m1 = llm_dir / "Inkling-2-Mini-Q4_K_M.gguf"
        m2 = llm_dir / "MiniCPM5-15B-A2.5B-Q4_K_M.gguf"
        mmproj = llm_dir / "mmproj-MiniCPM5-f16.gguf"

        _write_synthetic_gguf(m1, arch="llama", name="Inkling-2-Mini", ctx_len=8192)
        _write_synthetic_gguf(m2, arch="minicpm", name="MiniCPM5-15B-A2.5B", ctx_len=65536)
        _write_synthetic_gguf(mmproj, arch="clip", name="MiniCPM5-MMProj", ctx_len=2048)

        # Verify GGUF inspector reads future models cleanly & skips mmproj as main LLM
        meta2 = inspect_gguf_metadata(m2, search_dirs=[llm_dir])
        self.assertTrue(meta2["gguf_valid"])
        self.assertEqual(meta2["context_length"], 65536)
        self.assertTrue(meta2["has_embedded_chat_template"])
        self.assertTrue(meta2["supports_tool_calls"])
        self.assertTrue(meta2["supports_vision"])
        self.assertEqual(meta2["mmproj_filename"], "mmproj-MiniCPM5-f16.gguf")

        # Auto-discovery endpoint finds both LLMs + reserved ACE-Step 1.5 music slot
        st, slots_res = _http_json("GET", f"{self.base}/api/ai/slots")
        self.assertEqual(st, 200)
        discovered_names = [m["filename"] for m in slots_res["slots"]["llm"]["models"]]
        self.assertIn("Inkling-2-Mini-Q4_K_M.gguf", discovered_names)
        self.assertIn("MiniCPM5-15B-A2.5B-Q4_K_M.gguf", discovered_names)
        self.assertNotIn("mmproj-MiniCPM5-f16.gguf", discovered_names)
        self.assertEqual(slots_res["slots"]["music"]["status"], "reserved_not_installed")
        self.assertIn("ACE-Step 1.5", slots_res["slots"]["music"]["label"])

        # Hot-swap LLM to MiniCPM5
        st_sw, sw_res = _http_json("POST", f"{self.base}/api/ai/slots/select", {
            "slot": "llm",
            "filename": "MiniCPM5-15B-A2.5B-Q4_K_M.gguf",
        })
        self.assertEqual(st_sw, 200)
        self.assertEqual(sw_res["slots"]["llm"]["active"], "MiniCPM5-15B-A2.5B-Q4_K_M.gguf")

        # Transparent diagnostic when stable-diffusion.cpp is not installed yet
        _, s1 = _http_json("POST", f"{self.base}/api/sessions/create", {
            "sessionName": "Diag Check",
            "saveRoot": str(self.save_drive),
        })
        st_img, img_res = _http_json("POST", f"{self.base}/api/ai/image", {
            "sessionId": s1["entry"]["id"],
            "prompt": "neon skyline cover art",
        })
        self.assertEqual(st_img, 200)
        self.assertFalse(img_res["ok"])
        self.assertIn("stable-diffusion.cpp", img_res["technicalReason"])
        self.assertGreaterEqual(len(img_res["fixSteps"]), 2)


if __name__ == "__main__":
    unittest.main()
