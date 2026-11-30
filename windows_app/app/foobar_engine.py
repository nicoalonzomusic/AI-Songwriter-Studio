"""Background Foobar2000 v2.x portable playback controller via foo_beefweb REST API + CLI."""

from __future__ import annotations

import json
import math
import os
import subprocess
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

from .config import (
    FOOBAR_BEEFWEB_HOST,
    FOOBAR_BEEFWEB_PORT,
    AppPaths,
    apply_process_cache_env,
)


class FoobarError(RuntimeError):
    """Raised when Foobar2000 playback execution or API calls fail."""


def _validate_loopback_url(url: str) -> str:
    parsed = urllib.parse.urlparse(str(url or "").strip())
    if parsed.scheme != "http" or parsed.hostname not in ("127.0.0.1", "localhost"):
        raise FoobarError("Foobar2000 Beefweb base URL must stay strictly on loopback http://127.0.0.1.")
    return f"http://{parsed.hostname}:{parsed.port or FOOBAR_BEEFWEB_PORT}"


def linear_to_player_volume(linear: float, vol_meta: dict[str, Any] | None) -> tuple[float, bool]:
    """Convert UI 0.0..1.0 slider into Beefweb volume scale (dB or linear/percent)."""
    clamped = max(0.0, min(1.0, float(linear)))
    meta = vol_meta if isinstance(vol_meta, dict) else {}
    vtype = str(meta.get("type") or "db").strip().lower()
    vmin = float(meta.get("min") if meta.get("min") is not None else (-100.0 if vtype == "db" else 0.0))
    vmax = float(meta.get("max") if meta.get("max") is not None else (0.0 if vtype == "db" else 100.0))
    is_muted = clamped <= 0.001

    if vtype == "db":
        if is_muted:
            return vmin, True
        db_val = 20.0 * math.log10(max(1e-5, clamped))
        return max(vmin, min(vmax, round(db_val, 3))), False

    mapped = vmin + clamped * (vmax - vmin)
    return max(vmin, min(vmax, round(mapped, 3))), is_muted


def player_volume_to_linear(vol_meta: dict[str, Any] | None) -> float:
    """Convert Beefweb volume metadata back to 0.0..1.0 linear slider value."""
    meta = vol_meta if isinstance(vol_meta, dict) else {}
    if meta.get("isMuted"):
        return 0.0
    vtype = str(meta.get("type") or "db").strip().lower()
    vmin = float(meta.get("min") if meta.get("min") is not None else (-100.0 if vtype == "db" else 0.0))
    vmax = float(meta.get("max") if meta.get("max") is not None else (0.0 if vtype == "db" else 100.0))
    val = float(meta.get("value") if meta.get("value") is not None else vmax)
    if vtype == "db":
        if val <= vmin + 0.01:
            return 0.0
        return max(0.0, min(1.0, round(math.pow(10.0, val / 20.0), 4)))
    span = vmax - vmin
    if span <= 0:
        return 1.0
    return max(0.0, min(1.0, round((val - vmin) / span, 4)))


class FoobarPlaybackEngine:
    """Manages official portable foobar2000.exe playback on Windows without modifying UI chrome."""

    def __init__(
        self,
        paths: AppPaths,
        *,
        beefweb_base_url: str | None = None,
        auto_launch: bool = True,
    ) -> None:
        self.paths = paths
        self._explicit_base_url = _validate_loopback_url(beefweb_base_url) if beefweb_base_url else None
        self._default_base_url = f"http://{FOOBAR_BEEFWEB_HOST}:{FOOBAR_BEEFWEB_PORT}"
        self.auto_launch = auto_launch
        self._lock = threading.RLock()
        self._proc: subprocess.Popen[bytes] | None = None
        self._active_project_id: str | None = None
        self._active_source_key: str | None = None
        self._active_file_path: str | None = None
        self._cli_playing = False
        self._cli_loop = False
        self._cli_volume = 1.0

    def _base_url(self) -> str:
        return self._explicit_base_url or self._default_base_url

    def _http_json(
        self,
        method: str,
        path: str,
        body: dict[str, Any] | None = None,
        timeout: float = 1.8,
    ) -> tuple[int, Any]:
        url = f"{self._base_url()}{path}"
        data_bytes = json.dumps(body).encode("utf-8") if body is not None else None
        headers = {"Accept": "application/json"}
        if data_bytes is not None:
            headers["Content-Type"] = "application/json"
        req = urllib.request.Request(url, data=data_bytes, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw = resp.read()
                if not raw:
                    return resp.status, None
                try:
                    return resp.status, json.loads(raw.decode("utf-8"))
                except Exception:
                    return resp.status, raw.decode("utf-8", errors="replace")
        except urllib.error.HTTPError as exc:
            err_raw = exc.read().decode("utf-8", errors="replace")
            raise FoobarError(f"Foobar2000 Beefweb HTTP {exc.code}: {err_raw or exc.reason}") from exc
        except OSError as exc:
            raise FoobarError(f"Foobar2000 Beefweb unreachable: {exc}") from exc

    def _probe_beefweb(self, timeout: float = 0.6) -> dict[str, Any] | None:
        try:
            _, data = self._http_json("GET", "/api/player", timeout=timeout)
            if isinstance(data, dict) and isinstance(data.get("player"), dict):
                return data
            if isinstance(data, dict) and "playbackState" in data:
                return {"player": data}
            return None
        except FoobarError:
            return None

    def _run_cli(self, args: list[str]) -> bool:
        exe = self.paths.find_foobar_exe()
        if exe is None or not exe.is_file():
            return False
        self.paths.ensure_foobar_portable_marker()
        self.paths.ensure_foobar_beefweb_config()
        env = dict(os.environ)
        env.update(apply_process_cache_env(self.paths))
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
        cmd = [str(exe), "/hide", *args]
        proc = subprocess.Popen(
            cmd,
            cwd=str(exe.parent),
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            shell=False,
            creationflags=creationflags,
        )
        if self._proc is None or self._proc.poll() is not None:
            self._proc = proc
        return True

    def ensure_running(self, timeout_sec: float = 3.5) -> str:
        with self._lock:
            if self._probe_beefweb(timeout=0.5) is not None:
                return "foobar2000-beefweb"
            exe = self.paths.find_foobar_exe()
            if exe is None:
                return "browser-fallback"
            beefweb_dll = self.paths.find_foobar_beefweb()
            if self.auto_launch and (self._proc is None or self._proc.poll() is not None):
                self._run_cli([])
            if beefweb_dll is not None:
                deadline = time.monotonic() + max(0.3, timeout_sec)
                while time.monotonic() < deadline:
                    if self._probe_beefweb(timeout=0.4) is not None:
                        return "foobar2000-beefweb"
                    time.sleep(0.15)
            return "foobar2000-cli"

    def _select_target_playlist(self) -> str:
        _, pdata = self._http_json("GET", "/api/playlists", timeout=1.5)
        playlists = pdata.get("playlists") if isinstance(pdata, dict) else None
        if isinstance(playlists, list) and playlists:
            for item in playlists:
                if isinstance(item, dict) and str(item.get("title") or "").strip().lower() == "songwriterai":
                    if item.get("id") is not None:
                        return str(item["id"])
        try:
            _, created = self._http_json(
                "POST",
                "/api/playlists/add",
                {"title": "SongwriterAI", "setCurrent": True},
                timeout=1.5,
            )
            if isinstance(created, dict) and created.get("id") is not None:
                return str(created["id"])
        except FoobarError:
            pass
        if isinstance(playlists, list) and playlists:
            for item in playlists:
                if isinstance(item, dict) and item.get("isCurrent") and item.get("id") is not None:
                    return str(item["id"])
            first = playlists[0]
            if isinstance(first, dict) and first.get("id") is not None:
                return str(first["id"])
        return "0"

    def _extract_playback_order_meta(self, player_data: dict[str, Any]) -> tuple[list[str], int | None]:
        modes = player_data.get("playbackModes")
        mode_idx = player_data.get("playbackMode")
        if isinstance(modes, list) and modes:
            return [str(m or "") for m in modes], (mode_idx if isinstance(mode_idx, int) else None)
        options = player_data.get("options")
        if isinstance(options, list):
            for opt in options:
                if isinstance(opt, dict) and str(opt.get("id") or "") == "playbackOrder":
                    names = opt.get("enumNames") if isinstance(opt.get("enumNames"), list) else []
                    val = opt.get("value")
                    return [str(n or "") for n in names], (val if isinstance(val, int) else None)
        return [], (mode_idx if isinstance(mode_idx, int) else None)

    def _resolve_loop_mode_payload(self, player_data: dict[str, Any], loop_enabled: bool) -> dict[str, Any]:
        modes, _ = self._extract_playback_order_meta(player_data)
        target_idx = 2 if loop_enabled else 0
        if modes:
            target = "repeat (track)" if loop_enabled else "default"
            matched = False
            for idx, name in enumerate(modes):
                if str(name or "").strip().lower() == target:
                    target_idx = idx
                    matched = True
                    break
            if not matched and loop_enabled:
                for idx, name in enumerate(modes):
                    low = str(name or "").lower()
                    if "repeat" in low and "track" in low:
                        target_idx = idx
                        break
        payload: dict[str, Any] = {"playbackMode": target_idx}
        options = player_data.get("options")
        if isinstance(options, list) and any(isinstance(o, dict) and o.get("id") == "playbackOrder" for o in options):
            payload["options"] = [{"id": "playbackOrder", "value": target_idx}]
        return payload

    def _format_beefweb_status(self, wrapper: dict[str, Any]) -> dict[str, Any]:
        player = wrapper.get("player") if isinstance(wrapper.get("player"), dict) else {}
        active = player.get("activeItem") if isinstance(player.get("activeItem"), dict) else {}
        vol_meta = player.get("volume") if isinstance(player.get("volume"), dict) else {}
        modes, mode_idx = self._extract_playback_order_meta(player)
        loop_on = False
        if isinstance(mode_idx, int) and 0 <= mode_idx < len(modes):
            low = str(modes[mode_idx]).lower()
            loop_on = "repeat" in low and "track" in low
        elif isinstance(mode_idx, int):
            loop_on = mode_idx == 2

        exe = self.paths.find_foobar_exe()
        beefweb_dll = self.paths.find_foobar_beefweb()
        pb_state = str(player.get("playbackState") or "stopped").lower()
        if pb_state not in ("playing", "paused", "stopped"):
            pb_state = "stopped"

        return {
            "installed": exe is not None or self._explicit_base_url is not None,
            "beefwebInstalled": beefweb_dll is not None or self._explicit_base_url is not None,
            "beefwebConnected": True,
            "engine": "foobar2000-beefweb",
            "executable": str(exe) if exe is not None else None,
            "playbackState": pb_state,
            "activeProjectId": self._active_project_id,
            "activeSourceKey": self._active_source_key,
            "position": max(0.0, float(active.get("position") or 0.0)),
            "duration": max(0.0, float(active.get("duration") or 0.0)),
            "volume": player_volume_to_linear(vol_meta),
            "loop": loop_on,
        }

    def status(self) -> dict[str, Any]:
        with self._lock:
            wrapper = self._probe_beefweb(timeout=0.6)
            if wrapper is not None:
                return self._format_beefweb_status(wrapper)
            exe = self.paths.find_foobar_exe()
            beefweb_dll = self.paths.find_foobar_beefweb()
            if exe is not None:
                return {
                    "installed": True,
                    "beefwebInstalled": beefweb_dll is not None,
                    "beefwebConnected": False,
                    "engine": "foobar2000-cli",
                    "executable": str(exe),
                    "playbackState": "playing" if self._cli_playing else "paused" if self._active_source_key else "stopped",
                    "activeProjectId": self._active_project_id,
                    "activeSourceKey": self._active_source_key,
                    "position": 0.0,
                    "duration": 0.0,
                    "volume": self._cli_volume,
                    "loop": self._cli_loop,
                }
            return {
                "installed": False,
                "beefwebInstalled": False,
                "beefwebConnected": False,
                "engine": "browser-fallback",
                "executable": None,
                "playbackState": "stopped",
                "activeProjectId": None,
                "activeSourceKey": None,
                "position": 0.0,
                "duration": 0.0,
                "volume": 1.0,
                "loop": False,
            }

    def play_file(
        self,
        project_id: str,
        source_key: str,
        file_path: Path,
        *,
        offset: float = 0.0,
        volume: float = 1.0,
        loop: bool = False,
    ) -> dict[str, Any]:
        if not file_path.is_file():
            raise FoobarError(f"Audio file not found for playback: {file_path.name}")

        with self._lock:
            mode = self.ensure_running()
            resolved_path = str(file_path.resolve())
            self._active_project_id = project_id
            self._active_source_key = source_key
            self._active_file_path = resolved_path

            if mode == "foobar2000-beefweb":
                wrapper = self._probe_beefweb(timeout=0.8) or {"player": {}}
                player_data = wrapper.get("player") or {}
                playlist_id = self._select_target_playlist()
                enc_pl = urllib.parse.quote(playlist_id, safe="")
                self._http_json("POST", f"/api/playlists/{enc_pl}/clear", timeout=1.5)
                self._http_json(
                    "POST",
                    f"/api/playlists/{enc_pl}/items/add",
                    {"items": [resolved_path], "async": False},
                    timeout=3.0,
                )

                vol_val, muted = linear_to_player_volume(volume, player_data.get("volume"))
                state_payload = {
                    "volume": vol_val,
                    "isMuted": muted,
                    **self._resolve_loop_mode_payload(player_data, loop),
                }
                self._http_json("POST", "/api/player", state_payload, timeout=1.5)
                self._http_json("POST", f"/api/player/play/{enc_pl}/0", timeout=2.0)

                if offset > 0.05:
                    time.sleep(0.08)
                    self._http_json("POST", "/api/player", {"position": max(0.0, float(offset))}, timeout=1.5)

                updated = self._probe_beefweb(timeout=1.0)
                if offset > 0.5 and updated is not None:
                    cur_pos = float(((updated.get("player") or {}).get("activeItem") or {}).get("position") or 0.0)
                    if cur_pos < offset - 0.5:
                        time.sleep(0.12)
                        self._http_json("POST", "/api/player", {"position": max(0.0, float(offset))}, timeout=1.5)
                        updated = self._probe_beefweb(timeout=1.0) or updated
                if updated is not None:
                    return self._format_beefweb_status(updated)
                return self.status()

            if mode == "foobar2000-cli":
                was_running = self._proc is not None and self._proc.poll() is None
                self._cli_loop = bool(loop)
                self._cli_volume = max(0.0, min(1.0, float(volume)))
                self._run_cli([resolved_path])
                if not was_running:
                    time.sleep(0.35)
                self._run_cli([f'/command:{"Repeat (track)" if loop else "Default"}'])
                self._cli_playing = True
                return self.status()

            raise FoobarError("Foobar2000 executable is not installed on D:\\SongwriterAI\\runtime\\foobar2000.")

    def pause(self) -> dict[str, Any]:
        with self._lock:
            wrapper = self._probe_beefweb(timeout=0.6)
            if wrapper is not None:
                self._http_json("POST", "/api/player/pause", timeout=1.5)
                updated = self._probe_beefweb(timeout=0.8)
                return self._format_beefweb_status(updated) if updated else self.status()
            if self.paths.find_foobar_exe() is not None:
                self._run_cli(["/pause"])
                self._cli_playing = False
            return self.status()

    def resume(self) -> dict[str, Any]:
        with self._lock:
            wrapper = self._probe_beefweb(timeout=0.6)
            if wrapper is not None:
                self._http_json("POST", "/api/player/play", timeout=1.5)
                updated = self._probe_beefweb(timeout=0.8)
                return self._format_beefweb_status(updated) if updated else self.status()
            if self.paths.find_foobar_exe() is not None:
                self._run_cli(["/play"])
                self._cli_playing = True
            return self.status()

    def stop(self) -> dict[str, Any]:
        with self._lock:
            wrapper = self._probe_beefweb(timeout=0.6)
            if wrapper is not None:
                self._http_json("POST", "/api/player/stop", timeout=1.5)
            elif self.paths.find_foobar_exe() is not None and self._cli_playing:
                self._run_cli(["/stop"])
            self._cli_playing = False
            self._active_project_id = None
            self._active_source_key = None
            self._active_file_path = None
            return self.status()

    def seek(self, position_sec: float) -> dict[str, Any]:
        pos = max(0.0, float(position_sec))
        with self._lock:
            wrapper = self._probe_beefweb(timeout=0.6)
            if wrapper is not None:
                self._http_json("POST", "/api/player", {"position": pos}, timeout=1.5)
                updated = self._probe_beefweb(timeout=0.8)
                return self._format_beefweb_status(updated) if updated else self.status()
            return self.status()

    def set_volume(self, volume: float) -> dict[str, Any]:
        vol = max(0.0, min(1.0, float(volume)))
        with self._lock:
            self._cli_volume = vol
            wrapper = self._probe_beefweb(timeout=0.6)
            if wrapper is not None:
                player_data = wrapper.get("player") or {}
                vol_val, muted = linear_to_player_volume(vol, player_data.get("volume"))
                self._http_json("POST", "/api/player", {"volume": vol_val, "isMuted": muted}, timeout=1.5)
                updated = self._probe_beefweb(timeout=0.8)
                return self._format_beefweb_status(updated) if updated else self.status()
            return self.status()

    def set_loop(self, enabled: bool) -> dict[str, Any]:
        loop_on = bool(enabled)
        with self._lock:
            self._cli_loop = loop_on
            wrapper = self._probe_beefweb(timeout=0.6)
            if wrapper is not None:
                player_data = wrapper.get("player") or {}
                payload = self._resolve_loop_mode_payload(player_data, loop_on)
                self._http_json("POST", "/api/player", payload, timeout=1.5)
                updated = self._probe_beefweb(timeout=0.8)
                return self._format_beefweb_status(updated) if updated else self.status()
            if self.paths.find_foobar_exe() is not None:
                self._run_cli([f'/command:{"Repeat (track)" if loop_on else "Default"}'])
            return self.status()

    def shutdown(self) -> None:
        with self._lock:
            try:
                wrapper = self._probe_beefweb(timeout=0.4)
                if wrapper is not None:
                    self._http_json("POST", "/api/player/stop", timeout=0.8)
            except Exception:
                pass
            if self._proc is not None and self._proc.poll() is None:
                exe = self.paths.find_foobar_exe()
                if exe is not None and exe.is_file():
                    try:
                        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
                        subprocess.run(
                            [str(exe), "/exit"],
                            cwd=str(exe.parent),
                            stdin=subprocess.DEVNULL,
                            stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL,
                            shell=False,
                            timeout=2.5,
                            creationflags=creationflags,
                            check=False,
                        )
                    except Exception:
                        pass
                if self._proc.poll() is None:
                    try:
                        self._proc.terminate()
                        self._proc.wait(timeout=2.0)
                    except Exception:
                        try:
                            self._proc.kill()
                        except Exception:
                            pass
            self._proc = None
            self._cli_playing = False
            self._active_project_id = None
            self._active_source_key = None
            self._active_file_path = None
