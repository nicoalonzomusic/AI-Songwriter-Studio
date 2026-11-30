import json
import os
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path

from app.config import AppPaths, DEFAULT_MODEL_FILENAME, apply_process_cache_env
from app.diagnostics import collect_diagnostics
from app.llama_manager import LlamaServerManager
from app.server import create_server


class TestModelUpdatesAndSetup(unittest.TestCase):
    def test_dynamic_gguf_discovery_selection_and_path_traversal_guard(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            paths = AppPaths.from_root(Path(tmp) / "SongwriterAI")
            paths.ensure_managed_dirs()

            # 1. No models yet -> falls back to default path (not present)
            self.assertEqual(paths.active_model_path(), paths.default_model_path())
            self.assertFalse(paths.active_model_path().is_file())

            # 2. Dropping a custom/updated GGUF even without default model auto-activates it
            updated_model = paths.models_dir / "Qwen-NextGen-7B-Q4_K_M.gguf"
            updated_model.write_bytes(b"GGUF-V2")
            self.assertEqual(paths.active_model_path(), updated_model)

            # 3. Installing default model alongside uses default until explicitly switched
            paths.default_model_path().write_bytes(b"GGUF-V1")
            self.assertEqual(paths.active_model_path(), paths.default_model_path())

            # 4. Path traversal & invalid extension guards
            for bad_name in ("../escape.gguf", "sub/model.gguf", "sub\\model.gguf", "not_a_model.bin", "missing.gguf"):
                with self.assertRaises(ValueError):
                    paths.set_active_model(bad_name)

            # 5. Valid explicit selection persists across reloads
            chosen = paths.set_active_model("Qwen-NextGen-7B-Q4_K_M.gguf")
            self.assertEqual(chosen, updated_model)
            self.assertEqual(paths.active_model_path(), updated_model)

            # 6. Deleting selected model falls back cleanly to remaining model
            updated_model.unlink()
            self.assertEqual(paths.active_model_path(), paths.default_model_path())

    def test_http_models_api_and_diagnostics_reflect_model_update(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            paths = AppPaths.from_root(Path(tmp) / "SongwriterAI")
            paths.ensure_managed_dirs()
            paths.llama_dir.mkdir(parents=True, exist_ok=True)
            (paths.llama_dir / "llama-server.exe").write_bytes(b"stub")
            paths.default_model_path().write_bytes(b"GGUF-ORIGINAL")
            new_model_name = "Songwriter-Updated-9B-Q4_K_M.gguf"
            (paths.models_dir / new_model_name).write_bytes(b"GGUF-UPDATED-BYTES")

            mgr = LlamaServerManager(paths, host="127.0.0.1", port=0)
            httpd, _ctx = create_server(paths=paths, host="127.0.0.1", port=0, llama_mgr=mgr)
            port = httpd.server_address[1]
            t = threading.Thread(target=httpd.serve_forever, daemon=True)
            t.start()

            try:
                base = f"http://127.0.0.1:{port}"
                with urllib.request.urlopen(f"{base}/api/models") as resp:
                    self.assertEqual(resp.status, 200)
                    info = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(info["active_filename"], DEFAULT_MODEL_FILENAME)
                self.assertEqual(len(info["models"]), 2)

                # Reject bad filename
                bad_req = urllib.request.Request(
                    f"{base}/api/models/select",
                    data=json.dumps({"filename": "../evil.gguf"}).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with self.assertRaises(urllib.error.HTTPError) as ctx_err:
                    urllib.request.urlopen(bad_req)
                self.assertEqual(ctx_err.exception.code, 400)

                # Switch to updated model
                sel_req = urllib.request.Request(
                    f"{base}/api/models/select",
                    data=json.dumps({"filename": new_model_name}).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(sel_req) as resp:
                    self.assertEqual(resp.status, 200)
                    switched = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(switched["active_filename"], new_model_name)

                # Diagnostics and strict_ok reflect updated model automatically
                with urllib.request.urlopen(f"{base}/api/diagnostics") as resp:
                    self.assertEqual(resp.status, 200)
                    diag = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(diag["llama"]["active_model_filename"], new_model_name)
                model_comps = [c for c in diag["components"] if c["name"] == f"Lyric Model ({new_model_name})"]
                self.assertEqual(len(model_comps), 1)
                self.assertEqual(model_comps[0]["status"], "File present")
                self.assertTrue(diag["strict_ok"])
            finally:
                httpd.shutdown()
                httpd.server_close()

    def test_windows_d_drive_batch_scripts_and_hardware_flags(self) -> None:
        win_root = Path(__file__).resolve().parents[1]
        setup_bat = (win_root / "SETUP.bat").read_text(encoding="utf-8")
        start_bat = (win_root / "START_APP.bat").read_text(encoding="utf-8")
        llama_py = (win_root / "app" / "llama_manager.py").read_text(encoding="utf-8")

        # Strict D: drive enforcement & zero silent C: fallback
        self.assertIn('if /I not "%ROOT_DRIVE%"=="D:"', setup_bat)
        self.assertIn('if /I not "%ROOT_DRIVE%"=="D:"', start_bat)
        for env_var in ("TEMP", "TMP", "PIP_CACHE_DIR", "HF_HOME", "TORCH_HOME", "LLAMA_CACHE", "PYTHONPYCACHEPREFIX"):
            self.assertIn(f'set "{env_var}=%ROOT%\\', setup_bat)
            self.assertIn(f'set "{env_var}=%ROOT%\\', start_bat)

        # Dynamic .gguf discovery during setup so future model updates work cleanly
        self.assertIn('"%ROOT%\\downloads\\*.gguf"', setup_bat)
        self.assertIn('"%ROOT%\\models\\*.gguf"', setup_bat)
        self.assertIn("active_model.json", setup_bat)

        # GTX 1060 3GB safety + i7-8700 6-core CPU tuning
        self.assertIn('"--n-gpu-layers",\n                "0"', llama_py)
        self.assertIn("threads = max(2, min(cpu_count, 6))", llama_py)

        # Foobar2000 v2.x x64 portable + foo_beefweb x64 extraction + PE64 & loopback config checks
        self.assertIn("portable_mode_enabled", setup_bat)
        self.assertIn("x64/foo_beefweb.dll", setup_bat)
        self.assertIn("beefweb.root/*", setup_bat)
        self.assertIn("0x8664", setup_bat)
        self.assertIn("allowRemote=$false", setup_bat)

    def test_error_visibility_and_model_switcher_ui_contracts(self) -> None:
        win_root = Path(__file__).resolve().parents[1]
        html = (win_root / "app" / "static" / "index.html").read_text(encoding="utf-8")
        app_js = (win_root / "app" / "static" / "app.js").read_text(encoding="utf-8")
        css = (win_root / "app" / "static" / "styles.css").read_text(encoding="utf-8")

        self.assertIn('id="floatingAiError"', html)
        self.assertIn('id="diagModelSelect"', html)
        self.assertIn('id="btnSwitchModel"', html)
        self.assertIn('id="btnRefreshModels"', html)
        self.assertIn("showAiErrorBanner", app_js)
        self.assertIn("/api/models/select", app_js)
        self.assertIn(".floating-ai-error", css)

        tsx_path = win_root.parent / "src" / "App.tsx"
        if tsx_path.is_file():
            tsx = tsx_path.read_text(encoding="utf-8")
            self.assertIn("previewAiError && (dockMinimized || lyricsPreviewFullscreen)", tsx)
