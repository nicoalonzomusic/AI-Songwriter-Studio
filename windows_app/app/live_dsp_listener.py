"""Real-Time Audio Loopback DSP Listener for Pro Tools 2021 Companion Mode.

Captures live stereo playback from Pro Tools 2021 via:
- Windows WASAPI Loopback (default system/DAW output), OR
- Universal Audio Apollo Twin USB Console Loopback / Virtual input (selectable).

Computes accurate acoustic telemetry every 1-2 seconds:
- Integrated & Short-Term LUFS
- True Peak (dBTP)
- Dynamic Range / Crest Factor (dB)
- Stereo Width & Phase Correlation (-1.0 .. +1.0)
- 7-Band Frequency Balance (Sub, Bass, Low-Mid, Mid, Presence, Brilliance, Air)

Uses `numpy` / `scipy` / `pyloudnorm` whenever installed, with a pure-Python
ITU-R BS.1770-inspired + Goertzel/band-energy fallback so analysis and tests run
reliably on any machine with zero external cloud calls ($0, 100% offline).
"""

from __future__ import annotations

import math
import threading
import time
from collections import deque
from datetime import datetime, timezone
from typing import Any, Callable

try:
    import numpy as np  # type: ignore
except Exception:  # pragma: no cover
    np = None  # type: ignore

try:
    import pyloudnorm as pyln  # type: ignore
except Exception:  # pragma: no cover
    pyln = None  # type: ignore

BAND_DEFS: tuple[tuple[str, float, float], ...] = (
    ("sub", 20.0, 60.0),
    ("bass", 60.0, 250.0),
    ("lowMid", 250.0, 500.0),
    ("mid", 500.0, 2000.0),
    ("presence", 2000.0, 4000.0),
    ("brilliance", 4000.0, 6000.0),
    ("air", 6000.0, 20000.0),
)

BAND_LABELS: dict[str, str] = {
    "sub": "Sub (20-60 Hz)",
    "bass": "Bass (60-250 Hz)",
    "lowMid": "Low-Mid (250-500 Hz)",
    "mid": "Mid (500-2 kHz)",
    "presence": "Presence (2-4 kHz)",
    "brilliance": "Brilliance (4-6 kHz)",
    "air": "Air (6-20 kHz)",
}

LOOPBACK_SOURCES: tuple[str, ...] = ("wasapi_loopback", "apollo_virtual")


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _to_dbfs(linear: float, floor_db: float = -72.0) -> float:
    if linear <= 1e-12:
        return floor_db
    return max(floor_db, 20.0 * math.log10(float(linear)))


def _clamp(v: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, float(v)))


def _normalize_stereo_channels(samples: Any) -> tuple[list[float], list[float]]:
    """Accept list[float] (mono), list[[L, R]], tuple(L, R), or numpy ndarray -> (L, R) float lists."""
    if np is not None and hasattr(samples, "shape"):
        arr = np.asarray(samples, dtype=np.float64)
        if arr.ndim == 1:
            mono = arr.tolist()
            return mono, list(mono)
        if arr.ndim == 2:
            if arr.shape[1] >= 2:
                return arr[:, 0].tolist(), arr[:, 1].tolist()
            mono = arr[:, 0].tolist()
            return mono, list(mono)
        return [], []

    if isinstance(samples, tuple) and len(samples) == 2 and isinstance(samples[0], (list, tuple)):
        left = [float(x) for x in samples[0]]
        right = [float(x) for x in samples[1]]
        n = min(len(left), len(right))
        return left[:n], right[:n]

    if not isinstance(samples, (list, tuple)) or len(samples) == 0:
        return [], []

    first = samples[0]
    if isinstance(first, (list, tuple)):
        left = [float(frame[0]) for frame in samples if len(frame) >= 1]
        right = [float(frame[1] if len(frame) >= 2 else frame[0]) for frame in samples if len(frame) >= 1]
        return left, right

    mono = [float(x) for x in samples]
    return mono, list(mono)


def _compute_true_peak_linear(left: list[float], right: list[float]) -> float:
    """Estimate True Peak via 4x linear/cubic-oversampled peak interpolation."""
    peak = 0.0
    for ch in (left, right):
        n = len(ch)
        if n == 0:
            continue
        for i in range(n):
            a = abs(ch[i])
            if a > peak:
                peak = a
        if n >= 4:
            # 4-point Catmull-Rom interpolation at t = 0.25, 0.5, 0.75 between i and i+1
            step = 1 if n <= 48000 else max(1, n // 48000)
            for i in range(1, n - 2, step):
                p0, p1, p2, p3 = ch[i - 1], ch[i], ch[i + 1], ch[i + 2]
                if max(abs(p1), abs(p2)) < peak * 0.65:
                    continue
                for t in (0.25, 0.5, 0.75):
                    t2 = t * t
                    t3 = t2 * t
                    val = 0.5 * (
                        (2.0 * p1)
                        + (-p0 + p2) * t
                        + (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * t2
                        + (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * t3
                    )
                    av = abs(val)
                    if av > peak:
                        peak = av
    return peak


def _compute_lufs_bs1770_fallback(left: list[float], right: list[float], sample_rate: int) -> float:
    """Compact ITU-R BS.1770-style loudness estimate when pyloudnorm is unavailable."""
    n = min(len(left), len(right))
    if n == 0:
        return -70.0
    # Approximate K-weighting with a gentle 60 Hz high-pass subtraction + 4 kHz tilt
    mean_sq = 0.0
    prev_l = 0.0
    prev_r = 0.0
    alpha = math.exp(-2.0 * math.pi * 60.0 / max(8000.0, float(sample_rate)))
    hp_l = 0.0
    hp_r = 0.0
    for i in range(n):
        xl = left[i]
        xr = right[i]
        hp_l = alpha * (hp_l + xl - prev_l)
        hp_r = alpha * (hp_r + xr - prev_r)
        prev_l = xl
        prev_r = xr
        mean_sq += 0.5 * (hp_l * hp_l + hp_r * hp_r)
    mean_sq /= float(n)
    if mean_sq <= 1e-12:
        return -70.0
    # Match BS.1770 calibration offset (-0.691 dB for full-scale sine ~ -3.01 dBFS -> -3.7 LUFS)
    # Note: for stereo identical sine amp=1.0, sum of L+R power is 1.0 -> -0.691 LUFS in BS.1770
    lufs = -0.691 + 10.0 * math.log10(mean_sq * 2.0)
    return _clamp(lufs, -70.0, 6.0)


def _compute_7band_spectrum(mono: list[float], sample_rate: int) -> dict[str, dict[str, float]]:
    n = len(mono)
    if n == 0 or sample_rate <= 0:
        return {key: {"db": -72.0, "pct": 0.0} for key, _, _ in BAND_DEFS}

    if np is not None:
        win_len = min(n, 16384)
        seg = np.asarray(mono[-win_len:], dtype=np.float64)
        window = np.hanning(win_len)
        spec = np.abs(np.fft.rfft(seg * window))
        freqs = np.fft.rfftfreq(win_len, d=1.0 / float(sample_rate))
        power = (spec / max(1.0, np.sum(window) * 0.5)) ** 2
        band_powers: dict[str, float] = {}
        total_p = 0.0
        for key, f_lo, f_hi in BAND_DEFS:
            mask = (freqs >= f_lo) & (freqs < min(f_hi, sample_rate * 0.5))
            bp = float(np.sum(power[mask])) if np.any(mask) else 0.0
            band_powers[key] = bp
            total_p += bp
        total_p = max(total_p, 1e-18)
        out: dict[str, dict[str, float]] = {}
        for key, _, _ in BAND_DEFS:
            bp = band_powers[key]
            db_val = _clamp(-72.0 if bp <= 1e-14 else 10.0 * math.log10(bp), -72.0, 6.0)
            pct = round((bp / total_p) * 100.0, 1)
            out[key] = {"db": round(db_val, 1), "pct": pct}
        return out

    # Pure-Python Goertzel multi-probe approximation (zero numpy dependency)
    win_len = min(n, 2048)
    seg = mono[-win_len:]
    inv_n = 2.0 / float(win_len)
    band_powers = {}
    total_p = 0.0
    for key, f_lo, f_hi in BAND_DEFS:
        hi = min(f_hi, sample_rate * 0.48)
        if hi <= f_lo:
            band_powers[key] = 0.0
            continue
        # Sample 3 log-spaced probe frequencies per band
        probes = [
            f_lo * ((hi / max(1.0, f_lo)) ** frac)
            for frac in (0.2, 0.5, 0.8)
        ]
        bp = 0.0
        for freq in probes:
            k = max(1, min(win_len // 2 - 1, int(round(win_len * freq / float(sample_rate)))))
            w = 2.0 * math.pi * k / float(win_len)
            coeff = 2.0 * math.cos(w)
            s_prev = 0.0
            s_prev2 = 0.0
            for x in seg:
                s = x + coeff * s_prev - s_prev2
                s_prev2 = s_prev
                s_prev = s
            mag_sq = (s_prev2 * s_prev2 + s_prev * s_prev - coeff * s_prev * s_prev2) * (inv_n * inv_n)
            bp += max(0.0, mag_sq)
        bp /= float(len(probes))
        band_powers[key] = bp
        total_p += bp
    total_p = max(total_p, 1e-18)
    out = {}
    for key, _, _ in BAND_DEFS:
        bp = band_powers[key]
        db_val = _clamp(-72.0 if bp <= 1e-14 else 10.0 * math.log10(bp), -72.0, 6.0)
        pct = round((bp / total_p) * 100.0, 1)
        out[key] = {"db": round(db_val, 1), "pct": pct}
    return out


def analyze_stereo_buffer(
    samples: Any,
    sample_rate: int = 48000,
    *,
    integrated_history_lufs: list[float] | None = None,
    source: str = "wasapi_loopback",
) -> dict[str, Any]:
    """Compute LUFS, True Peak, Crest Factor, Stereo Width/Correlation, and 7-Band balance."""
    left, right = _normalize_stereo_channels(samples)
    n = min(len(left), len(right))
    if n == 0:
        return {
            "timestamp": _utc_now(),
            "source": source,
            "sampleRate": int(sample_rate),
            "frames": 0,
            "integratedLufs": -70.0,
            "shortTermLufs": -70.0,
            "truePeakDbtp": -72.0,
            "rmsDbfs": -72.0,
            "crestFactorDb": 0.0,
            "dynamicRangeDb": 0.0,
            "stereoWidth": 0.0,
            "phaseCorrelation": 1.0,
            "bands": {k: {"db": -72.0, "pct": 0.0} for k, _, _ in BAND_DEFS},
            "analyzerBackend": "empty",
            "warnings": [],
        }

    left = left[:n]
    right = right[:n]
    mono = [0.5 * (left[i] + right[i]) for i in range(n)]
    side = [0.5 * (left[i] - right[i]) for i in range(n)]

    # RMS & Crest Factor
    sum_l2 = sum(x * x for x in left)
    sum_r2 = sum(x * x for x in right)
    sum_lr = sum(left[i] * right[i] for i in range(n))
    mean_lr_sq = 0.5 * (sum_l2 + sum_r2) / float(n)
    rms_lin = math.sqrt(max(0.0, mean_lr_sq))
    rms_db = _to_dbfs(rms_lin)

    true_peak_lin = _compute_true_peak_linear(left, right)
    true_peak_db = _to_dbfs(true_peak_lin)
    crest_db = max(0.0, true_peak_db - rms_db) if rms_lin > 1e-10 else 0.0

    # Stereo Correlation & Width
    denom = math.sqrt(max(0.0, sum_l2 * sum_r2))
    corr = (sum_lr / denom) if denom > 1e-12 else 1.0
    corr = _clamp(corr, -1.0, 1.0)
    mid_energy = sum(x * x for x in mono)
    side_energy = sum(x * x for x in side)
    stereo_width = math.sqrt(side_energy / max(1e-18, mid_energy + side_energy)) * math.sqrt(2.0)
    stereo_width = _clamp(stereo_width, 0.0, 1.414)

    # Short-Term LUFS (pyloudnorm when available, BS.1770 fallback otherwise)
    backend_name = "bs1770_python"
    if pyln is not None and np is not None and n >= int(sample_rate * 0.45):
        try:
            meter = pyln.Meter(sample_rate)
            arr = np.column_stack([np.asarray(left, dtype=np.float64), np.asarray(right, dtype=np.float64)])
            val = float(meter.integrated_loudness(arr))
            short_lufs = _clamp(val if math.isfinite(val) else -70.0, -70.0, 6.0)
            backend_name = "pyloudnorm"
        except Exception:
            short_lufs = _compute_lufs_bs1770_fallback(left, right, sample_rate)
    else:
        short_lufs = _compute_lufs_bs1770_fallback(left, right, sample_rate)
        if np is not None:
            backend_name = "bs1770_numpy"

    # Integrated LUFS across rolling session windows (gated > -70 LUFS)
    gated = [float(x) for x in (integrated_history_lufs or []) if float(x) > -70.0]
    if short_lufs > -70.0:
        gated.append(short_lufs)
    if gated:
        avg_lin = sum(10.0 ** (g / 10.0) for g in gated) / float(len(gated))
        integrated_lufs = _clamp(10.0 * math.log10(max(1e-12, avg_lin)), -70.0, 6.0)
    else:
        integrated_lufs = short_lufs

    bands = _compute_7band_spectrum(mono, sample_rate)

    warnings: list[str] = []
    if true_peak_db > -1.0:
        warnings.append(f"True Peak hot at {true_peak_db:.1f} dBTP (aim <= -1.0 dBTP for streaming).")
    if corr < 0.0:
        warnings.append(f"Phase correlation negative ({corr:.2f}); check mono compatibility.")
    if integrated_lufs > -8.0:
        warnings.append(f"Mix very loud ({integrated_lufs:.1f} LUFS); check for distortion/over-compression.")
    elif integrated_lufs > -60.0 and integrated_lufs < -18.0:
        warnings.append(f"Mix headroom conservative ({integrated_lufs:.1f} LUFS).")
    if bands["lowMid"]["pct"] > 38.0:
        warnings.append("Low-mid buildup (250-500 Hz) may sound muddy.")

    return {
        "timestamp": _utc_now(),
        "source": source,
        "sampleRate": int(sample_rate),
        "frames": n,
        "integratedLufs": round(integrated_lufs, 1),
        "shortTermLufs": round(short_lufs, 1),
        "truePeakDbtp": round(true_peak_db, 1),
        "rmsDbfs": round(rms_db, 1),
        "crestFactorDb": round(crest_db, 1),
        "dynamicRangeDb": round(crest_db, 1),
        "stereoWidth": round(stereo_width, 2),
        "phaseCorrelation": round(corr, 2),
        "bands": bands,
        "analyzerBackend": backend_name,
        "warnings": warnings,
    }


def format_dsp_metrics_for_ai(metrics: dict[str, Any] | None) -> str:
    """Format a compact, model-agnostic acoustic telemetry block for ANY LLM."""
    if not metrics or not metrics.get("frames"):
        return ""
    bands = metrics.get("bands") or {}
    band_str = ", ".join(
        f"{k}:{bands.get(k, {}).get('pct', 0.0):.0f}%({bands.get(k, {}).get('db', -72.0):.0f}dB)"
        for k, _, _ in BAND_DEFS
    )
    lines = [
        (
            f"LIVE PT 2021 AUDIO DSP ({metrics.get('source', 'loopback')}): "
            f"Integrated={metrics.get('integratedLufs', -70.0)} LUFS | "
            f"Short-Term={metrics.get('shortTermLufs', -70.0)} LUFS | "
            f"TruePeak={metrics.get('truePeakDbtp', -72.0)} dBTP | "
            f"Crest={metrics.get('crestFactorDb', 0.0)} dB | "
            f"Width={metrics.get('stereoWidth', 0.0)} | "
            f"Corr={metrics.get('phaseCorrelation', 1.0)}"
        ),
        f"7-BAND SPECTRUM: {band_str}",
    ]
    warns = metrics.get("warnings") or []
    if warns:
        lines.append("ACOUSTIC ALERTS: " + " | ".join(str(w) for w in warns[:4]))
    return "\n".join(lines)


class LiveDspListener:
    """Session-isolated real-time loopback DSP listener for Pro Tools 2021."""

    def __init__(
        self,
        *,
        on_snapshot: Callable[[str, dict[str, Any]], None] | None = None,
        sample_rate: int = 48000,
        window_sec: float = 1.5,
    ) -> None:
        self._lock = threading.Lock()
        self._sample_rate = int(sample_rate)
        self._window_sec = max(0.5, min(3.0, float(window_sec)))
        self._on_snapshot = on_snapshot
        self._running = False
        self._thread: threading.Thread | None = None
        self._stop_event = threading.Event()
        self._active_session_id: str | None = None
        self._source: str = "wasapi_loopback"
        self._device_name: str | None = None
        self._last_error: str | None = None
        # Strict per-session storage: session_id -> deque[float] / latest snapshot
        self._session_lufs_history: dict[str, deque[float]] = {}
        self._session_latest: dict[str, dict[str, Any]] = {}

    def list_loopback_devices(self) -> list[dict[str, Any]]:
        """Enumerate Windows WASAPI Loopback & Apollo Twin USB Virtual inputs safely."""
        devices: list[dict[str, Any]] = []
        try:
            import sounddevice as sd  # type: ignore

            raw_devs = sd.query_devices()
            for idx, d in enumerate(raw_devs):
                name = str(d.get("name") or "")
                low = name.lower()
                max_in = int(d.get("max_input_channels") or 0)
                max_out = int(d.get("max_output_channels") or 0)
                is_apollo = "apollo" in low or "universal audio" in low or "ua console" in low or "virtual" in low
                is_loopback = "loopback" in low or "stereo mix" in low or "what u hear" in low
                if is_apollo or is_loopback or max_in >= 2 or max_out >= 2:
                    devices.append({
                        "index": idx,
                        "name": name,
                        "maxInputChannels": max_in,
                        "maxOutputChannels": max_out,
                        "isApollo": is_apollo,
                        "isLoopback": is_loopback,
                        "recommendedSource": "apollo_virtual" if is_apollo else "wasapi_loopback",
                    })
        except Exception:
            pass
        return devices

    def ingest_stereo_samples(
        self,
        session_id: str,
        samples: Any,
        *,
        sample_rate: int | None = None,
        source: str | None = None,
    ) -> dict[str, Any]:
        """Analyze a stereo audio block and store metrics strictly under `session_id`."""
        sid = str(session_id or "default").strip() or "default"
        eff_sr = int(sample_rate or self._sample_rate)
        eff_src = str(source or self._source)
        with self._lock:
            hist = self._session_lufs_history.setdefault(sid, deque(maxlen=40))
            metrics = analyze_stereo_buffer(
                samples,
                sample_rate=eff_sr,
                integrated_history_lufs=list(hist),
                source=eff_src,
            )
            if metrics["shortTermLufs"] > -70.0:
                hist.append(float(metrics["shortTermLufs"]))
            metrics["sessionId"] = sid
            self._session_latest[sid] = metrics
        if self._on_snapshot:
            try:
                self._on_snapshot(sid, metrics)
            except Exception:
                pass
        return metrics

    def get_latest(self, session_id: str) -> dict[str, Any] | None:
        sid = str(session_id or "").strip()
        if not sid:
            return None
        with self._lock:
            snap = self._session_latest.get(sid)
            return dict(snap) if snap else None

    def clear_session(self, session_id: str) -> None:
        sid = str(session_id or "").strip()
        if not sid:
            return
        with self._lock:
            self._session_lufs_history.pop(sid, None)
            self._session_latest.pop(sid, None)

    def status(self, session_id: str | None = None) -> dict[str, Any]:
        with self._lock:
            latest = dict(self._session_latest[session_id]) if (session_id and session_id in self._session_latest) else None
            return {
                "running": self._running,
                "activeSessionId": self._active_session_id,
                "source": self._source,
                "deviceName": self._device_name,
                "sampleRate": self._sample_rate,
                "windowSec": self._window_sec,
                "lastError": self._last_error,
                "latest": latest,
                "pyloudnormAvailable": pyln is not None,
                "numpyAvailable": np is not None,
            }

    def start(
        self,
        session_id: str,
        *,
        source: str = "wasapi_loopback",
        device_name: str | None = None,
    ) -> dict[str, Any]:
        """Start background WASAPI / Apollo Twin USB loopback capture (graceful on non-Windows)."""
        eff_src = source if source in LOOPBACK_SOURCES else "wasapi_loopback"
        self.stop()
        with self._lock:
            self._active_session_id = str(session_id or "default").strip() or "default"
            self._source = eff_src
            self._device_name = device_name
            self._last_error = None
            self._stop_event.clear()
            self._running = True
            self._thread = threading.Thread(target=self._capture_loop, daemon=True)
            self._thread.start()
        return self.status(self._active_session_id)

    def stop(self) -> dict[str, Any]:
        with self._lock:
            sid = self._active_session_id
            self._stop_event.set()
            self._running = False
            th = self._thread
            self._thread = None
        if th is not None and th.is_alive():
            th.join(timeout=1.5)
        return self.status(sid)

    def _capture_loop(self) -> None:
        sid = self._active_session_id or "default"
        src = self._source
        try:
            if src == "apollo_virtual":
                import sounddevice as sd  # type: ignore

                dev_idx = None
                for d in self.list_loopback_devices():
                    if self._device_name and self._device_name.lower() in d["name"].lower():
                        dev_idx = d["index"]
                        break
                    if d["isApollo"] and d["maxInputChannels"] >= 2:
                        dev_idx = d["index"]
                        break
                if dev_idx is None:
                    raise RuntimeError("No Apollo Twin USB Virtual / Loopback input device found.")
                frames = int(self._sample_rate * self._window_sec)
                with sd.InputStream(device=dev_idx, channels=2, samplerate=self._sample_rate, dtype="float32") as stream:
                    while not self._stop_event.is_set():
                        data, _overflow = stream.read(frames)
                        self.ingest_stereo_samples(sid, data, sample_rate=self._sample_rate, source=src)
            else:
                import soundcard as sc  # type: ignore

                speaker = sc.default_speaker()
                if speaker is None:
                    raise RuntimeError("No default Windows audio output speaker found for WASAPI loopback.")
                mic = sc.get_microphone(id=str(speaker.name), include_loopback=True)
                frames = int(self._sample_rate * self._window_sec)
                with mic.recorder(samplerate=self._sample_rate, channels=2) as rec:
                    while not self._stop_event.is_set():
                        data = rec.record(numframes=frames)
                        self.ingest_stereo_samples(sid, data, sample_rate=self._sample_rate, source=src)
        except Exception as exc:
            with self._lock:
                self._last_error = f"Loopback capture unavailable on this host ({src}): {exc}"
                self._running = False
