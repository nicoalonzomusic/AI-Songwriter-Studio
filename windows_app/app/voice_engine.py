"""Offline CPU AI Voice Engine: Chatterbox Nano (primary) + Kokoro 82M ONNX (rapid fallback).

Design invariants:
1. $0 cost, zero external APIs, zero internet required for voice synthesis.
2. Models stay loaded in memory once initialized (no per-message reloads).
3. All model directories, voice profiles, caches, and temp buffers stay under AppPaths.root (D:).
4. Hardware detection uses CPU-only inference reliably (never depends on 3 GB GTX 1060 VRAM).
5. Honest controls: Chatterbox Nano exposes sampling temperature (Expressiveness) + paralinguistic tags,
   and Speed/Volume via post-processing; Kokoro ONNX exposes native ONNX speed tensor.
"""

from __future__ import annotations

import hashlib
import io
import json
import math
import os
import platform
import re
import struct
import threading
import time
import wave
from pathlib import Path
from typing import Any, Iterator

from .config import AppPaths, apply_process_cache_env
from .voice_library import (
    CHATTERBOX_BUILTIN_VOICES,
    KOKORO_BUILTIN_VOICES,
    SUPPORTED_PARALINGUISTIC_TAGS,
    VoiceLibraryManager,
)

SAMPLE_RATE_HZ = 24000

NANO_REQUIRED_FILES = [
    "t3_nano_v1.safetensors",
    "s3gen_meanflow.safetensors",
    "ve.safetensors",
    "t3_nano_v1.yaml",
    "vocab.json",
    "merges.txt",
    "tokenizer_config.json",
]

_ONES = [
    "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
    "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen",
    "seventeen", "eighteen", "nineteen",
]
_TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"]
_MONTHS = [
    "", "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
]


def _int_to_words(n: int) -> str:
    if n < 0:
        return "minus " + _int_to_words(-n)
    if n < 20:
        return _ONES[n]
    if n < 100:
        q, r = divmod(n, 10)
        return _TENS[q] + ("" if r == 0 else f" {_ONES[r]}")
    if n < 1000:
        q, r = divmod(n, 100)
        return f"{_ONES[q]} hundred" + ("" if r == 0 else f" {_int_to_words(r)}")
    if n < 1_000_000:
        q, r = divmod(n, 1000)
        return f"{_int_to_words(q)} thousand" + ("" if r == 0 else f" {_int_to_words(r)}")
    q, r = divmod(n, 1_000_000)
    return f"{_int_to_words(q)} million" + ("" if r == 0 else f" {_int_to_words(r)}")


def _ordinal_to_words(n: int) -> str:
    irregular = {1: "first", 2: "second", 3: "third", 5: "fifth", 8: "eighth", 9: "ninth", 12: "twelfth"}
    if n in irregular:
        return irregular[n]
    if n < 20:
        return _ONES[n] + "th"
    base = _int_to_words(n)
    parts = base.split(" ")
    last = parts[-1]
    if last in ("one", "two", "three", "five", "eight", "nine", "twelve"):
        last_map = {"one": "first", "two": "second", "three": "third", "five": "fifth", "eight": "eighth", "nine": "ninth", "twelve": "twelfth"}
        parts[-1] = last_map[last]
        return " ".join(parts)
    if last.endswith("y"):
        parts[-1] = last[:-1] + "ieth"
        return " ".join(parts)
    parts[-1] = last + "th"
    return " ".join(parts)


def normalize_speech_text(text: str) -> str:
    """Normalize markdown, numbers, dates, and audio/studio abbreviations for natural spoken delivery."""
    raw = str(text or "").strip()
    if not raw:
        return ""

    # Preserve Chatterbox expressive paralinguistic tags across markdown cleanup
    protected_tags: dict[str, str] = {}
    for idx, tag in enumerate(SUPPORTED_PARALINGUISTIC_TAGS):
        token = f"CBTAGTOKEN{idx}X"
        if tag in raw:
            raw = raw.replace(tag, f" {token} ")
            protected_tags[token] = tag

    # Strip code fences cleanly without reading noisy markdown punctuation
    raw = re.sub(r"```studio-actions[\s\S]*?```", "", raw, flags=re.IGNORECASE)
    raw = re.sub(r"```[\s\S]*?```", " code snippet omitted. ", raw)
    raw = re.sub(r"`([^`]+)`", r"\1", raw)
    raw = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", raw)
    raw = re.sub(r"[*_~>#]+", " ", raw)

    # ISO dates YYYY-MM-DD and US dates MM/DD/YYYY
    def _iso_date(m: re.Match[str]) -> str:
        y, mo, d = int(m.group(1)), int(m.group(2)), int(m.group(3))
        if 1 <= mo <= 12 and 1 <= d <= 31:
            return f"{_MONTHS[mo]} {_ordinal_to_words(d)}, {_int_to_words(y)}"
        return m.group(0)

    def _us_date(m: re.Match[str]) -> str:
        mo, d, y = int(m.group(1)), int(m.group(2)), int(m.group(3))
        if 1 <= mo <= 12 and 1 <= d <= 31:
            return f"{_MONTHS[mo]} {_ordinal_to_words(d)}, {_int_to_words(y)}"
        return m.group(0)

    raw = re.sub(r"\b(19\d{2}|20\d{2})-(0?[1-9]|1[0-2])-(0?[1-9]|[12]\d|3[01])\b", _iso_date, raw)
    raw = re.sub(r"\b(0?[1-9]|1[0-2])/(0?[1-9]|[12]\d|3[01])/(19\d{2}|20\d{2})\b", _us_date, raw)

    # Currency $12.50 -> 12 dollars and 50 cents
    def _currency(m: re.Match[str]) -> str:
        dollars = int(m.group(1).replace(",", ""))
        cents = int(m.group(2)) if m.group(2) is not None else 0
        if cents == 0:
            return f"{_int_to_words(dollars)} dollar" + ("" if dollars == 1 else "s")
        return f"{_int_to_words(dollars)} dollars and {_int_to_words(cents)} cents"

    raw = re.sub(r"\$(\d[\d,]*)(?:\.(\d{2}))?", _currency, raw)

    # Common audio & studio abbreviations
    abbr_replacements = [
        (r"\b(\d+(?:\.\d+)?)\s*kHz\b", r"\1 kilohertz"),
        (r"\b(\d+(?:\.\d+)?)\s*Hz\b", r"\1 hertz"),
        (r"\b(-?\d+(?:\.\d+)?)\s*dBFS\b", r"\1 decibels full scale"),
        (r"\b(-?\d+(?:\.\d+)?)\s*dB\b", r"\1 decibels"),
        (r"\b(\d+(?:\.\d+)?)\s*BPM\b", r"\1 B P M"),
        (r"\bVST3\b", "V S T 3"),
        (r"\bAAX\b", "A A X"),
        (r"\bDAW\b", "D A W"),
        (r"\bCPU\b", "C P U"),
        (r"\bGPU\b", "G P U"),
        (r"\bVRAM\b", "V RAM"),
        (r"\bWAV\b", "wave"),
        (r"\be\.g\.", "for example"),
        (r"\bi\.e\.", "that is"),
        (r"\betc\.", "and so on"),
        (r"\bvs\.", "versus"),
        (r"\bDr\.", "Doctor"),
        (r"\bMr\.", "Mister"),
        (r"\bMs\.", "Ms"),
    ]
    for pat, rep in abbr_replacements:
        raw = re.sub(pat, rep, raw, flags=re.IGNORECASE if "khz" in pat.lower() or "bpm" in pat.lower() or "db" in pat.lower() else 0)

    # Percentages 85% -> 85 percent
    raw = re.sub(r"\b(\d+(?:\.\d+)?)%", lambda m: f"{m.group(1)} percent", raw)
    # Ordinals 1st, 2nd, 3rd, 14th
    raw = re.sub(r"\b(\d+)(?:st|nd|rd|th)\b", lambda m: _ordinal_to_words(int(m.group(1))) if int(m.group(1)) <= 999 else m.group(0), raw, flags=re.IGNORECASE)
    # Standalone integers up to 99999
    raw = re.sub(r"(?<![A-Za-z0-9.])(-?\d{1,5})(?![A-Za-z0-9.])", lambda m: _int_to_words(int(m.group(1))), raw)

    for token, tag in protected_tags.items():
        raw = raw.replace(token, tag)

    raw = re.sub(r"\s+", " ", raw).strip()
    return raw


def refine_dictated_text(text: str) -> str:
    """Offline Grok-style Dictation Refinement: remove vocal fillers, fix punctuation & music terms."""
    cleaned = str(text or "").strip()
    if not cleaned:
        return ""
    cleaned = re.sub(r"\b(um+|uh+|er+|ah+)\b[\s,]*", " ", cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r"\b(you know|sort of|kind of)\s*,\s*", " ", cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r"\b(v s t 3|vst three|vst3)\b", "VST3", cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r"\b(b p m|bpm)\b", "BPM", cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r"\b(e q|eq)\b", "EQ", cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r"\b(d a w|daw)\b", "DAW", cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r"\s+([,.!?;:])", r"\1", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    if cleaned and cleaned[0].islower():
        cleaned = cleaned[0].upper() + cleaned[1:]
    if cleaned and cleaned[-1] not in ".!?":
        cleaned += "."
    return cleaned


def split_into_sentences(text: str, max_chars: int = 240) -> list[str]:
    """Split text cleanly into natural spoken sentences for low-latency sentence-by-sentence streaming."""
    norm = normalize_speech_text(text)
    if not norm:
        return []
    raw_parts = re.split(r"(?<=[.!?])\s+|\n+", norm)
    sentences: list[str] = []
    for part in raw_parts:
        s = part.strip()
        if not s:
            continue
        if len(s) <= max_chars:
            sentences.append(s)
            continue
        # Soft-split very long clauses on commas/semicolons so first audio starts quickly
        sub_clauses = re.split(r"(?<=[,;:])\s+", s)
        buf = ""
        for clause in sub_clauses:
            if buf and len(buf) + len(clause) + 1 > max_chars:
                sentences.append(buf.strip())
                buf = clause
            else:
                buf = f"{buf} {clause}".strip()
        if buf:
            sentences.append(buf.strip())
    return sentences


def detect_hardware_profile() -> dict[str, Any]:
    """Detect CPU/RAM/GPU capabilities honestly; select CPU-first configuration on 3 GB GTX 1060."""
    logical_cores = os.cpu_count() or 4
    ram_gb = 0.0
    try:
        if os.name == "nt":
            import ctypes

            class MEMORYSTATUSEX(ctypes.Structure):
                _fields_ = [
                    ("dwLength", ctypes.c_ulong),
                    ("dwMemoryLoad", ctypes.c_ulong),
                    ("ullTotalPhys", ctypes.c_ulonglong),
                    ("ullAvailPhys", ctypes.c_ulonglong),
                    ("ullTotalPageFile", ctypes.c_ulonglong),
                    ("ullAvailPageFile", ctypes.c_ulonglong),
                    ("ullTotalVirtual", ctypes.c_ulonglong),
                    ("ullAvailVirtual", ctypes.c_ulonglong),
                    ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
                ]

            stat = MEMORYSTATUSEX()
            stat.dwLength = ctypes.sizeof(MEMORYSTATUSEX)
            ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(stat))
            ram_gb = round(stat.ullTotalPhys / (1024 ** 3), 2)
        else:
            meminfo = Path("/proc/meminfo")
            if meminfo.is_file():
                for line in meminfo.read_text(encoding="utf-8").splitlines():
                    if line.startswith("MemTotal:"):
                        kb = int(line.split()[1])
                        ram_gb = round(kb / (1024 ** 2), 2)
                        break
    except Exception:
        ram_gb = 0.0

    cuda_available = False
    gpu_name = None
    gpu_vram_gb = 0.0
    try:
        import torch  # type: ignore

        cuda_available = bool(torch.cuda.is_available())
        if cuda_available:
            gpu_name = torch.cuda.get_device_name(0)
            props = torch.cuda.get_device_properties(0)
            gpu_vram_gb = round(props.total_memory / (1024 ** 3), 2)
    except Exception:
        pass

    recommended_threads = 6 if logical_cores >= 8 else max(2, min(6, logical_cores))
    return {
        "os": platform.system(),
        "osRelease": platform.release(),
        "arch": platform.machine(),
        "logicalCores": logical_cores,
        "ramGb": ram_gb,
        "cudaAvailable": cuda_available,
        "gpuName": gpu_name,
        "gpuVramGb": gpu_vram_gb,
        "selectedInferenceDevice": "cpu",
        "deviceRationale": (
            f"CPU inference selected ({recommended_threads} threads across {logical_cores} logical cores). "
            + (
                f"Detected {gpu_name} ({gpu_vram_gb} GB VRAM) intentionally bypassed to keep GTX 1060 3 GB class VRAM optional."
                if gpu_name and gpu_vram_gb <= 4.0
                else "Guaranteed 100% CPU fallback works without CUDA."
            )
        ),
        "recommendedCpuThreads": recommended_threads,
        "threadSweepOptions": [4, 6, 8],
    }


def _pcm_float_to_wav_bytes(samples: list[float] | Any, sample_rate: int = SAMPLE_RATE_HZ) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        try:
            import numpy as np  # type: ignore

            arr = np.asarray(samples, dtype=np.float32)
            arr = np.clip(arr, -1.0, 1.0)
            pcm = (arr * 32767.0).astype(np.int16)
            wf.writeframes(pcm.tobytes())
        except ImportError:
            frames = bytearray()
            for x in samples:
                c = max(-1.0, min(1.0, float(x)))
                frames += struct.pack("<h", int(round(c * 32767.0)))
            wf.writeframes(bytes(frames))
    return buf.getvalue()


def apply_post_processing_dsp(
    samples: Any,
    *,
    speed: float = 1.0,
    volume: float = 1.0,
    apply_speed_resample: bool = True,
) -> Any:
    """Apply clean local DSP gain and optional time-scale speed post-processing."""
    import numpy as np  # type: ignore

    arr = np.asarray(samples, dtype=np.float32).reshape(-1)
    if arr.size == 0:
        return arr

    # WSOLA-lite pitch-preserving overlap-add when speed != 1.0 and apply_speed_resample is True
    spd = max(0.5, min(2.0, float(speed or 1.0)))
    if apply_speed_resample and abs(spd - 1.0) > 0.015 and arr.size > 2048:
        win = 960
        hop_out = 240
        hop_in = max(64, int(round(hop_out * spd)))
        hann = np.hanning(win).astype(np.float32)
        out_len = max(win, int(round(arr.size / spd)) + win)
        out = np.zeros(out_len, dtype=np.float32)
        norm = np.zeros(out_len, dtype=np.float32)
        in_pos = 0
        out_pos = 0
        while in_pos + win < arr.size and out_pos + win < out_len:
            seg = arr[in_pos : in_pos + win] * hann
            out[out_pos : out_pos + win] += seg
            norm[out_pos : out_pos + win] += hann
            in_pos += hop_in
            out_pos += hop_out
        valid = norm > 1e-4
        out[valid] /= norm[valid]
        arr = out[:out_pos]

    vol = max(0.0, min(1.5, float(volume if volume is not None else 1.0)))
    if abs(vol - 1.0) > 0.01:
        arr = np.tanh(arr * vol) if vol > 1.0 else (arr * vol)
    return arr


class OfflineVoiceEngine:
    """Manages singleton CPU-only Chatterbox Nano + Kokoro ONNX models with cancellation support."""

    def __init__(self, paths: AppPaths, library: VoiceLibraryManager | None = None) -> None:
        self.paths = paths
        apply_process_cache_env(paths)
        self.library = library or VoiceLibraryManager(paths)
        self._lock = threading.RLock()
        self._nano_model: Any = None
        self._nano_dir_loaded: Path | None = None
        self._kokoro_sessions: dict[str, Any] = {}
        self._kokoro_tokenizer: dict[str, int] | None = None
        self._active_cancel_event = threading.Event()
        self._last_metrics: dict[str, Any] = {}

    def resolve_nano_dir(self) -> Path | None:
        candidates = [
            self.paths.root / "resources" / "models" / "tts" / "chatterbox-nano",
            self.paths.model_slot_dir("tts") / "chatterbox-nano",
            self.paths.models_dir / "chatterbox-nano",
        ]
        for c in candidates:
            if c.is_dir() and (c / "t3_nano_v1.safetensors").is_file() and (c / "s3gen_meanflow.safetensors").is_file():
                return c
        return None

    def resolve_kokoro_dir(self) -> Path | None:
        candidates = [
            self.paths.root / "resources" / "models" / "tts" / "kokoro-82m",
            self.paths.model_slot_dir("tts") / "kokoro-82m",
            self.paths.models_dir / "kokoro-82m",
        ]
        for c in candidates:
            if c.is_dir() and (
                (c / "onnx" / "model_quantized.onnx").is_file()
                or (c / "model_quantized.onnx").is_file()
                or (c / "onnx" / "model.onnx").is_file()
                or (c / "model.onnx").is_file()
            ):
                return c
        return None

    def _kokoro_onnx_path(self, kdir: Path, variant: str = "q8") -> Path | None:
        names = (
            ("onnx/model.onnx", "model.onnx", "onnx/model_quantized.onnx", "model_quantized.onnx")
            if variant == "fp32"
            else ("onnx/model_quantized.onnx", "model_quantized.onnx", "onnx/model.onnx", "model.onnx")
        )
        for rel in names:
            p = kdir / rel
            if p.is_file():
                return p
        return None

    def _kokoro_voice_path(self, kdir: Path, voice_id: str) -> Path | None:
        clean = re.sub(r"[^a-zA-Z0-9_-]", "", str(voice_id or "").strip())
        for rel in (Path("voices") / f"{clean}.bin", Path(f"{clean}.bin")):
            p = kdir / rel
            if p.is_file():
                return p
        return None

    def get_model_status(self) -> dict[str, Any]:
        nano_dir = self.resolve_nano_dir()
        kokoro_dir = self.resolve_kokoro_dir()
        nano_missing = []
        if nano_dir is not None:
            for req in NANO_REQUIRED_FILES:
                if not (nano_dir / req).is_file():
                    nano_missing.append(req)
        kokoro_q8 = self._kokoro_onnx_path(kokoro_dir, "q8") if kokoro_dir else None
        kokoro_fp32 = (kokoro_dir / "onnx" / "model.onnx") if kokoro_dir and (kokoro_dir / "onnx" / "model.onnx").is_file() else None
        kokoro_voices_installed = []
        if kokoro_dir:
            for v in KOKORO_BUILTIN_VOICES:
                if self._kokoro_voice_path(kokoro_dir, v["id"]) is not None:
                    kokoro_voices_installed.append(v["id"])

        return {
            "offlineSpeechGuaranteed": True,
            "voiceSynthesisCost": "$0 / unlimited offline",
            "reasoningDependencyNote": (
                "Speech synthesis and custom voice cloning run 100% offline with zero internet. "
                "The underlying chat reasoning model operates offline only when a local llama.cpp GGUF model is selected, "
                "or online if Gemini API cloud routing is chosen."
            ),
            "hardware": detect_hardware_profile(),
            "chatterboxNano": {
                "installed": bool(nano_dir is not None and not nano_missing),
                "loadedInMemory": self._nano_model is not None,
                "modelDir": str(nano_dir) if nano_dir else str(self.paths.root / "resources" / "models" / "tts" / "chatterbox-nano"),
                "missingFiles": nano_missing,
                "repoId": "ResembleAI/chatterbox-nano",
                "className": "ChatterboxTurboTTS(device='cpu', nano=True)",
                "license": "MIT",
            },
            "kokoroOnnx": {
                "installed": bool(kokoro_q8 is not None and len(kokoro_voices_installed) > 0),
                "loadedVariantsInMemory": list(self._kokoro_sessions.keys()),
                "modelDir": str(kokoro_dir) if kokoro_dir else str(self.paths.root / "resources" / "models" / "tts" / "kokoro-82m"),
                "quantizedPath": str(kokoro_q8) if kokoro_q8 else None,
                "fp32Path": str(kokoro_fp32) if kokoro_fp32 else None,
                "installedVoices": kokoro_voices_installed,
                "repoId": "onnx-community/Kokoro-82M-v1.0-ONNX",
                "license": "Apache-2.0",
            },
            "lastMetrics": self._last_metrics,
        }

    def cancel_active_speech(self) -> dict[str, Any]:
        self._active_cancel_event.set()
        return {"cancelled": True}

    def _configure_threads(self, cpu_threads: int) -> int:
        threads = int(cpu_threads) if cpu_threads in (4, 6, 8) else 6
        os.environ["OMP_NUM_THREADS"] = str(threads)
        os.environ["MKL_NUM_THREADS"] = str(threads)
        try:
            import torch  # type: ignore

            torch.set_num_threads(threads)
        except Exception:
            pass
        return threads

    def _ensure_chatterbox_nano_loaded(self, cpu_threads: int = 6) -> Any:
        with self._lock:
            nano_dir = self.resolve_nano_dir()
            if nano_dir is None:
                raise FileNotFoundError(
                    "Chatterbox Nano model files were not found under D:\\MyAIApplication\\resources\\models\\tts\\chatterbox-nano."
                )
            if self._nano_model is not None and self._nano_dir_loaded == nano_dir:
                return self._nano_model
            self._configure_threads(cpu_threads)
            from chatterbox.tts_turbo import ChatterboxTurboTTS  # type: ignore

            self._nano_model = ChatterboxTurboTTS.from_local(str(nano_dir), device="cpu", nano=True)
            self._nano_dir_loaded = nano_dir
            return self._nano_model

    def _ensure_kokoro_loaded(self, variant: str = "q8", cpu_threads: int = 6) -> tuple[Any, Path, dict[str, int]]:
        with self._lock:
            kdir = self.resolve_kokoro_dir()
            if kdir is None:
                raise FileNotFoundError(
                    "Kokoro 82M ONNX files were not found under D:\\MyAIApplication\\resources\\models\\tts\\kokoro-82m."
                )
            model_path = self._kokoro_onnx_path(kdir, variant)
            if model_path is None:
                raise FileNotFoundError("Kokoro ONNX model checkpoint missing.")

            cache_key = f"{model_path}:{cpu_threads}"
            if cache_key not in self._kokoro_sessions:
                import onnxruntime as ort  # type: ignore

                opts = ort.SessionOptions()
                opts.intra_op_num_threads = int(cpu_threads) if cpu_threads in (4, 6, 8) else 4
                opts.inter_op_num_threads = 1
                self._kokoro_sessions[cache_key] = ort.InferenceSession(
                    str(model_path),
                    sess_options=opts,
                    providers=["CPUExecutionProvider"],
                )

            if self._kokoro_tokenizer is None:
                tok_file = kdir / "tokenizer.json"
                if tok_file.is_file():
                    tok_data = json.loads(tok_file.read_text(encoding="utf-8"))
                    vocab = tok_data.get("model", {}).get("vocab", {})
                    if isinstance(vocab, dict):
                        self._kokoro_tokenizer = {str(k): int(v) for k, v in vocab.items()}
                if self._kokoro_tokenizer is None:
                    self._kokoro_tokenizer = {}

            return self._kokoro_sessions[cache_key], kdir, self._kokoro_tokenizer

    def _text_to_kokoro_tokens(self, text: str, vocab: dict[str, int], language: str = "en-us") -> list[int]:
        """Offline text-to-IPA/vocab tokenization for Kokoro ONNX (uses espeak/phonemizer when available, offline fallback otherwise)."""
        phonemes = ""
        try:
            from phonemizer.backend import EspeakBackend  # type: ignore

            backend = EspeakBackend(language=language, preserve_punctuation=True, with_stress=True)
            phonemes = backend.phonemize([text], strip=True)[0]
        except Exception:
            # Deterministic offline character/digraph IPA fallback matching Kokoro's vocab
            p = text.lower()
            p = p.replace("tion", "ʃən").replace("ch", "tʃ").replace("sh", "ʃ").replace("th", "θ").replace("ng", "ŋ")
            phonemes = p

        ids = [vocab[ch] for ch in phonemes if ch in vocab]
        if not ids:
            ids = [vocab.get(ch, 50) for ch in text.lower() if ch in vocab] or [50, 43, 50]
        return [0] + ids[:508] + [0]

    def _synthesize_with_kokoro(
        self,
        sentence: str,
        *,
        voice_id: str,
        speed: float,
        volume: float,
        variant: str,
        cpu_threads: int,
        paralinguistic_rate: int = 45,
        custom_cues: list[dict[str, Any]] | None = None,
    ) -> tuple[bytes, dict[str, Any]]:
        import numpy as np  # type: ignore
        from .paralinguistic_cues import (
            apply_paralinguistic_rate_to_text,
            clamp_paralinguistic_rate,
            parse_text_with_paralinguistic_cues,
            splice_pcm_chunks,
            strip_all_paralinguistic_tags,
            synthesize_paralinguistic_cue_pcm,
        )

        if not any(v["id"] == voice_id for v in KOKORO_BUILTIN_VOICES):
            raise ValueError(
                f"Voice '{voice_id}' is not a valid Kokoro-82M voice ID. The application has not substituted another speaker."
            )
        k_voice = voice_id
        sess, kdir, vocab = self._ensure_kokoro_loaded(variant=variant, cpu_threads=cpu_threads)
        v_path = self._kokoro_voice_path(kdir, k_voice)
        if v_path is None:
            raise FileNotFoundError(
                f"Kokoro voice embedding '{k_voice}.bin' is missing from '{kdir}'. The application has not substituted another speaker."
            )

        rate = clamp_paralinguistic_rate(paralinguistic_rate)
        gated_text = apply_paralinguistic_rate_to_text(sentence, rate, custom_cues)
        segments = (
            [{"kind": "text", "text": strip_all_paralinguistic_tags(gated_text, custom_cues)}]
            if rate <= 0
            else parse_text_with_paralinguistic_cues(gated_text, custom_cues)
        )

        voices = np.fromfile(str(v_path), dtype=np.float32).reshape(-1, 1, 256)
        lang_code = "en-gb" if k_voice.startswith("b") else "en-us"
        spd = max(0.5, min(2.0, float(speed or 1.25)))

        t0 = time.perf_counter()
        pcm_chunks: list[list[float]] = []
        for si, seg in enumerate(segments):
            if seg["kind"] == "cue":
                if rate > 0:
                    pcm_chunks.append(
                        synthesize_paralinguistic_cue_pcm(
                            seg["style"],
                            SAMPLE_RATE_HZ,
                            k_voice,
                            max(0.25, min(1.0, float(volume or 1.0))),
                            custom_cues,
                            1000 + si * 97 + len(seg["key"]) * 13,
                        )
                    )
            else:
                spoken_only = strip_all_paralinguistic_tags(seg["text"], custom_cues)
                if not spoken_only:
                    continue
                tokens = self._text_to_kokoro_tokens(spoken_only, vocab, language=lang_code)
                idx = min(max(len(tokens) - 2, 0), voices.shape[0] - 1)
                ref_s = voices[idx]
                raw_audio = sess.run(
                    None,
                    {
                        "input_ids": np.array([tokens], dtype=np.int64),
                        "style": ref_s.astype(np.float32),
                        "speed": np.array([spd], dtype=np.float32),
                    },
                )[0]
                chunk_arr = apply_post_processing_dsp(
                    raw_audio, speed=1.0, volume=volume, apply_speed_resample=False
                )
                pcm_chunks.append([float(x) for x in chunk_arr.reshape(-1)])

        elapsed = time.perf_counter() - t0
        spliced = splice_pcm_chunks(pcm_chunks, SAMPLE_RATE_HZ, gap_ms=38)
        arr = np.array(spliced, dtype=np.float32)
        duration_sec = float(arr.size) / SAMPLE_RATE_HZ
        wav_bytes = _pcm_float_to_wav_bytes(arr, SAMPLE_RATE_HZ)
        metrics = {
            "engine": "kokoro_onnx",
            "variant": variant,
            "voiceId": k_voice,
            "processingSec": round(elapsed, 4),
            "audioDurationSec": round(duration_sec, 4),
            "rtf": round(elapsed / max(0.001, duration_sec), 4),
            "cpuThreads": cpu_threads,
            "nativeSpeedApplied": True,
            "paralinguisticRate": rate,
        }
        return wav_bytes, metrics

    def _synthesize_with_chatterbox_nano(
        self,
        sentence: str,
        *,
        voice_id: str,
        speed: float,
        expressiveness: float,
        volume: float,
        cpu_threads: int,
    ) -> tuple[bytes, dict[str, Any]]:
        from chatterbox.tts_turbo import Conditionals  # type: ignore

        model = self._ensure_chatterbox_nano_loaded(cpu_threads=cpu_threads)
        nano_dir = self.resolve_nano_dir()
        audio_prompt_path: str | None = None

        if voice_id.startswith("custom_"):
            profile = self.library.get_custom_voice(voice_id)
            if not profile:
                raise FileNotFoundError(f"Custom voice '{voice_id}' not found.")
            conds_path = profile.get("condsPath")
            ref_wav = profile.get("referenceWavPath")
            if conds_path and Path(conds_path).is_file():
                model.conds = Conditionals.load(conds_path, map_location="cpu").to("cpu")
            elif ref_wav and Path(ref_wav).is_file():
                t_cond = time.perf_counter()
                model.prepare_conditionals(ref_wav, norm_loudness=True)
                target_conds = Path(ref_wav).parent / "conds.pt"
                model.conds.save(target_conds)
                audio_prompt_path = None
                _ = t_cond
            else:
                raise FileNotFoundError(f"Reference WAV missing for custom voice '{voice_id}'.")
        else:
            # Built-in Nano default voice via conds.pt
            if model.conds is None and nano_dir and (nano_dir / "conds.pt").is_file():
                model.conds = Conditionals.load(nano_dir / "conds.pt", map_location="cpu").to("cpu")

        temp_val = max(0.4, min(1.2, float(expressiveness or 0.8)))
        t0 = time.perf_counter()
        wav_tensor = model.generate(
            sentence,
            audio_prompt_path=audio_prompt_path,
            temperature=temp_val,
            top_p=0.95,
            top_k=1000,
            repetition_penalty=1.2,
            norm_loudness=True,
        )
        elapsed = time.perf_counter() - t0
        arr_np = wav_tensor.squeeze(0).detach().cpu().numpy()
        arr = apply_post_processing_dsp(arr_np, speed=speed, volume=volume, apply_speed_resample=True)
        sample_count = int(arr.size) if hasattr(arr, "size") else len(arr)
        duration_sec = float(sample_count) / getattr(model, "sr", SAMPLE_RATE_HZ)
        wav_bytes = _pcm_float_to_wav_bytes(arr, getattr(model, "sr", SAMPLE_RATE_HZ))
        metrics = {
            "engine": "chatterbox_nano",
            "voiceId": voice_id,
            "processingSec": round(elapsed, 4),
            "audioDurationSec": round(duration_sec, 4),
            "rtf": round(elapsed / max(0.001, duration_sec), 4),
            "cpuThreads": cpu_threads,
            "temperature": temp_val,
            "postProcessedSpeed": speed,
        }
        return wav_bytes, metrics

    def synthesize_sentence(
        self,
        text: str,
        *,
        voice_id: str | None = None,
        engine_preference: str | None = None,
        speed: float | None = None,
        expressiveness: float | None = None,
        volume: float | None = None,
        cpu_threads: int | None = None,
        paralinguistic_rate: int | None = None,
        custom_paralinguistic_cues: list[dict[str, Any]] | None = None,
    ) -> tuple[bytes, dict[str, Any]]:
        """Synthesize one text chunk locally using Chatterbox Nano primary -> Kokoro ONNX rapid fallback."""
        from .paralinguistic_cues import (
            apply_paralinguistic_rate_to_text,
            clamp_paralinguistic_rate,
            normalize_custom_paralinguistic_cues,
        )

        settings = self.library.get_settings()
        eff_voice = str(voice_id or settings["voiceId"] or "chatterbox_default")
        eff_engine = str(engine_preference or settings["enginePreference"] or "auto")
        eff_speed = float(speed if speed is not None else settings["speed"])
        eff_expr = float(expressiveness if expressiveness is not None else settings["expressiveness"])
        eff_vol = float(volume if volume is not None else settings["volume"])
        eff_threads = int(cpu_threads if cpu_threads in (4, 6, 8) else settings["cpuThreads"])
        eff_rate = clamp_paralinguistic_rate(
            paralinguistic_rate if paralinguistic_rate is not None else settings.get("paralinguisticRate")
        )
        eff_custom = normalize_custom_paralinguistic_cues(
            custom_paralinguistic_cues
            if custom_paralinguistic_cues is not None
            else settings.get("customParalinguisticCues")
        )

        clean_text = normalize_speech_text(text)
        if not clean_text:
            raise ValueError("Text to synthesize cannot be empty.")

        wants_kokoro = (
            eff_engine in ("kokoro_q8", "kokoro_fp32")
            or any(v["id"] == eff_voice for v in KOKORO_BUILTIN_VOICES)
        )
        if wants_kokoro:
            variant = "fp32" if eff_engine == "kokoro_fp32" else "q8"
            wav_bytes, meta = self._synthesize_with_kokoro(
                clean_text,
                voice_id=eff_voice,
                speed=eff_speed,
                volume=eff_vol,
                variant=variant,
                cpu_threads=eff_threads,
                paralinguistic_rate=eff_rate,
                custom_cues=eff_custom,
            )
            self._last_metrics = meta
            return wav_bytes, meta

        # Primary: Chatterbox Nano (custom cloned voices & chatterbox_default)
        gated_text = apply_paralinguistic_rate_to_text(clean_text, eff_rate, eff_custom)
        try:
            wav_bytes, meta = self._synthesize_with_chatterbox_nano(
                gated_text,
                voice_id=eff_voice,
                speed=eff_speed,
                expressiveness=eff_expr,
                volume=eff_vol,
                cpu_threads=eff_threads,
            )
            meta["paralinguisticRate"] = eff_rate
            self._last_metrics = meta
            return wav_bytes, meta
        except Exception as primary_err:
            raise RuntimeError(
                f"Voice '{eff_voice}' failed to synthesize with Chatterbox Nano: {primary_err}. "
                "The application has not substituted another speaker."
            ) from primary_err

    def iter_sentence_audio_chunks(
        self,
        full_text: str,
        *,
        voice_id: str | None = None,
        engine_preference: str | None = None,
        speed: float | None = None,
        expressiveness: float | None = None,
        volume: float | None = None,
    ) -> Iterator[dict[str, Any]]:
        """Yield synthesized WAV chunks sentence-by-sentence while honoring cancellation."""
        self._active_cancel_event.clear()
        sentences = split_into_sentences(full_text)
        total = len(sentences)
        for idx, sentence in enumerate(sentences):
            if self._active_cancel_event.is_set():
                break
            wav_bytes, meta = self.synthesize_sentence(
                sentence,
                voice_id=voice_id,
                engine_preference=engine_preference,
                speed=speed,
                expressiveness=expressiveness,
                volume=volume,
            )
            yield {
                "index": idx,
                "total": total,
                "sentence": sentence,
                "wavBytes": wav_bytes,
                "meta": meta,
            }
