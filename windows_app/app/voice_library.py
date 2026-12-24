"""Offline Voice Library & Custom Voice Profile Manager (D:-drive isolated).

Stores unlimited independent custom AI voice profiles under:
  Global:       <root>/voices/<voice_id>/          (D:\\SongwriterAI\\voices\\)
  Session-Only: <SessionName>/AI Data/voices/<voice_id>/
    - profile.json        (metadata, audio validation metrics, scope, per-voice settings)
    - reference.wav       (cleaned mono 24 kHz PCM WAV reference recording)
    - conds.pt            (cached ChatterboxTurboTTS Conditionals for rapid reuse)

Also reads legacy <root>/data/voices/ profiles for backward compatibility.
Also stores global voice preferences in:
  <root>/voices/voice_settings.json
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
from .voice_cloning_engine import (
    CHATTERBOX_TURBO_DISPLAY_NAME,
    preprocess_reference_audio,
)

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
        "name": "Turbo Studio Voice (Chatterbox-Turbo 350M)",
        "accent": "Natural English",
        "gender": "Default",
        "engine": "chatterbox_turbo",
        "styleTag": "Chatterbox-Turbo (350M) expressive default",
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
    "enginePreference": "auto",  # auto | chatterbox_turbo | kokoro_q8 | kokoro_fp32
    "speed": 1.25,
    "expressiveness": 0.8,  # Chatterbox-Turbo sampling temperature (0.40 - 1.20)
    "paralinguisticRate": DEFAULT_PARALINGUISTIC_RATE,  # 0-100% expressive cues frequency (0 = OFF)
    "customParalinguisticCues": [],
    "deletedParalinguisticCues": [],
    "volume": 1.0,  # Post-processing gain multiplier (0.0 - 1.5)
    "personalityPreset": "natural",
    "personalityTitle": "Natural",
    "personalityInstructions": "Speak naturally, warmly, and conversationally with clear pacing.",
    "customPersonalities": [],
    "dictationRefinement": True,
    "autoSpeakReplies": True,
    "saveVoiceAudioFiles": False,
    "cpuThreads": 6,
}


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _normalize_engine_pref(raw: Any) -> str:
    val = str(raw or "").strip().lower()
    if val in ("auto", "chatterbox_turbo", "kokoro_q8", "kokoro_fp32"):
        return val
    if val.startswith("chatterbox_"):
        return "chatterbox_turbo"
    return "auto"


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
            f"Reference recording is {duration_sec:.2f}s. {CHATTERBOX_TURBO_DISPLAY_NAME} strictly requires > 5.0s "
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
    """Persistent, collision-safe custom voice profile store under D:\\SongwriterAI\\voices (and per-session AI Data\\voices)."""

    def __init__(self, paths: AppPaths) -> None:
        self.paths = paths
        self.voices_dir = self._resolve_voices_dir()
        self.legacy_voices_dir = self.paths.root / "data" / "voices"
        self.voices_dir.mkdir(parents=True, exist_ok=True)

    def _resolve_voices_dir(self) -> Path:
        return self.paths.voices_dir

    def _settings_file(self) -> Path:
        return self.voices_dir / "voice_settings.json"

    def _session_voices_dir(self, session_dir: Path | None) -> Path | None:
        if session_dir is None:
            return None
        return Path(session_dir) / "AI Data" / "voices"

    def _voice_dir_in(self, base_dir: Path, voice_id: str) -> Path:
        clean_id = re.sub(r"[^a-zA-Z0-9_-]", "", str(voice_id or "").strip())
        if not clean_id:
            raise ValueError("Invalid voice identifier.")
        resolved = (base_dir / clean_id).resolve()
        if resolved.parent != base_dir.resolve():
            raise ValueError("Invalid voice directory path.")
        return resolved

    def _voice_dir(self, voice_id: str) -> Path:
        return self._voice_dir_in(self.voices_dir, voice_id)

    def _locate_voice_dir(self, voice_id: str, session_dir: Path | None = None) -> tuple[Path | None, str]:
        candidates: list[tuple[Path, str]] = []
        sess_vdir = self._session_voices_dir(session_dir)
        if sess_vdir is not None:
            candidates.append((sess_vdir, "session"))
        candidates.append((self.voices_dir, "global"))
        if self.legacy_voices_dir != self.voices_dir:
            candidates.append((self.legacy_voices_dir, "global"))
        for base, scope in candidates:
            if not base.is_dir():
                continue
            cand = self._voice_dir_in(base, voice_id)
            if (cand / "profile.json").is_file():
                return cand, scope
        return None, "global"

    def get_settings(self) -> dict[str, Any]:
        cfg = dict(DEFAULT_VOICE_BEHAVIOR_SETTINGS)
        sf = self._settings_file()
        legacy_sf = self.legacy_voices_dir / "voice_settings.json"
        read_path = sf if sf.is_file() else (legacy_sf if legacy_sf.is_file() else None)
        if read_path is not None:
            try:
                loaded = json.loads(read_path.read_text(encoding="utf-8"))
                if isinstance(loaded, dict):
                    for k in DEFAULT_VOICE_BEHAVIOR_SETTINGS:
                        if k in loaded and loaded[k] is not None:
                            cfg[k] = loaded[k]
            except Exception:
                pass
        cfg["enginePreference"] = _normalize_engine_pref(cfg.get("enginePreference"))
        cfg["speed"] = max(0.5, min(2.0, float(cfg.get("speed") or 1.25)))
        cfg["expressiveness"] = max(0.4, min(1.2, float(cfg.get("expressiveness") or 0.8)))
        cfg["paralinguisticRate"] = clamp_paralinguistic_rate(
            cfg.get("paralinguisticRate"), DEFAULT_PARALINGUISTIC_RATE
        )
        cfg["customParalinguisticCues"] = normalize_custom_paralinguistic_cues(
            cfg.get("customParalinguisticCues")
        )
        raw_deleted = cfg.get("deletedParalinguisticCues")
        cfg["deletedParalinguisticCues"] = list(
            dict.fromkeys(
                [
                    re.sub(r"\s+", " ", str(t or "").strip().strip("[]")).lower()
                    for t in (raw_deleted if isinstance(raw_deleted, list) else [])
                    if str(t or "").strip()
                ]
            )
        )
        raw_cp = cfg.get("customPersonalities")
        norm_cp: list[dict[str, Any]] = []
        if isinstance(raw_cp, list):
            for idx, p in enumerate(raw_cp):
                if isinstance(p, dict) and str(p.get("title") or "").strip():
                    norm_cp.append(
                        {
                            "id": str(p.get("id") or f"cp_{idx}"),
                            "title": str(p.get("title") or "").strip(),
                            "instructions": str(p.get("instructions") if isinstance(p.get("instructions"), str) else ""),
                            "createdAt": str(p.get("createdAt") or _utc_now()),
                            **({"updatedAt": str(p.get("updatedAt"))} if p.get("updatedAt") else {}),
                        }
                    )
        cfg["customPersonalities"] = norm_cp
        cfg["personalityTitle"] = str(cfg.get("personalityTitle") or "Natural")
        cfg["personalityInstructions"] = (
            str(cfg.get("personalityInstructions"))
            if isinstance(cfg.get("personalityInstructions"), str)
            else DEFAULT_VOICE_BEHAVIOR_SETTINGS["personalityInstructions"]
        )
        cfg["volume"] = max(0.0, min(1.5, float(cfg.get("volume") or 1.0)))
        cfg["cpuThreads"] = int(cfg.get("cpuThreads") if cfg.get("cpuThreads") in (4, 6, 8) else 6)
        cfg["dictationRefinement"] = bool(cfg.get("dictationRefinement", True))
        cfg["autoSpeakReplies"] = bool(cfg.get("autoSpeakReplies", True))
        cfg["saveVoiceAudioFiles"] = bool(cfg.get("saveVoiceAudioFiles", False))
        return cfg

    def update_settings(self, patch: dict[str, Any]) -> dict[str, Any]:
        current = self.get_settings()
        for k, v in (patch or {}).items():
            if k in DEFAULT_VOICE_BEHAVIOR_SETTINGS and v is not None:
                current[k] = _normalize_engine_pref(v) if k == "enginePreference" else v
        current["updatedAt"] = _utc_now()
        self.voices_dir.mkdir(parents=True, exist_ok=True)
        atomic_write_json(self._settings_file(), current)
        return self.get_settings()

    def _hydrate_meta(self, entry: Path, meta: dict[str, Any], scope: str, session_id: str | None = None) -> dict[str, Any]:
        ref_wav = entry / "reference.wav"
        conds_file = entry / "conds.pt"
        eng = str(meta.get("engine") or "").lower()
        if not eng or eng.startswith("chatterbox_"):
            meta["engine"] = "chatterbox_turbo"
        meta["scope"] = str(meta.get("scope") or scope)
        if session_id and meta["scope"] == "session":
            meta["sessionId"] = meta.get("sessionId") or session_id
        meta["referenceWavPath"] = str(ref_wav)
        meta["condsPath"] = str(conds_file) if conds_file.is_file() else None
        meta["hasCachedConditioning"] = conds_file.is_file()
        qs = f"?sessionId={session_id}" if (session_id and meta["scope"] == "session") else ""
        meta["referenceUrl"] = f"/api/voice/custom/{meta['id']}/reference.wav{qs}"
        return meta

    def list_custom_voices(
        self,
        *,
        session_dir: Path | None = None,
        session_id: str | None = None,
    ) -> list[dict[str, Any]]:
        self.voices_dir.mkdir(parents=True, exist_ok=True)
        out: list[dict[str, Any]] = []
        seen_ids: set[str] = set()
        scan_roots: list[tuple[Path, str]] = []
        sess_vdir = self._session_voices_dir(session_dir)
        if sess_vdir is not None and sess_vdir.is_dir():
            scan_roots.append((sess_vdir, "session"))
        scan_roots.append((self.voices_dir, "global"))
        if self.legacy_voices_dir != self.voices_dir and self.legacy_voices_dir.is_dir():
            scan_roots.append((self.legacy_voices_dir, "global"))

        for root_dir, scope in scan_roots:
            for entry in sorted(root_dir.iterdir(), key=lambda p: p.name.lower()):
                if not entry.is_dir():
                    continue
                meta_file = entry / "profile.json"
                ref_wav = entry / "reference.wav"
                if not meta_file.is_file() or not ref_wav.is_file():
                    continue
                try:
                    meta = json.loads(meta_file.read_text(encoding="utf-8"))
                    vid = str(meta.get("id") or "")
                    if not vid or vid in seen_ids:
                        continue
                    seen_ids.add(vid)
                    out.append(self._hydrate_meta(entry, meta, scope, session_id=session_id))
                except Exception:
                    continue
        out.sort(key=lambda item: str(item.get("updatedAt") or ""), reverse=True)
        return out

    def get_custom_voice(
        self,
        voice_id: str,
        *,
        session_dir: Path | None = None,
        session_id: str | None = None,
    ) -> dict[str, Any] | None:
        vdir, scope = self._locate_voice_dir(voice_id, session_dir=session_dir)
        if vdir is None:
            return None
        meta_file = vdir / "profile.json"
        meta = json.loads(meta_file.read_text(encoding="utf-8"))
        return self._hydrate_meta(vdir, meta, scope, session_id=session_id)

    def create_custom_voice(
        self,
        *,
        name: str,
        wav_bytes: bytes,
        filename: str = "reference.wav",
        permission_confirmed: bool = True,
        speed: float = 1.0,
        expressiveness: float = 0.8,
        volume: float = 1.0,
        source_type: str = "imported",
        scope: str = "global",
        session_dir: Path | None = None,
        session_id: str | None = None,
        preprocess: bool = True,
    ) -> dict[str, Any]:
        if not permission_confirmed:
            raise ValueError("Permission confirmation is required before cloning a voice recording.")

        eff_scope = "session" if str(scope or "").lower() == "session" and session_dir is not None else "global"
        target_base = self._session_voices_dir(session_dir) if eff_scope == "session" else self.voices_dir
        assert target_base is not None
        target_base.mkdir(parents=True, exist_ok=True)

        if preprocess:
            cleaned_wav_bytes, validation = preprocess_reference_audio(
                wav_bytes,
                filename=filename,
                ffmpeg_dir=self.paths.ffmpeg_dir,
            )
        else:
            validation = validate_wav_bytes(wav_bytes)
            cleaned_wav_bytes = wav_bytes

        clean_name = sanitize_voice_name(name)
        slug = re.sub(r"[^a-z0-9]+", "_", clean_name.lower()).strip("_")[:24] or "voice"
        voice_id = f"custom_{slug}_{uuid.uuid4().hex[:8]}"
        vdir = self._voice_dir_in(target_base, voice_id)
        if vdir.exists():
            raise FileExistsError(f"Voice directory collision for '{voice_id}'.")
        vdir.mkdir(parents=True, exist_ok=False)

        ref_path = vdir / "reference.wav"
        atomic_write_bytes(ref_path, cleaned_wav_bytes)

        now = _utc_now()
        profile = {
            "id": voice_id,
            "name": clean_name,
            "engine": "chatterbox_turbo",
            "isCustom": True,
            "scope": eff_scope,
            **({"sessionId": session_id} if (eff_scope == "session" and session_id) else {}),
            "sourceType": "recorded" if source_type == "recorded" else "imported",
            "originalFilename": Path(filename or "reference.wav").name[:120],
            "permissionConfirmed": True,
            "speed": max(0.5, min(2.0, float(speed or 1.0))),
            "expressiveness": max(0.4, min(1.2, float(expressiveness or 0.8))),
            "volume": max(0.0, min(1.5, float(volume or 1.0))),
            "validation": validation,
            "referenceBytes": len(cleaned_wav_bytes),
            "createdAt": now,
            "updatedAt": now,
        }
        atomic_write_json(vdir / "profile.json", profile)
        return self.get_custom_voice(voice_id, session_dir=session_dir, session_id=session_id) or profile

    def rename_custom_voice(
        self,
        voice_id: str,
        new_name: str,
        *,
        session_dir: Path | None = None,
        session_id: str | None = None,
    ) -> dict[str, Any]:
        vdir, _ = self._locate_voice_dir(voice_id, session_dir=session_dir)
        if vdir is None:
            raise FileNotFoundError(f"Custom voice '{voice_id}' not found.")
        meta_file = vdir / "profile.json"
        profile = json.loads(meta_file.read_text(encoding="utf-8"))
        profile["name"] = sanitize_voice_name(new_name, profile.get("name") or "Custom Voice")
        profile["updatedAt"] = _utc_now()
        atomic_write_json(meta_file, profile)
        return self.get_custom_voice(voice_id, session_dir=session_dir, session_id=session_id) or profile

    def update_custom_voice_settings(
        self,
        voice_id: str,
        *,
        speed: float | None = None,
        expressiveness: float | None = None,
        volume: float | None = None,
        session_dir: Path | None = None,
        session_id: str | None = None,
    ) -> dict[str, Any]:
        vdir, _ = self._locate_voice_dir(voice_id, session_dir=session_dir)
        if vdir is None:
            raise FileNotFoundError(f"Custom voice '{voice_id}' not found.")
        meta_file = vdir / "profile.json"
        profile = json.loads(meta_file.read_text(encoding="utf-8"))
        if speed is not None:
            profile["speed"] = max(0.5, min(2.0, float(speed)))
        if expressiveness is not None:
            profile["expressiveness"] = max(0.4, min(1.2, float(expressiveness)))
        if volume is not None:
            profile["volume"] = max(0.0, min(1.5, float(volume)))
        profile["updatedAt"] = _utc_now()
        atomic_write_json(meta_file, profile)
        return self.get_custom_voice(voice_id, session_dir=session_dir, session_id=session_id) or profile

    def replace_custom_voice_recording(
        self,
        voice_id: str,
        *,
        wav_bytes: bytes,
        filename: str = "reference.wav",
        permission_confirmed: bool = True,
        source_type: str = "imported",
        session_dir: Path | None = None,
        session_id: str | None = None,
        preprocess: bool = True,
    ) -> dict[str, Any]:
        if not permission_confirmed:
            raise ValueError("Permission confirmation is required to replace a voice recording.")
        vdir, _ = self._locate_voice_dir(voice_id, session_dir=session_dir)
        if vdir is None:
            raise FileNotFoundError(f"Custom voice '{voice_id}' not found.")
        if preprocess:
            cleaned_wav_bytes, validation = preprocess_reference_audio(
                wav_bytes,
                filename=filename,
                ffmpeg_dir=self.paths.ffmpeg_dir,
            )
        else:
            validation = validate_wav_bytes(wav_bytes)
            cleaned_wav_bytes = wav_bytes
        meta_file = vdir / "profile.json"
        atomic_write_bytes(vdir / "reference.wav", cleaned_wav_bytes)
        # Invalidate cached conds.pt cleanly so Chatterbox-Turbo (350M) recomputes conditioning from new audio
        conds_file = vdir / "conds.pt"
        if conds_file.is_file():
            conds_file.unlink()
        profile = json.loads(meta_file.read_text(encoding="utf-8"))
        profile["engine"] = "chatterbox_turbo"
        profile["sourceType"] = "recorded" if source_type == "recorded" else "imported"
        profile["originalFilename"] = Path(filename or "reference.wav").name[:120]
        profile["validation"] = validation
        profile["referenceBytes"] = len(cleaned_wav_bytes)
        profile["updatedAt"] = _utc_now()
        atomic_write_json(meta_file, profile)
        return self.get_custom_voice(voice_id, session_dir=session_dir, session_id=session_id) or profile

    def delete_custom_voice(
        self,
        voice_id: str,
        *,
        session_dir: Path | None = None,
        session_id: str | None = None,
    ) -> dict[str, Any]:
        _ = session_id
        vdir, _ = self._locate_voice_dir(voice_id, session_dir=session_dir)
        if vdir is None or not vdir.exists():
            raise FileNotFoundError(f"Custom voice '{voice_id}' not found.")
        shutil.rmtree(vdir)
        settings = self.get_settings()
        if settings.get("voiceId") == voice_id:
            self.update_settings({"voiceId": "chatterbox_default"})
        return {"deleted": True, "voiceId": voice_id}

    def list_all_voices_payload(
        self,
        *,
        session_dir: Path | None = None,
        session_id: str | None = None,
    ) -> dict[str, Any]:
        return {
            "voicesDir": str(self.voices_dir),
            "sessionVoicesDir": str(self._session_voices_dir(session_dir)) if session_dir else None,
            "chatterboxVoices": CHATTERBOX_BUILTIN_VOICES,
            "kokoroVoices": KOKORO_BUILTIN_VOICES,
            "customVoices": self.list_custom_voices(session_dir=session_dir, session_id=session_id),
            "supportedTags": SUPPORTED_PARALINGUISTIC_TAGS,
            "settings": self.get_settings(),
        }
