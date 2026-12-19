from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .config import AppPaths

AISONG_SCHEMA_VERSION = 3
MAX_SESSION_BACKUPS = 10
ALLOWED_SAMPLE_RATES = (44100, 48000, 88200, 96000, 192000)
ALLOWED_BIT_DEPTHS = (16, 24, 32)

SESSION_SUBFOLDERS: tuple[str, ...] = (
    "Audio Files",
    "Main Instrumental",
    "Audio References",
    "Images",
    "Image References",
    "Text",
    "BPM & Key",
    "AI Data",
    "Session Backups",
)


class SessionFolderError(Exception):
    pass


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _stamp_compact() -> str:
    return datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")


def sanitize_session_name(name: str, fallback: str = "Untitled Session") -> str:
    raw = str(name or "").strip()
    # Strip Windows forbidden chars <>:"/\|?* and control chars
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "_", raw).strip(" .")
    if not cleaned:
        cleaned = fallback
    return cleaned[:96]


def atomic_write_bytes(target: Path, data: bytes) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.parent / f".{target.name}.{uuid.uuid4().hex[:8]}.tmp"
    try:
        with open(tmp, "wb") as fh:
            fh.write(data)
            fh.flush()
            try:
                os.fsync(fh.fileno())
            except OSError:
                pass
        os.replace(tmp, target)
    except Exception:
        try:
            if tmp.exists():
                tmp.unlink()
        except OSError:
            pass
        raise


def atomic_write_text(target: Path, text: str) -> None:
    atomic_write_bytes(target, text.encode("utf-8"))


def atomic_write_json(target: Path, payload: Any) -> None:
    atomic_write_text(target, json.dumps(payload, indent=2, ensure_ascii=False))


def _ensure_relative_only(rel: str | None) -> str | None:
    if not rel:
        return None
    norm = str(rel).replace("\\", "/").strip()
    if not norm:
        return None
    # Strip any accidental leading slash or drive prefix
    if len(norm) >= 2 and norm[1] == ":" and norm[0].isalpha():
        return Path(norm).name
    if norm.startswith("/"):
        norm = norm.lstrip("/")
    if ".." in Path(norm).parts:
        return None
    return norm


def _default_ai_data(session_id: str, session_name: str) -> dict[str, Any]:
    return {
        "schema_version": 1,
        "sessionId": session_id,
        "sessionName": session_name,
        "notes": "",
        "promptHistory": [],
        "customContext": "",
        "updatedAt": _utc_now(),
    }


def _pdf_escape(text: str) -> str:
    # Keep printable ASCII; normalize smart quotes/dashes safely
    cleaned = (
        text.replace("\u2018", "'")
        .replace("\u2019", "'")
        .replace("\u201c", '"')
        .replace("\u201d", '"')
        .replace("\u2013", "-")
        .replace("\u2014", "--")
        .replace("\u2026", "...")
    )
    ascii_safe = cleaned.encode("latin-1", "replace").decode("latin-1")
    return ascii_safe.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def build_lyrics_pdf_bytes(
    session_title: str,
    bpm: str | int | float | None,
    musical_key: str | None,
    sheets: list[dict[str, Any]],
) -> bytes:
    """Minimal, dependency-free valid PDF 1.4 generator for Lyrics Export."""
    lines_all: list[tuple[str, int, bool]] = []
    title_str = str(session_title or "Untitled Song").strip() or "Untitled Song"
    lines_all.append((title_str, 16, True))
    meta_parts: list[str] = []
    if bpm not in (None, ""):
        meta_parts.append(f"BPM: {bpm}")
    if musical_key:
        meta_parts.append(f"Key: {musical_key}")
    meta_parts.append(f"Exported: {datetime.now().strftime('%Y-%m-%d %H:%M')}")
    lines_all.append(("  |  ".join(meta_parts), 9, False))
    lines_all.append(("", 10, False))

    for idx, sh in enumerate(sheets or []):
        num = sh.get("sheetNumber") or (idx + 1)
        sh_title = str(sh.get("title") or "").strip() or f"Sheet {num}"
        lines_all.append((f"--- {sh_title} ---", 12, True))
        raw_txt = str(sh.get("lyricsText") or "").replace("\r\n", "\n")
        for raw_line in (raw_txt.split("\n") if raw_txt else ["(empty)"]):
            # Wrap long lines at ~86 characters
            text_line = raw_line
            if len(text_line) <= 86:
                lines_all.append((text_line, 10, False))
            else:
                cur = text_line
                while len(cur) > 86:
                    cut = cur.rfind(" ", 0, 86)
                    if cut <= 20:
                        cut = 86
                    lines_all.append((cur[:cut].rstrip(), 10, False))
                    cur = cur[cut:].lstrip()
                if cur:
                    lines_all.append((cur, 10, False))
        lines_all.append(("", 10, False))

    # Paginate cleanly (612 x 792 pt US Letter)
    pages: list[list[tuple[str, int, bool, int]]] = []
    y = 742
    current_page: list[tuple[str, int, bool, int]] = []
    for txt, size, bold in lines_all:
        step = size + 6
        if y - step < 52:
            pages.append(current_page)
            current_page = []
            y = 742
        current_page.append((txt, size, bold, y))
        y -= step
    if current_page or not pages:
        pages.append(current_page)

    objects: list[bytes] = []
    # Obj 1: Catalog, Obj 2: Pages, Obj 3: F1 Helvetica, Obj 4: F2 Helvetica-Bold
    objects.append(b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n")
    page_obj_nums: list[int] = []
    next_obj_num = 5
    page_entries_objs: list[bytes] = []
    for pg in pages:
        p_num = next_obj_num
        c_num = next_obj_num + 1
        next_obj_num += 2
        page_obj_nums.append(p_num)
        stream_cmds = ["BT"]
        for txt, size, bold, ypos in pg:
            font_ref = "/F2" if bold else "/F1"
            stream_cmds.append(f"{font_ref} {size} Tf")
            stream_cmds.append(f"1 0 0 1 54 {ypos} Tm")
            stream_cmds.append(f"({_pdf_escape(txt)}) Tj")
        stream_cmds.append("ET")
        stream_bytes = ("\n".join(stream_cmds) + "\n").encode("latin-1", "replace")
        page_entries_objs.append(
            f"{p_num} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
            f"/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents {c_num} 0 R >>\nendobj\n".encode("ascii")
        )
        page_entries_objs.append(
            f"{c_num} 0 obj\n<< /Length {len(stream_bytes)} >>\nstream\n".encode("ascii")
            + stream_bytes
            + b"endstream\nendobj\n"
        )

    kids_str = " ".join(f"{n} 0 R" for n in page_obj_nums)
    objects.append(f"2 0 obj\n<< /Type /Pages /Kids [ {kids_str} ] /Count {len(page_obj_nums)} >>\nendobj\n".encode("ascii"))
    objects.append(b"3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n")
    objects.append(b"4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n")
    objects.extend(page_entries_objs)

    out = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets: list[int] = [0]
    for obj in objects:
        offsets.append(len(out))
        out.extend(obj)
    xref_pos = len(out)
    out.extend(f"xref\n0 {len(offsets)}\n".encode("ascii"))
    out.extend(b"0000000000 65535 f \n")
    for off in offsets[1:]:
        out.extend(f"{off:010d} 00000 n \n".encode("ascii"))
    out.extend(
        f"trailer\n<< /Size {len(offsets)} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode("ascii")
    )
    return bytes(out)


class SessionFolderManager:
    """
    Self-contained portable per-session folder engine + registry for AI Songwriter Studio.
    - Maps session IDs to either external folder paths (e.g., E:\\Dark Knight\\)
      or scratch temp dirs ("Untitled (Unsaved)").
    - Maintains recent sessions list + lastSaveRoot without crashing on unplugged drives.
    - Keeps strict isolation per session and portable relative paths inside `<SessionName>.aisong`.
    """

    def __init__(self, paths: AppPaths) -> None:
        self.paths = paths
        self._lock = threading.RLock()
        self.registry_path = self.paths.projects_dir / "session_registry.json"
        self.scratch_root = self.paths.temp_dir / "scratch_sessions"
        self.pending_open_aisong: str | None = os.environ.get("SONGWRITER_OPEN_AISONG") or None
        self._ensure_registry_loaded()

    def _default_registry(self) -> dict[str, Any]:
        return {
            "schema_version": 1,
            "lastSaveRoot": str(self.paths.projects_dir),
            "activeSessionId": None,
            "sessions": {},
            "recentOrder": [],
        }

    def _load_registry(self) -> dict[str, Any]:
        if not self.registry_path.is_file():
            return self._default_registry()
        try:
            raw = json.loads(self.registry_path.read_text(encoding="utf-8"))
            if not isinstance(raw, dict):
                return self._default_registry()
            out = self._default_registry()
            out["lastSaveRoot"] = str(raw.get("lastSaveRoot") or out["lastSaveRoot"])
            out["activeSessionId"] = raw.get("activeSessionId")
            sessions = raw.get("sessions")
            out["sessions"] = dict(sessions) if isinstance(sessions, dict) else {}
            recent = raw.get("recentOrder")
            out["recentOrder"] = [str(x) for x in recent if x] if isinstance(recent, list) else []
            return out
        except Exception:
            return self._default_registry()

    def _save_registry(self, reg: dict[str, Any]) -> None:
        atomic_write_json(self.registry_path, reg)

    def _ensure_registry_loaded(self) -> None:
        with self._lock:
            self.paths.projects_dir.mkdir(parents=True, exist_ok=True)
            if not self.registry_path.is_file():
                self._save_registry(self._default_registry())

    def set_pending_open(self, aisong_path: str | None) -> None:
        with self._lock:
            self.pending_open_aisong = str(aisong_path).strip() if aisong_path else None

    def consume_pending_open(self) -> str | None:
        with self._lock:
            val = self.pending_open_aisong
            self.pending_open_aisong = None
            return val

    def get_last_save_root(self) -> str:
        with self._lock:
            reg = self._load_registry()
            return str(reg.get("lastSaveRoot") or self.paths.projects_dir)

    def set_last_save_root(self, save_root: str) -> str:
        clean = str(save_root or "").strip()
        if not clean:
            raise SessionFolderError("Save location cannot be empty.")
        with self._lock:
            reg = self._load_registry()
            reg["lastSaveRoot"] = clean
            self._save_registry(reg)
            return clean

    def resolve_session_dir(self, session_id: str) -> Path | None:
        """Return custom folder or scratch dir if session_id is registered, else None (legacy fallback)."""
        with self._lock:
            reg = self._load_registry()
            entry = (reg.get("sessions") or {}).get(str(session_id or ""))
            if not isinstance(entry, dict):
                return None
            fp = str(entry.get("folderPath") or "").strip()
            if fp:
                return Path(fp)
            sp = str(entry.get("scratchPath") or "").strip()
            if sp:
                return Path(sp)
            return None

    def get_session_entry(self, session_id: str) -> dict[str, Any] | None:
        with self._lock:
            reg = self._load_registry()
            entry = (reg.get("sessions") or {}).get(str(session_id or ""))
            return dict(entry) if isinstance(entry, dict) else None

    def is_folder_session(self, session_id: str) -> bool:
        entry = self.get_session_entry(session_id)
        return bool(entry and not entry.get("isUnsaved") and entry.get("folderPath"))

    def is_unsaved_session(self, session_id: str) -> bool:
        entry = self.get_session_entry(session_id)
        return bool(entry and entry.get("isUnsaved"))

    def ensure_session_subfolders(self, session_dir: Path) -> None:
        session_dir.mkdir(parents=True, exist_ok=True)
        for sub in SESSION_SUBFOLDERS:
            (session_dir / sub).mkdir(parents=True, exist_ok=True)

    def ensure_ai_data_ready(self, session_dir: Path, session_id: str, session_name: str) -> dict[str, Any]:
        ai_dir = session_dir / "AI Data"
        ai_dir.mkdir(parents=True, exist_ok=True)
        ai_file = ai_dir / "ai_data.json"
        if ai_file.is_file():
            try:
                loaded = json.loads(ai_file.read_text(encoding="utf-8"))
                if isinstance(loaded, dict):
                    return loaded
            except Exception:
                pass
        data = _default_ai_data(session_id, session_name)
        atomic_write_json(ai_file, data)
        return data

    def load_ai_data(self, session_id: str) -> dict[str, Any]:
        sdir = self.resolve_session_dir(session_id)
        entry = self.get_session_entry(session_id) or {}
        if sdir is None:
            sdir = self.paths.projects_dir / session_id
        return self.ensure_ai_data_ready(sdir, session_id, str(entry.get("sessionName") or session_id))

    def save_ai_data(self, session_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        sdir = self.resolve_session_dir(session_id)
        entry = self.get_session_entry(session_id) or {}
        if sdir is None:
            sdir = self.paths.projects_dir / session_id
        ai_dir = sdir / "AI Data"
        ai_dir.mkdir(parents=True, exist_ok=True)
        existing = self.ensure_ai_data_ready(sdir, session_id, str(entry.get("sessionName") or session_id))
        merged = {
            **existing,
            "schema_version": 1,
            "sessionId": session_id,
            "sessionName": str(entry.get("sessionName") or existing.get("sessionName") or session_id),
            "notes": str(payload.get("notes", existing.get("notes", "")) or "")[:50000],
            "promptHistory": list(payload.get("promptHistory", existing.get("promptHistory", [])) or [])[-100:],
            "customContext": str(payload.get("customContext", existing.get("customContext", "")) or "")[:20000],
            "updatedAt": _utc_now(),
        }
        atomic_write_json(ai_dir / "ai_data.json", merged)
        return merged

    def check_drive_status(self, folder_path_str: str, aisong_path_str: str) -> dict[str, Any]:
        folder_str = str(folder_path_str or "").strip()
        aisong_str = str(aisong_path_str or "").strip()
        if not folder_str:
            return {"status": "Ready", "connected": True, "drive": ""}
        drive, _ = os.path.splitdrive(folder_str)
        if drive:
            drive_root = Path(drive + os.sep)
            if not drive_root.exists():
                return {
                    "status": f"Drive not connected ({drive})",
                    "connected": False,
                    "drive": drive,
                }
        folder_p = Path(folder_str)
        aisong_p = Path(aisong_str) if aisong_str else (folder_p / f"{folder_p.name}.aisong")
        # Also detect disconnected mount points on POSIX (test harness simulates e.g. /tmp/.../usb_E/Dark Knight)
        if not drive and not folder_p.parent.exists():
            label = folder_p.parent.name or str(folder_p.parent)
            return {
                "status": f"Drive not connected ({label})",
                "connected": False,
                "drive": label,
            }
        if not folder_p.is_dir() or not aisong_p.is_file():
            return {
                "status": f"Folder not found ({folder_str})",
                "connected": False,
                "drive": drive,
            }
        return {"status": "Ready", "connected": True, "drive": drive}

    def get_dashboard_state(self) -> dict[str, Any]:
        with self._lock:
            reg = self._load_registry()
            sessions = reg.get("sessions") or {}
            recent_items: list[dict[str, Any]] = []
            seen: set[str] = set()
            ordered_ids = list(reg.get("recentOrder") or []) + list(sessions.keys())
            for sid in ordered_ids:
                if sid in seen:
                    continue
                seen.add(sid)
                entry = sessions.get(sid)
                if not isinstance(entry, dict) or entry.get("isUnsaved"):
                    continue
                fp = str(entry.get("folderPath") or "").strip()
                ap = str(entry.get("aisongPath") or "").strip()
                if not fp:
                    continue
                status_info = self.check_drive_status(fp, ap)
                recent_items.append(
                    {
                        "id": sid,
                        "sessionName": str(entry.get("sessionName") or Path(fp).name),
                        "folderPath": fp,
                        "aisongPath": ap,
                        "lastSavedAt": entry.get("lastSavedAt") or "",
                        "sampleRate": int(entry.get("sampleRate") or 48000),
                        "bitDepth": int(entry.get("bitDepth") or 24),
                        "driveStatus": status_info["status"],
                        "connected": status_info["connected"],
                        "drive": status_info["drive"],
                    }
                )
            active_id = reg.get("activeSessionId")
            active_entry = sessions.get(active_id) if active_id else None
            return {
                "lastSaveRoot": str(reg.get("lastSaveRoot") or self.paths.projects_dir),
                "activeSessionId": active_id,
                "activeSession": dict(active_entry) if isinstance(active_entry, dict) else None,
                "recentSessions": recent_items,
            }

    def _touch_recent(self, reg: dict[str, Any], session_id: str) -> None:
        order = [sid for sid in (reg.get("recentOrder") or []) if sid != session_id]
        order.insert(0, session_id)
        reg["recentOrder"] = order[:50]

    def register_blank_session(
        self,
        session_id: str,
        sample_rate: int = 48000,
        bit_depth: int = 24,
    ) -> dict[str, Any]:
        sr = int(sample_rate) if int(sample_rate) in ALLOWED_SAMPLE_RATES else 48000
        bd = int(bit_depth) if int(bit_depth) in ALLOWED_BIT_DEPTHS else 24
        scratch_dir = self.scratch_root / session_id
        self.ensure_session_subfolders(scratch_dir)
        self.ensure_ai_data_ready(scratch_dir, session_id, "Untitled (Unsaved)")
        with self._lock:
            reg = self._load_registry()
            entry = {
                "id": session_id,
                "sessionName": "Untitled (Unsaved)",
                "folderPath": "",
                "aisongPath": "",
                "scratchPath": str(scratch_dir),
                "isUnsaved": True,
                "sampleRate": sr,
                "bitDepth": bd,
                "lastSavedAt": _utc_now(),
            }
            reg["sessions"][session_id] = entry
            reg["activeSessionId"] = session_id
            self._save_registry(reg)
            return dict(entry)

    def create_folder_session(
        self,
        session_id: str,
        session_name: str,
        save_root: str,
        sample_rate: int = 48000,
        bit_depth: int = 24,
    ) -> dict[str, Any]:
        clean_name = sanitize_session_name(session_name, "Untitled Session")
        root_str = str(save_root or "").strip() or self.get_last_save_root()
        root_path = Path(root_str)
        drive, _ = os.path.splitdrive(str(root_path))
        if drive and not Path(drive + os.sep).exists():
            raise SessionFolderError(f"Drive {drive} is not connected.")
        root_path.mkdir(parents=True, exist_ok=True)
        session_dir = root_path / clean_name
        # Avoid silent overwrite if another session occupies that exact folder cleanly; allow reuse only if explicitly same id or empty
        if session_dir.exists() and any(session_dir.iterdir()):
            existing_aisong = session_dir / f"{clean_name}.aisong"
            if existing_aisong.is_file():
                # Create unique numbered folder name so previous sessions are never silently overwritten
                suffix = 2
                while (root_path / f"{clean_name} ({suffix})").exists():
                    suffix += 1
                clean_name = f"{clean_name} ({suffix})"
                session_dir = root_path / clean_name

        sr = int(sample_rate) if int(sample_rate) in ALLOWED_SAMPLE_RATES else 48000
        bd = int(bit_depth) if int(bit_depth) in ALLOWED_BIT_DEPTHS else 24
        self.ensure_session_subfolders(session_dir)
        self.ensure_ai_data_ready(session_dir, session_id, clean_name)

        aisong_path = session_dir / f"{clean_name}.aisong"
        with self._lock:
            reg = self._load_registry()
            reg["lastSaveRoot"] = str(root_path)
            entry = {
                "id": session_id,
                "sessionName": clean_name,
                "folderPath": str(session_dir),
                "aisongPath": str(aisong_path),
                "scratchPath": "",
                "isUnsaved": False,
                "sampleRate": sr,
                "bitDepth": bd,
                "lastSavedAt": _utc_now(),
            }
            reg["sessions"][session_id] = entry
            reg["activeSessionId"] = session_id
            self._touch_recent(reg, session_id)
            self._save_registry(reg)
            return dict(entry)

    def _sanitize_project_relpaths_for_aisong(self, project: dict[str, Any]) -> dict[str, Any]:
        out = json.loads(json.dumps(project))
        inst = out.get("instrumental")
        if isinstance(inst, dict) and inst.get("relativePath"):
            inst["relativePath"] = _ensure_relative_only(inst.get("relativePath"))
        refs = out.get("audioReferences")
        if isinstance(refs, list):
            for r in refs:
                if isinstance(r, dict) and r.get("relativePath"):
                    r["relativePath"] = _ensure_relative_only(r.get("relativePath"))
        img = out.get("imageReference")
        if isinstance(img, dict) and img.get("relativePath"):
            img["relativePath"] = _ensure_relative_only(img.get("relativePath"))
        return out

    def _sanitize_daw_relpaths_for_aisong(self, daw_session: dict[str, Any] | None) -> dict[str, Any] | None:
        if not isinstance(daw_session, dict):
            return None
        out = json.loads(json.dumps(daw_session))
        for trk in out.get("tracks") or []:
            if not isinstance(trk, dict):
                continue
            for clip in trk.get("clips") or []:
                if not isinstance(clip, dict):
                    continue
                rel = str(clip.get("fileRelPath") or "").strip()
                if rel and not rel.startswith("instrumental:"):
                    clean = _ensure_relative_only(rel)
                    if clean:
                        clip["fileRelPath"] = clean
        return out

    def _sync_text_sheets(self, session_dir: Path, project: dict[str, Any]) -> list[str]:
        text_dir = session_dir / "Text"
        text_dir.mkdir(parents=True, exist_ok=True)
        written_rels: list[str] = []
        sheets = list(project.get("sheets") or [])
        if not sheets:
            sheets = [
                {
                    "id": "sheet-1",
                    "sheetNumber": 1,
                    "title": None,
                    "lyricsText": str(project.get("lyricsText") or ""),
                }
            ]
        used_names: set[str] = set()
        for idx, sh in enumerate(sheets):
            num = int(sh.get("sheetNumber") or (idx + 1))
            raw_title = str(sh.get("title") or "").strip()
            base_slug = sanitize_session_name(raw_title or f"Sheet_{num}", f"Sheet_{num}")
            fname = f"{base_slug}.txt"
            if fname.lower() in used_names:
                fname = f"{base_slug}_{num}.txt"
            used_names.add(fname.lower())
            atomic_write_text(text_dir / fname, str(sh.get("lyricsText") or ""))
            written_rels.append(f"Text/{fname}")

        # Clean up stale .txt files no longer representing an active sheet
        for existing in text_dir.glob("*.txt"):
            if existing.name.lower() not in used_names:
                try:
                    existing.unlink()
                except OSError:
                    pass
        return written_rels

    def _sync_bpm_and_key(
        self,
        session_dir: Path,
        project: dict[str, Any],
        daw_session: dict[str, Any] | None,
    ) -> dict[str, Any] | None:
        inst = project.get("instrumental") or {}
        manual_bpm = str(inst.get("manualBpm") or "").strip()
        manual_key = str(inst.get("manualKey") or "").strip()
        est_bpm = inst.get("estimatedBpm")
        est_key = str(inst.get("estimatedKey") or "").strip()
        daw_bpm = daw_session.get("bpm") if isinstance(daw_session, dict) else None
        daw_key = str(daw_session.get("musicalKey") or "").strip() if isinstance(daw_session, dict) else ""

        eff_bpm = manual_bpm or (str(est_bpm) if est_bpm is not None else "") or (str(daw_bpm) if daw_bpm else "")
        eff_key = manual_key or est_key or daw_key

        bpm_dir = session_dir / "BPM & Key"
        bpm_dir.mkdir(parents=True, exist_ok=True)
        if not eff_bpm and not eff_key:
            return None
        payload = {
            "bpm": eff_bpm,
            "key": eff_key,
            "manualBpm": manual_bpm,
            "manualKey": manual_key,
            "estimatedBpm": est_bpm,
            "estimatedKey": est_key,
            "updatedAt": _utc_now(),
        }
        atomic_write_json(bpm_dir / "bpm_key.json", payload)
        atomic_write_text(
            bpm_dir / "bpm_key.txt",
            f"BPM: {eff_bpm or 'Unset'}\nKey: {eff_key or 'Unset'}\nUpdated: {payload['updatedAt']}\n",
        )
        return payload

    def _write_rolling_backup(self, session_dir: Path, session_name: str, manifest_bytes: bytes) -> str:
        backups_dir = session_dir / "Session Backups"
        backups_dir.mkdir(parents=True, exist_ok=True)
        clean = sanitize_session_name(session_name, "Session")
        bname = f"{clean}_backup_{_stamp_compact()}_{uuid.uuid4().hex[:4]}.aisong"
        bpath = backups_dir / bname
        atomic_write_bytes(bpath, manifest_bytes)
        all_backups = sorted(
            [p for p in backups_dir.glob("*.aisong") if p.is_file()],
            key=lambda p: p.stat().st_mtime,
            reverse=True,
        )
        for stale in all_backups[MAX_SESSION_BACKUPS:]:
            try:
                stale.unlink()
            except OSError:
                pass
        return f"Session Backups/{bname}"

    def flush_session_to_disk(
        self,
        session_id: str,
        project: dict[str, Any],
        daw_session: dict[str, Any] | None = None,
        *,
        create_backup: bool = False,
    ) -> dict[str, Any]:
        """Atomically flush project, DAW session, Text/, BPM & Key/, AI Data/, and <SessionName>.aisong."""
        with self._lock:
            entry = self.get_session_entry(session_id)
            sdir = self.resolve_session_dir(session_id)
            if not entry or not sdir:
                return {"ok": False, "isUnsaved": False, "folderPath": ""}

            self.ensure_session_subfolders(sdir)
            session_name = str(entry.get("sessionName") or (project.get("brief") or {}).get("title") or "Untitled")
            clean_proj = self._sanitize_project_relpaths_for_aisong(project)
            clean_daw = self._sanitize_daw_relpaths_for_aisong(daw_session)

            text_rels = self._sync_text_sheets(sdir, clean_proj)
            bpm_key_meta = self._sync_bpm_and_key(sdir, clean_proj, clean_daw)
            ai_data = self.ensure_ai_data_ready(sdir, session_id, session_name)

            # Sync project.json and daw_session.json inside session folder
            atomic_write_json(sdir / "project.json", clean_proj)
            if clean_daw is not None:
                atomic_write_json(sdir / "daw_session.json", clean_daw)

            if entry.get("isUnsaved"):
                # Scratch session keeps temp files isolated without generating user-facing .aisong yet
                reg = self._load_registry()
                if session_id in reg["sessions"]:
                    reg["sessions"][session_id]["lastSavedAt"] = _utc_now()
                    self._save_registry(reg)
                return {
                    "ok": True,
                    "isUnsaved": True,
                    "sessionName": session_name,
                    "folderPath": "",
                    "aisongPath": "",
                }

            aisong_path = Path(str(entry.get("aisongPath") or (sdir / f"{sanitize_session_name(session_name)}.aisong")))
            sr = int((clean_daw or {}).get("sampleRate") or entry.get("sampleRate") or 48000)
            bd = int((clean_daw or {}).get("bitDepth") or entry.get("bitDepth") or 24)
            manifest = {
                "schema_version": AISONG_SCHEMA_VERSION,
                "format": "aisong",
                "sessionId": session_id,
                "sessionName": session_name,
                "createdAt": clean_proj.get("createdAt") or _utc_now(),
                "updatedAt": _utc_now(),
                "sampleRate": sr,
                "bitDepth": bd,
                "relativePaths": {
                    "audioFiles": "Audio Files",
                    "mainInstrumental": "Main Instrumental",
                    "audioReferences": "Audio References",
                    "images": "Images",
                    "imageReferences": "Image References",
                    "textFiles": text_rels,
                    "bpmAndKey": "BPM & Key/bpm_key.json" if bpm_key_meta else None,
                    "aiData": "AI Data/ai_data.json",
                    "sessionBackups": "Session Backups",
                },
                "bpmAndKey": bpm_key_meta,
                "project": clean_proj,
                "dawSession": clean_daw,
                "aiDataSummary": {
                    "updatedAt": ai_data.get("updatedAt"),
                    "hasNotes": bool(str(ai_data.get("notes") or "").strip()),
                },
            }
            manifest_bytes = json.dumps(manifest, indent=2, ensure_ascii=False).encode("utf-8")
            atomic_write_bytes(aisong_path, manifest_bytes)
            backup_rel = None
            if create_backup or not any((sdir / "Session Backups").glob("*.aisong")):
                backup_rel = self._write_rolling_backup(sdir, session_name, manifest_bytes)

            reg = self._load_registry()
            if session_id in reg["sessions"]:
                reg["sessions"][session_id]["lastSavedAt"] = _utc_now()
                reg["sessions"][session_id]["sampleRate"] = sr
                reg["sessions"][session_id]["bitDepth"] = bd
                reg["sessions"][session_id]["aisongPath"] = str(aisong_path)
                self._touch_recent(reg, session_id)
                self._save_registry(reg)

            return {
                "ok": True,
                "isUnsaved": False,
                "sessionName": session_name,
                "folderPath": str(sdir),
                "aisongPath": str(aisong_path),
                "backupRelPath": backup_rel,
            }

    def _copy_if_exists(self, src: Path, dst: Path) -> bool:
        if not src.is_file():
            return False
        dst.parent.mkdir(parents=True, exist_ok=True)
        tmp = dst.parent / f".{dst.name}.{uuid.uuid4().hex[:8]}.tmp"
        shutil.copy2(src, tmp)
        os.replace(tmp, dst)
        return True

    def migrate_or_save_as(
        self,
        source_session_id: str,
        session_name: str,
        save_root: str,
        project: dict[str, Any],
        daw_session: dict[str, Any] | None = None,
        *,
        sample_rate: int | None = None,
        bit_depth: int | None = None,
        project_store: Any | None = None,
        daw_engine: Any | None = None,
    ) -> dict[str, Any]:
        """
        Convert an Untitled (Unsaved) scratch session OR copy an existing session into
        a new self-contained `<saveRoot>/<SessionName>/` folder with every asset migrated cleanly.
        """
        with self._lock:
            old_dir = self.resolve_session_dir(source_session_id)
            if old_dir is None:
                old_dir = self.paths.projects_dir / source_session_id
            old_entry = self.get_session_entry(source_session_id) or {}
            was_unsaved = bool(old_entry.get("isUnsaved"))

            new_id = source_session_id if was_unsaved else f"sess_{uuid.uuid4().hex[:10]}"
            sr = int(sample_rate or (daw_session or {}).get("sampleRate") or old_entry.get("sampleRate") or 48000)
            bd = int(bit_depth or (daw_session or {}).get("bitDepth") or old_entry.get("bitDepth") or 24)
            created_entry = self.create_folder_session(
                new_id,
                session_name,
                save_root,
                sample_rate=sr,
                bit_depth=bd,
            )
            new_dir = Path(created_entry["folderPath"])
            clean_name = created_entry["sessionName"]

            # Clone project & daw_session and migrate every asset into canonical subfolders
            proj_copy = json.loads(json.dumps(project))
            proj_copy["id"] = new_id
            brief = dict(proj_copy.get("brief") or {})
            if not str(brief.get("title") or "").strip() or brief.get("title") == "Untitled Song":
                brief["title"] = clean_name
            proj_copy["brief"] = brief

            # 1. Main Instrumental -> Main Instrumental/
            inst = proj_copy.get("instrumental")
            if isinstance(inst, dict) and inst.get("relativePath"):
                old_rel = str(inst["relativePath"])
                src_inst = (old_dir / old_rel).resolve()
                fname = Path(old_rel).name
                new_rel = f"Main Instrumental/{fname}"
                if self._copy_if_exists(src_inst, new_dir / new_rel):
                    inst["relativePath"] = new_rel

            # 2. Audio References -> Audio References/
            for r in proj_copy.get("audioReferences") or []:
                if isinstance(r, dict) and r.get("relativePath"):
                    old_rel = str(r["relativePath"])
                    src_r = (old_dir / old_rel).resolve()
                    fname = Path(old_rel).name
                    new_rel = f"Audio References/{fname}"
                    if self._copy_if_exists(src_r, new_dir / new_rel):
                        r["relativePath"] = new_rel

            # 3. Image Reference -> Image References/
            img = proj_copy.get("imageReference")
            if isinstance(img, dict) and img.get("relativePath"):
                old_rel = str(img["relativePath"])
                src_i = (old_dir / old_rel).resolve()
                fname = Path(old_rel).name
                new_rel = f"Image References/{fname}"
                if self._copy_if_exists(src_i, new_dir / new_rel):
                    img["relativePath"] = new_rel

            # 4. Copy any Images/ generated images
            if (old_dir / "Images").is_dir():
                for f in (old_dir / "Images").iterdir():
                    if f.is_file():
                        self._copy_if_exists(f, new_dir / "Images" / f.name)

            # 5. Copy AI Data/ (including ai_workspace.json and attachments/)
            if (old_dir / "AI Data").is_dir():
                for f in (old_dir / "AI Data").rglob("*"):
                    if f.is_file():
                        rel_inside = f.relative_to(old_dir / "AI Data")
                        self._copy_if_exists(f, new_dir / "AI Data" / rel_inside)
                ai_json = new_dir / "AI Data" / "ai_data.json"
                if ai_json.is_file():
                    try:
                        ad = json.loads(ai_json.read_text(encoding="utf-8"))
                        ad["sessionId"] = new_id
                        ad["sessionName"] = clean_name
                        atomic_write_json(ai_json, ad)
                    except Exception:
                        pass
                ai_ws_json = new_dir / "AI Data" / "ai_workspace.json"
                if ai_ws_json.is_file():
                    try:
                        aws = json.loads(ai_ws_json.read_text(encoding="utf-8"))
                        aws["sessionId"] = new_id
                        atomic_write_json(ai_ws_json, aws)
                    except Exception:
                        pass

            # 6. DAW clips & audio files -> Audio Files/
            daw_copy = json.loads(json.dumps(daw_session)) if isinstance(daw_session, dict) else None
            if daw_copy is not None:
                daw_copy["projectId"] = new_id
                daw_copy["sessionName"] = clean_name
                daw_copy["sampleRate"] = sr
                daw_copy["bitDepth"] = bd
                for trk in daw_copy.get("tracks") or []:
                    if not isinstance(trk, dict):
                        continue
                    for clip in trk.get("clips") or []:
                        if not isinstance(clip, dict):
                            continue
                        rel = str(clip.get("fileRelPath") or "").strip()
                        if not rel or rel.startswith("instrumental:"):
                            continue
                        src_clip = (old_dir / rel).resolve()
                        fname = Path(rel).name
                        new_rel = f"Audio Files/{fname}"
                        if self._copy_if_exists(src_clip, new_dir / new_rel):
                            clip["fileRelPath"] = new_rel
                # Also copy any stray WAVs in Audio Files / daw_recordings / daw_bounces
                for sub_cand in ("Audio Files", "daw_recordings", "daw_bounces"):
                    sd_path = old_dir / sub_cand
                    if sd_path.is_dir():
                        for wf in sd_path.iterdir():
                            if wf.is_file() and not wf.name.startswith("."):
                                dst_wf = new_dir / "Audio Files" / wf.name
                                if not dst_wf.exists():
                                    self._copy_if_exists(wf, dst_wf)

            res = self.flush_session_to_disk(new_id, proj_copy, daw_copy, create_backup=True)

            # Remove temporary scratch dir if migrated from Unsaved
            if was_unsaved and old_dir.is_dir() and str(old_dir).startswith(str(self.scratch_root)):
                try:
                    shutil.rmtree(old_dir, ignore_errors=True)
                except OSError:
                    pass

            # Also clear old scratch entry fields
            reg = self._load_registry()
            if new_id in reg["sessions"]:
                reg["sessions"][new_id]["isUnsaved"] = False
                reg["sessions"][new_id]["scratchPath"] = ""
                reg["activeSessionId"] = new_id
                self._touch_recent(reg, new_id)
                self._save_registry(reg)

            return {
                **res,
                "sessionId": new_id,
                "entry": reg["sessions"].get(new_id),
                "project": proj_copy,
                "dawSession": daw_copy,
            }

    def open_session_from_disk(self, target_path_str: str) -> dict[str, Any]:
        """
        Open any `<SessionName>.aisong` file or `<SessionName>/` folder on disk (including moved folders!).
        All files are resolved strictly relative to the folder containing `.aisong`.
        Recreates `AI Data/` empty if deleted on disk.
        """
        raw = str(target_path_str or "").strip().strip('"')
        if not raw:
            raise SessionFolderError("No .aisong file or session folder specified.")
        target = Path(raw)
        if target.is_dir():
            candidates = list(target.glob("*.aisong"))
            if not candidates:
                raise SessionFolderError(f"No .aisong manifest found inside folder: {target}")
            aisong_path = candidates[0]
        elif target.is_file():
            aisong_path = target
        else:
            drive, _ = os.path.splitdrive(str(target))
            if drive and not Path(drive + os.sep).exists():
                raise SessionFolderError(f"Drive not connected ({drive}).")
            raise SessionFolderError(f"Session file not found: {target}")

        session_dir = aisong_path.parent.resolve()
        try:
            manifest = json.loads(aisong_path.read_text(encoding="utf-8"))
        except Exception as exc:
            raise SessionFolderError(f"Could not read .aisong manifest: {exc}") from exc

        if not isinstance(manifest, dict):
            raise SessionFolderError("Invalid .aisong manifest format.")

        self.ensure_session_subfolders(session_dir)
        session_name = str(manifest.get("sessionName") or aisong_path.stem)
        session_id = str(manifest.get("sessionId") or f"sess_{hashlib.sha1(str(session_dir).encode('utf-8')).hexdigest()[:10]}")

        # Ensure safe recreated AI Data/ even if deleted by user
        self.ensure_ai_data_ready(session_dir, session_id, session_name)

        proj = manifest.get("project")
        daw_sess = manifest.get("dawSession")
        if not isinstance(proj, dict):
            pfile = session_dir / "project.json"
            if pfile.is_file():
                proj = json.loads(pfile.read_text(encoding="utf-8"))
            else:
                raise SessionFolderError("Session manifest does not contain valid project data.")

        proj = self._sanitize_project_relpaths_for_aisong(proj)
        proj["id"] = session_id
        atomic_write_json(session_dir / "project.json", proj)

        if isinstance(daw_sess, dict):
            daw_sess = self._sanitize_daw_relpaths_for_aisong(daw_sess) or daw_sess
            daw_sess["projectId"] = session_id
            daw_sess["sessionName"] = session_name
            atomic_write_json(session_dir / "daw_session.json", daw_sess)

        sr = int((daw_sess or {}).get("sampleRate") or manifest.get("sampleRate") or 48000)
        bd = int((daw_sess or {}).get("bitDepth") or manifest.get("bitDepth") or 24)

        with self._lock:
            reg = self._load_registry()
            reg["lastSaveRoot"] = str(session_dir.parent)
            entry = {
                "id": session_id,
                "sessionName": session_name,
                "folderPath": str(session_dir),
                "aisongPath": str(aisong_path.resolve()),
                "scratchPath": "",
                "isUnsaved": False,
                "sampleRate": sr,
                "bitDepth": bd,
                "lastSavedAt": manifest.get("updatedAt") or _utc_now(),
            }
            reg["sessions"][session_id] = entry
            reg["activeSessionId"] = session_id
            self._touch_recent(reg, session_id)
            self._save_registry(reg)
            return {
                "sessionId": session_id,
                "sessionName": session_name,
                "folderPath": str(session_dir),
                "aisongPath": str(aisong_path.resolve()),
                "entry": entry,
                "project": proj,
                "dawSession": daw_sess,
            }
