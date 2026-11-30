import os
import tempfile
import unittest
from pathlib import Path

from app.config import AppPaths, apply_process_cache_env
from app.storage_guard import audit_effective_env_locations, check_root_storage


class TestConfigAndStorage(unittest.TestCase):
    def setUp(self) -> None:
        self._orig_env = os.environ.copy()

    def tearDown(self) -> None:
        os.environ.clear()
        os.environ.update(self._orig_env)

    def test_apply_process_cache_env_scopes_all_vars_to_root(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "SongwriterAI"
            paths = AppPaths.from_root(root)
            paths.ensure_managed_dirs()
            apply_process_cache_env(paths)

            audit = audit_effective_env_locations(paths)
            self.assertTrue(audit["all_scoped_to_root"])
            self.assertFalse(audit["any_on_c_drive"])
            self.assertEqual(os.environ["TEMP"], str(paths.temp_dir))
            self.assertEqual(os.environ["HF_HOME"], str(paths.cache_dir / "huggingface"))
            self.assertEqual(os.environ["PIP_CACHE_DIR"], str(paths.cache_dir / "pip"))

    def test_storage_guard_writable_and_detects_missing_root(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            missing_root = Path(tmp) / "DoesNotExist"
            paths = AppPaths.from_root(missing_root)
            apply_process_cache_env(paths)
            res = check_root_storage(paths, require_d_on_windows=False)
            self.assertFalse(res["writable"])
            self.assertFalse(res["ok"])

            paths.ensure_managed_dirs()
            res_ok = check_root_storage(paths, require_d_on_windows=False)
            self.assertTrue(res_ok["writable"])
            self.assertGreater(res_ok["free_gb"], 0)
