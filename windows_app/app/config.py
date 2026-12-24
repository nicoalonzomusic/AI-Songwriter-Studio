"""Central path and environment configuration for SongwriterAI.

All managed directories and caches live under a single root (D:\\SongwriterAI
on Windows). No component may silently fall back to C: if D: is unavailable.
"""

from __future__ import annotations

import json
import os
import time
from dataclasses import dataclass
from pathlib import Path

DEFAULT_WINDOWS_ROOT = Path("D:\\SongwriterAI")
SERVER_HOST = "127.0.0.1"
SERVER_PORT = 8765
LLAMA_HOST = "127.0.0.1"
LLAMA_PORT = 8766
FOOBAR_BEEFWEB_HOST = "127.0.0.1"
FOOBAR_BEEFWEB_PORT = 8880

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
    foobar_dir: Path
    models_dir: Path
    env_dir: Path
    cache_dir: Path
    temp_dir: Path
    projects_dir: Path
    logs_dir: Path
    downloads_dir: Path
    manifests_dir: Path

    @property
    def assets_dir(self) -> Path:
        return self.root / "assets"

    @property
    def data_dir(self) -> Path:
        return self.root / "data"

    @property
    def voices_dir(self) -> Path:
        return self.root / "voices"

    @property
    def chatterbox_turbo_dir(self) -> Path:
        return self.model_slot_dir("tts") / "chatterbox-turbo"

    @property
    def resources_models_dir(self) -> Path:
        return self.root / "resources" / "models"

    @property
    def bin_dir(self) -> Path:
        return self.root / "bin"

    @property
    def upscalers_dir(self) -> Path:
        return self.models_dir / "upscalers"

    @property
    def flux2_dir(self) -> Path:
        return self.model_slot_dir("image") / "flux2-klein-4b"

    @property
    def flux3_dir(self) -> Path:
        return self.model_slot_dir("image") / "flux3-image-klein"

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
            foobar_dir=runtime_dir / "foobar2000",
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
            self.model_slot_dir("llm"),
            self.model_slot_dir("stt"),
            self.model_slot_dir("tts"),
            self.chatterbox_turbo_dir,
            self.model_slot_dir("image"),
            self.flux2_dir,
            self.flux3_dir,
            self.upscalers_dir,
            self.model_slot_dir("music"),
            self.bin_dir,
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
            self.data_dir,
            self.voices_dir,
            self.resources_models_dir,
            self.resources_models_dir / "tts",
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

    def find_foobar_exe(self) -> Path | None:
        """Locate official foobar2000.exe inside runtime/foobar2000."""
        if not self.foobar_dir.exists():
            return None
        direct = self.foobar_dir / "foobar2000.exe"
        if direct.is_file():
            return direct
        for match in self.foobar_dir.rglob("foobar2000.exe"):
            if match.is_file():
                return match
        return None

    def find_foobar_beefweb(self) -> Path | None:
        """Locate foo_beefweb component DLL inside portable foobar2000 directories."""
        exe = self.find_foobar_exe()
        base = exe.parent if exe is not None else self.foobar_dir
        if not base.exists():
            return None
        candidates = (
            base / "profile" / "user-components-x64" / "foo_beefweb" / "foo_beefweb.dll",
            base / "profile" / "user-components" / "foo_beefweb" / "foo_beefweb.dll",
            base / "user-components-x64" / "foo_beefweb" / "foo_beefweb.dll",
            base / "user-components" / "foo_beefweb" / "foo_beefweb.dll",
        )
        for cand in candidates:
            if cand.is_file():
                return cand
        for match in base.rglob("*beefweb*.dll"):
            if match.is_file():
                return match
        return None

    def ensure_foobar_portable_marker(self) -> Path | None:
        """Ensure portable_mode_enabled sits next to foobar2000.exe so zero config touches C:."""
        exe = self.find_foobar_exe()
        if exe is None:
            return None
        marker = exe.parent / "portable_mode_enabled"
        if not marker.exists():
            marker.write_text("", encoding="utf-8")
        return marker

    def ensure_foobar_beefweb_config(self) -> Path | None:
        """Write loopback-only foo_beefweb config.json inside portable profile if absent."""
        exe = self.find_foobar_exe()
        if exe is None:
            return None
        cfg_dir = exe.parent / "profile" / "beefweb"
        cfg_path = cfg_dir / "config.json"
        if not cfg_path.exists():
            cfg_dir.mkdir(parents=True, exist_ok=True)
            cfg = {
                "port": FOOBAR_BEEFWEB_PORT,
                "allowRemote": False,
                "authRequired": False,
                "permissions": {
                    "changePlaylists": True,
                    "changeOutput": True,
                    "changeClientConfig": True,
                },
            }
            cfg_path.write_text(json.dumps(cfg, indent=2), encoding="utf-8")
        return cfg_path

    def default_model_path(self) -> Path:
        return self.models_dir / DEFAULT_MODEL_FILENAME

    def active_model_config_file(self) -> Path:
        return self.models_dir / "active_model.json"

    def ai_router_config_file(self) -> Path:
        return self.models_dir / "ai_router_config.json"

    def model_slot_dir(self, slot: str) -> Path:
        clean = str(slot or "").strip().lower()
        mapping = {
            "llm": self.models_dir / "llm",
            "stt": self.models_dir / "stt",
            "tts": self.models_dir / "tts",
            "image": self.models_dir / "image",
            "music": self.models_dir / "music",
        }
        return mapping.get(clean, self.models_dir / clean)

    def list_available_models(self) -> list[Path]:
        seen: dict[str, Path] = {}
        for folder in (self.model_slot_dir("llm"), self.models_dir):
            if not folder.exists():
                continue
            for p in folder.iterdir():
                if (
                    p.is_file()
                    and p.suffix.lower() == ".gguf"
                    and "mmproj" not in p.name.lower()
                ):
                    seen.setdefault(p.name, p)
        models = list(seen.values())
        models.sort(key=lambda p: (0 if p.name == DEFAULT_MODEL_FILENAME else 1, p.name.lower()))
        return models

    def active_model_path(self) -> Path:
        env_model = os.environ.get("SONGWRITER_MODEL", "").strip()
        if env_model:
            candidate = Path(env_model)
            if not candidate.is_absolute():
                llm_cand = self.model_slot_dir("llm") / candidate.name
                candidate = llm_cand if llm_cand.is_file() else (self.models_dir / candidate.name)
            if candidate.is_file() and candidate.suffix.lower() == ".gguf":
                return candidate

        cfg_file = self.active_model_config_file()
        if cfg_file.is_file():
            try:
                data = json.loads(cfg_file.read_text(encoding="utf-8"))
                fname = str(data.get("filename") or "").strip()
                if fname and "/" not in fname and "\\" not in fname and ".." not in fname:
                    for folder in (self.model_slot_dir("llm"), self.models_dir):
                        candidate = (folder / fname).resolve()
                        if (
                            candidate.parent == folder.resolve()
                            and candidate.is_file()
                            and candidate.suffix.lower() == ".gguf"
                        ):
                            return candidate
            except Exception:
                pass

        default_llm = self.model_slot_dir("llm") / DEFAULT_MODEL_FILENAME
        if default_llm.is_file():
            return default_llm

        default_path = self.default_model_path()
        if default_path.is_file():
            return default_path

        available = self.list_available_models()
        if available:
            # Auto-pick the most recently updated .gguf model when the default filename was replaced
            newest = max(available, key=lambda p: (p.stat().st_mtime, p.name))
            return newest

        return default_path

    def set_active_model(self, filename: str) -> Path:
        clean = str(filename or "").strip()
        if not clean or "/" in clean or "\\" in clean or ".." in clean:
            raise ValueError("Model filename must be a plain .gguf filename inside the models folder.")
        if not clean.lower().endswith(".gguf"):
            raise ValueError("Selected model file must have a .gguf extension.")
        self.models_dir.mkdir(parents=True, exist_ok=True)
        self.model_slot_dir("llm").mkdir(parents=True, exist_ok=True)
        candidate: Path | None = None
        for folder in (self.model_slot_dir("llm"), self.models_dir):
            resolved_dir = folder.resolve()
            cand = (folder / clean).resolve()
            if cand.parent == resolved_dir and cand.is_file():
                candidate = cand
                break
        if candidate is None:
            raise ValueError(f"Model '{clean}' was not found in '{self.model_slot_dir('llm')}' or '{self.models_dir}'.")
        payload = {
            "filename": candidate.name,
            "updated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        }
        tmp_cfg = self.active_model_config_file().with_suffix(".json.tmp")
        tmp_cfg.write_text(json.dumps(payload, indent=2), encoding="utf-8")
        os.replace(tmp_cfg, self.active_model_config_file())
        return candidate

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
        "TRANSFORMERS_CACHE": str(paths.cache_dir / "huggingface"),
        "TORCH_HOME": str(paths.cache_dir / "torch"),
        "LLAMA_CACHE": str(paths.cache_dir / "llama"),
        "PYTHONPYCACHEPREFIX": str(paths.cache_dir / "pycache"),
        "NUMBA_CACHE_DIR": str(paths.cache_dir / "numba"),
        "ORT_CACHE_DIR": str(paths.cache_dir / "onnxruntime"),
        "XDG_CACHE_HOME": str(paths.cache_dir / "xdg"),
    }
    for key, value in overrides.items():
        os.environ[key] = value
    return overrides
