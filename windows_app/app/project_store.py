"""Local project persistence, project-relative media storage, and plain-text export."""

from __future__ import annotations

import base64
import hashlib
import html
import io
import json
import math
import mimetypes
import os
import re
import shutil
import struct
import subprocess
import threading
import time
import uuid
import wave
import zipfile
import zlib
from pathlib import Path
from typing import Any

from .config import ALLOWED_AUDIO_EXTENSIONS, AppPaths, MAX_AUDIO_UPLOAD_BYTES

MAX_AUDIO_REFERENCES = 8


class ProjectError(ValueError):
    """Raised on invalid project input, corrupt media, or storage violations."""


def _utc_now() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def sanitize_filename(name: str) -> str:
    base = Path(name).name.strip()
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "_", base).strip("._")
    return cleaned or "instrumental.wav"


def sanitize_export_filename(name: str, fallback: str = "Untitled Song") -> str:
    """Preserve readable spaces and punctuation like hyphens while stripping OS-illegal filename characters."""
    raw = Path(str(name or "").replace("\\", "/")).name.strip()
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "_", raw).strip(" .")
    return cleaned or fallback


def is_default_or_blank_sheet_title(sheet: dict[str, Any], sheet_num: int | None = None) -> bool:
    num = int(sheet_num if sheet_num is not None else (sheet.get("sheetNumber") or 1))
    raw = sheet.get("title")
    if raw is None:
        return True
    trimmed = str(raw).strip()
    if not trimmed:
        return True
    return trimmed.lower() == f"sheet {num}"


def resolve_sheet_export_filename(song_title: str, sheet: dict[str, Any], ext: str = ".txt") -> str:
    num = int(sheet.get("sheetNumber") or 1)
    clean_ext = str(ext or ".txt").strip()
    if not clean_ext.startswith("."):
        clean_ext = f".{clean_ext}"
    clean_ext = re.sub(r'[<>:"/\\|?*\s\x00-\x1f]+', "", clean_ext) or ".txt"
    clean_song = sanitize_export_filename(song_title, fallback="") if str(song_title or "").strip() else ""
    if is_default_or_blank_sheet_title(sheet, num):
        base = f"{clean_song}-{num}" if clean_song else f"Sheet {num}"
    else:
        base = sanitize_export_filename(str(sheet.get("title") or ""), fallback=f"Sheet {num}")
    return f"{base}{clean_ext}"


def format_text_export_bytes(
    text: str,
    ext: str = ".txt",
    *,
    song_title: str = "",
    sheet_title: str = "",
) -> tuple[bytes, str]:
    clean_ext = str(ext or ".txt").strip().lower()
    if not clean_ext.startswith("."):
        clean_ext = f".{clean_ext}"
    body = str(text or "").replace("\r\n", "\n")

    if clean_ext == ".md":
        raw_sheet = str(sheet_title or "").strip()
        use_song = bool(
            str(song_title or "").strip()
            and (not raw_sheet or re.fullmatch(r"sheet\s+\d+", raw_sheet, flags=re.IGNORECASE))
        )
        heading = sanitize_export_filename(
            (song_title if use_song else raw_sheet) or song_title or "Lyrics",
            fallback="Lyrics",
        )
        out = f"# {heading}\n\n{body.strip()}\n" if body.strip() else f"# {heading}\n"
        return out.encode("utf-8"), "text/markdown; charset=utf-8"

    if clean_ext == ".lrc":
        lines_out = []
        if str(song_title or "").strip():
            lines_out.append(f"[ti:{str(song_title).strip()}]")
        if str(sheet_title or "").strip():
            lines_out.append(f"[al:{str(sheet_title).strip()}]")
        lines_out.append("[re:SongwriterAI Studio]")
        lines_out.append("")
        lines_out.append(body.rstrip())
        return ("\n".join(lines_out).strip() + "\n").encode("utf-8"), "text/plain; charset=utf-8"

    if clean_ext == ".json":
        payload = {
            "songTitle": str(song_title or "").strip(),
            "sheetTitle": str(sheet_title or "").strip(),
            "lyrics": body,
        }
        return (json.dumps(payload, indent=2, ensure_ascii=False) + "\n").encode("utf-8"), "application/json; charset=utf-8"

    if clean_ext == ".rtf":
        rtf_parts = ["{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0 Segoe UI;}}\\fs22 "]
        for ch in body:
            code = ord(ch)
            if ch == "\n":
                rtf_parts.append("\\line\n")
            elif ch == "\\":
                rtf_parts.append("\\\\")
            elif ch == "{":
                rtf_parts.append("\\{")
            elif ch == "}":
                rtf_parts.append("\\}")
            elif 32 <= code <= 126:
                rtf_parts.append(ch)
            elif code <= 32767:
                rtf_parts.append(f"\\u{code}?")
            else:
                rtf_parts.append("?")
        rtf_parts.append("}")
        return "".join(rtf_parts).encode("ascii", errors="replace"), "application/rtf"

    return body.encode("utf-8"), "text/plain; charset=utf-8"


NON_AUDIO_EXTENSIONS = {
    ".txt", ".md", ".json", ".csv", ".xml", ".yaml", ".yml",
    ".html", ".htm", ".css", ".js", ".ts", ".tsx", ".py", ".bat", ".sh",
    ".exe", ".dll", ".msi", ".zip", ".7z", ".rar", ".tar", ".gz", ".pdf",
    ".doc", ".docx", ".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".svg",
}


def validate_audio_bytes(filename: str, data: bytes, content_type: str | None = None) -> str:
    """Validate audio format (any audio extension or audio/* MIME), size limit, and container headers."""
    ext = Path(filename).suffix.lower()
    ctype = (content_type or "").split(";")[0].strip().lower()
    if ext in NON_AUDIO_EXTENSIONS:
        raise ProjectError(f"Unsupported non-audio file '{ext}'. Please upload an audio file.")
    if ext not in ALLOWED_AUDIO_EXTENSIONS and not ctype.startswith("audio/"):
        raise ProjectError(
            f"Unsupported file format '{ext or '(none)'}'. Please upload an audio file."
        )
    if not data:
        raise ProjectError("Audio file is empty (0 bytes).")
    if len(data) > MAX_AUDIO_UPLOAD_BYTES:
        limit_mb = MAX_AUDIO_UPLOAD_BYTES // (1024 * 1024)
        raise ProjectError(f"Audio file exceeds the {limit_mb} MB limit.")

    if ext == ".wav":
        if len(data) < 12 or data[:4] != b"RIFF" or data[8:12] != b"WAVE":
            raise ProjectError("Corrupted or invalid WAV header (expected RIFF/WAVE).")
    elif ext == ".mp3":
        is_id3 = data[:3] == b"ID3"
        is_sync = len(data) >= 2 and data[0] == 0xFF and (data[1] & 0xE0) == 0xE0
        if not (is_id3 or is_sync):
            raise ProjectError("Corrupted or invalid MP3 header (missing ID3/MPEG frame sync).")
    elif ext in (".m4a", ".m4b", ".m4r", ".alac"):
        if len(data) < 12 or b"ftyp" not in data[4:16]:
            raise ProjectError(f"Corrupted or invalid {ext.upper()} header (missing MP4 ftyp box).")
    elif ext == ".flac":
        if len(data) < 4 or data[:4] != b"fLaC":
            raise ProjectError("Corrupted or invalid FLAC header (expected fLaC marker).")
    elif ext in (".ogg", ".oga", ".opus"):
        if len(data) < 4 or data[:4] != b"OggS":
            raise ProjectError(f"Corrupted or invalid {ext.upper()} header (expected OggS page header).")
    elif ext in (".aiff", ".aif"):
        if len(data) < 12 or data[:4] != b"FORM" or data[8:12] not in (b"AIFF", b"AIFC"):
            raise ProjectError("Corrupted or invalid AIFF header (expected FORM/AIFF).")

    return ext


_KEY_NAMES_MAJ = ["C maj", "C# maj", "D maj", "Eb maj", "E maj", "F maj", "F# maj", "G maj", "Ab maj", "A maj", "Bb maj", "B maj"]
_KEY_NAMES_MIN = ["Cm", "C#m", "Dm", "Ebm", "Em", "Fm", "F#m", "Gm", "G#m", "Am", "Bbm", "Bm"]
_KS_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88]
_KS_MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]


def _pearson_corr(a: list[float], b: list[float]) -> float:
    n = len(a)
    ma = sum(a) / n
    mb = sum(b) / n
    num = 0.0
    da = 0.0
    db = 0.0
    for i in range(n):
        xa = a[i] - ma
        xb = b[i] - mb
        num += xa * xb
        da += xa * xa
        db += xb * xb
    denom = math.sqrt(da * db)
    return num / denom if denom > 1e-12 else 0.0


def _radix2_fft_mag(samples: list[float], hann: list[float]) -> list[float]:
    n = len(samples)
    re = [samples[i] * hann[i] for i in range(n)]
    im = [0.0] * n
    j = 0
    for i in range(n):
        if i < j:
            re[i], re[j] = re[j], re[i]
            im[i], im[j] = im[j], im[i]
        m = n >> 1
        while m >= 1 and j >= m:
            j -= m
            m >>= 1
        j += m

    size = 2
    while size <= n:
        half = size >> 1
        step = (-2.0 * math.pi) / size
        w_step_r = math.cos(step)
        w_step_i = math.sin(step)
        for i in range(0, n, size):
            wr = 1.0
            wi = 0.0
            for k in range(half):
                idx = i + k + half
                tr = wr * re[idx] - wi * im[idx]
                ti = wr * im[idx] + wi * re[idx]
                re[idx] = re[i + k] - tr
                im[idx] = im[i + k] - ti
                re[i + k] += tr
                im[i + k] += ti
                wr, wi = wr * w_step_r - wi * w_step_i, wr * w_step_i + wi * w_step_r
        size <<= 1

    half_n = n >> 1
    return [math.hypot(re[i], im[i]) for i in range(half_n)]


def _detect_key_from_mono(norm: list[float], sr: int) -> str:
    n_samples = len(norm)
    if n_samples < 2048 or sr <= 0:
        return ""

    # Downsample by integer factor toward ~22050 Hz for sharp low/mid pitch-class resolution & speed
    ds = max(1, round(sr / 22050))
    work = norm[::ds] if ds > 1 else norm
    work_sr = sr / ds

    fft_size = 4096
    if len(work) < fft_size:
        fft_size = 2048 if len(work) >= 2048 else 1024
    if len(work) < fft_size:
        return ""

    hann = [0.5 * (1.0 - math.cos((2.0 * math.pi * k) / (fft_size - 1))) for k in range(fft_size)]
    bin_hz = work_sr / fft_size
    min_bin = max(1, int(math.floor(55.0 / bin_hz)))
    max_bin = min((fft_size >> 1) - 1, int(math.ceil(2200.0 / bin_hz)))
    if max_bin <= min_bin:
        return ""

    # Precompute fractional MIDI pitch mapping for bins
    bin_map: list[tuple[int, int, float]] = []
    for b in range(min_bin, max_bin + 1):
        hz = b * bin_hz
        midi = 69.0 + 12.0 * math.log2(hz / 440.0)
        pc = int(round(midi)) % 12
        dist = abs(midi - round(midi))
        weight = max(0.0, 1.0 - dist * 1.4)
        if weight > 0.0:
            bin_map.append((b, pc, weight))

    max_frames = 28
    step = max(fft_size // 2, (len(work) - fft_size) // max_frames)
    chroma = [0.0] * 12
    used_frames = 0

    pos = 0
    while pos + fft_size <= len(work) and used_frames < max_frames:
        frame = work[pos : pos + fft_size]
        pos += step
        frame_e = sum(x * x for x in frame) / fft_size
        if frame_e < 1e-7:
            continue
        mag = _radix2_fft_mag(frame, hann)
        for b, pc, weight in bin_map:
            chroma[pc] += mag[b] * weight
        used_frames += 1

    total_c = sum(chroma)
    if total_c <= 1e-9:
        return ""
    chroma_norm = [c / total_c for c in chroma]

    best_score = -2.0
    best_key = ""
    for tonic in range(12):
        rot = [chroma_norm[(tonic + i) % 12] for i in range(12)]
        score_maj = _pearson_corr(rot, _KS_MAJOR)
        if score_maj > best_score:
            best_score = score_maj
            best_key = _KEY_NAMES_MAJ[tonic]
        score_min = _pearson_corr(rot, _KS_MINOR)
        if score_min > best_score:
            best_score = score_min
            best_key = _KEY_NAMES_MIN[tonic]

    return best_key if best_score >= 0.25 else ""


def _detect_bpm_from_mono(norm: list[float], sr: int) -> int | None:
    if len(norm) < sr or sr <= 0:
        return None
    hop = max(128, int(round(sr * 0.01)))  # 10 ms frame step -> 100 Hz envelope
    env_rate = sr / hop
    if len(norm) // hop < 120:
        return None

    # 1-pole low-pass emphasizing kick/bass onset weight (~240 Hz cutoff)
    # + 22 Hz envelope anti-aliasing filter before decimation to 100 Hz
    alpha = min(0.9, (2.0 * math.pi * 240.0) / (sr + 2.0 * math.pi * 240.0))
    beta_env = min(0.9, (2.0 * math.pi * 22.0) / (sr + 2.0 * math.pi * 22.0))
    lp = 0.0
    e_low = 0.0
    e_full = 0.0
    low_log: list[float] = []
    full_log: list[float] = []

    limit = min(len(norm), int(sr * 60))
    for i in range(limit):
        v = norm[i]
        lp += alpha * (v - lp)
        e_low += beta_env * (lp * lp - e_low)
        e_full += beta_env * (v * v - e_full)
        if (i + 1) % hop == 0:
            low_log.append(math.log1p(120.0 * math.sqrt(max(0.0, e_low))))
            full_log.append(math.log1p(120.0 * math.sqrt(max(0.0, e_full))))

    n_frames = len(full_log)
    if n_frames < 120:
        return None

    odf = [0.0] * n_frames
    for t in range(1, n_frames):
        dl = max(0.0, low_log[t] - low_log[t - 1])
        df = max(0.0, full_log[t] - full_log[t - 1])
        odf[t] = 1.6 * dl + df

    # Local adaptive mean subtraction (removes steady sustain while isolating beat transients)
    win = 10
    centered = [0.0] * n_frames
    for t in range(n_frames):
        lo = max(0, t - win)
        hi = min(n_frames, t + win + 1)
        local_mean = sum(odf[lo:hi]) / (hi - lo)
        centered[t] = max(0.0, odf[t] - local_mean)

    energy_sum = sum(x * x for x in centered)
    if energy_sum <= 1e-8:
        return None

    max_bpm_lag = int(round((env_rate * 60.0) / 35.0))
    min_bpm_lag = max(4, int(round((env_rate * 60.0) / 210.0)))
    max_lag = min(n_frames // 2, max_bpm_lag)
    if max_lag <= min_bpm_lag:
        return None

    acf = [0.0] * (max_lag + 2)
    for lag in range(min_bpm_lag, max_lag + 1):
        s = 0.0
        limit_i = n_frames - lag
        for i in range(limit_i):
            s += centered[i] * centered[i + lag]
        acf[lag] = s / max(1, limit_i)

    def _acf_interp(lag_f: float) -> float:
        if lag_f < min_bpm_lag or lag_f >= max_lag:
            return 0.0
        i0 = int(lag_f)
        frac = lag_f - i0
        return acf[i0] * (1.0 - frac) + acf[i0 + 1] * frac

    best_bpm_f = 0.0
    best_score = 0.0
    scores: list[tuple[float, float]] = []
    for step_idx in range(60 * 2, 175 * 2 + 1):
        bpm = step_idx / 2.0
        lag = (env_rate * 60.0) / bpm
        c1 = _acf_interp(lag)
        c2 = _acf_interp(lag * 2.0)
        c3 = _acf_interp(lag * 3.0)
        prior = math.exp(-0.5 * ((math.log2(bpm / 108.0)) / 0.62) ** 2)
        score = (c1 + 0.50 * c2 + 0.25 * c3) * (0.85 + 0.15 * prior)
        scores.append((bpm, score))
        if score > best_score:
            best_score = score
            best_bpm_f = bpm

    mean_acf = sum(acf[min_bpm_lag : max_lag + 1]) / max(1, max_lag - min_bpm_lag + 1)
    direct_best = _acf_interp((env_rate * 60.0) / max(1.0, best_bpm_f))
    if best_bpm_f <= 0.0 or direct_best < max(1e-7, mean_acf * 1.35):
        return None

    # Disambiguate true double-time vs half-time pulse
    if best_bpm_f < 82.0 and best_bpm_f * 2.0 <= 175.0:
        half_lag = (env_rate * 60.0) / (best_bpm_f * 2.0)
        if _acf_interp(half_lag) > 0.72 * direct_best:
            best_bpm_f *= 2.0
    elif best_bpm_f > 142.0:
        dbl_lag = (env_rate * 60.0) / (best_bpm_f * 0.5)
        if _acf_interp(dbl_lag) > 1.12 * direct_best:
            best_bpm_f *= 0.5

    return int(round(best_bpm_f))


def analyze_wav_bytes(data: bytes) -> dict[str, Any] | None:
    """Inspect PCM WAV bytes offline with Python stdlib for real BPM, Key & acoustic vibe."""
    try:
        with wave.open(io.BytesIO(data), "rb") as wf:
            channels = wf.getnchannels()
            sampwidth = wf.getsampwidth()
            framerate = wf.getframerate()
            nframes = wf.getnframes()
            duration = round(nframes / float(framerate), 2) if framerate > 0 else 0.0
            max_read = min(nframes, framerate * 60) if framerate > 0 else nframes
            raw = wf.readframes(max_read)
    except Exception:
        return None

    if not raw or sampwidth not in (1, 2, 3, 4) or channels <= 0:
        return {
            "durationSeconds": 0.0,
            "channels": 1,
            "sampleRate": 44100,
            "energyLabel": "unknown dynamics",
            "toneLabel": "unmeasured tonal profile",
            "paceLabel": "unmeasured tempo feel",
            "estimatedBpm": None,
            "estimatedKey": "",
            "vibeSummary": "Uploaded WAV audio (empty or compressed PCM subformat)",
        }

    norm: list[float]
    if sampwidth == 2:
        count = len(raw) // 2
        samples = struct.unpack(f"<{count}h", raw[: count * 2])
        if channels == 1:
            norm = [s / 32768.0 for s in samples]
        else:
            norm = [
                sum(samples[i : i + channels]) / (32768.0 * channels)
                for i in range(0, len(samples) - channels + 1, channels)
            ]
    elif sampwidth == 1:
        if channels == 1:
            norm = [(b - 128) / 128.0 for b in raw]
        else:
            norm = [
                sum(raw[i + c] - 128 for c in range(channels)) / (128.0 * channels)
                for i in range(0, len(raw) - channels + 1, channels)
            ]
    else:
        step_bytes = sampwidth * channels
        total_frames = len(raw) // step_bytes
        norm = []
        scale = float(1 << (8 * sampwidth - 1))
        for f_idx in range(total_frames):
            base = f_idx * step_bytes
            ch_sum = 0.0
            for c_idx in range(channels):
                off = base + c_idx * sampwidth
                val = int.from_bytes(raw[off : off + sampwidth], "little", signed=True)
                ch_sum += val / scale
            norm.append(ch_sum / channels)

    if not norm:
        return None

    n = len(norm)
    rms = math.sqrt(sum(x * x for x in norm) / n)
    peak = max(abs(x) for x in norm) or 1e-6
    zcr = sum(1 for i in range(1, n) if (norm[i] >= 0) != (norm[i - 1] >= 0)) / max(1, n - 1)
    bright_hz_est = zcr * (framerate / 2.0)

    # Measure short-term syllabic/onset envelope variance (speech vs steady sustained vs percussive)
    hop = max(1, int(framerate * 0.02))
    env_vals: list[float] = []
    for pos in range(0, n, hop):
        end_p = min(n, pos + hop)
        if end_p > pos:
            seg = norm[pos:end_p]
            env_vals.append(math.sqrt(sum(v * v for v in seg) / (end_p - pos)))
    env_mean = (sum(env_vals) / len(env_vals)) if env_vals else 0.0
    env_std = math.sqrt(sum((e - env_mean) ** 2 for e in env_vals) / max(1, len(env_vals))) if env_vals else 0.0
    mod_depth = env_std / max(env_mean, 1e-6) if env_vals else 0.0

    estimated_bpm = _detect_bpm_from_mono(norm, framerate)
    estimated_key = _detect_key_from_mono(norm, framerate)

    if rms < 0.04:
        energy_label = "intimate / quiet dynamics"
    elif rms < 0.14:
        energy_label = "balanced / mid-energy"
    else:
        energy_label = "punchy / high-energy"

    if peak / max(rms, 1e-6) > 6.5 and rms >= 0.03:
        energy_label += " (wide dynamics)"

    if bright_hz_est < 650:
        tone_label = "warm / low-end focused"
    elif bright_hz_est < 1600:
        tone_label = "balanced midrange"
    else:
        tone_label = "bright / crisp top-end"

    if mod_depth > 0.75 and 400 <= bright_hz_est <= 2600 and estimated_bpm is None:
        pace_label = "speech / vocal cadence"
    elif mod_depth < 0.18 and bright_hz_est > 2400 and not estimated_key:
        pace_label = "broadband / ambient texture"
    elif estimated_bpm is not None:
        if estimated_bpm < 84:
            pace_label = "slow / atmospheric"
        elif estimated_bpm <= 116:
            pace_label = "mid-tempo groove"
        else:
            pace_label = "driving / upbeat pulse"
    else:
        pace_label = "steady groove"

    head_parts: list[str] = []
    if estimated_bpm is not None:
        head_parts.append(f"{estimated_bpm} BPM")
    if estimated_key:
        head_parts.append(estimated_key)
    head_parts.extend([pace_label, tone_label, energy_label])
    vibe_summary = " · ".join(head_parts)
    if duration > 0:
        vibe_summary += f" ({duration:.1f}s {'stereo' if channels > 1 else 'mono'})"

    return {
        "durationSeconds": duration,
        "channels": channels,
        "sampleRate": framerate,
        "energyLabel": energy_label,
        "toneLabel": tone_label,
        "paceLabel": pace_label,
        "estimatedBpm": estimated_bpm,
        "estimatedKey": estimated_key,
        "vibeSummary": vibe_summary,
    }


def sections_to_lyrics_text(sections: list[dict[str, Any]]) -> tuple[str, list[str]]:
    """Convert structured sections into unified lyricsText and lockedLines list."""
    blocks: list[str] = []
    locked: list[str] = []
    for sec in sections:
        name = (sec.get("name") or "Section").strip()
        lines_txt: list[str] = []
        for item in sec.get("lines", []):
            txt = (item.get("text") or "").rstrip()
            lines_txt.append(txt)
            if item.get("locked") and txt.strip():
                locked.append(txt.strip())
        body = "\n".join(lines_txt).rstrip()
        blocks.append(f"[{name}]\n{body}" if body else f"[{name}]\n")
    return "\n\n".join(blocks).strip() + ("\n" if blocks else ""), locked


def lyrics_text_to_sections(lyrics_text: str, locked_lines: list[str]) -> list[dict[str, Any]]:
    """Parse unified lyricsText with [Section] headers into structured sections."""
    locked_set = {line.strip() for line in locked_lines if line.strip()}
    sections: list[dict[str, Any]] = []
    current_name = "Verse 1"
    current_lines: list[dict[str, Any]] = []
    sec_idx = 0
    line_idx = 0

    for raw in lyrics_text.splitlines():
        stripped = raw.strip()
        m = re.fullmatch(r"\[([^\]]+)\]", stripped)
        if m:
            if current_lines or sections:
                if current_lines or current_name:
                    sections.append(
                        {
                            "id": f"sec_{sec_idx}",
                            "name": current_name,
                            "lines": current_lines or [{"id": f"line_{line_idx}", "text": "", "locked": False}],
                        }
                    )
                    sec_idx += 1
                    line_idx += 1
            current_name = m.group(1).strip() or f"Section {sec_idx + 1}"
            current_lines = []
        else:
            current_lines.append(
                {
                    "id": f"line_{line_idx}",
                    "text": raw.rstrip(),
                    "locked": stripped in locked_set and bool(stripped),
                }
            )
            line_idx += 1

    if current_lines or not sections:
        sections.append(
            {
                "id": f"sec_{sec_idx}",
                "name": current_name,
                "lines": current_lines or [{"id": f"line_{line_idx}", "text": "", "locked": False}],
            }
        )
    return sections


def default_project_payload(title: str = "", project_id: str | None = None) -> dict[str, Any]:
    now = _utc_now()
    pid = project_id or f"song_{uuid.uuid4().hex[:8]}"
    return {
        "schemaVersion": 2,
        "id": pid,
        "createdAt": now,
        "updatedAt": now,
        "brief": {
            "title": title,
            "subject": "",
            "perspective": "First person (I)",
            "narrative": "",
            "emotionalDirection": "",
            "emotionalIntensity": "Medium",
            "syllableTarget": 8,
            "acceptedReferences": "",
        },
        "instrumental": {
            "relativePath": None,
            "displayName": None,
            "sizeBytes": None,
            "sha256": None,
            "estimatedBpm": None,
            "estimatedKey": "",
            "manualBpm": "",
            "manualKey": "",
            "loopStart": None,
            "loopEnd": None,
            "durationSeconds": None,
            "vibeSummary": "",
            "userLockedVibe": False,
            "lyricsText": "",
            "analysis": None,
            "status": "none",
        },
        "lyricsText": "",
        "lockedLines": [],
        "audioReferences": [],
        "imageReference": None,
        "activeLyricistId": None,
        "activeLyricistIds": [],
        "sections": [],
    }


def _parse_bpm_key_from_vibe(vibe_text: str) -> tuple[int | None, str]:
    text = str(vibe_text or "").strip()
    if not text:
        return None, ""
    parsed_bpm: int | None = None
    m_bpm = re.search(r"\b(\d{2,3})\s*BPM\b", text, re.IGNORECASE)
    if m_bpm:
        val = int(m_bpm.group(1))
        if 35 <= val <= 240:
            parsed_bpm = val
    parsed_key = ""
    m_key = re.search(
        r"(?:^|[·|,;/\s])([A-G](?:#|b)?\s+(?:maj(?:or)?|min(?:or)?)|[A-G](?:#|b)?m(?=$|[·|,;/\s]))",
        text,
        re.IGNORECASE,
    )
    if m_key:
        token = re.sub(r"\s+", " ", m_key.group(1).strip())
        if len(token) >= 2 and token[1] in ("#", "b"):
            note = token[0].upper() + token[1]
            rest = token[2:].strip()
        else:
            note = token[0].upper()
            rest = token[1:].strip()
        if rest.lower() in ("m", "min", "minor"):
            parsed_key = f"{note} min"
        elif rest.lower() in ("maj", "major"):
            parsed_key = f"{note} maj"
        else:
            parsed_key = token
    return parsed_bpm, parsed_key


def _decode_text_bytes(data: bytes) -> str:
    if not data:
        return ""
    if data.startswith(b"\xef\xbb\xbf"):
        return data[3:].decode("utf-8", errors="replace")
    if data.startswith(b"\xff\xfe") or data.startswith(b"\xfe\xff"):
        return data.decode("utf-16", errors="replace")
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        return data.decode("cp1252", errors="replace")


def _clean_text_format(filename: str, raw_text: str) -> str:
    ext = Path(filename or "").suffix.lower()
    text = raw_text.replace("\r\n", "\n").replace("\r", "\n").lstrip("\ufeff")

    if ext == ".rtf" or text.lstrip().startswith("{\\rtf"):
        text = re.sub(r"\\par\b", "\n", text)
        text = re.sub(r"\\line\b", "\n", text)
        text = re.sub(r"\\'[0-9a-fA-F]{2}", " ", text)
        text = re.sub(r"\\[a-zA-Z]+-?\d*\s?", "", text)
        text = text.replace("{", "").replace("}", "")
    elif ext == ".lrc":
        cleaned_lines = []
        for ln in text.splitlines():
            stripped = re.sub(r"\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]", "", ln).strip()
            if stripped and not re.fullmatch(r"\[(ti|ar|al|by|offset|re|ve):.*\]", stripped, re.IGNORECASE):
                cleaned_lines.append(stripped)
        text = "\n".join(cleaned_lines)
    elif ext in (".srt", ".vtt"):
        cleaned_lines = []
        for ln in text.splitlines():
            s = ln.strip()
            if not s or s.upper() == "WEBVTT" or re.fullmatch(r"\d+", s):
                continue
            if "-->" in s:
                continue
            cleaned_lines.append(re.sub(r"<[^>]+>", "", s))
        text = "\n".join(cleaned_lines)
    elif ext == ".json":
        try:
            obj = json.loads(text)
            collected: list[str] = []

            def _walk(v: Any) -> None:
                if isinstance(v, str) and v.strip():
                    collected.append(v.strip())
                elif isinstance(v, list):
                    for item in v:
                        _walk(item)
                elif isinstance(v, dict):
                    for k, val in v.items():
                        if str(k).lower() in ("lyric", "lyrics", "lyricstext", "text", "lines", "verse", "chorus", "content"):
                            _walk(val)

            _walk(obj)
            if collected:
                text = "\n".join(collected)
        except Exception:
            pass
    elif ext in (".html", ".htm", ".xml"):
        text = re.sub(r"<(br|p|div|li|tr)[^>]*>", "\n", text, flags=re.IGNORECASE)
        text = html.unescape(re.sub(r"<[^>]+>", " ", text))

    return "\n".join(ln.rstrip() for ln in text.splitlines()).strip()


def _extract_embedded_image_text_and_dims(filename: str, data: bytes) -> tuple[str, tuple[int, int] | None]:
    """Extract embedded text (SVG, PNG tEXt/iTXt/zTXt, JPEG COM) and dimensions in pure Python stdlib."""
    ext = Path(filename or "").suffix.lower()
    extracted_parts: list[str] = []
    dims: tuple[int, int] | None = None

    # SVG XML text elements
    if ext == ".svg" or b"<svg" in data[:1024].lower():
        raw_svg = _decode_text_bytes(data)
        text_nodes = re.findall(r"<(?:text|tspan)[^>]*>(.*?)</(?:text|tspan)>", raw_svg, flags=re.IGNORECASE | re.DOTALL)
        for node in text_nodes:
            clean_node = html.unescape(re.sub(r"<[^>]+>", " ", node)).strip()
            if clean_node:
                extracted_parts.append(clean_node)
        mw = re.search(r'\bwidth=["\'](\d+)', raw_svg)
        mh = re.search(r'\bheight=["\'](\d+)', raw_svg)
        if mw and mh:
            dims = (int(mw.group(1)), int(mh.group(1)))

    # PNG dimensions + tEXt / iTXt / zTXt chunks
    elif data.startswith(b"\x89PNG\r\n\x1a\n") and len(data) >= 24:
        pos = 8
        while pos + 8 <= len(data):
            chunk_len = int.from_bytes(data[pos : pos + 4], "big")
            chunk_type = data[pos + 4 : pos + 8]
            chunk_start = pos + 8
            chunk_end = chunk_start + chunk_len
            if chunk_end > len(data):
                break
            payload = data[chunk_start:chunk_end]
            if chunk_type == b"IHDR" and len(payload) >= 8:
                dims = (int.from_bytes(payload[0:4], "big"), int.from_bytes(payload[4:8], "big"))
            elif chunk_type == b"tEXt" and b"\x00" in payload:
                _, txt_bytes = payload.split(b"\x00", 1)
                val = _decode_text_bytes(txt_bytes).strip()
                if val:
                    extracted_parts.append(val)
            elif chunk_type == b"zTXt" and b"\x00" in payload:
                _, rest = payload.split(b"\x00", 1)
                if len(rest) >= 2:
                    try:
                        val = _decode_text_bytes(zlib.decompress(rest[1:])).strip()
                        if val:
                            extracted_parts.append(val)
                    except Exception:
                        pass
            elif chunk_type == b"iTXt" and b"\x00" in payload:
                parts = payload.split(b"\x00", 5)
                if len(parts) >= 6:
                    raw_i = parts[5]
                    val = _decode_text_bytes(raw_i).strip()
                    if val:
                        extracted_parts.append(val)
            if chunk_type == b"IEND":
                break
            pos = chunk_end + 4

    # JPEG dimensions + COM comments
    elif data.startswith(b"\xff\xd8"):
        pos = 2
        while pos + 4 <= len(data):
            if data[pos] != 0xFF:
                pos += 1
                continue
            marker = data[pos + 1]
            if marker in (0xD8, 0xD9, 0x01) or (0xD0 <= marker <= 0xD7):
                pos += 2
                continue
            seg_len = int.from_bytes(data[pos + 2 : pos + 4], "big")
            seg_end = pos + 2 + seg_len
            if seg_end > len(data) or seg_len < 2:
                break
            seg = data[pos + 4 : seg_end]
            if marker == 0xFE:
                val = _decode_text_bytes(seg).strip()
                if val:
                    extracted_parts.append(val)
            elif marker in (0xC0, 0xC1, 0xC2) and len(seg) >= 5 and dims is None:
                h = int.from_bytes(seg[1:3], "big")
                w = int.from_bytes(seg[3:5], "big")
                dims = (w, h)
            pos = seg_end

    # BMP dimensions
    elif data.startswith(b"BM") and len(data) >= 26:
        w = int.from_bytes(data[18:22], "little", signed=True)
        h = abs(int.from_bytes(data[22:26], "little", signed=True))
        if w > 0 and h > 0:
            dims = (w, h)

    # GIF dimensions
    elif (data.startswith(b"GIF87a") or data.startswith(b"GIF89a")) and len(data) >= 10:
        w = int.from_bytes(data[6:8], "little")
        h = int.from_bytes(data[8:10], "little")
        if w > 0 and h > 0:
            dims = (w, h)

    # WebP dimensions (VP8X / VP8L / VP8)
    elif data.startswith(b"RIFF") and len(data) >= 30 and data[8:12] == b"WEBP":
        chunk_id = data[12:16]
        if chunk_id == b"VP8X" and len(data) >= 30:
            w = int.from_bytes(data[24:27], "little") + 1
            h = int.from_bytes(data[27:30], "little") + 1
            dims = (w, h)
        elif chunk_id == b"VP8L" and len(data) >= 25 and data[20] == 0x2F:
            bits = int.from_bytes(data[21:25], "little")
            dims = ((bits & 0x3FFF) + 1, ((bits >> 14) & 0x3FFF) + 1)
        elif chunk_id == b"VP8 " and len(data) >= 30 and data[23:26] == b"\x9d\x01\x2a":
            w = int.from_bytes(data[26:28], "little") & 0x3FFF
            h = int.from_bytes(data[28:30], "little") & 0x3FFF
            dims = (w, h)

    return "\n".join(p for p in extracted_parts if p).strip(), dims


def _analyze_image_bytes_fallback(
    filename: str,
    sample_bytes: bytes,
    content_type: str | None = None,
) -> dict[str, Any]:
    """Produce visual mood/palette/dimension metadata for ANY image format even if browser canvas decode fails."""
    clean_name = Path(filename or "artwork").name
    ext = Path(clean_name).suffix.lower().lstrip(".") or "image"
    embedded_txt, dims = _extract_embedded_image_text_and_dims(clean_name, sample_bytes)
    width = dims[0] if dims else None
    height = dims[1] if dims else None

    brightness_label = "atmospheric lighting"
    palette_label = f"{ext.upper()} visual artwork"
    contrast_label = "layered artwork texture"

    # Extract color cues from SVG markup if present
    if ext == "svg" or b"<svg" in sample_bytes[:1024].lower():
        raw_svg = _decode_text_bytes(sample_bytes)
        hex_colors = re.findall(r"#([0-9a-fA-F]{6})\b", raw_svg)
        if hex_colors:
            lumas: list[float] = []
            warm_hits = 0
            cool_hits = 0
            for hx in hex_colors[:24]:
                r = int(hx[0:2], 16)
                g = int(hx[2:4], 16)
                b = int(hx[4:6], 16)
                lumas.append(0.2126 * r + 0.7152 * g + 0.0722 * b)
                if r > b + 24:
                    warm_hits += 1
                elif b > r + 24:
                    cool_hits += 1
            avg_l = sum(lumas) / len(lumas)
            brightness_label = (
                "dark / nocturnal shadow"
                if avg_l < 64
                else "moody / dim atmosphere"
                if avg_l < 115
                else "bright / radiant clarity"
                if avg_l > 180
                else "twilight / balanced lighting"
            )
            if cool_hits > warm_hits:
                palette_label = "cool midnight blue & cyan"
            elif warm_hits > cool_hits:
                palette_label = "warm amber & crimson glow"
            contrast_label = "crisp vector illustration"
    elif len(sample_bytes) >= 64:
        tail = sample_bytes[min(len(sample_bytes), 64):min(len(sample_bytes), 4096)] or sample_bytes
        mean_b = sum(tail) / max(1, len(tail))
        var_b = sum((x - mean_b) ** 2 for x in tail) / max(1, len(tail))
        std_b = math.sqrt(var_b)
        if mean_b < 88:
            brightness_label = "dark / moody shadow"
        elif mean_b > 170:
            brightness_label = "bright / crisp exposure"
        else:
            brightness_label = "twilight / balanced atmosphere"
        contrast_label = "high-contrast dramatic" if std_b > 72 else "textured painterly mood"
        stem_words = [w for w in re.split(r"[_\-\s.]+", Path(clean_name).stem) if len(w) >= 3]
        if stem_words:
            palette_label = f"inspired by \"{' '.join(stem_words[:5])}\""

    dims_text = f"({width}x{height})" if width and height else ""
    embed_note = f' · Motif text: "{embedded_txt[:100]}"' if embedded_txt else ""
    ctype_note = f" [{content_type.split(';')[0].strip()}]" if content_type and "/" in content_type else ""
    description = f"{brightness_label} · {palette_label} · {contrast_label}{ctype_note}{embed_note}"
    vibe_summary = f"{description} {dims_text}".strip()[:280]
    return {
        "width": width,
        "height": height,
        "dimensionsText": dims_text,
        "description": description[:280],
        "regionNotes": {},
        "brightnessLabel": brightness_label,
        "paletteLabel": palette_label,
        "contrastLabel": contrast_label,
        "vibeSummary": vibe_summary,
    }


def _clamp_and_describe_crop(crop_raw: Any) -> dict[str, Any]:
    if not isinstance(crop_raw, dict):
        return {"zoom": 1, "panX": 0, "panY": 0, "summary": "Full uncropped image (1.0x)"}
    try:
        z = float(crop_raw.get("zoom", 1) or 1)
    except (TypeError, ValueError):
        z = 1.0
    z = max(1.0, min(4.0, z))
    if z <= 1.001:
        return {"zoom": 1, "panX": 0, "panY": 0, "summary": "Full uncropped image (1.0x)"}
    max_pan = max(0.0, (z - 1.0) / 2.0)
    try:
        px = float(crop_raw.get("panX", 0) or 0)
    except (TypeError, ValueError):
        px = 0.0
    try:
        py = float(crop_raw.get("panY", 0) or 0)
    except (TypeError, ValueError):
        py = 0.0
    px = max(-max_pan, min(max_pan, px))
    py = max(-max_pan, min(max_pan, py))
    horiz = "left edge" if px > max_pan * 0.25 else ("right edge" if px < -max_pan * 0.25 else "horizontal center")
    vert = "top area" if py > max_pan * 0.25 else ("bottom area" if py < -max_pan * 0.25 else "vertical center")
    region = f"{vert}, {horiz}" if (vert != "vertical center" or horiz != "horizontal center") else "center"
    return {
        "zoom": round(z, 4),
        "panX": round(px, 4),
        "panY": round(py, 4),
        "summary": f"Zoomed {z:.2f}x focused on {region} (panX={px:+.3f}, panY={py:+.3f})",
    }


def _normalize_meta_order(order_raw: Any) -> list[str]:
    if isinstance(order_raw, list) and len(order_raw) == 2:
        clean = [str(x or "").strip().lower() for x in order_raw]
        if set(clean) == {"filename", "description"}:
            return clean
    return ["filename", "description"]


def _normalize_meta_layout(layout_raw: Any, legacy_order: Any = None) -> dict[str, list[str]]:
    valid = ("title", "filename", "description")
    seen: set[str] = set()

    def _pick(items: Any) -> list[str]:
        out: list[str] = []
        if isinstance(items, list):
            for x in items:
                k = str(x or "").strip().lower()
                if k in valid and k not in seen:
                    seen.add(k)
                    out.append(k)
        return out

    if isinstance(layout_raw, dict):
        above = _pick(layout_raw.get("above"))
        below = _pick(layout_raw.get("below"))
        for k in valid:
            if k not in seen:
                seen.add(k)
                below.append(k)
        return {"above": above, "below": below}

    legacy = _normalize_meta_order(legacy_order)
    return {"above": [], "below": ["title", *legacy]}


def _meta_order_from_layout(layout: dict[str, list[str]]) -> list[str]:
    combined = [k for k in ([*(layout.get("above") or []), *(layout.get("below") or [])]) if k in ("filename", "description")]
    if set(combined) == {"filename", "description"} and len(combined) == 2:
        return combined
    return ["filename", "description"]


def _windows_winrt_ocr(image_path: Path) -> str:
    """Invoke built-in Windows 11 Windows.Media.Ocr cleanly at $0 offline cost when running on Windows."""
    if os.name != "nt" or not image_path.is_file():
        return ""
    ps_script = r"""
param([string]$ImgPath)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]
function Await($WinRtTask, $ResultType) {
    $netTask = $asTaskGeneric.MakeGenericMethod($ResultType).Invoke($null, @($WinRtTask))
    $netTask.Wait(-1) | Out-Null
    $netTask.Result
}
$file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($ImgPath)) ([Windows.Storage.StorageFile])
$stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
$decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if ($null -eq $engine) { exit 0 }
$ocrResult = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
$lines = @()
foreach ($ln in $ocrResult.Lines) { $lines += $ln.Text }
$lines -join "`n"
""".strip()
    try:
        proc = subprocess.run(
            ["powershell", "-NoProfile", "-NonInteractive", "-Command", ps_script, str(image_path)],
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )
        if proc.returncode == 0 and proc.stdout.strip():
            return proc.stdout.strip()[:6000]
    except Exception:
        pass
    return ""


def analyze_lyricist_samples(
    sample_lyrics: str,
    style_notes: str = "",
    personality: str = "",
    reference_lyrics: list[dict[str, Any]] | None = None,
) -> str:
    """Distill offline stylistic/cadence traits from Personality + ALL Reference Lyrics & Images for Qwen3-4B."""
    combined_chunks: list[str] = []
    image_vibes: list[str] = []
    total_refs = 0
    for ref in (reference_lyrics or []):
        if not isinstance(ref, dict):
            continue
        total_refs += 1
        src = str(ref.get("source") or "manual").strip().lower()
        if src == "image":
            v = str(ref.get("vibeSummary") or "").strip()
            if v:
                image_vibes.append(v)
            ocr = str(ref.get("ocrText") or "").strip()
            txt = ocr or str(ref.get("text") or "").strip()
            if txt and txt != v:
                combined_chunks.append(txt)
        else:
            txt = str(ref.get("text") or "").strip()
            if txt:
                combined_chunks.append(txt)

    if not combined_chunks and (sample_lyrics or "").strip():
        combined_chunks.append((sample_lyrics or "").strip())
    full_samples = "\n\n".join(combined_chunks)
    directive = (personality or style_notes or "").strip()

    raw_lines = [
        ln.strip()
        for ln in full_samples.splitlines()
        if ln.strip() and not re.fullmatch(r"\[[^\]]+\]", ln.strip())
    ]
    if not raw_lines:
        base_parts = []
        if image_vibes:
            base_parts.append(f"Visual mood: {'; '.join(image_vibes[:3])}")
        if directive:
            base_parts.append(directive[:160])
        return " · ".join(base_parts) if base_parts else "Custom lyrics persona"

    word_counts = [len(re.findall(r"[A-Za-z0-9']+", ln)) for ln in raw_lines]
    avg_words = sum(word_counts) / max(1, len(word_counts))
    if avg_words <= 5.5:
        cadence_label = f"concise, punchy phrasing (~{avg_words:.1f} words/line)"
    elif avg_words <= 8.5:
        cadence_label = f"balanced singable phrasing (~{avg_words:.1f} words/line)"
    else:
        cadence_label = f"expansive narrative phrasing (~{avg_words:.1f} words/line)"

    end_tails: list[str] = []
    for ln in raw_lines:
        words = re.findall(r"[A-Za-z]+", ln.lower())
        tail = words[-1][-2:] if words else ""
        end_tails.append(tail)

    rhyme_hits = 0
    for idx in range(len(end_tails)):
        if not end_tails[idx]:
            continue
        prev1 = end_tails[idx - 1] if idx - 1 >= 0 else ""
        prev2 = end_tails[idx - 2] if idx - 2 >= 0 else ""
        if end_tails[idx] == prev1 or end_tails[idx] == prev2:
            rhyme_hits += 1
    rhyme_ratio = rhyme_hits / max(1, len(raw_lines))
    if rhyme_ratio >= 0.45:
        rhyme_label = "tight end-rhyme structure"
    elif rhyme_ratio >= 0.2:
        rhyme_label = "natural conversational rhyme"
    else:
        rhyme_label = "free-flowing / slant-rhyme phrasing"

    has_sections = bool(re.search(r"^\s*\[[^\]]+\]\s*$", full_samples, re.MULTILINE))
    first_person = sum(len(re.findall(r"\b(i|i'm|i've|my|me|mine)\b", ln.lower())) for ln in raw_lines)
    perspective_label = (
        "intimate first-person voice" if first_person >= max(2, len(raw_lines) // 3) else "observational storytelling voice"
    )

    traits = [cadence_label, rhyme_label, perspective_label]
    if has_sections:
        traits.append("sectioned verse/chorus structure")
    ref_count = max(total_refs, len(combined_chunks))
    if ref_count > 1:
        traits.append(f"{ref_count} ref files")
    if image_vibes:
        traits.append(f"image mood: {image_vibes[0][:70]}")
    summary = " · ".join(traits)
    if directive:
        return f"{summary} · {directive[:110]}"
    return summary


class ProjectStore:
    def __init__(self, paths: AppPaths, session_manager: Any | None = None) -> None:
        self.paths = paths
        self.session_manager = session_manager
        self._io_lock = threading.RLock()

    def _is_managed_session(self, project_id: str) -> bool:
        if self.session_manager is None:
            return False
        return self.session_manager.resolve_session_dir(project_id) is not None

    def _subdir_name(self, project_id: str, kind: str) -> str:
        managed = self._is_managed_session(project_id)
        if kind == "instrumental":
            return "Main Instrumental" if managed else "media"
        if kind == "references":
            return "Audio References" if managed else "references"
        if kind == "artwork":
            return "Image References" if managed else "artwork"
        if kind == "images":
            return "Images" if managed else "artwork"
        return kind

    def _load_daw_session_if_present(self, pdir: Path) -> dict[str, Any] | None:
        dfile = pdir / "daw_session.json"
        if not dfile.is_file():
            return None
        try:
            raw = json.loads(dfile.read_text(encoding="utf-8"))
            return raw if isinstance(raw, dict) else None
        except Exception:
            return None

    def _write_project_json(self, pdir: Path, payload: dict[str, Any]) -> None:
        pdir.mkdir(parents=True, exist_ok=True)
        pfile = pdir / "project.json"
        tmp_file = pdir / f"project.json.{uuid.uuid4().hex[:8]}.tmp"
        raw_bytes = json.dumps(payload, indent=2, ensure_ascii=False).encode("utf-8")
        with open(tmp_file, "wb") as fh:
            fh.write(raw_bytes)
            fh.flush()
            try:
                os.fsync(fh.fileno())
            except OSError:
                pass
        tmp_file.replace(pfile)
        if self.session_manager is not None:
            pid = str(payload.get("id") or pdir.name)
            if self.session_manager.resolve_session_dir(pid) is not None:
                daw_sess = self._load_daw_session_if_present(pdir)
                self.session_manager.flush_session_to_disk(pid, payload, daw_session=daw_sess)

    def _project_dir(self, project_id: str) -> Path:
        safe_id = re.sub(r"[^A-Za-z0-9_-]+", "", project_id)
        if not safe_id or safe_id != project_id:
            raise ProjectError("Invalid project identifier.")
        if self.session_manager is not None:
            custom_dir = self.session_manager.resolve_session_dir(safe_id)
            if custom_dir is not None:
                return custom_dir
        return self.paths.projects_dir / safe_id

    def _inspect_instrumental(self, project_dir: Path, project: dict[str, Any]) -> dict[str, Any]:
        inst = dict(project.get("instrumental") or {})
        rel = inst.get("relativePath")
        if not rel:
            inst["status"] = "none"
            inst["statusMessage"] = "No instrumental uploaded."
            return inst

        target = (project_dir / rel).resolve()
        try:
            target.relative_to(project_dir.resolve())
        except ValueError:
            inst["status"] = "missing"
            inst["statusMessage"] = "Instrumental path escapes project folder."
            return inst

        if not target.is_file():
            inst["status"] = "missing"
            inst["statusMessage"] = f"Audio file missing at project path '{rel}'."
            return inst

        size = target.stat().st_size
        if size == 0:
            inst["status"] = "corrupted"
            inst["statusMessage"] = f"Audio file '{rel}' is 0 bytes."
            return inst

        inst["status"] = "ready"
        inst["statusMessage"] = "Ready"
        inst["sizeBytes"] = size
        return inst

    def _inspect_audio_references(self, project_dir: Path, project: dict[str, Any]) -> list[dict[str, Any]]:
        refs = project.get("audioReferences") or []
        inspected: list[dict[str, Any]] = []
        for item in refs[:MAX_AUDIO_REFERENCES]:
            ref = dict(item)
            rel = ref.get("relativePath")
            if not rel:
                ref["status"] = "missing"
                inspected.append(ref)
                continue
            target = (project_dir / rel).resolve()
            try:
                target.relative_to(project_dir.resolve())
            except ValueError:
                ref["status"] = "missing"
                inspected.append(ref)
                continue
            if not target.is_file():
                ref["status"] = "missing"
            elif target.stat().st_size == 0:
                ref["status"] = "corrupted"
            else:
                ref["status"] = "ready"
                ref["sizeBytes"] = target.stat().st_size
            inspected.append(ref)
        return inspected

    def _inspect_image_reference(self, project_dir: Path, project: dict[str, Any]) -> dict[str, Any] | None:
        img = project.get("imageReference")
        if not isinstance(img, dict) or not img.get("relativePath"):
            return None
        info = dict(img)
        norm_layout = _normalize_meta_layout(info.get("metaLayout"), info.get("metaOrder"))
        info["metaLayout"] = norm_layout
        info["metaOrder"] = _meta_order_from_layout(norm_layout)
        target = (project_dir / info["relativePath"]).resolve()
        try:
            target.relative_to(project_dir.resolve())
        except ValueError:
            info["status"] = "missing"
            return info
        if not target.is_file():
            info["status"] = "missing"
        elif target.stat().st_size == 0:
            info["status"] = "corrupted"
        else:
            info["status"] = "ready"
            info["sizeBytes"] = target.stat().st_size
        return info

    def list_projects(self) -> list[dict[str, Any]]:
        if not self.paths.projects_dir.exists():
            return []
        items: list[dict[str, Any]] = []
        for entry in sorted(self.paths.projects_dir.iterdir()):
            if not entry.is_dir():
                continue
            pfile = entry / "project.json"
            if not pfile.is_file():
                continue
            try:
                data = json.loads(pfile.read_text(encoding="utf-8"))
                inst = self._inspect_instrumental(entry, data)
                items.append(
                    {
                        "id": data.get("id", entry.name),
                        "title": (data.get("brief") or {}).get("title") or "Untitled Song",
                        "updatedAt": data.get("updatedAt", ""),
                        "hasInstrumental": bool(inst.get("relativePath")),
                        "instrumentalStatus": inst.get("status", "none"),
                    }
                )
            except Exception:
                items.append(
                    {
                        "id": entry.name,
                        "title": f"{entry.name} (Corrupted project.json)",
                        "updatedAt": "",
                        "hasInstrumental": False,
                        "instrumentalStatus": "corrupted",
                    }
                )
        seen_ids: set[str] = {str(x.get("id") or "") for x in items}
        if self.session_manager is not None:
            dash = self.session_manager.get_dashboard_state()
            active_id = dash.get("activeSessionId")
            for sess_entry in dash.get("recentSessions") or []:
                sid = str(sess_entry.get("id") or "")
                if not sid or sid in seen_ids:
                    continue
                seen_ids.add(sid)
                fp = Path(str(sess_entry.get("folderPath") or ""))
                title_lbl = str(sess_entry.get("sessionName") or fp.name or sid)
                if not sess_entry.get("connected"):
                    items.append(
                        {
                            "id": sid,
                            "title": f"{title_lbl} ({sess_entry.get('driveStatus') or 'Disconnected'})",
                            "updatedAt": sess_entry.get("lastSavedAt") or "",
                            "hasInstrumental": False,
                            "instrumentalStatus": "disconnected",
                            "folderPath": str(fp),
                            "driveStatus": sess_entry.get("driveStatus"),
                        }
                    )
                    continue
                pfile = fp / "project.json"
                if pfile.is_file():
                    try:
                        data = json.loads(pfile.read_text(encoding="utf-8"))
                        inst = self._inspect_instrumental(fp, data)
                        items.append(
                            {
                                "id": sid,
                                "title": (data.get("brief") or {}).get("title") or title_lbl,
                                "updatedAt": data.get("updatedAt", ""),
                                "hasInstrumental": inst.get("status") == "ready",
                                "instrumentalStatus": inst.get("status", "none"),
                                "folderPath": str(fp),
                                "driveStatus": "Ready",
                            }
                        )
                    except Exception:
                        pass
            if active_id and active_id not in seen_ids:
                act = dash.get("activeSession")
                if isinstance(act, dict) and act.get("isUnsaved"):
                    sp = self.session_manager.resolve_session_dir(active_id)
                    if sp and (sp / "project.json").is_file():
                        try:
                            data = json.loads((sp / "project.json").read_text(encoding="utf-8"))
                            inst = self._inspect_instrumental(sp, data)
                            items.append(
                                {
                                    "id": active_id,
                                    "title": "Untitled (Unsaved)",
                                    "updatedAt": data.get("updatedAt", ""),
                                    "hasInstrumental": inst.get("status") == "ready",
                                    "instrumentalStatus": inst.get("status", "none"),
                                    "isUnsaved": True,
                                }
                            )
                        except Exception:
                            pass

        items.sort(key=lambda x: x.get("updatedAt") or "", reverse=True)
        return items

    def create_project(self, title: str = "", project_id: str | None = None) -> dict[str, Any]:
        self.paths.ensure_managed_dirs()
        payload = default_project_payload(title=title.strip())
        if project_id:
            payload["id"] = str(project_id)
        pdir = self._project_dir(payload["id"])
        pdir.mkdir(parents=True, exist_ok=True)
        media_sub = self._subdir_name(payload["id"], "instrumental")
        (pdir / media_sub).mkdir(parents=True, exist_ok=True)
        self._write_project_json(pdir, payload)
        return self.load_project(payload["id"])

    def load_project(self, project_id: str) -> dict[str, Any]:
        pdir = self._project_dir(project_id)
        pfile = pdir / "project.json"
        if not pfile.is_file():
            raise ProjectError(f"Project '{project_id}' not found.")
        try:
            data = json.loads(pfile.read_text(encoding="utf-8"))
        except json.JSONDecodeError as exc:
            raise ProjectError(f"Project file '{pfile.name}' is corrupted JSON: {exc}") from exc

        # Ensure unified lyricsText and lockedLines exist even for v1 projects
        if "lyricsText" not in data:
            txt, locked = sections_to_lyrics_text(data.get("sections") or [])
            data["lyricsText"] = txt
            data.setdefault("lockedLines", locked)
        elif "lockedLines" not in data:
            data["lockedLines"] = []

        data["instrumental"] = self._inspect_instrumental(pdir, data)
        data["audioReferences"] = self._inspect_audio_references(pdir, data)
        data["imageReference"] = self._inspect_image_reference(pdir, data)
        raw_ids = data.get("activeLyricistIds")
        candidate_ids: list[str] = []
        if isinstance(raw_ids, list):
            for rid in raw_ids:
                s = str(rid or "").strip()
                if s and s not in candidate_ids and self.get_lyricist(s):
                    candidate_ids.append(s)
        elif data.get("activeLyricistId"):
            s = str(data.get("activeLyricistId") or "").strip()
            if s and self.get_lyricist(s):
                candidate_ids.append(s)
        data["activeLyricistIds"] = candidate_ids
        data["activeLyricistId"] = candidate_ids[0] if candidate_ids else None
        if isinstance(data.get("sheets"), list):
            norm_sheets: list[dict[str, Any]] = []
            for idx, s in enumerate(data["sheets"][:3]):
                if not isinstance(s, dict):
                    continue
                snum = int(s.get("sheetNumber") or (idx + 1))
                entry: dict[str, Any] = {
                    "id": str(s.get("id") or f"sheet-{snum}"),
                    "sheetNumber": snum,
                    "lyricsText": str(s.get("lyricsText") or ""),
                    "lockedLines": [str(x).strip() for x in (s.get("lockedLines") or []) if str(x).strip()],
                    "width": s.get("width"),
                    "minimized": bool(s.get("minimized")),
                    "minimizedAt": s.get("minimizedAt"),
                }
                if "title" in s and s["title"] is not None:
                    entry["title"] = str(s["title"])[:120]
                norm_sheets.append(entry)
            data["sheets"] = norm_sheets
        return data

    def save_project(self, project_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        with self._io_lock:
            return self._save_project_locked(project_id, payload)

    def _save_project_locked(self, project_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        pdir = self._project_dir(project_id)
        if not pdir.exists():
            raise ProjectError(f"Project '{project_id}' does not exist.")

        existing = self.load_project(project_id)
        merged = dict(existing)

        # Preserve locked lines on sections-based saves (v1 compatibility)
        existing_locked_ids: dict[str, str] = {}
        for sec in existing.get("sections", []):
            for line in sec.get("lines", []):
                if line.get("id") and line.get("locked"):
                    existing_locked_ids[line["id"]] = line.get("text", "")

        if isinstance(payload.get("brief"), dict):
            merged["brief"] = payload["brief"]

        if isinstance(payload.get("lyricsText"), str):
            lyrics_text = payload["lyricsText"]
            locked_lines = payload.get("lockedLines")
            if not isinstance(locked_lines, list):
                locked_lines = existing.get("lockedLines") or []
            clean_locked = [str(x).strip() for x in locked_lines if str(x).strip()]

            # Enforce locked-line preservation: any line present in BOTH existing lockedLines and
            # incoming lockedLines must remain present in lyricsText (prevent silent AI overwrite)
            existing_locked_set = {str(x).strip() for x in (existing.get("lockedLines") or []) if str(x).strip()}
            still_locked = [l for l in clean_locked if l in existing_locked_set]
            current_lines_set = {ln.strip() for ln in lyrics_text.splitlines() if ln.strip()}
            for must_keep in still_locked:
                if must_keep not in current_lines_set:
                    lyrics_text = lyrics_text.rstrip() + ("\n" if lyrics_text.strip() else "") + must_keep + "\n"

            merged["lyricsText"] = lyrics_text
            merged["lockedLines"] = clean_locked
            merged["sections"] = lyrics_text_to_sections(lyrics_text, clean_locked)
        elif isinstance(payload.get("sections"), list):
            sections = payload["sections"]
            for sec in sections:
                for line in sec.get("lines", []):
                    lid = line.get("id")
                    if lid in existing_locked_ids and line.get("locked"):
                        line["text"] = existing_locked_ids[lid]
            merged["sections"] = sections
            txt, locked = sections_to_lyrics_text(sections)
            merged["lyricsText"] = txt
            merged["lockedLines"] = locked

        if isinstance(payload.get("sheets"), list):
            saved_sheets: list[dict[str, Any]] = []
            for idx, s in enumerate(payload["sheets"][:3]):
                if not isinstance(s, dict):
                    continue
                snum = int(s.get("sheetNumber") or (idx + 1))
                sh_obj: dict[str, Any] = {
                    "id": str(s.get("id") or f"sheet-{snum}"),
                    "sheetNumber": snum,
                    "lyricsText": str(s.get("lyricsText") or "")[:60000],
                    "lockedLines": [str(x).strip() for x in (s.get("lockedLines") or []) if str(x).strip()],
                    "width": s.get("width"),
                    "minimized": bool(s.get("minimized")),
                    "minimizedAt": s.get("minimizedAt"),
                }
                if "title" in s and s["title"] is not None:
                    sh_obj["title"] = str(s["title"])[:120]
                saved_sheets.append(sh_obj)
            if saved_sheets:
                merged["sheets"] = saved_sheets

        if isinstance(payload.get("instrumental"), dict):
            inst = dict(existing.get("instrumental") or {})
            for k in (
                "manualBpm",
                "manualKey",
                "estimatedBpm",
                "estimatedKey",
                "loopStart",
                "loopEnd",
                "durationSeconds",
            ):
                if k in payload["instrumental"]:
                    inst[k] = payload["instrumental"][k]
            if "vibeSummary" in payload["instrumental"]:
                clean_vibe = str(payload["instrumental"].get("vibeSummary") or "").strip()[:300]
                inst["vibeSummary"] = clean_vibe
                if isinstance(inst.get("analysis"), dict):
                    an = dict(inst["analysis"])
                    an["vibeSummary"] = clean_vibe
                    inst["analysis"] = an
            if "userLockedVibe" in payload["instrumental"]:
                inst["userLockedVibe"] = bool(payload["instrumental"]["userLockedVibe"])
            if "lyricsText" in payload["instrumental"]:
                raw_inst_notes = str(payload["instrumental"].get("lyricsText") or "").replace("\r\n", "\n")[:24000]
                inst["lyricsText"] = raw_inst_notes if raw_inst_notes.strip() else ""
            merged["instrumental"] = inst

        if isinstance(payload.get("imageReference"), dict) and isinstance(merged.get("imageReference"), dict):
            stored_img = dict(merged["imageReference"])
            in_img = payload["imageReference"]
            if "crop" in in_img:
                stored_img["crop"] = _clamp_and_describe_crop(in_img["crop"])
            if "metaLayout" in in_img:
                norm_layout = _normalize_meta_layout(in_img["metaLayout"], stored_img.get("metaOrder"))
                stored_img["metaLayout"] = norm_layout
                stored_img["metaOrder"] = _meta_order_from_layout(norm_layout)
            elif "metaOrder" in in_img:
                norm_order = _normalize_meta_order(in_img["metaOrder"])
                stored_img["metaOrder"] = norm_order
                stored_img["metaLayout"] = _normalize_meta_layout(None, norm_order)
            in_analysis = in_img.get("analysis") if isinstance(in_img.get("analysis"), dict) else {}
            if "description" in in_img or "description" in in_analysis or "userLockedDescription" in in_img:
                raw_desc = in_img.get("description") if "description" in in_img else in_analysis.get("description")
                if isinstance(raw_desc, str):
                    clean_desc = raw_desc.strip()[:1500]
                    stored_analysis = dict(stored_img.get("analysis") or {})
                    dims_text = str(stored_analysis.get("dimensionsText") or "").strip()
                    if not dims_text and stored_analysis.get("width") and stored_analysis.get("height"):
                        dims_text = f"({stored_analysis['width']}x{stored_analysis['height']})"
                    stored_analysis["description"] = clean_desc
                    stored_analysis["vibeSummary"] = f"{clean_desc} {dims_text}".strip()[:600]
                    stored_img["analysis"] = stored_analysis
                if "userLockedDescription" in in_img:
                    stored_img["userLockedDescription"] = bool(in_img["userLockedDescription"])
            merged["imageReference"] = stored_img

        if isinstance(payload.get("audioReferences"), list) and isinstance(merged.get("audioReferences"), list):
            incoming_by_id: dict[str, dict[str, Any]] = {}
            for item in payload["audioReferences"]:
                if isinstance(item, dict) and item.get("id"):
                    incoming_by_id[str(item["id"])] = item
            if incoming_by_id:
                updated_refs = []
                for ref_item in merged["audioReferences"]:
                    rid = str(ref_item.get("id") or "") if isinstance(ref_item, dict) else ""
                    inc = incoming_by_id.get(rid)
                    if isinstance(ref_item, dict) and inc is not None:
                        copy_item = dict(ref_item)
                        if "lyricsText" in inc or "attachedLyrics" in inc:
                            raw_txt = inc.get("lyricsText") if "lyricsText" in inc else inc.get("attachedLyrics")
                            copy_item["lyricsText"] = str(raw_txt or "").replace("\r\n", "\n")[:24000]
                        in_an = inc.get("analysis") if isinstance(inc.get("analysis"), dict) else {}
                        if "vibeSummary" in inc or "vibeSummary" in in_an or "userLockedVibe" in inc:
                            stored_an = dict(copy_item.get("analysis") or {})
                            if "vibeSummary" in inc or "vibeSummary" in in_an:
                                raw_v = inc.get("vibeSummary") if "vibeSummary" in inc else in_an.get("vibeSummary")
                                stored_an["vibeSummary"] = str(raw_v or "").strip()[:300]
                            if "estimatedBpm" in inc or "estimatedBpm" in in_an:
                                stored_an["estimatedBpm"] = inc.get("estimatedBpm") if "estimatedBpm" in inc else in_an.get("estimatedBpm")
                            if "estimatedKey" in inc or "estimatedKey" in in_an:
                                stored_an["estimatedKey"] = str((inc.get("estimatedKey") if "estimatedKey" in inc else in_an.get("estimatedKey")) or "")[:32]
                            copy_item["analysis"] = stored_an
                        if "userLockedVibe" in inc:
                            copy_item["userLockedVibe"] = bool(inc["userLockedVibe"])
                        if "userClearedVibe" in inc:
                            copy_item["userClearedVibe"] = bool(inc["userClearedVibe"])
                        updated_refs.append(copy_item)
                    else:
                        updated_refs.append(ref_item)
                merged["audioReferences"] = updated_refs

        existing_ids = [
            x
            for x in (
                merged.get("activeLyricistIds")
                or ([merged.get("activeLyricistId")] if merged.get("activeLyricistId") else [])
            )
            if x
        ]
        existing_primary = merged.get("activeLyricistId")
        has_ids_list = "activeLyricistIds" in payload and isinstance(payload.get("activeLyricistIds"), list)
        payload_ids = (
            [str(x or "").strip() for x in (payload.get("activeLyricistIds") or []) if str(x or "").strip()]
            if has_ids_list
            else None
        )
        has_single = "activeLyricistId" in payload
        single_raw = payload.get("activeLyricistId")
        single_lid = None if single_raw is None or str(single_raw).strip() == "" else str(single_raw).strip()

        ids_changed = payload_ids is not None and payload_ids != existing_ids
        single_changed = has_single and single_lid != existing_primary

        if ids_changed and not (single_changed and not payload_ids):
            clean_ids: list[str] = []
            for lid in payload_ids or []:
                if not self.get_lyricist(lid):
                    raise ProjectError(f"Lyricist '{lid}' not found.")
                if lid not in clean_ids:
                    clean_ids.append(lid)
            merged["activeLyricistIds"] = clean_ids
            merged["activeLyricistId"] = clean_ids[0] if clean_ids else None
        elif single_changed or (has_single and payload_ids is None):
            if single_lid is None:
                merged["activeLyricistId"] = None
                merged["activeLyricistIds"] = []
            else:
                if not self.get_lyricist(single_lid):
                    raise ProjectError(f"Lyricist '{single_lid}' not found.")
                merged["activeLyricistId"] = single_lid
                merged["activeLyricistIds"] = [single_lid]

        if isinstance(payload.get("ignoredSpellingWords"), list):
            merged["ignoredSpellingWords"] = [
                str(w).strip() for w in payload["ignoredSpellingWords"] if str(w).strip()
            ][:500]

        merged["id"] = project_id
        merged["updatedAt"] = _utc_now()

        self._write_project_json(pdir, merged)
        return self.load_project(project_id)

    def _stash_file_by_sha(
        self,
        pdir: Path,
        rel_or_path: str | Path,
        allowed_subdirs: tuple[str, ...] = (
            "media",
            "Main Instrumental",
            "references",
            "Audio References",
            "artwork",
            "Image References",
            "Images",
        ),
    ) -> str | None:
        if not rel_or_path:
            return None
        try:
            target = (
                (pdir / rel_or_path).resolve()
                if isinstance(rel_or_path, str)
                else Path(rel_or_path).resolve()
            )
        except Exception:
            return None
        in_allowed = False
        for sub in allowed_subdirs:
            try:
                target.relative_to((pdir / sub).resolve())
                in_allowed = True
                break
            except ValueError:
                continue
        if not in_allowed or not target.is_file():
            return None
        digest = hashlib.sha256(target.read_bytes()).hexdigest()
        stash_dir = pdir / "_undo_stash" / "by_sha" / digest
        stash_dir.mkdir(parents=True, exist_ok=True)
        stash_file = stash_dir / target.name
        if stash_file.is_file():
            target.unlink()
        else:
            shutil.move(str(target), str(stash_file))
        return digest

    def _restore_file_from_stash(
        self,
        pdir: Path,
        rel_path: str,
        expected_sha256: str,
        allowed_subdir: str,
    ) -> bool:
        if not rel_path or not expected_sha256 or not re.fullmatch(r"[0-9a-fA-F]{64}", str(expected_sha256)):
            return False
        norm_sha = str(expected_sha256).lower()
        allowed_root = (pdir / allowed_subdir).resolve()
        target = (pdir / rel_path).resolve()
        try:
            target.relative_to(allowed_root)
        except ValueError:
            return False
        if target.is_file():
            cur_sha = hashlib.sha256(target.read_bytes()).hexdigest().lower()
            if cur_sha == norm_sha:
                return True
            self._stash_file_by_sha(pdir, target, (allowed_subdir,))
        stash_dir = pdir / "_undo_stash" / "by_sha" / norm_sha
        if not stash_dir.is_dir():
            return False
        candidate = stash_dir / target.name
        if not candidate.is_file():
            files = [p for p in stash_dir.iterdir() if p.is_file()]
            if not files:
                return False
            candidate = files[0]
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(str(candidate), str(target))
        return target.is_file()

    def restore_project_undo_state(self, project_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        """Restore complete Lyrics-workspace project state & stashed media for unified Undo/Redo."""
        with self._io_lock:
            pdir = self._project_dir(project_id)
            if not pdir.exists():
                raise ProjectError(f"Project '{project_id}' not found.")

            existing = self.load_project(project_id)
            merged = dict(existing)

            if isinstance(payload.get("brief"), dict):
                merged["brief"] = dict(payload["brief"])

            # Restore Main Instrumental + media file
            if "instrumental" in payload:
                in_inst = dict(payload.get("instrumental") or {}) if isinstance(payload.get("instrumental"), dict) else {}
                prev_inst = dict(existing.get("instrumental") or {})
                prev_rel = str(prev_inst.get("relativePath") or "")
                want_ready = in_inst.get("status") == "ready" and bool(in_inst.get("relativePath"))
                target_rel = str(in_inst.get("relativePath") or "") if want_ready else ""
                target_sha = str(in_inst.get("sha256") or "") if want_ready else ""
                inst_sub = self._subdir_name(project_id, "instrumental")
                if prev_rel and (not want_ready or prev_rel != target_rel):
                    self._stash_file_by_sha(pdir, prev_rel, ("media", "Main Instrumental"))

                manual_bpm = in_inst.get("manualBpm")
                manual_key = in_inst.get("manualKey") if in_inst.get("manualKey") is not None else ""
                loop_start = in_inst.get("loopStart")
                loop_end = in_inst.get("loopEnd")

                if want_ready and target_sha and self._restore_file_from_stash(pdir, target_rel, target_sha, inst_sub):
                    restored_inst: dict[str, Any] = {
                        "relativePath": target_rel,
                        "displayName": in_inst.get("displayName") or Path(target_rel).name,
                        "sizeBytes": int((pdir / target_rel).stat().st_size),
                        "sha256": target_sha.lower(),
                        "manualBpm": manual_bpm,
                        "manualKey": str(manual_key or "")[:32],
                        "estimatedBpm": in_inst.get("estimatedBpm"),
                        "estimatedKey": str(in_inst.get("estimatedKey") or "")[:32],
                        "loopStart": loop_start,
                        "loopEnd": loop_end,
                        "durationSeconds": in_inst.get("durationSeconds"),
                        "vibeSummary": str(in_inst.get("vibeSummary") or "").strip()[:300],
                        "userLockedVibe": bool(in_inst.get("userLockedVibe")),
                        "lyricsText": str(in_inst.get("lyricsText") or "").replace("\r\n", "\n")[:24000],
                        "analysis": dict(in_inst["analysis"]) if isinstance(in_inst.get("analysis"), dict) else None,
                        "status": "ready",
                        "statusMessage": "Ready",
                    }
                    merged["instrumental"] = restored_inst
                else:
                    merged["instrumental"] = {
                        "relativePath": None,
                        "displayName": None,
                        "sizeBytes": None,
                        "sha256": None,
                        "manualBpm": manual_bpm,
                        "manualKey": str(manual_key or "")[:32],
                        "estimatedBpm": None,
                        "estimatedKey": "",
                        "loopStart": loop_start,
                        "loopEnd": loop_end,
                        "durationSeconds": None,
                        "vibeSummary": "",
                        "userLockedVibe": False,
                        "lyricsText": "",
                        "analysis": None,
                        "status": "none",
                        "statusMessage": "No instrumental uploaded.",
                    }

            # Restore Audio References + files
            if "audioReferences" in payload:
                raw_refs = payload.get("audioReferences") if isinstance(payload.get("audioReferences"), list) else []
                target_refs_clean = [dict(r) for r in raw_refs[:MAX_AUDIO_REFERENCES] if isinstance(r, dict)]
                target_by_rel = {
                    str(r.get("relativePath") or ""): str(r.get("sha256") or "").lower()
                    for r in target_refs_clean
                    if r.get("status") == "ready" and r.get("relativePath")
                }
                for prev_ref in existing.get("audioReferences") or []:
                    if not isinstance(prev_ref, dict):
                        continue
                    prev_rel = str(prev_ref.get("relativePath") or "")
                    if prev_rel and prev_rel not in target_by_rel:
                        self._stash_file_by_sha(pdir, prev_rel, ("references", "Audio References"))

                ref_sub = self._subdir_name(project_id, "references")
                restored_refs: list[dict[str, Any]] = []
                for ref_item in target_refs_clean:
                    rel = str(ref_item.get("relativePath") or "")
                    sha = str(ref_item.get("sha256") or "").lower()
                    if ref_item.get("status") == "ready" and rel and sha:
                        ok = self._restore_file_from_stash(pdir, rel, sha, ref_sub)
                        if not ok:
                            continue
                        copied = dict(ref_item)
                        copied["relativePath"] = rel
                        copied["sha256"] = sha
                        copied["status"] = "ready"
                        copied["sizeBytes"] = int((pdir / rel).stat().st_size)
                        copied["lyricsText"] = str(copied.get("lyricsText") or "").replace("\r\n", "\n")[:24000]
                        restored_refs.append(copied)
                merged["audioReferences"] = restored_refs

            # Restore Image Reference + artwork file
            if "imageReference" in payload:
                in_img = payload.get("imageReference")
                img_sub = self._subdir_name(project_id, "artwork")
                artwork_dir = pdir / img_sub
                want_img = (
                    isinstance(in_img, dict)
                    and in_img.get("status") == "ready"
                    and bool(in_img.get("relativePath"))
                    and bool(in_img.get("sha256"))
                )
                target_img_rel = str(in_img.get("relativePath") or "") if want_img else ""
                if artwork_dir.is_dir():
                    for cur_file in artwork_dir.iterdir():
                        if cur_file.is_file() and not cur_file.name.startswith("."):
                            cur_rel = f"{img_sub}/{cur_file.name}"
                            if not want_img or cur_rel != target_img_rel:
                                self._stash_file_by_sha(pdir, cur_file, ("artwork", "Image References"))

                if want_img and self._restore_file_from_stash(
                    pdir,
                    target_img_rel,
                    str(in_img.get("sha256") or ""),
                    img_sub,
                ):
                    restored_img = dict(in_img)
                    restored_img["status"] = "ready"
                    restored_img["sizeBytes"] = int((pdir / target_img_rel).stat().st_size)
                    restored_img["sha256"] = str(in_img.get("sha256") or "").lower()
                    restored_img["crop"] = _clamp_and_describe_crop(restored_img.get("crop"))
                    norm_layout = _normalize_meta_layout(restored_img.get("metaLayout"), restored_img.get("metaOrder"))
                    restored_img["metaLayout"] = norm_layout
                    restored_img["metaOrder"] = _meta_order_from_layout(norm_layout)
                    merged["imageReference"] = restored_img
                else:
                    merged["imageReference"] = None

            # Restore lyrics, locked lines & sheets
            if isinstance(payload.get("lyricsText"), str):
                lyrics_text = payload["lyricsText"]
                raw_locked = payload.get("lockedLines") if isinstance(payload.get("lockedLines"), list) else []
                clean_locked = [str(x).strip() for x in raw_locked if str(x).strip()]
                merged["lyricsText"] = lyrics_text
                merged["lockedLines"] = clean_locked
                merged["sections"] = lyrics_text_to_sections(lyrics_text, clean_locked)

            if isinstance(payload.get("sheets"), list):
                saved_sheets: list[dict[str, Any]] = []
                for idx, s in enumerate(payload["sheets"][:3]):
                    if not isinstance(s, dict):
                        continue
                    snum = int(s.get("sheetNumber") or (idx + 1))
                    sh_obj: dict[str, Any] = {
                        "id": str(s.get("id") or f"sheet-{snum}"),
                        "sheetNumber": snum,
                        "lyricsText": str(s.get("lyricsText") or "")[:60000],
                        "lockedLines": [str(x).strip() for x in (s.get("lockedLines") or []) if str(x).strip()],
                        "width": s.get("width"),
                        "minimized": bool(s.get("minimized")),
                        "minimizedAt": s.get("minimizedAt"),
                    }
                    if "title" in s and s["title"] is not None:
                        sh_obj["title"] = str(s["title"])[:120]
                    saved_sheets.append(sh_obj)
                if saved_sheets:
                    merged["sheets"] = saved_sheets

            if "activeLyricistIds" in payload or "activeLyricistId" in payload:
                raw_ids = payload.get("activeLyricistIds")
                if not isinstance(raw_ids, list):
                    raw_ids = [payload.get("activeLyricistId")] if payload.get("activeLyricistId") else []
                clean_ids: list[str] = []
                for lid in raw_ids:
                    s_id = str(lid or "").strip()
                    if s_id and s_id not in clean_ids and self.get_lyricist(s_id):
                        clean_ids.append(s_id)
                merged["activeLyricistIds"] = clean_ids
                merged["activeLyricistId"] = clean_ids[0] if clean_ids else None

            merged["id"] = project_id
            merged["updatedAt"] = _utc_now()
            self._write_project_json(pdir, merged)
            return self.load_project(project_id)

    def attach_instrumental(
        self,
        project_id: str,
        filename: str,
        data: bytes,
        content_type: str | None = None,
        client_analysis: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        pdir = self._project_dir(project_id)
        if not pdir.exists():
            raise ProjectError(f"Project '{project_id}' not found.")

        ext = validate_audio_bytes(filename, data, content_type=content_type)
        safe_name = sanitize_filename(filename)
        media_sub = self._subdir_name(project_id, "instrumental")
        media_dir = pdir / media_sub
        media_dir.mkdir(parents=True, exist_ok=True)
        existing_project = self.load_project(project_id)
        prev_rel = str((existing_project.get("instrumental") or {}).get("relativePath") or "")
        if prev_rel:
            self._stash_file_by_sha(pdir, prev_rel, ("media", "Main Instrumental"))
        dest = media_dir / safe_name
        if dest.is_file():
            self._stash_file_by_sha(pdir, dest, ("media", "Main Instrumental"))

        tmp_dest = media_dir / f".{safe_name}.tmp"
        tmp_dest.write_bytes(data)
        tmp_dest.replace(dest)

        analysis: dict[str, Any] | None = None
        if isinstance(client_analysis, dict) and client_analysis.get("vibeSummary"):
            analysis = {
                "durationSeconds": client_analysis.get("durationSeconds"),
                "channels": client_analysis.get("channels"),
                "sampleRate": client_analysis.get("sampleRate"),
                "energyLabel": str(client_analysis.get("energyLabel") or ""),
                "toneLabel": str(client_analysis.get("toneLabel") or ""),
                "paceLabel": str(client_analysis.get("paceLabel") or ""),
                "estimatedBpm": client_analysis.get("estimatedBpm"),
                "estimatedKey": str(client_analysis.get("estimatedKey") or "")[:32],
                "vibeSummary": str(client_analysis.get("vibeSummary") or "")[:300],
            }

        est_bpm: int | None = None
        est_key = ""
        if isinstance(client_analysis, dict):
            if client_analysis.get("estimatedBpm"):
                try:
                    est_bpm = int(round(float(client_analysis["estimatedBpm"])))
                except Exception:
                    est_bpm = None
            if client_analysis.get("estimatedKey"):
                est_key = str(client_analysis["estimatedKey"]).strip()[:32]

        wav_info: dict[str, Any] | None = None
        if ext == ".wav":
            wav_info = analyze_wav_bytes(data)
            if wav_info:
                if est_bpm is None and wav_info.get("estimatedBpm") is not None:
                    est_bpm = wav_info["estimatedBpm"]
                if not est_key and wav_info.get("estimatedKey"):
                    est_key = str(wav_info["estimatedKey"])
                if not analysis:
                    analysis = wav_info

        if not analysis:
            analysis = {
                "durationSeconds": (client_analysis.get("durationSeconds") if isinstance(client_analysis, dict) else None),
                "channels": (client_analysis.get("channels") if isinstance(client_analysis, dict) else None),
                "sampleRate": (client_analysis.get("sampleRate") if isinstance(client_analysis, dict) else None),
                "energyLabel": "uploaded instrumental track",
                "toneLabel": f"{ext.lstrip('.').upper()} audio",
                "paceLabel": "instrumental foundation",
                "estimatedBpm": est_bpm,
                "estimatedKey": est_key,
                "vibeSummary": f"Uploaded {ext.lstrip('.').upper()} instrumental ({Path(filename).name})",
            }

        vibe_summary = str(analysis.get("vibeSummary") or "").strip()[:300]
        duration_sec = analysis.get("durationSeconds")

        digest = hashlib.sha256(data).hexdigest()
        project = self.load_project(project_id)
        inst = dict(project.get("instrumental") or {})
        inst.update(
            {
                "relativePath": f"{media_sub}/{safe_name}",
                "displayName": Path(filename).name,
                "sizeBytes": len(data),
                "sha256": digest,
                "estimatedBpm": est_bpm,
                "estimatedKey": est_key,
                "durationSeconds": duration_sec,
                "vibeSummary": vibe_summary,
                "userLockedVibe": False,
                "analysis": analysis,
                "status": "ready",
            }
        )
        project["instrumental"] = inst
        project["updatedAt"] = _utc_now()
        self._write_project_json(pdir, project)
        return self.load_project(project_id)

    def update_instrumental_metadata(self, project_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        """Update inline-edited Main Instrumental vibe description, BPM/Key, or attached notes."""
        with self._io_lock:
            pdir = self._project_dir(project_id)
            if not pdir.exists():
                raise ProjectError(f"Project '{project_id}' not found.")
            project = self.load_project(project_id)
            inst = dict(project.get("instrumental") or {})
            if "lyricsText" in payload or "attachedLyrics" in payload:
                raw_notes = payload.get("lyricsText") if "lyricsText" in payload else payload.get("attachedLyrics")
                clean_notes = str(raw_notes or "").replace("\r\n", "\n")[:24000]
                inst["lyricsText"] = clean_notes if clean_notes.strip() else ""
            if "vibeSummary" in payload:
                clean_vibe = str(payload.get("vibeSummary") or "").strip()[:300]
                inst["vibeSummary"] = clean_vibe
                stored_an = dict(inst.get("analysis") or {})
                stored_an["vibeSummary"] = clean_vibe
                parsed_bpm, parsed_key = _parse_bpm_key_from_vibe(clean_vibe)
                if "estimatedBpm" in payload:
                    inst["estimatedBpm"] = payload.get("estimatedBpm")
                    stored_an["estimatedBpm"] = payload.get("estimatedBpm")
                elif parsed_bpm is not None:
                    inst["estimatedBpm"] = parsed_bpm
                    stored_an["estimatedBpm"] = parsed_bpm
                if "estimatedKey" in payload:
                    inst["estimatedKey"] = str(payload.get("estimatedKey") or "").strip()[:32]
                    stored_an["estimatedKey"] = inst["estimatedKey"]
                elif parsed_key:
                    inst["estimatedKey"] = parsed_key
                    stored_an["estimatedKey"] = parsed_key
                inst["analysis"] = stored_an
                inst["userLockedVibe"] = bool(payload.get("userLockedVibe", bool(clean_vibe)))
            elif "userLockedVibe" in payload:
                inst["userLockedVibe"] = bool(payload.get("userLockedVibe"))
            project["instrumental"] = inst
            project["updatedAt"] = _utc_now()
            self._write_project_json(pdir, project)
            return self.load_project(project_id)

    def remove_instrumental(self, project_id: str) -> dict[str, Any]:
        """Remove uploaded instrumental copy from project (never touches original user source)."""
        pdir = self._project_dir(project_id)
        if not pdir.exists():
            raise ProjectError(f"Project '{project_id}' not found.")
        project = self.load_project(project_id)
        inst = dict(project.get("instrumental") or {})
        rel = inst.get("relativePath")
        if rel:
            self._stash_file_by_sha(pdir, rel, ("media", "Main Instrumental"))
        inst.update(
            {
                "relativePath": None,
                "displayName": None,
                "sizeBytes": None,
                "sha256": None,
                "estimatedBpm": None,
                "estimatedKey": "",
                "loopStart": None,
                "loopEnd": None,
                "durationSeconds": None,
                "vibeSummary": "",
                "userLockedVibe": False,
                "lyricsText": "",
                "analysis": None,
                "status": "none",
                "statusMessage": "No instrumental uploaded.",
            }
        )
        project["instrumental"] = inst
        project["updatedAt"] = _utc_now()
        self._write_project_json(pdir, project)
        return self.load_project(project_id)

    def resolve_instrumental_path(self, project_id: str) -> Path:
        pdir = self._project_dir(project_id)
        project = self.load_project(project_id)
        inst = project.get("instrumental") or {}
        if inst.get("status") != "ready" or not inst.get("relativePath"):
            raise ProjectError(inst.get("statusMessage") or "Instrumental is not available.")
        return (pdir / inst["relativePath"]).resolve()

    def attach_audio_reference(
        self,
        project_id: str,
        filename: str,
        data: bytes,
        content_type: str | None = None,
        client_analysis: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        pdir = self._project_dir(project_id)
        if not pdir.exists():
            raise ProjectError(f"Project '{project_id}' not found.")

        project = self.load_project(project_id)
        refs = list(project.get("audioReferences") or [])
        if len(refs) >= MAX_AUDIO_REFERENCES:
            raise ProjectError(f"Maximum of {MAX_AUDIO_REFERENCES} audio references reached. Remove one first.")

        ext = validate_audio_bytes(filename, data, content_type=content_type)
        ref_id = f"ref_{uuid.uuid4().hex[:8]}"
        safe_name = sanitize_filename(filename)
        refs_sub = self._subdir_name(project_id, "references")
        refs_dir = pdir / refs_sub
        refs_dir.mkdir(parents=True, exist_ok=True)
        stored_name = f"{ref_id}_{safe_name}"
        dest = refs_dir / stored_name

        tmp_dest = refs_dir / f".{stored_name}.tmp"
        tmp_dest.write_bytes(data)
        tmp_dest.replace(dest)

        analysis: dict[str, Any] | None = None
        if isinstance(client_analysis, dict) and client_analysis.get("vibeSummary"):
            analysis = {
                "durationSeconds": client_analysis.get("durationSeconds"),
                "channels": client_analysis.get("channels"),
                "sampleRate": client_analysis.get("sampleRate"),
                "energyLabel": str(client_analysis.get("energyLabel") or ""),
                "toneLabel": str(client_analysis.get("toneLabel") or ""),
                "paceLabel": str(client_analysis.get("paceLabel") or ""),
                "estimatedBpm": client_analysis.get("estimatedBpm"),
                "estimatedKey": str(client_analysis.get("estimatedKey") or "")[:32],
                "vibeSummary": str(client_analysis.get("vibeSummary") or "")[:240],
            }
        elif ext == ".wav":
            analysis = analyze_wav_bytes(data)

        if not analysis:
            analysis = {
                "durationSeconds": None,
                "channels": None,
                "sampleRate": None,
                "energyLabel": "uploaded reference track",
                "toneLabel": f"{ext.lstrip('.').upper()} audio",
                "paceLabel": "reference atmosphere",
                "estimatedBpm": None,
                "estimatedKey": "",
                "vibeSummary": f"Uploaded {ext.lstrip('.').upper()} reference ({Path(filename).name})",
            }

        with self._io_lock:
            refs.append(
                {
                    "id": ref_id,
                    "relativePath": f"{refs_sub}/{stored_name}",
                    "displayName": Path(filename).name,
                    "sizeBytes": len(data),
                    "sha256": hashlib.sha256(data).hexdigest(),
                    "status": "ready",
                    "analysis": analysis,
                    "lyricsText": "",
                }
            )
            project["audioReferences"] = refs
            project["updatedAt"] = _utc_now()
            self._write_project_json(pdir, project)
            return self.load_project(project_id)

    def update_audio_reference_text(self, project_id: str, ref_id: str, lyrics_text: str) -> dict[str, Any]:
        """Attach, update, or clear exact locked reference lyrics/text for a single Audio Reference."""
        return self.update_audio_reference_metadata(project_id, ref_id, {"lyricsText": lyrics_text})

    def update_audio_reference_metadata(
        self, project_id: str, ref_id: str, payload: dict[str, Any]
    ) -> dict[str, Any]:
        """Update attached lyrics/text and/or inline-edited vibe summary for a single Audio Reference."""
        with self._io_lock:
            pdir = self._project_dir(project_id)
            if not pdir.exists():
                raise ProjectError(f"Project '{project_id}' not found.")
            project = self.load_project(project_id)
            refs = list(project.get("audioReferences") or [])
            matched = False
            next_refs: list[dict[str, Any]] = []
            for item in refs:
                if isinstance(item, dict) and item.get("id") == ref_id:
                    updated_item = dict(item)
                    if "lyricsText" in payload or "attachedLyrics" in payload:
                        raw_src = payload.get("lyricsText") if "lyricsText" in payload else payload.get("attachedLyrics")
                        raw_text = str(raw_src or "").replace("\r\n", "\n")[:24000]
                        updated_item["lyricsText"] = raw_text if raw_text.strip() else ""
                    if "vibeSummary" in payload:
                        clean_vibe = str(payload.get("vibeSummary") or "").strip()[:300]
                        stored_an = dict(updated_item.get("analysis") or {})
                        stored_an["vibeSummary"] = clean_vibe
                        parsed_bpm, parsed_key = _parse_bpm_key_from_vibe(clean_vibe) if clean_vibe else (None, "")
                        if "estimatedBpm" in payload:
                            stored_an["estimatedBpm"] = payload.get("estimatedBpm")
                        elif parsed_bpm is not None:
                            stored_an["estimatedBpm"] = parsed_bpm
                        if "estimatedKey" in payload:
                            stored_an["estimatedKey"] = str(payload.get("estimatedKey") or "").strip()[:32]
                        elif parsed_key:
                            stored_an["estimatedKey"] = parsed_key
                        updated_item["analysis"] = stored_an
                        updated_item["userLockedVibe"] = bool(payload.get("userLockedVibe", True))
                        updated_item["userClearedVibe"] = bool(payload.get("userClearedVibe", clean_vibe == ""))
                    elif "userLockedVibe" in payload:
                        updated_item["userLockedVibe"] = bool(payload.get("userLockedVibe"))
                        if "userClearedVibe" in payload:
                            updated_item["userClearedVibe"] = bool(payload.get("userClearedVibe"))
                    next_refs.append(updated_item)
                    matched = True
                else:
                    next_refs.append(item)
            if not matched:
                raise ProjectError(f"Audio reference '{ref_id}' not found.")
            project["audioReferences"] = next_refs
            project["updatedAt"] = _utc_now()
            self._write_project_json(pdir, project)
            return self.load_project(project_id)

    def replace_audio_reference_audio(
        self,
        project_id: str,
        ref_id: str,
        filename: str,
        data: bytes,
        content_type: str = "",
        client_analysis: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Replace the stored audio bytes of an existing Audio Reference while keeping its id, lyricsText, and vibe lock flags."""
        pdir = self._project_dir(project_id)
        if not pdir.exists():
            raise ProjectError(f"Project '{project_id}' not found.")

        ext = validate_audio_bytes(filename, data, content_type=content_type)
        safe_name = sanitize_filename(filename)
        refs_dir = pdir / "references"
        refs_dir.mkdir(parents=True, exist_ok=True)
        stored_name = f"{ref_id}_{safe_name}"
        dest = refs_dir / stored_name
        if dest.is_file():
            self._stash_file_by_sha(pdir, dest, ("references",))
        tmp_dest = refs_dir / f".{stored_name}.tmp"
        tmp_dest.write_bytes(data)
        tmp_dest.replace(dest)

        analysis: dict[str, Any] | None = None
        if isinstance(client_analysis, dict) and client_analysis.get("vibeSummary"):
            analysis = {
                "durationSeconds": client_analysis.get("durationSeconds"),
                "channels": client_analysis.get("channels"),
                "sampleRate": client_analysis.get("sampleRate"),
                "energyLabel": str(client_analysis.get("energyLabel") or ""),
                "toneLabel": str(client_analysis.get("toneLabel") or ""),
                "paceLabel": str(client_analysis.get("paceLabel") or ""),
                "estimatedBpm": client_analysis.get("estimatedBpm"),
                "estimatedKey": str(client_analysis.get("estimatedKey") or "")[:32],
                "vibeSummary": str(client_analysis.get("vibeSummary") or "")[:240],
            }
        elif ext == ".wav":
            analysis = analyze_wav_bytes(data)

        with self._io_lock:
            project = self.load_project(project_id)
            refs = list(project.get("audioReferences") or [])
            matched = False
            next_refs: list[dict[str, Any]] = []
            for item in refs:
                if isinstance(item, dict) and item.get("id") == ref_id:
                    old_rel = item.get("relativePath")
                    if old_rel and old_rel != f"references/{stored_name}":
                        self._stash_file_by_sha(pdir, old_rel, ("references",))
                    updated = dict(item)
                    updated["relativePath"] = f"references/{stored_name}"
                    updated["displayName"] = Path(filename).name
                    updated["sizeBytes"] = len(data)
                    updated["sha256"] = hashlib.sha256(data).hexdigest()
                    updated["status"] = "ready"
                    if analysis and not updated.get("userLockedVibe") and not updated.get("userClearedVibe"):
                        updated["analysis"] = analysis
                    elif analysis and isinstance(updated.get("analysis"), dict) and analysis.get("durationSeconds") is not None:
                        updated["analysis"] = dict(updated["analysis"])
                        updated["analysis"]["durationSeconds"] = analysis["durationSeconds"]
                    next_refs.append(updated)
                    matched = True
                else:
                    next_refs.append(item)
            if not matched:
                raise ProjectError(f"Audio reference '{ref_id}' not found.")
            project["audioReferences"] = next_refs
            project["updatedAt"] = _utc_now()
            self._write_project_json(pdir, project)
            return self.load_project(project_id)

    def remove_audio_reference(self, project_id: str, ref_id: str) -> dict[str, Any]:
        pdir = self._project_dir(project_id)
        if not pdir.exists():
            raise ProjectError(f"Project '{project_id}' not found.")
        project = self.load_project(project_id)
        refs = list(project.get("audioReferences") or [])
        kept: list[dict[str, Any]] = []
        for item in refs:
            if item.get("id") == ref_id:
                rel = item.get("relativePath")
                if rel:
                    self._stash_file_by_sha(pdir, rel, ("references", "Audio References"))
            else:
                kept.append(item)
        project["audioReferences"] = kept
        project["updatedAt"] = _utc_now()
        self._write_project_json(pdir, project)
        return self.load_project(project_id)

    def resolve_reference_path(self, project_id: str, ref_id: str) -> Path:
        pdir = self._project_dir(project_id)
        project = self.load_project(project_id)
        for item in project.get("audioReferences") or []:
            if item.get("id") == ref_id:
                if item.get("status") != "ready" or not item.get("relativePath"):
                    raise ProjectError("Reference audio file is missing or corrupted.")
                return (pdir / item["relativePath"]).resolve()
        raise ProjectError("Reference audio not found.")

    def attach_image_reference_stream(
        self,
        project_id: str,
        filename: str,
        stream: Any,
        content_length: int,
        content_type: str | None = None,
        client_analysis: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        pdir = self._project_dir(project_id)
        if not pdir.exists():
            raise ProjectError(f"Project '{project_id}' not found.")
        if content_length <= 0:
            raise ProjectError("Image file is empty (0 bytes).")

        safe_name = sanitize_filename(filename or "artwork.png")
        artwork_sub = self._subdir_name(project_id, "artwork")
        artwork_dir = pdir / artwork_sub
        artwork_dir.mkdir(parents=True, exist_ok=True)

        # Stash any previous artwork files so Undo/Redo can restore them byte-for-byte
        for old in artwork_dir.iterdir():
            if old.is_file() and not old.name.startswith("."):
                try:
                    self._stash_file_by_sha(pdir, old, ("artwork", "Image References"))
                except OSError:
                    pass

        img_id = f"art_{uuid.uuid4().hex[:8]}"
        stored_name = f"{img_id}_{safe_name}"
        dest = artwork_dir / stored_name
        tmp_dest = artwork_dir / f".{stored_name}.tmp"

        hasher = hashlib.sha256()
        sample_buf = bytearray()
        remaining = content_length
        written = 0
        with open(tmp_dest, "wb") as fh:
            while remaining > 0:
                chunk = stream.read(min(65536, remaining))
                if not chunk:
                    break
                fh.write(chunk)
                hasher.update(chunk)
                if len(sample_buf) < 262144:
                    sample_buf.extend(chunk[: 262144 - len(sample_buf)])
                written += len(chunk)
                remaining -= len(chunk)

        if written <= 0:
            if tmp_dest.exists():
                tmp_dest.unlink()
            raise ProjectError("Image upload contained 0 bytes.")

        tmp_dest.replace(dest)

        analysis: dict[str, Any]
        if isinstance(client_analysis, dict) and (client_analysis.get("vibeSummary") or client_analysis.get("description")):
            raw_vibe = str(client_analysis.get("vibeSummary") or "").strip()
            w_val = client_analysis.get("width")
            h_val = client_analysis.get("height")
            dims_text = str(client_analysis.get("dimensionsText") or "").strip()
            if not dims_text and w_val and h_val:
                dims_text = f"({w_val}x{h_val})"
            elif not dims_text and raw_vibe:
                dim_match = re.search(r"\((\d+)\s*x\s*(\d+)\)\s*$", raw_vibe)
                if dim_match:
                    w_val = w_val or int(dim_match.group(1))
                    h_val = h_val or int(dim_match.group(2))
                    dims_text = f"({dim_match.group(1)}x{dim_match.group(2)})"
            raw_desc = str(client_analysis.get("description") or "").strip()
            if not raw_desc and raw_vibe:
                raw_desc = re.sub(r"\s*\(\d+x\d+\)\s*$", "", raw_vibe).strip()
            if not raw_vibe and raw_desc:
                raw_vibe = f"{raw_desc} {dims_text}".strip()
            region_notes_raw = client_analysis.get("regionNotes")
            region_notes = (
                {str(k): str(v)[:140] for k, v in region_notes_raw.items() if isinstance(k, str) and isinstance(v, str)}
                if isinstance(region_notes_raw, dict)
                else {}
            )
            analysis = {
                "width": w_val,
                "height": h_val,
                "dimensionsText": dims_text,
                "description": raw_desc[:500],
                "regionNotes": region_notes,
                "brightnessLabel": str(client_analysis.get("brightnessLabel") or ""),
                "paletteLabel": str(client_analysis.get("paletteLabel") or ""),
                "contrastLabel": str(client_analysis.get("contrastLabel") or ""),
                "vibeSummary": raw_vibe[:280],
            }
        else:
            analysis = _analyze_image_bytes_fallback(filename, bytes(sample_buf), content_type=content_type)

        project = self.load_project(project_id)
        prev_img = project.get("imageReference") if isinstance(project.get("imageReference"), dict) else {}
        meta_layout = _normalize_meta_layout(prev_img.get("metaLayout"), prev_img.get("metaOrder"))
        meta_order = _meta_order_from_layout(meta_layout)
        project["imageReference"] = {
            "id": img_id,
            "relativePath": f"{artwork_sub}/{stored_name}",
            "displayName": Path(filename).name or safe_name,
            "sizeBytes": written,
            "sha256": hasher.hexdigest(),
            "contentType": content_type or "",
            "status": "ready",
            "analysis": analysis,
            "userLockedDescription": False,
            "crop": _clamp_and_describe_crop(None),
            "metaOrder": meta_order,
            "metaLayout": meta_layout,
        }
        project["updatedAt"] = _utc_now()
        self._write_project_json(pdir, project)
        return self.load_project(project_id)

    def update_image_reference_metadata(self, project_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        """Update editable image description/lock, 2D crop, or metadata row layout/order without altering immutable filename or dimensions."""
        with self._io_lock:
            pdir = self._project_dir(project_id)
            if not pdir.exists():
                raise ProjectError(f"Project '{project_id}' not found.")
            project = self.load_project(project_id)
            img = project.get("imageReference")
            if not isinstance(img, dict) or not img.get("relativePath"):
                raise ProjectError("No image reference is attached to this project.")

            updated_img = dict(img)
            analysis = dict(updated_img.get("analysis") or {})
            dims_text = str(analysis.get("dimensionsText") or "").strip()
            if not dims_text and analysis.get("width") and analysis.get("height"):
                dims_text = f"({analysis['width']}x{analysis['height']})"
                analysis["dimensionsText"] = dims_text

            if "description" in payload:
                desc = str(payload.get("description") or "").strip()[:1500]
                analysis["description"] = desc
                analysis["vibeSummary"] = f"{desc} {dims_text}".strip()[:600]
                updated_img["userLockedDescription"] = bool(payload.get("userLockedDescription", bool(desc)))
            elif "userLockedDescription" in payload:
                updated_img["userLockedDescription"] = bool(payload.get("userLockedDescription"))

            if "crop" in payload:
                updated_img["crop"] = _clamp_and_describe_crop(payload.get("crop"))
            if "metaLayout" in payload:
                norm_layout = _normalize_meta_layout(payload.get("metaLayout"), updated_img.get("metaOrder"))
                updated_img["metaLayout"] = norm_layout
                updated_img["metaOrder"] = _meta_order_from_layout(norm_layout)
            elif "metaOrder" in payload:
                norm_order = _normalize_meta_order(payload.get("metaOrder"))
                updated_img["metaOrder"] = norm_order
                updated_img["metaLayout"] = _normalize_meta_layout(None, norm_order)

            updated_img["analysis"] = analysis
            # Enforce strict immutability of displayName, relativePath, sizeBytes, sha256, width, height, dimensionsText
            project["imageReference"] = updated_img
            project["updatedAt"] = _utc_now()
            self._write_project_json(pdir, project)
            return self.load_project(project_id)

    def attach_image_reference(
        self,
        project_id: str,
        filename: str,
        data: bytes,
        content_type: str | None = None,
        client_analysis: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        return self.attach_image_reference_stream(
            project_id,
            filename,
            io.BytesIO(data),
            len(data),
            content_type=content_type,
            client_analysis=client_analysis,
        )

    def remove_image_reference(self, project_id: str) -> dict[str, Any]:
        pdir = self._project_dir(project_id)
        if not pdir.exists():
            raise ProjectError(f"Project '{project_id}' not found.")
        project = self.load_project(project_id)
        img = project.get("imageReference")
        if isinstance(img, dict) and img.get("relativePath"):
            self._stash_file_by_sha(pdir, img["relativePath"], ("artwork", "Image References"))
        project["imageReference"] = None
        project["updatedAt"] = _utc_now()
        self._write_project_json(pdir, project)
        return self.load_project(project_id)

    def resolve_image_reference_path(self, project_id: str) -> tuple[Path, str]:
        pdir = self._project_dir(project_id)
        project = self.load_project(project_id)
        img = project.get("imageReference")
        if not isinstance(img, dict) or img.get("status") != "ready" or not img.get("relativePath"):
            raise ProjectError("Image reference is not available.")
        return (pdir / img["relativePath"]).resolve(), str(img.get("contentType") or "")

    def export_plain_text(self, project_id: str) -> str:
        project = self.load_project(project_id)
        brief = project.get("brief") or {}
        title = brief.get("title") or "Untitled Song"
        lines_out = [title, "=" * len(title), ""]
        if brief.get("subject"):
            lines_out.append(f"Subject: {brief['subject']}")
        if brief.get("perspective"):
            lines_out.append(f"Perspective: {brief['perspective']}")
        if brief.get("emotionalDirection"):
            lines_out.append(f"Mood: {brief['emotionalDirection']}")
        lines_out.append("")

        lyrics_text = (project.get("lyricsText") or "").strip()
        if lyrics_text:
            lines_out.append(lyrics_text)
        else:
            for sec in project.get("sections", []):
                lines_out.append(f"[{sec.get('name', 'Section')}]")
                for line in sec.get("lines", []):
                    text = (line.get("text") or "").rstrip()
                    if text:
                        lines_out.append(text)
                lines_out.append("")

        return "\n".join(lines_out).strip() + "\n"

    def _collect_export_entries(
        self,
        project_id: str,
        *,
        song_title: str | None = None,
        main_notes: str | None = None,
        sheets_override: list[dict[str, Any]] | None = None,
        default_text_format: str = "txt",
        cropped_artwork_png_b64: str | None = None,
    ) -> list[dict[str, Any]]:
        project = self.load_project(project_id)
        brief = project.get("brief") or {}
        effective_song_title = str(
            song_title if song_title is not None else (brief.get("title") or "")
        )
        fmt = re.sub(r"[^A-Za-z0-9_-]", "", str(default_text_format or "txt").lstrip(".")) or "txt"
        entries: list[dict[str, Any]] = []

        raw_sheets = sheets_override if isinstance(sheets_override, list) else project.get("sheets")
        normalized_sheets: list[dict[str, Any]] = []
        if isinstance(raw_sheets, list) and raw_sheets:
            for idx, item in enumerate(raw_sheets):
                if not isinstance(item, dict) or item.get("minimized"):
                    continue
                snum = int(item.get("sheetNumber") or (idx + 1))
                sid = str(item.get("id") or f"sheet-{snum}")
                raw_title = item.get("title")
                title_val = None if raw_title is None else str(raw_title)
                lyrics_val = str(item.get("lyricsText") or "")
                normalized_sheets.append(
                    {
                        "id": sid,
                        "sheetNumber": snum,
                        "title": title_val,
                        "lyricsText": lyrics_val,
                    }
                )
        if not normalized_sheets:
            fallback_lyrics = str(project.get("lyricsText") or "")
            if not fallback_lyrics and project.get("sections"):
                parts: list[str] = []
                for sec in project.get("sections", []):
                    parts.append(f"[{sec.get('name', 'Section')}]")
                    for ln in sec.get("lines", []):
                        txt = str(ln.get("text") or "").rstrip()
                        if txt:
                            parts.append(txt)
                    parts.append("")
                fallback_lyrics = "\n".join(parts).strip()
            normalized_sheets.append(
                {
                    "id": "sheet-1",
                    "sheetNumber": 1,
                    "title": None,
                    "lyricsText": fallback_lyrics,
                }
            )

        for idx, sh in enumerate(normalized_sheets):
            snum = int(sh.get("sheetNumber") or (idx + 1))
            default_fname = resolve_sheet_export_filename(
                effective_song_title, sh, fmt
            )
            display_title = (
                f"Sheet {snum}"
                if sh.get("title") is None
                else ("(Blank Title)" if str(sh.get("title") or "").strip() == "" else str(sh.get("title")))
            )
            sheet_bytes, _ = format_text_export_bytes(
                sh["lyricsText"],
                fmt,
                song_title=effective_song_title or display_title,
                sheet_title=sh.get("title") or f"Sheet {snum}",
            )
            entries.append(
                {
                    "id": f"sheet:{sh['id']}",
                    "kind": "sheet",
                    "label": f"Lyrics — {display_title}",
                    "defaultFilename": default_fname,
                    "format": fmt,
                    "text": sh["lyricsText"],
                    "songTitle": effective_song_title,
                    "sheetTitle": sh.get("title") or f"Sheet {snum}",
                    "sizeBytes": len(sheet_bytes),
                }
            )

        inst = project.get("instrumental")
        if isinstance(inst, dict) and inst.get("status") == "ready" and inst.get("relativePath"):
            try:
                inst_path = self.resolve_instrumental_path(project_id)
                inst_name = sanitize_export_filename(
                    str(inst.get("displayName") or inst.get("filename") or inst_path.name), fallback=inst_path.name
                )
                inst_bytes = inst_path.read_bytes()
                entries.append(
                    {
                        "id": "instrumental:audio",
                        "kind": "audio",
                        "label": f"Main Instrumental — {inst_name}",
                        "defaultFilename": inst_name,
                        "contentType": str(inst.get("contentType") or mimetypes.guess_type(inst_name)[0] or "application/octet-stream"),
                        "rawBytes": inst_bytes,
                        "sizeBytes": len(inst_bytes),
                    }
                )
            except ProjectError:
                pass

        effective_main_notes = str(
            main_notes
            if main_notes is not None
            else (((inst or {}).get("lyricsText") or (inst or {}).get("notes")) if isinstance(inst, dict) else "") or ""
        ).strip()
        if effective_main_notes:
            inst_stem = Path(str((inst or {}).get("displayName") or (inst or {}).get("filename") or "Main Instrumental")).stem or "Main Instrumental"
            notes_fname = f"{sanitize_export_filename(inst_stem, fallback='Main Instrumental')} - Notes.{fmt}"
            main_notes_bytes, _ = format_text_export_bytes(
                effective_main_notes,
                fmt,
                song_title=effective_song_title or f"{inst_stem} Notes",
                sheet_title="Main Instrumental Notes",
            )
            entries.append(
                {
                    "id": "instrumental:notes",
                    "kind": "notes",
                    "label": f"Main Instrumental Notes ({inst_stem})",
                    "defaultFilename": notes_fname,
                    "format": fmt,
                    "text": effective_main_notes,
                    "songTitle": effective_song_title,
                    "sheetTitle": "Main Instrumental Notes",
                    "sizeBytes": len(main_notes_bytes),
                }
            )

        refs = project.get("audioReferences") or []
        for idx, ref in enumerate(refs):
            if not isinstance(ref, dict):
                continue
            ref_id = str(ref.get("id") or f"ref-{idx + 1}")
            if ref.get("status") == "ready" and ref.get("relativePath"):
                try:
                    ref_path = self.resolve_reference_path(project_id, ref_id)
                    ref_name = sanitize_export_filename(
                        str(ref.get("displayName") or ref.get("filename") or ref_path.name), fallback=ref_path.name
                    )
                    ref_bytes = ref_path.read_bytes()
                    entries.append(
                        {
                            "id": f"ref:{ref_id}",
                            "kind": "audio",
                            "label": f"Audio Reference #{idx + 1} — {ref_name}",
                            "defaultFilename": ref_name,
                            "contentType": str(ref.get("contentType") or mimetypes.guess_type(ref_name)[0] or "application/octet-stream"),
                            "rawBytes": ref_bytes,
                            "sizeBytes": len(ref_bytes),
                        }
                    )
                except ProjectError:
                    pass
            ref_notes = str(ref.get("lyricsText") or ref.get("notes") or "").strip()
            if ref_notes:
                ref_stem = Path(str(ref.get("displayName") or ref.get("filename") or f"Reference {idx + 1}")).stem or f"Reference {idx + 1}"
                ref_notes_fname = f"{sanitize_export_filename(ref_stem, fallback=f'Reference {idx + 1}')} - Notes.{fmt}"
                ref_notes_bytes, _ = format_text_export_bytes(
                    ref_notes,
                    fmt,
                    song_title=effective_song_title or f"{ref_stem} Notes",
                    sheet_title=f"Audio Reference #{idx + 1} Notes",
                )
                entries.append(
                    {
                        "id": f"refnotes:{ref_id}",
                        "kind": "notes",
                        "label": f"Reference #{idx + 1} Lyrics/Notes",
                        "defaultFilename": ref_notes_fname,
                        "format": fmt,
                        "text": ref_notes,
                        "songTitle": effective_song_title,
                        "sheetTitle": f"Audio Reference #{idx + 1} Notes",
                        "sizeBytes": len(ref_notes_bytes),
                    }
                )

        img = project.get("imageReference")
        if isinstance(img, dict) and img.get("status") == "ready" and img.get("relativePath"):
            try:
                img_path, img_ctype = self.resolve_image_reference_path(project_id)
                img_name = sanitize_export_filename(
                    str(img.get("displayName") or img.get("filename") or img_path.name), fallback=img_path.name
                )
                img_bytes = img_path.read_bytes()
                raw_crop = img.get("crop") if isinstance(img.get("crop"), dict) else {}
                is_cropped = bool(cropped_artwork_png_b64) or float(raw_crop.get("zoom") or 1) > 1.001
                if is_cropped:
                    cropped_bytes: bytes | None = None
                    if cropped_artwork_png_b64:
                        try:
                            decoded = base64.b64decode(cropped_artwork_png_b64.strip(), validate=True)
                            if decoded:
                                cropped_bytes = decoded
                        except Exception as exc:
                            raise ProjectError(f"Invalid lossless cropped artwork payload: {exc}") from exc
                    img_stem = Path(img_name).stem or "Artwork"
                    cropped_fname = sanitize_export_filename(
                        f"{img_stem} (Cropped).png", fallback="Artwork (Cropped).png"
                    )
                    entries.append(
                        {
                            "id": "image:artwork_cropped",
                            "kind": "image",
                            "label": f"Album Artwork (1:1 Cropped) — {cropped_fname}",
                            "defaultFilename": cropped_fname,
                            "contentType": "image/png" if cropped_bytes else str(img_ctype or mimetypes.guess_type(img_name)[0] or "application/octet-stream"),
                            "rawBytes": cropped_bytes if cropped_bytes is not None else img_bytes,
                            "sizeBytes": len(cropped_bytes) if cropped_bytes is not None else len(img_bytes),
                        }
                    )
                entries.append(
                    {
                        "id": "image:artwork",
                        "kind": "image",
                        "label": (
                            f"Album Artwork (Original Uncropped) — {img_name}"
                            if is_cropped
                            else f"Album Artwork — {img_name}"
                        ),
                        "defaultFilename": img_name,
                        "contentType": str(img_ctype or mimetypes.guess_type(img_name)[0] or "application/octet-stream"),
                        "rawBytes": img_bytes,
                        "sizeBytes": len(img_bytes),
                    }
                )
            except ProjectError:
                pass

        return entries

    def build_export_bundle(self, project_id: str, options: dict[str, Any] | None = None) -> tuple[str, str, bytes]:
        opts = options if isinstance(options, dict) else {}
        export_mode = str(opts.get("exportMode") or "zip").strip().lower()
        default_text_fmt = re.sub(
            r"[^A-Za-z0-9_-]", "", str(opts.get("defaultTextFormat") or "txt").lstrip(".")
        ) or "txt"
        project = self.load_project(project_id)
        song_title = (
            str(opts["songTitle"])
            if opts.get("songTitle") is not None
            else str((project.get("brief") or {}).get("title") or "")
        )
        main_notes = str(opts["mainInstNotes"]) if opts.get("mainInstNotes") is not None else None
        sheets_override = opts.get("sheets") if isinstance(opts.get("sheets"), list) else None

        cropped_b64 = str(opts.get("croppedArtworkPngBase64") or "").strip() or None
        entries = self._collect_export_entries(
            project_id,
            song_title=song_title,
            main_notes=main_notes,
            sheets_override=sheets_override,
            default_text_format=default_text_fmt,
            cropped_artwork_png_b64=cropped_b64,
        )
        by_id = {entry["id"]: entry for entry in entries}

        item_overrides = opts.get("items")
        selected_pairs: list[tuple[dict[str, Any], str, str]] = []
        if isinstance(item_overrides, list) and len(item_overrides) > 0:
            for item_cfg in item_overrides:
                if not isinstance(item_cfg, dict) or not item_cfg.get("include", True):
                    continue
                item_id = str(item_cfg.get("id") or "")
                entry = by_id.get(item_id)
                if not entry:
                    continue
                chosen_fmt = str(item_cfg.get("format") or entry.get("format") or default_text_fmt).lstrip(".")
                chosen_name = sanitize_export_filename(
                    str(item_cfg.get("filename") or entry["defaultFilename"]),
                    fallback=entry["defaultFilename"],
                )
                selected_pairs.append((entry, chosen_name, chosen_fmt))
        else:
            for entry in entries:
                selected_pairs.append(
                    (entry, entry["defaultFilename"], str(entry.get("format") or default_text_fmt))
                )

        if not selected_pairs:
            raise ProjectError("No files selected for export.")

        # Deduplicate filenames cleanly while preserving extensions.
        resolved_files: list[tuple[str, str, bytes]] = []
        used_lower: set[str] = set()
        for entry, chosen_name, chosen_fmt in selected_pairs:
            if entry["kind"] in ("sheet", "notes"):
                fmt_clean = re.sub(r"[^A-Za-z0-9_-]", "", str(chosen_fmt or default_text_fmt).lstrip(".")) or "txt"
                p = Path(chosen_name)
                if not p.suffix:
                    chosen_name = f"{chosen_name}.{fmt_clean}"
                else:
                    fmt_clean = re.sub(r"[^A-Za-z0-9_-]", "", p.suffix.lstrip(".")) or fmt_clean
                payload, formatted_ctype = format_text_export_bytes(
                    str(entry.get("text") or ""),
                    fmt_clean,
                    song_title=str(entry.get("songTitle") or p.stem),
                    sheet_title=str(entry.get("sheetTitle") or p.stem),
                )
                mime_map = {
                    "txt": "text/plain; charset=utf-8",
                    "md": "text/markdown; charset=utf-8",
                    "lrc": "text/plain; charset=utf-8",
                    "json": "application/json; charset=utf-8",
                    "rtf": "application/rtf; charset=utf-8",
                }
                ctype = mime_map.get(fmt_clean.lower(), formatted_ctype)
            else:
                payload = bytes(entry.get("rawBytes") or b"")
                ctype = str(entry.get("contentType") or "application/octet-stream")

            candidate = chosen_name
            if candidate.lower() in used_lower:
                stem = Path(candidate).stem
                suffix = Path(candidate).suffix
                counter = 2
                while f"{stem}-{counter}{suffix}".lower() in used_lower:
                    counter += 1
                candidate = f"{stem}-{counter}{suffix}"
            used_lower.add(candidate.lower())
            resolved_files.append((candidate, ctype, payload))

        if export_mode == "separate" and len(resolved_files) == 1:
            fname, ctype, payload = resolved_files[0]
            return fname, ctype, payload

        raw_archive_name = str(opts.get("archiveName") or "").strip()
        if not raw_archive_name:
            base_title = sanitize_export_filename(song_title, fallback="Untitled Song")
            raw_archive_name = f"{base_title}.zip"
        archive_filename = sanitize_export_filename(raw_archive_name, fallback="Untitled Song.zip")
        if not archive_filename.lower().endswith(".zip"):
            archive_filename = f"{archive_filename}.zip"

        buf = io.BytesIO()
        with zipfile.ZipFile(buf, mode="w", compression=zipfile.ZIP_STORED) as zf:
            for arc_name, _ctype, data in resolved_files:
                zf.writestr(arc_name, data)
        return archive_filename, "application/zip", buf.getvalue()

    def _read_lyricists_raw(self) -> list[dict[str, Any]]:
        lfile = self.paths.lyricists_file()
        if not lfile.is_file():
            return []
        try:
            data = json.loads(lfile.read_text(encoding="utf-8"))
        except Exception as exc:
            raise ProjectError(f"Lyricists file '{lfile.name}' is corrupted JSON: {exc}") from exc
        if isinstance(data, dict) and isinstance(data.get("lyricists"), list):
            return [dict(item) for item in data["lyricists"] if isinstance(item, dict)]
        if isinstance(data, list):
            return [dict(item) for item in data if isinstance(item, dict)]
        return []

    def _write_lyricists_raw(self, items: list[dict[str, Any]]) -> None:
        self.paths.ensure_managed_dirs()
        lfile = self.paths.lyricists_file()
        tmp_file = lfile.with_suffix(".json.tmp")
        tmp_file.write_text(json.dumps({"lyricists": items}, indent=2), encoding="utf-8")
        tmp_file.replace(lfile)

    @staticmethod
    def _normalize_lyricist_inputs(
        name: str,
        personality: str = "",
        reference_lyrics: list[dict[str, Any]] | None = None,
        sample_lyrics: str = "",
        style_notes: str = "",
    ) -> tuple[str, str, list[dict[str, Any]], str]:
        clean_name = str(name or "").strip()[:80]
        raw_personality = personality if str(personality or "").strip() else style_notes
        clean_personality = str(raw_personality or "").strip()[:240]

        normalized_refs: list[dict[str, Any]] = []
        if isinstance(reference_lyrics, list):
            for idx, item in enumerate(reference_lyrics):
                if not isinstance(item, dict):
                    continue
                raw_source = str(item.get("source") or "manual").strip().lower()
                source = raw_source if raw_source in ("file", "manual", "library", "image") else "manual"
                txt = str(item.get("text") or "").strip()[:24000]
                ocr_txt = str(item.get("ocrText") or "").strip()[:12000]
                vibe = str(item.get("vibeSummary") or "").strip()[:320]
                if not txt and not vibe and not ocr_txt:
                    continue
                effective_txt = txt or ocr_txt or vibe
                ref_id = re.sub(r"[^A-Za-z0-9_-]+", "", str(item.get("id") or "")) or f"lref_{idx + 1}_{uuid.uuid4().hex[:6]}"
                title = str(item.get("title") or "").strip()[:120] or f"Reference Lyrics {len(normalized_refs) + 1}"
                line_count = len([ln for ln in effective_txt.splitlines() if ln.strip()])
                entry: dict[str, Any] = {
                    "id": ref_id,
                    "title": title,
                    "source": source,
                    "text": effective_txt,
                    "lineCount": line_count,
                }
                for opt_key in ("fileName", "fileType", "vibeSummary", "ocrText", "imageUrl", "mediaFile"):
                    if item.get(opt_key):
                        entry[opt_key] = str(item[opt_key])[:500] if opt_key != "ocrText" else ocr_txt
                normalized_refs.append(entry)

        if not normalized_refs and str(sample_lyrics or "").strip():
            raw_sample = str(sample_lyrics or "").strip()[:24000]
            normalized_refs.append(
                {
                    "id": f"lref_1_{uuid.uuid4().hex[:6]}",
                    "title": "Reference Lyrics",
                    "source": "manual",
                    "text": raw_sample,
                    "lineCount": len([ln for ln in raw_sample.splitlines() if ln.strip()]),
                }
            )

        joined_samples = "\n\n".join(ref["text"] for ref in normalized_refs)[:120000]

        if not clean_name:
            raise ProjectError("Lyricist name is required.")
        if not clean_personality and not normalized_refs:
            raise ProjectError("Please describe Personality or add reference lyrics to create a Lyricist.")

        return clean_name, clean_personality, normalized_refs, joined_samples

    def _read_reference_items_raw(self) -> list[dict[str, Any]]:
        rfile = self.paths.lyricist_references_file()
        if not rfile.is_file():
            return []
        try:
            data = json.loads(rfile.read_text(encoding="utf-8"))
        except Exception:
            return []
        if isinstance(data, dict) and isinstance(data.get("references"), list):
            return [dict(item) for item in data["references"] if isinstance(item, dict)]
        if isinstance(data, list):
            return [dict(item) for item in data if isinstance(item, dict)]
        return []

    def _write_reference_items_raw(self, items: list[dict[str, Any]]) -> None:
        self.paths.ensure_managed_dirs()
        rfile = self.paths.lyricist_references_file()
        tmp_file = rfile.with_suffix(".json.tmp")
        tmp_file.write_text(json.dumps({"references": items}, indent=2), encoding="utf-8")
        tmp_file.replace(rfile)

    def list_reference_items(self) -> list[dict[str, Any]]:
        items = self._read_reference_items_raw()
        items.sort(key=lambda x: x.get("updatedAt") or x.get("createdAt") or "", reverse=True)
        return items

    def create_reference_item(self, payload: dict[str, Any]) -> dict[str, Any]:
        raw_source = str(payload.get("source") or "manual").strip().lower()
        source = raw_source if raw_source in ("file", "manual", "library", "image") else "manual"
        txt = str(payload.get("text") or "").strip()[:24000]
        vibe = str(payload.get("vibeSummary") or "").strip()[:320]
        ocr = str(payload.get("ocrText") or "").strip()[:12000]
        effective_txt = txt or ocr or vibe
        if not effective_txt:
            raise ProjectError("Reference lyrics text or image vibe cannot be empty.")

        first_line = next(
            (ln.strip() for ln in effective_txt.splitlines() if ln.strip() and not re.fullmatch(r"\[[^\]]+\]", ln.strip())),
            "",
        )
        default_title = (first_line[:40] if first_line else "New lyrics")
        title = str(payload.get("title") or "").strip()[:120] or default_title
        now = _utc_now()
        entry: dict[str, Any] = {
            "id": re.sub(r"[^A-Za-z0-9_-]+", "", str(payload.get("id") or "")) or f"libref_{uuid.uuid4().hex[:8]}",
            "title": title,
            "source": source,
            "text": effective_txt,
            "lineCount": len([ln for ln in effective_txt.splitlines() if ln.strip()]),
            "createdAt": now,
            "updatedAt": now,
        }
        for opt_key in ("fileName", "fileType", "vibeSummary", "ocrText", "imageUrl", "mediaFile"):
            if payload.get(opt_key):
                entry[opt_key] = str(payload[opt_key])[:500] if opt_key != "ocrText" else ocr

        items = self._read_reference_items_raw()
        items.insert(0, entry)
        self._write_reference_items_raw(items)
        return entry

    def update_reference_item(self, ref_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        safe_id = re.sub(r"[^A-Za-z0-9_-]+", "", str(ref_id or ""))
        if not safe_id or safe_id != str(ref_id or ""):
            raise ProjectError("Invalid reference identifier.")
        txt = str(payload.get("text") or "").strip()[:24000]
        if not txt:
            raise ProjectError("Reference text cannot be empty.")
        items = self._read_reference_items_raw()
        for item in items:
            if item.get("id") == safe_id:
                item["text"] = txt
                if payload.get("title") is not None and str(payload.get("title")).strip():
                    item["title"] = str(payload.get("title")).strip()[:120]
                item["lineCount"] = len([ln for ln in txt.splitlines() if ln.strip()])
                item["updatedAt"] = _utc_now()
                self._write_reference_items_raw(items)
                return item
        raise ProjectError(f"Reference '{safe_id}' not found.")

    def delete_reference_item(self, ref_id: str) -> list[dict[str, Any]]:
        safe_id = re.sub(r"[^A-Za-z0-9_-]+", "", str(ref_id or ""))
        if not safe_id or safe_id != str(ref_id or ""):
            raise ProjectError("Invalid reference identifier.")
        items = self._read_reference_items_raw()
        kept: list[dict[str, Any]] = []
        removed: dict[str, Any] | None = None
        for item in items:
            if item.get("id") == safe_id:
                removed = item
            else:
                kept.append(item)
        if removed is None:
            raise ProjectError(f"Reference '{safe_id}' not found.")
        media_name = str(removed.get("mediaFile") or "")
        if media_name:
            target = (self.paths.lyricist_media_dir() / media_name).resolve()
            try:
                target.relative_to(self.paths.lyricist_media_dir().resolve())
                if target.is_file():
                    target.unlink()
            except ValueError:
                pass
        self._write_reference_items_raw(kept)
        return self.list_reference_items()

    def ingest_uploaded_reference_file(
        self,
        filename: str,
        data: bytes,
        content_type: str | None = None,
        client_analysis: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Accept ANY text file format OR ANY image file format for Lyricist training & persistence."""
        if not data:
            raise ProjectError("Uploaded reference file is empty (0 bytes).")
        self.paths.ensure_managed_dirs()
        clean_filename = Path(filename or "reference.txt").name
        ext = Path(clean_filename).suffix.lower()
        ctype = (content_type or "").split(";")[0].strip().lower()
        if not ctype:
            guessed, _ = mimetypes.guess_type(clean_filename)
            ctype = (guessed or "").lower()

        image_exts = {
            ".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp",
            ".svg", ".avif", ".ico", ".tif", ".tiff", ".heic", ".heif",
        }
        is_image = ctype.startswith("image/") or ext in image_exts

        if is_image:
            safe_name = sanitize_filename(clean_filename or "reference_image.png")
            media_id = f"limg_{uuid.uuid4().hex[:8]}"
            stored_name = f"{media_id}_{safe_name}"
            media_dir = self.paths.lyricist_media_dir()
            dest = media_dir / stored_name
            tmp_dest = media_dir / f".{stored_name}.tmp"
            tmp_dest.write_bytes(data)
            tmp_dest.replace(dest)

            embedded_txt, dims = _extract_embedded_image_text_and_dims(clean_filename, data)
            ocr_txt = _windows_winrt_ocr(dest)
            combined_ocr = "\n".join(p for p in [ocr_txt, embedded_txt] if p).strip()[:12000]

            vibe_summary = ""
            if isinstance(client_analysis, dict) and client_analysis.get("vibeSummary"):
                vibe_summary = str(client_analysis["vibeSummary"]).strip()[:240]
            if not vibe_summary:
                dim_note = f" ({dims[0]}x{dims[1]})" if dims else ""
                vibe_summary = f"Uploaded image reference {clean_filename}{dim_note}"

            combined_text = (
                f"{combined_ocr}\n\n[Image Vibe: {vibe_summary}]"
                if combined_ocr
                else f"[Image Vibe: {vibe_summary}]"
            )
            return self.create_reference_item(
                {
                    "id": media_id,
                    "title": clean_filename,
                    "source": "image",
                    "fileName": clean_filename,
                    "fileType": ctype or f"image/{ext.lstrip('.') or 'png'}",
                    "ocrText": combined_ocr,
                    "vibeSummary": vibe_summary,
                    "text": combined_text,
                    "mediaFile": stored_name,
                    "imageUrl": f"/api/lyricist-references/media/{stored_name}",
                }
            )

        # Reject obvious audio/archive binaries cleanly while permitting all text formats
        binary_non_text = {".exe", ".dll", ".zip", ".7z", ".rar", ".tar", ".gz", ".mp3", ".wav", ".flac", ".ogg", ".m4a", ".mp4"}
        if ext in binary_non_text or (b"\x00" in data[:1024] and not data.startswith((b"\xff\xfe", b"\xfe\xff"))):
            raise ProjectError(f"Unsupported binary file '{clean_filename}'. Upload a text file (.txt, .md, .lrc, .srt, .rtf, etc.) or an image file.")

        decoded = _decode_text_bytes(data)
        cleaned_txt = _clean_text_format(clean_filename, decoded)[:24000]
        if not cleaned_txt:
            raise ProjectError(f"Uploaded file '{clean_filename}' contains no readable lyric text.")

        return self.create_reference_item(
            {
                "title": clean_filename,
                "source": "file",
                "fileName": clean_filename,
                "fileType": ctype or "text/plain",
                "text": cleaned_txt,
            }
        )

    def resolve_lyricist_media_path(self, filename: str) -> Path:
        clean = Path(filename or "").name
        if not clean or clean != filename:
            raise ProjectError("Invalid media filename.")
        media_dir = self.paths.lyricist_media_dir().resolve()
        target = (media_dir / clean).resolve()
        try:
            target.relative_to(media_dir)
        except ValueError as exc:
            raise ProjectError("Media path escapes lyricist_media directory.") from exc
        if not target.is_file():
            raise ProjectError("Lyricist reference image not found.")
        return target

    def list_lyricists(self) -> list[dict[str, Any]]:
        items = self._read_lyricists_raw()
        for item in items:
            if "personality" not in item:
                item["personality"] = str(item.get("styleNotes") or "")[:240]
            if "referenceLyrics" not in item and str(item.get("sampleLyrics") or "").strip():
                txt = str(item.get("sampleLyrics") or "").strip()
                item["referenceLyrics"] = [
                    {
                        "id": "lref_legacy_1",
                        "title": "Reference Lyrics",
                        "source": "manual",
                        "text": txt,
                        "lineCount": len([ln for ln in txt.splitlines() if ln.strip()]),
                    }
                ]
        items.sort(key=lambda x: x.get("updatedAt") or x.get("createdAt") or "", reverse=True)
        return items

    def get_lyricist(self, lyricist_id: str) -> dict[str, Any] | None:
        safe_id = re.sub(r"[^A-Za-z0-9_-]+", "", str(lyricist_id or ""))
        if not safe_id or safe_id != str(lyricist_id or ""):
            return None
        for item in self.list_lyricists():
            if item.get("id") == safe_id:
                return item
        return None

    def create_lyricist(
        self,
        name: str,
        sample_lyrics: str = "",
        style_notes: str = "",
        *,
        personality: str = "",
        reference_lyrics: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        clean_name, clean_personality, norm_refs, joined_samples = self._normalize_lyricist_inputs(
            name=name,
            personality=personality,
            reference_lyrics=reference_lyrics,
            sample_lyrics=sample_lyrics,
            style_notes=style_notes,
        )
        now = _utc_now()
        entry = {
            "id": f"lyr_{uuid.uuid4().hex[:8]}",
            "name": clean_name,
            "personality": clean_personality,
            "styleNotes": clean_personality,
            "referenceLyrics": norm_refs,
            "sampleLyrics": joined_samples,
            "voiceProfile": analyze_lyricist_samples(
                joined_samples,
                style_notes=clean_personality,
                personality=clean_personality,
                reference_lyrics=norm_refs,
            ),
            "createdAt": now,
            "updatedAt": now,
        }
        items = self._read_lyricists_raw()
        items.insert(0, entry)
        self._write_lyricists_raw(items)
        return entry

    def update_lyricist(
        self,
        lyricist_id: str,
        name: str,
        sample_lyrics: str = "",
        style_notes: str = "",
        *,
        personality: str = "",
        reference_lyrics: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        safe_id = re.sub(r"[^A-Za-z0-9_-]+", "", str(lyricist_id or ""))
        if not safe_id or safe_id != str(lyricist_id or ""):
            raise ProjectError("Invalid Lyricist identifier.")
        clean_name, clean_personality, norm_refs, joined_samples = self._normalize_lyricist_inputs(
            name=name,
            personality=personality,
            reference_lyrics=reference_lyrics,
            sample_lyrics=sample_lyrics,
            style_notes=style_notes,
        )
        items = self._read_lyricists_raw()
        for item in items:
            if item.get("id") == safe_id:
                item["name"] = clean_name
                item["personality"] = clean_personality
                item["styleNotes"] = clean_personality
                item["referenceLyrics"] = norm_refs
                item["sampleLyrics"] = joined_samples
                item["voiceProfile"] = analyze_lyricist_samples(
                    joined_samples,
                    style_notes=clean_personality,
                    personality=clean_personality,
                    reference_lyrics=norm_refs,
                )
                item["updatedAt"] = _utc_now()
                self._write_lyricists_raw(items)
                return item
        raise ProjectError(f"Lyricist '{safe_id}' not found.")

    def delete_lyricist(self, lyricist_id: str) -> list[dict[str, Any]]:
        safe_id = re.sub(r"[^A-Za-z0-9_-]+", "", str(lyricist_id or ""))
        if not safe_id or safe_id != str(lyricist_id or ""):
            raise ProjectError("Invalid Lyricist identifier.")
        items = self._read_lyricists_raw()
        kept = [item for item in items if item.get("id") != safe_id]
        if len(kept) == len(items):
            raise ProjectError(f"Lyricist '{safe_id}' not found.")
        self._write_lyricists_raw(kept)
        if self.paths.projects_dir.exists():
            for entry in self.paths.projects_dir.iterdir():
                pfile = entry / "project.json"
                if entry.is_dir() and pfile.is_file():
                    try:
                        pdata = json.loads(pfile.read_text(encoding="utf-8"))
                        cur_ids = [
                            str(x).strip()
                            for x in (pdata.get("activeLyricistIds") or ([] if not pdata.get("activeLyricistId") else [pdata.get("activeLyricistId")]))
                            if str(x).strip()
                        ]
                        changed = pdata.get("activeLyricistId") == safe_id or safe_id in cur_ids
                        if changed:
                            kept_ids = [x for x in cur_ids if x != safe_id]
                            pdata["activeLyricistIds"] = kept_ids
                            pdata["activeLyricistId"] = kept_ids[0] if kept_ids else None
                            pdata["updatedAt"] = _utc_now()
                            tmp_p = entry / "project.json.tmp"
                            tmp_p.write_text(json.dumps(pdata, indent=2), encoding="utf-8")
                            tmp_p.replace(pfile)
                    except Exception:
                        pass
        return self.list_lyricists()

    def _read_custom_buttons_raw(self) -> list[dict[str, Any]]:
        cfile = self.paths.custom_buttons_file()
        if not cfile.is_file():
            return []
        try:
            data = json.loads(cfile.read_text(encoding="utf-8"))
        except Exception:
            return []
        if isinstance(data, dict) and isinstance(data.get("buttons"), list):
            return [dict(item) for item in data["buttons"] if isinstance(item, dict)]
        if isinstance(data, list):
            return [dict(item) for item in data if isinstance(item, dict)]
        return []

    def _write_custom_buttons_raw(self, items: list[dict[str, Any]]) -> None:
        self.paths.ensure_managed_dirs()
        cfile = self.paths.custom_buttons_file()
        tmp_file = cfile.with_suffix(".json.tmp")
        tmp_file.write_text(json.dumps({"buttons": items}, indent=2), encoding="utf-8")
        tmp_file.replace(cfile)

    def list_custom_buttons(self) -> list[dict[str, Any]]:
        return self._read_custom_buttons_raw()

    def create_custom_button(self, label: str, instruction: str = "") -> dict[str, Any]:
        clean_label = str(label or "").strip()[:64]
        if not clean_label:
            raise ProjectError("Custom button title is required.")
        clean_instruction = str(instruction or "").strip()[:24000]
        entry = {
            "id": f"cbtn_{uuid.uuid4().hex[:8]}",
            "label": clean_label,
            "instruction": clean_instruction,
            "initialLabel": clean_label,
            "initialInstruction": clean_instruction,
            "edited": False,
            "history": [],
            "createdAt": _utc_now(),
        }
        items = self._read_custom_buttons_raw()
        items.append(entry)
        self._write_custom_buttons_raw(items)
        return entry

    def update_custom_button(
        self,
        button_id: str,
        label: str,
        instruction: str = "",
        *,
        edited: bool | None = None,
        history: list[dict[str, Any]] | None = None,
        initial_label: str | None = None,
        initial_instruction: str | None = None,
    ) -> dict[str, Any]:
        safe_id = re.sub(r"[^A-Za-z0-9_-]+", "", str(button_id or ""))
        if not safe_id or safe_id != str(button_id or ""):
            raise ProjectError("Invalid custom button identifier.")
        clean_label = str(label or "").strip()[:64]
        if not clean_label:
            raise ProjectError("Custom button title is required.")
        clean_instruction = str(instruction or "").strip()[:24000]
        items = self._read_custom_buttons_raw()
        updated_entry: dict[str, Any] | None = None
        for item in items:
            if item.get("id") == safe_id:
                orig_label = str(item.get("initialLabel") or item.get("label") or clean_label).strip()[:64]
                orig_instr = str(
                    item.get("initialInstruction")
                    if "initialInstruction" in item
                    else item.get("instruction") or ""
                )
                if initial_label is not None and str(initial_label).strip():
                    orig_label = str(initial_label).strip()[:64]
                if initial_instruction is not None:
                    orig_instr = str(initial_instruction)
                item["initialLabel"] = orig_label
                item["initialInstruction"] = orig_instr
                if history is not None:
                    item["history"] = [
                        {
                            "label": str(h.get("label") or "").strip()[:64],
                            "instruction": str(h.get("instruction") or ""),
                            "edited": bool(h.get("edited")),
                        }
                        for h in history
                        if isinstance(h, dict) and str(h.get("label") or "").strip()
                    ][-40:]
                else:
                    existing_hist = list(item.get("history") or []) if isinstance(item.get("history"), list) else []
                    existing_hist.append(
                        {
                            "label": str(item.get("label") or "").strip()[:64],
                            "instruction": str(item.get("instruction") or ""),
                            "edited": bool(item.get("edited")),
                        }
                    )
                    item["history"] = existing_hist[-40:]
                item["label"] = clean_label
                item["instruction"] = clean_instruction
                item["edited"] = True if edited is None else bool(edited)
                item["updatedAt"] = _utc_now()
                updated_entry = dict(item)
                break
        if updated_entry is None:
            raise ProjectError(f"Custom button '{safe_id}' not found.")
        self._write_custom_buttons_raw(items)
        return updated_entry

    def delete_custom_button(self, button_id: str) -> list[dict[str, Any]]:
        safe_id = re.sub(r"[^A-Za-z0-9_-]+", "", str(button_id or ""))
        if not safe_id or safe_id != str(button_id or ""):
            raise ProjectError("Invalid custom button identifier.")
        items = self._read_custom_buttons_raw()
        kept = [item for item in items if item.get("id") != safe_id]
        if len(kept) == len(items):
            raise ProjectError(f"Custom button '{safe_id}' not found.")
        self._write_custom_buttons_raw(kept)
        return kept

    def replace_custom_buttons(self, buttons: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """Atomically replace custom buttons list for unified Undo/Redo synchronization."""
        cleaned: list[dict[str, Any]] = []
        seen_ids: set[str] = set()
        for item in buttons or []:
            if not isinstance(item, dict):
                continue
            raw_id = re.sub(r"[^A-Za-z0-9_-]+", "", str(item.get("id") or "")) or f"cbtn_{uuid.uuid4().hex[:8]}"
            if raw_id in seen_ids:
                continue
            seen_ids.add(raw_id)
            clean_label = str(item.get("label") or "").strip()[:64]
            if not clean_label:
                continue
            clean_instruction = str(item.get("instruction") or "").strip()[:24000]
            orig_label = str(item.get("initialLabel") or clean_label).strip()[:64] or clean_label
            orig_instr = str(
                item.get("initialInstruction") if "initialInstruction" in item else clean_instruction
            )[:24000]
            raw_hist = item.get("history") if isinstance(item.get("history"), list) else []
            norm_hist = [
                {
                    "label": str(h.get("label") or "").strip()[:64],
                    "instruction": str(h.get("instruction") or "")[:24000],
                    "edited": bool(h.get("edited")),
                }
                for h in raw_hist
                if isinstance(h, dict) and str(h.get("label") or "").strip()
            ][-40:]
            cleaned.append(
                {
                    "id": raw_id,
                    "label": clean_label,
                    "instruction": clean_instruction,
                    "initialLabel": orig_label,
                    "initialInstruction": orig_instr,
                    "edited": bool(item.get("edited")),
                    "history": norm_hist,
                    "createdAt": str(item.get("createdAt") or _utc_now()),
                    "updatedAt": str(item.get("updatedAt") or _utc_now()),
                }
            )
        self._write_custom_buttons_raw(cleaned)
        return cleaned

    def replace_lyricists(self, lyricists: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """Atomically replace saved Lyricists list for unified Undo/Redo synchronization."""
        cleaned: list[dict[str, Any]] = []
        seen_ids: set[str] = set()
        for item in lyricists or []:
            if not isinstance(item, dict):
                continue
            raw_id = re.sub(r"[^A-Za-z0-9_-]+", "", str(item.get("id") or "")) or f"lyr_{uuid.uuid4().hex[:8]}"
            if raw_id in seen_ids:
                continue
            seen_ids.add(raw_id)
            clean_name = str(item.get("name") or "").strip()[:80]
            if not clean_name:
                continue
            raw_pers = str(item.get("personality") or item.get("styleNotes") or "").strip()[:240]
            raw_refs = item.get("referenceLyrics") if isinstance(item.get("referenceLyrics"), list) else []
            norm_refs: list[dict[str, Any]] = []
            for idx, r in enumerate(raw_refs):
                if not isinstance(r, dict):
                    continue
                txt = str(r.get("text") or "").strip()[:24000]
                ocr = str(r.get("ocrText") or "").strip()[:12000]
                vibe = str(r.get("vibeSummary") or "").strip()[:320]
                eff = txt or ocr or vibe
                if not eff:
                    continue
                r_id = re.sub(r"[^A-Za-z0-9_-]+", "", str(r.get("id") or "")) or f"lref_{idx + 1}_{uuid.uuid4().hex[:6]}"
                src = str(r.get("source") or "manual").strip().lower()
                entry: dict[str, Any] = {
                    "id": r_id,
                    "title": str(r.get("title") or "").strip()[:120] or f"Reference Lyrics {len(norm_refs) + 1}",
                    "source": src if src in ("file", "manual", "library", "image") else "manual",
                    "text": eff,
                    "lineCount": len([ln for ln in eff.splitlines() if ln.strip()]),
                }
                for opt_key in ("fileName", "fileType", "vibeSummary", "ocrText", "imageUrl", "mediaFile"):
                    if r.get(opt_key):
                        entry[opt_key] = str(r[opt_key])[:500] if opt_key != "ocrText" else ocr
                norm_refs.append(entry)
            joined_samples = "\n\n".join(ref["text"] for ref in norm_refs)[:120000] or str(item.get("sampleLyrics") or "").strip()[:120000]
            if not raw_pers and not norm_refs and not joined_samples:
                continue
            vp = str(item.get("voiceProfile") or "").strip()
            if not vp:
                vp = analyze_lyricist_samples(
                    joined_samples,
                    style_notes=raw_pers,
                    personality=raw_pers,
                    reference_lyrics=norm_refs,
                )
            cleaned.append(
                {
                    "id": raw_id,
                    "name": clean_name,
                    "personality": raw_pers,
                    "styleNotes": raw_pers,
                    "referenceLyrics": norm_refs,
                    "sampleLyrics": joined_samples,
                    "voiceProfile": vp,
                    "createdAt": str(item.get("createdAt") or _utc_now()),
                    "updatedAt": str(item.get("updatedAt") or _utc_now()),
                }
            )
        self._write_lyricists_raw(cleaned)
        return self.list_lyricists()



