import os
import unittest
from pathlib import Path

from app.config import AppPaths
from app.storage_guard import check_root_storage


class TestWindowsAcceptance(unittest.TestCase):
    @unittest.skipUnless(os.name == "nt", "BLOCKED: Windows acceptance requires running on Windows 11 target PC")
    def test_d_drive_root_and_binaries_present(self) -> None:
        paths = AppPaths.from_root(Path("D:\\SongwriterAI"))
        storage = check_root_storage(paths, require_d_on_windows=True)
        self.assertTrue(storage["ok"], msg=f"D: storage issues: {storage['issues']}")
        self.assertIsNotNone(paths.find_python_exe(), "Portable Python missing on D:\\SongwriterAI\\runtime\\python")
        self.assertIsNotNone(paths.find_llama_server(), "llama-server.exe missing on D:\\SongwriterAI\\runtime\\llama")
        self.assertTrue(paths.active_model_path().is_file(), f"No active GGUF model found in {paths.models_dir} (expected {paths.active_model_path().name})")
