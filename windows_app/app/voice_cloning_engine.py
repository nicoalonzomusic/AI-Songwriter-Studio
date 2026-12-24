"""Modular Offline Voice Cloning Engine — Hardwired Local Chatterbox-Turbo (350M).

Design invariants:
1. $0 cost, unlimited, 100% offline. Zero external/cloud TTS API calls.
2. Hardwires Resemble AI's MIT-licensed Chatterbox-Turbo (350M single-step distilled model,
   `ResembleAI/chatterbox-turbo`, `ChatterboxTurboTTS` + `Conditionals`).
3. All model weights live under `D:\\SongwriterAI\\models\\tts\\chatterbox-turbo\\` (and never C:\\).
4. Smart Device & VRAM Guard tuned for HP OMEN GTX 1060 3GB + i7-8700 + 32 GB RAM:
   - Uses `"cuda"` only when free VRAM >= 2.5 GB.
   - Automatically falls back to `"cpu"` (RAM) if free VRAM < 2.5 GB, CUDA is unavailable,
     or a CUDA out-of-memory error occurs during load or synthesis.
5. Modular `BaseVoiceCloningBackend` + plugin discovery registry so future cloning models
   dropped into `D:\\SongwriterAI\\models\\tts\\<model_folder>\\` work without UI rewrites.
6. Automatic reference audio cleanup (`preprocess_reference_audio`): accepts WAV, MP3, FLAC,
   or M4A, converts to mono 24 kHz 16-bit PCM WAV, trims leading/trailing silence, applies
   gentle fade edges, normalizes loudness cleanly, and validates > 5.0s duration.
"""

from __future__ import annotations

import abc
import array
import io
import json
import math
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
import time
import wave
from pathlib import Path
from typing import Any

from .config import AppPaths, apply_process_cache_env

CHATTERBOX_TURBO_REPO_ID = "ResembleAI/chatterbox-turbo"
CHATTERBOX_TURBO_FOLDER_NAME = "chatterbox-turbo"
CHATTERBOX_TURBO_DISPLAY_NAME = "Chatterbox-Turbo (350M)"
CHATTERBOX_TURBO_SAMPLE_RATE_HZ = 24000
DEFAULT_CUDA_MIN_FREE_VRAM_GB = 2.5

SUPPORTED_REFERENCE_EXTENSIONS = (".wav", ".mp3", ".flac", ".m4a")

CHATTERBOX_TURBO_REQUIRED_FILES = [
    "t3_turbo_v1.safetensors",
    "s3gen_meanflow.safetensors",
    "ve.safetensors",
    "vocab.json",
    "merges.txt",
    "tokenizer_config.json",
]

# Native single-step distilled paralinguistic tags understood natively by Chatterbox-Turbo (350M)
CHATTERBOX_TURBO_NATIVE_TAGS = (
    "laugh",
    "chuckle",
    "sigh",
    "gasp",
    "cough",
    "clear throat",
    "groan",
    "sniff",
    "shush",
)


def is_cuda_oom_error(exc: BaseException) -> bool:
    msg = str(exc or "").lower()
    cls_name = type(exc).__name__.lower()
    return (
        "outofmemoryerror" in cls_name
        or "cuda out of memory" in msg
        or "out of memory" in msg
        or "cublas_status_alloc_failed" in msg
        or "cudnn_status_alloc_failed" in msg
    )


def probe_cuda_vram_info() -> dict[str, Any]:
    """Safely query CUDA availability and free/total VRAM without throwing on CPU-only machines."""
    info: dict[str, Any] = {
        "cudaAvailable": False,
        "deviceName": None,
        "freeVramGb": 0.0,
        "totalVramGb": 0.0,
        "probeSource": "unavailable",
    }
    try:
        import torch  # type: ignore

        if torch.cuda.is_available():
            free_b, total_b = torch.cuda.mem_get_info()
            info["cudaAvailable"] = True
            info["deviceName"] = str(torch.cuda.get_device_name(0))
            info["freeVramGb"] = round(float(free_b) / (1024 ** 3), 2)
            info["totalVramGb"] = round(float(total_b) / (1024 ** 3), 2)
            info["probeSource"] = "torch.cuda"
            return info
    except Exception:
        pass

    # Optional nvidia-smi fallback probe if torch isn't imported/installed
    smi = shutil.which("nvidia-smi")
    if smi:
        try:
            proc = subprocess.run(
                [smi, "--query-gpu=name,memory.free,memory.total", "--format=csv,noheader,nounits"],
                capture_output=True,
                text=True,
                timeout=3,
            )
            if proc.returncode == 0 and proc.stdout.strip():
                first = proc.stdout.strip().splitlines()[0]
                parts = [p.strip() for p in first.split(",")]
                if len(parts) >= 3:
                    info["cudaAvailable"] = True
                    info["deviceName"] = parts[0]
                    info["freeVramGb"] = round(float(parts[1]) / 1024.0, 2)
                    info["totalVramGb"] = round(float(parts[2]) / 1024.0, 2)
                    info["probeSource"] = "nvidia-smi"
        except Exception:
            pass
    return info


def select_inference_device(
    min_free_vram_gb: float = DEFAULT_CUDA_MIN_FREE_VRAM_GB,
    *,
    force_cpu: bool = False,
    vram_probe: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Smart Device & VRAM Guard.

    Selects `"cuda"` strictly when CUDA is available AND free VRAM >= `min_free_vram_gb`
    (default 2.5 GB, tuned for HP OMEN GTX 1060 3GB running ~2.3 GB Chatterbox-Turbo).
    Otherwise selects `"cpu"` (running safely inside 32 GB DDR4 RAM).
    """
    if force_cpu:
        return {
            "device": "cpu",
            "reason": "Forced CPU fallback active (running safely in system RAM).",
            "minFreeVramGb": min_free_vram_gb,
            "cudaAvailable": False,
            "freeVramGb": 0.0,
            "totalVramGb": 0.0,
            "deviceName": None,
        }

    probe = vram_probe if vram_probe is not None else probe_cuda_vram_info()
    cuda_ok = bool(probe.get("cudaAvailable"))
    free_gb = float(probe.get("freeVramGb") or 0.0)
    total_gb = float(probe.get("totalVramGb") or 0.0)
    dev_name = probe.get("deviceName")

    if cuda_ok and free_gb >= min_free_vram_gb:
        return {
            "device": "cuda",
            "reason": f"CUDA ready on {dev_name or 'GPU'} ({free_gb:.2f} GB free >= {min_free_vram_gb:.2f} GB threshold).",
            "minFreeVramGb": min_free_vram_gb,
            "cudaAvailable": True,
            "freeVramGb": round(free_gb, 2),
            "totalVramGb": round(total_gb, 2),
            "deviceName": dev_name,
        }

    if cuda_ok:
        reason = (
            f"Free CUDA VRAM ({free_gb:.2f} GB) is below {min_free_vram_gb:.2f} GB guard; "
            "automatically running Chatterbox-Turbo (350M) on CPU RAM."
        )
    else:
        reason = "CUDA GPU unavailable; automatically running Chatterbox-Turbo (350M) on CPU RAM."

    return {
        "device": "cpu",
        "reason": reason,
        "minFreeVramGb": min_free_vram_gb,
        "cudaAvailable": cuda_ok,
        "freeVramGb": round(free_gb, 2),
        "totalVramGb": round(total_gb, 2),
        "deviceName": dev_name,
    }


def _decode_pcm_wav_to_mono_floats(raw_bytes: bytes) -> tuple[list[float], int, int]:
    """Pure-Python decoder for uncompressed PCM WAV bytes -> (mono_floats, sample_rate, orig_channels)."""
    with wave.open(io.BytesIO(raw_bytes), "rb") as wf:
        channels = wf.getnchannels()
        sampwidth = wf.getsampwidth()
        sample_rate = wf.getframerate()
        nframes = wf.getnframes()
        pcm_raw = wf.readframes(nframes)

    if sample_rate < 8000 or channels < 1 or sampwidth not in (1, 2, 3, 4):
        raise ValueError(f"Unsupported WAV format (sr={sample_rate}, ch={channels}, width={sampwidth}).")

    total_samples = nframes * channels
    mono: list[float] = [0.0] * nframes

    if sampwidth == 1:
        # Unsigned 8-bit PCM
        for i in range(nframes):
            acc = 0.0
            base = i * channels
            for ch in range(channels):
                acc += (pcm_raw[base + ch] - 128) / 128.0
            mono[i] = acc / channels
    elif sampwidth == 2:
        arr = array.array("h")
        arr.frombytes(pcm_raw[: total_samples * 2])
        if sys.byteorder != "little":
            arr.byteswap()
        for i in range(nframes):
            acc = 0.0
            base = i * channels
            for ch in range(channels):
                acc += arr[base + ch] / 32768.0
            mono[i] = acc / channels
    elif sampwidth == 3:
        for i in range(nframes):
            acc = 0.0
            base = i * channels * 3
            for ch in range(channels):
                off = base + ch * 3
                b0, b1, b2 = pcm_raw[off], pcm_raw[off + 1], pcm_raw[off + 2]
                val = b0 | (b1 << 8) | (b2 << 16)
                if val & 0x800000:
                    val -= 0x1000000
                acc += val / 8388608.0
            mono[i] = acc / channels
    elif sampwidth == 4:
        arr_i = array.array("i")
        arr_i.frombytes(pcm_raw[: total_samples * 4])
        if sys.byteorder != "little":
            arr_i.byteswap()
        for i in range(nframes):
            acc = 0.0
            base = i * channels
            for ch in range(channels):
                acc += arr_i[base + ch] / 2147483648.0
            mono[i] = acc / channels

    return mono, sample_rate, channels


def _decode_any_audio_to_mono_floats(
    audio_bytes: bytes,
    filename: str = "reference.wav",
    ffmpeg_dir: Path | None = None,
) -> tuple[list[float], int, int, str]:
    """Decode WAV, MP3, FLAC, or M4A bytes to mono float samples without cloud calls."""
    if not audio_bytes or len(audio_bytes) < 16:
        raise ValueError("Reference audio file is empty or unreadable.")

    ext = Path(filename or "reference.wav").suffix.lower() or ".wav"
    if audio_bytes[:4] == b"RIFF" and audio_bytes[8:12] == b"WAVE":
        mono, sr, ch = _decode_pcm_wav_to_mono_floats(audio_bytes)
        return mono, sr, ch, "wave"

    if ext not in SUPPORTED_REFERENCE_EXTENSIONS:
        raise ValueError(
            f"Unsupported reference audio format '{ext}'. Upload WAV, MP3, FLAC, or M4A (> 5.0s)."
        )

    # Try soundfile (handles FLAC, WAV, OGG, and sometimes MP3)
    try:
        import soundfile as sf  # type: ignore

        data, sr = sf.read(io.BytesIO(audio_bytes), dtype="float32", always_2d=True)
        orig_ch = int(data.shape[1]) if hasattr(data, "shape") else 1
        mono_arr = data.mean(axis=1)
        return [float(x) for x in mono_arr.tolist()], int(sr), orig_ch, "soundfile"
    except Exception:
        pass

    # Try torchaudio if available
    try:
        import torchaudio  # type: ignore

        with tempfile.NamedTemporaryFile(suffix=ext, delete=False) as tf:
            tf.write(audio_bytes)
            tmp_path = Path(tf.name)
        try:
            wav_t, sr = torchaudio.load(str(tmp_path))
            orig_ch = int(wav_t.shape[0])
            mono_t = wav_t.mean(dim=0)
            return [float(x) for x in mono_t.cpu().tolist()], int(sr), orig_ch, "torchaudio"
        finally:
            tmp_path.unlink(missing_ok=True)
    except Exception:
        pass

    # Try bundled or system ffmpeg (handles MP3, M4A/AAC, FLAC cleanly)
    ffmpeg_bin: str | None = None
    if ffmpeg_dir and ffmpeg_dir.is_dir():
        for name in ("ffmpeg.exe", "ffmpeg"):
            cand = ffmpeg_dir / name
            if cand.is_file():
                ffmpeg_bin = str(cand)
                break
            matches = list(ffmpeg_dir.rglob(name))
            if matches:
                ffmpeg_bin = str(matches[0])
                break
    if not ffmpeg_bin:
        ffmpeg_bin = shutil.which("ffmpeg")

    if ffmpeg_bin:
        with tempfile.TemporaryDirectory() as td:
            in_path = Path(td) / f"in{ext}"
            out_path = Path(td) / "out.wav"
            in_path.write_bytes(audio_bytes)
            proc = subprocess.run(
                [
                    ffmpeg_bin,
                    "-y",
                    "-i",
                    str(in_path),
                    "-ac",
                    "1",
                    "-ar",
                    str(CHATTERBOX_TURBO_SAMPLE_RATE_HZ),
                    "-f",
                    "wav",
                    "-acodec",
                    "pcm_s16le",
                    str(out_path),
                ],
                capture_output=True,
                timeout=60,
            )
            if proc.returncode == 0 and out_path.is_file():
                mono, sr, _ = _decode_pcm_wav_to_mono_floats(out_path.read_bytes())
                return mono, sr, 1, "ffmpeg"

    raise ValueError(
        f"Could not decode '{filename}'. Install ffmpeg/soundfile on Windows (bundled in D:\\SongwriterAI\\runtime\\ffmpeg) "
        "or upload an uncompressed PCM .wav file."
    )


def _resample_linear(samples: list[float], src_sr: int, dst_sr: int) -> list[float]:
    if src_sr == dst_sr or not samples:
        return list(samples)
    ratio = float(src_sr) / float(dst_sr)
    out_len = max(1, int(round(len(samples) / ratio)))
    out = [0.0] * out_len
    n_max = len(samples) - 1
    for i in range(out_len):
        pos = i * ratio
        idx = int(pos)
        frac = pos - idx
        if idx >= n_max:
            out[i] = samples[n_max]
        else:
            out[i] = samples[idx] * (1.0 - frac) + samples[idx + 1] * frac
    return out


def _trim_silence(
    samples: list[float],
    sr: int,
    *,
    threshold_db: float = -42.0,
    pad_ms: int = 80,
) -> tuple[list[float], int, int]:
    """Trim leading and trailing silence below threshold_db while preserving a natural pad."""
    if not samples:
        return [], 0, 0
    win = max(1, int(sr * 0.02))  # 20ms analysis window
    thresh = 10.0 ** (threshold_db / 20.0)
    first_idx = None
    last_idx = None

    for start in range(0, len(samples), win):
        end = min(len(samples), start + win)
        sum_sq = 0.0
        for s in samples[start:end]:
            sum_sq += s * s
        rms = math.sqrt(sum_sq / max(1, end - start))
        if rms >= thresh:
            if first_idx is None:
                first_idx = start
            last_idx = end

    if first_idx is None or last_idx is None:
        return samples, 0, 0

    pad = int(sr * (pad_ms / 1000.0))
    trim_start = max(0, first_idx - pad)
    trim_end = min(len(samples), last_idx + pad)
    return samples[trim_start:trim_end], trim_start, len(samples) - trim_end


def _normalize_loudness_and_fade(
    samples: list[float],
    sr: int,
    *,
    target_rms_db: float = -23.0,
    peak_ceiling: float = 0.92,
    fade_ms: float = 10.0,
) -> tuple[list[float], float, float]:
    """Normalize speech loudness cleanly with peak limiting and click-free fade edges."""
    if not samples:
        return [], -120.0, 0.0

    sum_sq = 0.0
    peak = 0.0
    for s in samples:
        sum_sq += s * s
        av = abs(s)
        if av > peak:
            peak = av
    rms = math.sqrt(sum_sq / max(1, len(samples)))
    rms_db = 20.0 * math.log10(max(rms, 1e-7))
    if rms_db < -50.0:
        raise ValueError(
            f"Reference recording appears silent or far too quiet ({rms_db:.1f} dBFS). "
            "Record clear speech at normal volume."
        )

    target_rms = 10.0 ** (target_rms_db / 20.0)
    gain = target_rms / max(rms, 1e-6)
    # Cap gain so quiet noise floors don't get boosted wildly
    gain = min(gain, 12.0)
    if peak * gain > peak_ceiling:
        gain = peak_ceiling / max(peak, 1e-6)

    out = [max(-peak_ceiling, min(peak_ceiling, s * gain)) for s in samples]

    fade_n = min(len(out) // 4, max(1, int(sr * (fade_ms / 1000.0))))
    for i in range(fade_n):
        w = i / float(fade_n)
        out[i] *= w
        out[-(i + 1)] *= w

    # Recompute final RMS & peak
    f_sq = 0.0
    f_peak = 0.0
    for s in out:
        f_sq += s * s
        av = abs(s)
        if av > f_peak:
            f_peak = av
    final_rms = math.sqrt(f_sq / max(1, len(out)))
    final_rms_db = 20.0 * math.log10(max(final_rms, 1e-7))
    return out, final_rms_db, f_peak


def _encode_mono_16bit_wav(samples: list[float], sample_rate: int) -> bytes:
    pcm = array.array("h", (max(-32767, min(32767, int(round(s * 32767.0)))) for s in samples))
    if sys.byteorder != "little":
        pcm.byteswap()
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(int(sample_rate))
        wf.writeframes(pcm.tobytes())
    return buf.getvalue()


def preprocess_reference_audio(
    audio_bytes: bytes,
    filename: str = "reference.wav",
    *,
    target_sr: int = CHATTERBOX_TURBO_SAMPLE_RATE_HZ,
    min_duration_sec: float = 5.0,
    silence_threshold_db: float = -42.0,
    target_rms_db: float = -23.0,
    ffmpeg_dir: Path | None = None,
) -> tuple[bytes, dict[str, Any]]:
    """Convert WAV/MP3/FLAC/M4A -> cleaned mono 24 kHz 16-bit PCM WAV with silence trim & loudness normalization."""
    mono, orig_sr, orig_ch, decoder = _decode_any_audio_to_mono_floats(
        audio_bytes, filename=filename, ffmpeg_dir=ffmpeg_dir
    )
    if not mono:
        raise ValueError("Reference audio contains no audio samples.")

    orig_duration_sec = len(mono) / float(orig_sr)
    if orig_duration_sec <= min_duration_sec:
        raise ValueError(
            f"Reference recording is {orig_duration_sec:.2f}s. {CHATTERBOX_TURBO_DISPLAY_NAME} requires > "
            f"{min_duration_sec:.1f}s (10-30s clean speech strongly recommended)."
        )

    resampled = _resample_linear(mono, orig_sr, target_sr)
    trimmed, trim_start_n, trim_end_n = _trim_silence(
        resampled, target_sr, threshold_db=silence_threshold_db, pad_ms=80
    )
    # Guard against over-trimming slightly short files
    if len(trimmed) / float(target_sr) <= min_duration_sec:
        # Check if raw audio was simply quiet around edges
        trimmed_dur = len(trimmed) / float(target_sr)
        raise ValueError(
            f"After trimming leading/trailing silence, usable speech is only {trimmed_dur:.2f}s. "
            f"{CHATTERBOX_TURBO_DISPLAY_NAME} requires > {min_duration_sec:.1f}s of active speech."
        )

    cleaned, final_rms_db, final_peak = _normalize_loudness_and_fade(
        trimmed, target_sr, target_rms_db=target_rms_db, peak_ceiling=0.92, fade_ms=10.0
    )
    wav_bytes = _encode_mono_16bit_wav(cleaned, target_sr)
    final_duration_sec = len(cleaned) / float(target_sr)

    warnings: list[str] = []
    quality_tier = "optimal"
    if final_duration_sec < 10.0:
        warnings.append(f"Duration is {final_duration_sec:.1f}s; 10-30s of clean speech yields richer cloning.")
        quality_tier = "good"
    elif final_duration_sec > 35.0:
        warnings.append(f"Duration is {final_duration_sec:.1f}s; Chatterbox-Turbo uses the cleanest 10-15s window.")
    if orig_sr < 16000:
        warnings.append(f"Original sample rate was {orig_sr} Hz; 24,000 Hz or 48,000 Hz recordings yield best clarity.")

    info: dict[str, Any] = {
        "valid": True,
        "durationSec": round(final_duration_sec, 2),
        "originalDurationSec": round(orig_duration_sec, 2),
        "sampleRate": int(target_sr),
        "originalSampleRate": int(orig_sr),
        "channels": 1,
        "originalChannels": int(orig_ch),
        "bitDepth": 16,
        "rmsDbfs": round(final_rms_db, 1),
        "peakNormalized": round(final_peak, 3),
        "clippingRatio": 0.0,
        "trimmedStartMs": int(round((trim_start_n / float(target_sr)) * 1000.0)),
        "trimmedEndMs": int(round((trim_end_n / float(target_sr)) * 1000.0)),
        "decoder": decoder,
        "preprocessed": True,
        "qualityTier": quality_tier,
        "recommendedWindow": "10-30 seconds clean speech",
        "warnings": warnings,
    }
    return wav_bytes, info


class BaseVoiceCloningBackend(abc.ABC):
    """Modular base interface for any offline neural voice-cloning engine."""

    backend_id: str
    display_name: str
    repo_id: str
    license_name: str
    folder_name: str

    @abc.abstractmethod
    def resolve_model_dir(self, paths: AppPaths) -> Path | None: ...

    @abc.abstractmethod
    def status(self, paths: AppPaths) -> dict[str, Any]: ...

    @abc.abstractmethod
    def synthesize(
        self,
        text: str,
        *,
        paths: AppPaths,
        reference_wav_path: Path | None,
        conds_path: Path | None,
        expressiveness: float,
        cpu_threads: int,
        min_free_vram_gb: float = DEFAULT_CUDA_MIN_FREE_VRAM_GB,
    ) -> tuple[list[float] | Any, int, dict[str, Any]]: ...


class ChatterboxTurboBackend(BaseVoiceCloningBackend):
    """Hardwired local Resemble AI Chatterbox-Turbo (350M) MIT-licensed cloning backend."""

    backend_id = "chatterbox_turbo"
    display_name = CHATTERBOX_TURBO_DISPLAY_NAME
    repo_id = CHATTERBOX_TURBO_REPO_ID
    license_name = "MIT"
    folder_name = CHATTERBOX_TURBO_FOLDER_NAME

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._model: Any = None
        self._loaded_dir: Path | None = None
        self._loaded_device: str | None = None
        self._last_device_info: dict[str, Any] = {}

    def resolve_model_dir(self, paths: AppPaths) -> Path | None:
        candidates = [
            paths.model_slot_dir("tts") / CHATTERBOX_TURBO_FOLDER_NAME,
            paths.root / "resources" / "models" / "tts" / CHATTERBOX_TURBO_FOLDER_NAME,
            paths.models_dir / CHATTERBOX_TURBO_FOLDER_NAME,
        ]
        for c in candidates:
            if c.is_dir() and (
                (c / "t3_turbo_v1.safetensors").is_file()
                or (c / "model.safetensors").is_file()
                or (c / "s3gen_meanflow.safetensors").is_file()
                or (c / "s3gen.safetensors").is_file()
            ):
                return c
        return None

    def missing_files(self, model_dir: Path | None) -> list[str]:
        if model_dir is None or not model_dir.is_dir():
            return list(CHATTERBOX_TURBO_REQUIRED_FILES)
        # Accept either split safetensors or bundled Hugging Face layout
        missing: list[str] = []
        for req in CHATTERBOX_TURBO_REQUIRED_FILES:
            if req == "t3_turbo_v1.safetensors" and (model_dir / "model.safetensors").is_file():
                continue
            if not (model_dir / req).is_file():
                missing.append(req)
        return missing

    def status(self, paths: AppPaths) -> dict[str, Any]:
        model_dir = self.resolve_model_dir(paths)
        missing = self.missing_files(model_dir)
        dev_guard = select_inference_device(DEFAULT_CUDA_MIN_FREE_VRAM_GB)
        return {
            "id": self.backend_id,
            "displayName": self.display_name,
            "installed": bool(model_dir is not None and not missing),
            "loadedInMemory": self._model is not None,
            "activeDevice": self._loaded_device or dev_guard["device"],
            "deviceGuard": self._last_device_info or dev_guard,
            "modelDir": str(model_dir) if model_dir else str(paths.model_slot_dir("tts") / CHATTERBOX_TURBO_FOLDER_NAME),
            "missingFiles": missing,
            "repoId": self.repo_id,
            "className": "ChatterboxTurboTTS",
            "parameters": "350M",
            "license": self.license_name,
            "supportedFormats": list(SUPPORTED_REFERENCE_EXTENSIONS),
            "nativeParalinguisticTags": [f"[{t}]" for t in CHATTERBOX_TURBO_NATIVE_TAGS],
        }

    def _configure_cpu_threads(self, cpu_threads: int) -> int:
        threads = int(cpu_threads) if cpu_threads in (4, 6, 8) else 6
        os.environ["OMP_NUM_THREADS"] = str(threads)
        os.environ["MKL_NUM_THREADS"] = str(threads)
        try:
            import torch  # type: ignore

            torch.set_num_threads(threads)
        except Exception:
            pass
        return threads

    def _clear_cuda_cache(self) -> None:
        try:
            import torch  # type: ignore

            if torch.cuda.is_available():
                torch.cuda.empty_cache()
        except Exception:
            pass

    def _load_model(
        self,
        paths: AppPaths,
        *,
        device: str,
        cpu_threads: int,
    ) -> tuple[Any, Path, str]:
        with self._lock:
            model_dir = self.resolve_model_dir(paths)
            if model_dir is None:
                raise FileNotFoundError(
                    f"{CHATTERBOX_TURBO_DISPLAY_NAME} model files were not found under "
                    f"{paths.model_slot_dir('tts') / CHATTERBOX_TURBO_FOLDER_NAME}. "
                    "Run SETUP.bat to download ResembleAI/chatterbox-turbo onto D:\\."
                )

            if (
                self._model is not None
                and self._loaded_dir == model_dir
                and self._loaded_device == device
            ):
                return self._model, model_dir, device

            self._configure_cpu_threads(cpu_threads)
            from chatterbox.tts_turbo import ChatterboxTurboTTS  # type: ignore

            # Hardwired Resemble AI Chatterbox-Turbo (350M) single-step distilled model
            model = ChatterboxTurboTTS.from_local(str(model_dir), device=device)
            self._model = model
            self._loaded_dir = model_dir
            self._loaded_device = device
            return model, model_dir, device

    def _unload_model(self) -> None:
        with self._lock:
            self._model = None
            self._loaded_dir = None
            self._loaded_device = None
            self._clear_cuda_cache()

    def _prepare_or_load_conditionals(
        self,
        model: Any,
        *,
        model_dir: Path,
        device: str,
        reference_wav_path: Path | None,
        conds_path: Path | None,
    ) -> tuple[bool, Path | None]:
        """Load cached `conds.pt` speaker conditioning or compute & cache it from cleaned reference WAV."""
        from chatterbox.tts_turbo import Conditionals  # type: ignore

        if reference_wav_path is not None:
            target_conds = conds_path or (reference_wav_path.parent / "conds.pt")
            if target_conds.is_file():
                model.conds = Conditionals.load(str(target_conds), map_location=device).to(device)
                return True, target_conds
            if not reference_wav_path.is_file():
                raise FileNotFoundError(f"Reference WAV missing at '{reference_wav_path}'.")
            model.prepare_conditionals(str(reference_wav_path), norm_loudness=True)
            if getattr(model, "conds", None) is not None:
                target_conds.parent.mkdir(parents=True, exist_ok=True)
                model.conds.save(target_conds)
            return False, target_conds

        # Built-in Chatterbox-Turbo studio default conditioning
        builtin_conds = model_dir / "conds.pt"
        if getattr(model, "conds", None) is None and builtin_conds.is_file():
            model.conds = Conditionals.load(str(builtin_conds), map_location=device).to(device)
            return True, builtin_conds
        return False, builtin_conds if builtin_conds.is_file() else None

    def synthesize(
        self,
        text: str,
        *,
        paths: AppPaths,
        reference_wav_path: Path | None = None,
        conds_path: Path | None = None,
        expressiveness: float = 0.8,
        cpu_threads: int = 6,
        min_free_vram_gb: float = DEFAULT_CUDA_MIN_FREE_VRAM_GB,
    ) -> tuple[Any, int, dict[str, Any]]:
        """Synthesize speech with automatic CUDA (>=2.5 GB VRAM) -> CPU RAM fallback."""
        dev_info = select_inference_device(min_free_vram_gb=min_free_vram_gb)
        chosen_device = dev_info["device"]
        fallback_used = False
        fallback_reason: str | None = None
        temp_val = max(0.4, min(1.2, float(expressiveness or 0.8)))

        def _run_on_device(dev: str) -> tuple[Any, int, dict[str, Any]]:
            model, model_dir, active_dev = self._load_model(paths, device=dev, cpu_threads=cpu_threads)
            conds_hit, resolved_conds = self._prepare_or_load_conditionals(
                model,
                model_dir=model_dir,
                device=active_dev,
                reference_wav_path=reference_wav_path,
                conds_path=conds_path,
            )
            t0 = time.perf_counter()
            wav_tensor = model.generate(
                text,
                audio_prompt_path=None,
                temperature=temp_val,
                top_p=0.95,
                top_k=1000,
                repetition_penalty=1.2,
                norm_loudness=True,
            )
            elapsed = time.perf_counter() - t0
            arr = wav_tensor.squeeze(0).detach().cpu().numpy()
            sr = int(getattr(model, "sr", CHATTERBOX_TURBO_SAMPLE_RATE_HZ))
            return arr, sr, {
                "engine": self.backend_id,
                "engineDisplayName": self.display_name,
                "deviceUsed": active_dev,
                "cudaFallbackToCpu": fallback_used,
                "fallbackReason": fallback_reason,
                "condsCacheHit": conds_hit,
                "condsPath": str(resolved_conds) if resolved_conds else None,
                "processingSec": round(elapsed, 4),
                "cpuThreads": cpu_threads,
                "temperature": temp_val,
            }

        try:
            arr, sr, meta = _run_on_device(chosen_device)
            self._last_device_info = {**dev_info, "deviceUsed": chosen_device, "cudaFallbackToCpu": False}
            return arr, sr, meta
        except Exception as exc:
            if chosen_device == "cuda" and is_cuda_oom_error(exc):
                fallback_used = True
                fallback_reason = f"CUDA OOM caught ({str(exc)[:140]}); switched cleanly to CPU RAM."
                self._unload_model()
                arr, sr, meta = _run_on_device("cpu")
                meta["cudaFallbackToCpu"] = True
                meta["fallbackReason"] = fallback_reason
                self._last_device_info = {
                    **dev_info,
                    "device": "cpu",
                    "deviceUsed": "cpu",
                    "cudaFallbackToCpu": True,
                    "fallbackReason": fallback_reason,
                }
                return arr, sr, meta
            raise


class VoiceCloningEngine:
    """Modular registry coordinating Chatterbox-Turbo (350M) and future local cloning models."""

    def __init__(self, paths: AppPaths) -> None:
        self.paths = paths
        apply_process_cache_env(paths)
        self._backends: dict[str, BaseVoiceCloningBackend] = {}
        self.primary_backend = ChatterboxTurboBackend()
        self.register_backend(self.primary_backend)

    def register_backend(self, backend: BaseVoiceCloningBackend) -> None:
        self._backends[backend.backend_id] = backend

    def get_backend(self, backend_id: str | None = None) -> BaseVoiceCloningBackend:
        clean = str(backend_id or "").strip().lower()
        if clean in self._backends:
            return self._backends[clean]
        # Any legacy alias or empty value routes cleanly to primary Chatterbox-Turbo (350M)
        return self.primary_backend

    def discover_extra_model_slots(self) -> list[dict[str, Any]]:
        """Auto-discover any future voice cloning models dropped into D:\\SongwriterAI\\models\\tts\\."""
        tts_dir = self.paths.model_slot_dir("tts")
        extras: list[dict[str, Any]] = []
        if not tts_dir.is_dir():
            return extras
        known = {CHATTERBOX_TURBO_FOLDER_NAME, "kokoro-82m"}
        for entry in sorted(tts_dir.iterdir(), key=lambda p: p.name.lower()):
            if not entry.is_dir() or entry.name.startswith(".") or entry.name.lower() in known:
                continue
            manifest_file = entry / "cloning_model.json"
            display = entry.name
            if manifest_file.is_file():
                try:
                    data = json.loads(manifest_file.read_text(encoding="utf-8"))
                    if isinstance(data, dict) and data.get("displayName"):
                        display = str(data["displayName"])
                except Exception:
                    pass
            extras.append({
                "id": re.sub(r"[^a-z0-9_]+", "_", entry.name.lower()).strip("_"),
                "folder": entry.name,
                "displayName": display,
                "path": str(entry),
                "registered": False,
            })
        return extras

    def get_status(self) -> dict[str, Any]:
        primary = self.primary_backend.status(self.paths)
        primary["discoveredFutureSlots"] = self.discover_extra_model_slots()
        return primary

    def synthesize(
        self,
        text: str,
        *,
        reference_wav_path: Path | None = None,
        conds_path: Path | None = None,
        backend_id: str | None = None,
        expressiveness: float = 0.8,
        cpu_threads: int = 6,
        min_free_vram_gb: float = DEFAULT_CUDA_MIN_FREE_VRAM_GB,
    ) -> tuple[Any, int, dict[str, Any]]:
        backend = self.get_backend(backend_id)
        return backend.synthesize(
            text,
            paths=self.paths,
            reference_wav_path=reference_wav_path,
            conds_path=conds_path,
            expressiveness=expressiveness,
            cpu_threads=cpu_threads,
            min_free_vram_gb=min_free_vram_gb,
        )
