"""Stage and SHA256-verify offline Chatterbox Nano & Kokoro 82M ONNX models onto D:.

Run on the Windows build machine prior to packaging the NSIS installer so the
final desktop installation at D:\\MyAIApplication launches with 100% offline
weights and zero first-launch downloads.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import urllib.request
from pathlib import Path
from typing import Any

WINDOWS_APP_ROOT = Path(__file__).resolve().parent
MANIFEST_PATH = WINDOWS_APP_ROOT / "manifests" / "voice_models.json"


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        while True:
            chunk = fh.read(1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def download_hf_file(
    repo_id: str,
    revision: str,
    rel_filename: str,
    dest_path: Path,
    expected_bytes: int | None = None,
    expected_sha256: str | None = None,
) -> dict[str, Any]:
    dest_path.parent.mkdir(parents=True, exist_ok=True)
    if dest_path.is_file():
        actual_sha = sha256_file(dest_path)
        actual_bytes = dest_path.stat().st_size
        sha_ok = (not expected_sha256) or (actual_sha.lower() == expected_sha256.lower())
        size_ok = (not expected_bytes) or (actual_bytes == int(expected_bytes))
        if sha_ok and size_ok:
            return {
                "file": rel_filename,
                "status": "cached_verified",
                "bytes": actual_bytes,
                "sha256": actual_sha,
            }

    url = f"https://huggingface.co/{repo_id}/resolve/{revision}/{rel_filename}?download=true"
    tmp_path = dest_path.with_suffix(dest_path.suffix + ".part")
    req = urllib.request.Request(url, headers={"User-Agent": "SongwriterAI-OfflineStager/1.0"})
    with urllib.request.urlopen(req, timeout=300) as resp, tmp_path.open("wb") as out:
        while True:
            buf = resp.read(1024 * 1024)
            if not buf:
                break
            out.write(buf)

    actual_sha = sha256_file(tmp_path)
    actual_bytes = tmp_path.stat().st_size
    if expected_sha256 and actual_sha.lower() != expected_sha256.lower():
        tmp_path.unlink(missing_ok=True)
        raise RuntimeError(
            f"SHA256 mismatch for {rel_filename}: expected {expected_sha256}, got {actual_sha}"
        )
    if expected_bytes and actual_bytes != int(expected_bytes):
        tmp_path.unlink(missing_ok=True)
        raise RuntimeError(
            f"Byte size mismatch for {rel_filename}: expected {expected_bytes}, got {actual_bytes}"
        )
    os.replace(tmp_path, dest_path)
    return {
        "file": rel_filename,
        "status": "downloaded_verified",
        "bytes": actual_bytes,
        "sha256": actual_sha,
    }


def verify_staged_tree(manifest: dict[str, Any], models_tts_dir: Path) -> dict[str, Any]:
    cb = manifest["primary_voice_engine"]
    cb_dir = models_tts_dir / "chatterbox-nano"
    cb_results = []
    cb_ok = True
    for entry in cb["required_files"]:
        fp = cb_dir / entry["filename"]
        if not fp.is_file():
            cb_ok = False
            cb_results.append({"file": entry["filename"], "ok": False, "reason": "missing"})
            continue
        actual_sha = sha256_file(fp)
        actual_bytes = fp.stat().st_size
        sha_ok = (not entry.get("sha256")) or (actual_sha.lower() == str(entry["sha256"]).lower())
        size_ok = (not entry.get("bytes")) or (actual_bytes == int(entry["bytes"]))
        ok = sha_ok and size_ok
        if not ok:
            cb_ok = False
        cb_results.append({"file": entry["filename"], "ok": ok, "bytes": actual_bytes, "sha256": actual_sha})

    kok = manifest["secondary_voice_engine"]
    kok_dir = models_tts_dir / "kokoro-82m"
    kok_results = []
    kok_ok = True
    for entry in [*kok["model_files"], *kok["builtin_voices"]]:
        rel = entry.get("filename") or entry.get("file")
        fp = kok_dir / rel
        if not fp.is_file():
            kok_ok = False
            kok_results.append({"file": rel, "ok": False, "reason": "missing"})
            continue
        actual_sha = sha256_file(fp)
        actual_bytes = fp.stat().st_size
        sha_ok = (not entry.get("sha256")) or (actual_sha.lower() == str(entry["sha256"]).lower())
        size_ok = (not entry.get("bytes")) or (actual_bytes == int(entry["bytes"]))
        ok = sha_ok and size_ok
        if not ok:
            kok_ok = False
        kok_results.append({"file": rel, "ok": ok, "bytes": actual_bytes, "sha256": actual_sha})

    return {
        "chatterbox_nano": {"ok": cb_ok, "dir": str(cb_dir), "files": cb_results},
        "kokoro_onnx": {"ok": kok_ok, "dir": str(kok_dir), "files": kok_results},
    }


def stage_models(dest_root: Path, skip_fp32: bool = False, verify_only: bool = False) -> int:
    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    models_tts_dir = dest_root / "resources" / "models" / "tts"
    cache_dir = dest_root / ".stage_cache"
    models_tts_dir.mkdir(parents=True, exist_ok=True)
    cache_dir.mkdir(parents=True, exist_ok=True)

    os.environ["HF_HOME"] = str(cache_dir / "hf")
    os.environ["TORCH_HOME"] = str(cache_dir / "torch")
    os.environ["TEMP"] = str(cache_dir / "tmp")
    os.environ["TMP"] = str(cache_dir / "tmp")

    if verify_only:
        report = verify_staged_tree(manifest, models_tts_dir)
        print(json.dumps(report, indent=2))
        return 0 if (report["chatterbox_nano"]["ok"] and report["kokoro_onnx"]["ok"]) else 1

    cb = manifest["primary_voice_engine"]
    cb_dir = models_tts_dir / "chatterbox-nano"
    print(f"Staging Chatterbox Nano ({cb['repo_id']} @ {cb['pinned_hf_commit']}) -> {cb_dir}")
    for entry in cb["required_files"]:
        res = download_hf_file(
            cb["repo_id"],
            cb["pinned_hf_commit"],
            entry["filename"],
            cb_dir / entry["filename"],
            expected_bytes=entry.get("bytes"),
            expected_sha256=entry.get("sha256"),
        )
        print(f"  [CB] {res['file']}: {res['status']} ({res['bytes']} bytes)")

    kok = manifest["secondary_voice_engine"]
    kok_dir = models_tts_dir / "kokoro-82m"
    print(f"Staging Kokoro 82M ONNX ({kok['repo_id']} @ {kok['pinned_hf_commit']}) -> {kok_dir}")
    for entry in kok["model_files"]:
        if skip_fp32 and entry.get("variant") == "fp32":
            print(f"  [KOKORO] skipping optional {entry['filename']}")
            continue
        res = download_hf_file(
            kok["repo_id"],
            kok["pinned_hf_commit"],
            entry["filename"],
            kok_dir / entry["filename"],
            expected_bytes=entry.get("bytes"),
            expected_sha256=entry.get("sha256"),
        )
        print(f"  [KOKORO] {res['file']}: {res['status']} ({res['bytes']} bytes)")

    for v in kok["builtin_voices"]:
        res = download_hf_file(
            kok["repo_id"],
            kok["pinned_hf_commit"],
            v["file"],
            kok_dir / v["file"],
            expected_bytes=v.get("bytes"),
            expected_sha256=v.get("sha256"),
        )
        print(f"  [VOICE] {res['file']}: {res['status']}")

    report = verify_staged_tree(manifest, models_tts_dir)
    if not (report["chatterbox_nano"]["ok"] and report["kokoro_onnx"]["ok"]):
        print("Verification failed after staging!", file=sys.stderr)
        return 1
    print("All offline voice models verified successfully.")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Stage offline voice models for Windows D: packaging.")
    parser.add_argument("--dest", default=str(WINDOWS_APP_ROOT), help="Root containing resources/models/tts")
    parser.add_argument("--skip-fp32", action="store_true", help="Skip optional 325.5MB FP32 Kokoro checkpoint")
    parser.add_argument("--verify-only", action="store_true", help="Only verify existing staged files")
    args = parser.parse_args()
    return stage_models(Path(args.dest).resolve(), skip_fp32=args.skip_fp32, verify_only=args.verify_only)


if __name__ == "__main__":
    raise SystemExit(main())
