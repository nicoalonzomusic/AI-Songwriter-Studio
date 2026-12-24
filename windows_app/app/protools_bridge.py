"""Pro Tools 2021 Companion Bridge & Session Folder Watcher.

100% offline ($0), zero cross-session leakage, model-agnostic context output
ready for ANY local or future hot-swapped AI model in `D:\\SongwriterAI\\models\\`.

Features:
1. Locate installed `ProTools.exe`, extract its exact icon locally on Windows
   (falling back to bundled `static/assets/protools_icon.svg`).
2. Launch or bring Pro Tools 2021 to the front (opening `<SessionName>.ptx`
   when linked to the active session).
3. Scan `C:\\Program Files\\Common Files\\Avid\\Audio\\Plug-Ins\\` for installed
   `.aaxplugin` bundles so the AI knows every plugin available on the PC.
4. Parse Pro Tools `SessionInfo.txt` (reusing `app.ptx_importer.parse_export_info_text`
   plus extracting buses, I/O routing, playlists, markers, and active inserts).
5. Watch `<SessionDir>\\Pro Tools\\SessionInfo.txt` and `<SessionDir>\\Audio Files\\`
   for changes, queueing offline `faster-whisper` (`large-v3-turbo`) vocal
   transcription strictly scoped to `<SessionDir>\\AI Data\\protools_context.json`.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

from .config import AppPaths
from .live_dsp_listener import LiveDspListener, format_dsp_metrics_for_ai
from .ptx_importer import parse_export_info_text
from .session_manager import atomic_write_json

DEFAULT_PROTOOLS_EXE_CANDIDATES = (
    r"C:\Program Files\Avid\Pro Tools\ProTools.exe",
    r"C:\Program Files\Avid\Pro Tools 2021\ProTools.exe",
    r"C:\Program Files (x86)\Avid\Pro Tools\ProTools.exe",
)
DEFAULT_AAX_PLUGIN_DIR = Path(r"C:\Program Files\Common Files\Avid\Audio\Plug-Ins")
WATCH_AUDIO_EXTENSIONS = (".wav", ".aiff", ".aif", ".flac", ".m4a")


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def classify_aax_plugin(name: str) -> str:
    low = str(name or "").lower()
    if any(k in low for k in ("eq", "pro-q", "pultec", "1073", "neve", "ssl", "filter")):
        return "EQ / Filter"
    if any(k in low for k in ("comp", "1176", "la-2a", "la2a", "dyn", "limiter", "l2", "pro-l", "maxim", "cla-")):
        return "Dynamics"
    if any(k in low for k in ("reverb", "verb", "valhalla", "rverb", "d-verb", "plate", "chamber")):
        return "Reverb"
    if any(k in low for k in ("delay", "echo", "h-delay", "echoboy", "moddelay")):
        return "Delay"
    if any(k in low for k in ("auto-tune", "autotune", "melodyne", "pitch", "harmony", "wavestune")):
        return "Pitch / Tuning"
    if any(k in low for k in ("de-ess", "deess", "sibilance")):
        return "De-Esser"
    if any(k in low for k in ("sat", "tape", "decapitator", "tube", "drive", "dist", "preamp")):
        return "Saturation / Tone"
    if any(k in low for k in ("xpand", "kontakt", "omnisphere", "serum", "synth", "piano", "bass", "drum")):
        return "Instrument"
    if any(k in low for k in ("meter", "insight", "span", "tuner", "trim", "gain")):
        return "Metering / Utility"
    return "Studio Effect"


def scan_aax_plugins(plugin_dir: Path | None = None) -> dict[str, Any]:
    """Scan installed `.aaxplugin` bundles under the Avid Plug-Ins directory."""
    target = Path(plugin_dir) if plugin_dir is not None else DEFAULT_AAX_PLUGIN_DIR
    if not target.is_dir():
        return {
            "pluginDir": str(target),
            "exists": False,
            "count": 0,
            "plugins": [],
            "scannedAt": _utc_now(),
        }

    found: dict[str, dict[str, Any]] = {}
    for root, dirs, files in os.walk(target):
        # `.aaxplugin` on Windows can be a directory bundle or a file
        for dname in list(dirs):
            if dname.lower().endswith(".aaxplugin"):
                full = Path(root) / dname
                clean_name = dname[: -len(".aaxplugin")].strip()
                key = clean_name.lower()
                if clean_name and key not in found:
                    found[key] = {
                        "name": clean_name,
                        "category": classify_aax_plugin(clean_name),
                        "path": str(full),
                        "kind": "bundle",
                    }
                dirs.remove(dname)
        for fname in files:
            if fname.lower().endswith(".aaxplugin"):
                full = Path(root) / fname
                clean_name = fname[: -len(".aaxplugin")].strip()
                key = clean_name.lower()
                if clean_name and key not in found:
                    found[key] = {
                        "name": clean_name,
                        "category": classify_aax_plugin(clean_name),
                        "path": str(full),
                        "kind": "file",
                    }

    plugins = sorted(found.values(), key=lambda x: x["name"].lower())
    return {
        "pluginDir": str(target),
        "exists": True,
        "count": len(plugins),
        "plugins": plugins,
        "scannedAt": _utc_now(),
    }


def parse_protools_session_info_full(text: str, audio_files_dir: Path | None = None) -> dict[str, Any]:
    """Parse Pro Tools 2021 `SessionInfo.txt` with tracks, buses, I/O routing, playlists, markers & plugins."""
    base = parse_export_info_text(text, audio_files_dir=audio_files_dir)
    buses: list[str] = []
    io_routing: list[dict[str, str]] = []
    playlists: list[dict[str, str]] = []
    track_plugins: list[dict[str, str]] = list(base.get("detectedAaxPlugins") or [])

    current_track_name = ""
    in_tracks = False
    for raw_ln in text.splitlines():
        ln = raw_ln.strip()
        if not ln:
            continue
        if re.match(r"^T R A C K\s+L I S T I N G", ln, re.IGNORECASE):
            in_tracks = True
            continue
        if re.match(r"^(M A R K E R S|P L U G - I N S|O N L I N E|F I L E S)\b", ln.replace(" ", ""), re.IGNORECASE):
            if "TRACKLISTING" not in ln.replace(" ", "").upper():
                in_tracks = False
            continue
        m_tn = re.match(r"^TRACK NAME:\s*(.+)$", ln, re.IGNORECASE)
        if m_tn:
            in_tracks = True
            current_track_name = m_tn.group(1).strip()
            # Track name may include playlist suffix like "Lead Vocal (Lead Vocal.01)"
            m_pl = re.match(r"^(.+?)\s*\(([^)]+)\)$", current_track_name)
            if m_pl:
                playlists.append({"track": m_pl.group(1).strip(), "playlist": m_pl.group(2).strip()})
            continue
        if not in_tracks or not current_track_name:
            continue

        m_in = re.match(r"^INPUT:\s*(.+)$", ln, re.IGNORECASE)
        m_out = re.match(r"^OUTPUT:\s*(.+)$", ln, re.IGNORECASE)
        m_bus = re.match(r"^(?:SEND\s+[A-J]|BUS):\s*(.+)$", ln, re.IGNORECASE)
        m_pl_line = re.match(r"^PLAYLIST(?:S)?:\s*(.+)$", ln, re.IGNORECASE)
        if m_in:
            io_routing.append({"track": current_track_name, "direction": "in", "route": m_in.group(1).strip()})
        elif m_out:
            route = m_out.group(1).strip()
            io_routing.append({"track": current_track_name, "direction": "out", "route": route})
            if re.search(r"\b(bus|aux|mix|master|sub|reverb|delay)\b", route, re.I) and route not in buses:
                buses.append(route)
        elif m_bus:
            route = m_bus.group(1).strip()
            io_routing.append({"track": current_track_name, "direction": "send", "route": route})
            if route not in buses:
                buses.append(route)
        elif m_pl_line:
            for p_name in [x.strip() for x in m_pl_line.group(1).split(",") if x.strip()]:
                playlists.append({"track": current_track_name, "playlist": p_name})

    # Deduplicate plugins cleanly
    seen_plugs: set[tuple[str, str]] = set()
    unique_plugs: list[dict[str, str]] = []
    for p in track_plugins:
        key = (str(p.get("trackName") or "").lower(), str(p.get("pluginName") or "").lower())
        if key[1] and key not in seen_plugs:
            seen_plugs.add(key)
            unique_plugs.append({"trackName": str(p.get("trackName") or ""), "pluginName": str(p.get("pluginName") or "")})

    return {
        **base,
        "trackCount": len(base.get("tracks") or []),
        "detectedAaxPlugins": unique_plugs,
        "routingBuses": buses,
        "ioRouting": io_routing,
        "playlists": playlists,
        "parsedAt": _utc_now(),
    }


def find_protools_exe(custom_path: str | None = None) -> Path | None:
    if custom_path:
        cp = Path(custom_path)
        if cp.is_file():
            return cp
    for cand in DEFAULT_PROTOOLS_EXE_CANDIDATES:
        p = Path(cand)
        if p.is_file():
            return p
    return None


def extract_protools_icon_local(exe_path: Path | None, cache_dir: Path) -> Path | None:
    """Extract the exact icon from the user's installed `ProTools.exe` on Windows."""
    if sys.platform != "win32" or exe_path is None or not exe_path.is_file():
        return None
    cache_dir.mkdir(parents=True, exist_ok=True)
    out_png = cache_dir / "protools_exe_icon.png"
    if out_png.is_file() and out_png.stat().st_size > 200:
        return out_png
    ps_script = (
        "Add-Type -AssemblyName System.Drawing; "
        f"$ico = [System.Drawing.Icon]::ExtractAssociatedIcon('{str(exe_path).replace(chr(39), chr(39)*2)}'); "
        "if ($ico) { "
        f"$ico.ToBitmap().Save('{str(out_png).replace(chr(39), chr(39)*2)}', [System.Drawing.Imaging.ImageFormat]::Png); "
        "}"
    )
    try:
        subprocess.run(
            ["powershell", "-NoProfile", "-WindowStyle", "Hidden", "-Command", ps_script],
            check=False,
            timeout=8,
            capture_output=True,
        )
        if out_png.is_file() and out_png.stat().st_size > 200:
            return out_png
    except Exception:
        pass
    return None


def launch_or_focus_protools(
    *,
    ptx_path: Path | None = None,
    custom_exe_path: str | None = None,
) -> dict[str, Any]:
    """Launch Pro Tools 2021 (with optional `.ptx` session) or bring existing window to front."""
    exe = find_protools_exe(custom_exe_path)
    if sys.platform != "win32":
        return {
            "ok": False,
            "platform": sys.platform,
            "found": exe is not None,
            "exePath": str(exe) if exe else None,
            "ptxPath": str(ptx_path) if ptx_path else None,
            "action": "simulated_non_windows",
            "message": "Real Pro Tools 2021 launching and window focusing runs on Windows 11 inside windows_app/.",
        }

    # Try focusing an existing Pro Tools window first if no specific .ptx needs opening
    focused = False
    try:
        import ctypes

        user32 = ctypes.windll.user32  # type: ignore[attr-defined]
        matched_hwnd = [0]

        @ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)
        def _enum_cb(hwnd: int, _lparam: int) -> bool:
            if user32.IsWindowVisible(hwnd):
                length = user32.GetWindowTextLengthW(hwnd)
                if length > 0:
                    buf = ctypes.create_unicode_buffer(length + 1)
                    user32.GetWindowTextW(hwnd, buf, length + 1)
                    if "pro tools" in buf.value.lower():
                        matched_hwnd[0] = hwnd
                        return False
            return True

        user32.EnumWindows(_enum_cb, 0)
        if matched_hwnd[0]:
            user32.ShowWindow(matched_hwnd[0], 9)  # SW_RESTORE
            user32.SetForegroundWindow(matched_hwnd[0])
            focused = True
    except Exception:
        focused = False

    if focused and ptx_path is None:
        return {
            "ok": True,
            "platform": "win32",
            "found": True,
            "exePath": str(exe) if exe else None,
            "action": "focused_existing",
            "message": "Brought Pro Tools 2021 window to the front.",
        }

    if ptx_path is not None and ptx_path.is_file():
        try:
            os.startfile(str(ptx_path))  # type: ignore[attr-defined]
            return {
                "ok": True,
                "platform": "win32",
                "found": True,
                "exePath": str(exe) if exe else None,
                "ptxPath": str(ptx_path),
                "action": "opened_ptx",
                "message": f"Opened Pro Tools session '{ptx_path.name}'.",
            }
        except Exception as exc:
            return {"ok": False, "platform": "win32", "error": f"Could not open .ptx: {exc}"}

    if exe is None:
        return {
            "ok": False,
            "platform": "win32",
            "found": False,
            "error": "ProTools.exe was not found in standard Avid install paths.",
        }

    try:
        subprocess.Popen([str(exe)], close_fds=True)
        return {
            "ok": True,
            "platform": "win32",
            "found": True,
            "exePath": str(exe),
            "action": "launched_exe",
            "message": f"Launched {exe.name}.",
        }
    except Exception as exc:
        return {"ok": False, "platform": "win32", "found": True, "error": f"Launch failed: {exc}"}


class ProToolsBridge:
    """Session-isolated Pro Tools 2021 bridge, AAX scanner, folder watcher & DSP coordinator."""

    def __init__(
        self,
        paths: AppPaths,
        *,
        dsp_listener: LiveDspListener | None = None,
        transcribe_fn: Callable[[Path, str], str | None] | None = None,
        aax_plugin_dir: Path | None = None,
    ) -> None:
        self.paths = paths
        self.dsp_listener = dsp_listener or LiveDspListener()
        self._transcribe_fn = transcribe_fn
        self._aax_plugin_dir = aax_plugin_dir
        self._lock = threading.Lock()
        self._aax_cache: dict[str, Any] | None = None
        # Strict per-session state maps
        self._session_contexts: dict[str, dict[str, Any]] = {}
        self._session_file_mtimes: dict[str, dict[str, float]] = {}
        self._watch_dirs: dict[str, Path] = {}
        self._stop_event = threading.Event()
        self._watcher_thread: threading.Thread | None = None

    def get_aax_plugins(self, *, force_rescan: bool = False) -> dict[str, Any]:
        with self._lock:
            if self._aax_cache is not None and not force_rescan:
                return self._aax_cache
        scanned = scan_aax_plugins(self._aax_plugin_dir)
        with self._lock:
            self._aax_cache = scanned
        return scanned

    def _context_file(self, session_dir: Path) -> Path:
        ai_dir = session_dir / "AI Data"
        ai_dir.mkdir(parents=True, exist_ok=True)
        return ai_dir / "protools_context.json"

    def _load_persisted_context(self, session_id: str, session_dir: Path | None) -> dict[str, Any]:
        with self._lock:
            if session_id in self._session_contexts:
                return self._session_contexts[session_id]
        if session_dir is not None:
            cf = session_dir / "AI Data" / "protools_context.json"
            if cf.is_file():
                try:
                    loaded = json.loads(cf.read_text(encoding="utf-8"))
                    if isinstance(loaded, dict):
                        with self._lock:
                            self._session_contexts[session_id] = loaded
                        return loaded
                except Exception:
                    pass
        empty = {
            "sessionId": session_id,
            "linkedPtxPath": None,
            "sessionInfo": None,
            "vocalTranscripts": {},
            "updatedAt": _utc_now(),
        }
        with self._lock:
            self._session_contexts[session_id] = empty
        return empty

    def _save_context(self, session_id: str, session_dir: Path | None, data: dict[str, Any]) -> None:
        data["sessionId"] = session_id
        data["updatedAt"] = _utc_now()
        with self._lock:
            self._session_contexts[session_id] = data
        if session_dir is not None:
            try:
                atomic_write_json(self._context_file(session_dir), data)
            except Exception:
                pass

    def ingest_session_info_text(
        self,
        session_id: str,
        text: str,
        *,
        session_dir: Path | None = None,
        audio_files_dir: Path | None = None,
    ) -> dict[str, Any]:
        ctx = dict(self._load_persisted_context(session_id, session_dir))
        parsed = parse_protools_session_info_full(text, audio_files_dir=audio_files_dir)
        ctx["sessionInfo"] = parsed
        self._save_context(session_id, session_dir, ctx)
        return parsed

    def register_session_watch(self, session_id: str, session_dir: Path) -> dict[str, Any]:
        """Register a session directory to watch `Pro Tools\\SessionInfo.txt` and `Audio Files\\`."""
        sid = str(session_id or "").strip()
        if not sid:
            return {"ok": False}
        with self._lock:
            self._watch_dirs[sid] = Path(session_dir)
        return self.poll_session_folder_once(sid, Path(session_dir))

    def poll_session_folder_once(self, session_id: str, session_dir: Path) -> dict[str, Any]:
        """Check `<SessionDir>\\Pro Tools\\SessionInfo.txt` and `Audio Files\\` for updates."""
        sid = str(session_id or "").strip()
        changes: dict[str, Any] = {"sessionInfoUpdated": False, "newTranscripts": []}
        ctx = dict(self._load_persisted_context(sid, session_dir))
        seen = self._session_file_mtimes.setdefault(sid, {})
        audio_dir = session_dir / "Audio Files"

        # Auto-detect linked .ptx file
        if not ctx.get("linkedPtxPath"):
            ptx_candidates = list(session_dir.glob("*.ptx"))
            if (session_dir / "Pro Tools").is_dir():
                ptx_candidates.extend((session_dir / "Pro Tools").glob("*.ptx"))
            if ptx_candidates:
                ctx["linkedPtxPath"] = str(ptx_candidates[0])
                self._save_context(sid, session_dir, ctx)

        # 1. Watch SessionInfo.txt
        for cand in (
            session_dir / "Pro Tools" / "SessionInfo.txt",
            session_dir / "SessionInfo.txt",
        ):
            if cand.is_file():
                mtime = cand.stat().st_mtime
                key = str(cand.resolve())
                if seen.get(key) != mtime:
                    try:
                        txt = cand.read_text(encoding="utf-8", errors="replace")
                        self.ingest_session_info_text(
                            sid,
                            txt,
                            session_dir=session_dir,
                            audio_files_dir=audio_dir if audio_dir.is_dir() else None,
                        )
                        seen[key] = mtime
                        changes["sessionInfoUpdated"] = True
                    except Exception:
                        pass
                break

        # 2. Watch Audio Files/ for vocal takes to transcribe offline via faster-whisper
        if audio_dir.is_dir() and self._transcribe_fn is not None:
            ctx = dict(self._load_persisted_context(sid, session_dir))
            transcripts = dict(ctx.get("vocalTranscripts") or {})
            dirty = False
            for fpath in sorted(audio_dir.iterdir()):
                if not fpath.is_file() or fpath.suffix.lower() not in WATCH_AUDIO_EXTENSIONS:
                    continue
                mtime = fpath.stat().st_mtime
                key = fpath.name
                prev_m = seen.get(f"audio:{key}")
                if prev_m == mtime and key in transcripts:
                    continue
                seen[f"audio:{key}"] = mtime
                try:
                    tx = self._transcribe_fn(fpath, sid)
                    if isinstance(tx, str) and tx.strip():
                        transcripts[key] = {
                            "filename": key,
                            "transcript": tx.strip()[:2000],
                            "transcribedAt": _utc_now(),
                        }
                        changes["newTranscripts"].append(key)
                        dirty = True
                except Exception:
                    pass
            if dirty:
                ctx["vocalTranscripts"] = transcripts
                self._save_context(sid, session_dir, ctx)

        return changes

    def start_background_watcher(self, interval_sec: float = 3.0) -> None:
        with self._lock:
            if self._watcher_thread is not None and self._watcher_thread.is_alive():
                return
            self._stop_event.clear()
            self._watcher_thread = threading.Thread(
                target=self._watch_loop,
                args=(max(1.0, float(interval_sec)),),
                daemon=True,
            )
            self._watcher_thread.start()

    def stop_background_watcher(self) -> None:
        self._stop_event.set()
        th = self._watcher_thread
        if th is not None and th.is_alive():
            th.join(timeout=1.5)

    def _watch_loop(self, interval_sec: float) -> None:
        while not self._stop_event.is_set():
            with self._lock:
                items = list(self._watch_dirs.items())
            for sid, sdir in items:
                if self._stop_event.is_set():
                    break
                if sdir.is_dir():
                    try:
                        self.poll_session_folder_once(sid, sdir)
                    except Exception:
                        pass
            self._stop_event.wait(interval_sec)

    def clear_session(self, session_id: str) -> None:
        with self._lock:
            self._session_contexts.pop(session_id, None)
            self._session_file_mtimes.pop(session_id, None)
            self._watch_dirs.pop(session_id, None)
        self.dsp_listener.clear_session(session_id)

    def get_icon_path(self) -> Path:
        exe = find_protools_exe()
        extracted = extract_protools_icon_local(exe, self.paths.cache_dir)
        if extracted is not None:
            return extracted
        return Path(__file__).resolve().parent / "static" / "assets" / "protools_icon.svg"

    def get_status(
        self,
        session_id: str | None = None,
        *,
        session_dir: Path | None = None,
    ) -> dict[str, Any]:
        exe = find_protools_exe()
        aax = self.get_aax_plugins()
        sid = str(session_id or "").strip()
        ctx = self._load_persisted_context(sid, session_dir) if sid else None
        dsp = self.dsp_listener.status(sid or None)
        return {
            "platform": sys.platform,
            "proToolsInstalled": exe is not None,
            "proToolsExePath": str(exe) if exe else None,
            "iconUrl": "/api/protools/icon",
            "aaxPluginCount": aax["count"],
            "aaxPluginDir": aax["pluginDir"],
            "aaxPlugins": aax["plugins"][:250],
            "sessionId": sid or None,
            "linkedPtxPath": ctx.get("linkedPtxPath") if ctx else None,
            "sessionInfo": ctx.get("sessionInfo") if ctx else None,
            "vocalTranscripts": ctx.get("vocalTranscripts") if ctx else {},
            "dsp": dsp,
        }

    def build_ai_context_block(
        self,
        session_id: str,
        *,
        session_dir: Path | None = None,
        max_chars: int = 3500,
    ) -> str:
        """Render a compact, session-isolated Pro Tools 2021 + AAX + DSP block for ANY LLM."""
        sid = str(session_id or "").strip()
        if not sid:
            return ""
        ctx = self._load_persisted_context(sid, session_dir)
        aax = self.get_aax_plugins()
        parts: list[str] = []

        si = ctx.get("sessionInfo")
        if isinstance(si, dict):
            tracks = si.get("tracks") or []
            t_names = ", ".join(str(t.get("name") or "") for t in tracks[:24] if t.get("name"))
            parts.append(
                f"PRO TOOLS 2021 SESSION: {si.get('sessionName') or 'Linked'} "
                f"({len(tracks)} tracks, {si.get('sampleRate', 48000)} Hz / {si.get('bitDepth', 24)}-bit)"
            )
            if t_names:
                parts.append(f"PT TRACKS: {t_names}")
            buses = si.get("routingBuses") or []
            if buses:
                parts.append("PT BUSES/ROUTING: " + ", ".join(str(b) for b in buses[:16]))
            markers = si.get("memoryLocations") or []
            if markers:
                m_str = ", ".join(f"{m.get('name')}@{m.get('timeSec', 0):.1f}s" for m in markers[:12])
                parts.append(f"PT MARKERS: {m_str}")
            active_plugs = si.get("detectedAaxPlugins") or []
            if active_plugs:
                p_str = ", ".join(f"{p.get('trackName')}:{p.get('pluginName')}" for p in active_plugs[:18])
                parts.append(f"ACTIVE PT PLUGINS: {p_str}")

        if aax.get("count", 0) > 0:
            sample_names = ", ".join(p["name"] for p in aax["plugins"][:25])
            parts.append(f"INSTALLED AAX PLUGINS ({aax['count']}): {sample_names}")

        transcripts = ctx.get("vocalTranscripts") or {}
        if transcripts:
            tx_bits = [
                f"{fname}: {str(info.get('transcript') or '')[:180]}"
                for fname, info in list(transcripts.items())[:6]
            ]
            parts.append("PT VOCAL TRANSCRIPTS: " + " | ".join(tx_bits))

        dsp_latest = self.dsp_listener.get_latest(sid)
        dsp_block = format_dsp_metrics_for_ai(dsp_latest)
        if dsp_block:
            parts.append(dsp_block)

        text = "\n".join(parts).strip()
        if len(text) > max_chars:
            text = text[:max_chars].rstrip() + "..."
        return text
