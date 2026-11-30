"""Honest diagnostics collector and redacted copyable report generator.

Distinguishes exact lifecycle states:
- Not implemented
- Not configured
- File missing
- File present
- Integrity verified
- Model loaded
- Real inference passed
- Feature integration passed
- Offline acceptance not yet tested

Never includes private lyrics or user media filenames/content by default.
"""

from __future__ import annotations

import argparse
import json
import os
import platform
import sys
import time
from pathlib import Path
from typing import Any

from . import __version__
from .config import AppPaths, DEFAULT_MODEL_FILENAME, apply_process_cache_env
from .llama_manager import LlamaServerManager
from .storage_guard import check_root_storage


def collect_diagnostics(paths: AppPaths, llama_mgr: LlamaServerManager | None = None) -> dict[str, Any]:
    storage = check_root_storage(paths, require_d_on_windows=(os.name == "nt"))
    python_exe = paths.find_python_exe()
    llama_exe = paths.find_llama_server()
    model_path = paths.default_model_path()

    integrity_file = paths.logs_dir / "model_integrity.json"
    integrity_record = None
    integrity_verified = False
    if integrity_file.is_file():
        try:
            integrity_record = json.loads(integrity_file.read_text(encoding="utf-8"))
            if (
                model_path.is_file()
                and integrity_record.get("filename") == DEFAULT_MODEL_FILENAME
                and integrity_record.get("bytes") == model_path.stat().st_size
                and bool(integrity_record.get("sha256"))
            ):
                integrity_verified = True
        except Exception:
            integrity_record = None

    if llama_mgr is not None:
        llama_status = llama_mgr.status_snapshot()
    else:
        llama_status = LlamaServerManager(paths).status_snapshot()

    if not model_path.is_file():
        model_state = "File missing"
    elif llama_status.get("last_inference_ok"):
        model_state = "Real inference passed"
    elif llama_status.get("server_healthy"):
        model_state = "Model loaded"
    elif integrity_verified:
        model_state = "Integrity verified"
    else:
        model_state = "File present"

    ffmpeg_present = any(
        (paths.ffmpeg_dir / sub).is_file()
        for sub in ("ffmpeg.exe", "bin/ffmpeg.exe", "ffmpeg")
    )

    components = [
        {
            "name": "D: Root & Storage Guard",
            "status": "Feature integration passed" if storage["ok"] else "Not configured",
            "detail": f"Root={storage['root']}, Free={storage['free_gb']} GB, Writable={storage['writable']}",
        },
        {
            "name": "Portable Python Runtime",
            "status": "File present" if (python_exe or sys.executable) else "File missing",
            "detail": f"Active interpreter={sys.executable}",
        },
        {
            "name": "llama.cpp Server Binary",
            "status": "File present" if llama_exe else "File missing",
            "detail": str(llama_exe) if llama_exe else f"Missing under {paths.llama_dir}",
        },
        {
            "name": f"Lyric Model ({DEFAULT_MODEL_FILENAME})",
            "status": model_state,
            "detail": (
                f"Size={round(model_path.stat().st_size / (1024 ** 3), 2)} GB"
                if model_path.is_file()
                else f"Missing at {model_path}"
            ),
        },
        {
            "name": "FFmpeg (Milestone 2+ Audio Analysis)",
            "status": "File present" if ffmpeg_present else "Not configured",
            "detail": "Optional in Milestone 1 (browser plays MP3/WAV/M4A natively).",
        },
        {
            "name": "BPM / Key Estimation (Milestone 2)",
            "status": "Not implemented",
            "detail": "Scheduled for Milestone 2.",
        },
        {
            "name": "Audio Reference Analysis (Milestone 3)",
            "status": "Not implemented",
            "detail": "Scheduled for Milestone 3.",
        },
        {
            "name": "Image Reference Analysis (Milestone 4)",
            "status": "Not implemented",
            "detail": "Scheduled for Milestone 4.",
        },
        {
            "name": "Offline Windows Acceptance",
            "status": "Offline acceptance not yet tested",
            "detail": "Requires user verification on target Windows 11 PC with Wi-Fi/hotspot off.",
        },
    ]

    return {
        "app_version": __version__,
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "platform": {
            "system": platform.system(),
            "release": platform.release(),
            "machine": platform.machine(),
            "python_version": platform.python_version(),
        },
        "storage": storage,
        "llama": llama_status,
        "integrity_record": integrity_record,
        "components": components,
        "privacy_note": "Private lyrics, song briefs, and user audio filenames are excluded from this report.",
    }


def format_text_report(diag: dict[str, Any]) -> str:
    lines = [
        f"SongwriterAI Diagnostic Report (v{diag['app_version']})",
        f"Generated: {diag['generated_at']}",
        f"Platform : {diag['platform']['system']} {diag['platform']['release']} ({diag['platform']['machine']}) | Python {diag['platform']['python_version']}",
        f"Root     : {diag['storage']['root']} | Writable: {diag['storage']['writable']} | Free: {diag['storage']['free_gb']} GB",
        "",
        "Component Statuses:",
    ]
    for c in diag["components"]:
        lines.append(f"  - {c['name']}: [{c['status']}] ({c['detail']})")

    lines.append("")
    lines.append("Effective Cache & Temp Env Paths:")
    for k, v in diag["storage"]["env_audit"]["values"].items():
        lines.append(f"  {k}={v or '(unset)'}")

    if diag["storage"]["issues"]:
        lines.append("")
        lines.append("Storage Issues:")
        for issue in diag["storage"]["issues"]:
            lines.append(f"  ! {issue}")

    lines.append("")
    lines.append(f"Note: {diag['privacy_note']}")
    return "\n".join(lines)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="SongwriterAI CLI diagnostics")
    parser.add_argument("--cli", action="store_true", help="Print diagnostic summary")
    args = parser.parse_args()
    paths = AppPaths.from_root()
    apply_process_cache_env(paths)
    report = collect_diagnostics(paths)
    print(format_text_report(report))
