"""Honest diagnostics collector and redacted copyable report generator.

Distinguishes exact lifecycle states:
- Not implemented
- Not configured
- File missing
- File present
- Checksum recorded; integrity not verified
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
from typing import Any

from . import __version__
from .config import AppPaths, DEFAULT_MODEL_FILENAME, apply_process_cache_env
from .foobar_engine import FoobarPlaybackEngine
from .llama_manager import LlamaServerManager
from .storage_guard import check_root_storage


def _load_expected_model_sha256(paths: AppPaths) -> str | None:
    manifest = paths.manifests_dir / "models.json"
    if not manifest.is_file():
        return None
    try:
        data = json.loads(manifest.read_text(encoding="utf-8"))
        val = (data.get("default_lyric_model") or {}).get("expected_sha256")
        return str(val).strip().lower() if val else None
    except Exception:
        return None


def collect_diagnostics(
    paths: AppPaths,
    llama_mgr: LlamaServerManager | None = None,
    foobar_mgr: FoobarPlaybackEngine | None = None,
) -> dict[str, Any]:
    storage = check_root_storage(paths, require_d_on_windows=(os.name == "nt"))
    python_exe = paths.find_python_exe()
    llama_exe = paths.find_llama_server()
    model_path = paths.active_model_path()

    expected_sha256 = _load_expected_model_sha256(paths) if model_path.name == DEFAULT_MODEL_FILENAME else None
    integrity_file = paths.logs_dir / "model_integrity.json"
    integrity_record = None
    checksum_recorded = False
    integrity_verified = False

    if integrity_file.is_file():
        try:
            integrity_record = json.loads(integrity_file.read_text(encoding="utf-8"))
            recorded_sha = str(integrity_record.get("sha256") or "").strip().lower()
            if (
                model_path.is_file()
                and integrity_record.get("filename") == model_path.name
                and integrity_record.get("bytes") == model_path.stat().st_size
                and bool(recorded_sha)
            ):
                checksum_recorded = True
                if expected_sha256 and recorded_sha == expected_sha256:
                    integrity_verified = True
        except Exception:
            integrity_record = None

    resolved_mgr = llama_mgr if llama_mgr is not None else LlamaServerManager(paths)
    llama_status = resolved_mgr.status_snapshot()
    models_info = resolved_mgr.list_models_info()

    if not model_path.is_file():
        model_state = "File missing"
        model_detail = f"Missing at {model_path}"
    elif llama_status.get("last_inference_ok"):
        model_state = "Real inference passed"
        model_detail = f"Size={round(model_path.stat().st_size / (1024 ** 3), 2)} GB"
    elif llama_status.get("server_healthy"):
        model_state = "Model loaded"
        model_detail = f"Size={round(model_path.stat().st_size / (1024 ** 3), 2)} GB"
    elif integrity_verified:
        model_state = "Integrity verified"
        model_detail = f"Size={round(model_path.stat().st_size / (1024 ** 3), 2)} GB | Verified against expected_sha256"
    elif checksum_recorded:
        model_state = "Checksum recorded; integrity not verified"
        model_detail = (
            f"Size={round(model_path.stat().st_size / (1024 ** 3), 2)} GB | "
            "No trusted expected_sha256 configured in manifests/models.json"
        )
    else:
        model_state = "File present"
        model_detail = f"Size={round(model_path.stat().st_size / (1024 ** 3), 2)} GB | No checksum recorded yet"

    resolved_foobar = foobar_mgr if foobar_mgr is not None else FoobarPlaybackEngine(paths, auto_launch=False)
    foobar_status = resolved_foobar.status()
    foobar_exe = paths.find_foobar_exe()
    foobar_beefweb = paths.find_foobar_beefweb()
    if foobar_status.get("beefwebConnected"):
        foobar_diag_status = "Feature integration passed"
        foobar_diag_detail = f"foobar2000.exe + foo_beefweb connected on 127.0.0.1 ({foobar_status.get('executable') or 'loopback'})"
    elif foobar_exe is not None and foobar_beefweb is not None:
        foobar_diag_status = "File present"
        foobar_diag_detail = f"Portable foobar2000.exe + foo_beefweb ready at {foobar_exe.parent} (auto-starts on Play)"
    elif foobar_exe is not None:
        foobar_diag_status = "File present"
        foobar_diag_detail = (
            f"foobar2000.exe at {foobar_exe} (CLI mode). Add foo_beefweb from foobar2000.org for full seek/volume sync."
        )
    else:
        foobar_diag_status = "Not configured"
        foobar_diag_detail = (
            f"Optional audio engine not installed under {paths.foobar_dir} (using bit-transparent browser playback fallback)."
        )

    ffmpeg_present = any(
        (paths.ffmpeg_dir / sub).is_file()
        for sub in ("ffmpeg.exe", "bin/ffmpeg.exe", "ffmpeg")
    )

    try:
        import importlib.util
        sd_avail = importlib.util.find_spec("sounddevice") is not None
        sf_avail = importlib.util.find_spec("soundfile") is not None
        pb_avail = importlib.util.find_spec("pedalboard") is not None
    except Exception:
        sd_avail = sf_avail = pb_avail = False

    components = [
        {
            "name": "D: Root & Storage Guard",
            "status": "Feature integration passed" if storage["ok"] else "Not configured",
            "detail": f"Root={storage['root']}, Free={storage['free_gb']} GB, Writable={storage['writable']}",
        },
        {
            "name": "Portable Python 3.12 (x64)",
            "status": "File present" if (python_exe or sys.executable) else "File missing",
            "detail": f"Active interpreter={sys.executable}",
        },
        {
            "name": "llama.cpp Server Binary (b12628)",
            "status": "File present" if llama_exe else "File missing",
            "detail": str(llama_exe) if llama_exe else f"Missing under {paths.llama_dir}",
        },
        {
            "name": f"Lyric Model ({model_path.name})",
            "status": model_state,
            "detail": model_detail,
        },
        {
            "name": "Foobar2000 Audio Engine (v2.x x64)",
            "status": foobar_diag_status,
            "detail": foobar_diag_detail,
        },
        {
            "name": "FFmpeg (Milestone 2+ Audio Analysis)",
            "status": "File present" if ffmpeg_present else "Not configured",
            "detail": "Optional in Milestone 1 (browser plays MP3/WAV/M4A natively).",
        },
        {
            "name": "Studio DAW Audio I/O (sounddevice + soundfile)",
            "status": "File present" if (sd_avail and sf_avail) else "Not configured",
            "detail": (
                "sounddevice + soundfile ready for Windows WASAPI/ASIO capture and 24/32f WAV bounce."
                if (sd_avail and sf_avail)
                else "Install pedalboard, sounddevice, and soundfile via Windows SETUP.bat / requirements.txt (never fakes ASIO)."
            ),
        },
        {
            "name": "Local VST3 Plugin Host (pedalboard)",
            "status": "File present" if pb_avail else "Not configured",
            "detail": (
                "pedalboard ready to scan C:\\Program Files\\Common Files\\VST3 and run isolated vst_editor_worker."
                if pb_avail
                else "Built-in DSP plugins active; install pedalboard via SETUP.bat / requirements.txt for third-party Windows VST3 plugins."
            ),
        },
        {
            "name": "BPM / Key Estimation (Milestone 2)",
            "status": "Not implemented",
            "detail": "Manual BPM & Key overrides active; automatic detection scheduled for Milestone 2.",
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
            "detail": "Requires verification on target Windows 11 PC with Wi-Fi/hotspot off.",
        },
        {
            "name": "Windows 11 Studio Hardware & PTX Acceptance",
            "status": "Offline acceptance not yet tested",
            "detail": "NOT RUN yet on HP OMEN PC: requires real Apollo Twin USB capture, local VST3 native GUI test, and real Pro Tools .ptx import.",
        },
    ]

    strict_ok = (
        storage["ok"]
        and (python_exe is not None or os.name != "nt")
        and llama_exe is not None
        and model_path.is_file()
    )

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
        "foobar": foobar_status,
        "models": models_info,
        "integrity_record": integrity_record,
        "components": components,
        "strict_ok": strict_ok,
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
    parser.add_argument("--strict", action="store_true", help="Exit 1 if required runtimes, model, or storage checks fail")
    args = parser.parse_args()
    paths = AppPaths.from_root()
    apply_process_cache_env(paths)
    report = collect_diagnostics(paths)
    print(format_text_report(report))
    if args.strict and not report["strict_ok"]:
        raise SystemExit(1)
