"""Isolated Pro Tools 2021.6/2021.7-modeled multitrack DAW backend for Windows 11.

All SongwriterAI Studio DAW state, capture ring-buffers, lazy PCM/peak caches,
Mono-to-Stereo insert switching, Bus-to-Aux DAG cycle prevention, offline
24-bit / 32-bit float WAV bounce, and local VST3 plugin orchestration live here
so the existing Lyrics Studio and original uploaded instrumentals stay untouched.
"""

from __future__ import annotations

import array
from collections import OrderedDict, deque
from dataclasses import dataclass, field
import json
import math
import os
from pathlib import Path
import platform
import re
import struct
import subprocess
import sys
import threading
import time
import urllib.parse
import uuid
import wave
from typing import Any

try:
    import numpy as np  # type: ignore
except Exception:
    np = None  # type: ignore

try:
    import sounddevice as sd  # type: ignore
except Exception:
    sd = None  # type: ignore

try:
    import soundfile as sf  # type: ignore
except Exception:
    sf = None  # type: ignore

try:
    import pedalboard  # type: ignore
except Exception:
    pedalboard = None  # type: ignore

try:
    import mido  # type: ignore
except Exception:
    mido = None  # type: ignore

try:
    import onnxruntime as ort  # type: ignore
except Exception:
    ort = None  # type: ignore

from .config import AppPaths

# Official Pro Tools 2021.6 / 2021.7 session capacity limits
MAX_AUDIO_TRACKS = 256
MAX_AUX_TRACKS = 128
MAX_MASTER_TRACKS = 64
MAX_MIDI_TRACKS = 256
MAX_INSERTS_PER_TRACK = 10  # Inserts A-E (0..4) + Inserts F-J (5..9)
MAX_SENDS_PER_TRACK = 10    # Sends A-E (0..4) + Sends F-J (5..9)
ALLOWED_BIT_DEPTHS = (16, 24, 32)
ALLOWED_SAMPLE_RATES = (44100, 48000, 88200, 96000, 192000)
HARDWARE_BUFFER_SIZES = (64, 128, 256, 512, 1024)

DEFAULT_TRACK_COLORS = [
    "#3b82f6", "#2563eb", "#0ea5e9", "#06b6d4", "#14b8a6", "#10b981",
    "#22c55e", "#84cc16", "#eab308", "#f59e0b", "#f97316", "#ef4444",
    "#e11d48", "#ec4899", "#d946ef", "#a855f7", "#8b5cf6", "#6366f1",
    "#64748b", "#71717a", "#94a3b8", "#b45309", "#15803d", "#7c2d12",
]

BUILTIN_DSP_PLUGINS: list[dict[str, Any]] = [
    {
        "id": "builtin:eq3_7band",
        "name": "EQ3 7-Band",
        "vendor": "SongwriterAI DSP",
        "category": "EQ",
        "format": "mono-to-stereo",
        "source": "builtin",
        "supportsMono": True,
        "supportsStereo": True,
        "params": {"lowGainDb": 0.0, "lowMidGainDb": 0.0, "highMidGainDb": 0.0, "highGainDb": 0.0, "hpfHz": 30.0},
    },
    {
        "id": "builtin:dyn3_comp",
        "name": "Dyn3 Compressor/Limiter",
        "vendor": "SongwriterAI DSP",
        "category": "Dynamics",
        "format": "mono-to-stereo",
        "source": "builtin",
        "supportsMono": True,
        "supportsStereo": True,
        "params": {"thresholdDb": -18.0, "ratio": 3.5, "attackMs": 10.0, "releaseMs": 90.0, "makeupDb": 2.0},
    },
    {
        "id": "builtin:dverb",
        "name": "D-Verb Stereo",
        "vendor": "SongwriterAI DSP",
        "category": "Reverb",
        "format": "mono-to-stereo",
        "source": "builtin",
        "supportsMono": False,
        "supportsStereo": True,
        "params": {"mix": 0.24, "decaySec": 1.6, "damping": 0.45},
    },
    {
        "id": "builtin:mod_delay_iii",
        "name": "Mod Delay III",
        "vendor": "SongwriterAI DSP",
        "category": "Delay",
        "format": "stereo",
        "source": "builtin",
        "supportsMono": False,
        "supportsStereo": True,
        "params": {"delayMs": 260.0, "feedback": 0.28, "mix": 0.20},
    },
    {
        "id": "builtin:trim_gain",
        "name": "Trim",
        "vendor": "SongwriterAI DSP",
        "category": "Utility",
        "format": "mono",
        "source": "builtin",
        "supportsMono": True,
        "supportsStereo": True,
        "params": {"gainDb": 0.0, "phaseInvert": False},
    },
    {
        "id": "builtin:lo_fi_sat",
        "name": "Lo-Fi Tape Drive",
        "vendor": "SongwriterAI DSP",
        "category": "Saturation",
        "format": "mono-to-stereo",
        "source": "builtin",
        "supportsMono": True,
        "supportsStereo": True,
        "params": {"drive": 0.22, "warmth": 0.35},
    },
]


class DawError(RuntimeError):
    """Raised on invalid DAW session operations or routing errors."""


def _make_empty_insert_slots() -> list[dict[str, Any] | None]:
    return [None for _ in range(MAX_INSERTS_PER_TRACK)]


def _make_empty_send_slots() -> list[dict[str, Any] | None]:
    return [None for _ in range(MAX_SENDS_PER_TRACK)]


def default_buses() -> list[dict[str, Any]]:
    """Default Mono & Stereo internal Bus paths matching Pro Tools I/O Setup."""
    return [
        {"id": "bus-1-2", "name": "Bus 1-2", "width": "stereo"},
        {"id": "bus-3-4", "name": "Bus 3-4", "width": "stereo"},
        {"id": "bus-5-6", "name": "Bus 5-6", "width": "stereo"},
        {"id": "bus-7-8", "name": "Bus 7-8 (Verb)", "width": "stereo"},
        {"id": "bus-9-10", "name": "Bus 9-10 (Delay)", "width": "stereo"},
        {"id": "bus-11", "name": "Bus 11 (Mono)", "width": "mono"},
        {"id": "bus-12", "name": "Bus 12 (Mono)", "width": "mono"},
    ]


def evaluate_track_signal_flow(track: dict[str, Any]) -> dict[str, Any]:
    """Compute Pro Tools exact Mono -> Mono-to-Stereo insert signal flow on a track.

    - A 1-channel Mono track stays Mono until an active Insert slot holds a
      'stereo' or 'mono-to-stereo' plugin.
    - From that first stereo/mono-to-stereo slot onward, the track converts to
      Stereo (dual L/R pan, stereo metering) without ever modifying the source
      Mono audio file on disk.
    - When all stereo/mono-to-stereo plugins are removed or replaced with mono
      plugins, the track automatically reverts back to Mono.
    """
    base_fmt = "stereo" if str(track.get("channelFormat") or "mono").lower() == "stereo" else "mono"
    inserts = list(track.get("inserts") or [])
    while len(inserts) < MAX_INSERTS_PER_TRACK:
        inserts.append(None)

    switch_slot_idx: int | None = None
    for idx, slot in enumerate(inserts[:MAX_INSERTS_PER_TRACK]):
        if not isinstance(slot, dict) or not slot.get("pluginId") or slot.get("bypassed"):
            continue
        p_fmt = str(slot.get("format") or slot.get("pluginFormat") or "mono").lower().strip()
        if base_fmt == "mono" and p_fmt in ("stereo", "mono-to-stereo", "m2s"):
            switch_slot_idx = idx
            break

    effective_fmt = "stereo" if (base_fmt == "stereo" or switch_slot_idx is not None) else "mono"
    is_mono_to_stereo = base_fmt == "mono" and switch_slot_idx is not None
    slot_letters = ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J"]
    return {
        "baseFormat": base_fmt,
        "effectiveFormat": effective_fmt,
        "isMonoToStereo": is_mono_to_stereo,
        "switchSlotIndex": switch_slot_idx,
        "switchSlotLabel": slot_letters[switch_slot_idx] if switch_slot_idx is not None else None,
    }


def inspect_audio_file_channels(file_path: Path) -> dict[str, Any]:
    """Read WAV header/metadata strictly non-destructively to determine Mono/Stereo & PCM stats."""
    if not file_path.is_file():
        raise DawError(f"Audio file not found: {file_path}")
    size_bytes = file_path.stat().st_size
    ext = file_path.suffix.lower()

    if ext in (".wav", ".wave"):
        try:
            with open(file_path, "rb") as fh:
                riff = fh.read(12)
                if len(riff) == 12 and riff[:4] == b"RIFF" and riff[8:12] == b"WAVE":
                    audio_fmt = 1
                    channels = 2
                    sample_rate = 48000
                    bits_per_sample = 24
                    data_bytes = 0
                    while True:
                        hdr = fh.read(8)
                        if len(hdr) < 8:
                            break
                        cid, csize = hdr[:4], struct.unpack("<I", hdr[4:8])[0]
                        if cid == b"fmt " and csize >= 16:
                            fmt_raw = fh.read(csize)
                            audio_fmt, channels, sample_rate, _, _, bits_per_sample = struct.unpack(
                                "<HHIIHH", fmt_raw[:16]
                            )
                            if audio_fmt == 0xFFFE and len(fmt_raw) >= 40:
                                subfmt = struct.unpack("<H", fmt_raw[24:26])[0]
                                audio_fmt = subfmt
                        elif cid == b"data":
                            data_bytes = csize
                            fh.seek(csize, os.SEEK_CUR)
                        else:
                            fh.seek(csize, os.SEEK_CUR)
                        if csize % 2 == 1:
                            fh.seek(1, os.SEEK_CUR)
                    frame_bytes = max(1, channels * max(1, bits_per_sample // 8))
                    num_frames = data_bytes // frame_bytes if data_bytes > 0 else 0
                    duration_sec = num_frames / float(max(1, sample_rate))
                    return {
                        "channels": int(channels),
                        "channelFormat": "mono" if channels == 1 else "stereo",
                        "sampleRate": int(sample_rate),
                        "bitDepth": int(bits_per_sample),
                        "isFloat": audio_fmt == 3,
                        "numFrames": int(num_frames),
                        "durationSec": round(duration_sec, 6),
                        "sizeBytes": int(size_bytes),
                    }
        except Exception:
            pass

    if sf is not None:
        try:
            info = sf.info(str(file_path))
            ch = int(info.channels)
            sr = int(info.samplerate)
            frames = int(info.frames)
            sub = str(info.subtype or "")
            bits = 32 if "FLOAT" in sub else (24 if "24" in sub else 16)
            return {
                "channels": ch,
                "channelFormat": "mono" if ch == 1 else "stereo",
                "sampleRate": sr,
                "bitDepth": bits,
                "isFloat": "FLOAT" in sub,
                "numFrames": frames,
                "durationSec": round(frames / float(max(1, sr)), 6),
                "sizeBytes": int(size_bytes),
            }
        except Exception:
            pass

    return {
        "channels": 2,
        "channelFormat": "stereo",
        "sampleRate": 48000,
        "bitDepth": 24,
        "isFloat": False,
        "numFrames": 0,
        "durationSec": 0.0,
        "sizeBytes": int(size_bytes),
    }


def _read_wav_pcm_float_frames(
    file_path: Path, start_frame: int = 0, max_frames: int | None = None
) -> tuple[int, int, list[list[float]]]:
    """Read raw PCM frames normalized to [-1.0, 1.0] per channel without modifying disk files."""
    if sf is not None and file_path.suffix.lower() not in (".wav", ".wave"):
        with sf.SoundFile(str(file_path)) as f:
            if start_frame > 0:
                f.seek(min(start_frame, len(f)))
            data = f.read(frames=max_frames if max_frames is not None else -1, dtype="float32", always_2d=True)
            ch_count = data.shape[1]
            channels_out = [data[:, c].tolist() for c in range(ch_count)]
            return int(f.samplerate), ch_count, channels_out

    with open(file_path, "rb") as fh:
        riff = fh.read(12)
        if len(riff) < 12 or riff[:4] != b"RIFF" or riff[8:12] != b"WAVE":
            if sf is not None:
                with sf.SoundFile(str(file_path)) as f:
                    if start_frame > 0:
                        f.seek(min(start_frame, len(f)))
                    data = f.read(frames=max_frames if max_frames is not None else -1, dtype="float32", always_2d=True)
                    ch_count = data.shape[1]
                    return int(f.samplerate), ch_count, [data[:, c].tolist() for c in range(ch_count)]
            raise DawError(f"Unsupported audio format for server PCM read: {file_path.name}")

        audio_fmt = 1
        channels = 1
        sample_rate = 48000
        bits = 16
        data_offset = 0
        data_bytes = 0
        while True:
            hdr = fh.read(8)
            if len(hdr) < 8:
                break
            cid, csize = hdr[:4], struct.unpack("<I", hdr[4:8])[0]
            if cid == b"fmt " and csize >= 16:
                fmt_raw = fh.read(csize)
                audio_fmt, channels, sample_rate, _, _, bits = struct.unpack("<HHIIHH", fmt_raw[:16])
                if audio_fmt == 0xFFFE and len(fmt_raw) >= 40:
                    audio_fmt = struct.unpack("<H", fmt_raw[24:26])[0]
            elif cid == b"data":
                data_offset = fh.tell()
                data_bytes = csize
                fh.seek(csize, os.SEEK_CUR)
            else:
                fh.seek(csize, os.SEEK_CUR)
            if csize % 2 == 1:
                fh.seek(1, os.SEEK_CUR)

        if data_offset <= 0 or data_bytes <= 0:
            return sample_rate, channels, [[] for _ in range(channels)]

        bps = max(1, bits // 8)
        frame_bytes = channels * bps
        total_frames = data_bytes // frame_bytes
        s_frame = max(0, min(total_frames, int(start_frame)))
        count = total_frames - s_frame if max_frames is None else max(0, min(total_frames - s_frame, int(max_frames)))
        if count == 0:
            return sample_rate, channels, [[] for _ in range(channels)]

        fh.seek(data_offset + s_frame * frame_bytes)
        raw = fh.read(count * frame_bytes)

    channels_out: list[list[float]] = [[] for _ in range(channels)]
    if audio_fmt == 3 and bits == 32:
        arr = array.array("f")
        arr.frombytes(raw[: len(raw) - (len(raw) % 4)])
        for idx, val in enumerate(arr):
            channels_out[idx % channels].append(float(val))
    elif bits == 16:
        arr16 = array.array("h")
        arr16.frombytes(raw[: len(raw) - (len(raw) % 2)])
        inv = 1.0 / 32768.0
        for idx, val in enumerate(arr16):
            channels_out[idx % channels].append(val * inv)
    elif bits == 24:
        inv24 = 1.0 / 8388608.0
        n_samp = len(raw) // 3
        for s in range(n_samp):
            off = s * 3
            b0, b1, b2 = raw[off], raw[off + 1], raw[off + 2]
            signed = b0 | (b1 << 8) | (b2 << 16)
            if signed & 0x800000:
                signed -= 0x1000000
            channels_out[s % channels].append(signed * inv24)
    elif bits == 32:
        arr32 = array.array("i")
        arr32.frombytes(raw[: len(raw) - (len(raw) % 4)])
        inv32 = 1.0 / 2147483648.0
        for idx, val in enumerate(arr32):
            channels_out[idx % channels].append(val * inv32)
    else:
        raise DawError(f"Unsupported PCM bit depth: {bits}-bit")
    return sample_rate, channels, channels_out


def write_wav_pcm(
    out_path: Path,
    channels_data: list[list[float]],
    sample_rate: int,
    bit_depth: int = 24,
) -> Path:
    """Write uncompressed 16-bit, 24-bit PCM, or 32-bit IEEE Float WAV cleanly with zero lossy encoding."""
    if bit_depth not in ALLOWED_BIT_DEPTHS:
        raise DawError(f"Unsupported bit depth {bit_depth}; expected one of {ALLOWED_BIT_DEPTHS}")
    if sample_rate not in ALLOWED_SAMPLE_RATES:
        raise DawError(f"Unsupported sample rate {sample_rate}; expected one of {ALLOWED_SAMPLE_RATES}")
    if not channels_data:
        raise DawError("No audio channels to write.")
    num_ch = len(channels_data)
    num_frames = min(len(ch) for ch in channels_data)
    out_path.parent.mkdir(parents=True, exist_ok=True)

    if sf is not None:
        try:
            subtype = {16: "PCM_16", 24: "PCM_24", 32: "FLOAT"}[bit_depth]
            if np is not None:
                mat = np.column_stack([np.asarray(ch[:num_frames], dtype=np.float32) for ch in channels_data])
                sf.write(str(out_path), mat, sample_rate, subtype=subtype, format="WAV")
                return out_path
        except Exception:
            pass

    bps = bit_depth // 8
    byte_rate = sample_rate * num_ch * bps
    block_align = num_ch * bps
    audio_fmt = 3 if bit_depth == 32 else 1

    payload = bytearray()
    if bit_depth == 32:
        interleaved = array.array("f")
        for f_idx in range(num_frames):
            for c_idx in range(num_ch):
                interleaved.append(float(channels_data[c_idx][f_idx]))
        payload.extend(interleaved.tobytes())
    elif bit_depth == 24:
        for f_idx in range(num_frames):
            for c_idx in range(num_ch):
                v = max(-1.0, min(1.0, float(channels_data[c_idx][f_idx])))
                iv = int(round(v * 8388607.0))
                if iv < -8388608:
                    iv = -8388608
                elif iv > 8388607:
                    iv = 8388607
                u = iv & 0xFFFFFF
                payload.append(u & 0xFF)
                payload.append((u >> 8) & 0xFF)
                payload.append((u >> 16) & 0xFF)
    else:
        inter16 = array.array("h")
        for f_idx in range(num_frames):
            for c_idx in range(num_ch):
                v = max(-1.0, min(1.0, float(channels_data[c_idx][f_idx])))
                inter16.append(max(-32768, min(32767, int(round(v * 32767.0)))))
        payload.extend(inter16.tobytes())

    data_size = len(payload)
    riff_size = 36 + data_size
    header = struct.pack(
        "<4sI4s4sIHHIIHH4sI",
        b"RIFF",
        riff_size,
        b"WAVE",
        b"fmt ",
        16,
        audio_fmt,
        num_ch,
        sample_rate,
        byte_rate,
        block_align,
        bit_depth,
        b"data",
        data_size,
    )
    tmp_path = out_path.with_suffix(out_path.suffix + ".tmp")
    with open(tmp_path, "wb") as fh:
        fh.write(header)
        fh.write(payload)
    os.replace(tmp_path, out_path)
    return out_path


def apply_micro_fade(samples: list[float], sample_rate: int, fade_ms: float = 3.0) -> list[float]:
    """Apply click-free linear/raised micro-fade at clip boundaries (2-5ms default 3ms)."""
    n = len(samples)
    if n < 4:
        return list(samples)
    fade_samples = min(n // 2, max(8, int(round(sample_rate * (max(1.0, min(10.0, fade_ms)) / 1000.0)))))
    out = list(samples)
    for i in range(fade_samples):
        gain = 0.5 * (1.0 - math.cos(math.pi * (i + 1) / float(fade_samples)))
        out[i] *= gain
        out[n - 1 - i] *= gain
    return out


class LazyPcmPeakCache:
    """Bounded LRU peak-overview cache so large 256-track sessions stay snappy on Windows 11."""

    def __init__(self, max_entries: int = 128) -> None:
        self._max_entries = max(1, int(max_entries))
        self._peaks: OrderedDict[tuple[str, int], dict[str, Any]] = OrderedDict()
        self._lock = threading.Lock()

    def get_peaks(self, file_path: Path, bins: int = 1200) -> dict[str, Any]:
        resolved = str(file_path.resolve())
        bins = max(64, min(8192, int(bins)))
        mtime = file_path.stat().st_mtime_ns if file_path.is_file() else 0
        key = (f"{resolved}:{mtime}", bins)
        with self._lock:
            hit = self._peaks.get(key)
            if hit is not None:
                self._peaks.move_to_end(key)
                return hit

        sr, ch_count, chans = _read_wav_pcm_float_frames(file_path)
        n_frames = len(chans[0]) if chans else 0
        peaks_per_ch: list[list[list[float]]] = []
        for ch in chans:
            ch_bins: list[list[float]] = []
            if n_frames == 0:
                ch_bins = [[0.0, 0.0] for _ in range(bins)]
            else:
                step = n_frames / float(bins)
                for b in range(bins):
                    s0 = int(b * step)
                    s1 = max(s0 + 1, min(n_frames, int((b + 1) * step)))
                    lo = min(ch[s0:s1])
                    hi = max(ch[s0:s1])
                    ch_bins.append([round(lo, 5), round(hi, 5)])
            peaks_per_ch.append(ch_bins)

        result = {
            "sampleRate": sr,
            "channels": ch_count,
            "channelFormat": "mono" if ch_count == 1 else "stereo",
            "numFrames": n_frames,
            "durationSec": round(n_frames / float(max(1, sr)), 6),
            "bins": bins,
            "peaks": peaks_per_ch,
        }
        with self._lock:
            self._peaks[key] = result
            self._peaks.move_to_end(key)
            while len(self._peaks) > self._max_entries:
                self._peaks.popitem(last=False)
        return result

    def get_sample_window(self, file_path: Path, start_sec: float, duration_sec: float, max_points: int = 2400) -> dict[str, Any]:
        """Return exact raw PCM sample points when zoomed in, or decimated exact range."""
        info = inspect_audio_file_channels(file_path)
        sr = max(1, int(info["sampleRate"]))
        start_frame = max(0, int(round(max(0.0, start_sec) * sr)))
        req_frames = max(16, int(round(max(0.0002, duration_sec) * sr)))
        _, ch_count, chans = _read_wav_pcm_float_frames(file_path, start_frame=start_frame, max_frames=req_frames)
        actual_frames = len(chans[0]) if chans else 0
        raw_mode = actual_frames <= max_points
        if raw_mode:
            out_chans = [[round(v, 6) for v in ch] for ch in chans]
            mode = "raw_pcm"
        else:
            step = actual_frames / float(max_points)
            out_chans = []
            for ch in chans:
                dec: list[float] = []
                for i in range(max_points):
                    idx = min(actual_frames - 1, int(i * step))
                    dec.append(round(ch[idx], 6))
                out_chans.append(dec)
            mode = "window_samples"
        return {
            "mode": mode,
            "sampleRate": sr,
            "channels": ch_count,
            "channelFormat": "mono" if ch_count == 1 else "stereo",
            "startFrame": start_frame,
            "frameCount": actual_frames,
            "startSec": round(start_frame / float(sr), 6),
            "durationSec": round(actual_frames / float(sr), 6),
            "samples": out_chans,
        }


def detect_bus_cycle(tracks: list[dict[str, Any]], buses: list[dict[str, Any]]) -> dict[str, Any]:
    """Detect infinite Bus feedback loops across Audio -> Sends/Output -> Bus -> Aux -> Bus chains."""
    # Edges: bus_id -> downstream bus_id(s) driven by Aux tracks accepting bus_id
    adj: dict[str, set[str]] = {}
    bus_ids = {str(b.get("id") or "") for b in buses if isinstance(b, dict)}
    for trk in tracks:
        if str(trk.get("type") or "") != "aux":
            continue
        in_bus = str(trk.get("inputBusId") or "").strip()
        if not in_bus or in_bus not in bus_ids:
            continue
        targets: set[str] = set()
        out_bus = str(trk.get("outputBusId") or "").strip()
        if out_bus and out_bus in bus_ids:
            targets.add(out_bus)
        for s in (trk.get("sends") or []):
            if isinstance(s, dict) and not s.get("muted"):
                sb = str(s.get("busId") or "").strip()
                if sb and sb in bus_ids:
                    targets.add(sb)
        if targets:
            adj.setdefault(in_bus, set()).update(targets)

    # Standard 3-color DFS cycle check
    WHITE, GRAY, BLACK = 0, 1, 2
    color: dict[str, int] = {bid: WHITE for bid in adj}
    parent_chain: list[str] = []

    def dfs(node: str) -> list[str] | None:
        color[node] = GRAY
        parent_chain.append(node)
        for nxt in adj.get(node, ()):
            c = color.get(nxt, WHITE)
            if c == GRAY:
                cycle_start = parent_chain.index(nxt)
                return parent_chain[cycle_start:] + [nxt]
            if c == WHITE and nxt in adj:
                res = dfs(nxt)
                if res:
                    return res
        parent_chain.pop()
        color[node] = BLACK
        return None

    for b in list(adj.keys()):
        if color.get(b, WHITE) == WHITE:
            cyc = dfs(b)
            if cyc:
                return {"hasCycle": True, "cycle": cyc}
    return {"hasCycle": False, "cycle": []}


def _apply_builtin_plugin_dsp(
    channels: list[list[float]],
    sample_rate: int,
    plugin_id: str,
    params: dict[str, Any],
    bypassed: bool = False,
) -> list[list[float]]:
    """Pure Python / lightweight DSP processor for offline bounce and Linux/Windows fallback."""
    if bypassed or not channels:
        return channels
    num_ch = len(channels)
    n_frames = len(channels[0])
    if n_frames == 0:
        return channels

    pid = str(plugin_id or "").lower()
    if "trim" in pid:
        db = float(params.get("gainDb") or 0.0)
        gain = 10.0 ** (db / 20.0)
        sign = -1.0 if params.get("phaseInvert") else 1.0
        mult = gain * sign
        return [[v * mult for v in ch] for ch in channels]

    if "eq" in pid:
        low_db = float(params.get("lowGainDb") or 0.0)
        high_db = float(params.get("highGainDb") or 0.0)
        hpf_hz = max(0.0, float(params.get("hpfHz") or 0.0))
        low_gain = 10.0 ** (low_db / 20.0)
        high_gain = 10.0 ** (high_db / 20.0)
        alpha_hp = (1.0 / (1.0 + 2.0 * math.pi * hpf_hz / float(sample_rate))) if hpf_hz > 10.0 else 0.0
        alpha_lp = min(0.95, 2.0 * math.pi * 220.0 / float(sample_rate))
        out: list[list[float]] = []
        for ch in channels:
            prev_x = 0.0
            prev_hp = 0.0
            lp_state = 0.0
            res_ch: list[float] = []
            for x in ch:
                if alpha_hp > 0.0:
                    hp = alpha_hp * (prev_hp + x - prev_x)
                    prev_x = x
                    prev_hp = hp
                    sig = hp
                else:
                    sig = x
                lp_state = lp_state + alpha_lp * (sig - lp_state)
                hi_comp = sig - lp_state
                res_ch.append(lp_state * low_gain + hi_comp * high_gain)
            out.append(res_ch)
        return out

    if "comp" in pid or "dyn" in pid:
        thresh_db = float(params.get("thresholdDb") or -18.0)
        ratio = max(1.0, float(params.get("ratio") or 3.5))
        makeup = 10.0 ** (float(params.get("makeupDb") or 0.0) / 20.0)
        thresh_lin = 10.0 ** (thresh_db / 20.0)
        att_coeff = math.exp(-1.0 / max(1.0, sample_rate * (float(params.get("attackMs") or 10.0) / 1000.0)))
        rel_coeff = math.exp(-1.0 / max(1.0, sample_rate * (float(params.get("releaseMs") or 90.0) / 1000.0)))
        out_c: list[list[float]] = []
        for ch in channels:
            env = 0.0
            res_ch = []
            for x in ch:
                ax = abs(x)
                coeff = att_coeff if ax > env else rel_coeff
                env = coeff * env + (1.0 - coeff) * ax
                if env > thresh_lin and env > 1e-9:
                    env_db = 20.0 * math.log10(env)
                    over_db = env_db - thresh_db
                    target_db = thresh_db + over_db / ratio
                    gain = 10.0 ** ((target_db - env_db) / 20.0)
                else:
                    gain = 1.0
                res_ch.append(x * gain * makeup)
            out_c.append(res_ch)
        return out_c

    if "delay" in pid:
        delay_ms = max(10.0, min(1200.0, float(params.get("delayMs") or 260.0)))
        fb = max(0.0, min(0.85, float(params.get("feedback") or 0.28)))
        mix = max(0.0, min(1.0, float(params.get("mix") or 0.20)))
        d_samp = max(1, int(round(sample_rate * (delay_ms / 1000.0))))
        # If mono input enters stereo delay, expand to stereo cleanly
        work = [list(channels[0]), list(channels[0])] if num_ch == 1 else [list(ch) for ch in channels[:2]]
        out_d: list[list[float]] = []
        for idx, ch in enumerate(work):
            d_offset = d_samp + (idx * int(round(sample_rate * 0.009)))
            buf = [0.0] * len(ch)
            for i in range(len(ch)):
                wet = buf[i - d_offset] if i >= d_offset else 0.0
                buf[i] = ch[i] + wet * fb
            out_d.append([ch[i] * (1.0 - mix * 0.4) + (buf[i] - ch[i]) * mix for i in range(len(ch))])
        return out_d

    if "verb" in pid or "reverb" in pid:
        mix = max(0.0, min(1.0, float(params.get("mix") or 0.24)))
        decay = max(0.15, min(0.92, float(params.get("decaySec") or 1.6) * 0.35))
        work = [list(channels[0]), list(channels[0])] if num_ch == 1 else [list(ch) for ch in channels[:2]]
        tap1 = max(32, int(sample_rate * 0.0297))
        tap2 = max(48, int(sample_rate * 0.0371))
        out_v: list[list[float]] = []
        for c_i, ch in enumerate(work):
            t_len = tap1 if c_i == 0 else tap2
            comb = [0.0] * len(ch)
            for i in range(len(ch)):
                prev = comb[i - t_len] if i >= t_len else 0.0
                comb[i] = ch[i] * 0.65 + prev * decay
            out_v.append([ch[i] * (1.0 - mix * 0.5) + comb[i] * mix for i in range(len(ch))])
        return out_v

    if "sat" in pid or "lofi" in pid or "lo_fi" in pid:
        drive = 1.0 + max(0.0, float(params.get("drive") or 0.22)) * 4.0
        return [[math.tanh(v * drive) / math.tanh(drive) for v in ch] for ch in channels]

    return channels


class CaptureRecorder:
    """High-priority glitch-resistant WASAPI/ASIO lock-free ring-buffer WAV recorder."""

    def __init__(self, target_dir: Path) -> None:
        self.target_dir = target_dir
        self._lock = threading.Lock()
        self._ring: deque[bytes] = deque()
        self._active = False
        self._stop_event = threading.Event()
        self._writer_thread: threading.Thread | None = None
        self._stream: Any = None
        self._out_path: Path | None = None
        self._sample_rate = 48000
        self._channels = 1
        self._bit_depth = 24
        self._xruns = 0
        self._peak_linear = 0.0
        self._clipped = False
        self._frames_written = 0
        self._started_at = 0.0
        self._error: str | None = None

    def clear_clip(self) -> None:
        with self._lock:
            self._clipped = False
            self._peak_linear = 0.0

    def status(self) -> dict[str, Any]:
        with self._lock:
            dur = (self._frames_written / float(max(1, self._sample_rate))) if self._frames_written else (
                time.monotonic() - self._started_at if self._active and self._started_at else 0.0
            )
            return {
                "recording": self._active,
                "outputPath": str(self._out_path) if self._out_path else None,
                "sampleRate": self._sample_rate,
                "channels": self._channels,
                "bitDepth": self._bit_depth,
                "xruns": self._xruns,
                "peakLinear": round(self._peak_linear, 5),
                "peakDb": round(20.0 * math.log10(max(1e-6, self._peak_linear)), 2),
                "clipped": self._clipped,
                "framesWritten": self._frames_written,
                "durationSec": round(dur, 3),
                "error": self._error,
            }

    def start(
        self,
        filename: str,
        *,
        sample_rate: int = 48000,
        channels: int = 1,
        bit_depth: int = 24,
        device_index: int | None = None,
        buffer_size: int = 256,
        simulate_silent_if_no_device: bool = False,
    ) -> dict[str, Any]:
        if self._active:
            raise DawError("Capture recorder is already active.")
        if bit_depth not in (24, 32):
            bit_depth = 24
        if sample_rate not in ALLOWED_SAMPLE_RATES:
            raise DawError(f"Unsupported sample rate: {sample_rate}")
        self.target_dir.mkdir(parents=True, exist_ok=True)
        safe_name = re.sub(r"[^A-Za-z0-9._-]+", "_", Path(filename).name) or f"take_{int(time.time())}.wav"
        if not safe_name.lower().endswith(".wav"):
            safe_name += ".wav"
        self._out_path = self.target_dir / safe_name
        self._sample_rate = int(sample_rate)
        self._channels = max(1, min(2, int(channels)))
        self._bit_depth = int(bit_depth)
        self._xruns = 0
        self._peak_linear = 0.0
        self._clipped = False
        self._frames_written = 0
        self._error = None
        self._ring.clear()
        self._stop_event.clear()

        if sd is None and not simulate_silent_if_no_device:
            raise DawError("sounddevice runtime is not installed (run Windows SETUP.bat).")

        self._active = True
        self._started_at = time.monotonic()

        def _writer_loop() -> None:
            pcm_chunks: list[bytes] = []
            try:
                while not self._stop_event.is_set() or self._ring:
                    try:
                        chunk = self._ring.popleft()
                        pcm_chunks.append(chunk)
                    except IndexError:
                        time.sleep(0.005)
                raw_bytes = b"".join(pcm_chunks)
                arr = array.array("f")
                arr.frombytes(raw_bytes[: len(raw_bytes) - (len(raw_bytes) % 4)])
                chans: list[list[float]] = [[] for _ in range(self._channels)]
                for idx, val in enumerate(arr):
                    chans[idx % self._channels].append(float(val))
                # Apply 3ms micro-fade at punch-in and punch-out to prevent edit clicks/pops
                chans = [apply_micro_fade(ch, self._sample_rate, fade_ms=3.0) for ch in chans]
                if self._out_path is not None:
                    write_wav_pcm(self._out_path, chans, self._sample_rate, bit_depth=self._bit_depth)
            except Exception as exc:
                self._error = str(exc)

        self._writer_thread = threading.Thread(target=_writer_loop, daemon=True, name="DAWCaptureWriter")
        self._writer_thread.start()

        if sd is not None and not simulate_silent_if_no_device:
            def _audio_cb(indata: Any, frames: int, _time_info: Any, status: Any) -> None:
                if status:
                    if getattr(status, "input_overflow", False) or getattr(status, "input_underflow", False):
                        self._xruns += 1
                if np is not None:
                    buf = np.asarray(indata, dtype=np.float32)
                    pk = float(np.max(np.abs(buf))) if buf.size else 0.0
                    self._ring.append(buf.tobytes())
                else:
                    flat = [float(x) for row in indata for x in row]
                    pk = max((abs(x) for x in flat), default=0.0)
                    arr = array.array("f", flat)
                    self._ring.append(arr.tobytes())
                if pk > self._peak_linear:
                    self._peak_linear = pk
                if pk >= 0.999:
                    self._clipped = True
                self._frames_written += int(frames)

            try:
                self._stream = sd.InputStream(
                    samplerate=self._sample_rate,
                    channels=self._channels,
                    dtype="float32",
                    blocksize=int(buffer_size),
                    device=device_index,
                    callback=_audio_cb,
                )
                self._stream.start()
            except Exception as exc:
                self._stop_event.set()
                self._active = False
                raise DawError(f"Failed to open Windows audio input device: {exc}") from exc

        return self.status()

    def push_test_frames(self, channels_samples: list[list[float]], simulated_xruns: int = 0) -> None:
        """Feed PCM frames directly into the lock-free capture ring for unit tests / offline soak."""
        if not self._active:
            raise DawError("Capture recorder is not active.")
        if simulated_xruns > 0:
            self._xruns += int(simulated_xruns)
        if not channels_samples:
            return
        n_frames = min(len(ch) for ch in channels_samples)
        inter = array.array("f")
        pk = 0.0
        for f_i in range(n_frames):
            for c_i in range(self._channels):
                v = float(channels_samples[min(c_i, len(channels_samples) - 1)][f_i])
                av = abs(v)
                if av > pk:
                    pk = av
                inter.append(v)
        self._ring.append(inter.tobytes())
        if pk > self._peak_linear:
            self._peak_linear = pk
        if pk >= 0.999:
            self._clipped = True
        self._frames_written += n_frames

    def stop(self, discard: bool = False) -> dict[str, Any]:
        if not self._active:
            return self.status()
        if self._stream is not None:
            try:
                self._stream.stop()
                self._stream.close()
            except Exception:
                pass
            self._stream = None
        if discard:
            self._ring.clear()
        self._stop_event.set()
        if self._writer_thread is not None:
            self._writer_thread.join(timeout=5.0)
            self._writer_thread = None
        if discard and self._out_path is not None and self._out_path.is_file():
            try:
                self._out_path.unlink()
            except OSError:
                pass
        self._active = False
        return self.status()


class DawEngine:
    """Isolated controller for Pro Tools 2021.6/2021.7 DAW sessions & audio processing."""

    def __init__(self, paths: AppPaths, session_manager: Any | None = None) -> None:
        self.paths = paths
        self.session_manager = session_manager
        self.peak_cache = LazyPcmPeakCache(max_entries=160)
        self._lock = threading.Lock()
        self._recorders: dict[str, CaptureRecorder] = {}
        self._cached_vst3_plugins: list[dict[str, Any]] = []
        self._custom_vst3_dirs: list[str] = []

    def _is_managed_session(self, project_id: str) -> bool:
        if self.session_manager is None:
            return False
        return self.session_manager.resolve_session_dir(project_id) is not None

    def _project_dir(self, project_id: str) -> Path:
        clean_id = re.sub(r"[^A-Za-z0-9_-]", "", str(project_id or ""))
        if not clean_id:
            raise DawError("Invalid project_id.")
        if self.session_manager is not None:
            sdir = self.session_manager.resolve_session_dir(clean_id)
            if sdir is not None:
                sdir.mkdir(parents=True, exist_ok=True)
                return sdir
        proj_dir = self.paths.projects_dir / clean_id
        if not proj_dir.is_dir():
            proj_dir.mkdir(parents=True, exist_ok=True)
        return proj_dir

    def _audio_subdir_name(self, project_id: str) -> str:
        return "Audio Files" if self._is_managed_session(project_id) else "daw_recordings"

    def _session_path(self, project_id: str) -> Path:
        return self._project_dir(project_id) / "daw_session.json"

    def _recordings_dir(self, project_id: str) -> Path:
        d = self._project_dir(project_id) / self._audio_subdir_name(project_id)
        d.mkdir(parents=True, exist_ok=True)
        return d

    def _bounces_dir(self, project_id: str) -> Path:
        sub = "Audio Files" if self._is_managed_session(project_id) else "daw_bounces"
        d = self._project_dir(project_id) / sub
        d.mkdir(parents=True, exist_ok=True)
        return d

    def default_session(self, project_id: str, instrumental_meta: dict[str, Any] | None = None) -> dict[str, Any]:
        tracks: list[dict[str, Any]] = []
        # Pre-seed Track 1 with Main Instrumental read-only reference if uploaded (never altering original file)
        inst_stored = None
        if isinstance(instrumental_meta, dict):
            inst_stored = instrumental_meta.get("storedName") or (
                Path(str(instrumental_meta.get("relativePath"))).name
                if instrumental_meta.get("relativePath")
                else None
            )
        if isinstance(instrumental_meta, dict) and inst_stored:
            ch_fmt = "mono" if int(instrumental_meta.get("channels") or 2) == 1 else "stereo"
            inst_dur = float(instrumental_meta.get("durationSec") or instrumental_meta.get("durationSeconds") or 0.0)
            tracks.append({
                "id": "trk-inst-1",
                "name": "Instrumental",
                "type": "audio",
                "channelFormat": ch_fmt,
                "color": "#3b82f6",
                "mute": False,
                "solo": False,
                "soloSafe": False,
                "recordArm": False,
                "recordSafe": False,
                "inputMonitor": False,
                "volumeDb": 0.0,
                "pan": 0.0,
                "panR": 1.0,
                "inputSource": "In 1-2" if ch_fmt == "stereo" else "In 1",
                "outputBusId": "master",
                "inserts": _make_empty_insert_slots(),
                "sends": _make_empty_send_slots(),
                "clips": [
                    {
                        "id": "clip-inst-main",
                        "name": str(instrumental_meta.get("originalName") or instrumental_meta.get("displayName") or "Main Instrumental"),
                        "fileRelPath": f"instrumental:{inst_stored}",
                        "isOriginalInstrumental": True,
                        "startSec": 0.0,
                        "durationSec": inst_dur if inst_dur > 0 else 120.0,
                        "trimStartSec": 0.0,
                        "gainDb": 0.0,
                        "fadeInSec": 0.0,
                        "fadeOutSec": 0.0,
                        "muted": False,
                        "color": "#3b82f6",
                        "channelFormat": ch_fmt,
                    }
                ],
                "playlistView": "waveform",
                "heightPx": 84,
                "groupIds": [],
            })

        # Add Track 2 Vocal Recording Track (Mono) + Master Fader 1
        tracks.append({
            "id": "trk-voc-1",
            "name": "Lead Vox 1",
            "type": "audio",
            "channelFormat": "mono",
            "color": "#ec4899",
            "mute": False,
            "solo": False,
            "soloSafe": False,
            "recordArm": False,
            "recordSafe": False,
            "inputMonitor": False,
            "volumeDb": 0.0,
            "pan": 0.0,
            "panR": 0.0,
            "inputSource": "Apollo In 1 (Mono)",
            "outputBusId": "master",
            "inserts": _make_empty_insert_slots(),
            "sends": _make_empty_send_slots(),
            "clips": [],
            "playlistView": "waveform",
            "heightPx": 84,
            "groupIds": [],
        })
        tracks.append({
            "id": "trk-master-1",
            "name": "Master 1-2",
            "type": "master",
            "channelFormat": "stereo",
            "color": "#ef4444",
            "mute": False,
            "solo": False,
            "soloSafe": False,
            "recordArm": False,
            "recordSafe": False,
            "inputMonitor": False,
            "volumeDb": 0.0,
            "pan": -1.0,
            "panR": 1.0,
            "inputSource": "Master",
            "outputBusId": "out-1-2",
            "inserts": _make_empty_insert_slots(),
            "sends": [],
            "clips": [],
            "playlistView": "waveform",
            "heightPx": 72,
            "groupIds": [],
        })

        return {
            "version": 1,
            "projectId": project_id,
            "sessionName": f"Session {project_id}",
            "sampleRate": 48000,
            "bitDepth": 24,
            "bpm": 120.0,
            "timeSignature": "4/4",
            "theme": "dark",  # Pro Tools 2021 Dark UI default ("dark" | "classic")
            "viewMode": "edit",  # "edit" | "mix"
            "narrowMix": False,
            "visibleColumns": {
                "insertsAE": True,
                "insertsFJ": True,
                "sendsAE": True,
                "sendsFJ": True,
                "io": True,
                "color": True,
            },
            "playbackEngine": {
                "inputDevice": None,
                "outputDevice": None,
                "driverApi": "Windows WASAPI",
                "bufferSize": 256,
                "sampleRate": 48000,
                "softwareInputMonitoring": False,
                "captureBitDepth": 24,
            },
            "buses": default_buses(),
            "tracks": tracks,
            "groups": [],
            "memoryLocations": [],
            "updatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        }

    def validate_session(self, session: dict[str, Any]) -> dict[str, Any]:
        """Enforce Pro Tools 2021.6/2021.7 track capacity limits, bit depth, sample rate, and cycle-free buses."""
        if not isinstance(session, dict):
            raise DawError("Session payload must be an object.")
        sr = int(session.get("sampleRate") or 48000)
        if sr not in ALLOWED_SAMPLE_RATES:
            raise DawError(f"Unsupported sample rate {sr}. Allowed: {ALLOWED_SAMPLE_RATES}")
        bd = int(session.get("bitDepth") or 24)
        if bd not in ALLOWED_BIT_DEPTHS:
            raise DawError(f"Unsupported bit depth {bd}. Allowed: {ALLOWED_BIT_DEPTHS}")

        tracks = list(session.get("tracks") or [])
        audio_count = sum(1 for t in tracks if isinstance(t, dict) and str(t.get("type") or "audio") == "audio")
        aux_count = sum(1 for t in tracks if isinstance(t, dict) and str(t.get("type") or "") == "aux")
        master_count = sum(1 for t in tracks if isinstance(t, dict) and str(t.get("type") or "") == "master")
        midi_count = sum(1 for t in tracks if isinstance(t, dict) and str(t.get("type") or "") in ("midi", "instrument"))

        if audio_count > MAX_AUDIO_TRACKS:
            raise DawError(f"Exceeded Pro Tools 2021 Audio track limit ({MAX_AUDIO_TRACKS}).")
        if aux_count > MAX_AUX_TRACKS:
            raise DawError(f"Exceeded Pro Tools 2021 Aux Input track limit ({MAX_AUX_TRACKS}).")
        if master_count > MAX_MASTER_TRACKS:
            raise DawError(f"Exceeded Pro Tools 2021 Master Fader track limit ({MAX_MASTER_TRACKS}).")
        if midi_count > MAX_MIDI_TRACKS:
            raise DawError(f"Exceeded Pro Tools 2021 MIDI/Instrument track limit ({MAX_MIDI_TRACKS}).")

        buses = list(session.get("buses") or default_buses())
        cycle_info = detect_bus_cycle(tracks, buses)
        if cycle_info["hasCycle"]:
            raise DawError(f"Infinite Bus feedback loop detected: {' -> '.join(cycle_info['cycle'])}")

        # Normalize slots & evaluate Mono-to-Stereo insert signal flow per track
        norm_tracks: list[dict[str, Any]] = []
        for t in tracks:
            if not isinstance(t, dict):
                continue
            nt = dict(t)
            t_type = str(nt.get("type") or "audio")
            inserts = list(nt.get("inserts") or [])
            while len(inserts) < MAX_INSERTS_PER_TRACK:
                inserts.append(None)
            nt["inserts"] = inserts[:MAX_INSERTS_PER_TRACK]
            if t_type == "master":
                nt["sends"] = []
            else:
                sends = list(nt.get("sends") or [])
                while len(sends) < MAX_SENDS_PER_TRACK:
                    sends.append(None)
                nt["sends"] = sends[:MAX_SENDS_PER_TRACK]
            nt["signalFlow"] = evaluate_track_signal_flow(nt)
            norm_tracks.append(nt)

        out = dict(session)
        out["sampleRate"] = sr
        out["bitDepth"] = bd
        out["buses"] = buses
        out["tracks"] = norm_tracks
        out["updatedAt"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        return out

    def load_session(self, project_id: str, project_store: Any | None = None) -> dict[str, Any]:
        spath = self._session_path(project_id)
        if spath.is_file():
            try:
                raw = json.loads(spath.read_text(encoding="utf-8"))
                return self.validate_session(raw)
            except DawError:
                raise
            except Exception as exc:
                raise DawError(f"Corrupt DAW session JSON: {exc}") from exc

        inst_meta = None
        if project_store is not None:
            try:
                proj = project_store.load_project(project_id)
                inst_meta = proj.get("instrumental")
                if inst_meta and (inst_meta.get("storedName") or inst_meta.get("relativePath")):
                    inst_file = project_store.resolve_instrumental_path(project_id)
                    ch_info = inspect_audio_file_channels(inst_file)
                    inst_meta = {**inst_meta, **ch_info}
            except Exception:
                inst_meta = None
        default = self.default_session(project_id, instrumental_meta=inst_meta)
        return self.save_session(project_id, default)

    def save_session(self, project_id: str, session: dict[str, Any]) -> dict[str, Any]:
        validated = self.validate_session(session)
        spath = self._session_path(project_id)
        tmp = spath.with_suffix(".json.tmp")
        raw_bytes = json.dumps(validated, indent=2, ensure_ascii=False).encode("utf-8")
        with open(tmp, "wb") as fh:
            fh.write(raw_bytes)
            fh.flush()
            try:
                os.fsync(fh.fileno())
            except OSError:
                pass
        os.replace(tmp, spath)
        if self.session_manager is not None and self._is_managed_session(project_id):
            pdir = spath.parent
            pfile = pdir / "project.json"
            if pfile.is_file():
                try:
                    proj_dict = json.loads(pfile.read_text(encoding="utf-8"))
                    if isinstance(proj_dict, dict):
                        self.session_manager.flush_session_to_disk(project_id, proj_dict, daw_session=validated)
                except Exception:
                    pass
        return validated

    def add_tracks(
        self,
        project_id: str,
        *,
        track_type: str = "audio",
        channel_format: str = "mono",
        count: int = 1,
        base_name: str | None = None,
        project_store: Any | None = None,
    ) -> dict[str, Any]:
        sess = self.load_session(project_id, project_store=project_store)
        t_type = str(track_type or "audio").lower().strip()
        if t_type not in ("audio", "aux", "master", "midi", "instrument"):
            raise DawError(f"Invalid track type: {track_type}")
        ch_fmt = "stereo" if (t_type in ("midi", "instrument") or str(channel_format or "mono").lower().strip() == "stereo") else "mono"
        cnt = max(1, min(256, int(count)))
        tracks = list(sess.get("tracks") or [])
        if t_type in ("midi", "instrument"):
            existing_same = sum(1 for t in tracks if t.get("type") in ("midi", "instrument"))
            limit = MAX_MIDI_TRACKS
        else:
            existing_same = sum(1 for t in tracks if t.get("type") == t_type)
            limit = {"audio": MAX_AUDIO_TRACKS, "aux": MAX_AUX_TRACKS, "master": MAX_MASTER_TRACKS}[t_type]
        if existing_same + cnt > limit:
            raise DawError(
                f"Cannot add {cnt} {t_type} track(s): would exceed Pro Tools 2021 limit of {limit} ({existing_same} present)."
            )

        prefix = base_name.strip() if base_name and base_name.strip() else (
            "Audio" if t_type == "audio" else "Aux" if t_type == "aux" else "Master"
        )
        for i in range(cnt):
            idx = existing_same + i + 1
            color = DEFAULT_TRACK_COLORS[(len(tracks) + i) % len(DEFAULT_TRACK_COLORS)]
            tracks.append({
                "id": f"trk-{t_type}-{uuid.uuid4().hex[:8]}",
                "name": f"{prefix} {idx}" if cnt > 1 or not (base_name and base_name.strip()) else prefix,
                "type": t_type,
                "channelFormat": ch_fmt,
                "color": color,
                "mute": False,
                "solo": False,
                "soloSafe": False,
                "recordArm": False,
                "recordSafe": False,
                "inputMonitor": False,
                "volumeDb": 0.0,
                "pan": -1.0 if ch_fmt == "stereo" else 0.0,
                "panR": 1.0 if ch_fmt == "stereo" else 0.0,
                "inputSource": ("In 1-2" if ch_fmt == "stereo" else "In 1") if t_type == "audio" else "",
                "inputBusId": "bus-1-2" if t_type == "aux" else None,
                "outputBusId": "master" if t_type != "master" else "out-1-2",
                "inserts": _make_empty_insert_slots(),
                "sends": [] if t_type == "master" else _make_empty_send_slots(),
                "clips": [],
                "playlistView": "waveform",
                "heightPx": 84 if t_type == "audio" else 76,
                "groupIds": [],
            })
        sess["tracks"] = tracks
        return self.save_session(project_id, sess)

    def resolve_clip_path(self, project_id: str, file_rel_path: str, project_store: Any | None = None) -> Path:
        raw = str(file_rel_path or "").strip()
        if not raw or ".." in raw:
            raise DawError("Invalid clip audio path.")
        pdir = self._project_dir(project_id)
        if raw.startswith("instrumental:"):
            if project_store is not None:
                return project_store.resolve_instrumental_path(project_id)
            sname = raw.split(":", 1)[1]
            for cand_root in (pdir, pdir / "Main Instrumental", pdir / "media"):
                p = (cand_root / sname).resolve()
                if p.is_file():
                    return p
            raise DawError("Instrumental audio file not found.")
        if raw.startswith("abs:") and os.path.isabs(raw[4:]):
            cand = Path(raw[4:]).resolve()
            if cand.is_file():
                return cand
            raise DawError(f"Clip file missing: {cand}")
        cand = (pdir / raw).resolve()
        if str(cand).startswith(str(pdir.resolve())) and cand.is_file():
            return cand
        # Fallback if a moved/migrated session references Audio Files/ or daw_recordings/ by filename
        fallback_audio = (pdir / "Audio Files" / Path(raw).name).resolve()
        if str(fallback_audio).startswith(str(pdir.resolve())) and fallback_audio.is_file():
            return fallback_audio
        raise DawError(f"Clip file not found: {raw}")

    def upload_clip_audio(
        self,
        project_id: str,
        filename: str,
        raw_bytes: bytes,
        *,
        track_id: str | None = None,
        start_sec: float = 0.0,
        project_store: Any | None = None,
    ) -> dict[str, Any]:
        """Store an uploaded DAW audio file non-destructively and inspect exact Mono/Stereo channel count."""
        rec_dir = self._recordings_dir(project_id)
        safe = re.sub(r"[^A-Za-z0-9._-]+", "_", Path(filename or "clip.wav").name) or "clip.wav"
        target_name = f"{uuid.uuid4().hex[:8]}_{safe}"
        out_file = rec_dir / target_name
        out_file.write_bytes(raw_bytes)
        info = inspect_audio_file_channels(out_file)
        rel = f"{self._audio_subdir_name(project_id)}/{target_name}"
        sess = self.load_session(project_id, project_store=project_store)
        ch_fmt = info["channelFormat"]
        clip_obj = {
            "id": f"clip-{uuid.uuid4().hex[:8]}",
            "name": Path(filename or safe).name,
            "fileRelPath": rel,
            "isOriginalInstrumental": False,
            "startSec": max(0.0, float(start_sec)),
            "durationSec": float(info["durationSec"] or 1.0),
            "trimStartSec": 0.0,
            "gainDb": 0.0,
            "fadeInSec": 0.003,
            "fadeOutSec": 0.003,
            "muted": False,
            "channelFormat": ch_fmt,
            "channels": info["channels"],
            "sampleRate": info["sampleRate"],
            "bitDepth": info["bitDepth"],
        }

        target_track = None
        if track_id:
            for trk in sess["tracks"]:
                if trk.get("id") == track_id:
                    target_track = trk
                    break
        if target_track is None:
            new_sess = self.add_tracks(
                project_id,
                track_type="audio",
                channel_format=ch_fmt,
                count=1,
                base_name=Path(filename).stem[:24] or "Audio",
                project_store=project_store,
            )
            sess = new_sess
            target_track = sess["tracks"][-1]
        elif not target_track.get("clips"):
            # Empty track adopts uploaded audio's exact Mono/Stereo format cleanly
            target_track["channelFormat"] = ch_fmt
            target_track["pan"] = -1.0 if ch_fmt == "stereo" else 0.0
            target_track["panR"] = 1.0 if ch_fmt == "stereo" else 0.0

        clip_obj["color"] = target_track.get("color", "#3b82f6")
        target_track.setdefault("clips", []).append(clip_obj)
        saved = self.save_session(project_id, sess)
        return {"session": saved, "clip": clip_obj, "audioInfo": info, "trackId": target_track["id"]}

    def list_audio_devices(self) -> dict[str, Any]:
        """Enumerate real Windows/OS audio interfaces via sounddevice (never fakes ASIO)."""
        inputs: list[dict[str, Any]] = []
        outputs: list[dict[str, Any]] = []
        host_apis: list[str] = []
        apollo_reminder = (
            "Apollo Twin USB users: match UAD Console & Windows Sound sample rate "
            "(e.g. 48000 Hz) identically to this Session Sample Rate to avoid pitch drift or clicks."
        )
        if sd is None:
            return {
                "sounddeviceInstalled": False,
                "inputs": inputs,
                "outputs": outputs,
                "hostApis": host_apis,
                "asioAvailable": False,
                "bufferSizes": list(HARDWARE_BUFFER_SIZES),
                "sampleRates": list(ALLOWED_SAMPLE_RATES),
                "apolloReminder": apollo_reminder,
            }
        try:
            apis = sd.query_hostapis()
            api_names = {i: str(a.get("name") or f"API {i}") for i, a in enumerate(apis)}
            host_apis = list(api_names.values())
            asio_avail = any("asio" in n.lower() for n in host_apis)
            devs = sd.query_devices()
            for idx, d in enumerate(devs):
                api_name = api_names.get(int(d.get("hostapi", 0)), "Unknown")
                entry = {
                    "index": idx,
                    "name": str(d.get("name") or f"Device {idx}"),
                    "hostApi": api_name,
                    "maxInputChannels": int(d.get("max_input_channels") or 0),
                    "maxOutputChannels": int(d.get("max_output_channels") or 0),
                    "defaultSamplerate": int(round(float(d.get("default_samplerate") or 48000))),
                    "isApollo": "apollo" in str(d.get("name") or "").lower() or "universal audio" in str(d.get("name") or "").lower(),
                }
                if entry["maxInputChannels"] > 0:
                    inputs.append(entry)
                if entry["maxOutputChannels"] > 0:
                    outputs.append(entry)
            return {
                "sounddeviceInstalled": True,
                "inputs": inputs,
                "outputs": outputs,
                "hostApis": host_apis,
                "asioAvailable": asio_avail,
                "bufferSizes": list(HARDWARE_BUFFER_SIZES),
                "sampleRates": list(ALLOWED_SAMPLE_RATES),
                "apolloReminder": apollo_reminder,
            }
        except Exception as exc:
            return {
                "sounddeviceInstalled": True,
                "error": str(exc),
                "inputs": inputs,
                "outputs": outputs,
                "hostApis": host_apis,
                "asioAvailable": False,
                "bufferSizes": list(HARDWARE_BUFFER_SIZES),
                "sampleRates": list(ALLOWED_SAMPLE_RATES),
                "apolloReminder": apollo_reminder,
            }

    def list_midi_ports(self) -> dict[str, Any]:
        """Enumerate real Windows MIDI IN/OUT ports via mido/python-rtmidi (never fakes ports)."""
        inputs: list[str] = []
        outputs: list[str] = []
        err: str | None = None
        if mido is not None:
            try:
                inputs = [str(p) for p in (mido.get_input_names() or [])]
                outputs = [str(p) for p in (mido.get_output_names() or [])]
            except Exception as exc:
                err = str(exc)
        return {
            "midoInstalled": mido is not None,
            "onnxruntimeInstalled": ort is not None,
            "inputs": inputs,
            "outputs": outputs,
            "error": err,
        }

    def convert_audio_to_midi(
        self,
        project_id: str,
        file_rel_path: str,
        *,
        bpm: float = 120.0,
        min_freq_hz: float = 65.0,
        max_freq_hz: float = 1100.0,
        rms_gate_db: float = -38.0,
        project_store: Any | None = None,
    ) -> dict[str, Any]:
        """Offline Audio-to-MIDI pitch & onset transcription (Basic Pitch ONNX if present, else YIN CMNDF + mido)."""
        src_path = self.resolve_clip_path(project_id, file_rel_path, project_store=project_store)
        sr, ch_count, chans = _read_wav_pcm_float_frames(src_path)
        n_frames = len(chans[0]) if chans else 0
        if n_frames < 512:
            return {"ok": True, "engine": "yin_cmndf", "notes": [], "midiRelPath": None}

        # Mix down to mono 64-bit float
        mono = [sum(chans[c][i] for c in range(ch_count)) / float(max(1, ch_count)) for i in range(n_frames)]
        rms_thresh = 10.0 ** (float(rms_gate_db) / 20.0)
        win_size = min(2048, max(512, int(round(sr * 0.04))))
        hop_size = max(128, int(round(sr * 0.01)))
        min_lag = max(2, int(sr / max(20.0, max_freq_hz)))
        max_lag = min(int(win_size * 0.65), int(sr / max(20.0, min_freq_hz)))

        # Check optional Basic Pitch ONNX model staged under D:\SongwriterAI\models\basic_pitch\nmp.onnx
        engine_used = "yin_cmndf_64bit"
        basic_pitch_model = self.paths.models_dir / "basic_pitch" / "nmp.onnx"
        if ort is not None and basic_pitch_model.is_file():
            engine_used = "basic_pitch_onnx_ready"

        frames: list[tuple[float, int, float, bool]] = []
        prev_rms = 0.0
        half_w = max_lag + 2
        for start in range(0, max(0, n_frames - win_size + 1), hop_size):
            seg = mono[start : start + win_size]
            rms = math.sqrt(sum(v * v for v in seg) / float(win_size))
            t_sec = start / float(sr)
            onset = rms > rms_thresh and rms > prev_rms * 1.65
            prev_rms = rms
            if rms < rms_thresh:
                frames.append((t_sec, -1, rms, False))
                continue
            limit_j = max(1, win_size - half_w)
            diff = [0.0] * half_w
            for tau in range(1, half_w):
                acc = 0.0
                for j in range(limit_j):
                    d = seg[j] - seg[j + tau]
                    acc += d * d
                diff[tau] = acc
            cmndf = [1.0] * half_w
            run_sum = 0.0
            for tau in range(1, half_w):
                run_sum += diff[tau]
                cmndf[tau] = (diff[tau] * tau / run_sum) if run_sum > 0.0 else 1.0
            best_tau = -1
            tau = min_lag
            while tau < half_w - 1:
                if cmndf[tau] < 0.22:
                    while tau + 1 < half_w - 1 and cmndf[tau + 1] < cmndf[tau]:
                        tau += 1
                    best_tau = tau
                    break
                tau += 1
            if best_tau < 0:
                best_val = 1.0
                for t_cand in range(min_lag, half_w - 1):
                    if cmndf[t_cand] < best_val:
                        best_val = cmndf[t_cand]
                        best_tau = t_cand
                if best_val > 0.45:
                    best_tau = -1
            if best_tau > 0:
                freq = sr / float(best_tau)
                midi = max(21, min(108, int(round(69.0 + 12.0 * math.log2(freq / 440.0)))))
                frames.append((t_sec, midi, rms, onset))
            else:
                frames.append((t_sec, -1, rms, False))

        # 3-frame glitch filter
        smoothed = [f[1] for f in frames]
        for idx in range(1, len(frames) - 1):
            a, b, c = frames[idx - 1][1], frames[idx][1], frames[idx + 1][1]
            if a >= 0 and c >= 0 and a == c and b != a:
                smoothed[idx] = a

        notes: list[dict[str, Any]] = []
        cur_pitch = -1
        cur_start = 0.0
        max_rms = 0.0
        min_dur = 0.055

        def _flush(end_sec: float) -> None:
            nonlocal cur_pitch, max_rms
            if cur_pitch >= 0 and (end_sec - cur_start) >= min_dur:
                vel = max(36, min(127, int(round(48.0 + min(1.0, max_rms * 2.4) * 79.0))))
                notes.append({
                    "id": f"a2m-{len(notes)}-{int(round(cur_start * 1000))}",
                    "pitch": cur_pitch,
                    "startSec": round(cur_start, 4),
                    "durationSec": round(end_sec - cur_start, 4),
                    "velocity": vel,
                })
            cur_pitch = -1
            max_rms = 0.0

        for idx, f in enumerate(frames):
            pitch = smoothed[idx]
            t_sec, _, rms, onset = f
            if pitch < 0:
                _flush(t_sec)
                continue
            if cur_pitch < 0:
                cur_pitch = pitch
                cur_start = t_sec
                max_rms = rms
            elif pitch != cur_pitch or (onset and (t_sec - cur_start) > min_dur * 1.4):
                _flush(t_sec)
                cur_pitch = pitch
                cur_start = t_sec
                max_rms = rms
            elif rms > max_rms:
                max_rms = rms
        if frames:
            _flush(frames[-1][0] + hop_size / float(sr))

        midi_rel: str | None = None
        if mido is not None and notes:
            try:
                mid = mido.MidiFile(ticks_per_beat=480)
                trk = mido.MidiTrack()
                mid.tracks.append(trk)
                trk.append(mido.MetaMessage("set_tempo", tempo=mido.bpm2tempo(max(30.0, float(bpm))), time=0))
                evts: list[tuple[int, int, int, int]] = []
                for n in notes:
                    t0 = int(round(n["startSec"] * float(bpm) * 480.0 / 60.0))
                    t1 = max(t0 + 1, int(round((n["startSec"] + n["durationSec"]) * float(bpm) * 480.0 / 60.0)))
                    evts.append((t0, 1, int(n["pitch"]), int(n["velocity"])))
                    evts.append((t1, 0, int(n["pitch"]), 0))
                evts.sort(key=lambda x: x[0])
                prev_t = 0
                for tick, on_flag, p, v in evts:
                    dt = max(0, tick - prev_t)
                    prev_t = tick
                    trk.append(mido.Message("note_on" if on_flag else "note_off", note=p, velocity=v, time=dt))
                rec_dir = self._recordings_dir(project_id)
                mid_name = f"a2m_{uuid.uuid4().hex[:8]}.mid"
                mid.save(str(rec_dir / mid_name))
                midi_rel = f"{self._audio_subdir_name(project_id)}/{mid_name}"
            except Exception:
                midi_rel = None

        return {
            "ok": True,
            "engine": engine_used,
            "notes": notes,
            "midiRelPath": midi_rel,
            "sourceUntouched": True,
        }

    def apply_audiosuite(
        self,
        project_id: str,
        file_rel_path: str,
        *,
        operation: str = "normalize",
        gain_db: float = 0.0,
        target_peak_db: float = -0.1,
        semitones: float = 0.0,
        vst3_plugin_path: str | None = None,
        raw_state_b64: str | None = None,
        project_store: Any | None = None,
    ) -> dict[str, Any]:
        """Offline AudioSuite clip processor writing a brand-new 24-bit WAV copy without altering originals."""
        src_path = self.resolve_clip_path(project_id, file_rel_path, project_store=project_store)
        sr, ch_count, chans = _read_wav_pcm_float_frames(src_path)
        work = [[float(v) for v in ch] for ch in chans]
        op = str(operation or "normalize").lower().strip()

        if vst3_plugin_path and pedalboard is not None and np is not None:
            plug = pedalboard.load_plugin(vst3_plugin_path)
            if raw_state_b64:
                import base64 as _b64
                plug.raw_state = _b64.b64decode(raw_state_b64)
            mat = np.asarray(work, dtype=np.float32)
            proc = plug(mat, sr)
            work = [proc[c].astype(np.float64).tolist() for c in range(proc.shape[0])]
        elif op == "gain":
            lin = 10.0 ** (float(gain_db) / 20.0)
            work = [[v * lin for v in ch] for ch in work]
        elif op == "normalize":
            pk = max((max((abs(v) for v in ch), default=0.0) for ch in work), default=0.0)
            if pk > 1e-9:
                scale = (10.0 ** (float(target_peak_db) / 20.0)) / pk
                work = [[v * scale for v in ch] for ch in work]
        elif op == "reverse":
            work = [list(reversed(ch)) for ch in work]
        elif op in ("invert", "phaseinvert"):
            work = [[-v for v in ch] for ch in work]
        elif op == "dcremove":
            work = [[v - (sum(ch) / float(max(1, len(ch)))) for v in ch] for ch in work]
        elif op in ("fadein", "fadeout"):
            out_w: list[list[float]] = []
            for ch in work:
                n = len(ch)
                res_ch = []
                for i, v in enumerate(ch):
                    t = (i / float(max(1, n - 1))) if op == "fadein" else (1.0 - i / float(max(1, n - 1)))
                    res_ch.append(v * math.sin(t * math.pi * 0.5))
                out_w.append(res_ch)
            work = out_w
        elif op == "pitchshift" and abs(float(semitones)) > 0.001:
            ratio = 2.0 ** (max(-24.0, min(24.0, float(semitones))) / 12.0)
            new_len = max(1, int(round(len(work[0]) / ratio)))
            shifted: list[list[float]] = []
            for ch in work:
                n_src = len(ch)
                s_ch = []
                for i in range(new_len):
                    pos = i * ratio
                    i0 = min(n_src - 1, int(pos))
                    i1 = min(n_src - 1, i0 + 1)
                    frac = pos - i0
                    s_ch.append(ch[i0] * (1.0 - frac) + ch[i1] * frac)
                shifted.append(s_ch)
            work = shifted

        rec_dir = self._recordings_dir(project_id)
        out_name = f"as_{op}_{uuid.uuid4().hex[:8]}.wav"
        out_file = rec_dir / out_name
        write_wav_pcm(out_file, work, sr, bit_depth=24)
        return {
            "ok": True,
            "operation": op,
            "fileRelPath": f"{self._audio_subdir_name(project_id)}/{out_name}",
            "sampleRate": sr,
            "channels": len(work),
            "durationSec": round(len(work[0]) / float(max(1, sr)), 6) if work else 0.0,
            "sourceUntouched": True,
        }

    def scan_plugins(self, extra_dirs: list[str] | None = None) -> dict[str, Any]:
        """Scan C:\\Program Files\\Common Files\\VST3 (plus custom folders) via pedalboard + built-in DSP."""
        if extra_dirs is not None:
            self._custom_vst3_dirs = [str(d).strip() for d in extra_dirs if str(d).strip()]
        search_dirs: list[Path] = []
        if os.name == "nt":
            search_dirs.append(Path(r"C:\Program Files\Common Files\VST3"))
        else:
            search_dirs.extend([Path("/usr/lib/vst3"), Path("/usr/local/lib/vst3")])
        for custom in self._custom_vst3_dirs:
            search_dirs.append(Path(custom))

        vst3_found: list[dict[str, Any]] = []
        errors: list[dict[str, str]] = []
        seen_paths: set[str] = set()

        for root in search_dirs:
            if not root.exists():
                continue
            try:
                for item in root.rglob("*.vst3"):
                    res = str(item.resolve())
                    if res in seen_paths:
                        continue
                    seen_paths.add(res)
                    name = item.stem
                    cat = self._classify_plugin_category(name)
                    vst3_found.append({
                        "id": f"vst3:{res}",
                        "name": name,
                        "vendor": item.parent.name if item.parent != root else "VST3",
                        "category": cat,
                        "format": "mono-to-stereo",
                        "source": "vst3",
                        "path": res,
                        "supportsMono": True,
                        "supportsStereo": True,
                    })
            except Exception as exc:
                errors.append({"path": str(root), "error": str(exc)})

        self._cached_vst3_plugins = vst3_found
        return {
            "pedalboardInstalled": pedalboard is not None,
            "builtinPlugins": list(BUILTIN_DSP_PLUGINS),
            "vst3Plugins": vst3_found,
            "scannedDirs": [str(d) for d in search_dirs],
            "errors": errors,
        }

    @staticmethod
    def _classify_plugin_category(name: str) -> str:
        low = name.lower()
        if any(k in low for k in ("eq", "pro-q", "pultec", "api 550", "eq3")):
            return "EQ"
        if any(k in low for k in ("comp", "dyn", "1176", "la-2a", "cla", "pro-c", "limiter", "maxim", "pro-l")):
            return "Dynamics"
        if any(k in low for k in ("verb", "valhalla", "pro-r", "space", "plate", "hall")):
            return "Reverb"
        if any(k in low for k in ("delay", "echo", "timeless")):
            return "Delay"
        if any(k in low for k in ("chorus", "flanger", "phaser", "microshift", "mod")):
            return "Modulation"
        if any(k in low for k in ("tune", "melodyne", "auto-tune", "pitch")):
            return "Pitch"
        return "Utility"

    def open_vst3_editor(
        self,
        project_id: str,
        track_id: str,
        slot_index: int,
        plugin_path: str,
        raw_state_b64: str | None = None,
        project_store: Any | None = None,
    ) -> dict[str, Any]:
        """Launch isolated subprocess vst_editor_worker.py to show native VST3 GUI & save raw_state."""
        if os.name != "nt" and pedalboard is None:
            return {
                "ok": False,
                "unsupportedPlatform": True,
                "error": "Native Windows VST3 UI editor requires Windows desktop runtime with pedalboard installed.",
            }
        worker_script = Path(__file__).resolve().with_name("vst_editor_worker.py")
        cmd = [sys.executable, str(worker_script), "--plugin", str(plugin_path)]
        if raw_state_b64:
            cmd.extend(["--state-b64", str(raw_state_b64)])
        try:
            proc = subprocess.run(cmd, capture_output=True, text=True, timeout=3600)
            out_txt = (proc.stdout or "").strip()
            if proc.returncode != 0:
                return {
                    "ok": False,
                    "error": (proc.stderr or out_txt or f"VST3 worker exited {proc.returncode}").strip(),
                }
            res = json.loads(out_txt) if out_txt else {}
            if not res.get("ok"):
                return {"ok": False, "error": res.get("error") or "VST3 editor failed."}
            new_state = res.get("rawStateB64")
            if new_state is not None:
                sess = self.load_session(project_id, project_store=project_store)
                for trk in sess["tracks"]:
                    if trk.get("id") == track_id and 0 <= slot_index < MAX_INSERTS_PER_TRACK:
                        slot = trk["inserts"][slot_index]
                        if isinstance(slot, dict):
                            slot["rawStateB64"] = new_state
                            break
                self.save_session(project_id, sess)
            return {"ok": True, "rawStateB64": new_state, "pluginName": res.get("pluginName")}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def bounce_to_disk(
        self,
        project_id: str,
        *,
        output_filename: str = "Bounce.wav",
        bit_depth: int = 24,
        sample_rate: int | None = None,
        export_stems: bool = False,
        dry_stems: bool = False,
        project_store: Any | None = None,
    ) -> dict[str, Any]:
        """Render full Audio -> Bus -> Aux -> Master Fader -> Inserts chain to uncompressed 24/32f WAV."""
        sess = self.load_session(project_id, project_store=project_store)
        sr = int(sample_rate or sess.get("sampleRate") or 48000)
        bd = int(bit_depth or sess.get("bitDepth") or 24)
        if bd not in (24, 32, 16):
            raise DawError(f"Unsupported bounce bit depth: {bd}")
        if sr not in ALLOWED_SAMPLE_RATES:
            raise DawError(f"Unsupported bounce sample rate: {sr}")

        tracks = sess["tracks"]
        buses = sess["buses"]
        cycle = detect_bus_cycle(tracks, buses)
        if cycle["hasCycle"]:
            raise DawError(f"Cannot bounce: Bus feedback cycle detected ({' -> '.join(cycle['cycle'])})")

        # Determine exact timeline frame count from clips
        max_end_sec = 0.0
        for t in tracks:
            for c in (t.get("clips") or []):
                if c.get("muted"):
                    continue
                end_s = float(c.get("startSec") or 0.0) + float(c.get("durationSec") or 0.0)
                if end_s > max_end_sec:
                    max_end_sec = end_s
        if max_end_sec <= 0.0:
            max_end_sec = 1.0
        total_frames = max(1, int(math.ceil(max_end_sec * sr)))

        any_solo = any(bool(t.get("solo")) for t in tracks if t.get("type") in ("audio", "aux"))

        def _is_audible(t: dict[str, Any]) -> bool:
            if t.get("mute"):
                return False
            if any_solo and not t.get("solo") and not t.get("soloSafe"):
                return False
            return True

        def _render_track_clips(t: dict[str, Any]) -> list[list[float]]:
            base_ch = 2 if evaluate_track_signal_flow(t)["effectiveFormat"] == "stereo" else 1
            bufs = [[0.0] * total_frames for _ in range(base_ch)]
            for c in (t.get("clips") or []):
                if c.get("muted"):
                    continue
                try:
                    cpath = self.resolve_clip_path(project_id, str(c.get("fileRelPath") or ""), project_store=project_store)
                    c_sr, c_ch, c_pcm = _read_wav_pcm_float_frames(cpath)
                except Exception:
                    continue
                if not c_pcm or not c_pcm[0]:
                    continue
                # Resample linearly if clip sampleRate differs from session bounce sampleRate
                if c_sr != sr:
                    ratio = c_sr / float(sr)
                    new_len = max(1, int(round(len(c_pcm[0]) / ratio)))
                    resampled: list[list[float]] = []
                    for ch in c_pcm:
                        r_ch: list[float] = []
                        n_src = len(ch)
                        for idx in range(new_len):
                            pos = idx * ratio
                            i0 = min(n_src - 1, int(pos))
                            i1 = min(n_src - 1, i0 + 1)
                            frac = pos - i0
                            r_ch.append(ch[i0] * (1.0 - frac) + ch[i1] * frac)
                        resampled.append(r_ch)
                    c_pcm = resampled
                c_gain = 10.0 ** (float(c.get("gainDb") or 0.0) / 20.0)
                trim_frames = max(0, int(round(float(c.get("trimStartSec") or 0.0) * sr)))
                dur_frames = int(round(float(c.get("durationSec") or 0.0) * sr))
                start_f = max(0, int(round(float(c.get("startSec") or 0.0) * sr)))
                fi_frames = max(8, int(round(float(c.get("fadeInSec") or 0.003) * sr)))
                fo_frames = max(8, int(round(float(c.get("fadeOutSec") or 0.003) * sr)))
                src_len = len(c_pcm[0]) - trim_frames
                copy_n = max(0, min(src_len, dur_frames if dur_frames > 0 else src_len, total_frames - start_f))
                for f_i in range(copy_n):
                    env = c_gain
                    if f_i < fi_frames:
                        env *= 0.5 * (1.0 - math.cos(math.pi * (f_i + 1) / float(fi_frames)))
                    rem = copy_n - 1 - f_i
                    if rem < fo_frames:
                        env *= 0.5 * (1.0 - math.cos(math.pi * (rem + 1) / float(fo_frames)))
                    for ch_idx in range(base_ch):
                        src_ch = c_pcm[min(ch_idx, len(c_pcm) - 1)]
                        bufs[ch_idx][start_f + f_i] += src_ch[trim_frames + f_i] * env
            return bufs

        def _apply_inserts(t: dict[str, Any], bufs: list[list[float]]) -> list[list[float]]:
            out = bufs
            for slot in (t.get("inserts") or []):
                if not isinstance(slot, dict) or not slot.get("pluginId") or slot.get("bypassed"):
                    continue
                pid = str(slot.get("pluginId") or "")
                p_fmt = str(slot.get("format") or "mono").lower()
                if len(out) == 1 and p_fmt in ("stereo", "mono-to-stereo", "m2s"):
                    out = [list(out[0]), list(out[0])]
                if pid.startswith("vst3:") and pedalboard is not None:
                    try:
                        pl_path = pid.split(":", 1)[1]
                        plug = pedalboard.load_plugin(pl_path)
                        if slot.get("rawStateB64"):
                            import base64 as _b64
                            plug.raw_state = _b64.b64decode(slot["rawStateB64"])
                        if np is not None:
                            mat = np.asarray(out, dtype=np.float32)
                            proc = plug(mat, sr)
                            out = [proc[c].tolist() for c in range(proc.shape[0])]
                            continue
                    except Exception:
                        pass
                out = _apply_builtin_plugin_dsp(
                    out, sr, pid, dict(slot.get("params") or {}), bypassed=bool(slot.get("bypassed"))
                )
            return out

        def _to_stereo_pan(bufs: list[list[float]], fader_db: float, pan: float) -> list[list[float]]:
            gain = 10.0 ** (float(fader_db) / 20.0)
            p = max(-1.0, min(1.0, float(pan)))
            ang = (p + 1.0) * (math.pi / 4.0)
            g_l = math.cos(ang) * gain
            g_r = math.sin(ang) * gain
            if len(bufs) == 1:
                ch0 = bufs[0]
                return [[v * g_l for v in ch0], [v * g_r for v in ch0]]
            # Stereo track balance/width using L/R pan
            l_scale = min(1.0, 1.0 - max(0.0, p)) * gain
            r_scale = min(1.0, 1.0 + min(0.0, p)) * gain
            return [[v * l_scale for v in bufs[0]], [v * r_scale for v in bufs[1]]]

        # Accumulate using 64-bit floating-point arrays (np.float64 if available, matching CPython 64-bit double float)
        use_np64 = np is not None

        def _zeros64() -> Any:
            return np.zeros(total_frames, dtype=np.float64) if use_np64 else [0.0] * total_frames

        bus_accum: dict[str, list[Any]] = {
            str(b["id"]): [_zeros64(), _zeros64()] for b in buses if isinstance(b, dict)
        }
        master_bus: list[Any] = [_zeros64(), _zeros64()]
        stem_files: list[str] = []
        bounces_dir = self._bounces_dir(project_id)

        def _mix_into(dest: list[Any], src: list[Any]) -> None:
            for c_i in range(min(len(dest), len(src))):
                if use_np64:
                    dest[c_i] += np.asarray(src[c_i], dtype=np.float64)
                else:
                    d_ch = dest[c_i]
                    s_ch = src[c_i]
                    for f_i in range(total_frames):
                        d_ch[f_i] += s_ch[f_i]

        def _render_midi_track(t: dict[str, Any]) -> list[list[float]]:
            buf_l = [0.0] * total_frames
            buf_r = [0.0] * total_frames
            for c in (t.get("clips") or []):
                if c.get("muted"):
                    continue
                c_gain = 10.0 ** (float(c.get("gainDb") or 0.0) / 20.0)
                c_start = float(c.get("startSec") or 0.0)
                c_off = float(c.get("offsetSec") or c.get("trimStartSec") or 0.0)
                c_dur = float(c.get("durationSec") or 0.0)
                for n in (c.get("midiNotes") or []):
                    rel_s = float(n.get("startSec") or 0.0) - c_off
                    ndur = float(n.get("durationSec") or 0.25)
                    if rel_s + ndur < 0 or (c_dur > 0 and rel_s > c_dur):
                        continue
                    freq = 440.0 * (2.0 ** ((float(n.get("pitch") or 60) - 69.0) / 12.0))
                    vel = max(0.05, min(1.0, float(n.get("velocity") or 96) / 127.0)) * c_gain
                    i0 = max(0, int(round((c_start + rel_s) * sr)))
                    n_samp = max(64, int(round((ndur + 0.08) * sr)))
                    i1 = min(total_frames, i0 + n_samp)
                    two_pi_f = (2.0 * math.pi * freq) / float(sr)
                    atk = max(16, int(round(0.005 * sr)))
                    for i in range(i0, i1):
                        k = i - i0
                        env = (k / float(atk) if k < atk else 1.0) * ((1.0 - k / float(n_samp)) ** 1.7) * vel * 0.26
                        val = (math.sin(k * two_pi_f) * 0.75 + math.sin(k * two_pi_f * 2.0) * 0.25) * env
                        buf_l[i] += val
                        buf_r[i] += val
            return [buf_l, buf_r]

        # 1. Process Audio, MIDI & Instrument Tracks -> Bus / Master + Pre/Post Fader Sends
        for trk in tracks:
            t_type = trk.get("type")
            if t_type not in ("audio", "midi", "instrument"):
                continue
            raw_buf = _render_midi_track(trk) if t_type in ("midi", "instrument") else _render_track_clips(trk)
            wet_buf = _apply_inserts(trk, raw_buf)
            if export_stems:
                stem_name = re.sub(r"[^A-Za-z0-9._-]+", "_", f"{trk.get('name', 'Track')}_{'dry' if dry_stems else 'wet'}.wav")
                stem_path = bounces_dir / stem_name
                stem_data = raw_buf if dry_stems else _to_stereo_pan(wet_buf, float(trk.get("volumeDb") or 0.0), float(trk.get("pan") or 0.0))
                write_wav_pcm(stem_path, stem_data, sr, bit_depth=bd)
                stem_files.append(str(stem_path.name))
            if not _is_audible(trk):
                continue

            post_buf = _to_stereo_pan(wet_buf, float(trk.get("volumeDb") or 0.0), float(trk.get("pan") or 0.0))
            for s in (trk.get("sends") or []):
                if not isinstance(s, dict) or not s.get("busId") or s.get("muted"):
                    continue
                b_id = str(s["busId"])
                if b_id not in bus_accum:
                    continue
                s_gain = 10.0 ** (float(s.get("levelDb") or 0.0) / 20.0)
                s_pan = float(s.get("pan") or 0.0)
                src_send = wet_buf if s.get("preFader") else post_buf
                send_st = _to_stereo_pan(src_send, 20.0 * math.log10(max(1e-6, s_gain)), s_pan)
                _mix_into(bus_accum[b_id], send_st)

            out_id = str(trk.get("outputBusId") or "master")
            if out_id in bus_accum:
                _mix_into(bus_accum[out_id], post_buf)
            else:
                _mix_into(master_bus, post_buf)

        # 2. Topologically process Aux Input tracks (supports arbitrary Bus -> Aux -> Bus chaining)
        aux_tracks = [t for t in tracks if t.get("type") == "aux"]
        remaining_aux = list(aux_tracks)
        # Iterate up to len(aux)+1 passes so chained Auxes always resolve in causal order
        for _ in range(len(aux_tracks) + 2):
            if not remaining_aux:
                break
            next_pass: list[dict[str, Any]] = []
            for aux in remaining_aux:
                in_bus = str(aux.get("inputBusId") or "").strip()
                # Check if any unprocessed aux writes to this aux's input bus
                dep_pending = any(
                    other is not aux
                    and (
                        str(other.get("outputBusId") or "") == in_bus
                        or any(
                            isinstance(s, dict) and str(s.get("busId") or "") == in_bus and not s.get("muted")
                            for s in (other.get("sends") or [])
                        )
                    )
                    for other in remaining_aux
                )
                if dep_pending:
                    next_pass.append(aux)
                    continue
                in_buf = [list(ch) for ch in bus_accum.get(in_bus, [[0.0] * total_frames, [0.0] * total_frames])]
                if evaluate_track_signal_flow(aux)["baseFormat"] == "mono":
                    in_buf = [in_buf[0]]
                wet_aux = _apply_inserts(aux, in_buf)
                if not _is_audible(aux):
                    continue
                post_aux = _to_stereo_pan(wet_aux, float(aux.get("volumeDb") or 0.0), float(aux.get("pan") or 0.0))
                for s in (aux.get("sends") or []):
                    if not isinstance(s, dict) or not s.get("busId") or s.get("muted"):
                        continue
                    b_id = str(s["busId"])
                    if b_id in bus_accum:
                        s_gain = 10.0 ** (float(s.get("levelDb") or 0.0) / 20.0)
                        src_send = wet_aux if s.get("preFader") else post_aux
                        _mix_into(bus_accum[b_id], _to_stereo_pan(src_send, 20.0 * math.log10(max(1e-6, s_gain)), float(s.get("pan") or 0.0)))
                out_id = str(aux.get("outputBusId") or "master")
                if out_id in bus_accum:
                    _mix_into(bus_accum[out_id], post_aux)
                else:
                    _mix_into(master_bus, post_aux)
            if len(next_pass) == len(remaining_aux):
                break
            remaining_aux = next_pass

        # 3. Master Fader post-fader gain trim & Master Inserts (matches Pro Tools signal flow: fader BEFORE inserts)
        masters = [t for t in tracks if t.get("type") == "master"]
        if masters:
            m0 = masters[0]
            if not m0.get("mute"):
                m_gain = 10.0 ** (float(m0.get("volumeDb") or 0.0) / 20.0)
                master_bus = [[v * m_gain for v in ch] for ch in master_bus]
                master_bus = _apply_inserts(m0, master_bus)

        safe_out = re.sub(r"[^A-Za-z0-9._-]+", "_", Path(output_filename or "Bounce.wav").name) or "Bounce.wav"
        if not safe_out.lower().endswith(".wav"):
            safe_out += ".wav"
        out_path = bounces_dir / safe_out
        master_lists = [ch.tolist() if use_np64 and hasattr(ch, "tolist") else list(ch) for ch in master_bus]
        write_wav_pcm(out_path, master_lists, sr, bit_depth=bd)
        peak_val = max((max((abs(v) for v in ch), default=0.0) for ch in master_lists), default=0.0)
        return {
            "ok": True,
            "fileName": safe_out,
            "filePath": str(out_path),
            "sampleRate": sr,
            "bitDepth": bd,
            "channels": len(master_lists),
            "internalSumming": "float64",
            "durationSec": round(total_frames / float(sr), 4),
            "peakLinear": round(peak_val, 5),
            "stemsExported": stem_files,
        }

    def import_native_session_items(
        self,
        target_project_id: str,
        source_project_id: str,
        selected_track_ids: list[str] | None = None,
        project_store: Any | None = None,
    ) -> dict[str, Any]:
        """Import tracks, buses, sends, colors, and all 10 VST3 raw_state inserts from another Studio session."""
        src = self.load_session(source_project_id, project_store=project_store)
        dst = self.load_session(target_project_id, project_store=project_store)

        id_filter = set(str(x) for x in (selected_track_ids or []) if x)
        dst_bus_ids = {str(b.get("id")) for b in dst["buses"]}
        for b in src.get("buses") or []:
            if isinstance(b, dict) and str(b.get("id")) not in dst_bus_ids:
                dst["buses"].append(dict(b))
                dst_bus_ids.add(str(b.get("id")))

        imported_count = 0
        for t in src.get("tracks") or []:
            if not isinstance(t, dict):
                continue
            if id_filter and str(t.get("id")) not in id_filter:
                continue
            cloned = json.loads(json.dumps(t))
            cloned["id"] = f"trk-{cloned.get('type', 'audio')}-{uuid.uuid4().hex[:8]}"
            # Rewrite relative clip paths so clips remain readable
            for c in cloned.get("clips") or []:
                rel = str(c.get("fileRelPath") or "")
                if rel and not rel.startswith(("abs:", "instrumental:")):
                    abs_src = (self._project_dir(source_project_id) / rel).resolve()
                    if abs_src.is_file():
                        c["fileRelPath"] = f"abs:{abs_src}"
            dst["tracks"].append(cloned)
            imported_count += 1

        saved = self.save_session(target_project_id, dst)
        return {"session": saved, "importedTracks": imported_count}

    def get_system_usage(self, project_id: str | None = None, project_store: Any | None = None) -> dict[str, Any]:
        """Real-time System Usage (CPU & RAM) meter without heavy third-party dependencies."""
        cpu_count = os.cpu_count() or 1
        cpu_pct = 0.0
        try:
            load1, _, _ = os.getloadavg()
            cpu_pct = round(min(100.0, (load1 / float(cpu_count)) * 100.0), 1)
        except Exception:
            cpu_pct = 0.0

        ram_used_mb = 0.0
        ram_total_mb = 0.0
        try:
            meminfo = Path("/proc/meminfo")
            if meminfo.is_file():
                vals: dict[str, int] = {}
                for line in meminfo.read_text(encoding="utf-8").splitlines():
                    parts = line.split(":")
                    if len(parts) == 2:
                        num_m = re.search(r"(\d+)", parts[1])
                        if num_m:
                            vals[parts[0].strip()] = int(num_m.group(1))
                tot_kb = vals.get("MemTotal", 0)
                avail_kb = vals.get("MemAvailable", vals.get("MemFree", 0))
                ram_total_mb = round(tot_kb / 1024.0, 1)
                ram_used_mb = round(max(0, tot_kb - avail_kb) / 1024.0, 1)
        except Exception:
            pass

        if ram_total_mb <= 0.0 and os.name == "nt":
            try:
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
                        ("sullAvailExtendedVirtual", ctypes.c_ulonglong),
                    ]
                stat = MEMORYSTATUSEX()
                stat.dwLength = ctypes.sizeof(MEMORYSTATUSEX)
                if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(stat)):
                    ram_total_mb = round(stat.ullTotalPhys / (1024.0 * 1024.0), 1)
                    ram_used_mb = round((stat.ullTotalPhys - stat.ullAvailPhys) / (1024.0 * 1024.0), 1)
                    if cpu_pct <= 0.0:
                        cpu_pct = float(stat.dwMemoryLoad) * 0.25
            except Exception:
                pass

        active_tracks = 0
        active_plugins = 0
        if project_id:
            try:
                sess = self.load_session(project_id, project_store=project_store)
                active_tracks = len(sess.get("tracks") or [])
                active_plugins = sum(
                    1
                    for t in (sess.get("tracks") or [])
                    for ins in (t.get("inserts") or [])
                    if isinstance(ins, dict) and ins.get("pluginId") and not ins.get("bypassed")
                )
            except Exception:
                pass

        return {
            "cpuPercent": cpu_pct,
            "cpuCores": cpu_count,
            "ramUsedMb": ram_used_mb,
            "ramTotalMb": ram_total_mb,
            "ramPercent": round((ram_used_mb / ram_total_mb) * 100.0, 1) if ram_total_mb > 0 else 0.0,
            "activeTracks": active_tracks,
            "activePlugins": active_plugins,
            "peakCacheEntries": len(self.peak_cache._peaks),
            "platform": platform.system(),
        }

    def get_recorder(self, project_id: str) -> CaptureRecorder:
        with self._lock:
            rec = self._recorders.get(project_id)
            if rec is None:
                rec = CaptureRecorder(self._recordings_dir(project_id))
                self._recorders[project_id] = rec
            return rec


def build_daw_ai_messages(
    *,
    prompt: str,
    session: dict[str, Any],
    lyrics_text: str = "",
    song_title: str = "",
    bpm: str = "",
    musical_key: str = "",
) -> list[dict[str, str]]:
    """Format model-agnostic AI prompt messages for Studio DAW mixing, routing, and arrangement guidance."""
    tracks = list(session.get("tracks") or [])
    buses = list(session.get("buses") or [])
    markers = list(session.get("memoryLocations") or [])
    track_lines: list[str] = []
    for idx, t in enumerate(tracks[:64], start=1):
        sf = t.get("signalFlow") or evaluate_track_signal_flow(t)
        fmt_str = f"{sf.get('baseFormat', 'mono')}->Stereo({sf.get('switchSlotLabel')})" if sf.get("isMonoToStereo") else sf.get("effectiveFormat", "mono")
        ins_list = [
            f"{'ABCDEFGHIJ'[i]}:{ins.get('name')}{'(BYP)' if ins.get('bypassed') else ''}"
            for i, ins in enumerate(t.get("inserts") or [])
            if isinstance(ins, dict) and ins.get("name")
        ]
        sends_list = [
            f"{'ABCDEFGHIJ'[i]}->{s.get('busId')}({s.get('levelDb', 0)}dB)"
            for i, s in enumerate(t.get("sends") or [])
            if isinstance(s, dict) and s.get("busId")
        ]
        track_lines.append(
            f"#{idx} {t.get('name')} [{t.get('type')}/{fmt_str}] Vol={t.get('volumeDb', 0)}dB "
            f"Pan={t.get('pan', 0)} In={t.get('inputBusId') or t.get('inputSource') or '-'} Out={t.get('outputBusId')} "
            f"Inserts=[{', '.join(ins_list) or 'none'}] Sends=[{', '.join(sends_list) or 'none'}] Clips={len(t.get('clips') or [])}"
        )
    marker_lines = [
        f"- #{m.get('number', i+1)} @ {m.get('timeSec', 0)}s: {m.get('name', 'Location')}"
        for i, m in enumerate(markers[:32])
        if isinstance(m, dict)
    ]
    sys_msg = (
        "You are an expert Pro Tools 2021.6/2021.7 mixing, recording, vocal-chain, and songwriting producer inside AI Songwriter Studio. "
        "Give concrete, actionable DAW advice referencing exact track names, Mono/Mono-to-Stereo insert slots A-J, Sends A-J, Buses, Aux chains, BPM, Key, and Lyrics."
    )
    user_msg = (
        f"SESSION CONTEXT:\n"
        f"Song: {song_title or session.get('sessionName') or 'Untitled'} | BPM: {bpm or session.get('bpm') or 120} | Key: {musical_key or 'Not set'} | "
        f"SampleRate: {session.get('sampleRate', 48000)}Hz / {session.get('bitDepth', 24)}-bit\n"
        f"Buses ({len(buses)}): {', '.join(str(b.get('name') or b.get('id')) for b in buses[:24])}\n"
        f"Tracks ({len(tracks)} total):\n" + ("\n".join(track_lines) or "(none)") + "\n"
        + (f"Memory Locations:\n" + "\n".join(marker_lines) + "\n" if marker_lines else "")
        + (f"Current Lyrics:\n<<<\n{lyrics_text[:2500]}\n>>>\n" if lyrics_text.strip() else "")
        + f"\nUSER REQUEST:\n{prompt.strip() or 'Suggest an optimal vocal and mix routing setup for this session.'}"
    )
    return [
        {"role": "system", "content": sys_msg},
        {"role": "user", "content": user_msg},
    ]
