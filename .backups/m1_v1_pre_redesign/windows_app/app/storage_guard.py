"""Storage, permission, and C:-drive safety checks for SongwriterAI."""

from __future__ import annotations

import os
import shutil
import tempfile
from pathlib import Path
from typing import Any

from .config import AppPaths, MIN_REQUIRED_FREE_BYTES


def is_path_on_c_drive(path_value: str | Path) -> bool:
    if os.name != "nt":
        return False
    text = str(path_value).strip()
    return len(text) >= 2 and text[0].upper() == "C" and text[1] == ":"


def check_root_storage(paths: AppPaths, require_d_on_windows: bool = True) -> dict[str, Any]:
    """Verify root drive existence, writability, free space, and absence of C: fallback."""
    issues: list[str] = []
    root = paths.root

    if os.name == "nt" and require_d_on_windows:
        drive = root.drive.upper()
        if drive != "D:":
            issues.append(
                f"Configured root '{root}' is on '{drive or 'unknown'}', expected 'D:'."
            )
        if not Path("D:\\").exists():
            issues.append("D:\\ drive does not exist or is not mounted.")

    writable = False
    probe_error = None
    if root.exists():
        try:
            probe_dir = paths.temp_dir if paths.temp_dir.exists() else root
            fd, probe_name = tempfile.mkstemp(prefix="_sw_probe_", dir=str(probe_dir))
            os.close(fd)
            Path(probe_name).unlink(missing_ok=True)
            writable = True
        except OSError as exc:
            probe_error = str(exc)
            issues.append(f"Root path '{root}' is not writable: {exc}")
    else:
        issues.append(f"Root directory '{root}' does not exist yet.")

    free_bytes = None
    total_bytes = None
    disk_target = root if root.exists() else root.anchor
    try:
        if disk_target and Path(disk_target).exists():
            usage = shutil.disk_usage(disk_target)
            free_bytes = usage.free
            total_bytes = usage.total
            if free_bytes < MIN_REQUIRED_FREE_BYTES:
                issues.append(
                    f"Low disk space on '{disk_target}': "
                    f"{free_bytes / (1024 ** 3):.2f} GB free, "
                    f"{MIN_REQUIRED_FREE_BYTES / (1024 ** 3):.0f} GB recommended."
                )
    except OSError as exc:
        issues.append(f"Could not inspect disk space at '{disk_target}': {exc}")

    env_audit = audit_effective_env_locations(paths)
    if env_audit["any_on_c_drive"]:
        issues.append(
            "One or more process-scoped cache/temp variables point to C:: "
            + ", ".join(env_audit["c_drive_vars"])
        )

    return {
        "root": str(root),
        "os_name": os.name,
        "writable": writable,
        "probe_error": probe_error,
        "free_bytes": free_bytes,
        "free_gb": round(free_bytes / (1024 ** 3), 2) if free_bytes is not None else None,
        "total_gb": round(total_bytes / (1024 ** 3), 2) if total_bytes is not None else None,
        "env_audit": env_audit,
        "issues": issues,
        "ok": len(issues) == 0,
    }


def audit_effective_env_locations(paths: AppPaths) -> dict[str, Any]:
    """Inspect active process environment paths for temp/cache isolation."""
    keys = (
        "SONGWRITER_ROOT",
        "TEMP",
        "TMP",
        "PIP_CACHE_DIR",
        "HF_HOME",
        "TORCH_HOME",
        "LLAMA_CACHE",
        "PYTHONPYCACHEPREFIX",
    )
    values = {k: os.environ.get(k, "") for k in keys}
    c_drive_vars = [k for k, v in values.items() if v and is_path_on_c_drive(v)]
    missing_vars = [k for k, v in values.items() if not v]

    expected_prefix = str(paths.root).rstrip("\\/").lower()
    outside_root = [
        k
        for k, v in values.items()
        if v and not str(Path(v)).lower().startswith(expected_prefix)
    ]

    return {
        "values": values,
        "c_drive_vars": c_drive_vars,
        "missing_vars": missing_vars,
        "outside_root_vars": outside_root,
        "any_on_c_drive": len(c_drive_vars) > 0,
        "all_scoped_to_root": len(missing_vars) == 0 and len(outside_root) == 0,
    }
