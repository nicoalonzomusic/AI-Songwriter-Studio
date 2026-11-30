"""Local project persistence, project-relative media storage, and plain-text export."""

from __future__ import annotations

import hashlib
import json
import re
import time
import uuid
from pathlib import Path
from typing import Any

from .config import ALLOWED_AUDIO_EXTENSIONS, AppPaths, MAX_AUDIO_UPLOAD_BYTES


class ProjectError(ValueError):
    """Raised on invalid project input, corrupt media, or storage violations."""


def _utc_now() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def sanitize_filename(name: str) -> str:
    base = Path(name).name.strip()
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "_", base).strip("._")
    return cleaned or "instrumental.wav"


def validate_audio_bytes(filename: str, data: bytes) -> str:
    """Validate audio extension, size limit, and basic container header bytes."""
    ext = Path(filename).suffix.lower()
    if ext not in ALLOWED_AUDIO_EXTENSIONS:
        raise ProjectError(
            f"Unsupported audio format '{ext or '(none)'}'. Allowed: MP3, WAV, M4A."
        )
    if not data:
        raise ProjectError("Audio file is empty (0 bytes).")
    if len(data) > MAX_AUDIO_UPLOAD_BYTES:
        limit_mb = MAX_AUDIO_UPLOAD_BYTES // (1024 * 1024)
        raise ProjectError(f"Audio file exceeds the {limit_mb} MB limit.")

    if ext == ".wav":
        if len(data) < 12 or data[:4] != b"RIFF" or data[8:12] != b"WAVE":
            raise ProjectError("Corrupted or invalid WAV header (expected RIFF/WAVE).")
    elif ext == ".mp3":
        is_id3 = data[:3] == b"ID3"
        is_sync = len(data) >= 2 and data[0] == 0xFF and (data[1] & 0xE0) == 0xE0
        if not (is_id3 or is_sync):
            raise ProjectError("Corrupted or invalid MP3 header (missing ID3/MPEG frame sync).")
    elif ext == ".m4a":
        if len(data) < 12 or b"ftyp" not in data[4:16]:
            raise ProjectError("Corrupted or invalid M4A header (missing MP4 ftyp box).")

    return ext


def default_project_payload(title: str = "Untitled Song", project_id: str | None = None) -> dict[str, Any]:
    now = _utc_now()
    pid = project_id or f"song_{uuid.uuid4().hex[:8]}"
    return {
        "schemaVersion": 1,
        "id": pid,
        "createdAt": now,
        "updatedAt": now,
        "brief": {
            "title": title,
            "subject": "",
            "perspective": "First person (I)",
            "narrative": "",
            "emotionalDirection": "",
            "emotionalIntensity": "Medium",
            "syllableTarget": 8,
        },
        "instrumental": {
            "relativePath": None,
            "displayName": None,
            "sizeBytes": None,
            "sha256": None,
            "manualBpm": "",
            "manualKey": "",
            "loopStart": None,
            "loopEnd": None,
            "status": "none",
        },
        "sections": [
            {
                "id": "sec_verse1",
                "name": "Verse 1",
                "lines": [
                    {"id": "line_1", "text": "", "locked": False},
                ],
            },
            {
                "id": "sec_chorus",
                "name": "Chorus",
                "lines": [
                    {"id": "line_2", "text": "", "locked": False},
                ],
            },
        ],
    }


class ProjectStore:
    def __init__(self, paths: AppPaths) -> None:
        self.paths = paths

    def _project_dir(self, project_id: str) -> Path:
        safe_id = re.sub(r"[^A-Za-z0-9_-]+", "", project_id)
        if not safe_id or safe_id != project_id:
            raise ProjectError("Invalid project identifier.")
        return self.paths.projects_dir / safe_id

    def _inspect_instrumental(self, project_dir: Path, project: dict[str, Any]) -> dict[str, Any]:
        inst = dict(project.get("instrumental") or {})
        rel = inst.get("relativePath")
        if not rel:
            inst["status"] = "none"
            inst["statusMessage"] = "No instrumental uploaded."
            return inst

        target = (project_dir / rel).resolve()
        try:
            target.relative_to(project_dir.resolve())
        except ValueError:
            inst["status"] = "missing"
            inst["statusMessage"] = "Instrumental path escapes project folder."
            return inst

        if not target.is_file():
            inst["status"] = "missing"
            inst["statusMessage"] = f"Audio file missing at project path '{rel}'."
            return inst

        size = target.stat().st_size
        if size == 0:
            inst["status"] = "corrupted"
            inst["statusMessage"] = f"Audio file '{rel}' is 0 bytes."
            return inst

        inst["status"] = "ready"
        inst["statusMessage"] = "Ready"
        inst["sizeBytes"] = size
        return inst

    def list_projects(self) -> list[dict[str, Any]]:
        if not self.paths.projects_dir.exists():
            return []
        items: list[dict[str, Any]] = []
        for entry in sorted(self.paths.projects_dir.iterdir()):
            if not entry.is_dir():
                continue
            pfile = entry / "project.json"
            if not pfile.is_file():
                continue
            try:
                data = json.loads(pfile.read_text(encoding="utf-8"))
                inst = self._inspect_instrumental(entry, data)
                items.append(
                    {
                        "id": data.get("id", entry.name),
                        "title": (data.get("brief") or {}).get("title") or "Untitled Song",
                        "updatedAt": data.get("updatedAt", ""),
                        "hasInstrumental": bool(inst.get("relativePath")),
                        "instrumentalStatus": inst.get("status", "none"),
                    }
                )
            except Exception:
                items.append(
                    {
                        "id": entry.name,
                        "title": f"{entry.name} (Corrupted project.json)",
                        "updatedAt": "",
                        "hasInstrumental": False,
                        "instrumentalStatus": "corrupted",
                    }
                )
        items.sort(key=lambda x: x.get("updatedAt") or "", reverse=True)
        return items

    def create_project(self, title: str = "Untitled Song") -> dict[str, Any]:
        self.paths.ensure_managed_dirs()
        payload = default_project_payload(title=title.strip() or "Untitled Song")
        pdir = self._project_dir(payload["id"])
        pdir.mkdir(parents=True, exist_ok=True)
        (pdir / "media").mkdir(exist_ok=True)
        (pdir / "project.json").write_text(json.dumps(payload, indent=2), encoding="utf-8")
        return self.load_project(payload["id"])

    def load_project(self, project_id: str) -> dict[str, Any]:
        pdir = self._project_dir(project_id)
        pfile = pdir / "project.json"
        if not pfile.is_file():
            raise ProjectError(f"Project '{project_id}' not found.")
        try:
            data = json.loads(pfile.read_text(encoding="utf-8"))
        except json.JSONDecodeError as exc:
            raise ProjectError(f"Project file '{pfile.name}' is corrupted JSON: {exc}") from exc

        data["instrumental"] = self._inspect_instrumental(pdir, data)
        return data

    def save_project(self, project_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        pdir = self._project_dir(project_id)
        if not pdir.exists():
            raise ProjectError(f"Project '{project_id}' does not exist.")

        existing = self.load_project(project_id)

        # Preserve locked lines on the server if client accidentally omits or edits them without unlock
        existing_locked: dict[str, str] = {}
        for sec in existing.get("sections", []):
            for line in sec.get("lines", []):
                if line.get("id") and line.get("locked"):
                    existing_locked[line["id"]] = line.get("text", "")

        sections = payload.get("sections")
        if isinstance(sections, list):
            for sec in sections:
                for line in sec.get("lines", []):
                    lid = line.get("id")
                    if lid in existing_locked and line.get("locked"):
                        line["text"] = existing_locked[lid]

        merged = dict(existing)
        if isinstance(payload.get("brief"), dict):
            merged["brief"] = payload["brief"]
        if isinstance(sections, list):
            merged["sections"] = sections
        if isinstance(payload.get("instrumental"), dict):
            inst = dict(existing.get("instrumental") or {})
            for k in ("manualBpm", "manualKey", "loopStart", "loopEnd"):
                if k in payload["instrumental"]:
                    inst[k] = payload["instrumental"][k]
            merged["instrumental"] = inst

        merged["id"] = project_id
        merged["updatedAt"] = _utc_now()

        pfile = pdir / "project.json"
        tmp_file = pdir / "project.json.tmp"
        tmp_file.write_text(json.dumps(merged, indent=2), encoding="utf-8")
        tmp_file.replace(pfile)
        return self.load_project(project_id)

    def attach_instrumental(self, project_id: str, filename: str, data: bytes) -> dict[str, Any]:
        pdir = self._project_dir(project_id)
        if not pdir.exists():
            raise ProjectError(f"Project '{project_id}' not found.")

        validate_audio_bytes(filename, data)
        safe_name = sanitize_filename(filename)
        media_dir = pdir / "media"
        media_dir.mkdir(parents=True, exist_ok=True)
        dest = media_dir / safe_name

        tmp_dest = media_dir / f".{safe_name}.tmp"
        tmp_dest.write_bytes(data)
        tmp_dest.replace(dest)

        digest = hashlib.sha256(data).hexdigest()
        project = self.load_project(project_id)
        inst = dict(project.get("instrumental") or {})
        inst.update(
            {
                "relativePath": f"media/{safe_name}",
                "displayName": Path(filename).name,
                "sizeBytes": len(data),
                "sha256": digest,
                "status": "ready",
            }
        )
        project["instrumental"] = inst
        project["updatedAt"] = _utc_now()
        (pdir / "project.json").write_text(json.dumps(project, indent=2), encoding="utf-8")
        return self.load_project(project_id)

    def resolve_instrumental_path(self, project_id: str) -> Path:
        pdir = self._project_dir(project_id)
        project = self.load_project(project_id)
        inst = project.get("instrumental") or {}
        if inst.get("status") != "ready" or not inst.get("relativePath"):
            raise ProjectError(inst.get("statusMessage") or "Instrumental is not available.")
        return (pdir / inst["relativePath"]).resolve()

    def export_plain_text(self, project_id: str) -> str:
        project = self.load_project(project_id)
        brief = project.get("brief") or {}
        lines_out = [
            brief.get("title") or "Untitled Song",
            "=" * len(brief.get("title") or "Untitled Song"),
            "",
        ]
        if brief.get("subject"):
            lines_out.append(f"Subject: {brief['subject']}")
        if brief.get("perspective"):
            lines_out.append(f"Perspective: {brief['perspective']}")
        if brief.get("emotionalDirection"):
            lines_out.append(f"Mood: {brief['emotionalDirection']}")
        lines_out.append("")

        for sec in project.get("sections", []):
            lines_out.append(f"[{sec.get('name', 'Section')}]")
            for line in sec.get("lines", []):
                text = (line.get("text") or "").rstrip()
                if text:
                    lines_out.append(text)
            lines_out.append("")

        return "\n".join(lines_out).strip() + "\n"
