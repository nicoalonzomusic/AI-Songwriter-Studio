"""Local HTTP server for SongwriterAI bound strictly to 127.0.0.1."""

from __future__ import annotations

import json
import mimetypes
import re
import signal
import sys
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlparse

from .config import (
    AppPaths,
    MAX_AUDIO_UPLOAD_BYTES,
    SERVER_HOST,
    SERVER_PORT,
    apply_process_cache_env,
)
from .diagnostics import collect_diagnostics, format_text_report
from .llama_manager import LlamaError, LlamaServerManager, build_lyric_messages
from .project_store import ProjectError, ProjectStore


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
    def __init__(self, paths: AppPaths, llama_mgr: LlamaServerManager | None = None) -> None:
        self.paths = paths
        self.paths.ensure_managed_dirs()
        apply_process_cache_env(self.paths)
        self.store = ProjectStore(self.paths)
        self.llama = llama_mgr or LlamaServerManager(self.paths)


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
            self.end_headers()
            self.wfile.write(raw)

        def _read_json_body(self, max_bytes: int = 2 * 1024 * 1024) -> dict[str, Any]:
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
            self.end_headers()
            self.wfile.write(data)

        def _serve_audio_with_range(self, file_path: Path) -> None:
            size = file_path.stat().st_size
            ctype, _ = mimetypes.guess_type(str(file_path))
            if not ctype:
                ext = file_path.suffix.lower()
                ctype = {".mp3": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4"}.get(
                    ext, "application/octet-stream"
                )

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
                diag = collect_diagnostics(ctx.paths, ctx.llama)
                diag["text_report"] = format_text_report(diag)
                self._send_json(200, diag)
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

            if path == "/" or path in ("/index.html", "/styles.css", "/app.js"):
                self._serve_static("index.html" if path == "/" else path.lstrip("/"))
                return

            self.send_error(HTTPStatus.NOT_FOUND)

        def do_POST(self) -> None:
            parsed = urlparse(self.path)
            path = parsed.path

            if path == "/api/projects":
                try:
                    body = self._read_json_body()
                    created = ctx.store.create_project(str(body.get("title") or "Untitled Song"))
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
                    raw = self.rfile.read(length)
                    updated = ctx.store.attach_instrumental(m_upload.group(1), filename, raw)
                    self._send_json(200, updated)
                except ProjectError as exc:
                    self._send_json(400, {"error": str(exc)})
                return

            if path == "/api/lyrics/generate":
                try:
                    body = self._read_json_body()
                    num_alts = max(1, min(3, int(body.get("numAlternatives") or 1)))
                    messages = build_lyric_messages(
                        mode=str(body.get("mode") or "continue"),
                        brief=body.get("brief") or {},
                        lyrics_text=str(body.get("lyricsText") or ""),
                        selected_text=str(body.get("selectedText") or ""),
                        locked_lines=body.get("lockedLines") or [],
                        num_alternatives=num_alts,
                        section_name=str(body.get("sectionName") or "Verse"),
                        lines=body.get("lines") or None,
                        selected_indices=[int(i) for i in (body.get("selectedIndices") or [])],
                        user_instruction=str(body.get("instruction") or ""),
                        syllable_target=body.get("syllableTarget"),
                        emotional_intensity=str(body.get("emotionalIntensity") or "Medium"),
                        instrumental_meta=body.get("instrumental") or {},
                    )
                    result = ctx.llama.chat_completion(
                        messages,
                        expected_alternatives=num_alts,
                    )
                    self._send_json(200, result)
                except (ProjectError, LlamaError, ValueError) as exc:
                    self._send_json(503 if isinstance(exc, LlamaError) else 400, {"error": str(exc)})
                return

            if path == "/api/diagnostics/test-inference":
                try:
                    result = ctx.llama.run_self_test()
                    self._send_json(200, result)
                except LlamaError as exc:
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

            self.send_error(HTTPStatus.NOT_FOUND)

        def do_PUT(self) -> None:
            parsed = urlparse(self.path)
            m_proj = re.fullmatch(r"/api/projects/([A-Za-z0-9_-]+)", parsed.path)
            if m_proj:
                try:
                    body = self._read_json_body()
                    saved = ctx.store.save_project(m_proj.group(1), body)
                    self._send_json(200, saved)
                except ProjectError as exc:
                    self._send_json(400, {"error": str(exc)})
                return
            self.send_error(HTTPStatus.NOT_FOUND)

        def do_DELETE(self) -> None:
            parsed = urlparse(self.path)
            m_audio = re.fullmatch(r"/api/projects/([A-Za-z0-9_-]+)/instrumental", parsed.path)
            if m_audio:
                try:
                    updated = ctx.store.remove_instrumental(m_audio.group(1))
                    self._send_json(200, updated)
                except ProjectError as exc:
                    self._send_json(400, {"error": str(exc)})
                return
            self.send_error(HTTPStatus.NOT_FOUND)

    return SongwriterHandler


def create_server(
    paths: AppPaths | None = None,
    host: str = SERVER_HOST,
    port: int = SERVER_PORT,
    llama_mgr: LlamaServerManager | None = None,
) -> tuple[ThreadingHTTPServer, SongwriterAppContext]:
    resolved_paths = paths or AppPaths.from_root()
    ctx = SongwriterAppContext(resolved_paths, llama_mgr=llama_mgr)
    httpd = ThreadingHTTPServer((host, port), create_handler(ctx))
    return httpd, ctx


def main() -> int:
    paths = AppPaths.from_root()
    httpd, ctx = create_server(paths)
    print(f"SongwriterAI serving at http://{SERVER_HOST}:{SERVER_PORT} (root: {paths.root})")

    def _shutdown(signum: int, _frame: Any) -> None:
        print("\nShutting down SongwriterAI cleanly...")
        ctx.llama.stop()
        sys.exit(0)

    signal.signal(signal.SIGINT, _shutdown)
    signal.signal(signal.SIGTERM, _shutdown)

    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        ctx.llama.stop()
        httpd.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
