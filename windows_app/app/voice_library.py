"""Offline Voice Library & Custom Voice Profile Manager (D:-drive isolated).

Stores unlimited independent custom AI voice profiles under:
  <root>/data/voices/<voice_id>/
    - profile.json        (metadata, audio validation metrics, per-voice settings)
    - reference.wav       (original user reference WAV recording)
    - conds.pt            (cached ChatterboxTurboTTS Conditionals for rapid reuse)

Also stores global & per-session voice preferences in:
  <root>/data/voices/voice_settings.json
"""

from __future__ import annotations

import base64
import io
import json
import math
import os
import re
import shutil
import struct
import uuid
import wave
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .config import AppPaths
from .session_manager import atomic_write_bytes, atomic_write_json

KOKORO_BUILTIN_VOICES: list[dict[str, str]] = [
    {"id": "af_heart", "name": "Heart (US Female)", "accent": "American English", "gender": "Female", "engine": "kokoro_onnx", "styleTag": "Warm, expressive"},
    {"id": "af_bella", "name": "Bella (US Female)", "accent": "American English", "gender": "Female", "engine": "kokoro_onnx", "styleTag": "Clear, bright"},
    {"id": "af_nicole", "name": "Nicole (US Female)", "accent": "American English", "gender": "Female", "engine": "kokoro_onnx", "styleTag": "Smooth, intimate"},
    {"id": "af_sarah", "name": "Sarah (US Female)", "accent": "American English", "gender": "Female", "engine": "kokoro_onnx", "styleTag": "Studio conversational"},
    {"id": "af_sky", "name": "Sky (US Female)", "accent": "American English", "gender": "Female", "engine": "kokoro_onnx", "styleTag": "Airy, upbeat"},
    {"id": "am_adam", "name": "Adam (US Male)", "accent": "American English", "gender": "Male", "engine": "kokoro_onnx", "styleTag": "Grounded narrator"},
    {"id": "am_michael", "name": "Michael (US Male)", "accent": "American English", "gender": "Male", "engine": "kokoro_onnx", "styleTag": "Deep, steady"},
    {"id": "am_echo", "name": "Echo (US Male)", "accent": "American English", "gender": "Male", "engine": "kokoro_onnx", "styleTag": "Crisp, modern"},
    {"id": "bf_emma", "name": "Emma (UK Female)", "accent": "British English", "gender": "Female", "engine": "kokoro_onnx", "styleTag": "Refined British"},
    {"id": "bf_isabella", "name": "Isabella (UK Female)", "accent": "British English", "gender": "Female", "engine": "kokoro_onnx", "styleTag": "Soft British"},
    {"id": "bm_george", "name": "George (UK Male)", "accent": "British English", "gender": "Male", "engine": "kokoro_onnx", "styleTag": "Classic British"},
]

CHATTERBOX_BUILTIN_VOICES: list[dict[str, str]] = [
    {
        "id": "chatterbox_default",
        "name": "Nano Studio Voice (Chatterbox Built-in)",
        "accent": "Natural English",
        "gender": "Default",
        "engine": "chatterbox_nano",
        "styleTag": "Chatterbox conds.pt expressive default",
    }
]

from .paralinguistic_cues import (
    DEFAULT_PARALINGUISTIC_RATE,
    SUPPORTED_PARALINGUISTIC_TAG_STRINGS,
    clamp_paralinguistic_rate,
    normalize_custom_paralinguistic_cues,
)

SUPPORTED_PARALINGUISTIC_TAGS: list[str] = list(SUPPORTED_PARALINGUISTIC_TAG_STRINGS)

DEFAULT_VOICE_BEHAVIOR_SETTINGS: dict[str, Any] = {
    "voiceId": "chatterbox_default",
    "enginePreference": "auto",  # auto | chatterbox_nano | kokoro_q8 | kokoro_fp32
    "speed": 1.25,
    "expressiveness": 0.8,  # Chatterbox Nano sampling temperature (0.40 - 1.20)
    "paralinguisticRate": DEFAULT_PARALINGUISTIC_RATE,  # 0-100% expressive cues frequency (0 = OFF)
    "customParalinguisticCues": [],
    "volume": 1.0,  # Post-processing gain multiplier (0.0 - 1.5)
    "personalityPreset": "natural",
    "personalityInstructions": "Speak naturally, warmly, and conversationally with clear pacing.",
    "dictationRefinement": True,
    "autoSpeakReplies": False,
    "cpuThreads": 6,
}


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def sanitize_voice_name(raw: str, fallback: str = "Custom Voice") -> str:
    cleaned = re.sub(r"\s+", " ", str(raw or "").strip())
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "", cleaned)
    return cleaned[:64] or fallback


def validate_wav_bytes(wav_bytes: bytes) -> dict[str, Any]:
    """Inspect PCM WAV bytes strictly without cloud dependencies and validate quality."""
    if not wav_bytes or len(wav_bytes) < 44:
        raise ValueError("Reference audio file is empty or too small to be a valid WAV recording.")
    if wav_bytes[:4] != b"RIFF" or wav_bytes[8:12] != b"WAVE":
        raise ValueError("Only uncompressed PCM WAV audio files are accepted for local validation.")

    try:
        with wave.open(io.BytesIO(wav_bytes), "rb") as wf:
            channels = wf.getnchannels()
            sampwidth = wf.getsampwidth()
            sample_rate = wf.getframerate()
            nframes = wf.getnframes()
            pcm_raw = wf.readframes(nframes)
    except Exception as exc:
        raise ValueError(f"Invalid WAV container: {exc}") from exc

    if sample_rate < 8000 or channels < 1 or sampwidth not in (1, 2, 3, 4):
        raise ValueError(f"Unsupported WAV format (sr={sample_rate}, ch={channels}, width={sampwidth}).")

    duration_sec = nframes / float(sample_rate)
    if duration_sec <= 5.0:
        raise ValueError(
            f"Reference recording is {duration_sec:.2f}s. Chatterbox Nano strictly requires > 5.0s "
            f"(10-30s clean speech strongly recommended)."
        )

    # Sample RMS and peak to detect dead silence or severe clipping
    step = max(1, (nframes // 24000))
    sum_sq = 0.0
    peak = 0.0
    clipped = 0
    sampled = 0
    frame_bytes = channels * sampwidth
    if sampwidth == 2:
        for i in range(0, len(pcm_raw) - frame_bytes + 1, step * frame_bytes):
            val = struct.unpack_from("<h", pcm_raw, i)[0] / 32768.0
            av = abs(val)
            if av > peak:
                peak = av
            if av >= 0.99:
                clipped += 1
            sum_sq += val * val
            sampled += 1
    elif sampwidth == 4:
        for i in range(0, len(pcm_raw) - frame_bytes + 1, step * frame_bytes):
            val = struct.unpack_from("<i", pcm_raw, i)[0] / 2147483648.0
            av = abs(val)
            if av > peak:
                peak = av
            if av >= 0.99:
                clipped += 1
            sum_sq += val * val
            sampled += 1
    else:
        sampled = max(1, nframes // step)
        peak = 0.5
        sum_sq = 0.05 * sampled

    rms = math.sqrt(sum_sq / max(1, sampled))
    rms_db = 20.0 * math.log10(max(rms, 1e-7))
    clip_ratio = clipped / float(max(1, sampled))

    if rms_db < -50.0:
        raise ValueError(
            f"Reference recording appears silent or far too quiet ({rms_db:.1f} dBFS). "
            "Record clear speech at normal volume."
        )

    warnings: list[str] = []
    quality_tier = "optimal"
    if duration_sec < 10.0:
        warnings.append(f"Duration is {duration_sec:.1f}s; 10-30s of clean speech yields richer cloning.")
        quality_tier = "good"
    elif duration_sec > 35.0:
        warnings.append(f"Duration is {duration_sec:.1f}s; Chatterbox uses the first 10-15s for conditioning.")
    if clip_ratio > 0.03:
        warnings.append("Minor peak clipping detected; lowering mic gain may improve fidelity.")
        quality_tier = "fair"
    if sample_rate < 16000:
        warnings.append(f"Sample rate is {sample_rate} Hz; 24,000 Hz or 48,000 Hz WAV is ideal.")

    return {
        "valid": True,
        "durationSec": round(duration_sec, 2),
        "sampleRate": sample_rate,
        "channels": channels,
        "bitDepth": sampwidth * 8,
        "rmsDbfs": round(rms_db, 1),
        "peakNormalized": round(peak, 3),
        "clippingRatio": round(clip_ratio, 4),
        "qualityTier": quality_tier,
        "recommendedWindow": "10-30 seconds clean speech",
        "warnings": warnings,
    }


class VoiceLibraryManager:
    """Persistent, collision-safe custom voice profile store under <root>/data/voices."""

    def __init__(self, paths: AppPaths) -> None:
        self.paths = paths
        self.voices_dir = self._resolve_voices_dir()
        self.voices_dir.mkdir(parents=True, exist_ok=True)

    def _resolve_voices_dir(self) -> Path:
        d = self.paths.root / "data" / "voices"
        return d

    def _settings_file(self) -> Path:
        return self.voices_dir / "voice_settings.json"

    def _voice_dir(self, voice_id: str) -> Path:
        clean_id = re.sub(r"[^a-zA-Z0-9_-]", "", str(voice_id or "").strip())
        if not clean_id:
            raise ValueError("Invalid voice identifier.")
        resolved = (self.voices_dir / clean_id).resolve()
        if resolved.parent != self.voices_dir.resolve():
            raise ValueError("Invalid voice directory path.")
        return resolved

    def get_settings(self) -> dict[str, Any]:
        cfg = dict(DEFAULT_VOICE_BEHAVIOR_SETTINGS)
        sf = self._settings_file()
        if sf.is_file():
            try:
                loaded = json.loads(sf.read_text(encoding="utf-8"))
                if isinstance(loaded, dict):
                    for k in DEFAULT_VOICE_BEHAVIOR_SETTINGS:
                        if k in loaded and loaded[k] is not None:
                            cfg[k] = loaded[k]
            except Exception:
                pass
        cfg["speed"] = max(0.5, min(2.0, float(cfg.get("speed") or 1.25)))
        cfg["expressiveness"] = max(0.4, min(1.2, float(cfg.get("expressiveness") or 0.8)))
        cfg["paralinguisticRate"] = clamp_paralinguistic_rate(
            cfg.get("paralinguisticRate"), DEFAULT_PARALINGUISTIC_RATE
        )
        cfg["customParalinguisticCues"] = normalize_custom_paralinguistic_cues(
            cfg.get("customParalinguisticCues")
        )
        cfg["volume"] = max(0.0, min(1.5, float(cfg.get("volume") or 1.0)))
        cfg["cpuThreads"] = int(cfg.get("cpuThreads") if cfg.get("cpuThreads") in (4, 6, 8) else 6)
        cfg["dictationRefinement"] = bool(cfg.get("dictationRefinement", True))
        cfg["autoSpeakReplies"] = bool(cfg.get("autoSpeakReplies", False))
        return cfg

    def update_settings(self, patch: dict[str, Any]) -> dict[str, Any]:
        current = self.get_settings()
        for k, v in (patch or {}).items():
            if k in DEFAULT_VOICE_BEHAVIOR_SETTINGS and v is not None:
                current[k] = v
        current["updatedAt"] = _utc_now()
        self.voices_dir.mkdir(parents=True, exist_ok=True)
        atomic_write_json(self._settings_file(), current)
        return self.get_settings()

    def list_custom_voices(self) -> list[dict[str, Any]]:
        self.voices_dir.mkdir(parents=True, exist_ok=True)
        out: list[dict[str, Any]] = []
        for entry in sorted(self.voices_dir.iterdir(), key=lambda p: p.name.lower()):
            if not entry.is_dir():
                continue
            meta_file = entry / "profile.json"
            ref_wav = entry / "reference.wav"
            if not meta_file.is_file() or not ref_wav.is_file():
                continue
            try:
                meta = json.loads(meta_file.read_text(encoding="utf-8"))
                conds_file = entry / "conds.pt"
                meta["referenceWavPath"] = str(ref_wav)
                meta["condsPath"] = str(conds_file) if conds_file.is_file() else None
                meta["hasCachedConditioning"] = conds_file.is_file()
                meta["referenceUrl"] = f"/api/voice/custom/{meta['id']}/reference.wav"
                out.append(meta)
            except Exception:
                continue
        out.sort(key=lambda item: str(item.get("updatedAt") or ""), reverse=True)
        return out

    def get_custom_voice(self, voice_id: str) -> dict[str, Any] | None:
        vdir = self._voice_dir(voice_id)
        meta_file = vdir / "profile.json"
        if not meta_file.is_file():
            return None
        meta = json.loads(meta_file.read_text(encoding="utf-8"))
        ref_wav = vdir / "reference.wav"
        conds_file = vdir / "conds.pt"
        meta["referenceWavPath"] = str(ref_wav)
        meta["condsPath"] = str(conds_file) if conds_file.is_file() else None
        meta["hasCachedConditioning"] = conds_file.is_file()
        return meta

    def create_custom_voice(
        self,
        *,
        name: str,
        wav_bytes: bytes,
        permission_confirmed: bool = True,
        speed: float = 1.0,
        expressiveness: float = 0.8,
        volume: float = 1.0,
        source_type: str = "imported",
    ) -> dict[str, Any]:
        if not permission_confirmed:
            raise ValueError("Permission confirmation is required before cloning a voice recording.")
        validation = validate_wav_bytes(wav_bytes)
        clean_name = sanitize_voice_name(name)
        slug = re.sub(r"[^a-z0-9]+", "_", clean_name.lower()).strip("_")[:24] or "voice"
        voice_id = f"custom_{slug}_{uuid.uuid4().hex[:8]}"
        vdir = self._voice_dir(voice_id)
        if vdir.exists():
            raise FileExistsError(f"Voice directory collision for '{voice_id}'.")
        vdir.mkdir(parents=True, exist_ok=False)

        ref_path = vdir / "reference.wav"
        atomic_write_bytes(ref_path, wav_bytes)

        now = _utc_now()
        profile = {
            "id": voice_id,
            "name": clean_name,
            "engine": "chatterbox_nano",
            "isCustom": True,
            "sourceType": "recorded" if source_type == "recorded" else "imported",
            "permissionConfirmed": True,
            "speed": max(0.5, min(2.0, float(speed or 1.0))),
            "expressiveness": max(0.4, min(1.2, float(expressiveness or 0.8))),
            "volume": max(0.0, min(1.5, float(volume or 1.0))),
            "validation": validation,
            "referenceBytes": len(wav_bytes),
            "createdAt": now,
            "updatedAt": now,
        }
        atomic_write_json(vdir / "profile.json", profile)
        return self.get_custom_voice(voice_id) or profile

    def rename_custom_voice(self, voice_id: str, new_name: str) -> dict[str, Any]:
        vdir = self._voice_dir(voice_id)
        meta_file = vdir / "profile.json"
        if not meta_file.is_file():
            raise FileNotFoundError(f"Custom voice '{voice_id}' not found.")
        profile = json.loads(meta_file.read_text(encoding="utf-8"))
        profile["name"] = sanitize_voice_name(new_name, profile.get("name") or "Custom Voice")
        profile["updatedAt"] = _utc_now()
        atomic_write_json(meta_file, profile)
        return self.get_custom_voice(voice_id) or profile

    def update_custom_voice_settings(
        self,
        voice_id: str,
        *,
        speed: float | None = None,
        expressiveness: float | None = None,
        volume: float | None = None,
    ) -> dict[str, Any]:
        vdir = self._voice_dir(voice_id)
        meta_file = vdir / "profile.json"
        if not meta_file.is_file():
            raise FileNotFoundError(f"Custom voice '{voice_id}' not found.")
        profile = json.loads(meta_file.read_text(encoding="utf-8"))
        if speed is not None:
            profile["speed"] = max(0.5, min(2.0, float(speed)))
        if expressiveness is not None:
            profile["expressiveness"] = max(0.4, min(1.2, float(expressiveness)))
        if volume is not None:
            profile["volume"] = max(0.0, min(1.5, float(volume)))
        profile["updatedAt"] = _utc_now()
        atomic_write_json(meta_file, profile)
        return self.get_custom_voice(voice_id) or profile

    def replace_custom_voice_recording(
        self,
        voice_id: str,
        *,
        wav_bytes: bytes,
        permission_confirmed: bool = True,
        source_type: str = "imported",
    ) -> dict[str, Any]:
        if not permission_confirmed:
            raise ValueError("Permission confirmation is required to replace a voice recording.")
        validation = validate_wav_bytes(wav_bytes)
        vdir = self._voice_dir(voice_id)
        meta_file = vdir / "profile.json"
        if not meta_file.is_file():
            raise FileNotFoundError(f"Custom voice '{voice_id}' not found.")
        atomic_write_bytes(vdir / "reference.wav", wav_bytes)
        # Invalidate cached conds.pt cleanly so Chatterbox Nano recomputes conditioning from new audio
        conds_file = vdir / "conds.pt"
        if conds_file.is_file():
            conds_file.unlink()
        profile = json.loads(meta_file.read_text(encoding="utf-8"))
        profile["sourceType"] = "recorded" if source_type == "recorded" else "imported"
        profile["validation"] = validation
        profile["referenceBytes"] = len(wav_bytes)
        profile["updatedAt"] = _utc_now()
        atomic_write_json(meta_file, profile)
        return self.get_custom_voice(voice_id) or profile

    def delete_custom_voice(self, voice_id: str) -> dict[str, Any]:
        vdir = self._voice_dir(voice_id)
        if not vdir.exists():
            raise FileNotFoundError(f"Custom voice '{voice_id}' not found.")
        shutil.rmtree(vdir)
        settings = self.get_settings()
        if settings.get("voiceId") == voice_id:
            self.update_settings({"voiceId": "chatterbox_default"})
        return {"deleted": True, "voiceId": voice_id}

    def list_all_voices_payload(self) -> dict[str, Any]:
        return {
            "voicesDir": str(self.voices_dir),
            "chatterboxVoices": CHATTERBOX_BUILTIN_VOICES,
            "kokoroVoices": KOKORO_BUILTIN_VOICES,
            "customVoices": self.list_custom_voices(),
            "supportedTags": SUPPORTED_PARALINGUISTIC_TAGS,
            "settings": self.get_settings(),
        }
