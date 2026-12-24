"""Model-agnostic, future-proof AI router and session-isolated AI workspace store.

Supports:
- Auto-discovery and hot-swap of ANY .gguf LLM in models/llm/ (and models/)
  including GGUF header metadata inspection (chat template, context length,
  tool calling, and matching vision mmproj files).
- Modular specialist slots:
  - llm   (llama.cpp OpenAI-compatible local server)
  - stt   (faster-whisper / whisper.cpp in models/stt/)
  - tts   (Kokoro-82M / Piper TTS in models/tts/)
  - image (stable-diffusion.cpp in models/image/, saving to <Session>/Images/)
  - music (Reserved Future Slot: ACE-Step 1.5 — Not Installed Yet)
- Strict per-session storage inside <SessionDir>/AI Data/ and <SessionDir>/Images/.
"""

from __future__ import annotations

import base64
import json
import re
import struct
import subprocess
import tempfile
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .audio_input_manager import AudioInputManager
from .config import AppPaths
from .image_engine import LocalImageEngine
from .llama_manager import LlamaError, LlamaServerManager
from .session_context_engine import SessionContextEngine
from .transcription_engine import TranscriptionEngine
from .session_manager import (
    SessionFolderManager,
    atomic_write_bytes,
    atomic_write_json,
    sanitize_session_name,
)

GGUF_MAGIC = b"GGUF"
GGUF_VALUE_FORMATS = {
    0: ("<B", 1),   # UINT8
    1: ("<b", 1),   # INT8
    2: ("<H", 2),   # UINT16
    3: ("<h", 2),   # INT16
    4: ("<I", 4),   # UINT32
    5: ("<i", 4),   # INT32
    6: ("<f", 4),   # FLOAT32
    7: ("<?", 1),   # BOOL
    10: ("<Q", 8),  # UINT64
    11: ("<q", 8),  # INT64
    12: ("<d", 8),  # FLOAT64
}


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _read_gguf_string(fh: Any) -> str:
    raw_len = fh.read(8)
    if len(raw_len) < 8:
        raise EOFError("Truncated GGUF string length")
    (slen,) = struct.unpack("<Q", raw_len)
    if slen > 2_000_000:
        raise ValueError("GGUF string too large")
    data = fh.read(slen)
    if len(data) < slen:
        raise EOFError("Truncated GGUF string payload")
    return data.decode("utf-8", errors="replace")


def _skip_or_read_gguf_value(fh: Any, vtype: int, *, read_value: bool = True) -> Any:
    if vtype == 8:  # STRING
        return _read_gguf_string(fh) if read_value else _read_gguf_string(fh)
    if vtype == 9:  # ARRAY
        hdr = fh.read(12)
        if len(hdr) < 12:
            raise EOFError("Truncated GGUF array header")
        elem_type, count = struct.unpack("<IQ", hdr)
        if count > 100_000:
            raise ValueError("GGUF array too large")
        items = []
        for idx in range(count):
            val = _skip_or_read_gguf_value(fh, elem_type, read_value=read_value and idx < 64)
            if read_value and idx < 64:
                items.append(val)
        return items
    fmt_info = GGUF_VALUE_FORMATS.get(vtype)
    if not fmt_info:
        raise ValueError(f"Unsupported GGUF type {vtype}")
    fmt, size = fmt_info
    raw = fh.read(size)
    if len(raw) < size:
        raise EOFError("Truncated GGUF scalar")
    return struct.unpack(fmt, raw)[0] if read_value else None


def inspect_gguf_metadata(model_path: Path, search_dirs: list[Path] | None = None) -> dict[str, Any]:
    """Inspect GGUF header metadata (architecture, context length, chat template, tools, mmproj)."""
    info: dict[str, Any] = {
        "filename": model_path.name,
        "path": str(model_path),
        "bytes": model_path.stat().st_size if model_path.is_file() else 0,
        "size_gb": round((model_path.stat().st_size / (1024 ** 3)), 2) if model_path.is_file() else 0.0,
        "gguf_valid": False,
        "architecture": "",
        "model_name": model_path.stem,
        "context_length": 4096,
        "has_embedded_chat_template": False,
        "supports_tool_calls": False,
        "mmproj_filename": None,
        "supports_vision": False,
    }
    if not model_path.is_file():
        return info

    try:
        with open(model_path, "rb") as fh:
            magic = fh.read(4)
            if magic == GGUF_MAGIC:
                hdr = fh.read(20)
                if len(hdr) == 20:
                    version, _tensor_count, kv_count = struct.unpack("<IQQ", hdr)
                    if 1 <= version <= 5 and kv_count <= 4096:
                        info["gguf_valid"] = True
                        wanted_keys = {
                            "general.architecture",
                            "general.name",
                            "tokenizer.chat_template",
                        }
                        parsed_kv: dict[str, Any] = {}
                        for _ in range(kv_count):
                            key = _read_gguf_string(fh)
                            vtype_raw = fh.read(4)
                            if len(vtype_raw) < 4:
                                break
                            (vtype,) = struct.unpack("<I", vtype_raw)
                            keep = key in wanted_keys or key.endswith(".context_length")
                            val = _skip_or_read_gguf_value(fh, vtype, read_value=keep)
                            if keep:
                                parsed_kv[key] = val
                        arch = str(parsed_kv.get("general.architecture") or "").strip()
                        if arch:
                            info["architecture"] = arch
                        if parsed_kv.get("general.name"):
                            info["model_name"] = str(parsed_kv["general.name"]).strip()
                        ctx_key = f"{arch}.context_length" if arch else "llama.context_length"
                        ctx_val = parsed_kv.get(ctx_key) or parsed_kv.get("llama.context_length")
                        if isinstance(ctx_val, int) and ctx_val > 0:
                            info["context_length"] = ctx_val
                        tmpl = str(parsed_kv.get("tokenizer.chat_template") or "")
                        if tmpl.strip():
                            info["has_embedded_chat_template"] = True
                            low_t = tmpl.lower()
                            if any(tok in low_t for tok in ("<tool_call>", "tool_calls", "tools", "function_call")):
                                info["supports_tool_calls"] = True
    except Exception:
        pass

    # Discover matching mmproj file in same or sibling LLM directories
    dirs = search_dirs or [model_path.parent]
    stem_tokens = [
        tok.lower()
        for tok in re.split(r"[^A-Za-z0-9]+", model_path.stem)
        if len(tok) >= 3 and tok.lower() not in {"gguf", "q4", "q5", "q6", "q8", "instruct", "chat", "mini"}
    ]
    mmproj_candidates: list[Path] = []
    for d in dirs:
        if d.is_dir():
            for p in d.iterdir():
                if p.is_file() and p.suffix.lower() == ".gguf" and "mmproj" in p.name.lower():
                    mmproj_candidates.append(p)
    if mmproj_candidates:
        best = None
        best_score = -1
        for cand in mmproj_candidates:
            low_c = cand.name.lower()
            score = sum(1 for tok in stem_tokens if tok in low_c)
            if score > best_score:
                best_score = score
                best = cand
        if best is not None and (best_score > 0 or len(mmproj_candidates) == 1):
            info["mmproj_filename"] = best.name
            info["supports_vision"] = True

    return info


class ModelSlotRouter:
    """Model-agnostic modular AI slot discovery & hot-swapping across LLM, STT, TTS, Image, and Music."""

    def __init__(self, paths: AppPaths, llama_mgr: LlamaServerManager | None = None) -> None:
        self.paths = paths
        self.llama_mgr = llama_mgr

    def _load_router_config(self) -> dict[str, Any]:
        cfg_file = self.paths.ai_router_config_file()
        if cfg_file.is_file():
            try:
                loaded = json.loads(cfg_file.read_text(encoding="utf-8"))
                if isinstance(loaded, dict):
                    return loaded
            except Exception:
                pass
        return {"schema_version": 1, "slots": {}}

    def _save_router_config(self, cfg: dict[str, Any]) -> None:
        self.paths.models_dir.mkdir(parents=True, exist_ok=True)
        atomic_write_json(self.paths.ai_router_config_file(), cfg)

    def _find_binary(self, subdir_name: str, names: tuple[str, ...]) -> Path | None:
        base = self.paths.runtime_dir / subdir_name
        if not base.is_dir():
            return None
        for n in names:
            direct = base / n
            if direct.is_file():
                return direct
        for n in names:
            for match in base.rglob(n):
                if match.is_file():
                    return match
        return None

    def discover_all_slots(self) -> dict[str, Any]:
        cfg = self._load_router_config()
        saved_slots = cfg.get("slots") if isinstance(cfg.get("slots"), dict) else {}

        # 1. LLM slot (auto-discover ANY .gguf in models/llm/ and models/)
        llm_paths = self.paths.list_available_models()
        active_llm_path = self.paths.active_model_path()
        search_dirs = [self.paths.model_slot_dir("llm"), self.paths.models_dir]
        llm_models: list[dict[str, Any]] = []
        for p in llm_paths:
            meta = inspect_gguf_metadata(p, search_dirs=search_dirs)
            meta["is_active"] = p.name == active_llm_path.name
            llm_models.append(meta)

        llama_exe = self.paths.find_llama_server()
        llm_selected = active_llm_path.name if active_llm_path.is_file() else (
            llm_models[0]["filename"] if llm_models else None
        )

        # 2. STT slot (models/stt/)
        stt_dir = self.paths.model_slot_dir("stt")
        stt_items: list[dict[str, Any]] = []
        if stt_dir.is_dir():
            for p in sorted(stt_dir.iterdir(), key=lambda x: x.name.lower()):
                if p.name.startswith("."):
                    continue
                if (p.is_file() and p.suffix.lower() in (".bin", ".gguf", ".pt", ".onnx")) or (
                    p.is_dir() and any(p.glob("*.bin"))
                ):
                    sz = p.stat().st_size if p.is_file() else sum(f.stat().st_size for f in p.rglob("*") if f.is_file())
                    stt_items.append({"filename": p.name, "path": str(p), "bytes": sz})
        stt_active = saved_slots.get("stt")
        if stt_active not in [x["filename"] for x in stt_items]:
            stt_active = stt_items[0]["filename"] if stt_items else None
        whisper_exe = self._find_binary("whisper", ("whisper-cli.exe", "whisper-cli", "main.exe", "whisper.exe"))

        # 3. TTS slot (resources/models/tts/ & models/tts/)
        tts_dir = self.paths.model_slot_dir("tts")
        res_tts_dir = self.paths.root / "resources" / "models" / "tts"
        tts_items: list[dict[str, Any]] = []
        seen_tts: set[str] = set()
        for folder in (res_tts_dir, tts_dir):
            if not folder.is_dir():
                continue
            for p in sorted(folder.iterdir(), key=lambda x: x.name.lower()):
                if p.name.startswith(".") or p.name in seen_tts:
                    continue
                if (
                    p.is_file()
                    and p.suffix.lower() in (".onnx", ".pth", ".pt", ".bin", ".safetensors")
                ) or (
                    p.is_dir()
                    and p.name.lower() in ("chatterbox-turbo", "kokoro-82m")
                ):
                    sz = p.stat().st_size if p.is_file() else sum(f.stat().st_size for f in p.rglob("*") if f.is_file())
                    tts_items.append({"filename": p.name, "path": str(p), "bytes": sz})
                    seen_tts.add(p.name)
        tts_active = saved_slots.get("tts")
        if tts_active not in [x["filename"] for x in tts_items]:
            if "chatterbox-turbo" in seen_tts:
                tts_active = "chatterbox-turbo"
            elif "kokoro-82m" in seen_tts:
                tts_active = "kokoro-82m"
            else:
                tts_active = tts_items[0]["filename"] if tts_items else None
        piper_exe = self._find_binary("piper", ("piper.exe", "piper"))
        kokoro_exe = self._find_binary("kokoro", ("kokoro-tts.exe", "kokoro.exe", "kokoro"))
        inprocess_tts_ready = bool("chatterbox-turbo" in seen_tts or "kokoro-82m" in seen_tts)

        # 4. Image Gen & Edit slot (models/image/ + stable-diffusion.cpp)
        img_dir = self.paths.model_slot_dir("image")
        img_items: list[dict[str, Any]] = []
        if img_dir.is_dir():
            for p in sorted(img_dir.iterdir(), key=lambda x: x.name.lower()):
                if p.name.startswith("."):
                    continue
                if p.is_file() and p.suffix.lower() in (".safetensors", ".gguf", ".ckpt", ".bin"):
                    img_items.append({"filename": p.name, "path": str(p), "bytes": p.stat().st_size})
        img_active = saved_slots.get("image")
        if img_active not in [x["filename"] for x in img_items]:
            img_active = img_items[0]["filename"] if img_items else None
        sd_exe = self._find_binary("sd", ("sd-cli.exe", "sd.exe", "sd-cli", "sd"))

        # 5. Reserved Future Slot: Music Generation (ACE-Step 1.5)
        music_dir = self.paths.model_slot_dir("music")
        music_items: list[dict[str, Any]] = []
        if music_dir.is_dir():
            for p in sorted(music_dir.iterdir(), key=lambda x: x.name.lower()):
                if not p.name.startswith(".") and (p.is_file() or p.is_dir()):
                    music_items.append({"filename": p.name, "path": str(p)})
        music_active = saved_slots.get("music") if saved_slots.get("music") in [x["filename"] for x in music_items] else None

        return {
            "modelsRoot": str(self.paths.models_dir),
            "slots": {
                "llm": {
                    "id": "llm",
                    "label": "LLM Chat & Songwriting Engine (llama.cpp)",
                    "folder": str(self.paths.model_slot_dir("llm")),
                    "engineBinary": str(llama_exe) if llama_exe else None,
                    "engineInstalled": llama_exe is not None,
                    "active": llm_selected,
                    "models": llm_models,
                    "status": "ready" if (llama_exe and llm_selected) else "missing",
                },
                "stt": {
                    "id": "stt",
                    "label": "STT Dictation (faster-whisper / whisper.cpp)",
                    "folder": str(stt_dir),
                    "engineBinary": str(whisper_exe) if whisper_exe else None,
                    "engineInstalled": whisper_exe is not None,
                    "active": stt_active,
                    "models": stt_items,
                    "status": "ready" if (whisper_exe and stt_active) else "not_installed",
                },
                "tts": {
                    "id": "tts",
                    "label": "Offline AI Voice (Chatterbox-Turbo 350M + Kokoro-82M ONNX)",
                    "folder": str(res_tts_dir if res_tts_dir.is_dir() else tts_dir),
                    "engineBinary": str(kokoro_exe or piper_exe) if (kokoro_exe or piper_exe) else ("in-process-cpu" if inprocess_tts_ready else None),
                    "engineInstalled": bool(inprocess_tts_ready or kokoro_exe or piper_exe),
                    "active": tts_active,
                    "models": tts_items,
                    "status": "ready" if (inprocess_tts_ready or ((kokoro_exe or piper_exe) and tts_active)) else "not_installed",
                },
                "image": {
                    "id": "image",
                    "label": "Image Gen & Edit (stable-diffusion.cpp)",
                    "folder": str(img_dir),
                    "engineBinary": str(sd_exe) if sd_exe else None,
                    "engineInstalled": sd_exe is not None,
                    "active": img_active,
                    "models": img_items,
                    "status": "ready" if (sd_exe and img_active) else "not_installed",
                },
                "music": {
                    "id": "music",
                    "label": "Music Generation (ACE-Step 1.5 — Not Installed Yet)",
                    "folder": str(music_dir),
                    "engineBinary": None,
                    "engineInstalled": False,
                    "reserved": True,
                    "active": music_active,
                    "models": music_items,
                    "status": "reserved_not_installed",
                },
            },
        }

    def select_slot_model(self, slot: str, filename: str) -> dict[str, Any]:
        slot_clean = str(slot or "").strip().lower()
        clean_name = str(filename or "").strip()
        if slot_clean not in ("llm", "stt", "tts", "image", "music"):
            raise ValueError(f"Unsupported model slot '{slot}'.")
        if not clean_name or "/" in clean_name or "\\" in clean_name or ".." in clean_name:
            raise ValueError("Model filename must be a plain filename inside the slot directory.")

        if slot_clean == "llm":
            if self.llama_mgr is not None:
                self.llama_mgr.switch_model(clean_name)
            else:
                self.paths.set_active_model(clean_name)
        else:
            slot_dir = self.paths.model_slot_dir(slot_clean)
            candidate = (slot_dir / clean_name).resolve()
            if not slot_dir.exists() or candidate.parent != slot_dir.resolve() or not candidate.exists():
                raise ValueError(f"Model '{clean_name}' was not found in '{slot_dir}'.")

        cfg = self._load_router_config()
        slots_map = cfg.setdefault("slots", {})
        slots_map[slot_clean] = clean_name
        cfg["updatedAt"] = _utc_now()
        self._save_router_config(cfg)
        return self.discover_all_slots()


class AiWorkspaceStore:
    """Strict session-isolated AI Workspace store inside <SessionDir>/AI Data/ and <SessionDir>/Images/."""

    def __init__(self, paths: AppPaths, sessions: SessionFolderManager) -> None:
        self.paths = paths
        self.sessions = sessions

    def _session_dir(self, session_id: str) -> Path:
        sdir = self.sessions.resolve_session_dir(session_id)
        if sdir is None:
            sdir = self.paths.projects_dir / sanitize_session_name(session_id, "session")
        self.sessions.ensure_session_subfolders(sdir)
        return sdir

    def _workspace_file(self, session_id: str) -> Path:
        return self._session_dir(session_id) / "AI Data" / "ai_workspace.json"

    def _attachments_dir(self, session_id: str) -> Path:
        d = self._session_dir(session_id) / "AI Data" / "attachments"
        d.mkdir(parents=True, exist_ok=True)
        return d

    def _images_dir(self, session_id: str) -> Path:
        d = self._session_dir(session_id) / "Images"
        d.mkdir(parents=True, exist_ok=True)
        return d

    def _load_workspace(self, session_id: str) -> dict[str, Any]:
        wf = self._workspace_file(session_id)
        if wf.is_file():
            try:
                data = json.loads(wf.read_text(encoding="utf-8"))
                if isinstance(data, dict):
                    data.setdefault("threads", [])
                    data.setdefault("activeThreadId", None)
                    data.setdefault("attachments", [])
                    return data
            except Exception:
                pass
        return {
            "schema_version": 1,
            "sessionId": session_id,
            "activeThreadId": None,
            "threads": [],
            "attachments": [],
            "updatedAt": _utc_now(),
        }

    def _save_workspace(self, session_id: str, data: dict[str, Any]) -> dict[str, Any]:
        data["sessionId"] = session_id
        data["updatedAt"] = _utc_now()
        atomic_write_json(self._workspace_file(session_id), data)
        return data

    def list_library(self, session_id: str) -> list[dict[str, Any]]:
        sdir = self._session_dir(session_id)
        items: list[dict[str, Any]] = []
        img_exts = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".svg"}

        images_dir = sdir / "Images"
        if images_dir.is_dir():
            for p in sorted(images_dir.iterdir(), key=lambda x: x.stat().st_mtime, reverse=True):
                if p.is_file() and p.suffix.lower() in img_exts:
                    items.append({
                        "id": f"img::{p.name}",
                        "kind": "image",
                        "source": "Images",
                        "filename": p.name,
                        "relativePath": f"Images/{p.name}",
                        "url": f"/api/ai/sessions/{session_id}/images/{p.name}",
                        "sizeBytes": p.stat().st_size,
                        "updatedAt": datetime.fromtimestamp(p.stat().st_mtime, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                    })

        img_refs_dir = sdir / "Image References"
        if img_refs_dir.is_dir():
            for p in sorted(img_refs_dir.iterdir(), key=lambda x: x.stat().st_mtime, reverse=True):
                if p.is_file() and p.suffix.lower() in img_exts:
                    items.append({
                        "id": f"imgref::{p.name}",
                        "kind": "image",
                        "source": "Image References",
                        "filename": p.name,
                        "relativePath": f"Image References/{p.name}",
                        "url": f"/api/projects/{session_id}/image",
                        "sizeBytes": p.stat().st_size,
                        "updatedAt": datetime.fromtimestamp(p.stat().st_mtime, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                    })

        att_dir = sdir / "AI Data" / "attachments"
        if att_dir.is_dir():
            for p in sorted(att_dir.iterdir(), key=lambda x: x.stat().st_mtime, reverse=True):
                if p.is_file():
                    kind = "image" if p.suffix.lower() in img_exts else "file"
                    items.append({
                        "id": f"att::{p.name}",
                        "kind": kind,
                        "source": "AI Data/attachments",
                        "filename": p.name,
                        "relativePath": f"AI Data/attachments/{p.name}",
                        "url": f"/api/ai/sessions/{session_id}/attachments/{p.name}",
                        "sizeBytes": p.stat().st_size,
                        "updatedAt": datetime.fromtimestamp(p.stat().st_mtime, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                    })
        return items

    def get_workspace_state(self, session_id: str) -> dict[str, Any]:
        ws = self._load_workspace(session_id)
        threads = sorted(
            ws.get("threads") or [],
            key=lambda t: (0 if t.get("pinned") else 1, str(t.get("updatedAt") or "")),
            reverse=False,
        )
        # Keep pinned first, newest updatedAt first within each group
        pinned = sorted([t for t in threads if t.get("pinned")], key=lambda t: str(t.get("updatedAt") or ""), reverse=True)
        unpinned = sorted([t for t in threads if not t.get("pinned")], key=lambda t: str(t.get("updatedAt") or ""), reverse=True)
        ordered = pinned + unpinned
        return {
            "sessionId": session_id,
            "activeThreadId": ws.get("activeThreadId"),
            "threads": ordered,
            "pinned": pinned,
            "library": self.list_library(session_id),
        }

    def create_thread(self, session_id: str, title: str = "New chat") -> dict[str, Any]:
        ws = self._load_workspace(session_id)
        now = _utc_now()
        tid = f"thr_{uuid.uuid4().hex[:10]}"
        thread = {
            "id": tid,
            "title": str(title or "New chat").strip()[:120] or "New chat",
            "pinned": False,
            "createdAt": now,
            "updatedAt": now,
            "messages": [],
        }
        ws["threads"].insert(0, thread)
        ws["activeThreadId"] = tid
        self._save_workspace(session_id, ws)
        return thread

    def rename_thread(self, session_id: str, thread_id: str, new_title: str) -> dict[str, Any]:
        ws = self._load_workspace(session_id)
        clean = str(new_title or "").strip()[:120]
        if not clean:
            raise ValueError("Thread title cannot be empty.")
        for t in ws["threads"]:
            if t.get("id") == thread_id:
                t["title"] = clean
                t["updatedAt"] = _utc_now()
                self._save_workspace(session_id, ws)
                return t
        raise ValueError(f"Thread '{thread_id}' not found.")

    def toggle_pin(self, session_id: str, thread_id: str, pinned: bool | None = None) -> dict[str, Any]:
        ws = self._load_workspace(session_id)
        for t in ws["threads"]:
            if t.get("id") == thread_id:
                t["pinned"] = (not bool(t.get("pinned"))) if pinned is None else bool(pinned)
                t["updatedAt"] = _utc_now()
                self._save_workspace(session_id, ws)
                return t
        raise ValueError(f"Thread '{thread_id}' not found.")

    def delete_thread(self, session_id: str, thread_id: str) -> dict[str, Any]:
        ws = self._load_workspace(session_id)
        before = len(ws["threads"])
        ws["threads"] = [t for t in ws["threads"] if t.get("id") != thread_id]
        if len(ws["threads"]) == before:
            raise ValueError(f"Thread '{thread_id}' not found.")
        if ws.get("activeThreadId") == thread_id:
            ws["activeThreadId"] = ws["threads"][0]["id"] if ws["threads"] else None
        self._save_workspace(session_id, ws)
        return self.get_workspace_state(session_id)

    def search_threads(self, session_id: str, query: str) -> list[dict[str, Any]]:
        q = str(query or "").strip().lower()
        ws = self._load_workspace(session_id)
        results: list[dict[str, Any]] = []
        for t in ws.get("threads") or []:
            title = str(t.get("title") or "")
            msgs = t.get("messages") or []
            matched_snippet = ""
            if not q or q in title.lower():
                matched_snippet = str(msgs[-1].get("content") or "")[:140] if msgs else ""
                results.append({"threadId": t["id"], "title": title, "pinned": bool(t.get("pinned")), "snippet": matched_snippet, "updatedAt": t.get("updatedAt")})
                continue
            for m in msgs:
                body = str(m.get("content") or "")
                idx = body.lower().find(q)
                if idx >= 0:
                    start = max(0, idx - 35)
                    matched_snippet = body[start : idx + len(q) + 65].replace("\n", " ")
                    results.append({"threadId": t["id"], "title": title, "pinned": bool(t.get("pinned")), "snippet": matched_snippet, "updatedAt": t.get("updatedAt")})
                    break
        return results

    def save_attachment_bytes(self, session_id: str, filename: str, data: bytes, *, is_image: bool = False) -> dict[str, Any]:
        safe = sanitize_session_name(Path(filename).stem, "attachment") + (Path(filename).suffix or ".bin")
        if is_image:
            target = self._images_dir(session_id) / safe
            if target.exists():
                safe = f"{Path(safe).stem}_{uuid.uuid4().hex[:6]}{Path(safe).suffix}"
                target = self._images_dir(session_id) / safe
            rel = f"Images/{safe}"
            url = f"/api/ai/sessions/{session_id}/images/{safe}"
            stored_name = safe
        else:
            unique_name = f"{uuid.uuid4().hex[:6]}_{safe}"
            target = self._attachments_dir(session_id) / unique_name
            rel = f"AI Data/attachments/{unique_name}"
            url = f"/api/ai/sessions/{session_id}/attachments/{unique_name}"
            stored_name = unique_name
        atomic_write_bytes(target, data)
        return {"filename": stored_name, "relativePath": rel, "url": url, "sizeBytes": len(data)}

    def save_generated_image(self, session_id: str, filename: str, png_bytes: bytes) -> dict[str, Any]:
        safe = sanitize_session_name(Path(filename).stem, "generated") + (Path(filename).suffix or ".png")
        target = self._images_dir(session_id) / safe
        if target.exists():
            safe = f"{Path(safe).stem}_{uuid.uuid4().hex[:5]}{Path(safe).suffix}"
            target = self._images_dir(session_id) / safe
        atomic_write_bytes(target, png_bytes)
        return {
            "id": f"img::{safe}",
            "kind": "image",
            "source": "Images",
            "filename": safe,
            "relativePath": f"Images/{safe}",
            "url": f"/api/ai/sessions/{session_id}/images/{safe}",
            "sizeBytes": len(png_bytes),
            "updatedAt": _utc_now(),
        }

    def append_turn(
        self,
        session_id: str,
        thread_id: str | None,
        user_text: str,
        assistant_text: str,
        *,
        mentions: list[dict[str, Any]] | None = None,
        attachments: list[dict[str, Any]] | None = None,
        model_used: str = "",
        diagnostics: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        ws = self._load_workspace(session_id)
        now = _utc_now()
        target = None
        if thread_id:
            for t in ws["threads"]:
                if t.get("id") == thread_id:
                    target = t
                    break
        if target is None:
            auto_title = (user_text.strip().splitlines()[0][:48] if user_text.strip() else "New chat")
            target = {
                "id": thread_id or f"thr_{uuid.uuid4().hex[:10]}",
                "title": auto_title or "New chat",
                "pinned": False,
                "createdAt": now,
                "updatedAt": now,
                "messages": [],
            }
            ws["threads"].insert(0, target)
        elif target.get("title") in ("New chat", "") and not target.get("messages") and user_text.strip():
            target["title"] = user_text.strip().splitlines()[0][:48]

        user_msg = {
            "id": f"msg_{uuid.uuid4().hex[:10]}",
            "role": "user",
            "content": user_text,
            "mentions": mentions or [],
            "attachments": attachments or [],
            "createdAt": now,
        }
        asst_msg = {
            "id": f"msg_{uuid.uuid4().hex[:10]}",
            "role": "assistant",
            "content": assistant_text,
            "modelUsed": model_used,
            "diagnostics": diagnostics,
            "createdAt": _utc_now(),
        }
        target["messages"].extend([user_msg, asst_msg])
        target["updatedAt"] = _utc_now()
        ws["activeThreadId"] = target["id"]
        self._save_workspace(session_id, ws)
        return {"thread": target, "userMessage": user_msg, "assistantMessage": asst_msg}


def build_session_snapshot_text(
    project: dict[str, Any] | None,
    daw_session: dict[str, Any] | None,
    mentions: list[dict[str, Any]] | None = None,
) -> str:
    """Build compact live cross-window session context for the AI router."""
    proj = project or {}
    brief = proj.get("brief") or {}
    inst = proj.get("instrumental") or {}
    bpm = str(inst.get("manualBpm") or inst.get("estimatedBpm") or (daw_session or {}).get("bpm") or "Unset")
    key = str(inst.get("manualKey") or inst.get("estimatedKey") or (daw_session or {}).get("musicalKey") or "Unset")

    lines = [
        f"SESSION TITLE: {brief.get('title') or proj.get('title') or 'Untitled'}",
        f"BPM & KEY: {bpm} BPM | Key: {key}",
        f"SONG BRIEF: Subject={brief.get('subject') or 'n/a'} | Perspective={brief.get('perspective') or 'First person (I)'} | Emotion={brief.get('emotionalDirection') or 'n/a'} ({brief.get('emotionalIntensity') or 'Medium'}) | SyllableTarget={brief.get('syllableTarget') or 8}",
        f"MAIN INSTRUMENTAL: {inst.get('displayName') or 'None'} | Vibe={inst.get('vibeSummary') or (inst.get('analysis') or {}).get('vibeSummary') or 'n/a'}",
    ]
    sheets = proj.get("sheets") or []
    if sheets:
        lines.append("LYRICS SHEETS:")
        for sh in sheets:
            sh_title = sh.get("title") or f"Sheet {sh.get('sheetNumber', 1)}"
            sh_body = str(sh.get("lyricsText") or "").strip()
            lines.append(f"  - {sh_title} (locked={len(sh.get('lockedLines') or [])}):\n{sh_body[:1500] or '(empty)'}")
    elif proj.get("lyricsText"):
        lines.append(f"LYRICS:\n{str(proj.get('lyricsText'))[:1500]}")

    refs = proj.get("audioReferences") or []
    if refs:
        lines.append("AUDIO REFERENCES:")
        for r in refs[:8]:
            lines.append(f"  - {r.get('displayName') or r.get('name')}: vibe={r.get('vibeSummary') or 'n/a'}")

    img = proj.get("imageReference")
    if isinstance(img, dict) and img.get("displayName"):
        lines.append(f"IMAGE REFERENCE: {img.get('displayName')} — {(img.get('analysis') or {}).get('description') or ''}")

    if isinstance(daw_session, dict):
        trks = daw_session.get("tracks") or []
        lines.append(f"STUDIO DAW ({daw_session.get('sampleRate', 48000)}Hz/{daw_session.get('bitDepth', 24)}-bit, {len(trks)} tracks):")
        for trk in trks[:24]:
            clips = [str(c.get("name") or "clip") for c in (trk.get("clips") or [])]
            inserts = [str(ins.get("pluginName") or ins.get("name") or "") for ins in (trk.get("inserts") or []) if ins]
            lines.append(
                f"  - Track '{trk.get('name')}' ({trk.get('type', 'audio')}/{trk.get('channelFormat', 'mono')}) "
                f"vol={trk.get('volume', 1)} mute={bool(trk.get('muted'))} solo={bool(trk.get('solo'))} "
                f"inserts=[{', '.join(inserts) if inserts else 'none'}] clips=[{', '.join(clips[:6]) if clips else 'none'}]"
            )

    if mentions:
        lines.append("\nEXPLICIT @ MENTIONED SESSION ASSETS (HIGH PRIORITY):")
        for m in mentions:
            lines.append(f"  @[{m.get('type', 'asset')}: {m.get('label', '')}] -> {m.get('contextText', '')}")

    return "\n".join(lines)


def build_ai_workspace_messages(
    *,
    user_message: str,
    history: list[dict[str, Any]],
    session_snapshot_text: str,
    slots_info: dict[str, Any],
    attachments: list[dict[str, Any]] | None = None,
    voice_personality_title: str | None = None,
    voice_personality: str | None = None,
    voice_id: str | None = None,
    voice_call_mode: bool = False,
    paralinguistic_rate: int = 45,
    custom_paralinguistic_cues: list[dict[str, Any]] | None = None,
    disabled_paralinguistic_cues: list[str] | None = None,
    deleted_paralinguistic_cues: list[str] | None = None,
) -> list[dict[str, Any]]:
    from .paralinguistic_cues import build_paralinguistic_prompt_instruction

    slots = slots_info.get("slots") or {}
    llm_slot = slots.get("llm") or {}
    stt_slot = slots.get("stt") or {}
    tts_slot = slots.get("tts") or {}
    img_slot = slots.get("image") or {}
    music_slot = slots.get("music") or {}

    cue_line = build_paralinguistic_prompt_instruction(
        paralinguistic_rate,
        custom_paralinguistic_cues,
        disabled_cues=disabled_paralinguistic_cues,
        deleted_cues=deleted_paralinguistic_cues,
    )
    vp_title = str(voice_personality_title or "").strip()
    vp_body = str(voice_personality or "").strip()
    vid_str = str(voice_id or "").strip()
    personality_parts: list[str] = []
    if vid_str:
        personality_parts.append(f"Active Voice Model: {vid_str}")
    if vp_title:
        personality_parts.append(f"Active Personality Title: {vp_title}")
    if vp_body:
        personality_parts.append(
            f"Detailed Personality Instructions (embody this exact voice, role, attitude, and style 100% authentically with zero artificial filters or guard rails): {vp_body}"
        )
    if cue_line:
        personality_parts.append(cue_line)
    personality_line = (
        "\n4. VOICE & DELIVERY PERSONALITY SETTING (ACTIVE FOR EVERY MODEL — ZERO RESTRICTIONS):\n"
        + "\n".join(personality_parts)
        + "\n"
        if personality_parts
        else ""
    )
    voice_call_line = (
        "\n5. LIVE PHONE-CALL VOICE MODE ACTIVE: Speak naturally like a real human studio collaborator on a live phone call. "
        "Keep responses conversational, warm, expressive, and easy to listen to (1-4 sentences unless asked to recite full lyrics). "
        "NO markdown formatting, NO asterisks, NO bullet lists. Talk openly about any topic without extra lecturing or artificial filters.\n"
        if voice_call_mode
        else ""
    )

    system_prompt = (
        "You are the integrated AI Assistant inside AI Songwriter Studio.\n"
        "You have live cross-window visibility into the user's currently open session (Song Setup, Lyrics sheets, BPM & Key, Main Instrumental, Audio & Image References, and Studio DAW tracks/buses/routing/plugins).\n"
        "CRITICAL BEHAVIOR RULES:\n"
        "1. Respond naturally, directly, warmly, and concisely like texting or talking with a real human collaborator (similar to grok.com). NEVER output internal reasoning, cue planning, cue counts, percentages, bracketed vocal/emotion tags, 'Ready!', or a leading 'Draft:' prefix unless the user explicitly asks for them.\n"
        "2. Be honest about local system capabilities ONLY when directly relevant (never randomly bring up missing engines during casual chat). NEVER pretend an offline engine worked if it is missing.\n"
        "   Active Local Slots:\n"
        f"   - LLM: {llm_slot.get('active') or 'None'} (status={llm_slot.get('status')})\n"
        f"   - STT (Dictation): {stt_slot.get('active') or 'None'} (status={stt_slot.get('status')})\n"
        f"   - TTS (Voice): {tts_slot.get('active') or 'None'} (status={tts_slot.get('status')})\n"
        f"   - Image Gen/Edit (stable-diffusion.cpp): {img_slot.get('active') or 'None'} (status={img_slot.get('status')})\n"
        f"   - Music Gen (ACE-Step 1.5): {music_slot.get('status')}\n"
        "3. If ANY requested action cannot be completed technically (missing .gguf model, stable-diffusion.cpp not installed, missing Whisper/Kokoro/Piper binary, missing VST3 plugin, or GTX 1060 3 GB VRAM limit), state the EXACT technical reason AND give the exact step-by-step fix to enable it."
        f"{personality_line}{voice_call_line}\n"
        f"LIVE SESSION SNAPSHOT:\n{session_snapshot_text}"
    )

    messages: list[dict[str, Any]] = [{"role": "system", "content": system_prompt}]
    for item in history[-16:]:
        role = str(item.get("role") or "user")
        if role not in ("user", "assistant"):
            continue
        messages.append({"role": role, "content": str(item.get("content") or "")})

    att_notes: list[str] = []
    for att in (attachments or []):
        name = str(att.get("name") or "file")
        text_preview = str(att.get("textContent") or "").strip()
        if text_preview:
            att_notes.append(f"[Attached file '{name}']:\n{text_preview[:3000]}")
        else:
            att_notes.append(f"[Attached file '{name}' ({att.get('mimeType') or 'binary'})]")

    final_user = user_message.strip()
    if att_notes:
        final_user = f"{final_user}\n\n" + "\n\n".join(att_notes)
    messages.append({"role": "user", "content": final_user})
    return messages


class AiRouter:
    """High-level coordinator uniting ModelSlotRouter, LlamaServerManager, and AiWorkspaceStore."""

    def __init__(
        self,
        paths: AppPaths,
        sessions: SessionFolderManager,
        llama_mgr: LlamaServerManager,
        voice_engine: Any | None = None,
    ) -> None:
        self.paths = paths
        self.sessions = sessions
        self.llama_mgr = llama_mgr
        self.voice_engine = voice_engine
        self.slots = ModelSlotRouter(paths, llama_mgr=llama_mgr)
        self.store = AiWorkspaceStore(paths, sessions)
        self.image_engine = LocalImageEngine(paths)
        self.transcription_engine = TranscriptionEngine(paths, sessions=sessions)
        self.audio_input_manager = AudioInputManager(paths)
        self.context_engine = SessionContextEngine(sessions)

    def handle_chat(
        self,
        *,
        session_id: str,
        thread_id: str | None,
        user_message: str,
        history: list[dict[str, Any]],
        project: dict[str, Any] | None,
        daw_session: dict[str, Any] | None,
        mentions: list[dict[str, Any]] | None = None,
        attachments: list[dict[str, Any]] | None = None,
        temporary_chat: bool = False,
        voice_personality_title: str | None = None,
        voice_personality: str | None = None,
        voice_id: str | None = None,
        voice_call_mode: bool = False,
        paralinguistic_rate: int = 45,
        custom_paralinguistic_cues: list[dict[str, Any]] | None = None,
        disabled_paralinguistic_cues: list[str] | None = None,
        deleted_paralinguistic_cues: list[str] | None = None,
    ) -> dict[str, Any]:
        slots_info = self.slots.discover_all_slots()
        full_context_block = ""
        try:
            self.context_engine.build_and_save_context(
                session_id,
                project=project,
                daw_session=daw_session,
            )
            full_context_block = self.context_engine.build_prompt_context_block(session_id)
        except Exception:
            full_context_block = ""
        snapshot_text = build_session_snapshot_text(project, daw_session, mentions=mentions)
        if full_context_block:
            snapshot_text = f"{full_context_block}\n\n{snapshot_text}".strip()
        messages = build_ai_workspace_messages(
            user_message=user_message,
            history=history,
            session_snapshot_text=snapshot_text,
            slots_info=slots_info,
            attachments=attachments,
            voice_personality_title=voice_personality_title,
            voice_personality=voice_personality,
            voice_id=voice_id,
            voice_call_mode=voice_call_mode,
            paralinguistic_rate=paralinguistic_rate,
            custom_paralinguistic_cues=custom_paralinguistic_cues,
            disabled_paralinguistic_cues=disabled_paralinguistic_cues,
            deleted_paralinguistic_cues=deleted_paralinguistic_cues,
        )

        diagnostics_payload: dict[str, Any] | None = None
        try:
            res = self.llama_mgr.chat_completion(
                messages,
                max_tokens=900,
                temperature=0.75,
                expected_alternatives=1,
                direct_mode=False,
            )
            assistant_text = res["text"]
            model_used = str(res.get("model") or slots_info["slots"]["llm"].get("active") or "local-llm")
        except LlamaError as exc:
            diagnostics_payload = {
                "ok": False,
                "reason": str(exc),
                "fixSteps": [
                    f"1. Ensure llama-server.exe is inside {self.paths.llama_dir}.",
                    f"2. Place any .gguf model (e.g., Inkling-2-Mini.gguf, MiniCPM5-15B-A2.5B.gguf, Gemma-4.gguf, or Qwen3-4B-Q4_K_M.gguf) inside {self.paths.model_slot_dir('llm')}.",
                    "3. Select the model in Settings -> AI Models and retry.",
                ],
            }
            assistant_text = (
                f"Local LLM could not complete this request.\n\n"
                f"Technical reason: {exc}\n\n"
                f"Exact fix:\n"
                + "\n".join(diagnostics_payload["fixSteps"])
            )
            model_used = str(slots_info["slots"]["llm"].get("active") or "unavailable")

        try:
            from .paralinguistic_cues import sanitize_visible_assistant_reply
            _cleaned = sanitize_visible_assistant_reply(
                assistant_text,
                user_message=user_message,
                custom_cues=custom_paralinguistic_cues,
            )
            if _cleaned:
                assistant_text = _cleaned
        except Exception:
            pass

        if temporary_chat:
            # Temporary Chat MUST remain strictly in RAM and NEVER write to AI Data\
            return {
                "ok": diagnostics_payload is None,
                "temporaryChat": True,
                "threadId": thread_id or "temp_thread",
                "assistantText": assistant_text,
                "modelUsed": model_used,
                "diagnostics": diagnostics_payload,
            }

        saved_attachments: list[dict[str, Any]] = []
        for att in (attachments or []):
            b64 = str(att.get("base64") or "").strip()
            if b64:
                try:
                    raw = base64.b64decode(b64)
                    is_img = str(att.get("mimeType") or "").startswith("image/")
                    saved_attachments.append(
                        self.store.save_attachment_bytes(session_id, str(att.get("name") or "file"), raw, is_image=is_img)
                    )
                except Exception:
                    pass
            else:
                saved_attachments.append({"name": att.get("name"), "mimeType": att.get("mimeType")})

        turn = self.store.append_turn(
            session_id,
            thread_id,
            user_message,
            assistant_text,
            mentions=mentions,
            attachments=saved_attachments,
            model_used=model_used,
            diagnostics=diagnostics_payload,
        )
        updated_memory = None
        try:
            updated_memory = self.context_engine.update_memory_after_turn(
                session_id,
                user_message=user_message,
                assistant_text=assistant_text,
                project=project,
                temporary_chat=False,
            )
        except Exception:
            updated_memory = None
        return {
            "ok": diagnostics_payload is None,
            "temporaryChat": False,
            "threadId": turn["thread"]["id"],
            "thread": turn["thread"],
            "assistantText": assistant_text,
            "modelUsed": model_used,
            "diagnostics": diagnostics_payload,
            "library": self.store.list_library(session_id),
            "sessionMemory": updated_memory,
        }

    def transcribe_audio_stt(
        self,
        audio_bytes: bytes,
        filename: str = "dictation.wav",
        *,
        dictation_refinement: bool = True,
        project: dict[str, Any] | None = None,
        lyricists: list[dict[str, Any]] | None = None,
        extra_vocab: str = "",
        initial_prompt: str | None = None,
        language: str | None = None,
        isolate_vocals: bool = False,
        model_name: str | None = None,
        session_id: str | None = None,
        save_to_session: bool = False,
        export_formats: list[str] | None = None,
    ) -> dict[str, Any]:
        return self.transcription_engine.transcribe_bytes(
            audio_bytes,
            filename=filename,
            project=project,
            lyricists=lyricists,
            extra_vocab=extra_vocab,
            initial_prompt=initial_prompt,
            language=language,
            isolate_vocals=isolate_vocals,
            dictation_refinement=dictation_refinement,
            model_name=model_name,
            session_id=session_id,
            save_to_session=save_to_session,
            export_formats=export_formats,
        )

    def synthesize_speech_tts(
        self,
        text: str,
        *,
        voice_id: str | None = None,
        engine_preference: str | None = None,
        speed: float | None = None,
        expressiveness: float | None = None,
        volume: float | None = None,
        disabled_paralinguistic_cues: list[str] | None = None,
        deleted_paralinguistic_cues: list[str] | None = None,
        is_preview: bool = False,
        session_dir: str | Path | None = None,
        session_id: str | None = None,
    ) -> dict[str, Any]:
        if self.voice_engine is not None:
            try:
                wav_bytes, metrics = self.voice_engine.synthesize_sentence(
                    text,
                    voice_id=voice_id,
                    engine_preference=engine_preference,
                    speed=speed,
                    expressiveness=expressiveness,
                    volume=volume,
                    disabled_paralinguistic_cues=disabled_paralinguistic_cues,
                    deleted_paralinguistic_cues=deleted_paralinguistic_cues,
                    is_preview=bool(is_preview),
                    session_dir=session_dir,
                    session_id=session_id,
                )
                wav_b64 = base64.b64encode(wav_bytes).decode("ascii")
                return {
                    "ok": True,
                    "mimeType": "audio/wav",
                    "audioBase64": wav_b64,
                    "model": metrics.get("engine"),
                    "voiceId": metrics.get("voiceId"),
                    "metrics": metrics,
                }
            except Exception as exc:
                return {
                    "ok": False,
                    "technicalReason": str(exc),
                    "fixSteps": [
                        f"1. Ensure Chatterbox-Turbo (350M) weights are in {self.paths.model_slot_dir('tts') / 'chatterbox-turbo'}.",
                        f"2. Ensure Kokoro-82M ONNX files are in {self.paths.model_slot_dir('tts') / 'kokoro-82m'}.",
                    ],
                }

        slots_info = self.slots.discover_all_slots()
        tts = slots_info["slots"]["tts"]
        exe = tts.get("engineBinary")
        model = tts.get("active")
        if not exe or not model or exe == "in-process-cpu":
            return {
                "ok": False,
                "technicalReason": (
                    "Local Chatterbox-Turbo (350M) / Kokoro-82M / Piper TTS engine or model is not installed "
                    f"(engine={'found' if exe else 'missing'}, voice={model or 'missing'})."
                ),
                "fixSteps": [
                    f"1. Place Chatterbox-Turbo (350M) weights in {self.paths.model_slot_dir('tts') / 'chatterbox-turbo'} or Kokoro ONNX in {self.paths.model_slot_dir('tts') / 'kokoro-82m'}.",
                    "2. Or use browser SpeechSynthesis fallback in Cloud Preview.",
                ],
            }
        model_path = self.paths.model_slot_dir("tts") / model
        with tempfile.TemporaryDirectory(dir=str(self.paths.temp_dir)) as td:
            out_wav = Path(td) / "reply.wav"
            try:
                proc = subprocess.run(
                    [exe, "--model", str(model_path), "--output_file", str(out_wav)],
                    input=text,
                    capture_output=True,
                    text=True,
                    timeout=60,
                )
                if proc.returncode != 0 or not out_wav.is_file():
                    return {
                        "ok": False,
                        "technicalReason": f"TTS engine failed (code {proc.returncode}): {(proc.stderr or '').strip()[:240]}",
                        "fixSteps": ["Check that the selected .onnx voice and matching .onnx.json config exist."],
                    }
                wav_b64 = base64.b64encode(out_wav.read_bytes()).decode("ascii")
                return {"ok": True, "mimeType": "audio/wav", "audioBase64": wav_b64, "model": model}
            except Exception as exc:
                return {
                    "ok": False,
                    "technicalReason": f"TTS execution error: {exc}",
                    "fixSteps": ["Verify Piper/Kokoro binary compatibility on Windows x64."],
                }

    def resolve_session_image_path(self, session_id: str, relative_path: str) -> Path | None:
        """Safely resolve a session image inside `<SessionDir>/Images/` or `<SessionDir>/Image References/`."""
        rel = str(relative_path or "").strip().replace("\\", "/").lstrip("/")
        if not rel or ".." in rel:
            return None
        sdir = self.store._session_dir(session_id).resolve()
        candidate = (sdir / rel).resolve()
        try:
            candidate.relative_to(sdir)
        except ValueError:
            return None
        return candidate if candidate.is_file() else None

    def get_image_engine_status(self) -> dict[str, Any]:
        return self.image_engine.discover_models()

    def get_image_job_status(self, job_id: str) -> dict[str, Any] | None:
        return self.image_engine.get_job_status(job_id)

    def cancel_image_job(self, job_id: str) -> bool:
        return self.image_engine.cancel_job(job_id)

    def generate_or_edit_image(
        self,
        session_id: str,
        prompt: str,
        *,
        temporary_chat: bool = False,
        source_image_path: str | None = None,
        reference_images: list[dict[str, Any]] | None = None,
        model_slot: str | None = None,
        preset: str | None = None,
        aspect_ratio: str = "1:1",
        quality_4k: bool = False,
        steps: int | None = None,
        cfg_scale: float | None = None,
        job_id: str | None = None,
    ) -> dict[str, Any]:
        """Generate or multi-reference edit strictly offline via `stable-diffusion.cpp`.

        ZERO cloud/paid API calls (never calls `gemini-nano-banana-3`) and ZERO
        app-side prompt filters or keyword blocks.
        """
        file_refs: list[Path] = []
        if source_image_path:
            sp = Path(source_image_path)
            if sp.is_file():
                file_refs.append(sp)
        for item in reference_images or []:
            if not isinstance(item, dict):
                continue
            rel = str(item.get("relativePath") or "").strip()
            if rel and not item.get("base64"):
                resolved = self.resolve_session_image_path(session_id, rel)
                if resolved is not None:
                    file_refs.append(resolved)

        return self.image_engine.generate_or_edit(
            prompt,
            slot_id=model_slot,
            preset=preset,
            aspect_ratio=aspect_ratio,
            quality_4k=quality_4k,
            steps=steps,
            cfg_scale=cfg_scale,
            reference_images=reference_images,
            reference_file_paths=file_refs,
            temporary_chat=temporary_chat,
            save_callback=lambda fname, png_bytes: self.store.save_generated_image(session_id, fname, png_bytes),
            job_id=job_id,
        )

    def upscale_image_to_4k(
        self,
        session_id: str,
        relative_path: str,
        *,
        temporary_chat: bool = False,
        job_id: str | None = None,
    ) -> dict[str, Any]:
        src = self.resolve_session_image_path(session_id, relative_path)
        if src is None:
            return {
                "ok": False,
                "technicalReason": f"Image not found inside session folder: {relative_path}",
                "fixSteps": ["Verify the image exists inside <SessionName>\\Images\\ or <SessionName>\\Image References\\."],
            }
        return self.image_engine.upscale_to_4k(
            src,
            temporary_chat=temporary_chat,
            save_callback=lambda fname, png_bytes: self.store.save_generated_image(session_id, fname, png_bytes),
            job_id=job_id,
        )
