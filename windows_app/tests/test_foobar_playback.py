import json
import shutil
import subprocess
import tempfile
import threading
import unittest
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from app.config import AppPaths
from app.foobar_engine import (
    FoobarError,
    FoobarPlaybackEngine,
    linear_to_player_volume,
    player_volume_to_linear,
)
from app.llama_manager import LlamaServerManager
from app.server import create_server
from tests.test_unit_projects_and_lyrics import make_minimal_wav


class _MockBeefwebState:
    def __init__(self, use_options_only: bool = False) -> None:
        self.use_options_only = use_options_only
        self.playlists = [
            {"id": "p0", "index": 0, "title": "Default", "isCurrent": True, "itemCount": 1, "totalTime": 120.0, "items": ["C:\\user_music\\keep_me.flac"]},
        ]
        self.playback_state = "stopped"
        self.playback_mode = 0
        self.playback_modes = [
            "Default",
            "Repeat (playlist)",
            "Repeat (track)",
            "Random",
            "Shuffle (tracks)",
        ]
        self.position = 0.0
        self.duration = 185.0
        self.volume_db = 0.0
        self.is_muted = False
        self.active_playlist_id = "p0"
        self.active_index = 0
        self.requests: list[tuple[str, str, dict | None]] = []

    def player_payload(self) -> dict:
        player: dict = {
            "info": {"name": "foobar2000", "title": "foobar2000 v2.26.3", "version": "2.26.3", "pluginVersion": "0.10"},
            "playbackState": self.playback_state,
            "volume": {"type": "db", "min": -100.0, "max": 0.0, "value": self.volume_db, "isMuted": self.is_muted},
            "activeItem": {
                "playlistId": self.active_playlist_id,
                "playlistIndex": 0,
                "index": self.active_index,
                "position": self.position,
                "duration": self.duration,
            },
        }
        if self.use_options_only:
            player["options"] = [
                {"id": "playbackOrder", "name": "Playback order", "type": "enum", "value": self.playback_mode, "enumNames": self.playback_modes}
            ]
        else:
            player["playbackMode"] = self.playback_mode
            player["playbackModes"] = self.playback_modes
        return {"player": player}


def _make_beefweb_handler(state: _MockBeefwebState):
    class _MockBeefwebHandler(BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):
            pass

        def _send(self, code: int, payload: dict | None = None) -> None:
            if payload is None:
                self.send_response(code)
                self.end_headers()
                return
            raw = json.dumps(payload).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self):
            if self.path == "/api/player":
                state.requests.append(("GET", self.path, None))
                self._send(200, state.player_payload())
                return
            if self.path == "/api/playlists":
                state.requests.append(("GET", self.path, None))
                out = [
                    {k: v for k, v in pl.items() if k != "items"}
                    for pl in state.playlists
                ]
                self._send(200, {"playlists": out})
                return
            self._send(404)

        def do_POST(self):
            length = int(self.headers.get("Content-Length") or "0")
            body = json.loads(self.rfile.read(length).decode("utf-8")) if length > 0 else None
            state.requests.append(("POST", self.path, body))

            if self.path == "/api/playlists/add":
                title = (body or {}).get("title") or "New Playlist"
                set_cur = bool((body or {}).get("setCurrent"))
                if set_cur:
                    for pl in state.playlists:
                        pl["isCurrent"] = False
                new_pl = {
                    "id": f"p{len(state.playlists)}",
                    "index": len(state.playlists),
                    "title": title,
                    "isCurrent": set_cur,
                    "itemCount": 0,
                    "totalTime": 0.0,
                    "items": [],
                }
                state.playlists.append(new_pl)
                self._send(200, {k: v for k, v in new_pl.items() if k != "items"})
                return

            if self.path.startswith("/api/playlists/") and self.path.endswith("/clear"):
                pl_id = urllib.parse.unquote(self.path.split("/")[3])
                for pl in state.playlists:
                    if pl["id"] == pl_id:
                        pl["items"] = []
                        pl["itemCount"] = 0
                self._send(204)
                return

            if self.path.startswith("/api/playlists/") and self.path.endswith("/items/add"):
                pl_id = urllib.parse.unquote(self.path.split("/")[3])
                items = (body or {}).get("items") or []
                for pl in state.playlists:
                    if pl["id"] == pl_id:
                        pl["items"].extend(items)
                        pl["itemCount"] = len(pl["items"])
                self._send(204)
                return

            if self.path.startswith("/api/player/play/"):
                parts = self.path.split("/")
                state.active_playlist_id = urllib.parse.unquote(parts[4])
                state.active_index = int(parts[5])
                state.playback_state = "playing"
                state.position = 0.0
                self._send(204)
                return

            if self.path == "/api/player/play":
                state.playback_state = "playing"
                self._send(204)
                return

            if self.path == "/api/player/pause":
                state.playback_state = "paused"
                self._send(204)
                return

            if self.path == "/api/player/stop":
                state.playback_state = "stopped"
                state.position = 0.0
                self._send(204)
                return

            if self.path == "/api/player" and isinstance(body, dict):
                if "volume" in body:
                    state.volume_db = float(body["volume"])
                if "isMuted" in body:
                    state.is_muted = bool(body["isMuted"])
                if "position" in body:
                    state.position = float(body["position"])
                if "playbackMode" in body:
                    state.playback_mode = int(body["playbackMode"])
                if isinstance(body.get("options"), list):
                    for opt in body["options"]:
                        if opt.get("id") == "playbackOrder":
                            state.playback_mode = int(opt["value"])
                self._send(204)
                return

            self._send(404)

    return _MockBeefwebHandler


class _MockAiHandler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass

    def do_GET(self):
        if self.path == "/health":
            raw = json.dumps({"status": "ok"}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
            return
        self.send_response(404)
        self.end_headers()

    def do_POST(self):
        if self.path == "/v1/chat/completions":
            raw = json.dumps(
                {
                    "model": "mock-qwen3-4b",
                    "choices": [{"message": {"role": "assistant", "content": "Neon echoes fade on wet glass"}}],
                }
            ).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
            return
        self.send_response(404)
        self.end_headers()


class TestFoobar2000PlaybackIntegration(unittest.TestCase):
    def test_loopback_guard_volume_math_and_beefweb_config(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            paths = AppPaths.from_root(Path(tmp) / "SongwriterAI")
            paths.ensure_managed_dirs()
            paths.foobar_dir.mkdir(parents=True, exist_ok=True)
            (paths.foobar_dir / "foobar2000.exe").write_bytes(b"MZ-stub")

            with self.assertRaises(FoobarError):
                FoobarPlaybackEngine(paths, beefweb_base_url="http://192.168.1.55:8880", auto_launch=False)

            marker = paths.ensure_foobar_portable_marker()
            cfg_path = paths.ensure_foobar_beefweb_config()
            self.assertIsNotNone(marker)
            self.assertTrue(marker.is_file())
            self.assertIsNotNone(cfg_path)
            cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
            self.assertEqual(cfg["port"], 8880)
            self.assertFalse(cfg["allowRemote"])
            self.assertFalse(cfg["authRequired"])

            db_full, muted_full = linear_to_player_volume(1.0, {"type": "db", "min": -100.0, "max": 0.0})
            self.assertEqual(db_full, 0.0)
            self.assertFalse(muted_full)
            db_half, _ = linear_to_player_volume(0.5, {"type": "db", "min": -100.0, "max": 0.0})
            self.assertAlmostEqual(player_volume_to_linear({"type": "db", "min": -100.0, "max": 0.0, "value": db_half}), 0.5, places=2)
            lin_val, muted_zero = linear_to_player_volume(0.0, {"type": "linear", "min": 0.0, "max": 100.0})
            self.assertEqual(lin_val, 0.0)
            self.assertTrue(muted_zero)

    def test_end_to_end_playback_api_and_options_mode_and_auto_stop(self) -> None:
        bw_state = _MockBeefwebState(use_options_only=True)
        bw_server = ThreadingHTTPServer(("127.0.0.1", 0), _make_beefweb_handler(bw_state))
        bw_port = bw_server.server_address[1]
        threading.Thread(target=bw_server.serve_forever, daemon=True).start()

        ai_server = ThreadingHTTPServer(("127.0.0.1", 0), _MockAiHandler)
        ai_port = ai_server.server_address[1]
        threading.Thread(target=ai_server.serve_forever, daemon=True).start()

        try:
            with tempfile.TemporaryDirectory() as tmp:
                paths = AppPaths.from_root(Path(tmp) / "SongwriterAI")
                paths.ensure_managed_dirs()
                paths.llama_dir.mkdir(parents=True, exist_ok=True)
                (paths.llama_dir / "llama-server.exe").write_bytes(b"stub")
                paths.default_model_path().write_bytes(b"GGUF-stub")
                paths.foobar_dir.mkdir(parents=True, exist_ok=True)
                (paths.foobar_dir / "foobar2000.exe").write_bytes(b"MZ-stub")
                dll_dir = paths.foobar_dir / "profile" / "user-components-x64" / "foo_beefweb"
                dll_dir.mkdir(parents=True, exist_ok=True)
                (dll_dir / "foo_beefweb.dll").write_bytes(b"MZ-dll-stub")

                llama_mgr = LlamaServerManager(paths, host="127.0.0.1", port=ai_port)
                foobar_eng = FoobarPlaybackEngine(paths, beefweb_base_url=f"http://127.0.0.1:{bw_port}", auto_launch=False)
                httpd, _ctx = create_server(paths=paths, host="127.0.0.1", port=0, llama_mgr=llama_mgr, foobar_engine=foobar_eng)
                app_port = httpd.server_address[1]
                threading.Thread(target=httpd.serve_forever, daemon=True).start()

                try:
                    base = f"http://127.0.0.1:{app_port}"

                    # 1. Create project & upload instrumental + reference
                    req = urllib.request.Request(
                        f"{base}/api/projects",
                        data=json.dumps({"title": "Foobar Session"}).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    )
                    with urllib.request.urlopen(req) as resp:
                        proj = json.loads(resp.read().decode("utf-8"))
                    pid = proj["id"]

                    inst_req = urllib.request.Request(
                        f"{base}/api/projects/{pid}/instrumental",
                        data=make_minimal_wav(),
                        headers={"X-Filename": "beat_master.wav", "X-Audio-Type": "audio/wav"},
                        method="POST",
                    )
                    with urllib.request.urlopen(inst_req) as resp:
                        self.assertEqual(resp.status, 200)

                    ref_req = urllib.request.Request(
                        f"{base}/api/projects/{pid}/references",
                        data=make_minimal_wav(),
                        headers={"X-Filename": "vocal_ref.wav", "X-Audio-Type": "audio/wav"},
                        method="POST",
                    )
                    with urllib.request.urlopen(ref_req) as resp:
                        proj = json.loads(resp.read().decode("utf-8"))
                    rid = proj["audioReferences"][0]["id"]

                    # 2. Play instrumental via Foobar2000 Beefweb with offset, volume, and loop=True
                    play_req = urllib.request.Request(
                        f"{base}/api/playback/play",
                        data=json.dumps(
                            {
                                "projectId": pid,
                                "sourceType": "instrumental",
                                "offset": 14.5,
                                "volume": 0.5,
                                "loop": True,
                            }
                        ).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    )
                    with urllib.request.urlopen(play_req) as resp:
                        snap = json.loads(resp.read().decode("utf-8"))
                    self.assertEqual(snap["engine"], "foobar2000-beefweb")
                    self.assertTrue(snap["beefwebConnected"])
                    self.assertEqual(snap["playbackState"], "playing")
                    self.assertEqual(snap["activeSourceKey"], "instrumental")
                    self.assertTrue(snap["loop"])
                    self.assertAlmostEqual(snap["position"], 14.5, places=1)
                    self.assertAlmostEqual(snap["volume"], 0.5, places=2)
                    # Dedicated SongwriterAI playlist was created; user's Default playlist untouched!
                    self.assertEqual(bw_state.playlists[0]["items"], ["C:\\user_music\\keep_me.flac"])
                    self.assertEqual(bw_state.playlists[1]["title"], "SongwriterAI")

                    # 3. Pause, Seek, Volume, Loop off, Resume
                    with urllib.request.urlopen(urllib.request.Request(f"{base}/api/playback/pause", method="POST")) as resp:
                        self.assertEqual(json.loads(resp.read().decode("utf-8"))["playbackState"], "paused")

                    seek_req = urllib.request.Request(
                        f"{base}/api/playback/seek",
                        data=json.dumps({"position": 42.25}).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    )
                    with urllib.request.urlopen(seek_req) as resp:
                        self.assertAlmostEqual(json.loads(resp.read().decode("utf-8"))["position"], 42.25, places=2)

                    vol_req = urllib.request.Request(
                        f"{base}/api/playback/volume",
                        data=json.dumps({"volume": 0.8}).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    )
                    with urllib.request.urlopen(vol_req) as resp:
                        self.assertAlmostEqual(json.loads(resp.read().decode("utf-8"))["volume"], 0.8, places=2)

                    loop_req = urllib.request.Request(
                        f"{base}/api/playback/loop",
                        data=json.dumps({"loop": False}).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    )
                    with urllib.request.urlopen(loop_req) as resp:
                        self.assertFalse(json.loads(resp.read().decode("utf-8"))["loop"])

                    with urllib.request.urlopen(urllib.request.Request(f"{base}/api/playback/resume", method="POST")) as resp:
                        self.assertEqual(json.loads(resp.read().decode("utf-8"))["playbackState"], "playing")

                    # 4. Diagnostics shows Foobar2000 Feature integration passed + AI inference works concurrently
                    with urllib.request.urlopen(f"{base}/api/diagnostics") as resp:
                        diag = json.loads(resp.read().decode("utf-8"))
                    fb_comp = next(c for c in diag["components"] if "Foobar2000" in c["name"])
                    self.assertEqual(fb_comp["status"], "Feature integration passed")

                    ai_req = urllib.request.Request(
                        f"{base}/api/lyrics/generate",
                        data=json.dumps({"mode": "continue", "projectId": pid, "lyricsText": "[Verse 1]\nLate night drive"}).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    )
                    with urllib.request.urlopen(ai_req) as resp:
                        self.assertIn("Neon echoes", json.loads(resp.read().decode("utf-8"))["suggestions"][0])

                    # 5. Play Audio Reference -> Deleting Reference auto-stops Foobar2000
                    ref_play_req = urllib.request.Request(
                        f"{base}/api/playback/play",
                        data=json.dumps({"projectId": pid, "sourceType": "reference", "refId": rid, "volume": 0.9}).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    )
                    with urllib.request.urlopen(ref_play_req) as resp:
                        ref_snap = json.loads(resp.read().decode("utf-8"))
                    self.assertEqual(ref_snap["activeSourceKey"], f"ref:{rid}")
                    self.assertEqual(ref_snap["playbackState"], "playing")

                    with urllib.request.urlopen(urllib.request.Request(f"{base}/api/projects/{pid}/references/{rid}", method="DELETE")) as resp:
                        self.assertEqual(resp.status, 200)
                    with urllib.request.urlopen(f"{base}/api/playback/status") as resp:
                        after_del = json.loads(resp.read().decode("utf-8"))
                    self.assertEqual(after_del["playbackState"], "stopped")
                    self.assertIsNone(after_del["activeSourceKey"])
                finally:
                    httpd.shutdown()
                    httpd.server_close()
        finally:
            bw_server.shutdown()
            bw_server.server_close()
            ai_server.shutdown()
            ai_server.server_close()

    def test_app_js_live_dom_with_foobar2000_beefweb_and_ai(self) -> None:
        bw_state = _MockBeefwebState(use_options_only=False)
        bw_server = ThreadingHTTPServer(("127.0.0.1", 0), _make_beefweb_handler(bw_state))
        bw_port = bw_server.server_address[1]
        threading.Thread(target=bw_server.serve_forever, daemon=True).start()

        ai_server = ThreadingHTTPServer(("127.0.0.1", 0), _MockAiHandler)
        ai_port = ai_server.server_address[1]
        threading.Thread(target=ai_server.serve_forever, daemon=True).start()

        try:
            with tempfile.TemporaryDirectory() as tmp:
                paths = AppPaths.from_root(Path(tmp) / "SongwriterAI")
                paths.ensure_managed_dirs()
                paths.llama_dir.mkdir(parents=True, exist_ok=True)
                (paths.llama_dir / "llama-server.exe").write_bytes(b"stub")
                paths.default_model_path().write_bytes(b"GGUF-stub")
                paths.foobar_dir.mkdir(parents=True, exist_ok=True)
                (paths.foobar_dir / "foobar2000.exe").write_bytes(b"MZ-stub")
                dll_dir = paths.foobar_dir / "profile" / "user-components-x64" / "foo_beefweb"
                dll_dir.mkdir(parents=True, exist_ok=True)
                (dll_dir / "foo_beefweb.dll").write_bytes(b"MZ-dll-stub")

                real_static = Path(__file__).resolve().parents[1] / "app" / "static"
                shutil.copytree(real_static, paths.static_dir, dirs_exist_ok=True)

                llama_mgr = LlamaServerManager(paths, host="127.0.0.1", port=ai_port)
                foobar_eng = FoobarPlaybackEngine(paths, beefweb_base_url=f"http://127.0.0.1:{bw_port}", auto_launch=False)
                httpd, _ctx = create_server(paths=paths, host="127.0.0.1", port=0, llama_mgr=llama_mgr, foobar_engine=foobar_eng)
                app_port = httpd.server_address[1]
                threading.Thread(target=httpd.serve_forever, daemon=True).start()

                try:
                    base_url = f"http://127.0.0.1:{app_port}"
                    p2_req = urllib.request.Request(
                        f"{base_url}/api/projects",
                        data=json.dumps({"title": "Song Two"}).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    )
                    with urllib.request.urlopen(p2_req) as resp:
                        p2 = json.loads(resp.read().decode("utf-8"))
                    p2_id = p2["id"]

                    p_req = urllib.request.Request(
                        f"{base_url}/api/projects",
                        data=json.dumps({"title": "Song One"}).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    )
                    with urllib.request.urlopen(p_req) as resp:
                        p1 = json.loads(resp.read().decode("utf-8"))
                    p1_id = p1["id"]

                    inst_req = urllib.request.Request(
                        f"{base_url}/api/projects/{p1_id}/instrumental",
                        data=make_minimal_wav(),
                        headers={"X-Filename": "song_one_beat.wav", "X-Audio-Type": "audio/wav"},
                        method="POST",
                    )
                    with urllib.request.urlopen(inst_req) as resp:
                        self.assertEqual(resp.status, 200)

                    node_driver = r"""
const fs = require("fs");
const vm = require("vm");
const assert = require("assert");

const baseUrl = process.env.TEST_BASE_URL;
const appJsCode = fs.readFileSync(process.env.APP_JS_PATH, "utf8");
const p1Id = process.env.FIRST_PROJECT_ID;
const p2Id = process.env.SECOND_PROJECT_ID;

function makeClassList(initial = []) {
  const set = new Set(initial);
  return {
    add: (...c) => c.forEach((x) => String(x || "").split(/\s+/).filter(Boolean).forEach((t) => set.add(t))),
    remove: (...c) => c.forEach((x) => set.delete(x)),
    toggle: (c, force) => {
      if (force === undefined) {
        if (set.has(c)) set.delete(c);
        else set.add(c);
      } else if (force) set.add(c);
      else set.delete(c);
    },
    contains: (c) => set.has(c),
    _set: set,
  };
}

function fakeMatchesSelector(node, sel) {
  if (!node || !sel) return false;
  const parts = String(sel).trim().split(",").map((s) => s.trim()).filter(Boolean);
  for (const part of parts) {
    let rem = part;
    let ok = true;
    const attrMatches = [...rem.matchAll(/\[([^\]=]+)="([^"]*)"\]/g)];
    rem = rem.replace(/\[[^\]]+\]/g, "");
    for (const am of attrMatches) {
      if (node.getAttribute?.(am[1]) !== am[2]) { ok = false; break; }
    }
    if (!ok) continue;
    const idMatch = rem.match(/#([A-Za-z0-9_-]+)/);
    if (idMatch && node.id !== idMatch[1]) continue;
    const classMatches = [...rem.matchAll(/\.([A-Za-z0-9_-]+)/g)].map((m) => m[1]);
    if (classMatches.some((cls) => !node.classList?.contains(cls))) continue;
    const tagOnly = rem.replace(/#[A-Za-z0-9_-]+/g, "").replace(/\.[A-Za-z0-9_-]+/g, "").trim();
    if (tagOnly && String(node.tagName || "").toUpperCase() !== tagOnly.toUpperCase()) continue;
    return true;
  }
  return false;
}

const byId = {};
const docListeners = {};
const winListeners = {};

class FakeElement {
  constructor(tag, id = "") {
    this.tagName = tag.toUpperCase();
    this.id = id;
    this.value = "";
    this._textContent = "";
    this._innerHTML = "";
    this.title = "";
    this.disabled = false;
    this.children = [];
    this.parentElement = null;
    this.attributes = {};
    this.dataset = {};
    this.style = {
      setProperty: (k, v) => { this.style[k] = String(v); },
      getPropertyValue: (k) => (this.style[k] !== undefined ? String(this.style[k]) : ""),
    };
    this.classList = makeClassList();
    this.listeners = {};
    this.files = [];
    this.selectionStart = 0;
    this.selectionEnd = 0;
    this.volume = 1;
    this.loop = false;
    this.paused = true;
    this.src = "";
    this.currentTime = 0;
    this.duration = 185;
    this.playbackRate = 1;
    this.defaultPlaybackRate = 1;
    this.offsetWidth = 215;
    this.offsetHeight = 380;
    this.scrollHeight = 54;
    if (id) byId[id] = this;
  }
  get className() { return Array.from(this.classList._set).join(" "); }
  set className(v) {
    this.classList._set.clear();
    String(v || "").split(/\s+/).filter(Boolean).forEach((t) => this.classList._set.add(t));
  }
  get textContent() {
    if (this._textContent === "" && this.children && this.children.length > 0) {
      return this.children.map((c) => c.textContent).join("");
    }
    return this._textContent;
  }
  set textContent(v) { this._textContent = v == null ? "" : String(v); }
  get innerHTML() { return this._innerHTML; }
  set innerHTML(v) {
    this._innerHTML = String(v);
    if (v === "") this.children = [];
  }
  append(...nodes) { nodes.forEach((n) => { if (n) { n.parentElement = this; this.children.push(n); } }); }
  appendChild(n) { if (n) { n.parentElement = this; this.children.push(n); } return n; }
  insertBefore(n, ref) {
    if (!n) return n;
    n.parentElement = this;
    const idx = this.children.indexOf(ref);
    if (idx === -1) this.children.push(n);
    else this.children.splice(idx, 0, n);
    return n;
  }
  addEventListener(type, fn) { if (!this.listeners[type]) this.listeners[type] = []; this.listeners[type].push(fn); }
  async dispatch(type, ev = {}) {
    const eventObj = { type, target: this, currentTarget: this, preventDefault() {}, stopPropagation() {}, ...ev };
    for (const h of this.listeners[type] || []) { await h(eventObj); }
  }
  setAttribute(k, v) {
    this.attributes[k] = String(v);
    if (k === "id") { this.id = String(v); byId[this.id] = this; }
    if (k.startsWith("data-")) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      this.dataset[camel] = String(v);
    }
  }
  getAttribute(k) { return this.attributes[k] ?? null; }
  removeAttribute(k) { delete this.attributes[k]; if (k === "src") this.src = ""; }
  focus() { if (typeof fakeDocument !== "undefined") fakeDocument.activeElement = this; }
  blur() { if (typeof fakeDocument !== "undefined" && fakeDocument.activeElement === this) fakeDocument.activeElement = null; }
  click() {}
  select() {}
  closest(sel) { return fakeMatchesSelector(this, sel) ? this : null; }
  remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter((c) => c !== this); }
  load() {}
  play() { this.paused = false; return Promise.resolve(); }
  pause() { this.paused = true; }
  setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; }
  getBoundingClientRect() { return { left: 0, top: 0, width: this.clientWidth || 480, height: 300 }; }
  contains(node) {
    if (!node) return false;
    if (node === this) return true;
    for (const ch of this.children || []) {
      if (ch === node || (typeof ch.contains === "function" && ch.contains(node))) return true;
    }
    return false;
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = (n) => {
      for (const ch of n.children || []) {
        if (fakeMatchesSelector(ch, sel)) out.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}

function reg(tag, id, extra = {}) {
  const el = new FakeElement(tag, id);
  if (extra.hidden) el.classList.add("hidden");
  if (extra.value !== undefined) el.value = extra.value;
  if (extra.textContent !== undefined) el.textContent = extra.textContent;
  byId[id] = el;
  return el;
}

[
  ["button", "btnToggleSetup"], ["button", "btnCloseSetup"], ["div", "drawerBackdrop", { hidden: true }],
  ["div", "studioLayout"], ["aside", "panelSetup"], ["div", "setupResizeHandle"], ["select", "projectSelect"], ["button", "btnNewProject"],
  ["div", "projectError", { hidden: true }],
  ["input", "briefTitle"], ["div", "titleLockItem", { hidden: true }], ["span", "titleLockText"],
  ["button", "btnClearTitleLock", { hidden: true }],
  ["input", "inputManualBpm"], ["input", "inputManualKey"],
  ["div", "bpmLockItem", { hidden: true }], ["span", "bpmLockText"], ["button", "btnClearBpmLock", { hidden: true }],
  ["div", "keyLockItem", { hidden: true }], ["span", "keyLockText"], ["button", "btnClearKeyLock", { hidden: true }],
  ["section", "centerStage"], ["div", "lyricColumn"], ["div", "sheetsStage"],
  ["div", "sheetCard-sheet-1"], ["div", "sheetBar-sheet-1"],
  ["button", "btnAddLyricSheet"], ["span", "sheetCountBadge", { textContent: "2/3" }],
  ["button", "lyricWidthResizeHandle"], ["div", "dockAnchor"],
  ["details", "mainInstDetails"], ["details", "refDetails"], ["details", "imgDetails"], ["div", "mainInstCard", { hidden: true }],
  ["button", "btnMainCardPlayPause"], ["span", "mainCardName"], ["button", "btnMainCardLyrics"],
  ["span", "mainCardTimeCurrent", { textContent: "00:00" }], ["input", "mainCardSeekSlider", { value: "0" }],
  ["span", "mainCardTimeDuration", { textContent: "00:00" }],
  ["button", "mainCardVibeBtn"], ["textarea", "mainCardVibeInput", { hidden: true }],
  ["label", "audioUploadLabel"], ["input", "audioFileInput"], ["button", "btnRemoveAudio", { hidden: true }], ["div", "audioStatus"],
  ["span", "refCountBadge", { hidden: true }], ["input", "refFileInput"], ["label", "refUploadLabel"], ["div", "refStatus"], ["div", "refList"],
  ["label", "imgUploadLabel"], ["input", "imgFileInput"], ["button", "btnRemoveImg", { hidden: true }], ["div", "imgStatus"],
  ["div", "artworkThumbStage", { hidden: true }], ["button", "artworkThumbBtn", { hidden: true }], ["img", "artworkThumbImg"], ["div", "imgVibeText", { hidden: true }],
  ["div", "artworkModal", { hidden: true }], ["button", "btnCloseArtworkModal"], ["div", "artworkFullStage"], ["img", "artworkFullImg"],
  ["div", "artworkModalTopMeta", { hidden: true }],
  ["div", "artworkModalTitleRow"], ["button", "artworkModalTitle"], ["input", "artworkModalTitleInput", { hidden: true }],
  ["div", "artworkModalMetaList"], ["div", "artworkModalFilenameRow"], ["div", "artworkModalFilename"],
  ["div", "artworkModalDescRow"], ["div", "artworkModalVibe"], ["button", "artworkModalDescText"],
  ["textarea", "artworkModalDescInput", { hidden: true }], ["span", "artworkModalDims", { hidden: true }],
  ["div", "lyricistModal", { hidden: true }], ["button", "btnCloseLyricistModal"],
  ["div", "lyricistListView"], ["button", "btnStartCreateLyricist"],
  ["div", "lyricistEmpty"], ["div", "lyricistList", { hidden: true }], ["div", "lyricistLimitHint", { hidden: true }],
  ["div", "lyricistFormView", { hidden: true }], ["button", "btnLyricistBack"],
  ["h2", "lyricistFormTitle", { textContent: "Create a Lyricist" }],
  ["input", "inputLyricistName"], ["button", "btnPersonalityHelp"],
  ["span", "personalityCharCount", { textContent: "0/240" }], ["div", "personalityHelpBox", { hidden: true }],
  ["textarea", "inputLyricistPersonality"], ["span", "lyricistRefsCount", { hidden: true }],
  ["button", "btnBrowseLyricist"], ["button", "btnNewLyricistLyrics"],
  ["div", "lyricistRefsList", { hidden: true }], ["div", "lyricistFormError", { hidden: true }],
  ["button", "btnSaveLyricist", { textContent: "Create Lyricist" }],
  ["div", "lyricistBrowseView", { hidden: true }], ["button", "btnBrowseBack"],
  ["div", "browseLyricsError", { hidden: true }],
  ["button", "btnBrowseTabLyrics"], ["button", "btnBrowseTabSongs"],
  ["button", "btnBrowseUploadFiles"], ["input", "inputLyricistTxtFiles"], ["input", "inputBrowseSearch"],
  ["div", "browseLyricsTabPanel"], ["div", "browseCardsGrid"],
  ["button", "btnAddOrWriteNewLyrics"],
  ["div", "browseSongsTabPanel", { hidden: true }], ["div", "browseSongsEmpty"],
  ["div", "browseSongsGrid", { hidden: true }],
  ["button", "btnBrowseConfirmApply", { textContent: "Apply" }],
  ["div", "lyricistNewLyricsView", { hidden: true }], ["button", "btnNewLyricsBack"],
  ["h2", "newLyricsViewTitle", { textContent: "Add lyrics" }],
  ["textarea", "inputNewRefText"], ["div", "newLyricsError", { hidden: true }],
  ["button", "btnNewLyricsConfirmOk", { textContent: "OK" }],
  ["textarea", "lyricsEditor"], ["div", "lockedBar", { hidden: true }], ["span", "lockedCount"], ["div", "lockedList"],
  ["button", "btnUndo"], ["button", "btnRedo"], ["button", "btnSave"], ["span", "saveStatus"],
  ["button", "btnLockSelection"], ["button", "btnLyricsPreview"], ["button", "btnExportTxt"], ["div", "headerLyricistBar", { hidden: true }],
  ["div", "lyricContextMenu", { hidden: true }],
  ["button", "ctxCut"], ["button", "ctxCopy"], ["button", "ctxPaste"], ["button", "ctxSelectAll"],
  ["button", "ctxGenerateNext"], ["button", "ctxRewriteSelection"], ["button", "ctxSuggestRhymes"], ["button", "ctxLockLine"],
  ["div", "cowriterDock"], ["button", "btnMinimizeDock"], ["button", "floatingMagicDockBtn", { hidden: true }],
  ["div", "cowriterDropdown", { hidden: true }], ["button", "btnToggleCowriterDropdown"], ["button", "btnCloseDropdown"],
  ["input", "inputCustomBtnLabel"], ["textarea", "inputCustomBtnInstruction"],
  ["button", "btnAddCustomAiButton"], ["div", "customButtonsError", { hidden: true }],
  ["div", "customButtonsManageList", { hidden: true }],
  ["div", "dockDirectError", { hidden: true }],
  ["div", "aiError", { hidden: true }], ["div", "aiThinking", { hidden: true }],
  ["div", "suggestionsWrap", { hidden: true }], ["div", "suggestionsList"], ["button", "btnClearSuggestions"],
  ["div", "dockChipsRow"], ["span", "dockCustomChips"],
  ["div", "dockScrollTrack"], ["div", "dockScrollThumb"],
  ["button", "btnOpenLyricist", { textContent: "+ Lyricist" }],
  ["input", "aiInstruction"], ["button", "btnDockSend"], ["span", "llamaBadge"],
  ["audio", "audioPlayer"], ["button", "btnPlayPause"], ["span", "btnPlayPauseIcon"], ["span", "btnPlayPauseLabel", { textContent: "Play" }], ["span", "playerTrackName"],
  ["input", "seekBar", { value: "0" }], ["span", "timeCurrent"], ["span", "timeDuration"],
  ["input", "volumeBar", { value: "1" }], ["button", "btnToggleLoop"],
  ["div", "tab-studio"], ["div", "tab-diagnostics", { hidden: true }],
  ["tbody", "diagTableBody"], ["pre", "diagReportPre"], ["div", "diagActionMessage", { hidden: true }],
  ["button", "btnCopyDiagTop"], ["button", "btnCopyDiag"], ["button", "btnRefreshDiag"],
  ["button", "btnExportSourceReview"], ["button", "btnTestInference"], ["button", "btnCleanTemp"],
  ["div", "exportModal", { hidden: true }], ["button", "btnCloseExportModal"],
  ["button", "btnExportModeZip"], ["button", "btnExportModeSeparate"],
  ["div", "exportArchiveField"], ["input", "inputExportArchiveName"],
  ["select", "selectExportTextFormat", { value: "txt" }], ["input", "inputExportCustomExt", { hidden: true }],
  ["input", "exportSelectAll"], ["span", "exportSelectedSummary"],
  ["div", "exportItemsList"], ["div", "exportModalError", { hidden: true }],
  ["button", "btnCancelExport"], ["button", "btnConfirmExport"],
  ["select", "diagModelSelect"], ["button", "btnSwitchModel"], ["button", "btnRefreshModels"],
].forEach(([t, id, ex]) => reg(t, id, ex));

byId["dockChipsRow"].clientWidth = 480;
byId["dockChipsRow"].scrollWidth = 960;
byId["dockChipsRow"].scrollLeft = 0;

const s1Wrap = new FakeElement("div");
s1Wrap.className = "editor-wrap";
s1Wrap.append(byId["lyricsEditor"], byId["lyricWidthResizeHandle"]);
byId["sheetCard-sheet-1"].className = "sheet-card active";
byId["sheetCard-sheet-1"].append(byId["sheetBar-sheet-1"], s1Wrap);
byId["sheetsStage"].className = "sheets-stage";
byId["sheetsStage"].appendChild(byId["sheetCard-sheet-1"]);
byId["mainInstCard"].append(
  byId["btnMainCardPlayPause"], byId["mainCardName"], byId["btnMainCardLyrics"],
  byId["btnRemoveAudio"], byId["mainCardTimeCurrent"], byId["mainCardSeekSlider"],
  byId["mainCardTimeDuration"], byId["mainCardVibeBtn"], byId["mainCardVibeInput"]
);
byId["btnPlayPause"].append(byId["btnPlayPauseIcon"], byId["btnPlayPauseLabel"]);

const dockChips = ["continue", "rewrite", "rhymes", "hook", "shorten", "emotion"].map((action) => {
  const b = new FakeElement("button");
  b.setAttribute("data-action", action);
  b.classList.add("dock-chip");
  return b;
});

const fakeBody = new FakeElement("body", null);
const fakeDocument = {
  body: fakeBody,
  activeElement: null,
  getElementById: (id) => byId[id] || null,
  createElement: (tag) => new FakeElement(tag, null),
  querySelectorAll: (sel) => {
    if (sel === ".dock-chip, #btnDockSend") return [...dockChips, byId["btnDockSend"]];
    if (sel === ".dock-chip") return dockChips;
    return [];
  },
  querySelector: () => null,
  addEventListener: (type, fn) => { if (!docListeners[type]) docListeners[type] = []; docListeners[type].push(fn); },
  execCommand: () => false,
};

const fakeStorage = {};
const fakeWindow = {
  innerWidth: 1280,
  innerHeight: 800,
  location: { href: baseUrl },
  localStorage: {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(fakeStorage, k) ? fakeStorage[k] : null),
    setItem: (k, v) => { fakeStorage[k] = String(v); },
    removeItem: (k) => { delete fakeStorage[k]; },
  },
  navigator: { clipboard: { writeText: async () => {}, readText: async () => "" } },
  addEventListener: (type, fn) => { if (!winListeners[type]) winListeners[type] = []; winListeners[type].push(fn); },
  Audio: class extends FakeElement { constructor() { super("audio"); } },
  fetch: (url, opts) => fetch(url.startsWith("http") ? url : `${baseUrl}${url}`, opts),
  setTimeout, clearTimeout, setInterval, clearInterval,
};

vm.runInNewContext(appJsCode, {
  window: fakeWindow,
  document: fakeDocument,
  navigator: fakeWindow.navigator,
  localStorage: fakeWindow.localStorage,
  Audio: fakeWindow.Audio,
  fetch: fakeWindow.fetch,
  URL,
  Blob,
  setTimeout, clearTimeout, setInterval, clearInterval,
  console,
  encodeURIComponent, decodeURIComponent,
  Number, String, Boolean, Set, Array, Object, RegExp, Math, Date, Promise, Error, Float32Array, Float64Array,
});

(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const waitUntil = async (fn, maxMs = 8000) => {
    const deadline = Date.now() + maxMs;
    while (Date.now() < deadline) {
      if (await fn()) return true;
      await sleep(25);
    }
    return Boolean(await fn());
  };

  for (const fn of docListeners["DOMContentLoaded"] || []) {
    await fn({});
  }

  // Ensure Song One (with song_one_beat.wav instrumental) is loaded deterministically
  if (byId["projectSelect"].value !== p1Id) {
    byId["projectSelect"].value = p1Id;
    await byId["projectSelect"].dispatch("change", { target: { value: p1Id } });
  }

  // Wait for project + Foobar2000 Beefweb status to populate cleanly
  await waitUntil(() => !byId["btnPlayPause"].disabled && byId["btnPlayPause"].title.includes("Foobar2000"));
  assert.strictEqual(byId["btnPlayPause"].disabled, false);

  // Play triggers /api/playback/play
  await byId["btnPlayPause"].dispatch("click");
  await waitUntil(() => byId["btnPlayPauseLabel"].textContent === "Pause");
  assert.strictEqual(byId["btnPlayPauseLabel"].textContent, "Pause");

  // Seek & Volume & Loop
  byId["seekBar"].value = "28";
  await byId["seekBar"].dispatch("input");
  byId["volumeBar"].value = "0.6";
  await byId["volumeBar"].dispatch("input");
  await byId["btnToggleLoop"].dispatch("click");

  let pbSnap = null;
  await waitUntil(async () => {
    pbSnap = await (await fetch(`${baseUrl}/api/playback/status`)).json();
    return pbSnap.loop === true && Math.abs(pbSnap.volume - 0.6) < 0.02 && pbSnap.position >= 27.0;
  });
  assert.strictEqual(pbSnap.loop, true);
  assert.ok(Math.abs(pbSnap.volume - 0.6) < 0.02);
  assert.ok(pbSnap.position >= 27.0);

  // Verify AI generation works while Foobar2000 is playing
  byId["aiInstruction"].value = "Continue verse";
  await byId["btnDockSend"].dispatch("click");
  await waitUntil(() => byId["lyricsEditor"].value.includes("Neon echoes fade on wet glass"));
  assert.ok(
    byId["lyricsEditor"].value.includes("Neon echoes fade on wet glass"),
    `Expected AI line in editor, got: ${byId["lyricsEditor"].value}`
  );

  // Switch project -> automatically stops Foobar2000 playback!
  await byId["projectSelect"].dispatch("change", { target: { value: p2Id } });
  await waitUntil(async () => {
    pbSnap = await (await fetch(`${baseUrl}/api/playback/status`)).json();
    return pbSnap.playbackState === "stopped" && pbSnap.activeSourceKey === null;
  });
  assert.strictEqual(pbSnap.playbackState, "stopped");
  assert.strictEqual(pbSnap.activeSourceKey, null);

  console.log("FOOBAR_DOM_TESTS_PASSED");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
"""
                    import os
                    env = dict(os.environ)
                    env["TEST_BASE_URL"] = base_url
                    env["APP_JS_PATH"] = str(paths.static_dir / "app.js")
                    env["FIRST_PROJECT_ID"] = p1_id
                    env["SECOND_PROJECT_ID"] = p2_id
                    proc = subprocess.run(["node", "-e", node_driver], env=env, capture_output=True, text=True, check=False)
                    self.assertEqual(proc.returncode, 0, f"Node Foobar DOM test failed:\nSTDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}")
                    self.assertIn("FOOBAR_DOM_TESTS_PASSED", proc.stdout)
                finally:
                    httpd.shutdown()
                    httpd.server_close()
        finally:
            bw_server.shutdown()
            bw_server.server_close()
            ai_server.shutdown()
            ai_server.server_close()
