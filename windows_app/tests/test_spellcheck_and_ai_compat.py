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
from app.spellcheck import (
    build_spellcheck_messages,
    fast_fallback_spellcheck,
    match_case,
    parse_spellcheck_json,
)


class _MockModelVariantsHandler(BaseHTTPRequestHandler):
    mode = "qwen_think"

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
        if self.path != "/v1/chat/completions":
            self.send_response(404)
            self.end_headers()
            return
        length = int(self.headers.get("Content-Length") or "0")
        payload = json.loads(self.rfile.read(length).decode("utf-8"))
        user_msg = str((payload.get("messages") or [{}])[-1].get("content") or "")

        is_spell = "cursorWord" in user_msg
        if is_spell:
            json_body = json.dumps(
                {
                    "validWords": ["verse"],
                    "misspelled": [
                        {
                            "word": "mispelled",
                            "autoCorrect": "misspelled",
                            "suggestions": ["misspelled", "dispelled", "spelled"],
                        }
                    ],
                    "cursorSuggestions": ["misspelled", "misspell", "spelled"],
                    "cursorAutoCorrect": "misspelled",
                }
            )
            if self.mode == "qwen_think":
                msg_obj = {"content": f"<think>Analyzing context around cursorWord.</think>\n{json_body}"}
            elif self.mode == "harmony":
                msg_obj = {
                    "content": f"<|channel|>analysis<|message|>thinking<|channel|>final<|message|>{json_body}<|return|>"
                }
            elif self.mode == "list_parts":
                msg_obj = {
                    "content": [
                        {"type": "thinking", "text": "hidden thought"},
                        {"type": "text", "text": json_body},
                    ]
                }
            else:
                msg_obj = {"content": "", "reasoning_content": json_body}
        else:
            advice = "Route Lead Vox (mono) through EQ3 7-Band into Stereo Reverb Aux via Send A at -6 dB."
            if self.mode == "list_parts":
                msg_obj = {"content": [{"type": "text", "text": advice}]}
            else:
                msg_obj = {"content": f"<think>Checking vocal chain.</think>\n{advice}"}

        raw = json.dumps(
            {
                "model": f"mock-{self.mode}.gguf",
                "choices": [{"message": msg_obj}],
            }
        ).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)


class SpellcheckAndAiCompatTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.paths = AppPaths.from_root(Path(self.tmp.name))
        self.paths.ensure_managed_dirs()

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_spellcheck_module_unit_behavior(self) -> None:
        self.assertEqual(match_case("mispelled", "misspelled"), "misspelled")
        self.assertEqual(match_case("Mispelled", "misspelled"), "Misspelled")
        self.assertEqual(match_case("MISPELLED", "misspelled"), "MISSPELLED")

        res = fast_fallback_spellcheck(
            cursor_word="Mispelled",
            words_to_check=["Mispelled", "rythm", "guitar"],
        )
        self.assertEqual(res["cursorAutoCorrect"], "Misspelled")
        self.assertEqual(res["cursorSuggestions"][0], "Misspelled")
        missed_map = {m["word"]: m for m in res["misspelled"]}
        self.assertIn("Mispelled", missed_map)
        self.assertEqual(missed_map["rythm"]["autoCorrect"], "rhythm")
        self.assertIn("guitar", res["validWords"])

        parsed = parse_spellcheck_json('```json\n{"cursorSuggestions":["misspelled"]}\n```')
        self.assertIsNotNone(parsed)
        self.assertEqual(parsed["cursorSuggestions"][0], "misspelled")

        msgs = build_spellcheck_messages(
            text="I wrote a mispelled lyric tonight",
            cursor_word="mispelled",
            context_before="I wrote a ",
            context_after=" lyric tonight",
            words_to_check=["mispelled"],
            mode="suggest",
        )
        self.assertEqual(len(msgs), 2)
        self.assertIn("mispelled", msgs[1]["content"])

    def test_static_spellcheck_script_served_and_contracts_preserved(self) -> None:
        from dataclasses import replace

        real_static = Path(__file__).resolve().parents[1] / "app" / "static"
        test_paths = replace(self.paths, static_dir=real_static)
        httpd, _ctx = create_server(test_paths, host="127.0.0.1", port=0)
        th = threading.Thread(target=httpd.serve_forever, daemon=True)
        th.start()
        base = f"http://127.0.0.1:{httpd.server_port}"
        try:
            with urllib.request.urlopen(f"{base}/spellcheck.js", timeout=5) as resp:
                self.assertEqual(resp.status, 200)
                js_body = resp.read().decode("utf-8")
                self.assertIn("Turn off spell check", js_body)
                self.assertIn("Turn on spell check", js_body)
                self.assertIn("Spelling", js_body)
                self.assertIn("/api/spellcheck", js_body)

            with urllib.request.urlopen(f"{base}/index.html", timeout=5) as resp:
                html_body = resp.read().decode("utf-8")
                self.assertIn('<script src="/spellcheck.js"></script>', html_body)

            # Offline lexicon fallback via POST /api/spellcheck
            req = urllib.request.Request(
                f"{base}/api/spellcheck",
                data=json.dumps(
                    {
                        "mode": "suggest",
                        "cursorWord": "mispelled",
                        "contextBefore": "This line has a ",
                        "contextAfter": " word",
                        "wordsToCheck": ["mispelled"],
                    }
                ).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=5) as resp:
                data = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(data["cursorAutoCorrect"], "misspelled")
                self.assertEqual(data["cursorSuggestions"][0], "misspelled")
                self.assertEqual(data["source"], "offline-lexicon")
        finally:
            httpd.shutdown()
            httpd.server_close()

    def test_spellcheck_and_daw_ai_across_gguf_model_families(self) -> None:
        llm_srv = ThreadingHTTPServer(("127.0.0.1", 0), _MockModelVariantsHandler)
        llm_thread = threading.Thread(target=llm_srv.serve_forever, daemon=True)
        llm_thread.start()

        mgr = LlamaServerManager(self.paths, host="127.0.0.1", port=llm_srv.server_port)
        httpd, ctx = create_server(self.paths, host="127.0.0.1", port=0, llama_mgr=mgr)
        http_thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        http_thread.start()
        base = f"http://127.0.0.1:{httpd.server_port}"

        try:
            proj = ctx.store.create_project("Spell & Model Compat Song")
            pid = proj["id"]

            for mode in ("qwen_think", "harmony", "list_parts", "reasoning_content"):
                _MockModelVariantsHandler.mode = mode
                req = urllib.request.Request(
                    f"{base}/api/spellcheck",
                    data=json.dumps(
                        {
                            "mode": "suggest",
                            "text": "Writing a mispelled hook",
                            "cursorWord": "mispelled",
                            "contextBefore": "Writing a ",
                            "contextAfter": " hook",
                            "wordsToCheck": ["mispelled", "verse"],
                        }
                    ).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(req, timeout=5) as resp:
                    body = json.loads(resp.read().decode("utf-8"))
                    self.assertEqual(body["source"], "local-llm", f"failed on {mode}")
                    self.assertEqual(body["cursorSuggestions"][0], "misspelled", f"failed on {mode}")
                    self.assertEqual(body["cursorAutoCorrect"], "misspelled", f"failed on {mode}")

            # Verify Studio DAW AI assist handles list-structured & thinking-wrapped outputs without truncation
            _MockModelVariantsHandler.mode = "list_parts"
            daw_req = urllib.request.Request(
                f"{base}/api/daw/projects/{pid}/ai-assist",
                data=json.dumps({"prompt": "Suggest vocal bus routing"}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(daw_req, timeout=5) as resp:
                daw_body = json.loads(resp.read().decode("utf-8"))
                self.assertIn("Stereo Reverb Aux", daw_body["text"])
                self.assertNotIn("<think>", daw_body["text"])
        finally:
            httpd.shutdown()
            httpd.server_close()
            llm_srv.shutdown()
            llm_srv.server_close()


if __name__ == "__main__":
    unittest.main()
