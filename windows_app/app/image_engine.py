"""Offline, local, model-agnostic image generation & editing engine for Windows.

Wraps `stable-diffusion.cpp` (`sd-cli.exe`) strictly on the local machine
(default: `D:\\SongwriterAI\\bin\\sd-cli.exe`) with ZERO cloud API calls and
ZERO app-side prompt filters, keyword blocks, or safety wrappers.

Tuned for HP OMEN PC (i7-8700, 32 GB DDR4 RAM, NVIDIA GTX 1060 3 GB VRAM):
  - Mandatory low-VRAM flags: `--offload-to-cpu --diffusion-fa --vae-tiling`
  - Default Primary Slot: `FLUX.2 [klein] 4B` (GGUF + Qwen3-4B + flux2_ae.safetensors)
    - Defaults: `--steps 4 --cfg-scale 1.0`, up to 4 `-r <path>` reference images
  - Optional High-Detail Slot: `FLUX.3 Image Klein` (5.6B GGUF + Qwen3-VL-4B + flux2_ae.safetensors)
    - Defaults: `--steps 16 --cfg-scale 1.0`, up to 10 `-r <path>` reference images
  - Future-Proof Auto-Discovery: scans `models/image/` for any additional `.gguf`
    or `.safetensors` models (Qwen-Image 2.1, Z-Image, newer FLUX releases, etc.)
  - Two-Stage 4K Quality Pipeline (safe for 3 GB VRAM):
    - Square 4K: 1024x1024 + `--upscale-model RealESRGAN_x4plus.pth` -> 4096x4096
    - 16:9 4K:    960x540  + `--upscale-model RealESRGAN_x4plus.pth` -> 3840x2160
"""

from __future__ import annotations

import base64
import re
import subprocess
import tempfile
import threading
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

from .config import AppPaths

MANDATORY_LOW_VRAM_FLAGS = ("--offload-to-cpu", "--diffusion-fa", "--vae-tiling")

FLUX2_SLOT_ID = "flux2-klein-4b"
FLUX3_SLOT_ID = "flux3-image-klein"

RESOLUTION_PRESETS: dict[str, dict[str, Any]] = {
    "fast_512": {"label": "Standard Fast (512×512)", "width": 512, "height": 512, "upscale4k": False},
    "draft_768": {"label": "Draft (768×768)", "width": 768, "height": 768, "upscale4k": False},
    "high_square": {"label": "High Detail (1024×1024)", "width": 1024, "height": 1024, "upscale4k": False},
    "high_wide": {"label": "High Detail 16:9 (1024×576)", "width": 1024, "height": 576, "upscale4k": False},
    "4k_square": {"label": "4K Quality (4096×4096)", "width": 1024, "height": 1024, "upscale4k": True},
    "4k_wide": {"label": "4K Quality 16:9 (3840×2160)", "width": 960, "height": 540, "upscale4k": True},
}

_RE_4K_MENTION = re.compile(r"(?i)\b(4k|4k\s+quality|ultra\s*hd|uhd\s*4k|3840\s*x\s*2160|4096\s*x\s*4096)\b")
_RE_STEP_PROGRESS = re.compile(r"(?i)(?:step|iter(?:ation)?)\s*[:=]?\s*(\d+)\s*/\s*(\d+)")
_RE_PIPE_PROGRESS = re.compile(r"(\d+)\s*/\s*(\d+)\s*\[")


def prompt_requests_4k(prompt: str) -> bool:
    """Detect whether the user prompt naturally asks for 4K output."""
    return bool(_RE_4K_MENTION.search(prompt or ""))


def resolve_resolution_plan(
    prompt: str = "",
    *,
    preset: str | None = None,
    aspect_ratio: str = "1:1",
    quality_4k: bool = False,
) -> dict[str, Any]:
    """Compute safe base diffusion resolution and whether tiled 4x ESRGAN upscaling is enabled."""
    wants_4k = bool(quality_4k or prompt_requests_4k(prompt))
    clean_preset = str(preset or "").strip().lower()
    ar = str(aspect_ratio or "1:1").strip()

    if clean_preset in RESOLUTION_PRESETS:
        spec = RESOLUTION_PRESETS[clean_preset]
        if wants_4k and not spec["upscale4k"]:
            # Upgrade requested preset cleanly to its 4K two-stage counterpart
            is_wide = spec["width"] > spec["height"] or ar in ("16:9", "wide", "landscape")
            return {
                "preset": "4k_wide" if is_wide else "4k_square",
                "width": 960 if is_wide else 1024,
                "height": 540 if is_wide else 1024,
                "outputWidth": 3840 if is_wide else 4096,
                "outputHeight": 2160 if is_wide else 4096,
                "upscale4k": True,
            }
        return {
            "preset": clean_preset,
            "width": spec["width"],
            "height": spec["height"],
            "outputWidth": spec["width"] * 4 if spec["upscale4k"] else spec["width"],
            "outputHeight": spec["height"] * 4 if spec["upscale4k"] else spec["height"],
            "upscale4k": bool(spec["upscale4k"]),
        }

    is_wide = ar in ("16:9", "wide", "landscape")
    if wants_4k:
        return {
            "preset": "4k_wide" if is_wide else "4k_square",
            "width": 960 if is_wide else 1024,
            "height": 540 if is_wide else 1024,
            "outputWidth": 3840 if is_wide else 4096,
            "outputHeight": 2160 if is_wide else 4096,
            "upscale4k": True,
        }
    return {
        "preset": "high_wide" if is_wide else "high_square",
        "width": 1024 if is_wide else 1024,
        "height": 576 if is_wide else 1024,
        "outputWidth": 1024 if is_wide else 1024,
        "outputHeight": 576 if is_wide else 1024,
        "upscale4k": False,
    }


def _pick_first_matching(folder: Path, patterns: tuple[str, ...]) -> Path | None:
    if not folder.is_dir():
        return None
    for pat in patterns:
        matches = sorted(folder.glob(pat), key=lambda p: p.name.lower())
        for m in matches:
            if m.is_file():
                return m
    return None


@dataclass
class ImageJobStatus:
    job_id: str
    phase: str = "queued"
    message: str = "Preparing local image engine..."
    step: int = 0
    total_steps: int = 0
    percent: int = 0
    cancelled: bool = False
    done: bool = False
    ok: bool = False
    result: dict[str, Any] | None = None
    error: str = ""
    started_at: float = field(default_factory=time.time)
    updated_at: float = field(default_factory=time.time)
    process: subprocess.Popen[str] | None = field(default=None, repr=False)

    def to_dict(self) -> dict[str, Any]:
        return {
            "jobId": self.job_id,
            "phase": self.phase,
            "message": self.message,
            "step": self.step,
            "totalSteps": self.total_steps,
            "percent": self.percent,
            "cancelled": self.cancelled,
            "done": self.done,
            "ok": self.ok,
            "error": self.error,
            "result": self.result,
            "elapsedSec": round(max(0.0, time.time() - self.started_at), 2),
        }


class LocalImageEngine:
    """Model-agnostic offline wrapper around `stable-diffusion.cpp` (`sd-cli.exe`)."""

    def __init__(self, paths: AppPaths) -> None:
        self.paths = paths
        self._jobs: dict[str, ImageJobStatus] = {}
        self._jobs_lock = threading.Lock()

    # ------------------------------------------------------------------
    # Binary, Slot & Upscaler Discovery
    # ------------------------------------------------------------------

    def find_sd_cli(self) -> Path | None:
        """Locate `sd-cli.exe` / `sd.exe`, prioritizing `D:\\SongwriterAI\\bin\\sd-cli.exe`."""
        search_dirs = (
            self.paths.bin_dir,
            self.paths.runtime_dir / "sd",
            self.paths.runtime_dir / "bin",
        )
        names = ("sd-cli.exe", "sd.exe", "sd-cli", "sd")
        for base in search_dirs:
            if not base.is_dir():
                continue
            for name in names:
                direct = base / name
                if direct.is_file():
                    return direct
            for name in names:
                for match in sorted(base.rglob(name)):
                    if match.is_file():
                        return match
        return None

    def find_upscaler_model(self) -> Path | None:
        """Locate RealESRGAN 4x upscaler inside `D:\\SongwriterAI\\models\\upscalers\\`."""
        udir = self.paths.upscalers_dir
        preferred = _pick_first_matching(
            udir,
            (
                "RealESRGAN_x4plus.pth",
                "RealESRGAN_x4plus.safetensors",
                "*RealESRGAN*x4*.pth",
                "*RealESRGAN*x4*.safetensors",
                "*esrgan*.pth",
                "*esrgan*.safetensors",
                "*.pth",
                "*.safetensors",
            ),
        )
        return preferred

    def _discover_flux_slot(
        self,
        slot_id: str,
        label: str,
        folder: Path,
        diff_patterns: tuple[str, ...],
        llm_patterns: tuple[str, ...],
        default_steps: int,
        max_refs: int,
        *,
        shared_llm_fallback: bool = False,
        shared_vae_fallback: Path | None = None,
    ) -> dict[str, Any]:
        diffusion_model = _pick_first_matching(folder, diff_patterns)
        llm_model = _pick_first_matching(folder, llm_patterns)
        if llm_model is None and shared_llm_fallback:
            llm_model = _pick_first_matching(self.paths.model_slot_dir("llm"), ("Qwen3-4B*.gguf", "qwen3*4b*.gguf"))
            if llm_model is None:
                llm_model = _pick_first_matching(self.paths.models_dir, ("Qwen3-4B*.gguf",))

        vae_model = _pick_first_matching(folder, ("flux2_ae.safetensors", "*ae*.safetensors", "*vae*.safetensors", "*.safetensors"))
        if vae_model is None and shared_vae_fallback and shared_vae_fallback.is_file():
            vae_model = shared_vae_fallback

        missing: list[str] = []
        if diffusion_model is None:
            missing.append(f"diffusion model ({diff_patterns[0]}) in {folder}")
        if llm_model is None:
            missing.append(f"text encoder ({llm_patterns[0]}) in {folder}")
        if vae_model is None:
            missing.append(f"VAE (flux2_ae.safetensors) in {folder}")

        return {
            "id": slot_id,
            "label": label,
            "folder": str(folder),
            "backend": "stable-diffusion.cpp",
            "diffusionModel": str(diffusion_model) if diffusion_model else None,
            "diffusionFilename": diffusion_model.name if diffusion_model else None,
            "llmModel": str(llm_model) if llm_model else None,
            "llmFilename": llm_model.name if llm_model else None,
            "vaeModel": str(vae_model) if vae_model else None,
            "vaeFilename": vae_model.name if vae_model else None,
            "defaultSteps": default_steps,
            "defaultCfgScale": 1.0,
            "maxReferenceImages": max_refs,
            "supportsMultiReference": True,
            "lowVramFlags": list(MANDATORY_LOW_VRAM_FLAGS),
            "ready": len(missing) == 0,
            "missing": missing,
        }

    def discover_models(self) -> dict[str, Any]:
        """Auto-discover `sd-cli.exe`, FLUX.2, FLUX.3, any future model folders/files, and 4K upscaler."""
        sd_exe = self.find_sd_cli()
        upscaler = self.find_upscaler_model()
        img_root = self.paths.model_slot_dir("image")

        flux2_slot = self._discover_flux_slot(
            FLUX2_SLOT_ID,
            "FLUX.2 [klein] 4B (Default · Fast 4-Step · Up to 4 Refs)",
            self.paths.flux2_dir,
            ("flux2-klein-4b*.gguf", "*flux2*klein*.gguf", "*flux-2*klein*.gguf", "*.gguf"),
            ("Qwen3-4B*.gguf", "*qwen3*4b*.gguf", "*qwen*.gguf"),
            default_steps=4,
            max_refs=4,
            shared_llm_fallback=True,
        )
        flux2_vae = Path(flux2_slot["vaeModel"]) if flux2_slot.get("vaeModel") else None

        flux3_slot = self._discover_flux_slot(
            FLUX3_SLOT_ID,
            "FLUX.3 Image Klein (5.6B · High Detail 16-Step · Up to 10 Refs)",
            self.paths.flux3_dir,
            ("flux3_image_klein*.gguf", "*flux3*klein*.gguf", "*flux-3*klein*.gguf", "*.gguf"),
            ("Qwen3-VL-4B*.gguf", "*qwen3*vl*.gguf", "*vl*.gguf"),
            default_steps=16,
            max_refs=10,
            shared_llm_fallback=False,
            shared_vae_fallback=flux2_vae,
        )

        slots: list[dict[str, Any]] = [flux2_slot, flux3_slot]

        # Future-proof auto-discovery: scan models/image/ for any extra subfolders or standalone model files
        if img_root.is_dir():
            for child in sorted(img_root.iterdir(), key=lambda p: p.name.lower()):
                if child.name.startswith("."):
                    continue
                if child.is_dir() and child.name not in (FLUX2_SLOT_ID, FLUX3_SLOT_ID):
                    gguf = _pick_first_matching(child, ("*.gguf", "*.safetensors", "*.ckpt"))
                    if gguf:
                        llm = _pick_first_matching(child, ("*qwen*.gguf", "*clip*.gguf", "*t5*.gguf"))
                        vae = _pick_first_matching(child, ("*ae*.safetensors", "*vae*.safetensors"))
                        slots.append(
                            {
                                "id": child.name,
                                "label": f"{child.name} (Auto-Discovered)",
                                "folder": str(child),
                                "backend": "stable-diffusion.cpp",
                                "diffusionModel": str(gguf),
                                "diffusionFilename": gguf.name,
                                "llmModel": str(llm) if llm else None,
                                "llmFilename": llm.name if llm else None,
                                "vaeModel": str(vae) if vae else None,
                                "vaeFilename": vae.name if vae else None,
                                "defaultSteps": 8,
                                "defaultCfgScale": 1.0,
                                "maxReferenceImages": 4,
                                "supportsMultiReference": True,
                                "lowVramFlags": list(MANDATORY_LOW_VRAM_FLAGS),
                                "ready": True,
                                "missing": [],
                            }
                        )
                elif child.is_file() and child.suffix.lower() in (".gguf", ".safetensors", ".ckpt", ".bin"):
                    slots.append(
                        {
                            "id": child.name,
                            "label": f"{child.name} (Auto-Discovered)",
                            "folder": str(img_root),
                            "backend": "stable-diffusion.cpp",
                            "diffusionModel": None,
                            "modelPath": str(child),
                            "diffusionFilename": child.name,
                            "llmModel": None,
                            "vaeModel": None,
                            "defaultSteps": 8,
                            "defaultCfgScale": 1.0,
                            "maxReferenceImages": 4,
                            "supportsMultiReference": True,
                            "lowVramFlags": list(MANDATORY_LOW_VRAM_FLAGS),
                            "ready": True,
                            "missing": [],
                        }
                    )

        return {
            "backend": "stable-diffusion.cpp",
            "cloudApiDisabled": True,
            "promptFiltering": "none",
            "binDir": str(self.paths.bin_dir),
            "engineBinary": str(sd_exe) if sd_exe else None,
            "engineInstalled": sd_exe is not None,
            "upscalersDir": str(self.paths.upscalers_dir),
            "upscalerModel": str(upscaler) if upscaler else None,
            "upscalerInstalled": upscaler is not None,
            "defaultSlot": FLUX2_SLOT_ID,
            "lowVramFlags": list(MANDATORY_LOW_VRAM_FLAGS),
            "presets": RESOLUTION_PRESETS,
            "slots": slots,
        }

    def resolve_slot(self, requested_slot: str | None = None) -> dict[str, Any]:
        """Resolve requested slot id or filename, defaulting to `FLUX.2 [klein] 4B`."""
        info = self.discover_models()
        clean = str(requested_slot or "").strip()
        if not clean or clean.lower() == "auto":
            clean = FLUX2_SLOT_ID
        low = clean.lower()
        for slot in info["slots"]:
            if slot["id"].lower() == low or (slot.get("diffusionFilename") or "").lower() == low:
                return slot
        # Alias support
        if "flux3" in low or "flux.3" in low or "klein-5" in low:
            for slot in info["slots"]:
                if slot["id"] == FLUX3_SLOT_ID:
                    return slot
        return info["slots"][0]

    # ------------------------------------------------------------------
    # Command Builder (ZERO Prompt Filtering)
    # ------------------------------------------------------------------

    def build_command(
        self,
        prompt: str,
        output_path: Path,
        *,
        slot_id: str | None = None,
        preset: str | None = None,
        aspect_ratio: str = "1:1",
        quality_4k: bool = False,
        steps: int | None = None,
        cfg_scale: float | None = None,
        reference_paths: list[Path] | None = None,
        seed: int | None = None,
    ) -> dict[str, Any]:
        """Build an exact, verified `sd-cli.exe` command array.

        Passes the user's exact `prompt` straight through with ZERO app-side
        filtering, rewriting, keyword blocking, or safety wrappers.
        """
        sd_exe = self.find_sd_cli()
        slot = self.resolve_slot(slot_id)
        upscaler = self.find_upscaler_model()
        res_plan = resolve_resolution_plan(
            prompt,
            preset=preset,
            aspect_ratio=aspect_ratio,
            quality_4k=quality_4k,
        )

        missing: list[str] = []
        fix_steps: list[str] = []
        if sd_exe is None:
            missing.append(f"sd-cli.exe missing in {self.paths.bin_dir}")
            fix_steps.append(
                f"1. Run SETUP.bat or download the Windows x64 CUDA/Vulkan release of stable-diffusion.cpp and place sd-cli.exe inside {self.paths.bin_dir}."
            )
        if not slot.get("ready"):
            for item in slot.get("missing") or []:
                missing.append(item)
            fix_steps.append(
                f"2. Place the required files for '{slot['id']}' inside {slot['folder']}."
            )
        if res_plan["upscale4k"] and upscaler is None:
            missing.append(f"RealESRGAN_x4plus.pth (or .safetensors) missing in {self.paths.upscalers_dir}")
            fix_steps.append(
                f"3. Download RealESRGAN_x4plus.pth and place it in {self.paths.upscalers_dir} for tiled 4K upscaling."
            )

        exe_str = str(sd_exe) if sd_exe else str(self.paths.bin_dir / "sd-cli.exe")
        cmd: list[str] = [exe_str]

        # Model wiring: FLUX.2 / FLUX.3 split GGUF vs standalone future single-file model
        if slot.get("diffusionModel"):
            cmd.extend(["--diffusion-model", str(slot["diffusionModel"])])
            if slot.get("llmModel"):
                cmd.extend(["--llm", str(slot["llmModel"])])
            if slot.get("vaeModel"):
                cmd.extend(["--vae", str(slot["vaeModel"])])
        elif slot.get("modelPath"):
            cmd.extend(["-m", str(slot["modelPath"])])

        # Mandatory Low-VRAM tuning for GTX 1060 3 GB + 32 GB DDR4 RAM
        cmd.extend(MANDATORY_LOW_VRAM_FLAGS)

        final_steps = int(steps) if steps and int(steps) > 0 else int(slot.get("defaultSteps") or 4)
        final_cfg = float(cfg_scale) if cfg_scale is not None else float(slot.get("defaultCfgScale") or 1.0)

        cmd.extend(["-p", str(prompt)])  # ZERO filtering or modification
        cmd.extend(["-W", str(res_plan["width"]), "-H", str(res_plan["height"])])
        cmd.extend(["--steps", str(final_steps)])
        cmd.extend(["--cfg-scale", f"{final_cfg:.2f}".rstrip("0").rstrip(".") or "1"])

        if seed is not None:
            cmd.extend(["--seed", str(int(seed))])

        # Multi-reference image editing via `-r <path>` (respects slot cap: 4 for FLUX.2, 10 for FLUX.3)
        max_refs = int(slot.get("maxReferenceImages") or 4)
        used_refs = [Path(p) for p in (reference_paths or [])][:max_refs]
        for ref in used_refs:
            cmd.extend(["-r", str(ref)])

        # Two-stage tiled ESRGAN 4K upscaling
        if res_plan["upscale4k"] and upscaler is not None:
            cmd.extend(["--upscale-model", str(upscaler)])

        cmd.extend(["-o", str(output_path)])

        return {
            "ready": len(missing) == 0,
            "missing": missing,
            "fixSteps": fix_steps,
            "cmd": cmd,
            "slot": slot,
            "resolution": res_plan,
            "steps": final_steps,
            "cfgScale": final_cfg,
            "referenceCount": len(used_refs),
            "upscalerModel": str(upscaler) if upscaler else None,
            "outputPath": str(output_path),
        }

    def build_upscale_command(self, input_path: Path, output_path: Path) -> dict[str, Any]:
        """Build standalone tiled `Upscale to 4K` command via `sd-cli.exe` + RealESRGAN."""
        sd_exe = self.find_sd_cli()
        upscaler = self.find_upscaler_model()
        missing: list[str] = []
        fix_steps: list[str] = []
        if sd_exe is None:
            missing.append(f"sd-cli.exe missing in {self.paths.bin_dir}")
            fix_steps.append(f"1. Place sd-cli.exe inside {self.paths.bin_dir}.")
        if upscaler is None:
            missing.append(f"RealESRGAN_x4plus.pth missing in {self.paths.upscalers_dir}")
            fix_steps.append(f"2. Place RealESRGAN_x4plus.pth inside {self.paths.upscalers_dir}.")
        if not input_path.is_file():
            missing.append(f"Source image not found: {input_path}")

        exe_str = str(sd_exe) if sd_exe else str(self.paths.bin_dir / "sd-cli.exe")
        cmd = [
            exe_str,
            "-M", "upscale",
            "-i", str(input_path),
            "--upscale-model", str(upscaler) if upscaler else str(self.paths.upscalers_dir / "RealESRGAN_x4plus.pth"),
            "--vae-tiling",
            "-o", str(output_path),
        ]
        return {
            "ready": len(missing) == 0,
            "missing": missing,
            "fixSteps": fix_steps,
            "cmd": cmd,
            "upscalerModel": str(upscaler) if upscaler else None,
        }

    # ------------------------------------------------------------------
    # Live Job Progress & Cancellation
    # ------------------------------------------------------------------

    def get_job_status(self, job_id: str) -> dict[str, Any] | None:
        with self._jobs_lock:
            job = self._jobs.get(job_id)
            return job.to_dict() if job else None

    def cancel_job(self, job_id: str) -> bool:
        with self._jobs_lock:
            job = self._jobs.get(job_id)
            if not job or job.done:
                return False
            job.cancelled = True
            job.phase = "cancelled"
            job.message = "Cancelling render..."
            proc = job.process
        if proc and proc.poll() is None:
            try:
                proc.terminate()
            except Exception:
                pass
        return True

    def _update_job(self, job: ImageJobStatus | None, **kwargs: Any) -> None:
        if job is None:
            return
        with self._jobs_lock:
            for k, v in kwargs.items():
                setattr(job, k, v)
            job.updated_at = time.time()

    def _parse_progress_line(self, line: str, job: ImageJobStatus, default_total: int, has_4k: bool) -> None:
        low = line.lower()
        if "loading" in low or "read" in low and "model" in low:
            self._update_job(job, phase="loading", message="Loading model into RAM...")
            return
        if "upscal" in low or "esrgan" in low:
            self._update_job(job, phase="upscaling", message="Upscaling to 4K...", percent=max(job.percent, 90))
            return
        m = _RE_STEP_PROGRESS.search(line) or _RE_PIPE_PROGRESS.search(line)
        if m:
            cur = max(0, int(m.group(1)))
            tot = max(1, int(m.group(2) or default_total))
            cap = 88 if has_4k else 98
            pct = min(cap, int(round((cur / tot) * cap)))
            self._update_job(
                job,
                phase="denoising",
                step=cur,
                total_steps=tot,
                percent=pct,
                message=f"Denoising step {cur}/{tot}...",
            )

    def _run_subprocess(
        self,
        cmd: list[str],
        output_path: Path,
        *,
        job: ImageJobStatus | None,
        total_steps: int,
        has_4k: bool,
        timeout_sec: int = 600,
    ) -> tuple[int, str, bool]:
        """Run `sd-cli.exe` via argv list (`shell=False`) with live progress parsing & cancel support."""
        self._update_job(job, phase="loading", message="Loading model into RAM...", total_steps=total_steps)
        proc = subprocess.Popen(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            bufsize=1,
            shell=False,
        )
        if job is not None:
            with self._jobs_lock:
                job.process = proc

        tail_lines: list[str] = []
        deadline = time.time() + timeout_sec
        try:
            assert proc.stdout is not None
            for line in proc.stdout:
                if job is not None and job.cancelled:
                    proc.terminate()
                    break
                if time.time() > deadline:
                    proc.kill()
                    tail_lines.append("Timed out waiting for sd-cli.exe")
                    break
                clean = line.strip()
                if clean:
                    tail_lines.append(clean)
                    if len(tail_lines) > 40:
                        tail_lines.pop(0)
                    if job is not None:
                        self._parse_progress_line(clean, job, total_steps, has_4k)
            rc = proc.wait(timeout=15)
        except Exception as exc:
            try:
                proc.kill()
            except Exception:
                pass
            return -1, str(exc), bool(job and job.cancelled)
        finally:
            if proc.stdout is not None:
                try:
                    proc.stdout.close()
                except Exception:
                    pass
            if job is not None:
                with self._jobs_lock:
                    job.process = None

        cancelled = bool(job and job.cancelled)
        return rc, "\n".join(tail_lines[-10:]), cancelled

    # ------------------------------------------------------------------
    # Public Execution Entrypoints
    # ------------------------------------------------------------------

    def generate_or_edit(
        self,
        prompt: str,
        *,
        slot_id: str | None = None,
        preset: str | None = None,
        aspect_ratio: str = "1:1",
        quality_4k: bool = False,
        steps: int | None = None,
        cfg_scale: float | None = None,
        reference_images: list[dict[str, Any]] | None = None,
        reference_file_paths: list[Path] | None = None,
        temporary_chat: bool = False,
        save_callback: Callable[[str, bytes], dict[str, Any]] | None = None,
        job_id: str | None = None,
    ) -> dict[str, Any]:
        """Generate or multi-reference edit an image offline using `stable-diffusion.cpp`.

        `save_callback(filename, png_bytes)` is invoked ONLY when `temporary_chat` is False.
        When `temporary_chat` is True, zero files are written to the session folder.
        """
        jid = job_id or f"imgjob_{uuid.uuid4().hex[:10]}"
        job = ImageJobStatus(job_id=jid)
        with self._jobs_lock:
            self._jobs[jid] = job

        with tempfile.TemporaryDirectory(dir=str(self.paths.temp_dir)) as td:
            td_path = Path(td)
            resolved_refs: list[Path] = []
            for p in reference_file_paths or []:
                rp = Path(p)
                if rp.is_file():
                    resolved_refs.append(rp)

            for idx, item in enumerate(reference_images or []):
                if not isinstance(item, dict):
                    continue
                b64 = str(item.get("base64") or item.get("data") or "").strip()
                if "," in b64:
                    b64 = b64.split(",", 1)[1]
                if not b64:
                    continue
                try:
                    raw = base64.b64decode(b64)
                    ext = ".png"
                    mime = str(item.get("mimeType") or "").lower()
                    if "jpeg" in mime or "jpg" in mime:
                        ext = ".jpg"
                    elif "webp" in mime:
                        ext = ".webp"
                    tmp_ref = td_path / f"ref_{idx}{ext}"
                    tmp_ref.write_bytes(raw)
                    resolved_refs.append(tmp_ref)
                except Exception:
                    continue

            stamp = time.strftime("%Y%m%d_%H%M%S")
            prefix = "edit" if resolved_refs else "gen"
            suffix_4k = "_4k" if (quality_4k or prompt_requests_4k(prompt) or str(preset or "").startswith("4k")) else ""
            filename = f"{prefix}_{stamp}_{uuid.uuid4().hex[:5]}{suffix_4k}.png"
            out_png = td_path / filename

            plan = self.build_command(
                prompt,
                out_png,
                slot_id=slot_id,
                preset=preset,
                aspect_ratio=aspect_ratio,
                quality_4k=quality_4k,
                steps=steps,
                cfg_scale=cfg_scale,
                reference_paths=resolved_refs,
            )

            if not plan["ready"]:
                reason = (
                    "Offline local image engine (stable-diffusion.cpp) is missing required files: "
                    + "; ".join(plan["missing"])
                )
                payload = {
                    "ok": False,
                    "jobId": jid,
                    "backend": "stable-diffusion.cpp",
                    "model": plan["slot"]["id"],
                    "technicalReason": reason,
                    "missing": plan["missing"],
                    "fixSteps": plan["fixSteps"],
                    "commandPreview": plan["cmd"],
                }
                self._update_job(job, done=True, ok=False, phase="error", error=reason, result=payload)
                return payload

            rc, tail, cancelled = self._run_subprocess(
                plan["cmd"],
                out_png,
                job=job,
                total_steps=plan["steps"],
                has_4k=plan["resolution"]["upscale4k"],
            )
            if cancelled:
                payload = {"ok": False, "cancelled": True, "jobId": jid, "technicalReason": "Generation cancelled by user.", "fixSteps": []}
                self._update_job(job, done=True, ok=False, phase="cancelled", message="Cancelled", result=payload)
                return payload
            if rc != 0 or not out_png.is_file():
                reason = f"stable-diffusion.cpp exited with code {rc}: {tail[:320]}"
                payload = {
                    "ok": False,
                    "jobId": jid,
                    "backend": "stable-diffusion.cpp",
                    "model": plan["slot"]["id"],
                    "technicalReason": reason,
                    "fixSteps": [
                        "Verify the GTX 1060 3 GB low-VRAM flags (--offload-to-cpu --diffusion-fa --vae-tiling) are enabled and disk/RAM has headroom.",
                        f"Check binary and model files inside {self.paths.bin_dir} and {plan['slot']['folder']}.",
                    ],
                }
                self._update_job(job, done=True, ok=False, phase="error", error=reason, result=payload)
                return payload

            png_bytes = out_png.read_bytes()
            if temporary_chat or save_callback is None:
                payload = {
                    "ok": True,
                    "jobId": jid,
                    "backend": "stable-diffusion.cpp",
                    "temporaryChat": True,
                    "imageBase64": base64.b64encode(png_bytes).decode("ascii"),
                    "mimeType": "image/png",
                    "filename": filename,
                    "model": plan["slot"]["id"],
                    "referenceCount": plan["referenceCount"],
                    "resolution": plan["resolution"],
                }
                self._update_job(job, done=True, ok=True, phase="done", percent=100, message="Done (Temporary Chat — RAM only)", result=payload)
                return payload

            saved = save_callback(filename, png_bytes)
            payload = {
                "ok": True,
                "jobId": jid,
                "backend": "stable-diffusion.cpp",
                "temporaryChat": False,
                "image": saved,
                "model": plan["slot"]["id"],
                "referenceCount": plan["referenceCount"],
                "resolution": plan["resolution"],
            }
            self._update_job(job, done=True, ok=True, phase="done", percent=100, message="Saved to session Images\\", result=payload)
            return payload

    def upscale_to_4k(
        self,
        source_path: Path,
        *,
        temporary_chat: bool = False,
        save_callback: Callable[[str, bytes], dict[str, Any]] | None = None,
        job_id: str | None = None,
    ) -> dict[str, Any]:
        """Run standalone RealESRGAN 4x upscaling on any existing session image."""
        jid = job_id or f"upjob_{uuid.uuid4().hex[:10]}"
        job = ImageJobStatus(job_id=jid, phase="upscaling", message="Upscaling to 4K...")
        with self._jobs_lock:
            self._jobs[jid] = job

        with tempfile.TemporaryDirectory(dir=str(self.paths.temp_dir)) as td:
            filename = f"{Path(source_path).stem}_4k_{uuid.uuid4().hex[:4]}.png"
            out_png = Path(td) / filename
            plan = self.build_upscale_command(Path(source_path), out_png)
            if not plan["ready"]:
                reason = "Cannot upscale to 4K: " + "; ".join(plan["missing"])
                payload = {
                    "ok": False,
                    "jobId": jid,
                    "backend": "stable-diffusion.cpp",
                    "technicalReason": reason,
                    "missing": plan["missing"],
                    "fixSteps": plan["fixSteps"],
                }
                self._update_job(job, done=True, ok=False, phase="error", error=reason, result=payload)
                return payload

            rc, tail, cancelled = self._run_subprocess(
                plan["cmd"],
                out_png,
                job=job,
                total_steps=1,
                has_4k=True,
            )
            if cancelled:
                payload = {"ok": False, "cancelled": True, "jobId": jid, "technicalReason": "Upscale cancelled by user.", "fixSteps": []}
                self._update_job(job, done=True, ok=False, phase="cancelled", message="Cancelled", result=payload)
                return payload
            if rc != 0 or not out_png.is_file():
                reason = f"4K upscale failed (code {rc}): {tail[:320]}"
                payload = {"ok": False, "jobId": jid, "technicalReason": reason, "fixSteps": [f"Verify RealESRGAN model in {self.paths.upscalers_dir}."]}
                self._update_job(job, done=True, ok=False, phase="error", error=reason, result=payload)
                return payload

            png_bytes = out_png.read_bytes()
            if temporary_chat or save_callback is None:
                payload = {
                    "ok": True,
                    "jobId": jid,
                    "backend": "stable-diffusion.cpp",
                    "temporaryChat": True,
                    "imageBase64": base64.b64encode(png_bytes).decode("ascii"),
                    "mimeType": "image/png",
                    "filename": filename,
                    "upscaled4k": True,
                }
                self._update_job(job, done=True, ok=True, phase="done", percent=100, message="Upscaled to 4K (Temporary)", result=payload)
                return payload

            saved = save_callback(filename, png_bytes)
            payload = {
                "ok": True,
                "jobId": jid,
                "backend": "stable-diffusion.cpp",
                "temporaryChat": False,
                "image": saved,
                "upscaled4k": True,
            }
            self._update_job(job, done=True, ok=True, phase="done", percent=100, message="Upscaled image saved to Images\\", result=payload)
            return payload
