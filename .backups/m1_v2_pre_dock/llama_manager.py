"""Subprocess and HTTP client manager for llama.cpp (llama-server.exe) on 127.0.0.1."""

from __future__ import annotations

import atexit
import json
import os
import re
import subprocess
import threading
import time
import urllib.error
import urllib.request
from typing import Any

from .config import AppPaths, LLAMA_HOST, LLAMA_PORT, apply_process_cache_env


class LlamaError(RuntimeError):
    """Raised when local llama.cpp setup or inference fails."""


def build_lyric_messages(
    *,
    mode: str,
    brief: dict[str, Any],
    lyrics_text: str = "",
    selected_text: str = "",
    locked_lines: list[str] | None = None,
    num_alternatives: int = 1,
    section_name: str = "Verse",
    lines: list[dict[str, Any]] | None = None,
    selected_indices: list[int] | None = None,
    user_instruction: str = "",
    syllable_target: int | None = None,
    emotional_intensity: str = "Medium",
    instrumental_meta: dict[str, Any] | None = None,
) -> list[dict[str, str]]:
    """Construct compact, priority-ordered messages for local lyric inference."""
    instrumental_meta = instrumental_meta or {}
    locked = [str(l).strip() for l in (locked_lines or []) if str(l).strip()]

    # Backward compatibility with section/lines callers
    if lines and not lyrics_text.strip():
        lyrics_text = "\n".join(
            f"{'[LOCKED] ' if item.get('locked') else ''}{item.get('text', '')}"
            for item in lines
        )
        for item in lines:
            if item.get("locked") and (item.get("text") or "").strip():
                locked.append(item["text"].strip())
    if lines and selected_indices and not selected_text.strip():
        selected_text = "\n".join(
            lines[idx].get("text", "")
            for idx in selected_indices
            if 0 <= idx < len(lines) and not lines[idx].get("locked")
        )

    alt_count = max(1, min(3, int(num_alternatives or 1)))
    brief_block = (
        f"Title: {brief.get('title', 'Untitled')}\n"
        f"Subject: {brief.get('subject', '') or 'Not specified'}\n"
        f"Perspective: {brief.get('perspective', '') or 'First person (I)'}\n"
        f"Emotional Direction: {brief.get('emotionalDirection', '') or 'Not specified'}\n"
        f"Emotional Intensity: {emotional_intensity or 'Medium'}\n"
        f"Syllable Target per Line: {syllable_target if syllable_target else 'Flexible'}"
    )
    if brief.get("acceptedReferences"):
        brief_block += f"\nAccepted Reference Notes: {brief['acceptedReferences']}"

    inst_block = (
        f"Instrumental: {instrumental_meta.get('displayName', 'None uploaded')}\n"
        f"Manual BPM: {instrumental_meta.get('manualBpm', '') or 'Not set'}\n"
        f"Manual Key: {instrumental_meta.get('manualKey', '') or 'Not set'}"
    )

    system_prompt = (
        "You are an offline collaborative songwriting assistant. "
        "Follow these strict priority rules:\n"
        "1. Highest priority: Raw user instructions, the Song Brief, locked lines, and the main instrumental context.\n"
        "2. NEVER alter, contradict, or overwrite locked lines.\n"
        "3. Stay consistent with the subject, perspective, and emotional direction.\n"
        "4. Output ONLY clean lyric suggestions (no commentary, no markdown bold, no apologies)."
    )

    mode_norm = mode.lower().strip()
    if mode_norm in ("rewrite", "revise"):
        task_prompt = (
            f"Provide {alt_count} distinct rewrite option(s) ONLY for the selected lyric passage below. "
            "Do not change locked lines."
        )
    elif mode_norm == "rhymes":
        task_prompt = (
            "Suggest 6 to 10 strong rhyme pairs or short rhyming end-phrases fitting the selected text or last lines. "
            "Group them cleanly on short lines."
        )
    elif mode_norm == "hook":
        task_prompt = (
            f"Write {alt_count} memorable, concise [Hook] or [Chorus] option(s) (2 to 4 lines each) "
            "matching the Song Brief and existing lyrics."
        )
    elif mode_norm == "shorten":
        task_prompt = (
            f"Provide {alt_count} tighter, shorter version(s) of the selected text (or last lines if none selected) "
            "preserving the core imagery and meaning."
        )
    elif mode_norm == "emotion":
        task_prompt = (
            f"Provide {alt_count} version(s) adjusting the emotional intensity toward '{emotional_intensity}' "
            f"and direction '{brief.get('emotionalDirection', '') or user_instruction or 'more vivid emotion'}'."
        )
    elif mode_norm == "alternatives":
        task_prompt = (
            f"Generate {alt_count} short alternative lyric options (2 to 4 lines each) for section '{section_name}'."
        )
    else:
        task_prompt = (
            f"Continue the lyrics naturally by writing {alt_count} option(s) of 2 to 4 next lines."
        )

    if alt_count > 1 and mode_norm != "rhymes":
        task_prompt += (
            f"\nSeparate each of the {alt_count} options strictly with a line containing ONLY '---OPTION---'."
        )

    user_prompt = (
        f"SONG BRIEF:\n{brief_block}\n\n"
        f"MAIN INSTRUMENTAL CONTEXT:\n{inst_block}\n\n"
        f"LOCKED LINES (DO NOT ALTER):\n{chr(10).join(locked) if locked else '(none)'}\n\n"
        f"CURRENT LYRICS:\n{lyrics_text.strip() or '(empty)'}\n\n"
        f"SELECTED TEXT:\n{selected_text.strip() or '(none selected)'}\n\n"
        f"USER REQUEST:\n{user_instruction.strip() or 'Keep it natural, grounded, and singable.'}\n\n"
        f"TASK:\n{task_prompt}"
    )

    return [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": user_prompt},
    ]


def split_suggestions(raw_text: str, expected_count: int) -> list[str]:
    text = raw_text.strip()
    if not text:
        return []
    if "---OPTION---" in text:
        parts = [p.strip() for p in text.split("---OPTION---") if p.strip()]
        return parts[: max(1, expected_count)]
    # Fallback split if model used Option 1: / Option 2:
    if expected_count > 1 and re.search(r"(?m)^Option\s+\d+\s*:", text):
        parts = re.split(r"(?m)^Option\s+\d+\s*:\s*", text)
        cleaned = [p.strip() for p in parts if p.strip()]
        if cleaned:
            return cleaned[:expected_count]
    return [text]


class LlamaServerManager:
    """Lifecycle and inference controller for a separate llama-server process."""

    def __init__(self, paths: AppPaths, host: str = LLAMA_HOST, port: int = LLAMA_PORT) -> None:
        self.paths = paths
        self.host = host
        self.port = port
        self._lock = threading.Lock()
        self._proc: subprocess.Popen[bytes] | None = None
        self._log_handle: Any = None
        self._last_error: str | None = None
        self._last_inference_ok: bool = False
        self._last_inference_at: str | None = None
        self._last_inference_ms: int | None = None
        atexit.register(self.stop)

    @property
    def base_url(self) -> str:
        return f"http://{self.host}:{self.port}"

    def _http_get_json(self, path: str, timeout: float = 2.0) -> tuple[int, dict[str, Any] | None]:
        req = urllib.request.Request(f"{self.base_url}{path}", method="GET")
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw = resp.read().decode("utf-8", errors="replace")
                return resp.status, json.loads(raw) if raw.strip() else {}
        except urllib.error.HTTPError as err:
            return err.code, None
        except Exception:
            return 0, None

    def is_healthy(self) -> bool:
        status, payload = self._http_get_json("/health", timeout=1.5)
        if status == 200:
            if not payload or payload.get("status") in (None, "ok"):
                return True
        return False

    def status_snapshot(self) -> dict[str, Any]:
        exe = self.paths.find_llama_server()
        model = self.paths.default_model_path()
        healthy = self.is_healthy()
        proc_running = self._proc is not None and self._proc.poll() is None

        if not exe or not model.is_file():
            state = "File missing"
        elif self._last_inference_ok and healthy:
            state = "Real inference passed"
        elif healthy:
            state = "Model loaded"
        else:
            state = "File present"

        return {
            "state": state,
            "llama_exe": str(exe) if exe else None,
            "llama_exe_present": exe is not None,
            "model_path": str(model),
            "model_present": model.is_file(),
            "model_size_bytes": model.stat().st_size if model.is_file() else None,
            "server_url": self.base_url,
            "server_healthy": healthy,
            "owned_process_running": proc_running,
            "owned_pid": self._proc.pid if proc_running and self._proc else None,
            "last_inference_ok": self._last_inference_ok,
            "last_inference_at": self._last_inference_at,
            "last_inference_ms": self._last_inference_ms,
            "last_error": self._last_error,
        }

    def ensure_started(self, wait_seconds: float = 45.0) -> None:
        with self._lock:
            if self.is_healthy():
                return

            exe = self.paths.find_llama_server()
            if not exe:
                self._last_error = (
                    f"llama-server binary not found under '{self.paths.llama_dir}'. "
                    "Run SETUP.bat after placing llama-b12628-bin-win-cpu-x64.zip in downloads\\."
                )
                raise LlamaError(self._last_error)

            model = self.paths.default_model_path()
            if not model.is_file():
                self._last_error = (
                    f"Model file not found at '{model}'. "
                    "Copy Qwen3-4B-Q4_K_M.gguf to models\\ or run SETUP.bat."
                )
                raise LlamaError(self._last_error)

            if self._proc is not None and self._proc.poll() is None:
                deadline = time.monotonic() + wait_seconds
                while time.monotonic() < deadline:
                    if self.is_healthy():
                        return
                    if self._proc.poll() is not None:
                        break
                    time.sleep(0.4)

            self.paths.ensure_managed_dirs()
            env = os.environ.copy()
            env.update(apply_process_cache_env(self.paths))

            cpu_count = os.cpu_count() or 6
            threads = max(2, min(cpu_count, 6))

            log_path = self.paths.logs_dir / "llama_server.log"
            self._log_handle = open(log_path, "ab")

            cmd = [
                str(exe),
                "--model",
                str(model),
                "--host",
                self.host,
                "--port",
                str(self.port),
                "--ctx-size",
                "2048",
                "--n-gpu-layers",
                "0",
                "--threads",
                str(threads),
            ]

            creationflags = 0
            if os.name == "nt":
                creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)

            try:
                self._proc = subprocess.Popen(
                    cmd,
                    cwd=str(exe.parent),
                    env=env,
                    stdout=self._log_handle,
                    stderr=subprocess.STDOUT,
                    creationflags=creationflags,
                )
            except OSError as exc:
                self._last_error = f"Failed to launch llama-server: {exc}"
                raise LlamaError(self._last_error) from exc

            deadline = time.monotonic() + wait_seconds
            while time.monotonic() < deadline:
                if self._proc.poll() is not None:
                    self._last_error = (
                        f"llama-server exited early with code {self._proc.returncode}. "
                        f"See '{log_path}'."
                    )
                    raise LlamaError(self._last_error)
                if self.is_healthy():
                    self._last_error = None
                    return
                time.sleep(0.5)

            self._last_error = (
                f"Timed out waiting {wait_seconds:.0f}s for llama-server to load '{model.name}'."
            )
            raise LlamaError(self._last_error)

    def chat_completion(
        self,
        messages: list[dict[str, str]],
        *,
        max_tokens: int = 240,
        temperature: float = 0.75,
        timeout: float = 120.0,
        expected_alternatives: int = 1,
    ) -> dict[str, Any]:
        self.ensure_started()

        body = json.dumps(
            {
                "messages": messages,
                "max_tokens": max_tokens,
                "temperature": temperature,
                "stream": False,
            }
        ).encode("utf-8")

        req = urllib.request.Request(
            f"{self.base_url}/v1/chat/completions",
            data=body,
            headers={"Content-Type": "application/json"},
            method="POST",
        )

        started = time.monotonic()
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw = resp.read().decode("utf-8", errors="replace")
        except urllib.error.HTTPError as err:
            detail = err.read().decode("utf-8", errors="replace")
            self._last_error = f"llama-server HTTP {err.code}: {detail[:300]}"
            raise LlamaError(self._last_error) from err
        except Exception as exc:
            self._last_error = f"llama-server request failed: {exc}"
            raise LlamaError(self._last_error) from exc

        elapsed_ms = int((time.monotonic() - started) * 1000)
        try:
            parsed = json.loads(raw)
        except json.JSONDecodeError as exc:
            self._last_error = "llama-server returned invalid JSON."
            raise LlamaError(self._last_error) from exc

        choices = parsed.get("choices") or []
        content = ""
        if choices:
            msg = choices[0].get("message") or {}
            content = (msg.get("content") or choices[0].get("text") or "").strip()

        if not content:
            self._last_error = "llama-server returned an empty response."
            raise LlamaError(self._last_error)

        self._last_error = None
        self._last_inference_ok = True
        self._last_inference_ms = elapsed_ms
        self._last_inference_at = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())

        suggestions = split_suggestions(content, expected_alternatives)
        return {
            "text": content,
            "suggestions": suggestions,
            "elapsed_ms": elapsed_ms,
            "model": parsed.get("model", self.paths.default_model_path().name),
            "usage": parsed.get("usage", {}),
        }

    def run_self_test(self) -> dict[str, Any]:
        result = self.chat_completion(
            [
                {"role": "system", "content": "Reply with exactly two short lyric lines about rain on a window."},
                {"role": "user", "content": "Write two short lines now."},
            ],
            max_tokens=48,
            temperature=0.4,
            timeout=90.0,
            expected_alternatives=1,
        )
        return {
            "passed": True,
            "elapsed_ms": result["elapsed_ms"],
            "sample_length_chars": len(result["text"]),
            "model": result["model"],
        }

    def stop(self) -> None:
        with self._lock:
            proc = self._proc
            self._proc = None
            if proc is not None and proc.poll() is None:
                try:
                    proc.terminate()
                    proc.wait(timeout=5.0)
                except Exception:
                    try:
                        proc.kill()
                    except Exception:
                        pass
            if self._log_handle is not None:
                try:
                    self._log_handle.close()
                except Exception:
                    pass
                self._log_handle = None
