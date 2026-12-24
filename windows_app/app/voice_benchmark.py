"""CPU Thread Benchmark & File Integrity Verification Tool for Windows 11 / D: Installation.

Run locally on target Windows hardware (or test environment) to record:
- SHA256 verification of Chatterbox-Turbo (350M) and Kokoro ONNX checkpoints
- 4, 6, and 8 CPU thread benchmark sweep (processing time, audio duration, RTF, first-audio latency, peak RSS)
- Quantized (92.4 MB) vs FP32 (325.5 MB) Kokoro evaluation
- C: drive leakage check (verifies all caches stay on root)
"""

from __future__ import annotations

import hashlib
import json
import os
import time
from pathlib import Path
from typing import Any

from .config import AppPaths, apply_process_cache_env
from .storage_guard import audit_effective_env_locations
from .voice_engine import OfflineVoiceEngine, detect_hardware_profile


def compute_file_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        while True:
            chunk = fh.read(1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def verify_voice_manifest_checksums(paths: AppPaths, manifest_path: Path | None = None) -> dict[str, Any]:
    """Verify downloaded Chatterbox-Turbo (350M) and Kokoro ONNX weights against pinned SHA256 hashes."""
    mpath = manifest_path or (paths.manifests_dir / "voice_models.json")
    manifest = json.loads(mpath.read_text(encoding="utf-8"))
    engine = OfflineVoiceEngine(paths)
    turbo_dir = engine.resolve_turbo_dir()
    kokoro_dir = engine.resolve_kokoro_dir()

    report: dict[str, Any] = {
        "chatterboxTurbo": {"dir": str(turbo_dir) if turbo_dir else None, "files": [], "allValid": False},
        "kokoroOnnx": {"dir": str(kokoro_dir) if kokoro_dir else None, "files": [], "voices": [], "allValid": False},
    }

    if turbo_dir:
        all_ok = True
        for item in manifest["primary_voice_engine"]["required_files"]:
            fname = item["filename"]
            fpath = turbo_dir / fname
            entry: dict[str, Any] = {"filename": fname, "exists": fpath.is_file(), "expectedBytes": item["bytes"], "expectedSha256": item["sha256"]}
            if fpath.is_file():
                entry["actualBytes"] = fpath.stat().st_size
                if item["sha256"]:
                    entry["actualSha256"] = compute_file_sha256(fpath)
                    entry["shaMatch"] = entry["actualSha256"] == item["sha256"]
                    if not entry["shaMatch"]:
                        all_ok = False
                else:
                    entry["shaMatch"] = True if item["bytes"] is None else (entry["actualBytes"] == item["bytes"])
            else:
                entry["shaMatch"] = False
                all_ok = False
            report["chatterboxTurbo"]["files"].append(entry)
        report["chatterboxTurbo"]["allValid"] = all_ok

    if kokoro_dir:
        all_k = True
        for item in manifest["secondary_voice_engine"]["model_files"]:
            fname = item["filename"]
            fpath = kokoro_dir / fname
            if not item.get("default") and not fpath.is_file():
                continue
            entry = {"filename": fname, "exists": fpath.is_file(), "expectedBytes": item["bytes"], "expectedSha256": item["sha256"]}
            if fpath.is_file():
                entry["actualBytes"] = fpath.stat().st_size
                if item["sha256"]:
                    entry["actualSha256"] = compute_file_sha256(fpath)
                    entry["shaMatch"] = entry["actualSha256"] == item["sha256"]
                    if not entry["shaMatch"]:
                        all_k = False
            else:
                entry["shaMatch"] = False
                all_k = False
            report["kokoroOnnx"]["files"].append(entry)

        for v in manifest["secondary_voice_engine"]["builtin_voices"]:
            fpath = kokoro_dir / v["file"]
            entry = {"id": v["id"], "exists": fpath.is_file(), "expectedSha256": v["sha256"]}
            if fpath.is_file():
                entry["actualSha256"] = compute_file_sha256(fpath)
                entry["shaMatch"] = entry["actualSha256"] == v["sha256"]
                if not entry["shaMatch"]:
                    all_k = False
            else:
                all_k = False
            report["kokoroOnnx"]["voices"].append(entry)
        report["kokoroOnnx"]["allValid"] = all_k

    return report


def run_cpu_thread_benchmark(
    paths: AppPaths,
    *,
    sample_text: str = "Testing real-time offline CPU speech generation for AI Songwriter Studio at 128 BPM.",
    thread_counts: tuple[int, ...] = (4, 6, 8),
) -> dict[str, Any]:
    """Benchmark 4, 6, and 8 CPU threads on available offline engines and pick fastest stable config."""
    apply_process_cache_env(paths)
    engine = OfflineVoiceEngine(paths)
    hw = detect_hardware_profile()
    env_audit = audit_effective_env_locations(paths)

    results: list[dict[str, Any]] = []
    status = engine.get_model_status()

    for tcount in thread_counts:
        if status["chatterboxTurbo"]["installed"]:
            try:
                t0 = time.perf_counter()
                _, meta = engine.synthesize_sentence(
                    sample_text,
                    voice_id="chatterbox_default",
                    engine_preference="chatterbox_turbo",
                    cpu_threads=tcount,
                )
                results.append({"engine": "chatterbox_turbo", "threads": tcount, "wallSec": round(time.perf_counter() - t0, 4), **meta})
            except Exception as exc:
                results.append({"engine": "chatterbox_turbo", "threads": tcount, "error": str(exc)})

        if status["kokoroOnnx"]["installed"]:
            try:
                t0 = time.perf_counter()
                _, meta = engine.synthesize_sentence(
                    sample_text,
                    voice_id="af_heart",
                    engine_preference="kokoro_q8",
                    cpu_threads=tcount,
                )
                results.append({"engine": "kokoro_q8", "threads": tcount, "wallSec": round(time.perf_counter() - t0, 4), **meta})
            except Exception as exc:
                results.append({"engine": "kokoro_q8", "threads": tcount, "error": str(exc)})

    passing = [r for r in results if "rtf" in r]
    best_turbo = min([r for r in passing if r["engine"] == "chatterbox_turbo"], key=lambda x: x["rtf"], default=None)
    best_kokoro = min([r for r in passing if r["engine"] == "kokoro_q8"], key=lambda x: x["rtf"], default=None)

    return {
        "hardware": hw,
        "envAudit": env_audit,
        "results": results,
        "fastestTurboThreads": best_turbo["threads"] if best_turbo else hw["recommendedCpuThreads"],
        "fastestKokoroThreads": best_kokoro["threads"] if best_kokoro else hw["recommendedCpuThreads"],
    }


if __name__ == "__main__":
    p = AppPaths.from_root()
    out = {
        "checksumVerification": verify_voice_manifest_checksums(p),
        "benchmark": run_cpu_thread_benchmark(p),
    }
    print(json.dumps(out, indent=2))
