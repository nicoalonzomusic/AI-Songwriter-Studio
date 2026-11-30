"""Central path and environment configuration for SongwriterAI.

All managed directories and caches live under a single root (D:\\SongwriterAI
on Windows). No component may silently fall back to C: if D: is unavailable.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

DEFAULT_WINDOWS_ROOT = Path("D:\\SongwriterAI")
SERVER_HOST = "127.0.0.1"
SERVER_PORT = 8765
LLAMA_HOST = "127.0.0.1"
LLAMA_PORT = 8766

MAX_AUDIO_UPLOAD_BYTES = 200 * 1024 * 1024  # 200 MB limit per instrumental
ALLOWED_AUDIO_EXTENSIONS = {
    ".mp3", ".wav", ".m4a", ".flac", ".ogg", ".oga", ".opus", ".aac",
    ".aiff", ".aif", ".wma", ".alac", ".caf", ".webm", ".mka", ".mp2",
    ".ac3", ".amr", ".3gp", ".m4b", ".m4r", ".wv", ".mpc", ".mid", ".midi",
    ".spx", ".au", ".snd", ".dts", ".tta", ".dsf", ".dff", ".ra", ".rm",
}
DEFAULT_MODEL_FILENAME = "Qwen3-4B-Q4_K_M.gguf"
MIN_REQUIRED_FREE_BYTES = 8 * 1024 * 1024 * 1024  # 8 GB


@dataclass(frozen=True)
class AppPaths:
    root: Path
    app_dir: Path
    static_dir: Path
    runtime_dir: Path
    python_dir: Path
    llama_dir: Path
    ffmpeg_dir: Path
    models_dir: Path
    env_dir: Path
    cache_dir: Path
    temp_dir: Path
    projects_dir: Path
    logs_dir: Path
    downloads_dir: Path
    manifests_dir: Path

    @classmethod
    def from_root(cls, root: Path | None = None) -> "AppPaths":
        if root is None:
            env_root = os.environ.get("SONGWRITER_ROOT", "").strip()
            if env_root:
                resolved_root = Path(env_root)
            elif os.name == "nt":
                resolved_root = DEFAULT_WINDOWS_ROOT
            else:
                # Non-Windows (e.g. Linux unit tests / dev): use repo parent of app/
                resolved_root = Path(__file__).resolve().parent.parent
        else:
            resolved_root = Path(root)

        cache_dir = resolved_root / "cache"
        runtime_dir = resolved_root / "runtime"
        app_dir = resolved_root / "app"
        return cls(
            root=resolved_root,
            app_dir=app_dir,
            static_dir=app_dir / "static",
            runtime_dir=runtime_dir,
            python_dir=runtime_dir / "python",
            llama_dir=runtime_dir / "llama",
            ffmpeg_dir=runtime_dir / "ffmpeg",
            models_dir=resolved_root / "models",
            env_dir=resolved_root / "env",
            cache_dir=cache_dir,
            temp_dir=resolved_root / "temp",
            projects_dir=resolved_root / "projects",
            logs_dir=resolved_root / "logs",
            downloads_dir=resolved_root / "downloads",
            manifests_dir=resolved_root / "manifests",
        )

    def ensure_managed_dirs(self) -> None:
        """Create managed directories under root without falling back to C:."""
        for directory in (
            self.root,
            self.runtime_dir,
            self.models_dir,
            self.env_dir,
            self.cache_dir,
            self.cache_dir / "pip",
            self.cache_dir / "huggingface",
            self.cache_dir / "torch",
            self.cache_dir / "llama",
            self.cache_dir / "pycache",
            self.temp_dir,
            self.projects_dir,
            self.logs_dir,
            self.downloads_dir,
            self.lyricist_media_dir(),
        ):
            directory.mkdir(parents=True, exist_ok=True)

    def find_llama_server(self) -> Path | None:
        """Locate llama-server binary inside runtime/llama."""
        if not self.llama_dir.exists():
            return None
        target_names = ("llama-server.exe", "llama-server")
        for name in target_names:
            direct = self.llama_dir / name
            if direct.is_file():
                return direct
        for name in target_names:
            for match in self.llama_dir.rglob(name):
                if match.is_file():
                    return match
        return None

    def find_python_exe(self) -> Path | None:
        if os.name == "nt":
            candidate = self.python_dir / "python.exe"
            return candidate if candidate.is_file() else None
        for name in ("python3", "python"):
            candidate = self.python_dir / "bin" / name
            if candidate.is_file():
                return candidate
        return None

    def default_model_path(self) -> Path:
        return self.models_dir / DEFAULT_MODEL_FILENAME

    def lyricists_file(self) -> Path:
        return self.root / "lyricists.json"

    def lyricist_references_file(self) -> Path:
        return self.root / "lyricist_references.json"

    def lyricist_media_dir(self) -> Path:
        return self.root / "lyricist_media"

    def custom_buttons_file(self) -> Path:
        return self.root / "custom_buttons.json"


def apply_process_cache_env(paths: AppPaths) -> dict[str, str]:
    """Scope cache and temp env vars strictly to paths.root for this process and children."""
    overrides = {
        "SONGWRITER_ROOT": str(paths.root),
        "TEMP": str(paths.temp_dir),
        "TMP": str(paths.temp_dir),
        "PIP_CACHE_DIR": str(paths.cache_dir / "pip"),
        "HF_HOME": str(paths.cache_dir / "huggingface"),
        "TORCH_HOME": str(paths.cache_dir / "torch"),
        "LLAMA_CACHE": str(paths.cache_dir / "llama"),
        "PYTHONPYCACHEPREFIX": str(paths.cache_dir / "pycache"),
    }
    for key, value in overrides.items():
        os.environ[key] = value
    return overrides
