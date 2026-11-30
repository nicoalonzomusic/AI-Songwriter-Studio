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
                    "model": "mock-qwen3-4b",
                    "choices": [
                        {
                            "message": {
                                "role": "assistant",
                                "content": "Rain taps soft against the glass\nShadows stretch across the dash",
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
                # Create stub exe & gguf file so status reflects model loaded
                paths.llama_dir.mkdir(parents=True, exist_ok=True)
                (paths.llama_dir / "llama-server.exe").write_bytes(b"stub")
                paths.default_model_path().write_bytes(b"GGUF-stub")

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

                    # 2. Run lyric generation against mocked llama-server
                    gen_req = urllib.request.Request(
                        f"{base}/api/lyrics/generate",
                        data=json.dumps(
                            {
                                "mode": "continue",
                                "brief": proj["brief"],
                                "sectionName": "Verse 1",
                                "lines": [{"id": "1", "text": "Neon fades along the road", "locked": True}],
                                "selectedIndices": [],
                                "instruction": "Continue calmly",
                            }
                        ).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    )
                    with urllib.request.urlopen(gen_req) as resp:
                        self.assertEqual(resp.status, 200)
                        gen = json.loads(resp.read().decode("utf-8"))
                        self.assertIn("Rain taps soft", gen["text"])

                    # 3. Diagnostics reports real inference passed (via mock server)
                    with urllib.request.urlopen(f"{base}/api/diagnostics") as resp:
                        diag = json.loads(resp.read().decode("utf-8"))
                        self.assertEqual(diag["llama"]["state"], "Real inference passed")
                finally:
                    httpd.shutdown()
                    httpd.server_close()
        finally:
            mock_llama.shutdown()
            mock_llama.server_close()
