"""Local HTTP server for SongwriterAI bound strictly to 127.0.0.1."""

from __future__ import annotations

import json
import mimetypes
import os
import re
import signal
import subprocess
import sys
import uuid
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, quote, unquote, urlparse

from .config import (
    AppPaths,
    MAX_AUDIO_UPLOAD_BYTES,
    SERVER_HOST,
    SERVER_PORT,
    apply_process_cache_env,
)
from .daw_engine import (
    DawEngine,
    DawError,
    build_daw_ai_messages,
)
from .diagnostics import collect_diagnostics, format_text_report
from .foobar_engine import FoobarError, FoobarPlaybackEngine
from .llama_manager import LlamaError, LlamaServerManager, build_lyric_messages
from .project_store import ProjectError, ProjectStore
from .ptx_importer import parse_export_info_text, parse_ptx_binary
from .session_manager import (
    SessionFolderError,
    SessionFolderManager,
    build_lyrics_pdf_bytes,
)
from .ai_router import AiRouter
from .spellcheck import (
    build_spellcheck_messages,
    fast_fallback_spellcheck,
    parse_spellcheck_json,
)
from .live_dsp_listener import LiveDspListener
from .protools_bridge import ProToolsBridge, launch_or_focus_protools
from .voice_benchmark import run_cpu_thread_benchmark, verify_voice_manifest_checksums
from .voice_engine import OfflineVoiceEngine, refine_dictated_text, split_into_sentences
from .voice_library import VoiceLibraryManager


def build_source_review_text(root: Path) -> str:
    """Build a single plain-text source review excluding models, binaries, media, and secrets."""
    include_files: list[Path] = []
    excluded_dirs = {
        "models",
        "runtime",
        "env",
        "cache",
        "temp",
        "logs",
        "projects",
        "downloads",
        "assets",
        "__pycache__",
        ".git",
    }
    allowed_exts = {".py", ".bat", ".md", ".json", ".html", ".css", ".js", ".txt"}

    for p in sorted(root.rglob("*")):
        if not p.is_file():
            continue
        rel = p.relative_to(root)
        if any(part in excluded_dirs for part in rel.parts):
            continue
        if p.name == ".gitignore" or p.suffix.lower() in allowed_exts:
            include_files.append(rel)

    out: list[str] = [
        "SONGWRITERAI - PLAIN-TEXT SOURCE REVIEW EXPORT",
        "=" * 80,
        "Excludes models, executables, runtime archives, caches, logs, user projects, and media.",
        "",
        "FILE TREE:",
    ]
    for rel in include_files:
        out.append(f"  - {rel.as_posix()}")
    out.append("")

    for rel in include_files:
        out.append("=" * 80)
        out.append(f"FILE: {rel.as_posix()}")
        out.append("=" * 80)
        try:
            out.append((root / rel).read_text(encoding="utf-8"))
        except Exception as exc:
            out.append(f"[Unreadable file: {exc}]")
        out.append("")

    return "\n".join(out)


class SongwriterAppContext:
    def __init__(
        self,
        paths: AppPaths,
        llama_mgr: LlamaServerManager | None = None,
        foobar_engine: FoobarPlaybackEngine | None = None,
    ) -> None:
        self.paths = paths
        self.paths.ensure_managed_dirs()
        apply_process_cache_env(self.paths)
        self.sessions = SessionFolderManager(self.paths)
        self.store = ProjectStore(self.paths, session_manager=self.sessions)
        self.llama = llama_mgr or LlamaServerManager(self.paths)
        self.foobar = foobar_engine or FoobarPlaybackEngine(self.paths)
        self.daw = DawEngine(self.paths, session_manager=self.sessions)
        self.voice_library = VoiceLibraryManager(self.paths)
        self.voice_engine = OfflineVoiceEngine(self.paths, library=self.voice_library)
        self.ai_router = AiRouter(self.paths, self.sessions, self.llama, voice_engine=self.voice_engine)
        self.dsp_listener = LiveDspListener()

        def _transcribe_pt_vocal(fpath: Path, session_id: str) -> str | None:
            try:
                res = self.ai_router.transcribe_audio_file(
                    audio_path=str(fpath),
                    session_id=session_id,
                    save_to_session=False,
                )
                return str(res.get("text") or "").strip() or None
            except Exception:
                return None

        self.protools_bridge = ProToolsBridge(
            self.paths,
            dsp_listener=self.dsp_listener,
            transcribe_fn=_transcribe_pt_vocal,
        )

    def flush_active_on_shutdown(self) -> None:
        try:
            dash = self.sessions.get_dashboard_state()
            active = dash.get("activeSession")
            if not isinstance(active, dict):
                return
            sid = str(active.get("id") or "").strip()
            if not sid:
                return
            sdir = self.sessions.resolve_session_dir(sid)
            if not sdir or not sdir.is_dir():
                return
            proj = self.store.load_project(sid)
            daw_sess = self.daw.load_session(sid, project_store=self.store)
            self.sessions.flush_session_to_disk(sid, proj, daw_sess)
        except Exception:
            pass


def create_handler(ctx: SongwriterAppContext):
    class SongwriterHandler(BaseHTTPRequestHandler):
        server_version = "SongwriterAI/0.2"

        def log_message(self, fmt: str, *args: Any) -> None:
            log_file = ctx.paths.logs_dir / "app_server.log"
            try:
                with open(log_file, "a", encoding="utf-8") as fh:
                    fh.write(f"{self.address_string()} - {fmt % args}\n")
            except OSError:
                pass

        def _send_json(self, status: int, payload: Any) -> None:
            raw = json.dumps(payload).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Permissions-Policy", "microphone=*, display-capture=*, autoplay=*")
            self.end_headers()
            self.wfile.write(raw)

        def _read_json_body(self, max_bytes: int = 16 * 1024 * 1024) -> dict[str, Any]:
            length = int(self.headers.get("Content-Length") or "0")
            if length <= 0 or length > max_bytes:
                raise ProjectError("Invalid request body size.")
            raw = self.rfile.read(length)
            try:
                data = json.loads(raw.decode("utf-8"))
            except Exception as exc:
                raise ProjectError("Malformed JSON request body.") from exc
            if not isinstance(data, dict):
                raise ProjectError("JSON body must be an object.")
            return data

        def _serve_static(self, rel_path: str) -> None:
            clean = rel_path.lstrip("/") or "index.html"
            target = (ctx.paths.static_dir / clean).resolve()
            try:
                target.relative_to(ctx.paths.static_dir.resolve())
            except ValueError:
                self.send_error(HTTPStatus.FORBIDDEN)
                return

            if not target.is_file():
                self.send_error(HTTPStatus.NOT_FOUND)
                return

            ctype, _ = mimetypes.guess_type(str(target))
            data = target.read_bytes()
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", f"{ctype or 'application/octet-stream'}; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Permissions-Policy", "microphone=*, display-capture=*, autoplay=*")
            self.end_headers()
            self.wfile.write(data)

        def _serve_audio_with_range(self, file_path: Path) -> None:
            size = file_path.stat().st_size
            ctype, _ = mimetypes.guess_type(str(file_path))
            if not ctype:
                ext = file_path.suffix.lower()
                ctype = {
                    ".mp3": "audio/mpeg",
                    ".wav": "audio/wav",
                    ".m4a": "audio/mp4",
                    ".m4b": "audio/mp4",
                    ".m4r": "audio/mp4",
                    ".alac": "audio/mp4",
                    ".flac": "audio/flac",
                    ".ogg": "audio/ogg",
                    ".oga": "audio/ogg",
                    ".opus": "audio/opus",
                    ".aac": "audio/aac",
                    ".aiff": "audio/aiff",
                    ".aif": "audio/aiff",
                    ".webm": "audio/webm",
                    ".mka": "audio/x-matroska",
                    ".wma": "audio/x-ms-wma",
                    ".caf": "audio/x-caf",
                    ".amr": "audio/amr",
                    ".ac3": "audio/ac3",
                    ".mp2": "audio/mpeg",
                    ".mid": "audio/midi",
                    ".midi": "audio/midi",
                }.get(ext, "application/octet-stream")

            range_hdr = self.headers.get("Range")
            if range_hdr:
                match = re.match(r"bytes=(\d*)-(\d*)", range_hdr.strip())
                if match:
                    start_str, end_str = match.groups()
                    start = int(start_str) if start_str else 0
                    end = int(end_str) if end_str else size - 1
                    end = min(end, size - 1)
                    if start >= size or start > end:
                        self.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                        self.send_header("Content-Range", f"bytes */{size}")
                        self.end_headers()
                        return
                    chunk_len = end - start + 1
                    self.send_response(HTTPStatus.PARTIAL_CONTENT)
                    self.send_header("Content-Type", ctype)
                    self.send_header("Accept-Ranges", "bytes")
                    self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
                    self.send_header("Content-Length", str(chunk_len))
                    self.end_headers()
                    with open(file_path, "rb") as fh:
                        fh.seek(start)
                        remaining = chunk_len
                        while remaining > 0:
                            buf = fh.read(min(65536, remaining))
                            if not buf:
                                break
                            self.wfile.write(buf)
                            remaining -= len(buf)
                    return

            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", ctype)
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Content-Length", str(size))
            self.end_headers()
            with open(file_path, "rb") as fh:
                while True:
                    buf = fh.read(65536)
                    if not buf:
                        break
                    self.wfile.write(buf)

        def do_GET(self) -> None:
            parsed = urlparse(self.path)
            path = parsed.path

            if path == "/api/health":
                self._send_json(200, {"ok": True, "root": str(ctx.paths.root)})
                return

            if path == "/api/diagnostics":
                diag = collect_diagnostics(ctx.paths, ctx.llama, ctx.foobar)
                diag["text_report"] = format_text_report(diag)
                self._send_json(200, diag)
                return

            if path == "/api/playback/status":
                self._send_json(200, ctx.foobar.status())
                return

            if path == "/api/models":
                self._send_json(200, ctx.llama.list_models_info())
                return

            if path == "/api/source-review":
                text = build_source_review_text(ctx.paths.root)
                raw = text.encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "text/plain; charset=utf-8")
                self.send_header("Content-Disposition", 'attachment; filename="SongwriterAI-Source-Review.txt"')
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)
                return

            if path == "/api/projects":
                self._send_json(200, {"projects": ctx.store.list_projects()})
                return

            if path == "/api/sessions/dashboard":
                self._send_json(200, ctx.sessions.get_dashboard_state())
                return

            if path == "/api/sessions/pending-open":
                pending = ctx.sessions.consume_pending_open()
                if not pending:
                    self._send_json(200, {"ok": True, "hasPending": False})
                    return
                try:
                    opened = ctx.sessions.open_session_from_disk(pending)
                    proj = ctx.store.load_project(opened["sessionId"])
                    daw_sess = ctx.daw.load_session(opened["sessionId"], project_store=ctx.store)
                    self._send_json(200, {"ok": True, "hasPending": True, **opened, "project": proj, "dawSession": daw_sess})
                except (SessionFolderError, ProjectError, DawError) as exc:
                    self._send_json(400, {"ok": False, "hasPending": True, "error": str(exc)})
                return

            m_sess_ai_get = re.fullmatch(r"/api/sessions/([A-Za-z0-9_-]+)/ai-data", path)
            if m_sess_ai_get:
                self._send_json(200, ctx.sessions.load_ai_data(m_sess_ai_get.group(1)))
                return

            if path == "/api/lyricists":
                self._send_json(200, {"lyricists": ctx.store.list_lyricists()})
                return

            if path == "/api/lyricist-references":
                self._send_json(200, {"references": ctx.store.list_reference_items()})
                return

            if path == "/api/custom-buttons":
                self._send_json(200, {"buttons": ctx.store.list_custom_buttons()})
                return

            m_lyr_media = re.fullmatch(r"/api/lyricist-references/media/([^/]+)", path)
            if m_lyr_media:
                try:
                    fname = unquote(m_lyr_media.group(1))
                    media_path = ctx.store.resolve_lyricist_media_path(fname)
                    ctype, _ = mimetypes.guess_type(str(media_path))
                    if not ctype:
                        ext = media_path.suffix.lower()
                        ctype = {
                            ".jpg": "image/jpeg",
                            ".jpeg": "image/jpeg",
                            ".png": "image/png",
                            ".webp": "image/webp",
                            ".gif": "image/gif",
                            ".svg": "image/svg+xml",
                            ".bmp": "image/bmp",
                            ".avif": "image/avif",
                            ".ico": "image/x-icon",
                            ".tif": "image/tiff",
                            ".tiff": "image/tiff",
                        }.get(ext, "application/octet-stream")
                    size = media_path.stat().st_size
                    self.send_response(HTTPStatus.OK)
                    self.send_header("Content-Type", ctype)
                    self.send_header("Content-Length", str(size))
                    self.end_headers()
                    with open(media_path, "rb") as fh:
                        while True:
                            buf = fh.read(65536)
                            if not buf:
                                break
                            self.wfile.write(buf)
                except ProjectError as exc:
                    self._send_json(404, {"error": str(exc)})
                return

            m_proj = re.fullmatch(r"/api/projects/([A-Za-z0-9_-]+)", path)
            if m_proj:
                try:
                    self._send_json(200, ctx.store.load_project(m_proj.group(1)))
                except ProjectError as exc:
                    self._send_json(404, {"error": str(exc)})
                return

            m_audio = re.fullmatch(r"/api/projects/([A-Za-z0-9_-]+)/instrumental", path)
            if m_audio:
                try:
                    audio_path = ctx.store.resolve_instrumental_path(m_audio.group(1))
                    self._serve_audio_with_range(audio_path)
                except ProjectError as exc:
                    self._send_json(404, {"error": str(exc)})
                return

            m_ref_audio = re.fullmatch(r"/api/projects/([A-Za-z0-9_-]+)/references/([A-Za-z0-9_-]+)", path)
            if m_ref_audio:
                try:
                    ref_path = ctx.store.resolve_reference_path(m_ref_audio.group(1), m_ref_audio.group(2))
                    self._serve_audio_with_range(ref_path)
                except ProjectError as exc:
                    self._send_json(404, {"error": str(exc)})
                return

            m_img = re.fullmatch(r"/api/projects/([A-Za-z0-9_-]+)/image", path)
            if m_img:
                try:
                    img_path, stored_ctype = ctx.store.resolve_image_reference_path(m_img.group(1))
                    ctype, _ = mimetypes.guess_type(str(img_path))
                    if not ctype:
                        ext = img_path.suffix.lower()
                        ctype = {
                            ".jpg": "image/jpeg",
                            ".jpeg": "image/jpeg",
                            ".png": "image/png",
                            ".webp": "image/webp",
                            ".gif": "image/gif",
                            ".svg": "image/svg+xml",
                            ".bmp": "image/bmp",
                            ".avif": "image/avif",
                            ".ico": "image/x-icon",
                            ".tif": "image/tiff",
                            ".tiff": "image/tiff",
                        }.get(ext, stored_ctype or "application/octet-stream")
                    size = img_path.stat().st_size
                    self.send_response(HTTPStatus.OK)
                    self.send_header("Content-Type", ctype)
                    self.send_header("Content-Length", str(size))
                    self.end_headers()
                    with open(img_path, "rb") as fh:
                        while True:
                            buf = fh.read(65536)
                            if not buf:
                                break
                            self.wfile.write(buf)
                except ProjectError as exc:
                    self._send_json(404, {"error": str(exc)})
                return

            m_export = re.fullmatch(r"/api/projects/([A-Za-z0-9_-]+)/export", path)
            if m_export:
                try:
                    text = ctx.store.export_plain_text(m_export.group(1))
                    raw = text.encode("utf-8")
                    self.send_response(200)
                    self.send_header("Content-Type", "text/plain; charset=utf-8")
                    self.send_header("Content-Disposition", f'attachment; filename="{m_export.group(1)}.txt"')
                    self.send_header("Content-Length", str(len(raw)))
                    self.end_headers()
                    self.wfile.write(raw)
                except ProjectError as exc:
                    self._send_json(404, {"error": str(exc)})
                return

            # Isolated Studio DAW GET endpoints
            if path == "/api/daw/devices":
                self._send_json(200, ctx.daw.list_audio_devices())
                return

            if path == "/api/daw/midi-devices":
                self._send_json(200, ctx.daw.list_midi_ports())
                return

            if path == "/api/daw/plugins":
                plugs = ctx.daw.scan_plugins()
                plugs["plugins"] = list(plugs.get("builtinPlugins") or []) + list(plugs.get("vst3Plugins") or [])
                plugs["vst3Count"] = len(plugs.get("vst3Plugins") or [])
                self._send_json(200, plugs)
                return

            if path == "/api/daw/system-usage":
                qs = parse_qs(parsed.query)
                pid = (qs.get("projectId") or [None])[0]
                self._send_json(200, ctx.daw.get_system_usage(project_id=pid, project_store=ctx.store))
                return

            m_daw_sess = re.fullmatch(r"/api/daw/projects/([A-Za-z0-9_-]+)/session", path)
            if m_daw_sess:
                try:
                    self._send_json(200, ctx.daw.load_session(m_daw_sess.group(1), project_store=ctx.store))
                except DawError as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            m_daw_peaks = re.fullmatch(r"/api/daw/projects/([A-Za-z0-9_-]+)/peaks", path)
            if m_daw_peaks:
                try:
                    qs = parse_qs(parsed.query)
                    rel = (qs.get("fileRelPath") or [""])[0]
                    bins = int((qs.get("bins") or ["1200"])[0])
                    fpath = ctx.daw.resolve_clip_path(m_daw_peaks.group(1), rel, project_store=ctx.store)
                    self._send_json(200, ctx.daw.peak_cache.get_peaks(fpath, bins=bins))
                except (DawError, ProjectError, ValueError) as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            m_daw_sw = re.fullmatch(r"/api/daw/projects/([A-Za-z0-9_-]+)/sample-window", path)
            if m_daw_sw:
                try:
                    qs = parse_qs(parsed.query)
                    rel = (qs.get("fileRelPath") or [""])[0]
                    start_sec = float((qs.get("startSec") or ["0"])[0])
                    dur_sec = float((qs.get("durationSec") or ["0.05"])[0])
                    fpath = ctx.daw.resolve_clip_path(m_daw_sw.group(1), rel, project_store=ctx.store)
                    self._send_json(200, ctx.daw.peak_cache.get_sample_window(fpath, start_sec, dur_sec))
                except (DawError, ProjectError, ValueError) as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            m_daw_aud = re.fullmatch(r"/api/daw/projects/([A-Za-z0-9_-]+)/audio", path)
            if m_daw_aud:
                try:
                    qs = parse_qs(parsed.query)
                    rel = (qs.get("fileRelPath") or [""])[0]
                    fpath = ctx.daw.resolve_clip_path(m_daw_aud.group(1), rel, project_store=ctx.store)
                    self._serve_audio_with_range(fpath)
                except (DawError, ProjectError) as exc:
                    self._send_json(404, {"error": str(exc)})
                return

            m_daw_rec_st = re.fullmatch(r"/api/daw/projects/([A-Za-z0-9_-]+)/record/status", path)
            if m_daw_rec_st:
                self._send_json(200, ctx.daw.get_recorder(m_daw_rec_st.group(1)).status())
                return

            if path in ("/favicon.ico", "/assets/app_icon.ico"):
                ico_path = ctx.paths.assets_dir / "app_icon.ico"
                if ico_path.is_file():
                    data = ico_path.read_bytes()
                    self.send_response(HTTPStatus.OK)
                    self.send_header("Content-Type", "image/x-icon")
                    self.send_header("Content-Length", str(len(data)))
                    self.send_header("Cache-Control", "public, max-age=3600")
                    self.end_headers()
                    self.wfile.write(data)
                else:
                    self.send_error(HTTPStatus.NOT_FOUND)
                return

            if path == "/api/ai/slots":
                payload = ctx.ai_router.slots.discover_all_slots()
                payload["imageEngine"] = ctx.ai_router.get_image_engine_status()
                self._send_json(200, payload)
                return

            if path == "/api/ai/image/status":
                self._send_json(200, ctx.ai_router.get_image_engine_status())
                return

            if path == "/api/stt/status":
                self._send_json(200, ctx.ai_router.transcription_engine.get_status())
                return

            if path == "/api/audio-inputs":
                self._send_json(200, ctx.ai_router.audio_input_manager.refresh_devices())
                return

            if path == "/api/audio-inputs/meter":
                qs = parse_qs(parsed.query)
                try:
                    ms = int((qs.get("ms") or ["80"])[0])
                except ValueError:
                    ms = 80
                self._send_json(200, ctx.ai_router.audio_input_manager.get_input_meter(duration_ms=ms))
                return

            m_img_prog = re.fullmatch(r"/api/ai/image/progress/([A-Za-z0-9_-]+)", path)
            if m_img_prog:
                st = ctx.ai_router.get_image_job_status(m_img_prog.group(1))
                if st is None:
                    self._send_json(404, {"ok": False, "error": "Image job not found."})
                else:
                    self._send_json(200, {"ok": True, **st})
                return

            if path == "/api/voice/state":
                qs = parse_qs(parsed.query)
                sid = (qs.get("sessionId") or [""])[0].strip() or None
                sdir = self._resolve_voice_session_dir(ctx, sid)
                payload = ctx.voice_library.list_all_voices_payload(session_dir=sdir, session_id=sid)
                payload["modelStatus"] = ctx.voice_engine.get_model_status()
                self._send_json(200, payload)
                return

            m_sess_aud_list = re.fullmatch(r"/api/sessions/([A-Za-z0-9_-]+)/audio-candidates", path)
            if m_sess_aud_list:
                sid = m_sess_aud_list.group(1)
                sdir = self._resolve_voice_session_dir(ctx, sid)
                candidates: list[dict[str, Any]] = []
                allowed_exts = {".wav", ".mp3", ".flac", ".m4a"}
                if sdir and sdir.is_dir():
                    scan_dirs = [
                        ("Audio Files", sdir / "Audio Files"),
                        ("Audio References", sdir / "Audio References"),
                    ]
                    seen_rel: set[str] = set()
                    for label, folder in scan_dirs:
                        if not folder.is_dir():
                            continue
                        for f in sorted(folder.rglob("*"), key=lambda p: p.name.lower()):
                            if not f.is_file() or f.suffix.lower() not in allowed_exts:
                                continue
                            rel = f.relative_to(sdir).as_posix()
                            if rel in seen_rel:
                                continue
                            seen_rel.add(rel)
                            candidates.append({
                                "name": f.name,
                                "folder": label,
                                "relPath": rel,
                                "ext": f.suffix.lower().lstrip("."),
                                "bytes": f.stat().st_size,
                                "url": f"/api/sessions/{sid}/audio-file?rel={rel}",
                            })
                self._send_json(200, {"ok": True, "sessionId": sid, "candidates": candidates})
                return

            m_sess_aud_file = re.fullmatch(r"/api/sessions/([A-Za-z0-9_-]+)/audio-file", path)
            if m_sess_aud_file:
                sid = m_sess_aud_file.group(1)
                qs = parse_qs(parsed.query)
                rel = unquote((qs.get("rel") or [""])[0]).strip()
                if not rel or ".." in rel or rel.startswith(("/", "\\")):
                    self._send_json(400, {"ok": False, "error": "Invalid audio path."})
                    return
                sdir = self._resolve_voice_session_dir(ctx, sid)
                if not sdir or not sdir.is_dir():
                    self._send_json(404, {"ok": False, "error": "Session folder not found."})
                    return
                fpath = (sdir / rel).resolve()
                try:
                    fpath.relative_to(sdir.resolve())
                except ValueError:
                    self._send_json(400, {"ok": False, "error": "Path escapes session folder."})
                    return
                if not fpath.is_file() or fpath.suffix.lower() not in {".wav", ".mp3", ".flac", ".m4a"}:
                    self._send_json(404, {"ok": False, "error": "Audio file not found."})
                    return
                self._serve_audio_with_range(fpath)
                return

            m_voice_ref = re.fullmatch(r"/api/voice/custom/([A-Za-z0-9_-]+)/reference\.wav", path)
            if m_voice_ref:
                try:
                    qs = parse_qs(parsed.query)
                    sid = (qs.get("sessionId") or [""])[0].strip() or None
                    sdir = self._resolve_voice_session_dir(ctx, sid)
                    profile = ctx.voice_library.get_custom_voice(
                        m_voice_ref.group(1),
                        session_dir=sdir,
                        session_id=sid,
                    )
                    if not profile or not profile.get("referenceWavPath"):
                        self._send_json(404, {"error": "Custom voice reference WAV not found."})
                        return
                    wav_path = Path(profile["referenceWavPath"])
                    if not wav_path.is_file():
                        self._send_json(404, {"error": "Custom voice reference WAV missing on disk."})
                        return
                    self._serve_audio_with_range(wav_path)
                except ValueError as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            m_ai_ws = re.fullmatch(r"/api/ai/sessions/([A-Za-z0-9_-]+)/workspace", path)
            if m_ai_ws:
                self._send_json(200, ctx.ai_router.store.get_workspace_state(m_ai_ws.group(1)))
                return

            m_ai_search = re.fullmatch(r"/api/ai/sessions/([A-Za-z0-9_-]+)/search", path)
            if m_ai_search:
                qs = parse_qs(parsed.query)
                q = (qs.get("q") or [""])[0]
                self._send_json(200, {"results": ctx.ai_router.store.search_threads(m_ai_search.group(1), q)})
                return

            m_ai_ctx = re.fullmatch(r"/api/ai/sessions/([A-Za-z0-9_-]+)/context", path)
            if m_ai_ctx:
                try:
                    sid = m_ai_ctx.group(1)
                    data = ctx.ai_router.context_engine.load_context(sid)
                    self._send_json(200, {"ok": True, "sessionId": sid, "context": data})
                except ValueError as exc:
                    self._send_json(400, {"ok": False, "error": str(exc)})
                return

            m_ai_mem = re.fullmatch(r"/api/ai/sessions/([A-Za-z0-9_-]+)/memory", path)
            if m_ai_mem:
                try:
                    sid = m_ai_mem.group(1)
                    data = ctx.ai_router.context_engine.load_memory(sid)
                    self._send_json(200, {"ok": True, "sessionId": sid, "memory": data})
                except ValueError as exc:
                    self._send_json(400, {"ok": False, "error": str(exc)})
                return

            m_ai_file = re.fullmatch(r"/api/ai/sessions/([A-Za-z0-9_-]+)/(images|attachments)/([^/]+)", path)
            if m_ai_file:
                sid, bucket, raw_name = m_ai_file.group(1), m_ai_file.group(2), unquote(m_ai_file.group(3))
                if ".." in raw_name or "/" in raw_name or "\\" in raw_name:
                    self._send_json(400, {"error": "Invalid filename."})
                    return
                sdir = ctx.ai_router.store._session_dir(sid)
                base_dir = (sdir / "Images") if bucket == "images" else (sdir / "AI Data" / "attachments")
                fpath = (base_dir / raw_name).resolve()
                if fpath.parent != base_dir.resolve() or not fpath.is_file():
                    self._send_json(404, {"error": "File not found."})
                    return
                ctype, _ = mimetypes.guess_type(str(fpath))
                raw_bytes = fpath.read_bytes()
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", ctype or "application/octet-stream")
                self.send_header("Content-Length", str(len(raw_bytes)))
                self.end_headers()
                self.wfile.write(raw_bytes)
                return

            if path == "/api/protools/status":
                qs = parse_qs(parsed.query)
                sid = (qs.get("sessionId") or [""])[0].strip() or None
                sdir = self._resolve_voice_session_dir(ctx, sid)
                if sid and sdir and sdir.is_dir():
                    ctx.protools_bridge.register_session_watch(sid, sdir)
                self._send_json(200, ctx.protools_bridge.get_status(sid, session_dir=sdir))
                return

            if path == "/api/protools/icon":
                ico_path = ctx.protools_bridge.get_icon_path()
                if ico_path.is_file():
                    raw_ico = ico_path.read_bytes()
                    ctype = "image/png" if ico_path.suffix.lower() == ".png" else "image/svg+xml"
                    self.send_response(HTTPStatus.OK)
                    self.send_header("Content-Type", ctype)
                    self.send_header("Content-Length", str(len(raw_ico)))
                    self.send_header("Cache-Control", "public, max-age=3600")
                    self.end_headers()
                    self.wfile.write(raw_ico)
                    return
                self.send_error(HTTPStatus.NOT_FOUND)
                return

            if path == "/api/protools/dsp/devices":
                self._send_json(200, {"devices": ctx.dsp_listener.list_loopback_devices()})
                return

            if path == "/" or path in (
                "/index.html",
                "/styles.css",
                "/app.js",
                "/spellcheck.js",
                "/session_dashboard.js",
                "/ai_workspace.js",
                "/protools_companion.js",
                "/daw.css",
                "/daw.js",
                "/daw_shortcuts.js",
                "/assets/protools_logo.png",
                "/assets/magic_hat_logo.jpg",
                "/assets/magic_wand_icon.svg",
            ):
                self._serve_static("index.html" if path == "/" else path.lstrip("/"))
                return

            self.send_error(HTTPStatus.NOT_FOUND)

        def do_POST(self) -> None:
            parsed = urlparse(self.path)
            path = parsed.path

            if path == "/api/sessions/create":
                try:
                    body = self._read_json_body()
                    session_name = str(body.get("sessionName") or body.get("title") or "").strip()
                    if not session_name:
                        raise SessionFolderError("Please enter a Session Title.")
                    save_root = str(body.get("saveRoot") or "").strip() or ctx.sessions.get_last_save_root()
                    sample_rate = int(body.get("sampleRate") or 48000)
                    bit_depth = int(body.get("bitDepth") or 24)
                    session_id = f"sess_{uuid.uuid4().hex[:10]}"
                    entry = ctx.sessions.create_folder_session(
                        session_id,
                        session_name,
                        save_root,
                        sample_rate=sample_rate,
                        bit_depth=bit_depth,
                    )
                    proj = ctx.store.create_project(title=entry["sessionName"], project_id=session_id)
                    daw_sess = ctx.daw.default_session(session_id, instrumental_meta=None)
                    daw_sess["sessionName"] = entry["sessionName"]
                    daw_sess["sampleRate"] = entry["sampleRate"]
                    daw_sess["bitDepth"] = entry["bitDepth"]
                    daw_sess["bpm"] = 120.0
                    daw_sess = ctx.daw.save_session(session_id, daw_sess)
                    res = ctx.sessions.flush_session_to_disk(session_id, proj, daw_sess, create_backup=True)
                    self._send_json(201, {"ok": True, "entry": entry, "project": proj, "dawSession": daw_sess, **res})
                except (SessionFolderError, ProjectError, DawError, ValueError) as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            if path == "/api/sessions/blank":
                try:
                    body = self._read_json_body() if int(self.headers.get("Content-Length") or "0") > 0 else {}
                    sample_rate = int(body.get("sampleRate") or 48000)
                    bit_depth = int(body.get("bitDepth") or 24)
                    session_id = f"blank_{uuid.uuid4().hex[:10]}"
                    entry = ctx.sessions.register_blank_session(
                        session_id,
                        sample_rate=sample_rate,
                        bit_depth=bit_depth,
                    )
                    proj = ctx.store.create_project(title="", project_id=session_id)
                    daw_sess = ctx.daw.default_session(session_id, instrumental_meta=None)
                    daw_sess["sessionName"] = "Untitled (Unsaved)"
                    daw_sess["sampleRate"] = entry["sampleRate"]
                    daw_sess["bitDepth"] = entry["bitDepth"]
                    daw_sess["bpm"] = 120.0
                    daw_sess = ctx.daw.save_session(session_id, daw_sess)
                    self._send_json(201, {"ok": True, "entry": entry, "project": proj, "dawSession": daw_sess})
                except (SessionFolderError, ProjectError, DawError, ValueError) as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            if path == "/api/sessions/save":
                try:
                    body = self._read_json_body(max_bytes=32 * 1024 * 1024)
                    sid = str(body.get("sessionId") or "").strip()
                    if not sid:
                        raise SessionFolderError("sessionId is required.")
                    in_proj = body.get("project") if isinstance(body.get("project"), dict) else None
                    in_daw = body.get("dawSession") if isinstance(body.get("dawSession"), dict) else None
                    saved_proj = ctx.store.save_project(sid, in_proj) if in_proj is not None else ctx.store.load_project(sid)
                    saved_daw = ctx.daw.save_session(sid, in_daw) if in_daw is not None else ctx.daw.load_session(sid, project_store=ctx.store)
                    if ctx.sessions.is_unsaved_session(sid):
                        self._send_json(200, {
                            "ok": False,
                            "needsLocation": True,
                            "isUnsaved": True,
                            "lastSaveRoot": ctx.sessions.get_last_save_root(),
                            "project": saved_proj,
                            "dawSession": saved_daw,
                        })
                        return
                    res = ctx.sessions.flush_session_to_disk(sid, saved_proj, saved_daw, create_backup=True)
                    self._send_json(200, {**res, "project": saved_proj, "dawSession": saved_daw})
                except (SessionFolderError, ProjectError, DawError, ValueError) as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            if path == "/api/sessions/save-as":
                try:
                    body = self._read_json_body(max_bytes=32 * 1024 * 1024)
                    sid = str(body.get("sessionId") or "").strip()
                    if not sid:
                        raise SessionFolderError("sessionId is required.")
                    session_name = str(body.get("sessionName") or "").strip()
                    if not session_name:
                        raise SessionFolderError("Please enter a Session Title.")
                    save_root = str(body.get("saveRoot") or "").strip() or ctx.sessions.get_last_save_root()
                    in_proj = body.get("project") if isinstance(body.get("project"), dict) else None
                    in_daw = body.get("dawSession") if isinstance(body.get("dawSession"), dict) else None
                    cur_proj = ctx.store.save_project(sid, in_proj) if in_proj is not None else ctx.store.load_project(sid)
                    cur_daw = ctx.daw.save_session(sid, in_daw) if in_daw is not None else ctx.daw.load_session(sid, project_store=ctx.store)
                    res = ctx.sessions.migrate_or_save_as(
                        sid,
                        session_name,
                        save_root,
                        cur_proj,
                        cur_daw,
                        sample_rate=int(body["sampleRate"]) if body.get("sampleRate") else None,
                        bit_depth=int(body["bitDepth"]) if body.get("bitDepth") else None,
                    )
                    self._send_json(200, res)
                except (SessionFolderError, ProjectError, DawError, ValueError) as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            if path == "/api/sessions/open":
                try:
                    body = self._read_json_body()
                    target_path = str(body.get("path") or "").strip()
                    sid = str(body.get("sessionId") or "").strip()
                    if not target_path and sid:
                        entry = ctx.sessions.get_session_entry(sid)
                        if not entry:
                            raise SessionFolderError(f"Session '{sid}' not found in recent list.")
                        st = ctx.sessions.check_drive_status(entry.get("folderPath") or "", entry.get("aisongPath") or "")
                        if not st["connected"]:
                            raise SessionFolderError(st["status"])
                        target_path = str(entry.get("aisongPath") or entry.get("folderPath") or "")
                    opened = ctx.sessions.open_session_from_disk(target_path)
                    if body.get("queuePending"):
                        ctx.sessions.set_pending_open(opened["aisongPath"])
                    proj = ctx.store.load_project(opened["sessionId"])
                    daw_sess = ctx.daw.load_session(opened["sessionId"], project_store=ctx.store)
                    self._send_json(200, {"ok": True, **opened, "project": proj, "dawSession": daw_sess})
                except (SessionFolderError, ProjectError, DawError, ValueError) as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            if path == "/api/sessions/default-root":
                try:
                    body = self._read_json_body()
                    updated_root = ctx.sessions.set_last_save_root(str(body.get("saveRoot") or ""))
                    self._send_json(200, {"ok": True, "lastSaveRoot": updated_root})
                except (SessionFolderError, ProjectError, ValueError) as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            if path == "/api/sessions/browse-dialog":
                try:
                    body = self._read_json_body() if int(self.headers.get("Content-Length") or "0") > 0 else {}
                    mode = str(body.get("mode") or "folder").strip().lower()
                    initial_dir = str(body.get("initialDir") or ctx.sessions.get_last_save_root() or "").strip()
                    if os.name != "nt":
                        self._send_json(200, {"ok": False, "unsupportedPlatform": True, "lastSaveRoot": initial_dir})
                        return
                    init_esc = initial_dir.replace("'", "''")
                    if mode == "aisong":
                        ps_script = (
                            "Add-Type -AssemblyName System.Windows.Forms; "
                            "$d = New-Object System.Windows.Forms.OpenFileDialog; "
                            "$d.Filter = 'AI Songwriter Studio Session (*.aisong)|*.aisong|All Files (*.*)|*.*'; "
                            "$d.Title = 'Open AI Songwriter Studio Session (.aisong)'; "
                            + (f"if (Test-Path '{init_esc}') {{ $d.InitialDirectory = '{init_esc}' }}; " if init_esc else "")
                            + "if ($d.ShowDialog() -eq 'OK') { Write-Output $d.FileName }"
                        )
                    else:
                        ps_script = (
                            "Add-Type -AssemblyName System.Windows.Forms; "
                            "$d = New-Object System.Windows.Forms.FolderBrowserDialog; "
                            "$d.Description = 'Choose Save Location for AI Songwriter Studio Session'; "
                            "$d.ShowNewFolderButton = $true; "
                            + (f"if (Test-Path '{init_esc}') {{ $d.SelectedPath = '{init_esc}' }}; " if init_esc else "")
                            + "if ($d.ShowDialog() -eq 'OK') { Write-Output $d.SelectedPath }"
                        )
                    proc = subprocess.run(
                        ["powershell", "-NoProfile", "-STA", "-Command", ps_script],
                        capture_output=True,
                        text=True,
                        timeout=120,
                    )
                    chosen = (proc.stdout or "").strip()
                    if chosen:
                        self._send_json(200, {"ok": True, "path": chosen})
                    else:
                        self._send_json(200, {"ok": False, "cancelled": True})
                except Exception as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            if path == "/api/sessions/open-folder":
                try:
                    body = self._read_json_body()
                    sid = str(body.get("sessionId") or "").strip()
                    sdir = ctx.sessions.resolve_session_dir(sid) or (ctx.paths.projects_dir / sid)
                    if not sdir.is_dir():
                        raise SessionFolderError("Session folder does not exist yet on disk.")
                    if os.name == "nt":
                        os.startfile(str(sdir))  # type: ignore[attr-defined]
                    self._send_json(200, {"ok": True, "folderPath": str(sdir)})
                except (SessionFolderError, OSError, ProjectError) as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            if path == "/api/sessions/snapshot":
                try:
                    body = self._read_json_body()
                    sid = str(body.get("sessionId") or "").strip()
                    if not sid:
                        raise SessionFolderError("sessionId is required.")
                    proj = ctx.store.load_project(sid)
                    daw_sess = ctx.daw.load_session(sid, project_store=ctx.store)
                    res = ctx.sessions.flush_session_to_disk(sid, proj, daw_sess, create_backup=True)
                    self._send_json(200, res)
                except (SessionFolderError, ProjectError, DawError) as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            m_sess_pdf = re.fullmatch(r"/api/sessions/([A-Za-z0-9_-]+)/export-lyrics-pdf", path)
            if m_sess_pdf:
                try:
                    sid = m_sess_pdf.group(1)
                    body = self._read_json_body() if int(self.headers.get("Content-Length") or "0") > 0 else {}
                    proj = ctx.store.load_project(sid)
                    inst = proj.get("instrumental") or {}
                    title = str(body.get("title") or (proj.get("brief") or {}).get("title") or "Untitled Song")
                    sheets = body.get("sheets") if isinstance(body.get("sheets"), list) else (proj.get("sheets") or [])
                    bpm = body.get("bpm") or inst.get("manualBpm") or inst.get("estimatedBpm")
                    key = body.get("musicalKey") or inst.get("manualKey") or inst.get("estimatedKey")
                    pdf_bytes = build_lyrics_pdf_bytes(title, bpm, key, sheets)
                    safe_name = re.sub(r"[^A-Za-z0-9._ -]+", "_", title).strip() or sid
                    self.send_response(HTTPStatus.OK)
                    self.send_header("Content-Type", "application/pdf")
                    self.send_header("Content-Disposition", f'attachment; filename="{safe_name}_Lyrics.pdf"')
                    self.send_header("Content-Length", str(len(pdf_bytes)))
                    self.end_headers()
                    self.wfile.write(pdf_bytes)
                except (ProjectError, ValueError) as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            if path == "/api/projects":
                try:
                    body = self._read_json_body()
                    created = ctx.store.create_project(str(body.get("title") or ""))
                    self._send_json(201, created)
                except ProjectError as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            if path == "/api/lyricists":
                try:
                    body = self._read_json_body()
                    ref_list = body.get("referenceLyrics")
                    created = ctx.store.create_lyricist(
                        str(body.get("name") or ""),
                        str(body.get("sampleLyrics") or ""),
                        str(body.get("styleNotes") or ""),
                        personality=str(body.get("personality") or ""),
                        reference_lyrics=ref_list if isinstance(ref_list, list) else None,
                    )
                    self._send_json(201, created)
                except ProjectError as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            if path == "/api/lyricist-references":
                try:
                    body = self._read_json_body()
                    created = ctx.store.create_reference_item(body)
                    self._send_json(201, created)
                except ProjectError as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            if path == "/api/custom-buttons":
                try:
                    body = self._read_json_body()
                    created = ctx.store.create_custom_button(
                        str(body.get("label") or ""),
                        str(body.get("instruction") or ""),
                    )
                    self._send_json(201, created)
                except ProjectError as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            if path == "/api/lyricist-references/upload":
                try:
                    length = int(self.headers.get("Content-Length") or "0")
                    if length <= 0:
                        raise ProjectError("Empty upload body.")
                    if length > 50 * 1024 * 1024:
                        raise ProjectError("Reference file exceeds 50 MB limit.")
                    filename = unquote(self.headers.get("X-Filename") or "reference.txt")
                    file_ctype = self.headers.get("X-File-Type") or self.headers.get("Content-Type") or ""
                    raw_analysis = self.headers.get("X-Image-Analysis")
                    client_analysis = None
                    if raw_analysis:
                        try:
                            client_analysis = json.loads(unquote(raw_analysis))
                        except Exception:
                            client_analysis = None
                    raw = self.rfile.read(length)
                    created = ctx.store.ingest_uploaded_reference_file(
                        filename,
                        raw,
                        content_type=file_ctype,
                        client_analysis=client_analysis,
                    )
                    self._send_json(201, created)
                except ProjectError as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            m_upload = re.fullmatch(r"/api/projects/([A-Za-z0-9_-]+)/instrumental", path)
            if m_upload:
                try:
                    length = int(self.headers.get("Content-Length") or "0")
                    if length <= 0:
                        raise ProjectError("Empty upload body.")
                    if length > MAX_AUDIO_UPLOAD_BYTES:
                        raise ProjectError("Audio file exceeds the 200 MB limit.")
                    filename = unquote(self.headers.get("X-Filename") or "instrumental.wav")
                    audio_ctype = self.headers.get("X-Audio-Type") or self.headers.get("Content-Type") or ""
                    raw_analysis = self.headers.get("X-Instrumental-Analysis")
                    client_analysis = None
                    if raw_analysis:
                        try:
                            client_analysis = json.loads(unquote(raw_analysis))
                        except Exception:
                            client_analysis = None
                    raw = self.rfile.read(length)
                    updated = ctx.store.attach_instrumental(
                        m_upload.group(1),
                        filename,
                        raw,
                        content_type=audio_ctype,
                        client_analysis=client_analysis,
                    )
                    self._send_json(200, updated)
                except ProjectError as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            m_ref_upload = re.fullmatch(r"/api/projects/([A-Za-z0-9_-]+)/references", path)
            if m_ref_upload:
                try:
                    length = int(self.headers.get("Content-Length") or "0")
                    if length <= 0:
                        raise ProjectError("Empty upload body.")
                    if length > MAX_AUDIO_UPLOAD_BYTES:
                        raise ProjectError("Audio file exceeds the 200 MB limit.")
                    filename = unquote(self.headers.get("X-Filename") or "reference.wav")
                    audio_ctype = self.headers.get("X-Audio-Type") or self.headers.get("Content-Type") or ""
                    raw_analysis = self.headers.get("X-Reference-Analysis")
                    client_analysis = None
                    if raw_analysis:
                        try:
                            client_analysis = json.loads(unquote(raw_analysis))
                        except Exception:
                            client_analysis = None
                    raw = self.rfile.read(length)
                    updated = ctx.store.attach_audio_reference(
                        m_ref_upload.group(1),
                        filename,
                        raw,
                        content_type=audio_ctype,
                        client_analysis=client_analysis,
                    )
                    self._send_json(200, updated)
                except ProjectError as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            m_export_bundle = re.fullmatch(r"/api/projects/([A-Za-z0-9_-]+)/export-bundle", path)
            if m_export_bundle:
                try:
                    body = self._read_json_body(max_bytes=128 * 1024 * 1024)
                    fname, ctype, raw = ctx.store.build_export_bundle(m_export_bundle.group(1), body)
                    ascii_fallback = re.sub(r'[^A-Za-z0-9._ -]', '_', fname) or "export.zip"
                    utf8_quoted = quote(fname)
                    self.send_response(HTTPStatus.OK)
                    self.send_header("Content-Type", ctype)
                    self.send_header(
                        "Content-Disposition",
                        f"attachment; filename=\"{ascii_fallback}\"; filename*=UTF-8''{utf8_quoted}",
                    )
                    self.send_header("Content-Length", str(len(raw)))
                    self.end_headers()
                    self.wfile.write(raw)
                except ProjectError as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            m_img_upload = re.fullmatch(r"/api/projects/([A-Za-z0-9_-]+)/image", path)
            if m_img_upload:
                try:
                    length = int(self.headers.get("Content-Length") or "0")
                    if length <= 0:
                        raise ProjectError("Empty image upload body.")
                    filename = unquote(self.headers.get("X-Filename") or "artwork.png")
                    img_ctype = self.headers.get("X-Image-Type") or self.headers.get("Content-Type") or ""
                    raw_analysis = self.headers.get("X-Image-Analysis")
                    client_analysis = None
                    if raw_analysis:
                        try:
                            client_analysis = json.loads(unquote(raw_analysis))
                        except Exception:
                            client_analysis = None
                    updated = ctx.store.attach_image_reference_stream(
                        m_img_upload.group(1),
                        filename,
                        self.rfile,
                        length,
                        content_type=img_ctype,
                        client_analysis=client_analysis,
                    )
                    self._send_json(200, updated)
                except ProjectError as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            if path == "/api/lyrics/generate":
                try:
                    body = self._read_json_body()
                    num_alts = max(1, min(3, int(body.get("numAlternatives") or 1)))
                    audio_refs = body.get("audioReferences")
                    image_ref = body.get("imageReference")
                    inst_meta = body.get("instrumental")
                    active_lyricist_id = body.get("activeLyricistId")
                    active_lyricist_ids = body.get("activeLyricistIds")
                    lyricist_obj = body.get("lyricist") if isinstance(body.get("lyricist"), dict) else None
                    lyricists_list = [x for x in (body.get("lyricists") or []) if isinstance(x, dict)] if isinstance(body.get("lyricists"), list) else []
                    visible_sheets = [
                        s
                        for s in (body.get("visibleSheets") or [])
                        if isinstance(s, dict) and not s.get("minimized") and s.get("id")
                    ][:3]
                    active_sheet_id = str(body.get("activeSheetId") or (visible_sheets[0]["id"] if visible_sheets else "sheet-1")).strip()
                    if body.get("projectId"):
                        try:
                            proj_data = ctx.store.load_project(str(body["projectId"]))
                            stored_refs = proj_data.get("audioReferences") or []
                            if not audio_refs:
                                audio_refs = stored_refs
                            elif isinstance(audio_refs, list) and stored_refs:
                                stored_by_id = {
                                    str(r.get("id") or ""): r
                                    for r in stored_refs
                                    if isinstance(r, dict) and r.get("id")
                                }
                                merged_refs = []
                                for inc in audio_refs:
                                    if not isinstance(inc, dict):
                                        continue
                                    rid = str(inc.get("id") or "")
                                    st_ref = stored_by_id.get(rid)
                                    if st_ref:
                                        comb = dict(st_ref)
                                        if "lyricsText" in inc:
                                            comb["lyricsText"] = inc["lyricsText"]
                                        if "userLockedVibe" in inc:
                                            comb["userLockedVibe"] = bool(inc["userLockedVibe"])
                                        if isinstance(inc.get("analysis"), dict):
                                            st_an = dict(st_ref.get("analysis") or {})
                                            st_an.update(inc["analysis"])
                                            comb["analysis"] = st_an
                                        elif inc.get("vibeSummary"):
                                            st_an = dict(st_ref.get("analysis") or {})
                                            st_an["vibeSummary"] = inc["vibeSummary"]
                                            comb["analysis"] = st_an
                                        merged_refs.append(comb)
                                    else:
                                        merged_refs.append(inc)
                                audio_refs = merged_refs
                            stored_img = proj_data.get("imageReference")
                            if not image_ref:
                                image_ref = stored_img
                            elif isinstance(stored_img, dict) and isinstance(image_ref, dict):
                                merged_img = dict(stored_img)
                                if isinstance(image_ref.get("crop"), dict):
                                    merged_img["crop"] = image_ref["crop"]
                                if not stored_img.get("userLockedDescription") and isinstance(image_ref.get("analysis"), dict):
                                    merged_analysis = dict(stored_img.get("analysis") or {})
                                    if image_ref["analysis"].get("description"):
                                        merged_analysis["description"] = image_ref["analysis"]["description"]
                                    merged_img["analysis"] = merged_analysis
                                image_ref = merged_img
                            if "activeLyricistIds" not in body and "activeLyricistId" not in body:
                                active_lyricist_ids = proj_data.get("activeLyricistIds") or []
                                active_lyricist_id = proj_data.get("activeLyricistId")
                            if not isinstance(inst_meta, dict) or not inst_meta:
                                inst_meta = proj_data.get("instrumental") or {}
                            else:
                                stored_inst = proj_data.get("instrumental") or {}
                                merged_inst = dict(stored_inst)
                                merged_inst.update(inst_meta)
                                if stored_inst.get("userLockedVibe") and not inst_meta.get("userLockedVibe") and stored_inst.get("vibeSummary"):
                                    merged_inst["vibeSummary"] = stored_inst["vibeSummary"]
                                    merged_inst["userLockedVibe"] = True
                                inst_meta = merged_inst
                        except ProjectError:
                            audio_refs = audio_refs or []

                    candidate_ids: list[str] = []
                    if isinstance(active_lyricist_ids, list):
                        for lid in active_lyricist_ids:
                            s = str(lid or "").strip()
                            if s and s not in candidate_ids:
                                candidate_ids.append(s)
                    if active_lyricist_id:
                        s = str(active_lyricist_id).strip()
                        if s and s not in candidate_ids:
                            candidate_ids.append(s)

                    resolved_lyricists: list[dict[str, Any]] = []
                    for lid in candidate_ids:
                        stored_lyr = ctx.store.get_lyricist(lid)
                        if stored_lyr:
                            resolved_lyricists.append(stored_lyr)
                    if resolved_lyricists:
                        lyricist_obj = resolved_lyricists[0]
                    elif lyricists_list:
                        resolved_lyricists = lyricists_list
                        lyricist_obj = resolved_lyricists[0]

                    messages = build_lyric_messages(
                        mode=str(body.get("mode") or "continue"),
                        brief=body.get("brief") or {},
                        lyrics_text=str(body.get("lyricsText") or ""),
                        prior_context=str(body.get("priorContext") or ""),
                        selected_text=str(body.get("selectedText") or ""),
                        locked_lines=body.get("lockedLines") or [],
                        num_alternatives=num_alts,
                        section_name=str(body.get("sectionName") or "Verse"),
                        lines=body.get("lines") or None,
                        selected_indices=[int(i) for i in (body.get("selectedIndices") or [])],
                        user_instruction=str(body.get("instruction") or ""),
                        syllable_target=body.get("syllableTarget"),
                        emotional_intensity=str(body.get("emotionalIntensity") or "Medium"),
                        instrumental_meta=inst_meta or {},
                        audio_references=audio_refs or [],
                        image_reference=image_ref,
                        lyricist=lyricist_obj,
                        lyricists=resolved_lyricists,
                        button_label=str(body.get("buttonLabel") or ""),
                        button_instruction=str(body.get("buttonInstruction") or ""),
                        visible_sheets=visible_sheets,
                        active_sheet_id=active_sheet_id,
                    )
                    mode_str = str(body.get("mode") or "continue").lower().strip()
                    is_direct_mode = mode_str in ("prompt", "custom") or bool(body.get("directApply"))
                    max_tok = 1024 if mode_str in ("prompt", "custom") else (512 if is_direct_mode else (480 if num_alts > 1 else 260))
                    result = ctx.llama.chat_completion(
                        messages,
                        max_tokens=max_tok,
                        expected_alternatives=1 if is_direct_mode else num_alts,
                        direct_mode=is_direct_mode,
                        has_selection=bool(str(body.get("selectedText") or "").strip()),
                        lyrics_empty=not bool(str(body.get("lyricsText") or "").strip()),
                        action_mode=mode_str,
                        visible_sheets=visible_sheets,
                    )
                    self._send_json(200, result)
                except (ProjectError, LlamaError, ValueError) as exc:
                    self._send_json(503 if isinstance(exc, LlamaError) else 400, {"error": str(exc)})
                return

            if path == "/api/ai/rhymes":
                try:
                    body = self._read_json_body()
                    target_text = str(body.get("targetText") or "").strip()[:240]
                    if not target_text:
                        self._send_json(400, {"error": "targetText is required."})
                        return
                    raw_syl = body.get("targetSyllables")
                    target_syl = int(raw_syl) if raw_syl is not None and str(raw_syl).strip().isdigit() and int(raw_syl) > 0 else None
                    refresh_count = max(0, int(body.get("refreshCount") or 0))
                    exclude_list = [
                        str(x).strip()
                        for x in (body.get("excludeList") or [])
                        if str(x).strip()
                    ][-180:]
                    sctx = body.get("sessionContext") if isinstance(body.get("sessionContext"), dict) else {}
                    brief = sctx.get("brief") if isinstance(sctx.get("brief"), dict) else {}
                    inst = sctx.get("instrumental") if isinstance(sctx.get("instrumental"), dict) else {}
                    sheets = sctx.get("sheets") if isinstance(sctx.get("sheets"), list) else []
                    sheets_txt = "\n\n".join(
                        f"[Sheet {s.get('sheetNumber', idx + 1)}{' (ACTIVE)' if s.get('isActive') else ''}]\n{str(s.get('lyricsText') or '').strip()[:2000]}"
                        for idx, s in enumerate(sheets[:6])
                        if isinstance(s, dict)
                    )
                    exclude_note = (
                        "\nDO NOT REPEAT ANY OF THESE PREVIOUSLY SHOWN SUGGESTIONS:\n" + ", ".join(exclude_list)
                        if exclude_list
                        else ""
                    )
                    messages = [
                        {
                            "role": "system",
                            "content": (
                                "You are an elite songwriting rhyme engine inside AI Songwriter Studio. "
                                "Match exact ending vowel/consonant sounds AND exact syllable counts (including multi-word phrase rhymes and compound words) "
                                "in tight context with the open song session. "
                                "Return STRICT JSON ONLY: {\"targetSyllables\": <int>, \"suggestions\": [{\"text\": \"...\", \"syllables\": <int>, \"rhymeType\": \"exact-syllable|perfect|multi-syllable|phrase|slant\", \"whyItFits\": \"...\"}]}."
                            ),
                        },
                        {
                            "role": "user",
                            "content": (
                                f"TARGET TEXT: \"{target_text}\"\n"
                                f"Estimated syllables: {target_syl or 'compute'}\n"
                                f"Refresh batch #: {refresh_count + 1}\n"
                                f"Brief: title={brief.get('title','')}, subject={brief.get('subject','')}, perspective={brief.get('perspective','')}, emotion={brief.get('emotionalDirection','')}\n"
                                f"Instrumental: {inst.get('displayName','')} | BPM={inst.get('bpm','')} | Key={inst.get('musicalKey','')} | Vibe={inst.get('vibeSummary','')}\n"
                                f"Lyrics Sheets:\n{sheets_txt or '(empty)'}"
                                f"{exclude_note}\n"
                                "Return 12 to 16 assorted singable rhymes including exact syllable matches, single words, multi-word mosaic phrases, and slant rhymes."
                            ),
                        },
                    ]
                    raw_res = ctx.llama.chat_completion(messages, max_tokens=640, direct_mode=True)
                    raw_text = str(raw_res.get("text") or "").strip()
                    if not raw_text:
                        altrs = raw_res.get("suggestions") or []
                        raw_text = str(altrs[0] if altrs else "").strip()
                    json_start = raw_text.find("{")
                    json_end = raw_text.rfind("}")
                    if json_start == -1 or json_end <= json_start:
                        raise ValueError("Model did not return valid rhyme JSON.")
                    parsed = json.loads(raw_text[json_start : json_end + 1])
                    excl_low = {target_text.lower(), *(x.lower() for x in exclude_list)}
                    seen: set[str] = set()
                    suggestions = []
                    for item in (parsed.get("suggestions") or []):
                        if not isinstance(item, dict):
                            continue
                        txt = str(item.get("text") or "").strip()
                        if not txt or txt.lower() in excl_low or txt.lower() in seen:
                            continue
                        seen.add(txt.lower())
                        suggestions.append({
                            "text": txt,
                            "syllables": max(1, int(item.get("syllables") or 1)),
                            "rhymeType": str(item.get("rhymeType") or "perfect").strip(),
                            "whyItFits": str(item.get("whyItFits") or "").strip(),
                        })
                    self._send_json(200, {
                        "ok": True,
                        "targetText": target_text,
                        "targetSyllables": int(parsed.get("targetSyllables") or target_syl or 1),
                        "suggestions": suggestions[:18],
                        "refreshCount": refresh_count,
                    })
                except (ProjectError, LlamaError, ValueError, json.JSONDecodeError) as exc:
                    self._send_json(503 if isinstance(exc, LlamaError) else 400, {"error": str(exc)})
                return

            if path == "/api/models/select":
                try:
                    body = self._read_json_body()
                    info = ctx.llama.switch_model(str(body.get("filename") or ""))
                    self._send_json(200, info)
                except (ProjectError, ValueError) as exc:
                    self._send_json(400, {"error": str(exc)})
                except LlamaError as exc:
                    self._send_json(503, {"error": str(exc)})
                return

            if path == "/api/diagnostics/test-inference":
                try:
                    result = ctx.llama.run_self_test()
                    self._send_json(200, result)
                except LlamaError as exc:
                    self._send_json(503, {"error": str(exc)})
                return

            if path == "/api/playback/play":
                try:
                    body = self._read_json_body()
                    pid = str(body.get("projectId") or "").strip()
                    src_type = str(body.get("sourceType") or "instrumental").strip().lower()
                    if not pid:
                        raise ProjectError("projectId is required.")
                    if src_type == "instrumental":
                        audio_path = ctx.store.resolve_instrumental_path(pid)
                        source_key = "instrumental"
                    elif src_type == "reference":
                        ref_id = str(body.get("refId") or "").strip()
                        if not ref_id:
                            raise ProjectError("refId is required for reference playback.")
                        audio_path = ctx.store.resolve_reference_path(pid, ref_id)
                        source_key = f"ref:{ref_id}"
                    else:
                        raise ProjectError("Invalid sourceType; expected 'instrumental' or 'reference'.")
                    offset = max(0.0, float(body.get("offset") or 0.0))
                    vol_raw = body.get("volume")
                    volume = max(0.0, min(1.0, float(vol_raw if vol_raw is not None else 1.0)))
                    loop_on = bool(body.get("loop")) if src_type == "instrumental" else False
                    status = ctx.foobar.play_file(
                        pid,
                        source_key,
                        audio_path,
                        offset=offset,
                        volume=volume,
                        loop=loop_on,
                    )
                    self._send_json(200, status)
                except (ProjectError, ValueError) as exc:
                    self._send_json(400, {"error": str(exc)})
                except FoobarError as exc:
                    self._send_json(503, {"error": str(exc)})
                return

            if path == "/api/playback/pause":
                try:
                    self._send_json(200, ctx.foobar.pause())
                except FoobarError as exc:
                    self._send_json(503, {"error": str(exc)})
                return

            if path == "/api/playback/resume":
                try:
                    self._send_json(200, ctx.foobar.resume())
                except FoobarError as exc:
                    self._send_json(503, {"error": str(exc)})
                return

            if path == "/api/playback/stop":
                try:
                    self._send_json(200, ctx.foobar.stop())
                except FoobarError as exc:
                    self._send_json(503, {"error": str(exc)})
                return

            if path == "/api/playback/seek":
                try:
                    body = self._read_json_body()
                    pos = max(0.0, float(body.get("position") or 0.0))
                    self._send_json(200, ctx.foobar.seek(pos))
                except (ProjectError, ValueError) as exc:
                    self._send_json(400, {"error": str(exc)})
                except FoobarError as exc:
                    self._send_json(503, {"error": str(exc)})
                return

            if path == "/api/playback/volume":
                try:
                    body = self._read_json_body()
                    vol = max(0.0, min(1.0, float(body.get("volume") if body.get("volume") is not None else 1.0)))
                    self._send_json(200, ctx.foobar.set_volume(vol))
                except (ProjectError, ValueError) as exc:
                    self._send_json(400, {"error": str(exc)})
                except FoobarError as exc:
                    self._send_json(503, {"error": str(exc)})
                return

            if path == "/api/playback/loop":
                try:
                    body = self._read_json_body()
                    self._send_json(200, ctx.foobar.set_loop(bool(body.get("loop"))))
                except (ProjectError, ValueError) as exc:
                    self._send_json(400, {"error": str(exc)})
                except FoobarError as exc:
                    self._send_json(503, {"error": str(exc)})
                return

            if path == "/api/diagnostics/clean-temp":
                cleaned = 0
                for item in ctx.paths.temp_dir.iterdir():
                    try:
                        if item.is_file():
                            item.unlink()
                            cleaned += 1
                    except OSError:
                        pass
                self._send_json(200, {"cleaned_files": cleaned})
                return

            m_restore_undo = re.fullmatch(r"/api/projects/([A-Za-z0-9_-]+)/restore-undo-state", path)
            if m_restore_undo:
                try:
                    body = self._read_json_body(max_bytes=16 * 1024 * 1024)
                    pid = m_restore_undo.group(1)
                    try:
                        f_status = ctx.foobar.status()
                        active_key = str(f_status.get("activeSourceKey") or "")
                        if active_key == "instrumental" or active_key.startswith("ref:"):
                            ctx.foobar.stop()
                    except Exception:
                        pass
                    restored = ctx.store.restore_project_undo_state(pid, body)
                    self._send_json(200, restored)
                except ProjectError as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            # Isolated Studio DAW POST endpoints
            if path == "/api/daw/plugins":
                try:
                    body = self._read_json_body() if int(self.headers.get("Content-Length") or "0") > 0 else {}
                    extra_dirs = body.get("customDirs")
                    plugs = ctx.daw.scan_plugins(extra_dirs=extra_dirs if isinstance(extra_dirs, list) else None)
                    plugs["plugins"] = list(plugs.get("builtinPlugins") or []) + list(plugs.get("vst3Plugins") or [])
                    plugs["vst3Count"] = len(plugs.get("vst3Plugins") or [])
                    self._send_json(200, plugs)
                except (DawError, ProjectError) as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            m_daw_tracks = re.fullmatch(r"/api/daw/projects/([A-Za-z0-9_-]+)/tracks", path)
            if m_daw_tracks:
                try:
                    body = self._read_json_body()
                    saved = ctx.daw.add_tracks(
                        m_daw_tracks.group(1),
                        track_type=str(body.get("type") or body.get("trackType") or "audio"),
                        channel_format=str(body.get("channelFormat") or "mono"),
                        count=int(body.get("count") or 1),
                        base_name=body.get("namePrefix") or body.get("baseName"),
                        project_store=ctx.store,
                    )
                    self._send_json(201, {"session": saved})
                except (DawError, ProjectError, ValueError) as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            m_daw_clip_up = re.fullmatch(r"/api/daw/projects/([A-Za-z0-9_-]+)/clips/upload", path)
            if m_daw_clip_up:
                try:
                    qs = parse_qs(parsed.query)
                    length = int(self.headers.get("Content-Length") or "0")
                    if length <= 0:
                        raise DawError("Empty upload body.")
                    if length > MAX_AUDIO_UPLOAD_BYTES:
                        raise DawError("Audio file exceeds the 200 MB limit.")
                    filename = unquote(self.headers.get("X-Filename") or "clip.wav")
                    raw = self.rfile.read(length)
                    track_id = (qs.get("trackId") or [None])[0] or None
                    start_sec = float((qs.get("startSec") or ["0"])[0])
                    res = ctx.daw.upload_clip_audio(
                        m_daw_clip_up.group(1),
                        filename,
                        raw,
                        track_id=track_id,
                        start_sec=start_sec,
                        project_store=ctx.store,
                    )
                    self._send_json(200, res)
                except (DawError, ProjectError, ValueError) as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            m_daw_vst = re.fullmatch(r"/api/daw/projects/([A-Za-z0-9_-]+)/vst3/open", path)
            if m_daw_vst:
                try:
                    body = self._read_json_body()
                    res = ctx.daw.open_vst3_editor(
                        m_daw_vst.group(1),
                        str(body.get("trackId") or ""),
                        int(body.get("slotIndex") or 0),
                        str(body.get("pluginPath") or ""),
                        raw_state_b64=body.get("rawStateB64"),
                        project_store=ctx.store,
                    )
                    if res.get("ok"):
                        res["session"] = ctx.daw.load_session(m_daw_vst.group(1), project_store=ctx.store)
                    self._send_json(200 if res.get("ok") else 400, res)
                except (DawError, ProjectError, ValueError) as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            m_daw_rec_start = re.fullmatch(r"/api/daw/projects/([A-Za-z0-9_-]+)/record/start", path)
            if m_daw_rec_start:
                try:
                    body = self._read_json_body()
                    pid = m_daw_rec_start.group(1)
                    rec = ctx.daw.get_recorder(pid)
                    st = rec.start(
                        str(body.get("filename") or f"take_{pid}.wav"),
                        sample_rate=int(body.get("sampleRate") or 48000),
                        channels=int(body.get("channels") or 1),
                        bit_depth=int(body.get("bitDepth") or 24),
                        device_index=body.get("deviceIndex"),
                        buffer_size=int(body.get("bufferSize") or 256),
                        simulate_silent_if_no_device=bool(body.get("simulateSilentIfNoDevice")),
                    )
                    self._send_json(200, st)
                except (DawError, ProjectError, ValueError) as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            m_daw_rec_stop = re.fullmatch(r"/api/daw/projects/([A-Za-z0-9_-]+)/record/stop", path)
            if m_daw_rec_stop:
                try:
                    body = self._read_json_body() if int(self.headers.get("Content-Length") or "0") > 0 else {}
                    pid = m_daw_rec_stop.group(1)
                    rec = ctx.daw.get_recorder(pid)
                    discard = bool(body.get("discard"))
                    st = rec.stop(discard=discard)
                    out_payload: dict[str, Any] = {"status": st}
                    out_path_str = st.get("outputPath")
                    if not discard and out_path_str and Path(out_path_str).is_file():
                        out_bytes = Path(out_path_str).read_bytes()
                        attached = ctx.daw.upload_clip_audio(
                            pid,
                            Path(out_path_str).name,
                            out_bytes,
                            track_id=body.get("trackId"),
                            start_sec=float(body.get("startSec") or 0.0),
                            project_store=ctx.store,
                        )
                        out_payload["session"] = attached["session"]
                        out_payload["clip"] = attached["clip"]
                    self._send_json(200, out_payload)
                except (DawError, ProjectError, ValueError) as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            m_daw_rec_clear = re.fullmatch(r"/api/daw/projects/([A-Za-z0-9_-]+)/record/clear-clip", path)
            if m_daw_rec_clear:
                ctx.daw.get_recorder(m_daw_rec_clear.group(1)).clear_clip()
                self._send_json(200, ctx.daw.get_recorder(m_daw_rec_clear.group(1)).status())
                return

            m_daw_a2m = re.fullmatch(r"/api/daw/projects/([A-Za-z0-9_-]+)/audio-to-midi", path)
            if m_daw_a2m:
                try:
                    body = self._read_json_body()
                    res = ctx.daw.convert_audio_to_midi(
                        m_daw_a2m.group(1),
                        str(body.get("fileRelPath") or ""),
                        bpm=float(body.get("bpm") or 120.0),
                        min_freq_hz=float(body.get("minFreqHz") or 65.0),
                        max_freq_hz=float(body.get("maxFreqHz") or 1100.0),
                        rms_gate_db=float(body.get("rmsGateDb") or -38.0),
                        project_store=ctx.store,
                    )
                    self._send_json(200, res)
                except (DawError, ProjectError, ValueError) as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            m_daw_as = re.fullmatch(r"/api/daw/projects/([A-Za-z0-9_-]+)/audiosuite", path)
            if m_daw_as:
                try:
                    body = self._read_json_body()
                    res = ctx.daw.apply_audiosuite(
                        m_daw_as.group(1),
                        str(body.get("fileRelPath") or ""),
                        operation=str(body.get("operation") or "normalize"),
                        gain_db=float(body.get("gainDb") or 0.0),
                        target_peak_db=float(body.get("targetPeakDb") or -0.1),
                        semitones=float(body.get("semitones") or 0.0),
                        vst3_plugin_path=body.get("vst3PluginPath"),
                        raw_state_b64=body.get("rawStateB64"),
                        project_store=ctx.store,
                    )
                    self._send_json(200, res)
                except (DawError, ProjectError, ValueError) as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            m_daw_bounce = re.fullmatch(r"/api/daw/projects/([A-Za-z0-9_-]+)/bounce", path)
            if m_daw_bounce:
                try:
                    body = self._read_json_body()
                    res = ctx.daw.bounce_to_disk(
                        m_daw_bounce.group(1),
                        output_filename=str(body.get("filename") or "Bounce.wav"),
                        bit_depth=int(body.get("bitDepth") or 24),
                        sample_rate=int(body["sampleRate"]) if body.get("sampleRate") else None,
                        export_stems=bool(body.get("includeStems") or body.get("exportStems")),
                        dry_stems=bool(body.get("dryStems")),
                        project_store=ctx.store,
                    )
                    self._send_json(200, res)
                except (DawError, ProjectError, ValueError) as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            m_daw_imp_nat = re.fullmatch(r"/api/daw/projects/([A-Za-z0-9_-]+)/import-native", path)
            if m_daw_imp_nat:
                try:
                    body = self._read_json_body()
                    res = ctx.daw.import_native_session_items(
                        m_daw_imp_nat.group(1),
                        str(body.get("sourceProjectId") or ""),
                        selected_track_ids=body.get("selectedTrackIds"),
                        project_store=ctx.store,
                    )
                    self._send_json(200, res)
                except (DawError, ProjectError, ValueError) as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            m_daw_imp_ptx = re.fullmatch(r"/api/daw/projects/([A-Za-z0-9_-]+)/import-ptx", path)
            if m_daw_imp_ptx:
                try:
                    length = int(self.headers.get("Content-Length") or "0")
                    if length <= 0 or length > 50 * 1024 * 1024:
                        raise DawError("Invalid .ptx / session text file size.")
                    filename = unquote(self.headers.get("X-Filename") or "Session.ptx")
                    audio_dir_raw = unquote(self.headers.get("X-Audio-Files-Dir") or "").strip()
                    audio_dir = Path(audio_dir_raw) if audio_dir_raw and Path(audio_dir_raw).is_dir() else None
                    raw = self.rfile.read(length)
                    if filename.lower().endswith(".txt"):
                        parsed_ptx = parse_export_info_text(raw.decode("utf-8", errors="replace"), audio_files_dir=audio_dir)
                    else:
                        parsed_ptx = parse_ptx_binary(raw, filename=filename, audio_files_dir=audio_dir)
                    self._send_json(200, parsed_ptx)
                except (DawError, ProjectError, ValueError) as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            m_daw_ai = re.fullmatch(r"/api/daw/projects/([A-Za-z0-9_-]+)/ai-assist", path)
            if m_daw_ai:
                try:
                    body = self._read_json_body()
                    pid = m_daw_ai.group(1)
                    sess = ctx.daw.load_session(pid, project_store=ctx.store)
                    proj = ctx.store.load_project(pid)
                    inst = proj.get("instrumental") or {}
                    msgs = build_daw_ai_messages(
                        prompt=str(body.get("prompt") or ""),
                        session=sess,
                        lyrics_text=str(body.get("lyricsText") or proj.get("lyricsText") or ""),
                        song_title=str((proj.get("brief") or {}).get("title") or ""),
                        bpm=str(inst.get("manualBpm") or inst.get("estimatedBpm") or sess.get("bpm") or ""),
                        musical_key=str(inst.get("manualKey") or inst.get("estimatedKey") or ""),
                    )
                    res = ctx.llama.chat_completion(msgs, max_tokens=1024, expected_alternatives=1, direct_mode=False)
                    self._send_json(200, res)
                except (DawError, ProjectError, LlamaError, ValueError) as exc:
                    self._send_json(503 if isinstance(exc, LlamaError) else 400, {"error": str(exc)})
                return

            if path == "/api/spellcheck":
                try:
                    body = self._read_json_body()
                    text = str(body.get("text") or "")[:2400]
                    cursor_word = str(body.get("cursorWord") or "").strip()[:64]
                    context_before = str(body.get("contextBefore") or "")[-320:]
                    context_after = str(body.get("contextAfter") or "")[:320]
                    raw_words = body.get("wordsToCheck")
                    words_to_check = (
                        [str(w).strip() for w in raw_words if str(w).strip()][:24]
                        if isinstance(raw_words, list)
                        else []
                    )
                    cand_vocab = body.get("candidateVocab") if isinstance(body.get("candidateVocab"), list) else None
                    mode = str(body.get("mode") or ("suggest" if cursor_word else "check")).strip().lower()

                    result = fast_fallback_spellcheck(
                        cursor_word=cursor_word,
                        words_to_check=words_to_check,
                        candidate_vocab=cand_vocab,
                    )
                    should_query_ai = bool(
                        (mode == "suggest" and cursor_word)
                        or words_to_check
                        or result.get("misspelled")
                    )
                    if should_query_ai and ctx.llama.is_healthy():
                        try:
                            msgs = build_spellcheck_messages(
                                text=text,
                                cursor_word=cursor_word,
                                context_before=context_before,
                                context_after=context_after,
                                words_to_check=words_to_check,
                                mode=mode,
                            )
                            ai_res = ctx.llama.chat_completion(
                                msgs,
                                max_tokens=220,
                                temperature=0.15,
                                timeout=5.5,
                                expected_alternatives=1,
                                direct_mode=False,
                            )
                            parsed_ai = parse_spellcheck_json(ai_res.get("text") or "")
                            if parsed_ai:
                                ai_valid = [str(w).strip() for w in (parsed_ai.get("validWords") or []) if str(w).strip()]
                                ai_missed_raw = [m for m in (parsed_ai.get("misspelled") or []) if isinstance(m, dict) and m.get("word")]
                                ai_cursor_sugs = [str(w).strip() for w in (parsed_ai.get("cursorSuggestions") or []) if str(w).strip()]
                                ai_cursor_auto = parsed_ai.get("cursorAutoCorrect")
                                if not isinstance(ai_cursor_auto, str) or not ai_cursor_auto.strip():
                                    ai_cursor_auto = None
                                else:
                                    ai_cursor_auto = ai_cursor_auto.strip()

                                # Merge validWords
                                valid_seen = {w.lower() for w in result["validWords"]}
                                for w in ai_valid:
                                    if w.lower() not in valid_seen:
                                        valid_seen.add(w.lower())
                                        result["validWords"].append(w)

                                # Merge misspelled entries (AI takes priority on exact best match at index 0)
                                missed_by_key = {str(m["word"]).lower(): dict(m) for m in result["misspelled"]}
                                ai_valid_low = {w.lower() for w in ai_valid}
                                for k in list(missed_by_key.keys()):
                                    if k in ai_valid_low:
                                        missed_by_key.pop(k, None)
                                for item in ai_missed_raw:
                                    w_str = str(item.get("word") or "").strip()
                                    if not w_str:
                                        continue
                                    sugs = [str(s).strip() for s in (item.get("suggestions") or []) if str(s).strip()]
                                    prev_entry = missed_by_key.get(w_str.lower())
                                    merged_sugs: list[str] = []
                                    seen_s: set[str] = set()
                                    for s in [*sugs, *((prev_entry or {}).get("suggestions") or [])]:
                                        if s.lower() not in seen_s:
                                            seen_s.add(s.lower())
                                            merged_sugs.append(s)
                                    auto_val = item.get("autoCorrect")
                                    auto_clean = auto_val.strip() if isinstance(auto_val, str) and auto_val.strip() else (prev_entry or {}).get("autoCorrect")
                                    missed_by_key[w_str.lower()] = {
                                        "word": w_str,
                                        "autoCorrect": auto_clean,
                                        "suggestions": merged_sugs[:7],
                                    }
                                result["misspelled"] = list(missed_by_key.values())

                                # Merge cursorSuggestions with AI top pick always at index 0
                                if ai_cursor_sugs:
                                    merged_cursor: list[str] = []
                                    seen_c: set[str] = set()
                                    for s in [*ai_cursor_sugs, *(result.get("cursorSuggestions") or [])]:
                                        if s.lower() not in seen_c:
                                            seen_c.add(s.lower())
                                            merged_cursor.append(s)
                                    result["cursorSuggestions"] = merged_cursor[:7]
                                if ai_cursor_auto:
                                    result["cursorAutoCorrect"] = ai_cursor_auto
                                elif not result.get("cursorAutoCorrect") and ai_missed_raw and cursor_word:
                                    for item in ai_missed_raw:
                                        if str(item.get("word") or "").strip().lower() == cursor_word.lower():
                                            ac = item.get("autoCorrect")
                                            if isinstance(ac, str) and ac.strip():
                                                result["cursorAutoCorrect"] = ac.strip()
                                                break
                                result["source"] = "local-llm"
                                result["model"] = ai_res.get("model")
                        except Exception:
                            pass

                    self._send_json(200, result)
                except (ProjectError, ValueError) as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            if path == "/api/ai/slots/select":
                try:
                    body = self._read_json_body()
                    info = ctx.ai_router.slots.select_slot_model(
                        str(body.get("slot") or ""),
                        str(body.get("filename") or ""),
                    )
                    self._send_json(200, info)
                except (ProjectError, LlamaError, ValueError) as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            m_ai_threads = re.fullmatch(r"/api/ai/sessions/([A-Za-z0-9_-]+)/threads", path)
            if m_ai_threads:
                try:
                    sid = m_ai_threads.group(1)
                    body = self._read_json_body()
                    action = str(body.get("action") or "create").strip().lower()
                    if action == "create":
                        thr = ctx.ai_router.store.create_thread(sid, title=str(body.get("title") or "New chat"))
                        self._send_json(201, {"thread": thr, "workspace": ctx.ai_router.store.get_workspace_state(sid)})
                    elif action == "rename":
                        thr = ctx.ai_router.store.rename_thread(sid, str(body.get("threadId") or ""), str(body.get("title") or ""))
                        self._send_json(200, {"thread": thr, "workspace": ctx.ai_router.store.get_workspace_state(sid)})
                    elif action == "pin":
                        thr = ctx.ai_router.store.toggle_pin(sid, str(body.get("threadId") or ""), body.get("pinned"))
                        ws_state = ctx.ai_router.store.get_workspace_state(sid)
                        self._send_json(200, {"thread": thr, "workspace": ws_state, "pinned": ws_state["pinned"]})
                    elif action == "delete":
                        ws = ctx.ai_router.store.delete_thread(sid, str(body.get("threadId") or ""))
                        self._send_json(200, {"workspace": ws})
                    else:
                        raise ValueError(f"Unknown thread action '{action}'.")
                except (ProjectError, ValueError) as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            m_ai_use_ref = re.fullmatch(r"/api/ai/sessions/([A-Za-z0-9_-]+)/use-as-image-reference", path)
            if m_ai_use_ref:
                try:
                    sid = m_ai_use_ref.group(1)
                    body = self._read_json_body()
                    fname = Path(str(body.get("filename") or "")).name
                    if not fname:
                        raise ValueError("filename is required.")
                    sdir = ctx.ai_router.store._session_dir(sid)
                    img_path = (sdir / "Images" / fname).resolve()
                    if not img_path.is_file():
                        img_path = (sdir / "AI Data" / "attachments" / fname).resolve()
                    if not img_path.is_file():
                        raise ValueError(f"Image '{fname}' not found in session Images/ or attachments/.")
                    raw = img_path.read_bytes()
                    ctype, _ = mimetypes.guess_type(str(img_path))
                    updated = ctx.store.attach_image_reference(
                        sid,
                        fname,
                        raw,
                        content_type=ctype or "image/png",
                    )
                    self._send_json(200, {"ok": True, "project": updated})
                except (ProjectError, ValueError) as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            if path == "/api/ai/chat":
                try:
                    body = self._read_json_body(max_bytes=32 * 1024 * 1024)
                    sid = str(body.get("sessionId") or "").strip() or "default"
                    proj = body.get("project") if isinstance(body.get("project"), dict) else None
                    daw_sess = body.get("dawSession") if isinstance(body.get("dawSession"), dict) else None
                    if proj is None:
                        try:
                            proj = ctx.store.load_project(sid)
                        except ProjectError:
                            proj = {}
                    if daw_sess is None:
                        try:
                            daw_sess = ctx.daw.load_session(sid, project_store=ctx.store)
                        except Exception:
                            daw_sess = None
                    _vs = ctx.voice_library.get_settings()
                    _sdir = self._resolve_voice_session_dir(ctx, sid)
                    _pt_block = ctx.protools_bridge.build_ai_context_block(sid, session_dir=_sdir)
                    _user_msg = str(body.get("message") or "")
                    if _pt_block:
                        _user_msg_with_ctx = _user_msg
                        _mentions = list(body.get("mentions") if isinstance(body.get("mentions"), list) else [])
                        _mentions.append({
                            "type": "protools_live",
                            "label": "Pro Tools 2021 Live Context & DSP",
                            "contextText": _pt_block,
                        })
                    else:
                        _user_msg_with_ctx = _user_msg
                        _mentions = body.get("mentions") if isinstance(body.get("mentions"), list) else []
                    res = ctx.ai_router.handle_chat(
                        session_id=sid,
                        thread_id=body.get("threadId"),
                        user_message=_user_msg_with_ctx,
                        history=body.get("history") if isinstance(body.get("history"), list) else [],
                        project=proj,
                        daw_session=daw_sess,
                        mentions=_mentions,
                        attachments=body.get("attachments") if isinstance(body.get("attachments"), list) else [],
                        temporary_chat=bool(body.get("temporaryChat")),
                        voice_personality_title=body.get("voicePersonalityTitle")
                        or _vs.get("personalityTitle"),
                        voice_personality=body.get("voicePersonality")
                        or _vs.get("personalityInstructions"),
                        voice_id=body.get("voiceId") or _vs.get("voiceId"),
                        voice_call_mode=bool(body.get("voiceCallMode")),
                        paralinguistic_rate=(
                            body.get("paralinguisticRate")
                            if body.get("paralinguisticRate") is not None
                            else _vs.get("paralinguisticRate", 45)
                        ),
                        custom_paralinguistic_cues=(
                            body.get("customParalinguisticCues")
                            if body.get("customParalinguisticCues") is not None
                            else _vs.get("customParalinguisticCues", [])
                        ),
                        disabled_paralinguistic_cues=(
                            body.get("disabledParalinguisticCues")
                            if isinstance(body.get("disabledParalinguisticCues"), list)
                            else []
                        ),
                        deleted_paralinguistic_cues=(
                            body.get("deletedParalinguisticCues")
                            if isinstance(body.get("deletedParalinguisticCues"), list)
                            else _vs.get("deletedParalinguisticCues", [])
                        ),
                    )
                    self._send_json(200, res)
                except (ProjectError, ValueError) as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            if path == "/api/audio-inputs/select":
                try:
                    body = self._read_json_body()
                    res = ctx.ai_router.audio_input_manager.select_device(
                        body.get("deviceId"),
                        channel=body.get("channel"),
                        auto_mode=body.get("autoMode") if "autoMode" in body else None,
                    )
                    self._send_json(200, res)
                except ValueError as exc:
                    self._send_json(400, {"ok": False, "error": str(exc)})
                return

            if path == "/api/stt/select":
                try:
                    body = self._read_json_body()
                    selected = ctx.ai_router.transcription_engine.select_model(str(body.get("model") or ""))
                    self._send_json(200, {"ok": True, "activeModel": selected})
                except ValueError as exc:
                    self._send_json(400, {"ok": False, "error": str(exc)})
                return

            if path == "/api/stt/save-transcript":
                try:
                    body = self._read_json_body()
                    sid = str(body.get("sessionId") or "").strip()
                    base_name = str(body.get("filename") or "transcript").strip()
                    saved = ctx.ai_router.transcription_engine.save_transcript_files(
                        sid,
                        base_name,
                        plain_text=str(body.get("text") or ""),
                        lrc_text=str(body.get("lrc") or ""),
                        srt_text=str(body.get("srt") or ""),
                        formats=body.get("formats") if isinstance(body.get("formats"), list) else None,
                    )
                    self._send_json(200, {"ok": True, "savedFiles": saved})
                except (ProjectError, ValueError) as exc:
                    self._send_json(400, {"ok": False, "error": str(exc)})
                return

            m_ctx_sync = re.fullmatch(r"/api/ai/sessions/([A-Za-z0-9_-]+)/context/sync", path)
            if m_ctx_sync:
                try:
                    body = self._read_json_body(max_bytes=16 * 1024 * 1024)
                    sid = m_ctx_sync.group(1)
                    built = ctx.ai_router.context_engine.build_and_save_context(
                        sid,
                        project=body.get("project") if isinstance(body.get("project"), dict) else None,
                        daw_session=body.get("dawSession") if isinstance(body.get("dawSession"), dict) else None,
                        lyricists=body.get("lyricists") if isinstance(body.get("lyricists"), list) else None,
                        available_plugins=body.get("availablePlugins") if isinstance(body.get("availablePlugins"), list) else None,
                        studio_bots=body.get("studioBots") if isinstance(body.get("studioBots"), list) else None,
                        ai_threads=body.get("aiThreads") if isinstance(body.get("aiThreads"), list) else None,
                        ai_workspace_state=body.get("aiWorkspaceState") if isinstance(body.get("aiWorkspaceState"), dict) else None,
                    )
                    self._send_json(200, {"ok": True, "context": built})
                except (ProjectError, ValueError) as exc:
                    self._send_json(400, {"ok": False, "error": str(exc)})
                return

            if path == "/api/ai/stt" or path == "/api/stt/transcribe":
                try:
                    body = self._read_json_body(max_bytes=64 * 1024 * 1024)
                    import base64 as _b64
                    audio_b64 = str(body.get("audioBase64") or "").strip()
                    if not audio_b64:
                        raise ValueError("audioBase64 is required.")
                    raw = _b64.b64decode(audio_b64)
                    refine_flag = body.get("dictationRefinement")
                    if refine_flag is None:
                        refine_flag = bool(ctx.voice_library.get_settings().get("dictationRefinement", True))
                    sid = str(body.get("sessionId") or "").strip() or None
                    proj = body.get("project") if isinstance(body.get("project"), dict) else None
                    if proj is None and sid:
                        try:
                            proj = ctx.store.load_project(sid)
                        except Exception:
                            proj = None
                    res = ctx.ai_router.transcribe_audio_stt(
                        raw,
                        filename=str(body.get("filename") or "dictation.wav"),
                        dictation_refinement=bool(refine_flag),
                        project=proj,
                        lyricists=body.get("lyricists") if isinstance(body.get("lyricists"), list) else None,
                        extra_vocab=str(body.get("extraVocab") or ""),
                        initial_prompt=body.get("initialPrompt") if isinstance(body.get("initialPrompt"), str) else None,
                        language=body.get("language") if isinstance(body.get("language"), str) else None,
                        isolate_vocals=bool(body.get("isolateVocals", False)),
                        model_name=body.get("modelName") if isinstance(body.get("modelName"), str) else None,
                        session_id=sid,
                        save_to_session=bool(body.get("saveToSession", False)),
                        export_formats=body.get("exportFormats") if isinstance(body.get("exportFormats"), list) else None,
                    )
                    self._send_json(200, res)
                except (ProjectError, ValueError) as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            if path == "/api/ai/tts":
                try:
                    body = self._read_json_body()
                    sid = str(body.get("sessionId") or "").strip() or None
                    sdir = self._resolve_voice_session_dir(ctx, sid)
                    res = ctx.ai_router.synthesize_speech_tts(
                        str(body.get("text") or ""),
                        voice_id=body.get("voiceId"),
                        engine_preference=body.get("enginePreference"),
                        speed=body.get("speed"),
                        expressiveness=body.get("expressiveness"),
                        volume=body.get("volume"),
                        disabled_paralinguistic_cues=(
                            body.get("disabledParalinguisticCues")
                            if isinstance(body.get("disabledParalinguisticCues"), list)
                            else None
                        ),
                        deleted_paralinguistic_cues=(
                            body.get("deletedParalinguisticCues")
                            if isinstance(body.get("deletedParalinguisticCues"), list)
                            else None
                        ),
                        is_preview=bool(body.get("isPreview", False)),
                        session_dir=sdir,
                        session_id=sid,
                    )
                    self._send_json(200, res)
                except (ProjectError, ValueError) as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            if path == "/api/voice/settings":
                try:
                    body = self._read_json_body()
                    sid = str(body.get("sessionId") or "").strip() or None
                    sdir = self._resolve_voice_session_dir(ctx, sid)
                    ctx.voice_library.update_settings(body)
                    payload = ctx.voice_library.list_all_voices_payload(session_dir=sdir, session_id=sid)
                    payload["modelStatus"] = ctx.voice_engine.get_model_status()
                    self._send_json(200, payload)
                except (ProjectError, ValueError) as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            if path == "/api/voice/custom":
                try:
                    import base64 as _b64
                    ctype = (self.headers.get("Content-Type") or "").lower()
                    filename = "reference.wav"
                    scope = "global"
                    sid: str | None = None
                    preprocess = True
                    if "audio/" in ctype or "application/octet-stream" in ctype:
                        length = int(self.headers.get("Content-Length") or "0")
                        if length <= 0 or length > 64 * 1024 * 1024:
                            raise ValueError("Invalid audio upload size.")
                        wav_bytes = self.rfile.read(length)
                        vname = unquote(self.headers.get("X-Voice-Name") or "Custom Voice")
                        filename = unquote(self.headers.get("X-Filename") or filename)
                        scope = (self.headers.get("X-Voice-Scope") or "global").strip().lower()
                        sid = (self.headers.get("X-Session-Id") or "").strip() or None
                        perm = (self.headers.get("X-Permission-Confirmed") or "true").lower() != "false"
                        src_type = self.headers.get("X-Source-Type") or "imported"
                        spd = float(self.headers.get("X-Voice-Speed") or 1.25)
                        expr = float(self.headers.get("X-Voice-Expressiveness") or 0.8)
                        vol = float(self.headers.get("X-Voice-Volume") or 1.0)
                    else:
                        body = self._read_json_body(max_bytes=64 * 1024 * 1024)
                        raw_b64 = str(body.get("audioBase64") or body.get("wavBase64") or "").strip()
                        if "," in raw_b64:
                            raw_b64 = raw_b64.split(",", 1)[1]
                        if not raw_b64:
                            raise ValueError("audioBase64 (or wavBase64) recording is required.")
                        wav_bytes = _b64.b64decode(raw_b64)
                        vname = str(body.get("name") or "Custom Voice")
                        filename = str(body.get("filename") or filename)
                        scope = str(body.get("scope") or "global").strip().lower()
                        sid = str(body.get("sessionId") or "").strip() or None
                        preprocess = bool(body.get("preprocess", True))
                        perm = bool(body.get("permissionConfirmed", False))
                        src_type = str(body.get("sourceType") or "imported")
                        spd = float(body.get("speed") or 1.25)
                        expr = float(body.get("expressiveness") or 0.8)
                        vol = float(body.get("volume") or 1.0)

                    sdir = self._resolve_voice_session_dir(ctx, sid)
                    profile = ctx.voice_library.create_custom_voice(
                        name=vname,
                        wav_bytes=wav_bytes,
                        permission_confirmed=perm,
                        speed=spd,
                        expressiveness=expr,
                        volume=vol,
                        source_type=src_type,
                        filename=filename,
                        scope=scope,
                        session_dir=sdir,
                        session_id=sid,
                        preprocess=preprocess,
                    )
                    payload = ctx.voice_library.list_all_voices_payload(session_dir=sdir, session_id=sid)
                    payload["modelStatus"] = ctx.voice_engine.get_model_status()
                    self._send_json(201, {"ok": True, "voice": profile, "state": payload})
                except (ProjectError, ValueError, FileExistsError) as exc:
                    self._send_json(400, {"ok": False, "error": str(exc)})
                return

            m_voice_patch = re.fullmatch(r"/api/voice/custom/([A-Za-z0-9_-]+)", path)
            if m_voice_patch:
                try:
                    self._handle_update_custom_voice(ctx, m_voice_patch.group(1))
                except (ProjectError, ValueError, FileNotFoundError) as exc:
                    self._send_json(400, {"ok": False, "error": str(exc)})
                return

            if path == "/api/voice/synthesize":
                try:
                    import base64 as _b64
                    body = self._read_json_body()
                    text = str(body.get("text") or "")
                    sid = str(body.get("sessionId") or "").strip() or None
                    sdir = self._resolve_voice_session_dir(ctx, sid)
                    wav_bytes, metrics = ctx.voice_engine.synthesize_sentence(
                        text,
                        voice_id=body.get("voiceId"),
                        engine_preference=body.get("enginePreference"),
                        speed=body.get("speed"),
                        expressiveness=body.get("expressiveness"),
                        volume=body.get("volume"),
                        cpu_threads=body.get("cpuThreads"),
                        paralinguistic_rate=body.get("paralinguisticRate"),
                        custom_paralinguistic_cues=body.get("customParalinguisticCues"),
                        disabled_paralinguistic_cues=(
                            body.get("disabledParalinguisticCues")
                            if isinstance(body.get("disabledParalinguisticCues"), list)
                            else None
                        ),
                        deleted_paralinguistic_cues=(
                            body.get("deletedParalinguisticCues")
                            if isinstance(body.get("deletedParalinguisticCues"), list)
                            else None
                        ),
                        is_preview=bool(body.get("isPreview", False)),
                        session_dir=sdir,
                        session_id=sid,
                    )
                    self._send_json(
                        200,
                        {
                            "ok": True,
                            "mimeType": "audio/wav",
                            "audioBase64": _b64.b64encode(wav_bytes).decode("ascii"),
                            "metrics": metrics,
                        },
                    )
                except Exception as exc:
                    self._send_json(
                        200,
                        {
                            "ok": False,
                            "error": str(exc),
                            "modelStatus": ctx.voice_engine.get_model_status(),
                        },
                    )
                return

            if path == "/api/voice/stream-sentences":
                try:
                    import base64 as _b64
                    body = self._read_json_body()
                    text = str(body.get("text") or "")
                    sid = str(body.get("sessionId") or "").strip() or None
                    sdir = self._resolve_voice_session_dir(ctx, sid)
                    sentences = split_into_sentences(text)
                    if body.get("splitOnly"):
                        self._send_json(200, {"ok": True, "sentences": sentences})
                        return
                    if body.get("ndjson"):
                        self.send_response(HTTPStatus.OK)
                        self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
                        self.send_header("Cache-Control", "no-store")
                        self.end_headers()
                        for chunk in ctx.voice_engine.iter_sentence_audio_chunks(
                            text,
                            voice_id=body.get("voiceId"),
                            engine_preference=body.get("enginePreference"),
                            speed=body.get("speed"),
                            expressiveness=body.get("expressiveness"),
                            volume=body.get("volume"),
                            session_dir=sdir,
                            session_id=sid,
                        ):
                            line = json.dumps(
                                {
                                    "index": chunk["index"],
                                    "total": chunk["total"],
                                    "sentence": chunk["sentence"],
                                    "mimeType": "audio/wav",
                                    "audioBase64": _b64.b64encode(chunk["wavBytes"]).decode("ascii"),
                                    "meta": chunk["meta"],
                                }
                            ) + "\n"
                            self.wfile.write(line.encode("utf-8"))
                            self.wfile.flush()
                        return
                    self._send_json(200, {"ok": True, "sentences": sentences})
                except Exception as exc:
                    self._send_json(200, {"ok": False, "error": str(exc), "modelStatus": ctx.voice_engine.get_model_status()})
                return

            if path == "/api/voice/stop":
                try:
                    self._read_json_body()
                except Exception:
                    pass
                self._send_json(200, ctx.voice_engine.cancel_active_speech())
                return

            if path == "/api/voice/dictation-refine":
                try:
                    body = self._read_json_body()
                    raw = str(body.get("text") or "")
                    enabled = bool(body.get("enabled", True))
                    refined = refine_dictated_text(raw) if enabled else raw
                    self._send_json(200, {"ok": True, "rawText": raw, "refinedText": refined, "enabled": enabled})
                except (ProjectError, ValueError) as exc:
                    self._send_json(400, {"ok": False, "error": str(exc)})
                return

            if path == "/api/voice/benchmark":
                try:
                    body = self._read_json_body() if int(self.headers.get("Content-Length") or "0") > 0 else {}
                    checksums = verify_voice_manifest_checksums(ctx.paths)
                    res: dict[str, Any] = {"ok": True, "checksumVerification": checksums}
                    if body.get("runSweep"):
                        res["benchmark"] = run_cpu_thread_benchmark(ctx.paths)
                    self._send_json(200, res)
                except Exception as exc:
                    self._send_json(500, {"ok": False, "error": str(exc)})
                return

            m_img_cancel = re.fullmatch(r"/api/ai/image/cancel/([A-Za-z0-9_-]+)", path)
            if m_img_cancel:
                cancelled = ctx.ai_router.cancel_image_job(m_img_cancel.group(1))
                self._send_json(200, {"ok": True, "cancelled": cancelled})
                return

            if path == "/api/ai/image/upscale":
                try:
                    body = self._read_json_body(max_bytes=8 * 1024 * 1024)
                    sid = str(body.get("sessionId") or "").strip() or "default"
                    rel = str(body.get("relativePath") or "").strip()
                    res = ctx.ai_router.upscale_image_to_4k(
                        sid,
                        rel,
                        temporary_chat=bool(body.get("temporaryChat")),
                        job_id=body.get("jobId"),
                    )
                    self._send_json(200, res)
                except (ProjectError, ValueError) as exc:
                    self._send_json(400, {"ok": False, "error": str(exc)})
                return

            if path == "/api/ai/image":
                try:
                    body = self._read_json_body(max_bytes=150 * 1024 * 1024)
                    sid = str(body.get("sessionId") or "").strip() or "default"
                    res = ctx.ai_router.generate_or_edit_image(
                        sid,
                        str(body.get("prompt") or ""),
                        temporary_chat=bool(body.get("temporaryChat")),
                        source_image_path=body.get("sourceImagePath"),
                        reference_images=body.get("referenceImages") if isinstance(body.get("referenceImages"), list) else None,
                        model_slot=body.get("modelSlot") or body.get("model"),
                        preset=body.get("preset"),
                        aspect_ratio=str(body.get("aspectRatio") or "1:1"),
                        quality_4k=bool(body.get("quality4k")),
                        steps=body.get("steps"),
                        cfg_scale=body.get("cfgScale"),
                        job_id=body.get("jobId"),
                    )
                    self._send_json(200, res)
                except (ProjectError, ValueError) as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            if path == "/api/protools/launch":
                try:
                    body = self._read_json_body()
                    sid = str(body.get("sessionId") or "").strip() or None
                    sdir = self._resolve_voice_session_dir(ctx, sid)
                    ptx_raw = str(body.get("ptxPath") or "").strip()
                    ptx_path = Path(ptx_raw) if ptx_raw else None
                    if ptx_path is None and sdir and sdir.is_dir():
                        st = ctx.protools_bridge.get_status(sid, session_dir=sdir)
                        if st.get("linkedPtxPath"):
                            ptx_path = Path(str(st["linkedPtxPath"]))
                    res = launch_or_focus_protools(
                        ptx_path=ptx_path,
                        custom_exe_path=str(body.get("exePath") or "").strip() or None,
                    )
                    if sid and sdir and sdir.is_dir():
                        ctx.protools_bridge.register_session_watch(sid, sdir)
                    self._send_json(200, res)
                except (ProjectError, ValueError) as exc:
                    self._send_json(400, {"ok": False, "error": str(exc)})
                return

            if path == "/api/protools/scan-aax":
                res = ctx.protools_bridge.get_aax_plugins(force_rescan=True)
                self._send_json(200, {"ok": True, **res})
                return

            if path == "/api/protools/import-session-info":
                try:
                    body = self._read_json_body(max_bytes=12 * 1024 * 1024)
                    sid = str(body.get("sessionId") or "").strip() or "default"
                    sdir = self._resolve_voice_session_dir(ctx, sid)
                    txt = str(body.get("text") or "")
                    if not txt.strip():
                        raise ValueError("SessionInfo.txt content is required.")
                    audio_dir = (sdir / "Audio Files") if (sdir and (sdir / "Audio Files").is_dir()) else None
                    parsed = ctx.protools_bridge.ingest_session_info_text(
                        sid, txt, session_dir=sdir, audio_files_dir=audio_dir
                    )
                    self._send_json(200, {"ok": True, "sessionInfo": parsed})
                except (ProjectError, ValueError) as exc:
                    self._send_json(400, {"ok": False, "error": str(exc)})
                return

            if path == "/api/protools/dsp/start":
                try:
                    body = self._read_json_body()
                    sid = str(body.get("sessionId") or "").strip() or "default"
                    src = str(body.get("source") or "wasapi_loopback").strip()
                    dev = str(body.get("deviceName") or "").strip() or None
                    self._send_json(200, {"ok": True, **ctx.dsp_listener.start(sid, source=src, device_name=dev)})
                except (ProjectError, ValueError) as exc:
                    self._send_json(400, {"ok": False, "error": str(exc)})
                return

            if path == "/api/protools/dsp/stop":
                self._send_json(200, {"ok": True, **ctx.dsp_listener.stop()})
                return

            if path == "/api/protools/dsp/analyze":
                try:
                    body = self._read_json_body(max_bytes=16 * 1024 * 1024)
                    sid = str(body.get("sessionId") or "").strip() or "default"
                    samples = body.get("samples") or []
                    sr = int(body.get("sampleRate") or 48000)
                    src = str(body.get("source") or "wasapi_loopback")
                    snap = ctx.dsp_listener.ingest_stereo_samples(sid, samples, sample_rate=sr, source=src)
                    self._send_json(200, {"ok": True, "snapshot": snap})
                except (ProjectError, ValueError) as exc:
                    self._send_json(400, {"ok": False, "error": str(exc)})
                return

            if path == "/api/protools/companion-state":
                try:
                    body = self._read_json_body()
                    sid = str(body.get("sessionId") or "").strip()
                    if not sid:
                        raise ValueError("sessionId is required.")
                    ai_data = ctx.sessions.load_ai_data(sid)
                    ai_data["proToolsCompanion"] = body.get("state") if isinstance(body.get("state"), dict) else {}
                    ctx.sessions.save_ai_data(sid, ai_data)
                    self._send_json(200, {"ok": True, "state": ai_data["proToolsCompanion"]})
                except (ProjectError, ValueError) as exc:
                    self._send_json(400, {"ok": False, "error": str(exc)})
                return

            self.send_error(HTTPStatus.NOT_FOUND)

        @staticmethod
        def _resolve_voice_session_dir(app_ctx: SongwriterAppContext, session_id: str | None) -> Path | None:
            sid = str(session_id or "").strip()
            if not sid:
                return None
            try:
                if hasattr(app_ctx.sessions, "get_session_dir"):
                    sdir = app_ctx.sessions.get_session_dir(sid)
                    if sdir:
                        return Path(sdir)
            except Exception:
                pass
            try:
                return app_ctx.ai_router.store._session_dir(sid)
            except Exception:
                return None

        def _handle_update_custom_voice(self, app_ctx: SongwriterAppContext, voice_id: str) -> None:
            import base64 as _b64

            body = self._read_json_body(max_bytes=64 * 1024 * 1024)
            sid = str(body.get("sessionId") or "").strip() or None
            sdir = self._resolve_voice_session_dir(app_ctx, sid)
            updated = None
            raw_audio_b64 = body.get("audioBase64") or body.get("wavBase64")
            if raw_audio_b64:
                raw_b64 = str(raw_audio_b64 or "").strip()
                if "," in raw_b64:
                    raw_b64 = raw_b64.split(",", 1)[1]
                wav_bytes = _b64.b64decode(raw_b64)
                updated = app_ctx.voice_library.replace_custom_voice_recording(
                    voice_id,
                    wav_bytes=wav_bytes,
                    permission_confirmed=bool(body.get("permissionConfirmed", True)),
                    source_type=str(body.get("sourceType") or "imported"),
                    filename=str(body.get("filename") or "reference.wav"),
                    preprocess=bool(body.get("preprocess", True)),
                    session_dir=sdir,
                    session_id=sid,
                )
            if isinstance(body.get("name"), str) and body.get("name").strip():
                updated = app_ctx.voice_library.rename_custom_voice(
                    voice_id,
                    body["name"],
                    session_dir=sdir,
                    session_id=sid,
                )
            if any(k in body for k in ("speed", "expressiveness", "volume")):
                updated = app_ctx.voice_library.update_custom_voice_settings(
                    voice_id,
                    speed=body.get("speed"),
                    expressiveness=body.get("expressiveness"),
                    volume=body.get("volume"),
                    session_dir=sdir,
                    session_id=sid,
                )
            if updated is None:
                updated = app_ctx.voice_library.get_custom_voice(
                    voice_id,
                    session_dir=sdir,
                    session_id=sid,
                )
                if updated is None:
                    raise FileNotFoundError(f"Custom voice '{voice_id}' not found.")
            payload = app_ctx.voice_library.list_all_voices_payload(session_dir=sdir, session_id=sid)
            payload["modelStatus"] = app_ctx.voice_engine.get_model_status()
            self._send_json(200, {"ok": True, "voice": updated, "state": payload})

        def do_PATCH(self) -> None:
            parsed = urlparse(self.path)
            m_voice_patch = re.fullmatch(r"/api/voice/custom/([A-Za-z0-9_-]+)", parsed.path)
            if m_voice_patch:
                try:
                    self._handle_update_custom_voice(ctx, m_voice_patch.group(1))
                except (ProjectError, ValueError, FileNotFoundError) as exc:
                    self._send_json(400, {"ok": False, "error": str(exc)})
                return
            self.send_error(HTTPStatus.NOT_FOUND)

        def do_PUT(self) -> None:
            parsed = urlparse(self.path)
            m_daw_sess_put = re.fullmatch(r"/api/daw/projects/([A-Za-z0-9_-]+)/session", parsed.path)
            if m_daw_sess_put:
                try:
                    body = self._read_json_body()
                    saved = ctx.daw.save_session(m_daw_sess_put.group(1), body)
                    self._send_json(200, saved)
                except (DawError, ProjectError, ValueError) as exc:
                    self._send_json(400, {"error": str(exc)})
                return
            m_proj = re.fullmatch(r"/api/projects/([A-Za-z0-9_-]+)", parsed.path)
            if m_proj:
                try:
                    body = self._read_json_body()
                    saved = ctx.store.save_project(m_proj.group(1), body)
                    self._send_json(200, saved)
                except ProjectError as exc:
                    self._send_json(400, {"error": str(exc)})
                return
            m_inst_put = re.fullmatch(r"/api/projects/([A-Za-z0-9_-]+)/instrumental", parsed.path)
            if m_inst_put:
                try:
                    body = self._read_json_body()
                    updated = ctx.store.update_instrumental_metadata(m_inst_put.group(1), body)
                    self._send_json(200, updated)
                except ProjectError as exc:
                    self._send_json(400, {"error": str(exc)})
                return
            m_img_put = re.fullmatch(r"/api/projects/([A-Za-z0-9_-]+)/image", parsed.path)
            if m_img_put:
                try:
                    body = self._read_json_body()
                    updated = ctx.store.update_image_reference_metadata(m_img_put.group(1), body)
                    self._send_json(200, updated)
                except ProjectError as exc:
                    self._send_json(400, {"error": str(exc)})
                return
            m_ref_audio_put = re.fullmatch(r"/api/projects/([A-Za-z0-9_-]+)/references/([A-Za-z0-9_-]+)/audio", parsed.path)
            if m_ref_audio_put:
                try:
                    length = int(self.headers.get("Content-Length") or "0")
                    if length <= 0:
                        raise ProjectError("Empty upload body.")
                    if length > MAX_AUDIO_UPLOAD_BYTES:
                        raise ProjectError("Audio file exceeds the 200 MB limit.")
                    filename = unquote(self.headers.get("X-Filename") or "edited_reference.wav")
                    audio_ctype = self.headers.get("X-Audio-Type") or self.headers.get("Content-Type") or ""
                    raw_analysis = self.headers.get("X-Reference-Analysis")
                    client_analysis = None
                    if raw_analysis:
                        try:
                            client_analysis = json.loads(unquote(raw_analysis))
                        except Exception:
                            client_analysis = None
                    raw = self.rfile.read(length)
                    updated = ctx.store.replace_audio_reference_audio(
                        m_ref_audio_put.group(1),
                        m_ref_audio_put.group(2),
                        filename,
                        raw,
                        content_type=audio_ctype,
                        client_analysis=client_analysis,
                    )
                    self._send_json(200, updated)
                except ProjectError as exc:
                    self._send_json(400, {"error": str(exc)})
                return
            m_ref_put = re.fullmatch(r"/api/projects/([A-Za-z0-9_-]+)/references/([A-Za-z0-9_-]+)", parsed.path)
            if m_ref_put:
                try:
                    body = self._read_json_body()
                    updated = ctx.store.update_audio_reference_metadata(
                        m_ref_put.group(1),
                        m_ref_put.group(2),
                        body,
                    )
                    self._send_json(200, updated)
                except ProjectError as exc:
                    self._send_json(400, {"error": str(exc)})
                return
            if parsed.path == "/api/lyricists/sync":
                try:
                    body = self._read_json_body(max_bytes=8 * 1024 * 1024)
                    lyricists = body.get("lyricists") if isinstance(body.get("lyricists"), list) else []
                    synced = ctx.store.replace_lyricists(lyricists)
                    self._send_json(200, {"lyricists": synced})
                except ProjectError as exc:
                    self._send_json(400, {"error": str(exc)})
                return
            m_lyr = re.fullmatch(r"/api/lyricists/([A-Za-z0-9_-]+)", parsed.path)
            if m_lyr:
                try:
                    body = self._read_json_body()
                    ref_list = body.get("referenceLyrics")
                    updated = ctx.store.update_lyricist(
                        m_lyr.group(1),
                        str(body.get("name") or ""),
                        str(body.get("sampleLyrics") or ""),
                        str(body.get("styleNotes") or ""),
                        personality=str(body.get("personality") or ""),
                        reference_lyrics=ref_list if isinstance(ref_list, list) else None,
                    )
                    self._send_json(200, updated)
                except ProjectError as exc:
                    self._send_json(400, {"error": str(exc)})
                return
            m_lref_put = re.fullmatch(r"/api/lyricist-references/([A-Za-z0-9_-]+)", parsed.path)
            if m_lref_put:
                try:
                    body = self._read_json_body()
                    updated = ctx.store.update_reference_item(m_lref_put.group(1), body)
                    self._send_json(200, updated)
                except ProjectError as exc:
                    self._send_json(400, {"error": str(exc)})
                return
            if parsed.path == "/api/custom-buttons/sync":
                try:
                    body = self._read_json_body(max_bytes=4 * 1024 * 1024)
                    buttons = body.get("buttons") if isinstance(body.get("buttons"), list) else []
                    ctx.store.replace_custom_buttons(buttons)
                    self._send_json(200, {"buttons": ctx.store.list_custom_buttons()})
                except ProjectError as exc:
                    self._send_json(400, {"error": str(exc)})
                return
            m_cbtn_put = re.fullmatch(r"/api/custom-buttons/([A-Za-z0-9_-]+)", parsed.path)
            if m_cbtn_put:
                try:
                    body = self._read_json_body()
                    updated = ctx.store.update_custom_button(
                        m_cbtn_put.group(1),
                        str(body.get("label") or ""),
                        str(body.get("instruction") or ""),
                        edited=bool(body["edited"]) if "edited" in body else None,
                        history=body.get("history") if isinstance(body.get("history"), list) else None,
                        initial_label=str(body["initialLabel"]) if isinstance(body.get("initialLabel"), str) else None,
                        initial_instruction=str(body["initialInstruction"]) if isinstance(body.get("initialInstruction"), str) else None,
                    )
                    self._send_json(200, {"button": updated, "buttons": ctx.store.list_custom_buttons()})
                except ProjectError as exc:
                    self._send_json(400, {"error": str(exc)})
                return
            m_sess_ai_put = re.fullmatch(r"/api/sessions/([A-Za-z0-9_-]+)/ai-data", parsed.path)
            if m_sess_ai_put:
                try:
                    body = self._read_json_body()
                    saved = ctx.sessions.save_ai_data(m_sess_ai_put.group(1), body)
                    self._send_json(200, saved)
                except (ProjectError, ValueError) as exc:
                    self._send_json(400, {"error": str(exc)})
                return
            self.send_error(HTTPStatus.NOT_FOUND)

        def do_DELETE(self) -> None:
            parsed = urlparse(self.path)
            m_audio = re.fullmatch(r"/api/projects/([A-Za-z0-9_-]+)/instrumental", parsed.path)
            if m_audio:
                try:
                    if ctx.foobar.status().get("activeSourceKey") == "instrumental":
                        try:
                            ctx.foobar.stop()
                        except Exception:
                            pass
                    updated = ctx.store.remove_instrumental(m_audio.group(1))
                    self._send_json(200, updated)
                except ProjectError as exc:
                    self._send_json(400, {"error": str(exc)})
                return
            m_ref_del = re.fullmatch(r"/api/projects/([A-Za-z0-9_-]+)/references/([A-Za-z0-9_-]+)", parsed.path)
            if m_ref_del:
                try:
                    if ctx.foobar.status().get("activeSourceKey") == f"ref:{m_ref_del.group(2)}":
                        try:
                            ctx.foobar.stop()
                        except Exception:
                            pass
                    updated = ctx.store.remove_audio_reference(m_ref_del.group(1), m_ref_del.group(2))
                    self._send_json(200, updated)
                except ProjectError as exc:
                    self._send_json(400, {"error": str(exc)})
                return
            m_img_del = re.fullmatch(r"/api/projects/([A-Za-z0-9_-]+)/image", parsed.path)
            if m_img_del:
                try:
                    updated = ctx.store.remove_image_reference(m_img_del.group(1))
                    self._send_json(200, updated)
                except ProjectError as exc:
                    self._send_json(400, {"error": str(exc)})
                return
            m_lyr_del = re.fullmatch(r"/api/lyricists/([A-Za-z0-9_-]+)", parsed.path)
            if m_lyr_del:
                try:
                    remaining = ctx.store.delete_lyricist(m_lyr_del.group(1))
                    self._send_json(200, {"lyricists": remaining})
                except ProjectError as exc:
                    self._send_json(400, {"error": str(exc)})
                return
            m_lref_del = re.fullmatch(r"/api/lyricist-references/([A-Za-z0-9_-]+)", parsed.path)
            if m_lref_del:
                try:
                    remaining = ctx.store.delete_reference_item(m_lref_del.group(1))
                    self._send_json(200, {"references": remaining})
                except ProjectError as exc:
                    self._send_json(400, {"error": str(exc)})
                return
            m_cbtn_del = re.fullmatch(r"/api/custom-buttons/([A-Za-z0-9_-]+)", parsed.path)
            if m_cbtn_del:
                try:
                    remaining = ctx.store.delete_custom_button(m_cbtn_del.group(1))
                    self._send_json(200, {"buttons": remaining})
                except ProjectError as exc:
                    self._send_json(400, {"error": str(exc)})
                return
            m_voice_del = re.fullmatch(r"/api/voice/custom/([A-Za-z0-9_-]+)", parsed.path)
            if m_voice_del:
                try:
                    qs = parse_qs(parsed.query)
                    sid = (qs.get("sessionId") or [""])[0].strip() or None
                    sdir = self._resolve_voice_session_dir(ctx, sid)
                    res = ctx.voice_library.delete_custom_voice(
                        m_voice_del.group(1),
                        session_dir=sdir,
                        session_id=sid,
                    )
                    payload = ctx.voice_library.list_all_voices_payload(session_dir=sdir, session_id=sid)
                    payload["modelStatus"] = ctx.voice_engine.get_model_status()
                    self._send_json(200, {"ok": True, **res, "state": payload})
                except (ValueError, FileNotFoundError) as exc:
                    self._send_json(400, {"ok": False, "error": str(exc)})
                return
            self.send_error(HTTPStatus.NOT_FOUND)

    return SongwriterHandler


def create_server(
    paths: AppPaths | None = None,
    host: str = SERVER_HOST,
    port: int = SERVER_PORT,
    llama_mgr: LlamaServerManager | None = None,
    foobar_engine: FoobarPlaybackEngine | None = None,
) -> tuple[ThreadingHTTPServer, SongwriterAppContext]:
    resolved_paths = paths or AppPaths.from_root()
    ctx = SongwriterAppContext(resolved_paths, llama_mgr=llama_mgr, foobar_engine=foobar_engine)
    httpd = ThreadingHTTPServer((host, port), create_handler(ctx))
    return httpd, ctx


def main() -> int:
    paths = AppPaths.from_root()
    httpd, ctx = create_server(paths)
    print(f"SongwriterAI serving at http://{SERVER_HOST}:{SERVER_PORT} (root: {paths.root})")

    def _shutdown(signum: int, _frame: Any) -> None:
        print("\nShutting down SongwriterAI cleanly...")
        ctx.flush_active_on_shutdown()
        ctx.foobar.shutdown()
        ctx.llama.stop()
        sys.exit(0)

    signal.signal(signal.SIGINT, _shutdown)
    signal.signal(signal.SIGTERM, _shutdown)

    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        ctx.flush_active_on_shutdown()
        ctx.foobar.shutdown()
        ctx.llama.stop()
        httpd.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
