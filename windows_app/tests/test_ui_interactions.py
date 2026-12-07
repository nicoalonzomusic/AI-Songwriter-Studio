import hashlib
import io
import json
import math
import shutil
import subprocess
import tempfile
import threading
import unittest
import urllib.request
import zipfile
from html.parser import HTMLParser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from app.config import AppPaths
from app.llama_manager import LlamaServerManager
from app.server import create_server


class _DomInspectorParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.inputs: dict[str, dict[str, str]] = {}
        self.buttons: dict[str, dict[str, str]] = {}
        self.in_context_menu = False
        self.context_depth = 0
        self.context_items: list[str] = []
        self._capture_btn_text = False
        self._current_btn_buf: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attr_map = {k: (v or "") for k, v in attrs}
        el_id = attr_map.get("id", "")
        classes = attr_map.get("class", "").split()

        if tag == "input" and el_id:
            self.inputs[el_id] = attr_map
        if tag == "button" and el_id:
            self.buttons[el_id] = attr_map

        if tag == "div" and el_id == "lyricContextMenu":
            self.in_context_menu = True
            self.context_depth = 1
            return

        if self.in_context_menu:
            if tag == "div":
                self.context_depth += 1
                if "context-sep" in classes:
                    self.context_items.append("---")
            elif tag == "button":
                self._capture_btn_text = True
                self._current_btn_buf = []

    def handle_data(self, data: str) -> None:
        if self._capture_btn_text:
            self._current_btn_buf.append(data)

    def handle_endtag(self, tag: str) -> None:
        if self._capture_btn_text and tag == "button":
            self.context_items.append("".join(self._current_btn_buf).strip())
            self._capture_btn_text = False
            self._current_btn_buf = []
        elif self.in_context_menu and tag == "div":
            self.context_depth -= 1
            if self.context_depth <= 0:
                self.in_context_menu = False


class _MockUiLlamaHandler(BaseHTTPRequestHandler):
    recorded_modes: list[dict] = []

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
            length = int(self.headers.get("Content-Length") or "0")
            payload = json.loads(self.rfile.read(length).decode("utf-8"))
            _MockUiLlamaHandler.recorded_modes.append(payload)
            user_content = ""
            for msg in payload.get("messages") or []:
                if msg.get("role") == "user":
                    user_content = str(msg.get("content") or "")
            if "Update visible Sheet 1 and Sheet 2 together" in user_content:
                reply_content = "[SHEET:sheet-1]\n[APPLY:REPLACE_ALL]\nSheet One Updated Verse\n[SHEET:sheet-2]\n[APPLY:REPLACE_ALL]\nSheet Two Updated Chorus\n[SHEET:sheet-3]\n[APPLY:REPLACE_ALL]\nMinimized Should Not Apply"
            elif "Rewrite the whole chorus into 4 bold unrhymed lines" in user_content:
                reply_content = "[APPLY:REPLACE_ALL]\n[Chorus]\nCrimson thunder under streetlights\nNo more waiting for the morning\nSilent static in the radio\nHolding fast through empty avenues"
            elif "DIRECT USER PROMPT MODE" in user_content or "CUSTOM AI BUTTON MODE" in user_content:
                reply_content = "[APPLY:APPEND]\n[Bridge]\nWet neon traces silver static down the lane"
            else:
                reply_content = "Shining down the open lane"
            raw = json.dumps(
                {
                    "model": "mock-qwen3-4b",
                    "choices": [{"message": {"content": reply_content}}],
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


class TestUiPlaceholdersUnlockAndContextMenu(unittest.TestCase):
    def test_html_and_preview_placeholders_and_exact_menu_order(self) -> None:
        win_root = Path(__file__).resolve().parents[1]
        index_html = (win_root / "app" / "static" / "index.html").read_text(encoding="utf-8")
        parser = _DomInspectorParser()
        parser.feed(index_html)

        self.assertEqual(parser.inputs["briefTitle"]["placeholder"], "Song title")
        self.assertEqual(parser.inputs["inputManualBpm"]["placeholder"], "93")
        self.assertEqual(parser.inputs["inputManualKey"]["placeholder"], "C")
        self.assertEqual(
            parser.inputs["aiInstruction"]["placeholder"],
            "Ask AI to write or change lyrics...",
        )
        self.assertIn("btnClearBpmLock", parser.buttons)
        self.assertIn("btnClearKeyLock", parser.buttons)
        self.assertNotIn("btnClearTempoLock", parser.buttons)

        # Verify Main Instrumental, Audio References, and Image Reference upload boxes & folder icons
        self.assertIn('<span>Upload Audio</span>\n              <span class="upload-subtext">(Any File)</span>', index_html)
        self.assertIn(
            '<span>Upload Audio</span>\n                <span class="upload-subtext">(MP3, WAV, M4A)</span>',
            index_html,
        )
        self.assertIn(
            '<span>Upload Artwork</span>\n                <span class="upload-subtext">(Any Image)</span>',
            index_html,
        )
        self.assertEqual(index_html.count('class="upload-folder-icon"'), 3)

        # Verify Window 1, Window 2, Window 3 (Reference lyrics & songs) & Window 4 (Add lyrics) match requirements
        for required_copy in (
            "+ Lyricist",
            "Save a lyrics persona to guide how AI writes.",
            "Create a Lyricist",
            "Build a Lyricist from lyrics that capture a voice",
            "No Lyricists yet",
            "Name your Lyricist",
            "0/240",
            "Describe how this Lyricist should write, including themes, tone, references and rules",
            "Add reference lyrics",
            "Browse",
            "New lyrics",
            "Reference lyrics &amp; songs",
            "Lyrics",
            "Songs",
            'placeholder="Search lyrics"',
            "Add or write new lyrics",
            ">Apply</button>",
            "Add lyrics",
            'placeholder="Paste a piece of lyrics that captures the voice..."',
            ">OK</button>",
            "Apply 1 or multiple Lyricist personas at once (unlimited saved in library).",
        ):
            self.assertIn(required_copy, index_html)
        for required_id in (
            'id="dockChipsRow"',
            'id="dockCustomChips"',
            'id="dockScrollTrack"',
            'id="dockScrollThumb"',
            'id="inputCustomBtnLabel"',
            'id="inputCustomBtnInstruction"',
            'id="btnAddCustomAiButton"',
            'id="customButtonsManageList"',
            'id="dockDirectError"',
            'id="refCountBadge"',
            'id="setupResizeHandle"',
            'id="headerLyricistBar"',
            'id="centerStage"',
            'id="lyricColumn"',
            'id="dockAnchor"',
            'id="lyricWidthResizeHandle"',
            'id="artworkThumbStage"',
            'id="artworkFullStage"',
            'id="artworkModalFilename"',
            'id="mainInstDetails"',
            'id="mainInstCard"',
            'id="btnMainCardPlayPause"',
            'id="mainCardSeekSlider"',
            'id="mainCardVibeBtn"',
            'id="mainCardVibeInput"',
            'id="btnMainCardLyrics"',
            'id="btnAddLyricSheet"',
            'id="sheetCountBadge"',
            'id="sheetsStage"',
            'id="sheetCard-sheet-1"',
            'id="sheetBar-sheet-1"',
        ):
            self.assertIn(required_id, index_html)
        for required_popup_text in (
            "<summary>Make your own button</summary>",
            'placeholder="Title"',
            'placeholder="AI directions for the button"',
            ">+ Add Button</button>",
            'id="btnCloseDropdown" class="tempo-unlock-btn cowriter-close-x"',
            'title="Create a custom AI button"',
        ):
            self.assertIn(required_popup_text, index_html)
        for removed_popup_text in (
            "Mode:",
            "Alternatives",
            ">Close</button>",
            "Custom AI Buttons (Added buttons run through Qwen3-4B using their button text)",
            "Button text (e.g. Finish Chorus, Darker Verse, Add Wordplay...)",
            "Optional extra AI direction...",
            "Song Brief &amp; Accepted References",
            "First person (I)",
            "Emotional Direction",
            'id="briefSubject"',
            'id="briefPerspective"',
            'id="briefEmotion"',
            'id="suggestionsWrap"',
            'id="aiThinking"',
            'id="aiError"',
        ):
            self.assertNotIn(removed_popup_text, index_html)
        for removed_id in ('id="tempoFallbackText"', 'id="tempoLockStatus"', 'id="titleLockStatus"', 'id="estimatedBpmKey"'):
            self.assertNotIn(removed_id, index_html)
        self.assertIn('<label for="inputManualBpm" class="group-title">BPM</label>', index_html)
        self.assertIn('<label for="inputManualKey" class="group-title">Key</label>', index_html)
        for removed_label in ("BPM &amp; Key", ">Manual BPM<", ">Manual Key<", ">Song Title<"):
            self.assertNotIn(removed_label, index_html)
        self.assertLess(index_html.index('class="lyric-header"'), index_html.index('id="lyricColumn"'))
        self.assertLess(index_html.index('id="btnLockSelection"'), index_html.index('id="lyricColumn"'))
        self.assertIn('id="btnBrowseConfirmApply" class="browse-apply-btn is-incomplete"', index_html)
        self.assertNotIn("+ Co-writer", index_html)
        self.assertNotIn('class="lyricist-new-badge"', index_html)

        # Verify subtext styling, expanded dock top padding, non-overlapping draggable gray line, col-resize handle, header lyricists, and solid no-blink Apply/OK
        styles_css = (win_root / "app" / "static" / "styles.css").read_text(encoding="utf-8")
        self.assertIn(".upload-subtext {\n  font-family: var(--font-sans);\n  font-size: 7px;\n  font-weight: 400;\n  color: #71717a;", styles_css)
        self.assertIn(".dock-input::placeholder {\n  color: #71717a;", styles_css)
        self.assertIn("padding: 16px 14px 10px 14px;", styles_css)
        self.assertIn("scrollbar-width: none;", styles_css)
        self.assertIn(".dock-scroll-track {", styles_css)
        self.assertIn(".browse-apply-btn.is-incomplete", styles_css)
        self.assertIn(".setup-resize-handle {", styles_css)
        self.assertIn("cursor: col-resize;", styles_css)
        self.assertIn(".header-lyricist-bar {", styles_css)
        self.assertIn("transition: none;", styles_css)
        self.assertIn(".lyricist-submit-btn:hover,\n.lyricist-submit-btn:active {\n  background: #f4f3ef;", styles_css)
        self.assertIn(".browse-apply-btn:hover,\n.browse-apply-btn:active {\n  background: #f4f3ef;", styles_css)
        self.assertIn('<meta name="color-scheme" content="dark" />', index_html)
        self.assertIn('<meta name="darkreader-lock" />', index_html)
        self.assertIn("color-scheme: dark;", styles_css)
        self.assertIn("color-scheme: only light;", styles_css)
        self.assertIn("forced-color-adjust: none;", styles_css)

        expected_menu = [
            "Cut",
            "Copy",
            "Paste",
            "Select all",
            "Generate next line",
            "---",
            "Rewrite selection",
            "Suggest rhymes",
            "Lock line",
            "---",
            "[Verse] Insert",
            "[Bridge] Insert",
            "[Chorus] Insert",
        ]
        self.assertEqual(parser.context_items, expected_menu)

        # Also check Studio Preview (src/App.tsx) matches exact placeholders, upload labels, Lyricist Windows 1-4 & menu order
        app_tsx_path = win_root.parent / "src" / "App.tsx"
        if app_tsx_path.is_file():
            tsx = app_tsx_path.read_text(encoding="utf-8")
            self.assertIn('placeholder="Song title"', tsx)
            self.assertIn('aria-label="Song title"', tsx)
            self.assertIn('placeholder="93"', tsx)
            self.assertIn('placeholder="C"', tsx)
            self.assertIn('placeholder="Ask AI to write or change lyrics..."', tsx)
            self.assertIn("clearPreviewBpm", tsx)
            self.assertIn("clearPreviewKey", tsx)
            self.assertIn("clearPreviewTitle", tsx)
            self.assertNotIn("clearPreviewTempoKey", tsx)
            self.assertNotIn("BPM &amp; Key", tsx)
            self.assertNotIn("Manual BPM", tsx)
            self.assertNotIn("Manual Key", tsx)
            self.assertNotIn(">Song Title<", tsx)
            self.assertIn('<label htmlFor="previewManualBpmInput" className="block text-xs text-zinc-200 font-semibold">\n                            BPM\n                          </label>', tsx)
            self.assertIn('<label htmlFor="previewManualKeyInput" className="block text-xs text-zinc-200 font-semibold">\n                            Key\n                          </label>', tsx)
            self.assertIn(
                '<span>Upload Audio</span>\n                            <span className="text-[7px] font-sans font-normal text-zinc-500 leading-tight">(Any File)</span>',
                tsx,
            )
            self.assertIn(
                '<span>Upload Audio</span>\n                          <span className="text-[7px] font-sans font-normal text-zinc-500 leading-tight">(MP3, WAV, M4A)</span>',
                tsx,
            )
            self.assertIn('title="Create a custom AI button"', tsx)
            self.assertIn("openPreviewCustomButtonEditor", tsx)
            self.assertIn("editingButtonTarget ? 'OK' : '+ Add Button'", tsx)
            self.assertNotIn("previewSuggestions", tsx)
            self.assertIn(
                '<span>Upload Artwork</span>\n                            <span className="text-[7px] font-sans font-normal text-zinc-500 leading-tight">(Any Image)</span>',
                tsx,
            )
            for preview_copy in (
                "+ Lyricist",
                "Save a lyrics persona to guide how AI writes.",
                "Create a Lyricist",
                "Build a Lyricist from lyrics that capture a voice",
                "No Lyricists yet",
                'placeholder="Name your Lyricist"',
                "{lyricistPersonalityDraft.length}/240",
                "Describe how this Lyricist should write, including themes, tone, references and rules",
                "Add reference lyrics",
                "Browse",
                "New lyrics",
                "Reference lyrics &amp; songs",
                "'Search songs' : 'Search lyrics'",
                "Add or write new lyrics",
                "Apply",
                "Add lyrics",
                'placeholder="Paste a piece of lyrics that captures the voice..."',
                "OK",
                "Apply 1 or multiple Lyricist personas at once (unlimited saved in library).",
                "Make your own button",
                'placeholder="Title"',
                'placeholder="AI directions for the button"',
                "+ Add Button",
                "dockScrollMetrics",
                "activeLyricistIds",
                "bg-[#27272c] text-[#71717a]",
                "cursor-col-resize",
                "Resize Setup sidebar",
                "summarizePreviewPersonality",
                "Active Lyricists in AI context",
            ):
                self.assertIn(preview_copy, tsx)
            for removed_preview_copy in (
                "Custom AI Buttons (Added buttons run through Qwen3-4B using their button text)",
                "Button text (e.g. Finish Chorus, Darker Verse, Add Wordplay...)",
                "Optional extra AI direction...",
                "Song Brief &amp; Accepted References",
                'placeholder="Subject"',
                'placeholder="Perspective"',
                'placeholder="Emotional direction"',
                "analyzed — applied to AI lyrics.",
            ):
                self.assertNotIn(removed_preview_copy, tsx)
            self.assertNotIn("bg-[#f4f3ef] text-zinc-950 hover:bg-zinc-200", tsx)
            self.assertNotIn("h-11 mt-1 rounded-full text-[13px] font-bold transition-colors", tsx)
            self.assertNotIn("h-11 rounded-full text-sm font-bold transition-colors", tsx)
            self.assertNotIn("h-11 rounded-full text-[13px] font-bold transition-colors", tsx)
            self.assertIn("colorScheme: 'only light'", tsx)
            self.assertIn("forcedColorAdjust: 'none'", tsx)
            self.assertIn("bg-[#f4f3ef] text-[#09090b] cursor-pointer", tsx)
            root_html = (win_root.parent / "index.html").read_text(encoding="utf-8")
            self.assertIn('<meta name="color-scheme" content="dark" />', root_html)
            self.assertIn('<meta name="darkreader-lock" />', root_html)
            root_css = (win_root.parent / "src" / "index.css").read_text(encoding="utf-8")
            self.assertIn("color-scheme: dark;", root_css)
            self.assertIn("['Verse', 'Bridge', 'Chorus'].map", tsx)
            self.assertIn("[{tag}] Insert", tsx)
            for item in ("Cut", "Copy", "Paste", "Select all", "Generate next line", "Rewrite selection", "Suggest rhymes", "Lock line"):
                self.assertIn(item, tsx)

    def test_app_js_live_dom_tempo_unlock_and_all_context_menu_actions(self) -> None:
        win_root = Path(__file__).resolve().parents[1]
        app_js_path = win_root / "app" / "static" / "app.js"

        _MockUiLlamaHandler.recorded_modes.clear()
        mock_llama = ThreadingHTTPServer(("127.0.0.1", 0), _MockUiLlamaHandler)
        mock_port = mock_llama.server_address[1]
        threading.Thread(target=mock_llama.serve_forever, daemon=True).start()

        try:
            with tempfile.TemporaryDirectory() as tmp:
                paths = AppPaths.from_root(Path(tmp) / "SongwriterAI")
                paths.ensure_managed_dirs()
                paths.llama_dir.mkdir(parents=True, exist_ok=True)
                (paths.llama_dir / "llama-server.exe").write_bytes(b"stub")
                paths.default_model_path().write_bytes(b"GGUF-stub")
                shutil.copytree(win_root / "app" / "static", paths.static_dir, dirs_exist_ok=True)

                llama_mgr = LlamaServerManager(paths, host="127.0.0.1", port=mock_port)
                httpd, _ = create_server(paths=paths, host="127.0.0.1", port=0, llama_mgr=llama_mgr)
                app_port = httpd.server_address[1]
                threading.Thread(target=httpd.serve_forever, daemon=True).start()

                try:
                    base_url = f"http://127.0.0.1:{app_port}"
                    node_driver = r"""
const fs = require("fs");
const vm = require("vm");
const assert = require("assert");

const baseUrl = process.env.TEST_BASE_URL;
const appJsCode = fs.readFileSync(process.env.APP_JS_PATH, "utf8");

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
    this.attributes = {};
    this.dataset = {};
    this.style = {
      setProperty: (k, v) => { this.style[k] = String(v); },
      getPropertyValue: (k) => (this.style[k] !== undefined ? String(this.style[k]) : ""),
    };
    this.classList = makeClassList();
    this.listeners = {};
    this.selectionStart = 0;
    this.selectionEnd = 0;
    this.volume = 1;
    this.loop = false;
    this.paused = true;
    this.src = "";
    this.currentTime = 0;
    this.duration = 0;
    this.offsetWidth = 215;
    this.offsetHeight = 380;
    this.scrollHeight = 54;
  }
  get className() {
    return Array.from(this.classList._set).join(" ");
  }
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
  set textContent(v) {
    this._textContent = v == null ? "" : String(v);
  }
  get innerHTML() { return this._innerHTML; }
  set innerHTML(v) {
    this._innerHTML = String(v);
    if (v === "") this.children = [];
  }
  append(...nodes) { this.children.push(...nodes); }
  appendChild(n) { this.children.push(n); return n; }
  insertBefore(n, ref) {
    const idx = this.children.indexOf(ref);
    if (idx === -1) this.children.push(n);
    else this.children.splice(idx, 0, n);
    return n;
  }
  addEventListener(type, fn) {
    if (!this.listeners[type]) this.listeners[type] = [];
    this.listeners[type].push(fn);
  }
  async dispatch(type, ev = {}) {
    const eventObj = {
      type,
      target: this,
      currentTarget: this,
      preventDefault() {},
      stopPropagation() {},
      ...ev,
    };
    const handlers = this.listeners[type] || [];
    for (const h of handlers) {
      await h(eventObj);
    }
  }
  setAttribute(k, v) {
    this.attributes[k] = String(v);
    if (k.startsWith("data-")) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      this.dataset[camel] = String(v);
    }
  }
  getAttribute(k) { return this.attributes[k] ?? null; }
  removeAttribute(k) {
    delete this.attributes[k];
    if (k === "src") this.src = "";
  }
  focus() {
    if (typeof fakeDocument !== "undefined") fakeDocument.activeElement = this;
  }
  blur() {
    if (typeof fakeDocument !== "undefined" && fakeDocument.activeElement === this) fakeDocument.activeElement = null;
  }
  click() {}
  select() {}
  closest(sel) {
    return fakeMatchesSelector(this, sel) ? this : null;
  }
  remove() {}
  load() {}
  play() { this.paused = false; return Promise.resolve(); }
  pause() { this.paused = true; }
  setSelectionRange(start, end) {
    this.selectionStart = start;
    this.selectionEnd = end;
  }
  getBoundingClientRect() { return { left: 0, top: 0, width: this.clientWidth || 480, height: this.clientHeight || 0 }; }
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
  querySelector(sel) {
    return this.querySelectorAll(sel)[0] || null;
  }
}

const byId = {};
function reg(tag, id, extra = {}) {
  const el = new FakeElement(tag, id);
  if (extra.hidden) el.classList.add("hidden");
  if (extra.value !== undefined) el.value = extra.value;
  if (extra.textContent !== undefined) el.textContent = extra.textContent;
  Object.entries(extra.attrs || {}).forEach(([k, v]) => el.setAttribute(k, v));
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
  ["div", "refActionChooser", { hidden: true }], ["button", "btnRefChooserClose"], ["button", "btnRefChooseRecord"], ["button", "btnRefChooseUpload"],
  ["div", "refRecorderCard", { hidden: true }], ["span", "refRecDot"], ["span", "refRecClock"], ["button", "btnRefRecZoomReset", { hidden: true }], ["span", "refRecScreenTag", { hidden: true }], ["button", "btnRefRecUndo"], ["button", "btnRefRecRedo"], ["button", "btnRefRecClose"],
  ["div", "refRecWaveWrap"], ["canvas", "refRecCanvas"], ["div", "refRecEmptyHint"], ["div", "refRecTrimStartHandle", { hidden: true }], ["div", "refRecTrimEndHandle", { hidden: true }],
  ["input", "refRecZoomPan", { hidden: true }],
  ["div", "refRecTrimMeta", { hidden: true }], ["span", "refRecTrimKept"], ["span", "refRecTrimRange"], ["div", "refRecError", { hidden: true }],
  ["button", "btnRefRecPunch", { hidden: true }], ["button", "btnRefRecScreenAudio"], ["circle", "refRecScreenCircle"], ["button", "btnRefRecCenter"], ["button", "btnRefRecDone"],
  ["div", "refRecContextMenu", { hidden: true }], ["button", "btnRefCtxCut"], ["button", "btnRefCtxCrossfade"], ["button", "btnRefCtxDelete"],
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
  ["div", "aiButtonHoldMenu", { hidden: true }],
  ["button", "btnAiHoldEdit", { textContent: "Edit" }],
  ["button", "btnAiHoldReset", { hidden: true, textContent: "Reset" }],
  ["button", "btnAiHoldDelete", { textContent: "Delete" }],
  ["button", "btnAiHoldUndo", { textContent: "Undo" }],
  ["div", "dockDirectError", { hidden: true }],
  ["div", "aiError", { hidden: true }], ["div", "aiThinking", { hidden: true }],
  ["div", "suggestionsWrap", { hidden: true }], ["div", "suggestionsList"], ["button", "btnClearSuggestions"],
  ["div", "dockChipsRow"], ["span", "dockCustomChips"],
  ["div", "dockScrollTrack"], ["div", "dockScrollThumb"],
  ["button", "btnOpenLyricist", { textContent: "+ Lyricist" }],
  ["input", "aiInstruction"], ["button", "btnDockSend"], ["span", "llamaBadge"],
  ["audio", "audioPlayer"], ["button", "btnPlayPause"], ["span", "btnPlayPauseIcon"], ["span", "btnPlayPauseLabel", { textContent: "Play" }], ["span", "playerTrackName"],
  ["input", "seekBar"], ["span", "timeCurrent"], ["span", "timeDuration"],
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
].forEach(([t, id, ex]) => reg(t, id, ex));

byId["btnSaveLyricist"].classList.add("is-incomplete");
byId["btnBrowseConfirmApply"].classList.add("is-incomplete");
byId["btnNewLyricsConfirmOk"].classList.add("is-incomplete");
byId["btnPlayPause"].classList.add("btn-player-gray");
byId["btnToggleLoop"].classList.add("btn-secondary");
byId["dockChipsRow"].clientWidth = 480;
byId["dockChipsRow"].scrollWidth = 960;
byId["dockChipsRow"].scrollLeft = 0;
byId["refRecWaveWrap"].clientWidth = 480;
byId["refRecWaveWrap"].clientHeight = 68;
byId["refRecCanvas"].clientWidth = 480;
byId["refRecCanvas"].clientHeight = 68;

// Build sheetCard-sheet-1 & mainInstCard realistic child hierarchy matching index.html
const s1Title = new FakeElement("span");
s1Title.className = "sheet-card-title";
s1Title.textContent = "Sheet 1";
const s1Actions = new FakeElement("div");
s1Actions.className = "sheet-card-actions";
const s1MinBtn = new FakeElement("button");
s1MinBtn.className = "sheet-card-btn sheet-min-btn";
s1MinBtn.setAttribute("data-sheet-id", "sheet-1");
s1MinBtn.textContent = "−";
const s1DelBtn = new FakeElement("button");
s1DelBtn.className = "sheet-card-btn sheet-del-btn";
s1DelBtn.setAttribute("data-sheet-id", "sheet-1");
s1DelBtn.textContent = "×";
s1Actions.append(s1MinBtn, s1DelBtn);
byId["sheetBar-sheet-1"].append(s1Title, s1Actions);
const s1Wrap = new FakeElement("div");
s1Wrap.className = "editor-wrap";
s1Wrap.append(byId["lyricsEditor"], byId["lyricWidthResizeHandle"]);
byId["sheetCard-sheet-1"].className = "sheet-card active";
byId["sheetCard-sheet-1"].append(byId["sheetBar-sheet-1"], s1Wrap);
byId["sheetsStage"].className = "sheets-stage";
byId["sheetsStage"].appendChild(byId["sheetCard-sheet-1"]);
byId["mainInstCard"].append(
  byId["btnMainCardPlayPause"],
  byId["mainCardName"],
  byId["btnMainCardLyrics"],
  byId["btnRemoveAudio"],
  byId["mainCardTimeCurrent"],
  byId["mainCardSeekSlider"],
  byId["mainCardTimeDuration"],
  byId["mainCardVibeBtn"],
  byId["mainCardVibeInput"]
);

byId["btnPlayPause"].append(byId["btnPlayPauseIcon"], byId["btnPlayPauseLabel"]);

byId["mainInstDetails"].open = true;
byId["refDetails"].open = true;
byId["imgDetails"].open = true;
byId["artworkModalDescInput"].scrollHeight = 76;

byId["browseCardsGrid"].appendChild(byId["btnAddOrWriteNewLyrics"]);
byId["artworkModalTitleRow"].append(byId["artworkModalTitle"], byId["artworkModalTitleInput"]);
byId["artworkModalVibe"].append(byId["artworkModalDescText"], byId["artworkModalDescInput"], byId["artworkModalDims"]);
byId["artworkModalFilenameRow"].appendChild(byId["artworkModalFilename"]);
byId["artworkModalDescRow"].appendChild(byId["artworkModalVibe"]);
byId["artworkModalMetaList"].append(byId["artworkModalTitleRow"], byId["artworkModalFilenameRow"], byId["artworkModalDescRow"]);
const modalCardEl = new FakeElement("div");
modalCardEl.className = "lyricist-modal-card";
byId["lyricistModal"].querySelector = (sel) => (sel === ".lyricist-modal-card" ? modalCardEl : null);
byId["lyricistModal"].appendChild(modalCardEl);

const insertTags = ["Verse", "Bridge", "Chorus"].map((tag) => {
  const b = new FakeElement("button");
  b.setAttribute("data-tag", tag);
  return b;
});

const dockChips = ["continue", "rewrite", "rhymes", "hook", "shorten", "emotion"].map((action) => {
  const b = new FakeElement("button");
  b.setAttribute("data-action", action);
  b.classList.add("dock-chip");
  return b;
});

const docListeners = {};
const winListeners = {};
let osClipboard = "";
let clipboardReadBlocked = false;

const downloadedRecords = [];
const fakeDocument = {
  activeElement: null,
  body: {
    classList: makeClassList(),
    appendChild: (node) => {
      if (node && node.tagName === "A") {
        downloadedRecords.push({ href: node.href, download: node.download });
      }
      return node;
    },
  },
  getElementById: (id) => byId[id] || null,
  createElement: (tag) => new FakeElement(tag),
  querySelectorAll: (sel) => {
    if (sel === ".ctx-insert-tag") return insertTags;
    if (sel === ".dock-chip, #btnDockSend") return [...dockChips, byId["btnDockSend"]];
    if (sel === ".dock-chip") return dockChips;
    return [];
  },
  addEventListener: (type, fn) => {
    if (!docListeners[type]) docListeners[type] = [];
    docListeners[type].push(fn);
  },
  execCommand: () => false,
};

const fakeWindow = {
  innerWidth: 1280,
  innerHeight: 800,
  location: { href: baseUrl },
  addEventListener: (type, fn) => {
    if (!winListeners[type]) winListeners[type] = [];
    winListeners[type].push(fn);
  },
};

const fakeNavigator = {
  clipboard: {
    writeText: async (txt) => { osClipboard = String(txt); },
    readText: async () => {
      if (clipboardReadBlocked) throw new Error("NotAllowedError");
      return osClipboard;
    },
  },
};

const fakeStorage = {};
const fakeLocalStorage = {
  getItem: (k) => (Object.prototype.hasOwnProperty.call(fakeStorage, k) ? fakeStorage[k] : null),
  setItem: (k, v) => { fakeStorage[k] = String(v); },
  removeItem: (k) => { delete fakeStorage[k]; },
};

const fakeAudioSamples = new Float32Array(48000);
for (let i = 0; i < fakeAudioSamples.length; i++) {
  fakeAudioSamples[i] = Math.sin((i / 48000) * 440 * Math.PI * 2) * 0.5;
}
class FakeAudioContext {
  constructor() { this.state = "running"; this.sampleRate = 48000; this.currentTime = 0; }
  resume() { return Promise.resolve(); }
  close() { return Promise.resolve(); }
  createGain() { return { gain: { value: 1 }, connect() {}, disconnect() {} }; }
  createBuffer(ch, len, sr) {
    const bufs = Array.from({ length: ch }, () => new Float32Array(len));
    return { numberOfChannels: ch, length: len, sampleRate: sr, duration: len / sr, getChannelData: (c) => bufs[c] };
  }
  createBufferSource() {
    return { buffer: null, loop: false, onended: null, connect() {}, disconnect() {}, start() {}, stop() {} };
  }
  decodeAudioData() {
    return Promise.resolve({
      numberOfChannels: 1,
      length: fakeAudioSamples.length,
      sampleRate: 48000,
      duration: 1.0,
      getChannelData: () => fakeAudioSamples,
    });
  }
}
fakeWindow.AudioContext = FakeAudioContext;
const sandbox = {
  window: fakeWindow,
  document: fakeDocument,
  navigator: fakeNavigator,
  localStorage: fakeLocalStorage,
  URL: { createObjectURL: (b) => { sandbox.__lastBlob = b; return "blob:mock-export"; }, revokeObjectURL: () => {} },
  fetch: (url, opts) => fetch(url.startsWith("/") ? `${baseUrl}${url}` : url, opts),
  Audio: function () { return new FakeElement("audio"); },
  Uint8Array,
  ArrayBuffer,
  DataView,
  Blob,
  File,
  setTimeout,
  clearTimeout,
  console,
  encodeURIComponent,
  decodeURIComponent,
  Number,
  String,
  Boolean,
  Set,
  Array,
  Object,
  RegExp,
  Math,
  Date,
  Promise,
  Error,
  Float32Array,
  Float64Array,
};

vm.runInNewContext(appJsCode, sandbox);

(async () => {
  for (const fn of docListeners["DOMContentLoaded"] || []) {
    await fn();
  }

  // 0a. Exact Screenshot_2026_1.jpg default session state check:
  // Song Setup open, all 3 sections (Main Instrumental, Audio References, Image Reference) open, and 2 side-by-side sheets (2/3)
  assert.strictEqual(byId["studioLayout"].classList.contains("setup-collapsed"), false);
  assert.strictEqual(byId["mainInstDetails"].open, true);
  assert.strictEqual(byId["refDetails"].open, true);
  assert.strictEqual(byId["imgDetails"].open, true);
  assert.strictEqual(byId["sheetCountBadge"].textContent, "2/3");
  assert.strictEqual(byId["sheetsStage"].classList.contains("single-sheet"), false);
  assert.strictEqual(byId["sheetsStage"].children.length, 2);
  assert.strictEqual(byId["sheetsStage"].children[0].id, "sheetCard-sheet-1");
  assert.strictEqual(byId["sheetsStage"].children[1].id, "sheetCard-sheet-2");
  assert.strictEqual(byId["sheetBar-sheet-1"].classList.contains("hidden"), false);

  // 0b. Exact Screenshot_2026_2.jpg interactive transition check:
  // Collapse Main Instrumental -> collapse Audio References -> Upload Artwork in Image Reference -> reset back to clean open default
  byId["mainInstDetails"].open = false;
  await byId["mainInstDetails"].dispatch("toggle");
  byId["refDetails"].open = false;
  await byId["refDetails"].dispatch("toggle");
  const bootImgBytes = new Uint8Array(Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n"), Buffer.alloc(128, 30)]));
  bootImgBytes.name = "boot_artwork_preview.png";
  bootImgBytes.type = "image/png";
  await byId["imgFileInput"].dispatch("change", {
    target: { value: "boot_artwork_preview.png", files: [bootImgBytes] },
  });
  for (let i = 0; i < 40; i++) {
    if (!byId["artworkThumbStage"].classList.contains("hidden")) break;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.strictEqual(byId["mainInstDetails"].open, false);
  assert.strictEqual(byId["refDetails"].open, false);
  assert.strictEqual(byId["imgDetails"].open, true);
  assert.strictEqual(byId["inputManualBpm"].classList.contains("hidden"), false);
  assert.strictEqual(byId["inputManualKey"].classList.contains("hidden"), false);
  assert.strictEqual(byId["imgUploadLabel"].classList.contains("hidden"), true);
  assert.strictEqual(byId["btnRemoveImg"].classList.contains("hidden"), false);
  assert.strictEqual(byId["artworkThumbStage"].classList.contains("hidden"), false);
  assert.strictEqual(byId["sheetCountBadge"].textContent, "2/3");
  // Restore clean default before remaining workflow steps
  await byId["btnRemoveImg"].dispatch("click");
  for (let i = 0; i < 40; i++) {
    if (byId["artworkThumbStage"].classList.contains("hidden")) break;
    await new Promise((r) => setTimeout(r, 20));
  }
  byId["mainInstDetails"].open = true;
  await byId["mainInstDetails"].dispatch("toggle");
  byId["refDetails"].open = true;
  await byId["refDetails"].dispatch("toggle");

  // 1. Verify Manual BPM / Key Enter-to-lock replaces inputs IN PLACE without "(Locked)" or extra status text, and INDEPENDENT x buttons restore inputs
  const bpmEl = byId["inputManualBpm"];
  const keyEl = byId["inputManualKey"];
  const bpmItemEl = byId["bpmLockItem"];
  const bpmTextEl = byId["bpmLockText"];
  const clearBpmBtn = byId["btnClearBpmLock"];
  const keyItemEl = byId["keyLockItem"];
  const keyTextEl = byId["keyLockText"];
  const clearKeyBtn = byId["btnClearKeyLock"];

  bpmEl.value = "128 bpm";
  await bpmEl.dispatch("input");
  assert.strictEqual(clearBpmBtn.classList.contains("hidden"), true);
  assert.strictEqual(clearKeyBtn.classList.contains("hidden"), true);

  keyEl.value = "Am";
  await keyEl.dispatch("keydown", { key: "Enter" });
  assert.strictEqual(bpmEl.value, "128");
  assert.strictEqual(bpmEl.classList.contains("hidden"), true);
  assert.strictEqual(keyEl.classList.contains("hidden"), true);
  assert.strictEqual(bpmTextEl.textContent, "128 BPM");
  assert.strictEqual(keyTextEl.textContent, "Am");
  assert.ok(!bpmTextEl.textContent.includes("(Locked)"));
  assert.ok(!keyTextEl.textContent.includes("(Locked)"));
  assert.strictEqual(bpmItemEl.classList.contains("hidden"), false);
  assert.strictEqual(clearBpmBtn.classList.contains("hidden"), false);
  assert.strictEqual(keyItemEl.classList.contains("hidden"), false);
  assert.strictEqual(clearKeyBtn.classList.contains("hidden"), false);

  // Confirm persisted to backend
  let projs = await (await fetch(`${baseUrl}/api/projects`)).json();
  let pid = projs.projects[0].id;
  let saved = await (await fetch(`${baseUrl}/api/projects/${pid}`)).json();
  assert.strictEqual(saved.instrumental.manualBpm, "128");
  assert.strictEqual(saved.instrumental.manualKey, "Am");

  // Click BPM x button ONLY -> clears manualBpm, brings back inputManualBpm while KEEPING manualKey locked in place
  await clearBpmBtn.dispatch("click");
  assert.strictEqual(bpmEl.value, "");
  assert.strictEqual(bpmEl.classList.contains("hidden"), false);
  assert.strictEqual(keyEl.value, "Am");
  assert.strictEqual(keyEl.classList.contains("hidden"), true);
  assert.strictEqual(bpmItemEl.classList.contains("hidden"), true);
  assert.strictEqual(clearBpmBtn.classList.contains("hidden"), true);
  assert.strictEqual(keyItemEl.classList.contains("hidden"), false);
  assert.strictEqual(keyTextEl.textContent, "Am");
  assert.strictEqual(clearKeyBtn.classList.contains("hidden"), false);

  saved = await (await fetch(`${baseUrl}/api/projects/${pid}`)).json();
  assert.strictEqual(saved.instrumental.manualBpm, "");
  assert.strictEqual(saved.instrumental.manualKey, "Am");

  // Re-lock BPM ("93") while Am input is hidden -> preserves Am locked! Then click Key x button -> keeps BPM locked
  bpmEl.value = "93";
  await bpmEl.dispatch("keydown", { key: "Enter" });
  assert.strictEqual(bpmEl.classList.contains("hidden"), true);
  assert.strictEqual(keyEl.classList.contains("hidden"), true);
  assert.strictEqual(bpmTextEl.textContent, "93 BPM");
  assert.strictEqual(keyTextEl.textContent, "Am");

  await clearKeyBtn.dispatch("click");
  assert.strictEqual(bpmEl.value, "93");
  assert.strictEqual(bpmEl.classList.contains("hidden"), true);
  assert.strictEqual(keyEl.value, "");
  assert.strictEqual(keyEl.classList.contains("hidden"), false);
  assert.strictEqual(bpmItemEl.classList.contains("hidden"), false);
  assert.strictEqual(bpmTextEl.textContent, "93 BPM");
  assert.strictEqual(clearBpmBtn.classList.contains("hidden"), false);
  assert.strictEqual(keyItemEl.classList.contains("hidden"), true);
  assert.strictEqual(clearKeyBtn.classList.contains("hidden"), true);

  saved = await (await fetch(`${baseUrl}/api/projects/${pid}`)).json();
  assert.strictEqual(saved.instrumental.manualBpm, "93");
  assert.strictEqual(saved.instrumental.manualKey, "");

  // Clear remaining BPM lock -> both inputs return cleanly
  await clearBpmBtn.dispatch("click");
  assert.strictEqual(bpmEl.value, "");
  assert.strictEqual(keyEl.value, "");
  assert.strictEqual(bpmEl.classList.contains("hidden"), false);
  assert.strictEqual(keyEl.classList.contains("hidden"), false);
  assert.strictEqual(bpmItemEl.classList.contains("hidden"), true);
  assert.strictEqual(keyItemEl.classList.contains("hidden"), true);
  assert.strictEqual(clearBpmBtn.classList.contains("hidden"), true);
  assert.strictEqual(clearKeyBtn.classList.contains("hidden"), true);

  saved = await (await fetch(`${baseUrl}/api/projects/${pid}`)).json();
  assert.strictEqual(saved.instrumental.manualBpm, "");
  assert.strictEqual(saved.instrumental.manualKey, "");

  // Can input again cleanly after unlocking both via separate x buttons
  bpmEl.value = "110";
  keyEl.value = "Dm";
  await keyEl.dispatch("keydown", { key: "Enter" });
  assert.strictEqual(bpmTextEl.textContent, "110 BPM");
  assert.strictEqual(keyTextEl.textContent, "Dm");
  await clearBpmBtn.dispatch("click");
  await clearKeyBtn.dispatch("click");
  assert.strictEqual(bpmEl.value, "");
  assert.strictEqual(keyEl.value, "");

  // 2. Test EVERY right-click context menu item in lyrics editor
  const ed = byId["lyricsEditor"];
  ed.value = "Cold coffee on the kitchen floor\nWaiting by the open door";
  await ed.dispatch("input");

  // Select first line and open contextmenu
  ed.setSelectionRange(0, "Cold coffee on the kitchen floor".length);
  await ed.dispatch("contextmenu", { clientX: 120, clientY: 160 });
  await new Promise((r) => setTimeout(r, 15));

  assert.strictEqual(byId["lyricContextMenu"].classList.contains("hidden"), false);
  assert.strictEqual(byId["ctxCut"].disabled, false);
  assert.strictEqual(byId["ctxCopy"].disabled, false);
  assert.strictEqual(byId["ctxRewriteSelection"].disabled, false);

  // 2a. Copy
  await byId["ctxCopy"].dispatch("click");
  assert.strictEqual(osClipboard, "Cold coffee on the kitchen floor");
  assert.strictEqual(ed.value, "Cold coffee on the kitchen floor\nWaiting by the open door");

  // 2b. Select all
  await ed.dispatch("contextmenu", { clientX: 120, clientY: 160 });
  await new Promise((r) => setTimeout(r, 15));
  await byId["ctxSelectAll"].dispatch("click");
  assert.strictEqual(ed.selectionStart, 0);
  assert.strictEqual(ed.selectionEnd, ed.value.length);

  // 2c. Cut
  ed.setSelectionRange(0, "Cold coffee on the kitchen floor\n".length);
  await ed.dispatch("contextmenu", { clientX: 120, clientY: 160 });
  await new Promise((r) => setTimeout(r, 15));
  await byId["ctxCut"].dispatch("click");
  assert.strictEqual(ed.value, "Waiting by the open door");
  assert.strictEqual(osClipboard, "Cold coffee on the kitchen floor\n");
  assert.strictEqual(ed.selectionStart, 0);

  // 2d. Paste (both via OS clipboard AND with clipboard permission blocked fallback)
  ed.setSelectionRange(0, 0);
  await ed.dispatch("contextmenu", { clientX: 120, clientY: 160 });
  await new Promise((r) => setTimeout(r, 15));
  await byId["ctxPaste"].dispatch("click");
  assert.strictEqual(ed.value, "Cold coffee on the kitchen floor\nWaiting by the open door");

  clipboardReadBlocked = true;
  ed.setSelectionRange(ed.value.length, ed.value.length);
  await ed.dispatch("contextmenu", { clientX: 120, clientY: 160 });
  await new Promise((r) => setTimeout(r, 15));
  await byId["ctxPaste"].dispatch("click");
  assert.strictEqual(
    ed.value,
    "Cold coffee on the kitchen floor\nWaiting by the open doorCold coffee on the kitchen floor\n"
  );
  clipboardReadBlocked = false;

  // Reset clean 2 lines for AI + Lock + Insert tests
  ed.value = "Cold coffee on the kitchen floor\nWaiting by the open door";
  await ed.dispatch("input");

  const waitForAiDone = async () => {
    for (let i = 0; i < 60; i++) {
      if (!byId["btnDockSend"].disabled && String(byId["llamaBadge"].textContent || "").startsWith("Ready")) {
        return;
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error("Timed out waiting for AI completion; badge=" + byId["llamaBadge"].textContent);
  };

  // 2e. Generate next line -> applies directly to lyricsEditor WITHOUT opening cowriterDropdown!
  const beforeNextLine = ed.value;
  ed.setSelectionRange(ed.value.length, ed.value.length);
  await ed.dispatch("contextmenu", { clientX: 120, clientY: 160 });
  await new Promise((r) => setTimeout(r, 15));
  await byId["ctxGenerateNext"].dispatch("click");
  await waitForAiDone();
  assert.strictEqual(byId["dockDirectError"].classList.contains("hidden"), true);
  assert.strictEqual(byId["cowriterDropdown"].classList.contains("hidden"), true);
  assert.ok(ed.value.length > beforeNextLine.length);

  // 2f. Rewrite selection -> replaces selected passage directly WITHOUT opening cowriterDropdown!
  ed.value = "Cold coffee on the kitchen floor\nWaiting by the open door";
  ed.setSelectionRange(0, "Cold coffee on the kitchen floor".length);
  await ed.dispatch("contextmenu", { clientX: 120, clientY: 160 });
  await new Promise((r) => setTimeout(r, 15));
  await byId["ctxRewriteSelection"].dispatch("click");
  await waitForAiDone();
  assert.strictEqual(byId["dockDirectError"].classList.contains("hidden"), true);
  assert.strictEqual(byId["cowriterDropdown"].classList.contains("hidden"), true);
  assert.ok(ed.value.includes("Shining down the open lane"));
  assert.ok(ed.value.includes("Waiting by the open door"));

  // 2g. Suggest rhymes -> appends directly in lyricsEditor WITHOUT opening cowriterDropdown!
  ed.value = "Cold coffee on the kitchen floor\nWaiting by the open door";
  const beforeRhymes = ed.value;
  ed.setSelectionRange(ed.value.length, ed.value.length);
  await ed.dispatch("contextmenu", { clientX: 120, clientY: 160 });
  await new Promise((r) => setTimeout(r, 15));
  await byId["ctxSuggestRhymes"].dispatch("click");
  await waitForAiDone();
  assert.strictEqual(byId["dockDirectError"].classList.contains("hidden"), true);
  assert.strictEqual(byId["cowriterDropdown"].classList.contains("hidden"), true);
  assert.ok(ed.value.startsWith(beforeRhymes + "\n"));
  ed.value = "Cold coffee on the kitchen floor\nWaiting by the open door";

  // 2h. Lock line
  ed.setSelectionRange(5, 10);
  await ed.dispatch("contextmenu", { clientX: 120, clientY: 160 });
  await new Promise((r) => setTimeout(r, 15));
  await byId["ctxLockLine"].dispatch("click");
  assert.strictEqual(byId["lockedBar"].classList.contains("hidden"), false);
  assert.strictEqual(byId["lockedCount"].textContent, "1 locked");

  // 2i. [Verse] Insert, [Bridge] Insert, [Chorus] Insert
  for (const btn of insertTags) {
    ed.setSelectionRange(ed.value.length, ed.value.length);
    await ed.dispatch("contextmenu", { clientX: 120, clientY: 160 });
    await new Promise((r) => setTimeout(r, 15));
    await btn.dispatch("click");
  }
  assert.ok(ed.value.includes("[Verse 1]"));
  assert.ok(ed.value.includes("[Bridge]"));
  assert.ok(ed.value.includes("[Chorus]"));

  // 3. Verify Song Title Enter-to-lock replaces editable box IN PLACE inside rectangle (no "(Locked)", no above/below text)
  const titleEl = byId["briefTitle"];
  const titleLockItem = byId["titleLockItem"];
  const titleLockText = byId["titleLockText"];
  const clearTitleBtn = byId["btnClearTitleLock"];

  titleEl.value = "Neon Rain Over Broadway";
  await titleEl.dispatch("input");
  assert.strictEqual(titleEl.classList.contains("hidden"), false);
  assert.strictEqual(titleLockItem.classList.contains("hidden"), true);
  await titleEl.dispatch("keydown", { key: "Enter" });
  assert.strictEqual(titleEl.classList.contains("hidden"), true);
  assert.strictEqual(titleLockItem.classList.contains("hidden"), false);
  assert.strictEqual(titleLockText.textContent, "Neon Rain Over Broadway");
  assert.ok(!titleLockText.textContent.includes("(Locked)"));
  assert.strictEqual(clearTitleBtn.classList.contains("hidden"), false);

  saved = await (await fetch(`${baseUrl}/api/projects/${pid}`)).json();
  assert.strictEqual(saved.brief.title, "Neon Rain Over Broadway");

  await clearTitleBtn.dispatch("click");
  assert.strictEqual(titleEl.value, "");
  assert.strictEqual(titleEl.classList.contains("hidden"), false);
  assert.strictEqual(titleLockItem.classList.contains("hidden"), true);
  assert.strictEqual(clearTitleBtn.classList.contains("hidden"), true);
  assert.strictEqual(fakeDocument.activeElement, titleEl);
  saved = await (await fetch(`${baseUrl}/api/projects/${pid}`)).json();
  assert.strictEqual(saved.brief.title, "");

  titleEl.value = "Midnight Overpass";
  await titleEl.dispatch("keydown", { key: "Enter" });
  assert.strictEqual(titleEl.classList.contains("hidden"), true);
  assert.strictEqual(titleLockText.textContent, "Midnight Overpass");

  // 4. Verify full Lyricist Window 1 -> 2 -> 3 (Reference lyrics & songs) -> 4 (Add lyrics)
  // including unlimited text/image uploads, .txt edit + filename preservation, upper-right × delete, and multi-Lyricist switching
  function findChildDeep(node, pred) {
    if (!node || !Array.isArray(node.children)) return null;
    for (const c of node.children) {
      if (pred(c)) return c;
      const nested = findChildDeep(c, pred);
      if (nested) return nested;
    }
    return null;
  }

  const btnOpenLyricist = byId["btnOpenLyricist"];
  const lyricistModal = byId["lyricistModal"];
  const listView = byId["lyricistListView"];
  const formView = byId["lyricistFormView"];
  const browseView = byId["lyricistBrowseView"];
  const newLyricsView = byId["lyricistNewLyricsView"];

  await btnOpenLyricist.dispatch("click");
  assert.strictEqual(lyricistModal.classList.contains("hidden"), false);
  assert.strictEqual(listView.classList.contains("hidden"), false);
  assert.strictEqual(modalCardEl.classList.contains("is-subview"), false);
  assert.strictEqual(byId["lyricistEmpty"].classList.contains("hidden"), false);

  // Open Window 2
  await byId["btnStartCreateLyricist"].dispatch("click");
  assert.strictEqual(listView.classList.contains("hidden"), true);
  assert.strictEqual(formView.classList.contains("hidden"), false);
  assert.strictEqual(modalCardEl.classList.contains("is-subview"), true);
  assert.strictEqual(byId["personalityCharCount"].textContent, "0/240");
  assert.strictEqual(byId["btnSaveLyricist"].classList.contains("is-incomplete"), true);
  assert.strictEqual(byId["btnSaveLyricist"].style.backgroundColor, "#27272c");
  assert.strictEqual(byId["btnSaveLyricist"].style.colorScheme, "dark");

  // Toggle help button
  assert.strictEqual(byId["personalityHelpBox"].classList.contains("hidden"), true);
  await byId["btnPersonalityHelp"].dispatch("click");
  assert.strictEqual(byId["personalityHelpBox"].classList.contains("hidden"), false);

  // Fill Name & Personality (verify live char count + 240 clamp)
  byId["inputLyricistName"].value = "Noir Storyteller";
  await byId["inputLyricistName"].dispatch("input");
  const persTxt = "Poetic late-night city imagery, sparse punctuation, internal rhymes, no clichés";
  byId["inputLyricistPersonality"].value = persTxt;
  await byId["inputLyricistPersonality"].dispatch("input");
  assert.strictEqual(byId["personalityCharCount"].textContent, `${persTxt.length}/240`);
  assert.strictEqual(byId["btnSaveLyricist"].classList.contains("is-incomplete"), false);
  assert.strictEqual(byId["btnSaveLyricist"].style.backgroundColor, "#f4f3ef");
  assert.strictEqual(byId["btnSaveLyricist"].style.color, "#09090b");
  assert.strictEqual(byId["btnSaveLyricist"].style.colorScheme, "only light");

  // Open View 3 (Reference lyrics & songs)
  await byId["btnBrowseLyricist"].dispatch("click");
  assert.strictEqual(formView.classList.contains("hidden"), true);
  assert.strictEqual(browseView.classList.contains("hidden"), false);
  assert.strictEqual(modalCardEl.classList.contains("is-browse"), true);
  // Before any items are checked in Browse, Apply MUST stay dark gray (is-incomplete)
  assert.strictEqual(byId["btnBrowseConfirmApply"].classList.contains("is-incomplete"), true);

  // Switch to Songs tab, select a saved song card -> verify Apply turns solid cream without flicker, then unselect -> back to lyrics tab
  await byId["btnBrowseTabSongs"].dispatch("click");
  assert.strictEqual(byId["browseSongsTabPanel"].classList.contains("hidden"), false);
  assert.strictEqual(byId["browseSongsEmpty"].classList.contains("hidden"), true);
  assert.strictEqual(byId["browseSongsGrid"].children.length, 1);
  assert.strictEqual(byId["inputBrowseSearch"].placeholder, "Search songs");
  const songCard0 = byId["browseSongsGrid"].children[0];
  await songCard0.dispatch("click");
  assert.strictEqual(songCard0.classList.contains("selected"), true);
  assert.strictEqual(byId["btnBrowseConfirmApply"].classList.contains("is-incomplete"), false);
  assert.strictEqual(byId["btnBrowseConfirmApply"].style.backgroundColor, "#f4f3ef");
  assert.strictEqual(byId["btnBrowseConfirmApply"].style.color, "#09090b");
  assert.strictEqual(byId["btnBrowseConfirmApply"].style.colorScheme, "only light");
  await songCard0.dispatch("click");
  assert.strictEqual(songCard0.classList.contains("selected"), false);
  assert.strictEqual(byId["btnBrowseConfirmApply"].classList.contains("is-incomplete"), true);
  assert.strictEqual(byId["btnBrowseConfirmApply"].style.backgroundColor, "#27272c");

  await byId["btnBrowseTabLyrics"].dispatch("click");
  assert.strictEqual(byId["browseLyricsTabPanel"].classList.contains("hidden"), false);
  assert.strictEqual(byId["inputBrowseSearch"].placeholder, "Search lyrics");

  // Upload 15 mixed files (.txt, .lrc, .md, .rtf + SVG image) -> ALL 15 accepted with zero errors and Apply turns cream
  const txtFileInput = byId["inputLyricistTxtFiles"];
  const uploadBatch = [];
  for (let i = 1; i <= 12; i++) {
    const num = String(i).padStart(2, "0");
    const content = `\uFEFF[Verse]\nRaindrops tap window_${num}\nShadow walking down avenue_${num}`;
    uploadBatch.push({
      name: `song_${num}.txt`,
      size: content.length,
      type: "text/plain",
      arrayBuffer: async () => Buffer.from(content, "utf8"),
    });
  }
  uploadBatch.push({
    name: "chorus_sync.lrc",
    size: 48,
    type: "text/plain",
    arrayBuffer: async () => Buffer.from("[00:10.00]Gold neon reflects the rain", "utf8"),
  });
  uploadBatch.push({
    name: "notes.md",
    size: 40,
    type: "text/markdown",
    arrayBuffer: async () => Buffer.from("# Bridge\nHold onto midnight grace", "utf8"),
  });
  const svgStr = '<svg width="300" height="300" xmlns="http://www.w3.org/2000/svg"><text x="10" y="20">Velvet Alley</text></svg>';
  uploadBatch.push({
    name: "cover_mood.svg",
    size: svgStr.length,
    type: "image/svg+xml",
    arrayBuffer: async () => Buffer.from(svgStr, "utf8"),
  });

  await txtFileInput.dispatch("change", {
    target: { value: "multi", files: uploadBatch },
  });
  assert.strictEqual(byId["browseLyricsError"].classList.contains("hidden"), true);
  assert.strictEqual(byId["btnBrowseConfirmApply"].classList.contains("is-incomplete"), false);
  // 15 uploaded cards + 1 preserved "+ Add or write new lyrics" card = 16 children
  assert.strictEqual(byId["browseCardsGrid"].children.length, 16);

  // Search filtering in Reference lyrics & songs
  byId["inputBrowseSearch"].value = "song_05";
  await byId["inputBrowseSearch"].dispatch("input");
  assert.strictEqual(byId["browseCardsGrid"].children.length, 2); // add card + song_05.txt
  byId["inputBrowseSearch"].value = "";
  await byId["inputBrowseSearch"].dispatch("input");
  assert.strictEqual(byId["browseCardsGrid"].children.length, 16);

  // Edit uploaded song_05.txt via card Edit button -> opens Add lyrics -> OK keeps song_05.txt filename
  const card05 = byId["browseCardsGrid"].children.find(
    (c) => findChildDeep(c, (n) => n.textContent === "song_05.txt") !== null
  );
  assert.ok(card05);
  const edit05Btn = findChildDeep(card05, (n) => n.textContent === "Edit");
  await edit05Btn.dispatch("click");
  assert.strictEqual(newLyricsView.classList.contains("hidden"), false);
  assert.ok(byId["inputNewRefText"].value.includes("window_05"));
  byId["inputNewRefText"].value = "Edited storm line in song_05\nMidnight chimes keep us alive";
  await byId["btnNewLyricsConfirmOk"].dispatch("click");
  assert.strictEqual(browseView.classList.contains("hidden"), false);
  const updatedCard05 = byId["browseCardsGrid"].children.find(
    (c) => findChildDeep(c, (n) => n.textContent === "song_05.txt") !== null
  );
  assert.ok(updatedCard05);
  assert.ok(findChildDeep(updatedCard05, (n) => String(n.textContent).includes("Edited storm line in song_05")));

  // Delete 1 uploaded card using its upper-right × button -> drops from 15 to 14 cards (+1 add card = 15 children)
  const card01 = byId["browseCardsGrid"].children.find(
    (c) => findChildDeep(c, (n) => n.textContent === "song_01.txt") !== null
  );
  const del01Btn = findChildDeep(card01, (n) => n.textContent === "×");
  assert.ok(del01Btn);
  await del01Btn.dispatch("click");
  assert.strictEqual(byId["browseCardsGrid"].children.length, 15);

  // Click "+ Add or write new lyrics" -> opens empty Add lyrics (OK starts gray is-incomplete), typing turns OK cream
  await byId["btnAddOrWriteNewLyrics"].dispatch("click");
  assert.strictEqual(newLyricsView.classList.contains("hidden"), false);
  assert.strictEqual(byId["btnNewLyricsConfirmOk"].classList.contains("is-incomplete"), true);
  assert.strictEqual(byId["btnNewLyricsConfirmOk"].style.backgroundColor, "#27272c");
  byId["inputNewRefText"].value = "Sodium lights burn gold on wet concrete\nEvery step echoes the heartbeat";
  await byId["inputNewRefText"].dispatch("input");
  assert.strictEqual(byId["btnNewLyricsConfirmOk"].classList.contains("is-incomplete"), false);
  assert.strictEqual(byId["btnNewLyricsConfirmOk"].style.backgroundColor, "#f4f3ef");
  assert.strictEqual(byId["btnNewLyricsConfirmOk"].style.color, "#09090b");
  assert.strictEqual(byId["btnNewLyricsConfirmOk"].style.colorScheme, "only light");
  await byId["btnNewLyricsConfirmOk"].dispatch("click");
  assert.strictEqual(browseView.classList.contains("hidden"), false);
  assert.strictEqual(byId["browseCardsGrid"].children.length, 16); // 15 reference cards + add card

  // Click Apply -> attaches ALL 15 unlimited refs back to Create a Lyricist
  await byId["btnBrowseConfirmApply"].dispatch("click");
  assert.strictEqual(browseView.classList.contains("hidden"), true);
  assert.strictEqual(formView.classList.contains("hidden"), false);
  assert.strictEqual(byId["lyricistRefsCount"].textContent, "15 added");

  // Delete 1 chip on View 2 using upper-right × button -> drops to "14 added" (still > 12!)
  const firstChip = byId["lyricistRefsList"].children[0];
  const chipRemoveBtn = findChildDeep(firstChip, (n) => n.textContent === "×");
  assert.ok(chipRemoveBtn);
  await chipRemoveBtn.dispatch("click");
  assert.strictEqual(byId["lyricistRefsCount"].textContent, "14 added");

  // Click Create Lyricist -> saves, returns to list, auto-applies Noir Storyteller
  await byId["btnSaveLyricist"].dispatch("click");
  assert.strictEqual(formView.classList.contains("hidden"), true);
  assert.strictEqual(listView.classList.contains("hidden"), false);
  assert.strictEqual(btnOpenLyricist.textContent, "+ Lyricist · Noir Storyteller");

  // Verify generation across dock Continue with Noir Storyteller applies directly without opening popup
  bpmEl.value = "94";
  keyEl.value = "Dm";
  await keyEl.dispatch("keydown", { key: "Enter" });
  byId["llamaBadge"].textContent = "Ready";
  await dockChips[0].dispatch("click"); // Continue
  await waitForAiDone();
  assert.strictEqual(byId["cowriterDropdown"].classList.contains("hidden"), true);

  // Create a 2nd Lyricist (Personality + New lyrics button directly from View 2) and test across a 2nd song
  await btnOpenLyricist.dispatch("click");
  await byId["btnStartCreateLyricist"].dispatch("click");
  byId["inputLyricistName"].value = "Minimalist Hook Writer";
  await byId["inputLyricistName"].dispatch("input");
  byId["inputLyricistPersonality"].value = "Short 5-word hooks, punchy verbs, optimistic cadence";
  await byId["inputLyricistPersonality"].dispatch("input");
  await byId["btnNewLyricistLyrics"].dispatch("click");
  assert.strictEqual(newLyricsView.classList.contains("hidden"), false);
  byId["inputNewRefText"].value = "Run into the sunrise now\nNever look back down";
  await byId["inputNewRefText"].dispatch("click");
  await byId["btnNewLyricsConfirmOk"].dispatch("click");
  assert.strictEqual(formView.classList.contains("hidden"), false);
  await byId["btnSaveLyricist"].dispatch("click");
  assert.strictEqual(btnOpenLyricist.textContent, "+ Lyricist · Minimalist Hook Writer");

  // Create 2nd test song, apply BOTH Minimalist Hook Writer AND Noir Storyteller simultaneously!
  await byId["btnNewProject"].dispatch("click");
  assert.strictEqual(btnOpenLyricist.textContent, "+ Lyricist");
  await btnOpenLyricist.dispatch("click");
  const hookWriterCard = byId["lyricistList"].children.find(
    (c) => findChildDeep(c, (n) => n.textContent === "Minimalist Hook Writer") !== null
  );
  const noirCard = byId["lyricistList"].children.find(
    (c) => findChildDeep(c, (n) => n.textContent === "Noir Storyteller") !== null
  );
  assert.ok(hookWriterCard);
  assert.ok(noirCard);
  await findChildDeep(hookWriterCard, (n) => n.textContent === "Apply").dispatch("click");
  assert.strictEqual(btnOpenLyricist.textContent, "+ Lyricist · Minimalist Hook Writer");
  await findChildDeep(noirCard, (n) => n.textContent === "Apply").dispatch("click");
  assert.strictEqual(btnOpenLyricist.textContent, "+ Lyricist · Minimalist Hook Writer (+1)");
  await byId["btnCloseLyricistModal"].dispatch("click");

  // 5. Verify cursor-aware Continue mid-song + interactive gray bar drag + custom AI button from > dropdown!
  ed.value = "First line in the night\nBottom line far below";
  await ed.dispatch("input");
  ed.setSelectionRange("First line in the night".length, "First line in the night".length);
  await ed.dispatch("keyup");
  titleEl.value = "Sunrise Boulevard";
  await titleEl.dispatch("keydown", { key: "Enter" });

  // Interactive gray dock scrollbar drag scrolls dockChipsRow horizontally
  const trackEl = byId["dockScrollTrack"];
  const thumbEl = byId["dockScrollThumb"];
  await trackEl.dispatch("mousedown", { clientX: 40 });
  for (const fn of docListeners["mousemove"] || []) {
    await fn({ clientX: 200 });
  }
  for (const fn of docListeners["mouseup"] || []) {
    await fn({});
  }
  assert.ok(byId["dockChipsRow"].scrollLeft > 0);
  assert.ok(parseFloat(thumbEl.style.left) > 0);

  // Verify ALL 6 default dock buttons (Continue, Rewrite Selection, Suggest Rhymes, Write Hook, Shorten, Adjust Emotion) NEVER open cowriterDropdown
  assert.strictEqual(byId["cowriterDropdown"].classList.contains("hidden"), true);
  byId["llamaBadge"].textContent = "Ready";
  await dockChips[0].dispatch("click"); // Continue mid-song (at end of line 1) -> inserts under line 1 & keeps Bottom line!
  await waitForAiDone();
  assert.strictEqual(byId["cowriterDropdown"].classList.contains("hidden"), true);
  assert.ok(ed.value.includes("First line in the night\nShining down the open lane\nBottom line far below"));

  for (const defChip of dockChips.slice(1)) {
    ed.value = "First line in the night\nBottom line far below";
    ed.setSelectionRange(0, "First line in the night".length);
    byId["llamaBadge"].textContent = "Ready";
    await defChip.dispatch("click");
    await waitForAiDone();
    assert.strictEqual(byId["cowriterDropdown"].classList.contains("hidden"), true);
  }

  // Open popup ONLY via > button -> create >240 char custom button -> closes popup on + Add Button -> right-click button to edit with OK -> click executes directly!
  assert.strictEqual(byId["cowriterDropdown"].classList.contains("hidden"), true);
  await byId["btnToggleCowriterDropdown"].dispatch("click");
  assert.strictEqual(byId["cowriterDropdown"].classList.contains("hidden"), false);
  assert.strictEqual(byId["btnAddCustomAiButton"].textContent, "+ Add Button");

  const customInstrEl = byId["inputCustomBtnInstruction"];
  const longCustomDirections = "Emphasize wet pavement & distant sirens across midnight boulevards while keeping every image grounded in noir rain shadows, brass echoes, and reflective glass without repeating the existing chorus lines anywhere in the added verse section because this full paragraph exceeds two hundred forty characters easily.";
  assert.ok(longCustomDirections.length > 260);
  customInstrEl.scrollHeight = 112;
  customInstrEl.value = longCustomDirections;
  await customInstrEl.dispatch("input");
  assert.strictEqual(customInstrEl.style.height, "112px");
  byId["inputCustomBtnLabel"].value = "Darken imagery";
  await byId["btnAddCustomAiButton"].dispatch("click");
  assert.strictEqual(byId["cowriterDropdown"].classList.contains("hidden"), true);
  assert.strictEqual(byId["dockCustomChips"].children.length, 1);
  assert.strictEqual(byId["customButtonsManageList"].children.length, 1);
  assert.strictEqual(byId["dockCustomChips"].children[0].textContent, "Darken imagery");

  // Right-click created custom button -> opens popup pre-filled with Title & Directions and bottom button reads "OK"
  await byId["dockCustomChips"].children[0].dispatch("contextmenu");
  assert.strictEqual(byId["cowriterDropdown"].classList.contains("hidden"), false);
  assert.strictEqual(byId["inputCustomBtnLabel"].value, "Darken imagery");
  assert.strictEqual(byId["inputCustomBtnInstruction"].value, longCustomDirections);
  assert.strictEqual(byId["btnAddCustomAiButton"].textContent, "OK");

  const updatedCustomDirections = longCustomDirections + " Keep final cadence nocturnal.";
  byId["inputCustomBtnLabel"].value = "Darken Nocturnal";
  byId["inputCustomBtnInstruction"].value = updatedCustomDirections;
  await byId["btnAddCustomAiButton"].dispatch("click"); // Click OK -> saves edited Title & Directions & closes popup!
  assert.strictEqual(byId["cowriterDropdown"].classList.contains("hidden"), true);
  assert.strictEqual(byId["dockCustomChips"].children[0].textContent, "Darken Nocturnal");

  // Clicking > again opens clean Create mode (+ Add Button), then × closes cleanly
  await byId["btnToggleCowriterDropdown"].dispatch("click");
  assert.strictEqual(byId["btnAddCustomAiButton"].textContent, "+ Add Button");
  assert.strictEqual(byId["inputCustomBtnLabel"].value, "");
  await byId["btnCloseDropdown"].dispatch("click");
  assert.strictEqual(byId["cowriterDropdown"].classList.contains("hidden"), true);

  // Clicking created Custom Button MUST keep cowriterDropdown closed and append directly under last line!
  ed.value = "First line in the night\nBottom line far below";
  const beforeCustomLyrics = ed.value;
  byId["llamaBadge"].textContent = "Ready";
  await byId["dockCustomChips"].children[0].dispatch("click");
  await waitForAiDone();
  assert.strictEqual(byId["cowriterDropdown"].classList.contains("hidden"), true);
  assert.ok(ed.value.startsWith(beforeCustomLyrics + "\n"));
  assert.ok(ed.value.includes("Wet neon traces silver static down the lane"));

  // 6. Verify Song Setup right-edge drag ONLY expands right & clamps at 260px minimum
  const setupLayout = byId["studioLayout"];
  const setupVars = {};
  setupLayout.style.setProperty = (k, v) => { setupVars[k] = v; };
  const setupHandleEl = byId["setupResizeHandle"];
  await setupHandleEl.dispatch("mousedown", { clientX: 260 });
  assert.strictEqual(fakeDocument.body.classList.contains("is-resizing-setup"), true);
  for (const fn of docListeners["mousemove"] || []) {
    await fn({ clientX: 460 });
  }
  assert.strictEqual(setupVars["--setup-width"], "460px");
  for (const fn of docListeners["mousemove"] || []) {
    await fn({ clientX: 120 }); // attempt shrink narrower than 260px
  }
  assert.strictEqual(setupVars["--setup-width"], "260px");
  for (const fn of docListeners["mouseup"] || []) {
    await fn({});
  }
  assert.strictEqual(fakeDocument.body.classList.contains("is-resizing-setup"), false);

  // 6b. Close default Sheet 2 -> verify single-sheet (1/3) Sheet 1 corner resize ONLY resizes Sheet 1 (never AI dock), AND AI dock resizes independently!
  const initS2Card = byId["sheetsStage"].children.find((c) => c.id === "sheetCard-sheet-2");
  if (initS2Card) {
    const initS2DelBtn = initS2Card.querySelector(".sheet-del-btn");
    assert.ok(initS2DelBtn);
    await initS2DelBtn.dispatch("click");
  }
  assert.strictEqual(byId["sheetCountBadge"].textContent, "1/3");
  assert.strictEqual(byId["sheetBar-sheet-1"].classList.contains("hidden"), false);
  assert.strictEqual(byId["sheetsStage"].classList.contains("single-sheet"), true);

  const centerStageEl = byId["centerStage"];
  const lyricColEl = byId["lyricColumn"];
  const dockAnchorEl = byId["dockAnchor"];
  const dockElResize = byId["cowriterDock"];
  const s1CardEl = byId["sheetCard-sheet-1"];
  const lyricResizeBtn = byId["lyricWidthResizeHandle"];
  centerStageEl.getBoundingClientRect = () => ({ left: 0, width: 920 });
  byId["sheetsStage"].getBoundingClientRect = () => ({ left: 0, width: 880 });
  s1CardEl.getBoundingClientRect = () => ({
    left: 0,
    width: parseFloat(s1CardEl.style.width) || 760,
  });

  await lyricResizeBtn.dispatch("mousedown", { clientX: 700 });
  assert.strictEqual(fakeDocument.body.classList.contains("is-resizing-lyric-width"), true);
  for (const fn of docListeners["mousemove"] || []) {
    await fn({ clientX: 580 }); // dx = -120 -> 760 - 240 = 520px
  }
  assert.strictEqual(s1CardEl.style.width, "520px");
  assert.strictEqual(lyricColEl.style.maxWidth, "520px");
  assert.notStrictEqual(dockAnchorEl.style.maxWidth, "520px");

  for (const fn of docListeners["mousemove"] || []) {
    await fn({ clientX: 1100 }); // drag right well past default -> clamps at 760px
  }
  assert.strictEqual(s1CardEl.style.width, "760px");
  assert.strictEqual(lyricColEl.style.maxWidth, "760px");

  for (const fn of docListeners["mousemove"] || []) {
    await fn({ clientX: 200 }); // drag far left -> clamps at 200px minimum
  }
  assert.strictEqual(s1CardEl.style.width, "200px");

  // Restore to 420px so Step 10c can verify Sheet 2 inherits Sheet 1's custom width
  for (const fn of docListeners["mousemove"] || []) {
    await fn({ clientX: 530 }); // 760 + (530 - 700)*2 = 420px
  }
  assert.strictEqual(s1CardEl.style.width, "420px");

  for (const fn of docListeners["mouseup"] || []) {
    await fn({});
  }
  assert.strictEqual(fakeDocument.body.classList.contains("is-resizing-lyric-width"), false);

  // Independently resize #cowriterDock without altering Sheet 1 width!
  dockAnchorEl.getBoundingClientRect = () => ({ left: 0, width: parseFloat(dockAnchorEl.style.maxWidth) || 760 });
  await dockElResize.dispatch("mousedown", { clientX: 760 });
  assert.strictEqual(fakeDocument.body.classList.contains("is-resizing-dock-width"), true);
  for (const fn of docListeners["mousemove"] || []) {
    await fn({ clientX: 640 }); // dx = -120 -> 760 - 240 = 520px
  }
  assert.strictEqual(dockAnchorEl.style.maxWidth, "520px");
  assert.strictEqual(s1CardEl.style.width, "420px"); // sheet untouched!
  for (const fn of docListeners["mouseup"] || []) {
    await fn({});
  }
  assert.strictEqual(fakeDocument.body.classList.contains("is-resizing-dock-width"), false);

  // 7. Verify Lyrics Editor header Lyricist indicator shows BOTH applied Lyricists + personality summaries,
  // and clicking × removes ONLY from active context without deleting from saved library!
  const headerBar = byId["headerLyricistBar"];
  assert.strictEqual(headerBar.classList.contains("hidden"), false);
  const collectText = (n, out = []) => {
    if (!n) return out;
    if (n.textContent) out.push(n.textContent);
    (n.children || []).forEach((ch) => collectText(ch, out));
    return out;
  };
  const joinedHeader = collectText(headerBar).join(" ");
  assert.ok(joinedHeader.includes("Minimalist Hook Writer"));
  assert.ok(joinedHeader.includes("Short 5-word hooks"));
  assert.ok(joinedHeader.includes("Noir Storyteller"));
  assert.ok(joinedHeader.includes("Poetic late-night city imagery"));

  // Click × on Noir Storyteller chip in header -> unapplied from context, Minimalist Hook Writer remains, library still keeps BOTH
  const noirHeaderChip = headerBar.children.find(
    (c) => findChildDeep(c, (n) => n.textContent === "Noir Storyteller") !== null
  );
  assert.ok(noirHeaderChip);
  const noirRemoveBtn = findChildDeep(noirHeaderChip, (n) => n.textContent === "×");
  assert.ok(noirRemoveBtn);
  await noirRemoveBtn.dispatch("click");

  assert.strictEqual(btnOpenLyricist.textContent, "+ Lyricist · Minimalist Hook Writer");
  assert.strictEqual(byId["lyricistList"].children.length, 2); // NOT deleted from library!
  const joinedAfter = collectText(headerBar).join(" ");
  assert.ok(!joinedAfter.includes("Noir Storyteller"));
  assert.ok(joinedAfter.includes("Minimalist Hook Writer"));

  // Run one final AI action to confirm Noir Storyteller was removed from active AI context
  byId["llamaBadge"].textContent = "Ready";
  await dockChips[0].dispatch("click");
  await waitForAiDone();
  assert.strictEqual(byId["cowriterDropdown"].classList.contains("hidden"), true);

  // 8. Verify top-right × minimizes dock -> draggable Magic Circle -> click restores -> × re-minimizes to EXACT dragged position
  const dockEl = byId["cowriterDock"];
  const minBtnEl = byId["btnMinimizeDock"];
  const magicFabEl = byId["floatingMagicDockBtn"];
  const aiInstrEl = byId["aiInstruction"];

  aiInstrEl.value = "Keep nocturnal imagery and amber streetlight reflections";
  await minBtnEl.dispatch("click");
  assert.strictEqual(dockEl.classList.contains("hidden"), true);
  assert.strictEqual(magicFabEl.classList.contains("hidden"), false);
  assert.strictEqual(aiInstrEl.value, "Keep nocturnal imagery and amber streetlight reflections");

  // Drag Magic Circle across screen -> position updates, icon NEVER disappears, dock stays minimized
  const startLeft = parseFloat(magicFabEl.style.left);
  const startTop = parseFloat(magicFabEl.style.top);
  await magicFabEl.dispatch("mousedown", { clientX: startLeft + 20, clientY: startTop + 20 });
  for (const fn of docListeners["mousemove"] || []) {
    await fn({ clientX: startLeft + 140, clientY: startTop - 80 });
  }
  for (const fn of docListeners["mouseup"] || []) {
    await fn({});
  }
  await magicFabEl.dispatch("click"); // browser click right after drag MUST NOT restore or hide icon
  assert.strictEqual(magicFabEl.classList.contains("hidden"), false);
  assert.strictEqual(dockEl.classList.contains("hidden"), true);
  const draggedLeft = parseFloat(magicFabEl.style.left);
  const draggedTop = parseFloat(magicFabEl.style.top);
  assert.notStrictEqual(draggedLeft, startLeft);
  assert.notStrictEqual(draggedTop, startTop);

  // Wait >70ms so suppressMagicClick clears, then tap/click WITHOUT dragging -> restores dock & preserves text
  await new Promise((r) => setTimeout(r, 90));
  await magicFabEl.dispatch("mousedown", { clientX: 200, clientY: 200 });
  for (const fn of docListeners["mouseup"] || []) {
    await fn({});
  }
  await magicFabEl.dispatch("click");
  assert.strictEqual(magicFabEl.classList.contains("hidden"), true);
  assert.strictEqual(dockEl.classList.contains("hidden"), false);
  assert.strictEqual(aiInstrEl.value, "Keep nocturnal imagery and amber streetlight reflections");

  // Minimize AGAIN -> Magic Circle MUST manifest back at the exact last dragged position!
  await minBtnEl.dispatch("click");
  assert.strictEqual(dockEl.classList.contains("hidden"), true);
  assert.strictEqual(magicFabEl.classList.contains("hidden"), false);
  assert.strictEqual(parseFloat(magicFabEl.style.left), draggedLeft);
  assert.strictEqual(parseFloat(magicFabEl.style.top), draggedTop);

  // Restore once more
  await new Promise((r) => setTimeout(r, 90));
  await magicFabEl.dispatch("click");
  assert.strictEqual(dockEl.classList.contains("hidden"), false);

  // 9. Verify Main Instrumental & Image Reference upload boxes auto-hide when uploaded and return on Remove,
  // and right-click "Generate next line" receives Manual BPM/Key (shown without "(Locked)") + Artwork vibe!
  const audioLabel = byId["audioUploadLabel"];
  const imgLabel = byId["imgUploadLabel"];
  assert.strictEqual(audioLabel.classList.contains("hidden"), false);
  assert.strictEqual(imgLabel.classList.contains("hidden"), false);

  const wavHdr = Buffer.alloc(44);
  wavHdr.write("RIFF", 0);
  wavHdr.writeUInt32LE(36 + 1600, 4);
  wavHdr.write("WAVEfmt ", 8);
  wavHdr.writeUInt32LE(16, 16);
  wavHdr.writeUInt16LE(1, 20);
  wavHdr.writeUInt16LE(1, 22);
  wavHdr.writeUInt32LE(8000, 24);
  wavHdr.writeUInt32LE(16000, 28);
  wavHdr.writeUInt16LE(2, 32);
  wavHdr.writeUInt16LE(16, 34);
  wavHdr.write("data", 36);
  wavHdr.writeUInt32LE(1600, 40);
  const wavBuf = Buffer.concat([wavHdr, Buffer.alloc(1600)]);
  const wavFile = new Uint8Array(wavBuf);
  wavFile.name = "beat.wav";
  wavFile.type = "audio/wav";
  wavFile.arrayBuffer = async () => wavBuf.buffer.slice(wavBuf.byteOffset, wavBuf.byteOffset + wavBuf.byteLength);
  await byId["audioFileInput"].dispatch("change", {
    target: {
      value: "beat.wav",
      files: [wavFile],
    },
  });
  assert.strictEqual(audioLabel.classList.contains("hidden"), true);

  await byId["btnRemoveAudio"].dispatch("click");
  assert.strictEqual(audioLabel.classList.contains("hidden"), false);

  // Upload non-canvas-decoded artwork (.heic / dark moody file) -> imgUploadLabel hides, Song Setup shows ONLY Remove button text (no filename / vibe text)
  const heicSample = Buffer.concat([Buffer.from("ftypheic"), Buffer.alloc(256, 20)]);
  const heicFileLike = new Uint8Array(heicSample);
  heicFileLike.name = "midnight_crimson_sky.heic";
  heicFileLike.type = "image/heic";
  await byId["imgFileInput"].dispatch("change", {
    target: { value: "midnight_crimson_sky.heic", files: [heicFileLike] },
  });
  assert.strictEqual(imgLabel.classList.contains("hidden"), true);
  assert.strictEqual(byId["artworkThumbStage"].classList.contains("hidden"), false);
  assert.strictEqual(byId["btnRemoveImg"].classList.contains("hidden"), false);
  assert.strictEqual(byId["imgStatus"].classList.contains("hidden"), true);
  assert.strictEqual(byId["imgStatus"].textContent, "");
  assert.strictEqual(byId["imgVibeText"].classList.contains("hidden"), true);
  assert.ok(byId["imgVibeText"].textContent.includes("dark / moody shadow"));

  // Fullscreen modal shows Song Title when entered + filename & vibe below; when NO Song Title is entered, title slot shows NOTHING
  const thumbBtn = byId["artworkThumbBtn"];
  const thumbImg = byId["artworkThumbImg"];
  const fullStage = byId["artworkFullStage"];
  const fullImg = byId["artworkFullImg"];
  const modalEl = byId["artworkModal"];
  const modalTitleEl = byId["artworkModalTitle"];
  const modalFileEl = byId["artworkModalFilename"];
  const modalVibeEl = byId["artworkModalVibe"];

  // Title currently set to "Sunrise Boulevard" -> open modal shows title + filename + vibe
  await thumbBtn.dispatch("click");
  assert.strictEqual(modalEl.classList.contains("hidden"), false);
  assert.strictEqual(modalTitleEl.classList.contains("hidden"), false);
  assert.strictEqual(modalTitleEl.textContent, "Sunrise Boulevard");
  assert.strictEqual(modalFileEl.classList.contains("hidden"), false);
  assert.strictEqual(modalFileEl.textContent, "midnight_crimson_sky.heic");
  assert.ok(modalVibeEl.textContent.includes("dark / moody shadow"));

  // Inline Title Edit: click Title -> Escape cancels without closing modal; Enter saves & locks to Song Setup
  const modalTitleInput = byId["artworkModalTitleInput"];
  const modalDescText = byId["artworkModalDescText"];
  const modalDescInput = byId["artworkModalDescInput"];
  await modalTitleEl.dispatch("click");
  assert.strictEqual(modalTitleInput.classList.contains("hidden"), false);
  modalTitleInput.value = "Temp Discarded Title";
  await modalTitleInput.dispatch("keydown", { key: "Escape" });
  assert.strictEqual(modalEl.classList.contains("hidden"), false);
  assert.strictEqual(modalTitleEl.textContent, "Sunrise Boulevard");
  await modalTitleEl.dispatch("click");
  modalTitleInput.value = "Neon Afterglow";
  await modalTitleInput.dispatch("keydown", { key: "Enter" });
  assert.strictEqual(modalTitleEl.textContent, "Neon Afterglow");
  assert.strictEqual(titleEl.value, "Neon Afterglow");
  assert.strictEqual(byId["titleLockText"].textContent, "Neon Afterglow");

  // Inline Description Edit: click Description -> multi-line textarea auto-expands to show ALL text at once; Enter locks while keeping Filename immutable
  await modalDescText.dispatch("click");
  assert.strictEqual(modalDescInput.classList.contains("hidden"), false);
  assert.strictEqual(modalDescInput.tagName, "TEXTAREA");
  assert.ok(parseInt(modalDescInput.style.height, 10) >= 76);
  modalDescInput.value = "Rainy neon alley reflection at 2am with deep wet pavement shimmer";
  await modalDescInput.dispatch("input");
  await modalDescInput.dispatch("keydown", { key: "Enter" });
  assert.strictEqual(modalDescText.textContent, "Rainy neon alley reflection at 2am with deep wet pavement shimmer");
  assert.strictEqual(modalFileEl.textContent, "midnight_crimson_sky.heic");

  // Metadata 3-item drag-to-reorder ABOVE and/or BELOW image + exact persistence across close/reopen
  const topMeta = byId["artworkModalTopMeta"];
  const metaList = byId["artworkModalMetaList"];
  const titleRow = byId["artworkModalTitleRow"];
  const fileRow = byId["artworkModalFilenameRow"];
  const descRow = byId["artworkModalDescRow"];
  assert.strictEqual(topMeta.classList.contains("hidden"), true);
  assert.strictEqual(metaList.children[0], titleRow);
  assert.strictEqual(metaList.children[1], fileRow);
  assert.strictEqual(metaList.children[2], descRow);

  // Drag Song Title up above the image (3 slots -> -16*2 = -32 -> crosses above __IMAGE__ into topMeta)
  await titleRow.dispatch("mousedown", { button: 0, clientY: 200 });
  for (const fn of docListeners["mousemove"] || []) {
    await fn({ clientY: 168 });
  }
  for (const fn of docListeners["mouseup"] || []) {
    await fn({});
  }
  assert.strictEqual(topMeta.classList.contains("hidden"), false);
  assert.strictEqual(topMeta.children[0], titleRow);
  assert.strictEqual(metaList.children[0], fileRow);
  assert.strictEqual(metaList.children[1], descRow);

  // Drag Description up above the image after Title -> above=[title, desc], below=[filename]
  await descRow.dispatch("mousedown", { button: 0, clientY: 240 });
  for (const fn of docListeners["mousemove"] || []) {
    await fn({ clientY: 208 });
  }
  for (const fn of docListeners["mouseup"] || []) {
    await fn({});
  }
  assert.strictEqual(topMeta.children[0], titleRow);
  assert.strictEqual(topMeta.children[1], descRow);
  assert.strictEqual(metaList.children[0], fileRow);

  // Close & reopen fullscreen modal -> remembers exact above/below layout!
  await byId["btnCloseArtworkModal"].dispatch("click");
  assert.strictEqual(modalEl.classList.contains("hidden"), true);
  await thumbBtn.dispatch("click");
  assert.strictEqual(modalEl.classList.contains("hidden"), false);
  assert.strictEqual(topMeta.children[0], titleRow);
  assert.strictEqual(topMeta.children[1], descRow);
  assert.strictEqual(metaList.children[0], fileRow);

  // Move Description back below Filename (above=[title], below=[filename, desc]) and verify AI sees custom description
  await descRow.dispatch("mousedown", { button: 0, clientY: 120 });
  for (const fn of docListeners["mousemove"] || []) {
    await fn({ clientY: 168 });
  }
  for (const fn of docListeners["mouseup"] || []) {
    await fn({});
  }
  assert.strictEqual(topMeta.children[0], titleRow);
  assert.strictEqual(metaList.children[0], fileRow);
  assert.strictEqual(metaList.children[1], descRow);
  await byId["btnCloseArtworkModal"].dispatch("click");

  // Clear Song Title -> open modal MUST display nothing in Song Title slot (hidden + empty), hide topMeta since its only item was empty Title, and still remember description & filename below
  await clearTitleBtn.dispatch("click");
  await thumbBtn.dispatch("click");
  assert.strictEqual(modalEl.classList.contains("hidden"), false);
  assert.strictEqual(modalTitleEl.classList.contains("hidden"), true);
  assert.strictEqual(modalTitleEl.textContent, "");
  assert.strictEqual(topMeta.classList.contains("hidden"), true);
  assert.strictEqual(modalFileEl.classList.contains("hidden"), false);
  assert.strictEqual(modalFileEl.textContent, "midnight_crimson_sky.heic");
  assert.ok(modalVibeEl.textContent.includes("Rainy neon alley reflection at 2am with deep wet pavement shimmer"));
  await byId["btnCloseArtworkModal"].dispatch("click");

  // Song Setup Sidebar exact state memory (resized width + toggled collapsibles + scrollTop) across Hide -> Song Setup reopen
  await byId["setupResizeHandle"].dispatch("mousedown", { button: 0, clientX: 260 });
  for (const fn of docListeners["mousemove"] || []) {
    await fn({ clientX: 340 });
  }
  for (const fn of docListeners["mouseup"] || []) {
    await fn({});
  }
  byId["mainInstDetails"].open = false;
  await byId["mainInstDetails"].dispatch("toggle");
  byId["refDetails"].open = false;
  await byId["refDetails"].dispatch("toggle");
  byId["imgDetails"].open = true;
  await byId["imgDetails"].dispatch("toggle");
  byId["panelSetup"].scrollTop = 145;
  await byId["panelSetup"].dispatch("scroll");
  await byId["btnCloseSetup"].dispatch("click");
  assert.strictEqual(byId["studioLayout"].classList.contains("setup-collapsed"), true);
  await byId["btnToggleSetup"].dispatch("click");
  assert.strictEqual(byId["studioLayout"].classList.contains("setup-collapsed"), false);
  assert.strictEqual(byId["mainInstDetails"].open, false);
  assert.strictEqual(byId["refDetails"].open, false);
  assert.strictEqual(byId["imgDetails"].open, true);
  assert.strictEqual(byId["panelSetup"].scrollTop, 145);
  assert.strictEqual(setupVars["--setup-width"], "340px");

  // 1:1 Synchronized Scroll-wheel zoom & Omnidirectional 2D drag recrop across BOTH Song Setup square and Fullscreen 1:1 stage
  thumbBtn.clientWidth = 240;
  fullStage.clientWidth = 520;
  // Hover/wheel zoom IN on Song Setup 1:1 square
  await thumbBtn.dispatch("wheel", { deltaY: -240 });
  assert.ok(thumbImg.style.transform.includes("scale("));
  assert.strictEqual(thumbImg.style.transform, fullImg.style.transform);
  assert.strictEqual(thumbBtn.classList.contains("is-zoomed"), true);

  // Wheel zoom OUT all the way back to default (never shrinks past 1x and resets panX & panY)
  for (let i = 0; i < 6; i++) {
    await thumbBtn.dispatch("wheel", { deltaY: 240 });
  }
  assert.strictEqual(thumbImg.style.transform, "");
  assert.strictEqual(fullImg.style.transform, "");
  assert.strictEqual(thumbBtn.classList.contains("is-zoomed"), false);

  // Zoom IN again on thumbnail, drag horizontally left -> recrops panX without accidentally opening fullscreen on release
  await thumbBtn.dispatch("wheel", { deltaY: -360 });
  const zoomTf = thumbImg.style.transform;
  assert.ok(zoomTf.includes("translate(0.0000%, 0%) scale("));
  await thumbBtn.dispatch("mousedown", { button: 0, clientX: 160, clientY: 160 });
  for (const fn of docListeners["mousemove"] || []) {
    await fn({ clientX: 100, clientY: 160 });
  }
  for (const fn of docListeners["mouseup"] || []) {
    await fn({});
  }
  await thumbBtn.dispatch("click"); // drag release MUST suppress accidental modal open
  assert.strictEqual(modalEl.classList.contains("hidden"), true);
  const pannedThumbTf = thumbImg.style.transform;
  assert.notStrictEqual(pannedThumbTf, zoomTf);
  assert.ok(!pannedThumbTf.startsWith("translate(0.0000%"));
  assert.strictEqual(fullImg.style.transform, pannedThumbTf);

  // Hover keyboard Arrow keys pan 2D crop when hovered & no input/textarea is focused; ignored when textarea focused
  fakeDocument.activeElement = null;
  await thumbBtn.dispatch("mouseenter");
  for (const fn of docListeners["keydown"] || []) {
    await fn({ key: "ArrowDown", preventDefault() {} });
  }
  const arrowPannedTf = thumbImg.style.transform;
  assert.notStrictEqual(arrowPannedTf, pannedThumbTf);
  assert.ok(!arrowPannedTf.includes(", 0%)")); // panY updated via ArrowDown
  ed.focus();
  for (const fn of docListeners["keydown"] || []) {
    await fn({ key: "ArrowLeft", preventDefault() {} });
  }
  assert.strictEqual(thumbImg.style.transform, arrowPannedTf); // editor focus protects caret navigation
  ed.blur();
  await thumbBtn.dispatch("mouseleave");

  // Wait >70ms then click without dragging -> opens Fullscreen modal preserving exact synchronized 1:1 crop!
  await new Promise((r) => setTimeout(r, 85));
  await thumbBtn.dispatch("click");
  assert.strictEqual(modalEl.classList.contains("hidden"), false);
  assert.strictEqual(fullImg.style.transform, arrowPannedTf);

  // Diagonal 2D drag inside Fullscreen 1:1 stage -> updates both panX and panY, syncs to thumbnail, and backdrop release does NOT close modal
  await fullStage.dispatch("wheel", { deltaY: -180 });
  await fullStage.dispatch("mousedown", { button: 0, clientX: 200, clientY: 200 });
  for (const fn of docListeners["mousemove"] || []) {
    await fn({ clientX: 340, clientY: 120 });
  }
  for (const fn of docListeners["mouseup"] || []) {
    await fn({});
  }
  await modalEl.dispatch("click"); // drag started on fullStage -> releasing on backdrop MUST NOT close modal
  assert.strictEqual(modalEl.classList.contains("hidden"), false);
  const fullStageTf = fullImg.style.transform;
  assert.notStrictEqual(fullStageTf, arrowPannedTf);
  assert.ok(!fullStageTf.includes(", 0%)"));
  assert.strictEqual(thumbImg.style.transform, fullStageTf);
  await byId["btnCloseArtworkModal"].dispatch("click");
  assert.strictEqual(modalEl.classList.contains("hidden"), true);
  assert.strictEqual(thumbImg.style.transform, fullStageTf);

  // Lock BPM 93 & Key F#m (display "93 BPM" and "F#m" with no "(Locked)") and invoke right-click Generate next line
  await clearBpmBtn.dispatch("click");
  await clearKeyBtn.dispatch("click");
  bpmEl.value = "93";
  keyEl.value = "F#m";
  await keyEl.dispatch("keydown", { key: "Enter" });
  assert.strictEqual(bpmTextEl.textContent, "93 BPM");
  assert.strictEqual(keyTextEl.textContent, "F#m");
  assert.ok(!bpmTextEl.textContent.includes("(Locked)"));
  assert.ok(!keyTextEl.textContent.includes("(Locked)"));
  byId["llamaBadge"].textContent = "Ready";
  ed.setSelectionRange("First line in the night".length, "First line in the night".length);
  await ed.dispatch("contextmenu", { clientX: 100, clientY: 120 });
  await new Promise((r) => setTimeout(r, 15));
  await byId["ctxGenerateNext"].dispatch("click");
  await waitForAiDone();
  assert.strictEqual(byId["cowriterDropdown"].classList.contains("hidden"), true);
  // Confirm AI action did NOT reset manual artwork crop!
  assert.strictEqual(thumbImg.style.transform, fullStageTf);

  // While cropped in normal view, Export modal must offer BOTH 1:1 Cropped AND Original Uncropped options!
  await byId["btnExportTxt"].dispatch("click");
  assert.strictEqual(byId["exportModal"].classList.contains("hidden"), false);
  const croppedExportNames = byId["exportItemsList"].querySelectorAll(".export-item-filename").map((n) => n.value);
  const croppedExportLabels = byId["exportItemsList"].querySelectorAll(".export-item-kind").map((n) => n.textContent);
  assert.ok(croppedExportNames.includes("midnight_crimson_sky (Cropped).png"));
  assert.ok(croppedExportNames.includes("midnight_crimson_sky.heic"));
  assert.ok(croppedExportLabels.some((lbl) => lbl.includes("Album Artwork (1:1 Cropped)")));
  assert.ok(croppedExportLabels.some((lbl) => lbl.includes("Album Artwork (Original Uncropped)")));
  await byId["btnCancelExport"].dispatch("click");

  // Wheel zoom all the way out resets crop to default uncropped view, and Remove restores Upload Artwork
  for (let i = 0; i < 8; i++) {
    await thumbBtn.dispatch("wheel", { deltaY: 240 });
  }
  assert.strictEqual(thumbImg.style.transform, "");
  assert.strictEqual(fullImg.style.transform, "");

  // When uncropped, Export modal must show ONLY the original Album Artwork item
  await byId["btnExportTxt"].dispatch("click");
  const uncroppedNames = byId["exportItemsList"].querySelectorAll(".export-item-filename").map((n) => n.value);
  assert.ok(!uncroppedNames.includes("midnight_crimson_sky (Cropped).png"));
  assert.ok(uncroppedNames.includes("midnight_crimson_sky.heic"));
  await byId["btnCancelExport"].dispatch("click");

  await byId["btnRemoveImg"].dispatch("click");
  assert.strictEqual(imgLabel.classList.contains("hidden"), false);
  assert.strictEqual(byId["artworkThumbStage"].classList.contains("hidden"), true);

  // 8. Audio References: upload ALL 3 files at once via refFileInput, use paper-with-pencil button beside Remove -> Add lyrics modal -> OK -> Edit -> 1-to-1 AI & Lyricist delivery
  const makeFakeWavFile = (fname) => {
    const numSamples = 2048;
    const buf = new ArrayBuffer(44 + numSamples * 2);
    const dv = new DataView(buf);
    const writeStr = (off, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(off + i, s.charCodeAt(i)); };
    writeStr(0, "RIFF");
    dv.setUint32(4, 36 + numSamples * 2, true);
    writeStr(8, "WAVE");
    writeStr(12, "fmt ");
    dv.setUint32(16, 16, true);
    dv.setUint16(20, 1, true);
    dv.setUint16(22, 1, true);
    dv.setUint32(24, 22050, true);
    dv.setUint32(28, 44100, true);
    dv.setUint16(32, 2, true);
    dv.setUint16(34, 16, true);
    writeStr(36, "data");
    dv.setUint32(40, numSamples * 2, true);
    for (let i = 0; i < numSamples; i++) {
      dv.setInt16(44 + i * 2, Math.round(Math.sin((i / 22050) * 440 * Math.PI * 2) * 8000), true);
    }
    return new File([buf], fname, { type: "audio/wav" });
  };
  const refInput = byId["refFileInput"];
  const batchFiles = [
    makeFakeWavFile("voice_alpha.wav"),
    makeFakeWavFile("voice_beta.wav"),
    makeFakeWavFile("voice_gamma.wav"),
  ];
  refInput.files = batchFiles;
  await refInput.dispatch("change", { target: refInput });
  for (let i = 0; i < 60; i++) {
    if (byId["refList"].children.length === 3) break;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.strictEqual(byId["refList"].children.length, 3);
  assert.strictEqual(byId["refUploadLabel"].classList.contains("hidden"), false);
  assert.strictEqual(byId["refCountBadge"].classList.contains("hidden"), false);
  assert.strictEqual(byId["refCountBadge"].textContent, "3/8");
  assert.strictEqual(byId["refStatus"].classList.contains("hidden"), true);
  assert.strictEqual(byId["refStatus"].textContent, "");
  assert.ok(!byId["refStatus"].textContent.includes("analyzed"));

  // Check paper-with-pencil icon button sits immediately to the left of the circular × button on every Audio Reference card,
  // and exposes the 2-option menu ("Add Text" | "Edit Audio")
  const refActionButtons = byId["refList"].children.map((card) => {
    const topRow = card.children[0];
    const actionsWrap = topRow.children[2];
    const pencilBtn = actionsWrap.children[0];
    const removeBtn = actionsWrap.children[1];
    const pencilMenu = actionsWrap.children[2];
    assert.strictEqual(removeBtn.textContent, "×");
    assert.strictEqual(removeBtn.classList.contains("tempo-unlock-btn"), true);
    assert.strictEqual(removeBtn.title, "Remove Audio Reference");
    assert.ok(pencilBtn.innerHTML.includes("M18.375 2.625"));
    assert.ok(pencilBtn.getAttribute("data-ref-lyrics-id"));
    assert.strictEqual(pencilMenu.classList.contains("ref-pencil-menu"), true);
    assert.strictEqual(pencilMenu.classList.contains("hidden"), true);
    assert.strictEqual(pencilMenu.children[0].textContent, "Add Text");
    assert.strictEqual(pencilMenu.children[1].textContent, "Edit Audio");
    return { pencilBtn, removeBtn, pencilMenu, id: pencilBtn.getAttribute("data-ref-lyrics-id") };
  });
  assert.strictEqual(refActionButtons.length, 3);

  // Open Ref #1 pencil menu -> click "Add Text" -> starts empty + OK incomplete -> turns #6e6e70 player gray when filled!
  const refModal = byId["lyricistModal"];
  const refNewView = byId["lyricistNewLyricsView"];
  const refTextarea = byId["inputNewRefText"];
  const refOkBtn = byId["btnNewLyricsConfirmOk"];
  await refActionButtons[0].pencilBtn.dispatch("click");
  assert.strictEqual(refActionButtons[0].pencilMenu.classList.contains("hidden"), false);
  await refActionButtons[0].pencilMenu.children[0].dispatch("click");
  assert.strictEqual(refActionButtons[0].pencilMenu.classList.contains("hidden"), true);
  assert.strictEqual(refModal.classList.contains("hidden"), false);
  assert.strictEqual(refNewView.classList.contains("hidden"), false);
  assert.strictEqual(refTextarea.value, "");
  assert.strictEqual(refOkBtn.classList.contains("is-incomplete"), true);

  const alphaExactLyrics = "[Verse 1]\\nGlass elevator to the penthouse floor\\nVelvet coat behind the revolving door";
  refTextarea.value = alphaExactLyrics;
  await refTextarea.dispatch("input");
  assert.strictEqual(refOkBtn.classList.contains("is-incomplete"), false);
  assert.strictEqual(refOkBtn.classList.contains("is-player-gray"), true);
  assert.strictEqual(refOkBtn.style.backgroundColor, "#6e6e70");
  assert.strictEqual(refOkBtn.style.color, "#101012");
  await refOkBtn.dispatch("click");
  for (let i = 0; i < 40; i++) {
    if (refModal.classList.contains("hidden")) break;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.strictEqual(refModal.classList.contains("hidden"), true);

  // Open Ref #3 pencil menu -> Add Text -> enter distinct Gamma text -> OK
  const refreshedCardsAfter1 = byId["refList"].children;
  assert.strictEqual(refreshedCardsAfter1[0].children[0].children[2].children[0].classList.contains("has-lyrics"), true);
  assert.strictEqual(refreshedCardsAfter1[1].children[0].children[2].children[0].classList.contains("has-lyrics"), false);
  const ref3Actions = refreshedCardsAfter1[2].children[0].children[2];
  await ref3Actions.children[0].dispatch("click");
  await ref3Actions.children[2].children[0].dispatch("click");
  assert.strictEqual(refModal.classList.contains("hidden"), false);
  assert.strictEqual(refTextarea.value, "");
  const gammaExactLyrics = "[Chorus]\\nSilver static on the midnight dial\\nDriving westward for a hundred miles";
  refTextarea.value = gammaExactLyrics;
  await refTextarea.dispatch("input");
  assert.strictEqual(refOkBtn.style.backgroundColor, "#6e6e70");
  await refOkBtn.dispatch("click");
  for (let i = 0; i < 40; i++) {
    if (refModal.classList.contains("hidden")) break;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.strictEqual(refModal.classList.contains("hidden"), true);

  // Reopen Ref #1's pencil menu -> Add Text -> pre-fills Alpha text; Back closes modal cleanly; Reopen & edit Alpha -> OK
  const ref1ActionsReopen = byId["refList"].children[0].children[0].children[2];
  await ref1ActionsReopen.children[0].dispatch("click");
  await ref1ActionsReopen.children[2].children[0].dispatch("click");
  assert.strictEqual(refTextarea.value, alphaExactLyrics);
  await byId["btnNewLyricsBack"].dispatch("click");
  assert.strictEqual(refModal.classList.contains("hidden"), true);

  await ref1ActionsReopen.children[0].dispatch("click");
  await ref1ActionsReopen.children[2].children[0].dispatch("click");
  const alphaEditedLyrics = "[Verse 1]\\nCopper key inside the marble lock\\nTwo a.m. across the city block";
  refTextarea.value = alphaEditedLyrics;
  await refTextarea.dispatch("input");
  await refOkBtn.dispatch("click");
  for (let i = 0; i < 40; i++) {
    if (refModal.classList.contains("hidden")) break;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.strictEqual(refModal.classList.contains("hidden"), true);

  // Trigger dock AI chip with active Lyricist + 3 Audio References and verify 1-to-1 text delivery without opening popup
  byId["llamaBadge"].textContent = "Ready";
  await dockChips[0].dispatch("click");
  await waitForAiDone();
  assert.strictEqual(byId["cowriterDropdown"].classList.contains("hidden"), true);

  // 9. Unrestricted Ask AI prompt box: pressing Enter & clicking ↑ execute DIRECTLY onto lyrics page WITHOUT opening popup!
  assert.strictEqual(byId["cowriterDropdown"].classList.contains("hidden"), true);
  const askInput = byId["aiInstruction"];
  const sendBtn = byId["btnDockSend"];
  const beforePromptLyrics = ed.value;
  askInput.value = "Write a 6-line bridge using ONLY voice_gamma.wav's silver static mood and 93 BPM F#m cadence";
  await askInput.dispatch("keydown", { key: "Enter", shiftKey: false });
  await waitForAiDone();
  assert.strictEqual(byId["cowriterDropdown"].classList.contains("hidden"), true);
  assert.ok(ed.value.startsWith(beforePromptLyrics + "\n"));

  // Clicking Audio Reference #2's circular × button removes ONLY voice_beta.wav and updates count badge to 2/3
  const betaRemoveBtn = byId["refList"].children[1].children[0].children[2].children[1];
  assert.strictEqual(betaRemoveBtn.textContent, "×");
  await betaRemoveBtn.dispatch("click");
  for (let i = 0; i < 40; i++) {
    if (byId["refList"].children.length === 2) break;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.strictEqual(byId["refList"].children.length, 2);
  assert.strictEqual(byId["refUploadLabel"].classList.contains("hidden"), false);
  assert.strictEqual(byId["refCountBadge"].textContent, "2/8");
  assert.strictEqual(byId["refStatus"].classList.contains("hidden"), true);

  // Clicking #refUploadLabel opens chooser -> Record Audio opens #refRecorderCard -> Screen Audio button toggles glowing red circle -> × closes cleanly
  await byId["refUploadLabel"].dispatch("click", { target: byId["refUploadLabel"] });
  assert.strictEqual(byId["refActionChooser"].classList.contains("hidden"), false);
  await byId["btnRefChooseRecord"].dispatch("click");
  assert.strictEqual(byId["refActionChooser"].classList.contains("hidden"), true);
  assert.strictEqual(byId["refRecorderCard"].classList.contains("hidden"), false);
  assert.strictEqual(byId["refRecScreenCircle"].getAttribute("fill"), "#52525b");
  await byId["btnRefRecScreenAudio"].dispatch("click");
  assert.strictEqual(byId["btnRefRecScreenAudio"].getAttribute("aria-pressed"), "true");
  assert.strictEqual(byId["refRecScreenCircle"].getAttribute("fill"), "#ef4444");
  await byId["btnRefRecClose"].dispatch("click");
  assert.strictEqual(byId["refRecorderCard"].classList.contains("hidden"), true);
  assert.strictEqual(byId["refUploadLabel"].classList.contains("hidden"), false);

  // Unapply ALL Lyricists, enter a rewrite prompt, and click ↑ (#btnDockSend) -> edits lyrics directly WITHOUT opening popup!
  await btnOpenLyricist.dispatch("click");
  while (true) {
    const appliedBtn = findChildDeep(byId["lyricistList"], (n) => n.textContent === "Applied ×");
    if (!appliedBtn) break;
    await appliedBtn.dispatch("click");
  }
  assert.strictEqual(btnOpenLyricist.textContent, "+ Lyricist");
  await byId["btnCloseLyricistModal"].dispatch("click");

  askInput.value = "Rewrite the whole chorus into 4 bold unrhymed lines without any lyricist rules";
  await sendBtn.dispatch("click");
  await waitForAiDone();
  assert.strictEqual(byId["cowriterDropdown"].classList.contains("hidden"), true);
  assert.ok(ed.value.includes("Crimson thunder under streetlights"));

  // 10a. Main Instrumental Card + Synced Playback + Notes Modal + Inline Vibe Edit & Lock (Enter & Blur)
  const audioInput = byId["audioFileInput"];
  const mainWavFile = makeFakeWavFile("pocket_kick_master.wav");
  audioInput.files = [mainWavFile];
  await audioInput.dispatch("change", { target: audioInput });
  for (let i = 0; i < 60; i++) {
    if (!byId["mainInstCard"].classList.contains("hidden")) break;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.strictEqual(byId["mainInstCard"].classList.contains("hidden"), false);
  assert.strictEqual(byId["audioUploadLabel"].classList.contains("hidden"), true);
  assert.strictEqual(byId["mainCardName"].textContent, "pocket_kick_master.wav");

  // Synced Play/Pause & Seek between Main Card and bottom player
  const audioEl = byId["audioPlayer"];
  audioEl.duration = 120;
  await byId["btnMainCardPlayPause"].dispatch("click");
  assert.strictEqual(audioEl.paused, false);
  assert.strictEqual(byId["btnPlayPause"].textContent, "Pause");
  assert.strictEqual(byId["btnPlayPause"].classList.contains("btn-player-gray"), true);
  assert.strictEqual(byId["btnPlayPause"].classList.contains("btn-primary"), false);
  assert.strictEqual(byId["btnMainCardPlayPause"].classList.contains("playing"), true);

  audioEl.currentTime = 42;
  await audioEl.dispatch("timeupdate");
  assert.strictEqual(byId["mainCardSeekSlider"].value, "42");
  assert.strictEqual(byId["seekBar"].value, "42");
  assert.strictEqual(byId["mainCardTimeCurrent"].textContent, "00:42");

  byId["mainCardSeekSlider"].value = "75";
  await byId["mainCardSeekSlider"].dispatch("input");
  assert.strictEqual(audioEl.currentTime, 75);
  assert.strictEqual(byId["seekBar"].value, "75");

  await byId["btnPlayPause"].dispatch("click");
  assert.strictEqual(audioEl.paused, true);
  assert.strictEqual(byId["btnPlayPause"].classList.contains("btn-player-gray"), true);
  assert.strictEqual(byId["btnPlayPause"].classList.contains("btn-primary"), false);
  assert.strictEqual(byId["btnMainCardPlayPause"].classList.contains("playing"), false);

  // Loop button stays exact Loop Off (.btn-secondary) and uses exact Play gray (.btn-player-gray, never white) on Loop On
  assert.strictEqual(byId["btnToggleLoop"].textContent, "Loop Off");
  assert.strictEqual(byId["btnToggleLoop"].classList.contains("btn-secondary"), true);
  assert.strictEqual(byId["btnToggleLoop"].classList.contains("btn-player-gray"), false);
  await byId["btnToggleLoop"].dispatch("click");
  assert.strictEqual(byId["btnToggleLoop"].textContent, "Loop On");
  assert.strictEqual(byId["btnToggleLoop"].classList.contains("btn-player-gray"), true);
  assert.strictEqual(byId["btnToggleLoop"].classList.contains("btn-primary"), false);
  await byId["btnToggleLoop"].dispatch("click");
  assert.strictEqual(byId["btnToggleLoop"].textContent, "Loop Off");
  assert.strictEqual(byId["btnToggleLoop"].classList.contains("btn-secondary"), true);
  assert.strictEqual(byId["btnToggleLoop"].classList.contains("btn-player-gray"), false);

  // Main Instrumental Notes Modal
  await byId["btnMainCardLyrics"].dispatch("click");
  assert.strictEqual(byId["lyricistModal"].classList.contains("hidden"), false);
  byId["inputNewRefText"].value = "Main beat pocket notes";
  await byId["inputNewRefText"].dispatch("input");
  await byId["btnNewLyricsConfirmOk"].dispatch("click");
  for (let i = 0; i < 40; i++) {
    if (byId["lyricistModal"].classList.contains("hidden")) break;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.strictEqual(byId["btnMainCardLyrics"].classList.contains("has-lyrics"), true);

  // Inline Edit & Lock Main Instrumental vibe via Enter
  await byId["mainCardVibeBtn"].dispatch("click");
  assert.strictEqual(byId["mainCardVibeInput"].classList.contains("hidden"), false);
  assert.strictEqual(byId["mainCardVibeBtn"].classList.contains("hidden"), true);
  byId["mainCardVibeInput"].value = "106 BPM · Em · moody analog bass";
  await byId["mainCardVibeInput"].dispatch("keydown", { key: "Enter" });
  for (let i = 0; i < 40; i++) {
    if (byId["mainCardVibeBtn"].classList.contains("is-locked-vibe")) break;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.strictEqual(byId["mainCardVibeBtn"].textContent, "106 BPM · Em · moody analog bass");
  assert.strictEqual(byId["mainCardVibeBtn"].classList.contains("is-locked-vibe"), true);

  // Inline Edit & Lock Audio Reference vibe via click outside (blur)
  const firstRefCard = byId["refList"].children[0];
  const refVibeBtn = findChildDeep(firstRefCard, (n) => n.classList?.contains("ref-vibe-btn"));
  const refVibeInput = findChildDeep(firstRefCard, (n) => n.classList?.contains("ref-vibe-input"));
  assert.ok(refVibeBtn && refVibeInput);
  await refVibeBtn.dispatch("click");
  refVibeInput.value = "92 BPM · Am · gritty tape drums";
  await refVibeInput.dispatch("blur");
  for (let i = 0; i < 40; i++) {
    const chk = await (await fetch(`${baseUrl}/api/projects/${pid}`)).json();
    if (chk?.audioReferences?.[0]?.userLockedVibe && chk.audioReferences[0]?.analysis?.vibeSummary === "92 BPM · Am · gritty tape drums") break;
    await new Promise((r) => setTimeout(r, 20));
  }
  const lockedRefVibeBtn = findChildDeep(byId["refList"].children[0], (n) => n.classList?.contains("ref-vibe-btn"));
  assert.strictEqual(lockedRefVibeBtn.textContent, "92 BPM · Am · gritty tape drums");

  // 10b. Multi-Sheet Lifecycle (1/3 -> 2/3 -> 3/3, width inherit, independent resize, drag-swap, minimize/restore, delete/undo, multi-sheet AI)
  assert.strictEqual(byId["sheetCountBadge"].textContent, "1/3");
  assert.strictEqual(byId["sheetBar-sheet-1"].classList.contains("hidden"), false);
  assert.strictEqual(byId["sheetsStage"].classList.contains("single-sheet"), true);

  await byId["btnAddLyricSheet"].dispatch("click");
  assert.strictEqual(byId["sheetCountBadge"].textContent, "2/3");
  assert.strictEqual(byId["sheetBar-sheet-1"].classList.contains("hidden"), false);
  assert.strictEqual(byId["sheetsStage"].classList.contains("single-sheet"), false);
  const s2Card = byId["sheetsStage"].children.find((c) => c.id === "sheetCard-sheet-2");
  assert.ok(s2Card);
  assert.strictEqual(s2Card.style.width, "420px"); // inherited Sheet 1's width

  await byId["btnAddLyricSheet"].dispatch("click");
  assert.strictEqual(byId["sheetCountBadge"].textContent, "3/3");
  assert.strictEqual(byId["btnAddLyricSheet"].disabled, true);
  const s3Card = byId["sheetsStage"].children.find((c) => c.id === "sheetCard-sheet-3");
  assert.ok(s3Card);

  // Independently resize Sheet 2 width without altering Sheet 1 or AI dock!
  const s2ResizeBtn = s2Card.querySelector(".lyric-width-resize-handle");
  assert.ok(s2ResizeBtn);
  s2Card.getBoundingClientRect = () => ({ left: 432, width: 420 });
  await s2ResizeBtn.dispatch("mousedown", { clientX: 850 });
  for (const fn of docListeners["mousemove"] || []) {
    await fn({ clientX: 790 }); // dx = -60 -> 420 - 60 = 360px
  }
  for (const fn of docListeners["mouseup"] || []) {
    await fn({});
  }
  assert.strictEqual(s2Card.style.width, "360px");
  assert.strictEqual(s1CardEl.style.width, "420px");
  assert.strictEqual(dockAnchorEl.style.maxWidth, "520px");

  // Drag Sheet 1 bar right to swap slot order with Sheet 2
  s1CardEl.getBoundingClientRect = () => ({ left: 0, width: 420 });
  s2Card.getBoundingClientRect = () => ({ left: 432, width: 360 });
  s3Card.getBoundingClientRect = () => ({ left: 804, width: 420 });
  await byId["sheetBar-sheet-1"].dispatch("mousedown", { clientX: 100 });
  for (const fn of docListeners["mousemove"] || []) {
    await fn({ clientX: 650 });
  }
  for (const fn of docListeners["mouseup"] || []) {
    await fn({});
  }
  assert.strictEqual(byId["sheetsStage"].children[0].id, "sheetCard-sheet-2");
  assert.strictEqual(byId["sheetsStage"].children[1].id, "sheetCard-sheet-1");

  // Minimize Sheet 2 -> badge drops to 2/3, then click pencil restores Sheet 2 in place -> 3/3!
  const s2MinBtn = s2Card.querySelector(".sheet-min-btn");
  assert.ok(s2MinBtn);
  await s2MinBtn.dispatch("click");
  assert.strictEqual(byId["sheetCountBadge"].textContent, "2/3");
  assert.strictEqual(s2Card.classList.contains("hidden"), true);
  assert.strictEqual(byId["btnAddLyricSheet"].disabled, false);

  await byId["btnAddLyricSheet"].dispatch("click");
  assert.strictEqual(byId["sheetCountBadge"].textContent, "3/3");
  assert.strictEqual(s2Card.classList.contains("hidden"), false);

  // Delete Sheet 3 -> 2/3, then Undo -> restores Sheet 3 back to 3/3!
  const s3DelBtn = s3Card.querySelector(".sheet-del-btn");
  assert.ok(s3DelBtn);
  await s3DelBtn.dispatch("click");
  assert.strictEqual(byId["sheetCountBadge"].textContent, "2/3");
  await byId["btnUndo"].dispatch("click");
  assert.strictEqual(byId["sheetCountBadge"].textContent, "3/3");

  // Minimize Sheet 3, put distinct text in Sheets 1, 2, 3, and run AI targeting visible sheets only
  const s2Ed = s2Card.querySelector("textarea");
  const s3CardRestored = byId["sheetsStage"].children.find((c) => c.id === "sheetCard-sheet-3");
  const s3Ed = s3CardRestored.querySelector("textarea");
  const s3MinBtn = s3CardRestored.querySelector(".sheet-min-btn");
  ed.value = "Visible S1";
  await ed.dispatch("input");
  s2Ed.value = "Visible S2";
  await s2Ed.dispatch("input");
  s3Ed.value = "MINIMIZED_STAY_UNTOUCHED";
  await s3Ed.dispatch("input");
  await s3MinBtn.dispatch("click");

  askInput.value = "Update visible Sheet 1 and Sheet 2 together";
  await sendBtn.dispatch("click");
  await waitForAiDone();
  assert.strictEqual(ed.value, "Sheet One Updated Verse");
  assert.strictEqual(s2Ed.value, "Sheet Two Updated Chorus");
  assert.strictEqual(s3Ed.value, "MINIMIZED_STAY_UNTOUCHED");

  // 10c. Vertical corner drag resizes ALL sheets' height simultaneously without altering individual widths;
  // widening Song Setup scales multi-sheet maxWidth proportionally so no sheet clips left/right!
  await byId["btnAddLyricSheet"].dispatch("click"); // restore Sheet 3 -> 3/3 visible
  assert.strictEqual(byId["sheetCountBadge"].textContent, "3/3");
  const s3CardAfterRestore = byId["sheetsStage"].children.find((c) => c.id === "sheetCard-sheet-3");
  byId["sheetsStage"].getBoundingClientRect = () => ({ left: 0, width: 1280 });
  s2Card.getBoundingClientRect = () => ({ left: 432, width: 360, height: 420 });
  const s2Resize2D = s2Card.querySelector(".lyric-width-resize-handle");
  await s2Resize2D.dispatch("mousedown", { clientX: 790, clientY: 600 });
  for (const fn of docListeners["mousemove"] || []) {
    await fn({ clientX: 790, clientY: 680 }); // vertical drag +80px only -> 500px uniform height across ALL sheets
  }
  for (const fn of docListeners["mouseup"] || []) {
    await fn({});
  }
  assert.strictEqual(s1CardEl.style.height, "500px");
  assert.strictEqual(s2Card.style.height, "500px");
  assert.strictEqual(s3CardAfterRestore.style.height, "500px");
  assert.strictEqual(byId["sheetsStage"].classList.contains("has-custom-height"), true);
  assert.strictEqual(s1CardEl.style.width, "420px"); // widths untouched
  assert.strictEqual(s2Card.style.width, "360px");

  // Narrow stage when Song Setup widens to 520px -> 3 side-by-side sheets clamp proportionally within 640px stage
  byId["centerStage"].getBoundingClientRect = () => ({ left: 520, width: 688 });
  byId["sheetsStage"].getBoundingClientRect = () => ({ left: 544, width: 640 });
  await byId["setupResizeHandle"].dispatch("mousedown", { clientX: 460 });
  for (const fn of docListeners["mousemove"] || []) {
    await fn({ clientX: 520 });
  }
  for (const fn of docListeners["mouseup"] || []) {
    await fn({});
  }
  const s1Max = parseFloat(s1CardEl.style.maxWidth);
  const s2Max = parseFloat(s2Card.style.maxWidth);
  const s3Max = parseFloat(s3CardAfterRestore.style.maxWidth);
  assert.ok(Number.isFinite(s1Max) && s1Max < 420);
  assert.ok(Number.isFinite(s2Max) && s2Max < 360);
  assert.ok(Number.isFinite(s3Max) && s3Max < 420);
  assert.ok(s1Max + s2Max + s3Max + 20 <= 640);

  // 10d. Multiline auto-expanding vibe textarea + Clear empty Add lyrics on x / backdrop close removes linked text from AI context
  byId["mainCardVibeInput"].scrollHeight = 68;
  await byId["mainCardVibeBtn"].dispatch("click");
  assert.strictEqual(byId["mainCardVibeInput"].tagName, "TEXTAREA");
  assert.strictEqual(byId["mainCardVibeInput"].style.height, "68px");
  await byId["mainCardVibeInput"].dispatch("keydown", { key: "Enter", shiftKey: false });
  for (let i = 0; i < 30; i++) {
    if (!byId["mainCardVibeInput"].classList.contains("hidden") === false) break;
    await new Promise((r) => setTimeout(r, 15));
  }
  const firstRefTextarea = findChildDeep(byId["refList"].children[0], (n) => n.classList?.contains("ref-vibe-input"));
  assert.ok(firstRefTextarea);
  assert.strictEqual(firstRefTextarea.tagName, "TEXTAREA");

  // Delete all text in Main Instrumental Add lyrics -> OK disables -> verify OK is #6e6e70 when non-empty, then close via x clears lyricsText
  await byId["btnMainCardLyrics"].dispatch("click");
  assert.strictEqual(byId["inputNewRefText"].value, "Main beat pocket notes");
  assert.strictEqual(byId["btnNewLyricsConfirmOk"].style.backgroundColor, "#6e6e70");
  assert.strictEqual(byId["btnNewLyricsConfirmOk"].style.color, "#101012");
  byId["inputNewRefText"].value = "";
  await byId["inputNewRefText"].dispatch("input");
  assert.strictEqual(byId["btnNewLyricsConfirmOk"].disabled, true);
  assert.strictEqual(byId["btnNewLyricsConfirmOk"].classList.contains("is-incomplete"), true);
  await byId["btnCloseLyricistModal"].dispatch("click");
  assert.strictEqual(byId["lyricistModal"].classList.contains("hidden"), true);
  assert.strictEqual(byId["btnMainCardLyrics"].classList.contains("has-lyrics"), false);
  for (let i = 0; i < 40; i++) {
    const chk = await (await fetch(`${baseUrl}/api/projects/${pid}`)).json();
    if (chk?.instrumental && !chk.instrumental.lyricsText) break;
    await new Promise((r) => setTimeout(r, 20));
  }

  // Delete all text in Audio Reference #1 Add Text -> OK disables -> close via backdrop click clears ref lyricsText cleanly
  const ref1ClearActions = byId["refList"].children[0].children[0].children[2];
  await ref1ClearActions.children[0].dispatch("click");
  await ref1ClearActions.children[2].children[0].dispatch("click");
  assert.ok(byId["inputNewRefText"].value.includes("Copper key"));
  byId["inputNewRefText"].value = "   ";
  await byId["inputNewRefText"].dispatch("input");
  assert.strictEqual(byId["btnNewLyricsConfirmOk"].disabled, true);
  await byId["lyricistModal"].dispatch("click", { target: byId["lyricistModal"] });
  assert.strictEqual(byId["lyricistModal"].classList.contains("hidden"), true);
  assert.strictEqual(byId["refList"].children[0].children[0].children[2].children[0].classList.contains("has-lyrics"), false);
  for (let i = 0; i < 40; i++) {
    const chk = await (await fetch(`${baseUrl}/api/projects/${pid}`)).json();
    if (Array.isArray(chk?.audioReferences) && !chk.audioReferences[0]?.lyricsText) break;
    await new Promise((r) => setTimeout(r, 20));
  }

  // Run one final AI prompt to verify neither cleared Main Instrumental notes nor cleared Ref #1 notes appear in AI prompt
  askInput.value = "Verify cleared audio notes are excluded";
  await sendBtn.dispatch("click");
  await waitForAiDone();

  // 10e. Fullscreen Lyrics Preview Mode: toggle active indicator, editable text & Undo/Redo sync,
  // sound bar & header stay functional, and sheet sizes remain strictly independent & remembered across modes
  const normalS1WidthBeforeFs = s1CardEl.style.width;
  const normalHeightBeforeFs = s1CardEl.style.height;
  assert.strictEqual(fakeDocument.body.classList.contains("is-lyrics-fullscreen"), false);
  assert.strictEqual(byId["btnLyricsPreview"].classList.contains("is-active"), false);

  await byId["btnLyricsPreview"].dispatch("click");
  assert.strictEqual(fakeDocument.body.classList.contains("is-lyrics-fullscreen"), true);
  assert.strictEqual(byId["btnLyricsPreview"].classList.contains("is-active"), true);
  assert.strictEqual(byId["btnLyricsPreview"].getAttribute("aria-pressed"), "true");

  // Resize Sheet 1 width & height inside Fullscreen Preview ONLY
  byId["centerStage"].getBoundingClientRect = () => ({ left: 0, width: 1400 });
  byId["sheetsStage"].getBoundingClientRect = () => ({ left: 0, width: 1360 });
  s1CardEl.getBoundingClientRect = () => ({ left: 100, width: 520, height: 600 });
  const fsS1Resize = byId["lyricWidthResizeHandle"];
  await fsS1Resize.dispatch("mousedown", { clientX: 620, clientY: 600 });
  for (const fn of docListeners["mousemove"] || []) {
    await fn({ clientX: 740, clientY: 710 }); // +120px width (640px), +110px height (710px) in fullscreen
  }
  for (const fn of docListeners["mouseup"] || []) {
    await fn({});
  }
  const fsS1Width = s1CardEl.style.width;
  const fsSharedH = s1CardEl.style.height;
  assert.strictEqual(fsS1Width, "640px");
  assert.strictEqual(fsSharedH, "710px");

  // Edit lyrics & Undo/Redo inside Fullscreen Preview -> edits stay synced while normal widths remain untouched
  ed.value = "Edited in Fullscreen Preview";
  await ed.dispatch("input");
  await new Promise((r) => setTimeout(r, 650));
  await byId["btnUndo"].dispatch("click");
  await byId["btnRedo"].dispatch("click");
  assert.strictEqual(ed.value, "Edited in Fullscreen Preview");

  // Exit Fullscreen Preview -> normal view keeps exact original sheet width/height AND keeps edited lyrics text!
  await byId["btnLyricsPreview"].dispatch("click");
  assert.strictEqual(fakeDocument.body.classList.contains("is-lyrics-fullscreen"), false);
  assert.strictEqual(byId["btnLyricsPreview"].classList.contains("is-active"), false);
  assert.strictEqual(ed.value, "Edited in Fullscreen Preview");
  assert.strictEqual(s1CardEl.style.width, normalS1WidthBeforeFs);
  assert.strictEqual(s1CardEl.style.height, normalHeightBeforeFs);

  // Re-enter Fullscreen Preview -> remembers fullscreen sizes (640px x 710px) even after re-entering!
  await byId["btnLyricsPreview"].dispatch("click");
  assert.strictEqual(fakeDocument.body.classList.contains("is-lyrics-fullscreen"), true);
  assert.strictEqual(s1CardEl.style.width, fsS1Width);
  assert.strictEqual(s1CardEl.style.height, fsSharedH);

  // 10f. Fullscreen Preview right-click context menu parity (Generate next line on Sheet 1 & Sheet 2),
  // editable/clearable Sheet Titles in both normal & fullscreen modes, Export Cancel return state, and bit-transparent audio props!
  ed.value = "First line in fullscreen";
  ed.setSelectionRange(ed.value.length, ed.value.length);
  await ed.dispatch("contextmenu", { clientX: 240, clientY: 180 });
  assert.strictEqual(byId["lyricContextMenu"].classList.contains("hidden"), false);
  await byId["ctxGenerateNext"].dispatch("click");
  await waitForAiDone();
  assert.ok(ed.value.includes("Shining down the open lane"));

  s2Ed.value = "Second sheet fullscreen line";
  s2Ed.setSelectionRange(s2Ed.value.length, s2Ed.value.length);
  await s2Ed.dispatch("contextmenu", { clientX: 640, clientY: 180 });
  assert.strictEqual(byId["lyricContextMenu"].classList.contains("hidden"), false);
  await byId["ctxGenerateNext"].dispatch("click");
  await waitForAiDone();
  assert.ok(s2Ed.value.includes("Shining down the open lane"));

  // Lock Song Title to "The Dark Knight", edit Sheet 2 title -> revert back to "Sheet 2", delete Sheet 1 title to blank -> verify carries over & Cancel keeps fullscreen!
  byId["briefTitle"].value = "The Dark Knight";
  await byId["briefTitle"].dispatch("keydown", { key: "Enter" });
  const s1TitleBtn = byId["sheetBar-sheet-1"].querySelector(".sheet-card-title");
  const s1TitleInput = byId["sheetBar-sheet-1"].querySelector(".sheet-card-title-input");
  assert.ok(s1TitleBtn && s1TitleInput);
  await s1TitleBtn.dispatch("click");
  s1TitleInput.value = "";
  await s1TitleInput.dispatch("keydown", { key: "Enter" });
  assert.strictEqual(s1TitleBtn.textContent, "");
  assert.strictEqual(s1TitleBtn.classList.contains("is-blank"), true);

  // Exit Fullscreen -> blank Sheet 1 title carries over to normal mode; test 1-sheet editable title too; re-enter Fullscreen for Export test
  await byId["btnLyricsPreview"].dispatch("click");
  assert.strictEqual(fakeDocument.body.classList.contains("is-lyrics-fullscreen"), false);
  assert.strictEqual(s1TitleBtn.textContent, "");
  await byId["btnLyricsPreview"].dispatch("click");
  assert.strictEqual(fakeDocument.body.classList.contains("is-lyrics-fullscreen"), true);

  // Open Export modal from Fullscreen Preview -> verify .zip default + The Dark Knight-1..3.txt + Cancel preserves Fullscreen!
  await byId["btnExportTxt"].dispatch("click");
  assert.strictEqual(byId["exportModal"].classList.contains("hidden"), false);
  assert.strictEqual(byId["inputExportArchiveName"].value, "The Dark Knight.zip");
  const itemInputs = byId["exportItemsList"].querySelectorAll(".export-item-filename");
  const itemNames = itemInputs.map((n) => n.value);
  assert.ok(itemNames.includes("The Dark Knight-1.txt"));
  assert.ok(itemNames.includes("The Dark Knight-2.txt"));
  assert.ok(itemNames.includes("The Dark Knight-3.txt"));
  await byId["btnCancelExport"].dispatch("click");
  assert.strictEqual(byId["exportModal"].classList.contains("hidden"), true);
  assert.strictEqual(fakeDocument.body.classList.contains("is-lyrics-fullscreen"), true);

  // Confirm Export OK -> hits live backend & triggers download with "The Dark Knight.zip"
  await byId["btnExportTxt"].dispatch("click");
  await byId["btnConfirmExport"].dispatch("click");
  for (let i = 0; i < 40; i++) {
    if (downloadedRecords.some((r) => r.download === "The Dark Knight.zip")) break;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.ok(downloadedRecords.some((r) => r.download === "The Dark Knight.zip"));
  assert.strictEqual(byId["audioPlayer"].playbackRate, 1);
  assert.strictEqual(byId["audioPlayer"].defaultPlaybackRate, 1);

  // Re-upload artwork, crop it, and verify Export modal in Fullscreen Preview shows BOTH Cropped & Original options!
  const pngSample = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
  pngSample.name = "cover_hq.png";
  pngSample.type = "image/png";
  await byId["imgFileInput"].dispatch("change", {
    target: { value: "cover_hq.png", files: [pngSample] },
  });
  for (let i = 0; i < 40; i++) {
    if (!byId["artworkThumbStage"].classList.contains("hidden")) break;
    await new Promise((r) => setTimeout(r, 20));
  }
  await thumbBtn.dispatch("wheel", { deltaY: -240 });
  await byId["btnExportTxt"].dispatch("click");
  const fsCroppedNames = byId["exportItemsList"].querySelectorAll(".export-item-filename").map((n) => n.value);
  const fsCroppedLabels = byId["exportItemsList"].querySelectorAll(".export-item-kind").map((n) => n.textContent);
  assert.ok(fsCroppedNames.includes("cover_hq (Cropped).png"));
  assert.ok(fsCroppedNames.includes("cover_hq.png"));
  assert.ok(fsCroppedLabels.some((lbl) => lbl.includes("Album Artwork (1:1 Cropped)")));
  assert.ok(fsCroppedLabels.some((lbl) => lbl.includes("Album Artwork (Original Uncropped)")));
  await byId["btnCancelExport"].dispatch("click");
  assert.strictEqual(fakeDocument.body.classList.contains("is-lyrics-fullscreen"), true);

  await byId["btnLyricsPreview"].dispatch("click");
  assert.strictEqual(fakeDocument.body.classList.contains("is-lyrics-fullscreen"), false);

  // 11. DAW Recording Player & Edit Audio persistence workflow:
  // Chooser -> Edit Audio on Ref #1 -> mouse wheel zoom -> right-click Cut -> Crossfade at Cut -> Undo/Redo -> Done -> Reopen Edit Audio retains Undo/Redo!
  const beforeRecActions = byId["refList"].children[0].children[0].children[2];
  const editedRefId = beforeRecActions.children[0].getAttribute("data-ref-lyrics-id");
  await beforeRecActions.children[0].dispatch("click");
  await beforeRecActions.children[2].children[1].dispatch("click"); // Click "Edit Audio"
  for (let i = 0; i < 40; i++) {
    if (!byId["refRecorderCard"].classList.contains("hidden") && byId["btnRefRecDone"].disabled === false) break;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.strictEqual(byId["refRecorderCard"].classList.contains("hidden"), false);
  assert.strictEqual(byId["btnRefRecDone"].disabled, false);

  // Mouse scroll wheel zooms in cleanly under cursor & enables reset pill + pan slider
  await byId["refRecWaveWrap"].dispatch("wheel", { deltaY: -120, deltaX: 0, clientX: 240 });
  assert.strictEqual(byId["btnRefRecZoomReset"].classList.contains("hidden"), false);
  assert.strictEqual(byId["refRecZoomPan"].classList.contains("hidden"), false);
  await byId["btnRefRecZoomReset"].dispatch("click");
  assert.strictEqual(byId["btnRefRecZoomReset"].classList.contains("hidden"), true);

  // Right-click middle of single clip -> Cut & Delete enabled, Crossfade DISABLED (not at a Cut)
  await byId["refRecWaveWrap"].dispatch("contextmenu", { clientX: 240, clientY: 30 });
  assert.strictEqual(byId["refRecContextMenu"].classList.contains("hidden"), false);
  assert.strictEqual(byId["btnRefCtxCut"].disabled, false);
  assert.strictEqual(byId["btnRefCtxCrossfade"].disabled, true);
  assert.strictEqual(byId["btnRefCtxDelete"].disabled, false);

  // Click Cut -> pushes undo snapshot & splits into 2 clips
  await byId["btnRefCtxCut"].dispatch("click");
  assert.strictEqual(byId["refRecContextMenu"].classList.contains("hidden"), true);
  assert.strictEqual(byId["btnRefRecUndo"].disabled, false);

  // Right-click directly on the Cut boundary (x=240px for 0.5s of 1.0s) -> Crossfade IS NOW ENABLED!
  await byId["refRecWaveWrap"].dispatch("contextmenu", { clientX: 240, clientY: 30 });
  assert.strictEqual(byId["btnRefCtxCrossfade"].disabled, false);
  await byId["btnRefCtxCrossfade"].dispatch("click");
  assert.strictEqual(byId["refRecContextMenu"].classList.contains("hidden"), true);

  // Undo restores before Crossfade & enables Redo; Redo restores Crossfade
  await byId["btnRefRecUndo"].dispatch("click");
  assert.strictEqual(byId["btnRefRecRedo"].disabled, false);
  await byId["btnRefRecRedo"].dispatch("click");

  // Save edited audio via Done -> PUT updates exact reference in-place
  await byId["btnRefRecDone"].dispatch("click");
  for (let i = 0; i < 40; i++) {
    if (byId["refRecorderCard"].classList.contains("hidden")) break;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.strictEqual(byId["refRecorderCard"].classList.contains("hidden"), true);
  assert.strictEqual(byId["refList"].children[0].children[0].children[2].children[0].getAttribute("data-ref-lyrics-id"), editedRefId);

  // Reopen "Edit Audio" on the same reference -> exact session + active Undo & Redo stacks remain intact!
  await byId["refList"].children[0].children[0].children[2].children[0].dispatch("click");
  await byId["refList"].children[0].children[0].children[2].children[2].children[1].dispatch("click");
  assert.strictEqual(byId["refRecorderCard"].classList.contains("hidden"), false);
  assert.strictEqual(byId["btnRefRecUndo"].disabled, false);
  await byId["btnRefRecUndo"].dispatch("click");
  assert.strictEqual(byId["btnRefRecRedo"].disabled, false);
  await byId["btnRefRecClose"].dispatch("click");
  assert.strictEqual(byId["refRecorderCard"].classList.contains("hidden"), true);

  console.log("ALL_NODE_DOM_CHECKS_PASSED");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
"""
                    import os

                    env = dict(os.environ)
                    env["TEST_BASE_URL"] = base_url
                    env["APP_JS_PATH"] = str(app_js_path)
                    proc = subprocess.run(
                        ["node", "-e", node_driver],
                        env=env,
                        capture_output=True,
                        text=True,
                        check=False,
                    )
                    self.assertEqual(
                        proc.returncode,
                        0,
                        f"Node DOM test failed:\nSTDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}",
                    )
                    self.assertIn("ALL_NODE_DOM_CHECKS_PASSED", proc.stdout)

                    # Verify 18 previous + 2 fullscreen Preview right-click AI calls (10f) = 20
                    self.assertEqual(len(_MockUiLlamaHandler.recorded_modes), 20)
                    self.assertIn("PRIOR LYRICS BEFORE CURSOR", _MockUiLlamaHandler.recorded_modes[0]["messages"][1]["content"])
                    self.assertIn("Cold coffee on the kitchen floor", _MockUiLlamaHandler.recorded_modes[1]["messages"][1]["content"])
                    self.assertIn("rhyme", _MockUiLlamaHandler.recorded_modes[2]["messages"][1]["content"].lower())

                    prompt_lyr1 = _MockUiLlamaHandler.recorded_modes[3]["messages"][1]["content"]
                    self.assertIn("Midnight Overpass (Locked)", prompt_lyr1)
                    self.assertIn("Noir Storyteller", prompt_lyr1)
                    self.assertIn("[song_05.txt]", prompt_lyr1)
                    self.assertIn("cover_mood.svg", prompt_lyr1)
                    self.assertIn("Effective BPM: 94 (Manual Override (Locked)", prompt_lyr1)
                    self.assertIn("Effective Key: Dm (Manual Override (Locked)", prompt_lyr1)

                    prompt_cursor = _MockUiLlamaHandler.recorded_modes[4]["messages"][1]["content"]
                    self.assertIn("Sunrise Boulevard (Locked)", prompt_cursor)
                    prior_cursor_block = prompt_cursor.split("PRIOR LYRICS BEFORE CURSOR:")[1].split("SELECTED TEXT:")[0]
                    self.assertIn("First line in the night", prior_cursor_block)
                    self.assertNotIn("Bottom line far below", prior_cursor_block)
                    self.assertIn('end-rhyme word: "night"', prompt_cursor)
                    self.assertIn("Minimalist Hook Writer", prompt_cursor)
                    self.assertIn("Noir Storyteller", prompt_cursor)

                    # Verify default buttons deployed directly: Rewrite Selection, Suggest Rhymes, Write Hook, Shorten, Adjust Emotion (indices 5..9)
                    self.assertIn("ACTION: Rewrite Selection", _MockUiLlamaHandler.recorded_modes[5]["messages"][1]["content"])
                    self.assertIn("ACTION: Suggest Rhymes", _MockUiLlamaHandler.recorded_modes[6]["messages"][1]["content"])
                    self.assertIn("ACTION: Write Hook", _MockUiLlamaHandler.recorded_modes[7]["messages"][1]["content"])
                    self.assertIn("ACTION: Shorten", _MockUiLlamaHandler.recorded_modes[8]["messages"][1]["content"])
                    self.assertIn("ACTION: Adjust Emotion", _MockUiLlamaHandler.recorded_modes[9]["messages"][1]["content"])

                    prompt_custom = _MockUiLlamaHandler.recorded_modes[10]["messages"][1]["content"]
                    self.assertIn('Button Label: "Darken Nocturnal"', prompt_custom)
                    self.assertIn("because this full paragraph exceeds two hundred forty characters easily. Keep final cadence nocturnal.", prompt_custom)
                    self.assertIn("CUSTOM AI BUTTON MODE", prompt_custom)
                    self.assertIn("Minimalist Hook Writer", prompt_custom)
                    self.assertIn("Noir Storyteller", prompt_custom)

                    prompt_after_unapply = _MockUiLlamaHandler.recorded_modes[11]["messages"][1]["content"]
                    self.assertIn("Minimalist Hook Writer", prompt_after_unapply)
                    self.assertNotIn("Noir Storyteller", prompt_after_unapply)

                    prompt_next_line_art = _MockUiLlamaHandler.recorded_modes[12]["messages"][1]["content"]
                    self.assertIn("Effective BPM: 93 (Manual Override (Locked)", prompt_next_line_art)
                    self.assertIn("Effective Key: F#m (Manual Override (Locked)", prompt_next_line_art)
                    self.assertIn("midnight_crimson_sky.heic", prompt_next_line_art)
                    self.assertIn("USER-LOCKED DESCRIPTION (STRICTLY AUTHORITATIVE)", prompt_next_line_art)
                    self.assertIn("Rainy neon alley reflection at 2am", prompt_next_line_art)
                    self.assertIn("Active Cropped Focus: Zoomed", prompt_next_line_art)
                    self.assertIn("Minimalist Hook Writer", prompt_next_line_art)
                    self.assertIn("Strictly honor locked manual tempo/key (93 BPM · F#m)", prompt_next_line_art)

                    prompt_audio_refs = _MockUiLlamaHandler.recorded_modes[13]["messages"][1]["content"]
                    self.assertIn('Audio Reference #1 — File: "voice_alpha.wav"', prompt_audio_refs)
                    self.assertIn('Audio Reference #2 — File: "voice_beta.wav"', prompt_audio_refs)
                    self.assertIn('Audio Reference #3 — File: "voice_gamma.wav"', prompt_audio_refs)
                    self.assertIn("Copper key inside the marble lock", prompt_audio_refs)
                    self.assertIn("Silver static on the midnight dial", prompt_audio_refs)
                    self.assertNotIn("Glass elevator to the penthouse floor", prompt_audio_refs)
                    self.assertIn("Minimalist Hook Writer", prompt_audio_refs)
                    self.assertIn("AUDIO REFERENCE AWARENESS FOR ALL ACTIVE LYRICIST PERSONAS", prompt_audio_refs)

                    prompt_ask_enter = _MockUiLlamaHandler.recorded_modes[14]["messages"][1]["content"]
                    self.assertIn("DIRECT USER PROMPT MODE (100% LITERAL EXECUTION — ZERO RESTRICTIONS)", prompt_ask_enter)
                    self.assertIn("Write a 6-line bridge using ONLY voice_gamma.wav's silver static mood and 93 BPM F#m cadence", prompt_ask_enter)
                    self.assertIn("Minimalist Hook Writer", prompt_ask_enter)
                    self.assertIn('Audio Reference #3 — File: "voice_gamma.wav"', prompt_ask_enter)
                    self.assertNotIn("1 to 2 cohesive lines each", prompt_ask_enter)
                    self.assertGreaterEqual(_MockUiLlamaHandler.recorded_modes[14].get("max_tokens", 0), 1024)

                    prompt_ask_btn = _MockUiLlamaHandler.recorded_modes[15]["messages"][1]["content"]
                    self.assertIn("DIRECT USER PROMPT MODE (100% LITERAL EXECUTION — ZERO RESTRICTIONS)", prompt_ask_btn)
                    self.assertIn("Rewrite the whole chorus into 4 bold unrhymed lines without any lyricist rules", prompt_ask_btn)
                    self.assertIn("No Lyricist persona is applied", prompt_ask_btn)
                    self.assertNotIn("voice_beta.wav", prompt_ask_btn)
                    self.assertIn('Audio Reference #1 — File: "voice_alpha.wav"', prompt_ask_btn)
                    self.assertIn('Audio Reference #2 — File: "voice_gamma.wav"', prompt_ask_btn)

                    prompt_multi_sheet = _MockUiLlamaHandler.recorded_modes[16]["messages"][1]["content"]
                    self.assertIn("106 BPM · Em · moody analog bass", prompt_multi_sheet)
                    self.assertIn("92 BPM · Am · gritty tape drums", prompt_multi_sheet)
                    self.assertIn("Main beat pocket notes", prompt_multi_sheet)
                    self.assertIn("DISPLAYED LYRICS SHEETS", prompt_multi_sheet)
                    self.assertNotIn("MINIMIZED_STAY_UNTOUCHED", prompt_multi_sheet)
                    prompt_cleared_audio = _MockUiLlamaHandler.recorded_modes[17]["messages"][1]["content"]
                    self.assertNotIn("Main beat pocket notes", prompt_cleared_audio)
                    self.assertNotIn("Copper key inside the marble lock", prompt_cleared_audio)
                    self.assertIn("Silver static on the midnight dial", prompt_cleared_audio)
                    prompt_fullscreen_s1 = _MockUiLlamaHandler.recorded_modes[18]["messages"][1]["content"]
                    self.assertIn("First line in fullscreen", prompt_fullscreen_s1)
                    prompt_fullscreen_s2 = _MockUiLlamaHandler.recorded_modes[19]["messages"][1]["content"]
                    self.assertIn("Second sheet fullscreen line", prompt_fullscreen_s2)
                    self.assertIn('DEFAULT AI BUTTON ACTION: "Generate next line"', prompt_fullscreen_s2)
                finally:
                    httpd.shutdown()
                    httpd.server_close()
        finally:
            mock_llama.shutdown()
            mock_llama.server_close()

    def test_exact_shadow_text_zero_scroll_unclipped_artwork_and_magic_circle_contracts(self) -> None:
        html = (Path(__file__).resolve().parents[1] / "app" / "static" / "index.html").read_text(encoding="utf-8")
        css = (Path(__file__).resolve().parents[1] / "app" / "static" / "styles.css").read_text(encoding="utf-8")
        tsx_path = Path(__file__).resolve().parents[2] / "src" / "App.tsx"

        expected_lines = [
            "Write your text here one line at a time",
            "Every word that you add, AI will rhyme",
            "Tag each part in brackets like you see",
            "A verse and a bridge, a chorus to repeat",
            "Rules and moods influence style",
            "Lyricist, guide the AI with a text file",
            "Add personality to each, make it rhyme",
            "Upload or write lyrics it will use all the time",
            "Paste your own words or start from scratch",
            "Work with AI and go from where you're at",
        ]
        for line in expected_lines:
            self.assertIn(line, html)
        self.assertNotIn("Write your lyrics here, one line at a time", html)
        self.assertNotIn("Genres and moods belong in Styles", html)

        # Windows CSS: zero body/page/sidebar scroll on desktop, scrollable lyrics textarea only, 1:1 bottom-left Album Artwork, fixed header above resizable lyrics
        self.assertIn("height: 100dvh;\n  max-height: 100dvh;\n  overflow: hidden;", css)
        self.assertIn("grid-template-rows: minmax(0, 1fr);", css)
        self.assertIn(".tempo-locked-box {", css)
        self.assertIn(".artwork-square-stage {\n  flex: 1 1 0;\n  min-height: 96px;\n  width: 100%;\n  display: flex;\n  align-items: flex-end;\n  justify-content: flex-start;\n  container-type: size;\n}", css)
        self.assertIn("width: min(100%, 100cqw, 100cqh);\n  height: min(100cqw, 100cqh);\n  aspect-ratio: 1 / 1;", css)
        self.assertIn(".artwork-square-img {\n  width: 100%;\n  height: 100%;\n  object-fit: contain;\n  object-position: center;", css)
        self.assertIn(".artwork-modal-stage {\n  position: relative;\n  width: min(74vh, 82vw);\n  height: min(74vh, 82vw);\n  aspect-ratio: 1 / 1;\n  overflow: hidden;", css)
        self.assertIn(".artwork-modal-img {\n  width: 100%;\n  height: 100%;\n  object-fit: contain;\n  object-position: center;\n  display: block;\n  transform-origin: center center;\n  user-select: none;\n  pointer-events: none;", css)
        self.assertNotIn("max-height: 175px;", css)
        self.assertIn(".lyric-header {\n  width: 100%;\n  max-width: none;\n  margin: 0 auto;\n  flex-shrink: 0;", css)
        self.assertIn("grid-template-columns: 1fr auto 1fr;", css)
        self.assertIn(".lyric-header-center-tags", css)
        self.assertIn(".artwork-modal-desc-input", css)
        self.assertIn(".lyric-width-resize-handle {", css)
        self.assertIn(".magic-wand-fab", css)
        self.assertIn(".dock-minimize-x", css)
        self.assertIn('id="btnMinimizeDock"', html)
        self.assertIn('id="floatingMagicDockBtn"', html)
        self.assertIn('id="audioUploadLabel"', html)
        self.assertIn('id="imgUploadLabel"', html)
        self.assertIn('id="lyricWidthResizeHandle"', html)

        app_js = (Path(__file__).resolve().parents[1] / "app" / "static" / "app.js").read_text(encoding="utf-8")
        self.assertNotIn("${lockedTitle} (Locked)", app_js)
        self.assertNotIn("${manualBpm} BPM (Locked)", app_js)
        self.assertNotIn("${manualKey} (Locked)", app_js)
        # Remove button resides inside <summary class="img-details-summary"> parallel to Image Reference
        summary_block = html.split('<summary class="img-details-summary">', 1)[1].split("</summary>", 1)[0]
        self.assertIn("<span>Image Reference</span>", summary_block)
        self.assertIn('id="btnRemoveImg"', summary_block)
        for js_symbol in ("panY", "describeArtworkCrop", "artworkModalTitleInput", "artworkModalDescInput", "artworkModalMetaList", "artworkModalLayout", "captureSetupViewState"):
            self.assertIn(js_symbol, app_js)

        if tsx_path.is_file():
            tsx = tsx_path.read_text(encoding="utf-8")
            for line in expected_lines:
                expected_tsx = line.replace("'", "\\'")
                self.assertIn(expected_tsx, tsx)
            self.assertIn("h-dvh max-h-dvh overflow-hidden", tsx)
            self.assertIn("computePreviewViewportLocked", tsx)
            self.assertIn("gridTemplateRows: isPreviewViewportLocked || lyricsPreviewFullscreen ? 'minmax(0, 1fr)' : undefined", tsx)
            self.assertIn("setupOpen && !lyricsPreviewFullscreen ? `${effectiveSetupWidth}px minmax(0, 1fr)` : 'minmax(0, 1fr)'", tsx)
            self.assertIn("grid-cols-[1fr_auto_1fr]", tsx)
            self.assertIn("artworkModalLayout", tsx)
            self.assertIn("setupSections", tsx)
            self.assertNotIn("hidden md:block absolute top-0 bottom-0", tsx)
            self.assertIn("{!audioUrl && (", tsx)
            self.assertIn("{!imageRef ? (", tsx)
            self.assertIn("containerType: 'size'", tsx)
            self.assertIn("width: 'min(100%, 100cqw, 100cqh)'", tsx)
            self.assertIn("height: 'min(100cqw, 100cqh)'", tsx)
            self.assertIn("aspect-square", tsx)
            self.assertIn("w-full h-full object-contain object-center block pointer-events-none select-none", tsx)
            self.assertIn("applyArtworkWheelZoom", tsx)
            self.assertIn("clampArtworkCrop", tsx)
            self.assertIn("panY", tsx)
            self.assertIn("aspect-square w-[min(74vh,82vw)] h-[min(74vh,82vw)]", tsx)
            self.assertIn("draggable={false}", tsx)
            self.assertIn("/api/preview/analyze-image", tsx)
            self.assertIn("/api/preview/lyrics-generate", tsx)
            self.assertIn("renderCroppedImageBase64", tsx)
            self.assertNotIn("max-h-[175px]", tsx)
            self.assertLess(tsx.index("<span>Lock Line</span>"), tsx.index("ref={lyricColumnRef}"))
            self.assertIn("openExportModal", tsx)
            self.assertIn(">\n                      Export\n                    </button>", tsx)
            self.assertNotIn(">Export .txt<", tsx)
            self.assertLess(tsx.index("onClick={openExportModal}"), tsx.index("ref={lyricColumnRef}"))
            self.assertIn("aria-label={`Resize Sheet ${sheet.sheetNumber} width`}", tsx)
            self.assertIn("dockWidthResizeRef", tsx)
            self.assertIn('aria-label="Minimize AI bar"', tsx)
            self.assertIn('aria-label="Open AI Lyrics bar"', tsx)
            self.assertNotIn("{preview.title.trim()} (Locked)", tsx)
            self.assertNotIn("{manualBpm} BPM (Locked)", tsx)
            self.assertNotIn("{manualKey} (Locked)", tsx)
            self.assertNotIn("Not detected", tsx)
            # Audio Reference multi-file (1..3) upload, exact SquarePen icon, circular × button matching Song Title/BPM/Key, and Ask AI unrestricted prompt mode
            self.assertIn('<input id="refFileInput" type="file" accept="audio/*" multiple />', html)
            self.assertIn("openAudioRefLyricsModal", app_js)
            self.assertIn("/references/${target.id}", app_js)
            self.assertIn("M18.375 2.625", app_js)
            self.assertIn('removeBtn.className = "tempo-unlock-btn"', app_js)
            self.assertIn('removeBtn.textContent = "×"', app_js)
            self.assertIn('requestAi(promptTxt ? "prompt" : state.activeMode, anchor)', app_js)
            self.assertIn('<input type="file" accept="audio/*" multiple className="hidden" onChange={handleReferencePick} />', tsx)
            self.assertIn("openPreviewAudioRefLyricsModal", tsx)
            self.assertIn('<SquarePen className="w-3.5 h-3.5" />', tsx)
            self.assertIn("title=\"Remove Audio Reference\"", tsx)
            self.assertIn('<X className="w-2.5 h-2.5" />', tsx)
            self.assertIn("runPreviewAiGeneration(trimmedPrompt ? 'prompt' : activeMode, { label: trimmedPrompt })", tsx)
            self.assertIn("lyricists: mappedActiveLyricists", tsx)
            self.assertIn("lyricsText: r.lyricsText || ''", tsx)

        server_ts_path = Path(__file__).resolve().parents[2] / "server.ts"
        if server_ts_path.is_file():
            server_ts = server_ts_path.read_text(encoding="utf-8")
            self.assertIn("Audio Reference #", server_ts)
            self.assertIn("AUDIO REFERENCE AWARENESS FOR ALL ACTIVE LYRICISTS:", server_ts)
            self.assertIn("Attached Reference Lyrics/Text for Audio Reference #", server_ts)
            self.assertIn("mode === 'prompt'", server_ts)
            self.assertIn("DIRECT USER PROMPT MODE (100% LITERAL EXECUTION — ZERO RESTRICTIONS):", server_ts)
            self.assertIn("body.activeLyricists", server_ts)

        # Verify all UI refinement contracts across Windows & Studio Preview files
        self.assertIn('transform: scaleX(-1);', html)
        self.assertIn('<span id="btnPlayPauseIcon"', html)
        self.assertIn('fill="#101012" stroke="#101012"', html)
        self.assertIn('class="btn btn-player-gray btn-compact"', html)
        self.assertIn('id="btnLyricsPreview"', html)
        self.assertIn('<textarea id="mainCardVibeInput"', html)
        self.assertLess(html.index('id="sheetCountBadge"'), html.index('id="btnLockSelection"'))
        self.assertLess(html.index('id="btnLockSelection"'), html.index('id="btnLyricsPreview"'))
        self.assertLess(html.index('id="btnSave"'), html.index('id="lyricColumn"'))
        self.assertIn("cursor: nwse-resize;", css)
        self.assertIn("overflow-x: hidden;", css)
        self.assertIn(".lyric-header-right-cluster", css)
        self.assertIn(".btn-player-gray {", css)
        self.assertIn("body.is-lyrics-fullscreen .panel-left", css)
        self.assertIn("sharedSheetHeight", app_js)
        self.assertIn("fullscreenSheetWidths", app_js)
        self.assertIn("fullscreenSheetHeight", app_js)
        self.assertIn("encodeLosslessWav24Js", app_js)
        self.assertIn("MAX_AUDIO_REFERENCES = 8", (Path(__file__).resolve().parents[1] / "app" / "project_store.py").read_text(encoding="utf-8"))
        self.assertIn("userClearedVibe", app_js)
        if tsx_path.is_file():
            self.assertIn("AudioRefRecorderPlayer", tsx)
            self.assertIn("MAX_AUDIO_REFERENCES", tsx)
            self.assertIn("/api/preview/analyze-audio", (Path(__file__).resolve().parents[2] / "server.ts").read_text(encoding="utf-8"))
        self.assertIn("autoResizeVibeTextarea", app_js)
        self.assertIn("applyResponsiveSheetLayout", app_js)

        if tsx_path.is_file():
            self.assertIn('<Redo2 className="w-3.5 h-3.5 -scale-x-100" />', tsx)
            self.assertIn('fill="#101012" stroke="#101012"', tsx)
            self.assertIn('bg-[#6e6e70] border border-[#6e6e70] text-[#101012]', tsx)
            self.assertIn("lyricsPreviewFullscreen", tsx)
            self.assertIn("fullscreenSheetWidths", tsx)
            self.assertIn("fullscreenSheetHeight", tsx)
            self.assertIn("sharedSheetHeight", tsx)
            self.assertIn("cursor-nwse-resize", tsx)
            self.assertIn("resize-none overflow-hidden", tsx)
            self.assertIn("closePreviewModalRef", tsx)
            self.assertLess(tsx.index("Displayed lyrics sheets count"), tsx.index("<span>Lock Line</span>"))
            # Default layout matching Screenshot_2026_1.jpg and transition to Screenshot_2026_2.jpg
            self.assertIn("useState<boolean>(true)", tsx)
            self.assertIn("audioRefs: true", tsx)
            self.assertIn("imageRef: true", tsx)
            self.assertIn("id: 'sheet-2'", tsx)
            self.assertLess(tsx.index('id="previewManualBpmInput"'), tsx.index('open={setupSections.audioRefs}'))

        # Verify Windows index.html & app.js default layout contracts matching Screenshot_2026_1.jpg -> Screenshot_2026_2.jpg
        self.assertIn('<details class="collapsible" id="mainInstDetails" open>', html)
        self.assertIn('<details class="collapsible" id="refDetails" open>', html)
        self.assertIn('<details class="collapsible" id="imgDetails" open>', html)
        self.assertIn('<span id="sheetCountBadge" class="meta-text tabular-nums">2/3</span>', html)
        self.assertLess(html.index('</details>'), html.index('id="inputManualBpm"'))
        self.assertLess(html.index('id="inputManualBpm"'), html.index('id="refDetails"'))
        self.assertIn("makeDefaultSheetsList", app_js)
        self.assertIn("mainInstOpen: true, refOpen: true, imgOpen: true", app_js)
        self.assertIn('id="btnExportTxt" class="btn btn-player-gray btn-compact" type="button">Export</button>', html)
        self.assertNotIn("Export .txt", html)
        self.assertIn('id="exportModal"', html)
        self.assertIn("Choose .zip archive (default) or separate files, rename any, click OK to export.", html)
        self.assertIn('id="btnExportModeZip" class="export-mode-btn active" data-mode="zip" type="button">.zip (Default)</button>', html)
        self.assertIn('<label for="inputExportArchiveName" class="lyricist-field-label">File Name (.zip)</label>', html)
        self.assertIn('<option value="txt">.txt (Plain Text)</option>', html)
        self.assertNotIn(".txt (Plain Text — Default)", html)
        self.assertIn('id="btnConfirmExport" class="btn btn-done btn-player-gray" type="button">Ok</button>', html)
        self.assertIn("#btnMainCardPlayPause.playing", css)
        self.assertIn(".ref-play-btn.playing {\n  background: #6e6e70;\n  color: #101012;\n  border-color: #6e6e70;\n}", css)
        self.assertIn("#btnToggleLoop.btn-player-gray", css)
        self.assertIn('<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>', app_js)
        self.assertIn("resolveSheetExportFilenameJS", app_js)
        self.assertIn("applyBitTransparentAudioProps", app_js)
        self.assertIn("renderLosslessCroppedArtworkPngBase64", app_js)
        self.assertIn("Album Artwork (1:1 Cropped)", app_js)
        self.assertIn("Album Artwork (Original Uncropped)", app_js)
        if tsx_path.is_file():
            self.assertIn("buildStandardZip", tsx)
            self.assertIn("applyBitTransparentAudio", tsx)
            self.assertIn("commitPreviewSheetTitle", tsx)
            self.assertIn("renderLosslessCroppedArtworkPngBytes", tsx)
            self.assertIn("Choose .zip archive (default) or separate files, rename any, click OK to export.", tsx)
            self.assertIn(".zip (Default)", tsx)
            self.assertIn("File Name (.zip)", tsx)
            self.assertIn('<option value="txt">.txt (Plain Text)</option>', tsx)
            self.assertNotIn(".txt (Plain Text — Default)", tsx)
            self.assertIn("Album Artwork (1:1 Cropped)", tsx)
            self.assertIn("Album Artwork (Original Uncropped)", tsx)
            self.assertNotIn("'bg-zinc-100 text-zinc-950 border-zinc-100'", tsx)
            self.assertEqual(tsx.count("bg-[#6e6e70] text-[#101012] border-[#6e6e70]"), 2)
            self.assertIn("text-xs font-bold bg-[#6e6e70] border-[#6e6e70] text-[#101012]", tsx)
            self.assertIn("bg-[#6e6e70] border border-[#6e6e70] text-[#101012] cursor-pointer whitespace-nowrap shrink-0", tsx)
            self.assertEqual(tsx.count('<rect x="6" y="4" width="4" height="16" />'), 2)
            self.assertNotIn("Add Audio Reference", tsx)
            self.assertIn("Add Text", tsx)
            self.assertIn("Edit Audio", tsx)

        # Verify Audio Chooser & DAW Recorder controls + zero-permission-block capture contracts
        self.assertNotIn("Add Audio Reference", html)
        self.assertIn('id="btnRefRecUndo"', html)
        self.assertIn('id="btnRefRecRedo"', html)
        self.assertIn('id="btnRefCtxCut"', html)
        self.assertIn('id="btnRefCtxCrossfade"', html)
        self.assertIn('id="btnRefCtxDelete"', html)
        self.assertIn("acquirePermissiveMicStreamJs", app_js)
        self.assertIn("acquirePermissiveScreenAudioStreamJs", app_js)
        self.assertIn("is-player-gray", css)

    def test_export_bundle_zip_naming_sheet_titles_and_binary_fidelity(self) -> None:
        win_root = Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory() as tmp:
            paths = AppPaths.from_root(Path(tmp) / "SongwriterAI")
            paths.ensure_managed_dirs()
            shutil.copytree(win_root / "app" / "static", paths.static_dir, dirs_exist_ok=True)
            llama = LlamaServerManager(paths, host="127.0.0.1", port=18099)
            server, _ = create_server(paths=paths, host="127.0.0.1", port=0, llama_mgr=llama)
            t = threading.Thread(target=server.serve_forever, daemon=True)
            t.start()
            port = server.server_address[1]
            base_url = f"http://127.0.0.1:{port}"
            try:
                req = urllib.request.Request(
                    f"{base_url}/api/projects",
                    data=json.dumps({"title": "The Dark Knight"}).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(req, timeout=5) as resp:
                    proj = json.loads(resp.read().decode("utf-8"))
                pid = proj["id"]

                # Upload bit-exact binary WAV instrumental, Audio Ref #1 with notes, and PNG artwork
                raw_wav = b"RIFF$\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x02\x00\x44\xac\x00\x00\x10\xb1\x02\x00\x04\x00\x10\x00data\x00\x00\x00\x00"
                raw_ref_wav = b"RIFF$\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x02\x00\x80\xbb\x00\x00\x00\xee\x02\x00\x04\x00\x10\x00data\x00\x00\x00\x00"
                raw_png = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00\x90wS\xde\x00\x00\x00\x00IEND\xaeB`\x82"

                urllib.request.urlopen(
                    urllib.request.Request(
                        f"{base_url}/api/projects/{pid}/instrumental",
                        data=raw_wav,
                        headers={"X-Filename": "Knight%20Beat.wav"},
                        method="POST",
                    ),
                    timeout=5,
                ).read()
                urllib.request.urlopen(
                    urllib.request.Request(
                        f"{base_url}/api/projects/{pid}/instrumental",
                        data=json.dumps({"lyricsText": "Instrumental bridge cue"}).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="PUT",
                    ),
                    timeout=5,
                ).read()
                with urllib.request.urlopen(
                    urllib.request.Request(
                        f"{base_url}/api/projects/{pid}/references",
                        data=raw_ref_wav,
                        headers={"X-Filename": "Ref%20One.wav"},
                        method="POST",
                    ),
                    timeout=5,
                ) as r_resp:
                    r_proj = json.loads(r_resp.read().decode("utf-8"))
                ref_id = r_proj["audioReferences"][0]["id"]
                urllib.request.urlopen(
                    urllib.request.Request(
                        f"{base_url}/api/projects/{pid}/references/{ref_id}",
                        data=json.dumps({"lyricsText": "Ref one cadence notes"}).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="PUT",
                    ),
                    timeout=5,
                ).read()
                urllib.request.urlopen(
                    urllib.request.Request(
                        f"{base_url}/api/projects/{pid}/image",
                        data=raw_png,
                        headers={"X-Filename": "Gotham%20Cover.png"},
                        method="POST",
                    ),
                    timeout=5,
                ).read()

                # 1) Full ZIP export with 3 sheets (blank title, reverted "Sheet 2", custom "Hook Draft")
                export_payload = {
                    "exportMode": "zip",
                    "archiveName": "The Dark Knight.zip",
                    "defaultTextFormat": "txt",
                    "songTitle": "The Dark Knight",
                    "mainInstNotes": "Instrumental bridge cue",
                    "sheets": [
                        {"id": "sheet-1", "sheetNumber": 1, "title": "", "lyricsText": "Verse one in shadows", "minimized": False},
                        {"id": "sheet-2", "sheetNumber": 2, "title": "Sheet 2", "lyricsText": "Chorus rises loud", "minimized": False},
                        {"id": "sheet-3", "sheetNumber": 3, "title": "Hook Draft", "lyricsText": "Outro echoes out", "minimized": False},
                    ],
                }
                with urllib.request.urlopen(
                    urllib.request.Request(
                        f"{base_url}/api/projects/{pid}/export-bundle",
                        data=json.dumps(export_payload).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    ),
                    timeout=5,
                ) as z_resp:
                    self.assertEqual(z_resp.status, 200)
                    self.assertIn("application/zip", z_resp.headers.get("Content-Type", ""))
                    raw_zip = z_resp.read()

                with zipfile.ZipFile(io.BytesIO(raw_zip), "r") as zf:
                    self.assertIsNone(zf.testzip())
                    names = zf.namelist()
                    self.assertIn("The Dark Knight-1.txt", names)
                    self.assertIn("The Dark Knight-2.txt", names)
                    self.assertIn("Hook Draft.txt", names)
                    self.assertIn("Knight Beat.wav", names)
                    self.assertIn("Ref One.wav", names)
                    self.assertIn("Gotham Cover.png", names)
                    self.assertEqual(zf.read("The Dark Knight-1.txt").decode("utf-8"), "Verse one in shadows")
                    self.assertEqual(
                        hashlib.sha256(zf.read("Knight Beat.wav")).hexdigest(),
                        hashlib.sha256(raw_wav).hexdigest(),
                    )
                    self.assertEqual(
                        hashlib.sha256(zf.read("Ref One.wav")).hexdigest(),
                        hashlib.sha256(raw_ref_wav).hexdigest(),
                    )
                    self.assertEqual(
                        hashlib.sha256(zf.read("Gotham Cover.png")).hexdigest(),
                        hashlib.sha256(raw_png).hexdigest(),
                    )

                # 2) Separate single-file custom format (.md) export
                sep_payload = {
                    "exportMode": "separate",
                    "defaultTextFormat": "md",
                    "songTitle": "The Dark Knight",
                    "sheets": [
                        {"id": "sheet-1", "sheetNumber": 1, "title": None, "lyricsText": "Markdown verse line", "minimized": False},
                    ],
                    "items": [{"id": "sheet:sheet-1", "include": True, "filename": "The Dark Knight-1.md", "format": "md"}],
                }
                with urllib.request.urlopen(
                    urllib.request.Request(
                        f"{base_url}/api/projects/{pid}/export-bundle",
                        data=json.dumps(sep_payload).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    ),
                    timeout=5,
                ) as m_resp:
                    self.assertEqual(m_resp.status, 200)
                    md_body = m_resp.read().decode("utf-8")
                    self.assertIn("# The Dark Knight", md_body)
                    self.assertIn("Markdown verse line", md_body)

                # 3) Crop artwork in session -> export BOTH lossless 1:1 cropped PNG AND original uncropped PNG + WAV audio with zero quality loss
                import base64 as _b64

                cropped_png = (
                    b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x02\x00\x00\x00\x02"
                    b"\x08\x02\x00\x00\x00\xfd\xd4\x9as\x00\x00\x00\x00IEND\xaeB`\x82"
                )
                urllib.request.urlopen(
                    urllib.request.Request(
                        f"{base_url}/api/projects/{pid}/image",
                        data=json.dumps({"crop": {"zoom": 2.25, "panX": 0.12, "panY": -0.08}}).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="PUT",
                    ),
                    timeout=5,
                ).read()
                both_zip_payload = {
                    "exportMode": "zip",
                    "archiveName": "The Dark Knight Both Artwork.zip",
                    "defaultTextFormat": "txt",
                    "songTitle": "The Dark Knight",
                    "croppedArtworkPngBase64": _b64.b64encode(cropped_png).decode("ascii"),
                    "items": [
                        {"id": "image:artwork_cropped", "include": True, "filename": "Gotham Cover (Cropped).png"},
                        {"id": "image:artwork", "include": True, "filename": "Gotham Cover.png"},
                        {"id": "instrumental:audio", "include": True, "filename": "Knight Beat.wav"},
                        {"id": f"ref:{ref_id}", "include": True, "filename": "Ref One.wav"},
                    ],
                }
                with urllib.request.urlopen(
                    urllib.request.Request(
                        f"{base_url}/api/projects/{pid}/export-bundle",
                        data=json.dumps(both_zip_payload).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    ),
                    timeout=5,
                ) as bz_resp:
                    self.assertEqual(bz_resp.status, 200)
                    both_zip = bz_resp.read()

                with zipfile.ZipFile(io.BytesIO(both_zip), "r") as zf:
                    self.assertIsNone(zf.testzip())
                    for info in zf.infolist():
                        self.assertEqual(info.compress_type, zipfile.ZIP_STORED)
                    self.assertEqual(
                        hashlib.sha256(zf.read("Gotham Cover (Cropped).png")).hexdigest(),
                        hashlib.sha256(cropped_png).hexdigest(),
                    )
                    self.assertEqual(
                        hashlib.sha256(zf.read("Gotham Cover.png")).hexdigest(),
                        hashlib.sha256(raw_png).hexdigest(),
                    )
                    self.assertEqual(
                        hashlib.sha256(zf.read("Knight Beat.wav")).hexdigest(),
                        hashlib.sha256(raw_wav).hexdigest(),
                    )
                    self.assertEqual(
                        hashlib.sha256(zf.read("Ref One.wav")).hexdigest(),
                        hashlib.sha256(raw_ref_wav).hexdigest(),
                    )

                # Separate single-file exports for either option remain 100% bit-exact
                with urllib.request.urlopen(
                    urllib.request.Request(
                        f"{base_url}/api/projects/{pid}/export-bundle",
                        data=json.dumps(
                            {
                                "exportMode": "separate",
                                "items": [{"id": "image:artwork", "include": True, "filename": "Gotham Cover.png"}],
                            }
                        ).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    ),
                    timeout=5,
                ) as orig_resp:
                    self.assertEqual(
                        hashlib.sha256(orig_resp.read()).hexdigest(),
                        hashlib.sha256(raw_png).hexdigest(),
                    )
                with urllib.request.urlopen(
                    urllib.request.Request(
                        f"{base_url}/api/projects/{pid}/export-bundle",
                        data=json.dumps(
                            {
                                "exportMode": "separate",
                                "croppedArtworkPngBase64": _b64.b64encode(cropped_png).decode("ascii"),
                                "items": [
                                    {"id": "image:artwork_cropped", "include": True, "filename": "Gotham Cover (Cropped).png"}
                                ],
                            }
                        ).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    ),
                    timeout=5,
                ) as crop_resp:
                    self.assertEqual(
                        hashlib.sha256(crop_resp.read()).hexdigest(),
                        hashlib.sha256(cropped_png).hexdigest(),
                    )
            finally:
                server.shutdown()
                server.server_close()

    def test_setup_header_labels_styling_metadata_and_ai_button_hold_edit_reset_delete_undo(self) -> None:
        win_root = Path(__file__).resolve().parents[1]
        repo_root = win_root.parent
        html = (win_root / "app" / "static" / "index.html").read_text(encoding="utf-8")
        css = (win_root / "app" / "static" / "styles.css").read_text(encoding="utf-8")
        app_js = (win_root / "app" / "static" / "app.js").read_text(encoding="utf-8")
        meta = json.loads((repo_root / "metadata.json").read_text(encoding="utf-8"))
        tsx = (repo_root / "src" / "App.tsx").read_text(encoding="utf-8")

        # 1. AI Studio microphone launch permission prompt suppressed cleanly
        self.assertEqual(meta.get("requestFramePermissions"), [])
        self.assertIn("MAJOR_CAPABILITY_SERVER_SIDE_GEMINI_API", meta.get("majorCapabilities", []))

        # 2. Setup / Hide Setup labels and unselected styling across Cloud Preview and Windows UI
        self.assertIn("{setupOpen ? 'Hide Setup' : 'Setup'}", tsx)
        self.assertIn("<span className=\"text-xs font-semibold text-zinc-100\">Setup</span>", tsx)
        self.assertNotIn("Song Setup</span>", tsx)
        self.assertIn("'text-zinc-400 hover:text-zinc-200 border border-transparent'", tsx)
        self.assertIn('id="btnToggleSetup" class="nav-btn btn-setup-toggle active"', html)
        self.assertIn('<span class="group-title">Setup</span>', html)
        self.assertNotIn('>Song Setup<', html)
        self.assertIn(".ai-btn-hold-menu", css)
        hold_block = html.split('id="aiButtonHoldMenu"', 1)[1].split("</div>", 1)[0]
        idx_edit = hold_block.index(">Edit<")
        idx_reset = hold_block.index(">Reset<")
        idx_delete = hold_block.index(">Delete<")
        idx_undo = hold_block.index(">Undo<")
        self.assertTrue(idx_edit < idx_reset < idx_delete < idx_undo)

        # 3. Live Node DOM test for Setup button text/active class + click-and-hold Edit/Reset/Delete/Undo on BOTH default and custom AI buttons
        _MockUiLlamaHandler.recorded_modes.clear()
        mock_llama = ThreadingHTTPServer(("127.0.0.1", 0), _MockUiLlamaHandler)
        mock_port = mock_llama.server_address[1]
        threading.Thread(target=mock_llama.serve_forever, daemon=True).start()
        try:
            with tempfile.TemporaryDirectory() as tmp:
                paths = AppPaths.from_root(Path(tmp) / "SongwriterAI")
                paths.ensure_managed_dirs()
                paths.llama_dir.mkdir(parents=True, exist_ok=True)
                (paths.llama_dir / "llama-server.exe").write_bytes(b"stub")
                paths.default_model_path().write_bytes(b"GGUF-stub")
                shutil.copytree(win_root / "app" / "static", paths.static_dir, dirs_exist_ok=True)

                llama_mgr = LlamaServerManager(paths, host="127.0.0.1", port=mock_port)
                server, ctx = create_server(paths=paths, host="127.0.0.1", port=0, llama_mgr=llama_mgr)
                base_url = f"http://127.0.0.1:{server.server_port}"
                threading.Thread(target=server.serve_forever, daemon=True).start()
                try:
                    script = rf"""
const assert = require("assert");
const fs = require("fs");
const vm = require("vm");
const baseUrl = {json.dumps(base_url)};

function makeClassList() {{
  const set = new Set();
  return {{
    add: (...cls) => cls.forEach((c) => set.add(c)),
    remove: (...cls) => cls.forEach((c) => set.delete(c)),
    contains: (c) => set.has(c),
    toggle: (c, force) => {{
      const next = force === undefined ? !set.has(c) : Boolean(force);
      if (next) set.add(c); else set.delete(c);
      return next;
    }},
  }};
}}

function fakeMatchesSelector(el, sel) {{
  return sel.split(",").map((s) => s.trim()).some((part) => {{
    if (part.startsWith("#")) return el.id === part.slice(1);
    if (part.startsWith(".")) return el.classList.contains(part.slice(1));
    return false;
  }});
}}

class FakeElement {{
  constructor(tag, id = "") {{
    this.tagName = tag.toUpperCase();
    this.id = id;
    this.classList = makeClassList();
    this.style = {{ setProperty: () => {{}} }};
    this.dataset = {{}};
    this.attributes = {{}};
    this.children = [];
    this.listeners = {{}};
    this.value = "";
    this.textContent = "";
    this.title = "";
    this.disabled = false;
    this.paused = true;
    this.selectionStart = 0;
    this.selectionEnd = 0;
    this.clientWidth = 480;
    this.scrollWidth = 480;
  }}
  set className(val) {{
    this.classList = makeClassList();
    String(val || "").split(/\s+/).filter(Boolean).forEach((c) => this.classList.add(c));
  }}
  appendChild(c) {{ this.children.push(c); return c; }}
  append(...items) {{ items.forEach((i) => this.appendChild(i)); }}
  set innerHTML(v) {{ if (v === "") this.children = []; }}
  addEventListener(type, fn) {{
    if (!this.listeners[type]) this.listeners[type] = [];
    this.listeners[type].push(fn);
  }}
  async dispatch(type, ev = {{}}) {{
    const e = {{ type, target: this, currentTarget: this, preventDefault() {{}}, stopPropagation() {{}}, ...ev }};
    for (const h of this.listeners[type] || []) await h(e);
  }}
  setAttribute(k, v) {{
    this.attributes[k] = String(v);
    if (k.startsWith("data-")) this.dataset[k.slice(5)] = String(v);
  }}
  getAttribute(k) {{ return this.attributes[k] ?? null; }}
  focus() {{}}
  blur() {{}}
  closest(sel) {{ return fakeMatchesSelector(this, sel) ? this : null; }}
  contains(node) {{ return node === this || this.children.some((c) => c.contains && c.contains(node)); }}
  getBoundingClientRect() {{ return {{ left: 120, top: 620, width: 90, height: 28 }}; }}
  querySelectorAll() {{ return []; }}
  querySelector() {{ return null; }}
}}

const byId = {{}};
function reg(tag, id, extra = {{}}) {{
  const el = new FakeElement(tag, id);
  if (extra.hidden) el.classList.add("hidden");
  if (extra.value !== undefined) el.value = extra.value;
  if (extra.textContent !== undefined) el.textContent = extra.textContent;
  Object.entries(extra.attrs || {{}}).forEach(([k, v]) => el.setAttribute(k, v));
  byId[id] = el;
  return el;
}}

[
  ["button", "btnToggleSetup"], ["button", "btnCloseSetup"], ["div", "drawerBackdrop", {{ hidden: true }}],
  ["div", "studioLayout"], ["aside", "panelSetup"], ["div", "setupResizeHandle"], ["select", "projectSelect"], ["button", "btnNewProject"],
  ["div", "projectError", {{ hidden: true }}],
  ["input", "briefTitle"], ["div", "titleLockItem", {{ hidden: true }}], ["span", "titleLockText"],
  ["button", "btnClearTitleLock", {{ hidden: true }}],
  ["input", "inputManualBpm"], ["input", "inputManualKey"],
  ["div", "bpmLockItem", {{ hidden: true }}], ["span", "bpmLockText"], ["button", "btnClearBpmLock", {{ hidden: true }}],
  ["div", "keyLockItem", {{ hidden: true }}], ["span", "keyLockText"], ["button", "btnClearKeyLock", {{ hidden: true }}],
  ["section", "centerStage"], ["div", "lyricColumn"], ["div", "sheetsStage"],
  ["div", "sheetCard-sheet-1"], ["div", "sheetBar-sheet-1"],
  ["button", "btnAddLyricSheet"], ["span", "sheetCountBadge", {{ textContent: "2/3" }}],
  ["button", "lyricWidthResizeHandle"], ["div", "dockAnchor"],
  ["details", "mainInstDetails"], ["details", "refDetails"], ["details", "imgDetails"], ["div", "mainInstCard", {{ hidden: true }}],
  ["button", "btnMainCardPlayPause"], ["span", "mainCardName"], ["button", "btnMainCardLyrics"],
  ["span", "mainCardTimeCurrent", {{ textContent: "00:00" }}], ["input", "mainCardSeekSlider", {{ value: "0" }}],
  ["span", "mainCardTimeDuration", {{ textContent: "00:00" }}],
  ["button", "mainCardVibeBtn"], ["textarea", "mainCardVibeInput", {{ hidden: true }}],
  ["label", "audioUploadLabel"], ["input", "audioFileInput"], ["button", "btnRemoveAudio", {{ hidden: true }}], ["div", "audioStatus"],
  ["span", "refCountBadge", {{ hidden: true }}], ["input", "refFileInput"], ["label", "refUploadLabel"], ["div", "refStatus"], ["div", "refList"],
  ["div", "refActionChooser", {{ hidden: true }}], ["button", "btnRefChooserClose"], ["button", "btnRefChooseRecord"], ["button", "btnRefChooseUpload"],
  ["div", "refRecorderCard", {{ hidden: true }}], ["span", "refRecDot"], ["span", "refRecClock"],
  ["button", "btnRefRecZoomReset", {{ hidden: true }}], ["span", "refRecScreenTag", {{ hidden: true }}], ["button", "btnRefRecUndo"], ["button", "btnRefRecRedo"], ["button", "btnRefRecClose"],
  ["div", "refRecWaveWrap"], ["canvas", "refRecCanvas"], ["div", "refRecEmptyHint"], ["div", "refRecTrimStartHandle", {{ hidden: true }}], ["div", "refRecTrimEndHandle", {{ hidden: true }}],
  ["input", "refRecZoomPan", {{ hidden: true }}],
  ["div", "refRecTrimMeta", {{ hidden: true }}], ["span", "refRecTrimKept"], ["span", "refRecTrimRange"], ["div", "refRecError", {{ hidden: true }}],
  ["button", "btnRefRecPunch", {{ hidden: true }}], ["button", "btnRefRecScreenAudio"], ["circle", "refRecScreenCircle"], ["button", "btnRefRecCenter"], ["button", "btnRefRecDone"],
  ["div", "refRecContextMenu", {{ hidden: true }}], ["button", "btnRefCtxCut"], ["button", "btnRefCtxCrossfade"], ["button", "btnRefCtxDelete"],
  ["label", "imgUploadLabel"], ["input", "imgFileInput"], ["button", "btnRemoveImg", {{ hidden: true }}], ["div", "imgStatus"],
  ["div", "artworkThumbStage", {{ hidden: true }}], ["button", "artworkThumbBtn", {{ hidden: true }}], ["img", "artworkThumbImg"], ["div", "imgVibeText", {{ hidden: true }}],
  ["div", "artworkModal", {{ hidden: true }}], ["button", "btnCloseArtworkModal"], ["div", "artworkFullStage"], ["img", "artworkFullImg"],
  ["div", "artworkModalTopMeta", {{ hidden: true }}],
  ["div", "artworkModalTitleRow"], ["button", "artworkModalTitle"], ["input", "artworkModalTitleInput", {{ hidden: true }}],
  ["div", "artworkModalMetaList"], ["div", "artworkModalFilenameRow"], ["div", "artworkModalFilename"],
  ["div", "artworkModalDescRow"], ["div", "artworkModalVibe"], ["button", "artworkModalDescText"],
  ["textarea", "artworkModalDescInput", {{ hidden: true }}], ["span", "artworkModalDims", {{ hidden: true }}],
  ["div", "lyricistModal", {{ hidden: true }}], ["button", "btnCloseLyricistModal"],
  ["div", "lyricistListView"], ["button", "btnStartCreateLyricist"],
  ["div", "lyricistEmpty"], ["div", "lyricistList", {{ hidden: true }}], ["div", "lyricistLimitHint", {{ hidden: true }}],
  ["div", "lyricistFormView", {{ hidden: true }}], ["button", "btnLyricistBack"],
  ["h2", "lyricistFormTitle", {{ textContent: "Create a Lyricist" }}],
  ["input", "inputLyricistName"], ["button", "btnPersonalityHelp"],
  ["span", "personalityCharCount", {{ textContent: "0/240" }}], ["div", "personalityHelpBox", {{ hidden: true }}],
  ["textarea", "inputLyricistPersonality"], ["span", "lyricistRefsCount", {{ hidden: true }}],
  ["button", "btnBrowseLyricist"], ["button", "btnNewLyricistLyrics"],
  ["div", "lyricistRefsList", {{ hidden: true }}], ["div", "lyricistFormError", {{ hidden: true }}],
  ["button", "btnSaveLyricist", {{ textContent: "Create Lyricist" }}],
  ["div", "lyricistBrowseView", {{ hidden: true }}], ["button", "btnBrowseBack"],
  ["div", "browseLyricsError", {{ hidden: true }}],
  ["button", "btnBrowseTabLyrics"], ["button", "btnBrowseTabSongs"],
  ["button", "btnBrowseUploadFiles"], ["input", "inputLyricistTxtFiles"], ["input", "inputBrowseSearch"],
  ["div", "browseLyricsTabPanel"], ["div", "browseCardsGrid"],
  ["button", "btnAddOrWriteNewLyrics"],
  ["div", "browseSongsTabPanel", {{ hidden: true }}], ["div", "browseSongsEmpty"],
  ["div", "browseSongsGrid", {{ hidden: true }}],
  ["button", "btnBrowseConfirmApply", {{ textContent: "Apply" }}],
  ["div", "lyricistNewLyricsView", {{ hidden: true }}], ["button", "btnNewLyricsBack"],
  ["h2", "newLyricsViewTitle", {{ textContent: "Add lyrics" }}],
  ["textarea", "inputNewRefText"], ["div", "newLyricsError", {{ hidden: true }}],
  ["button", "btnNewLyricsConfirmOk", {{ textContent: "OK" }}],
  ["textarea", "lyricsEditor"], ["div", "lockedBar", {{ hidden: true }}], ["span", "lockedCount"], ["div", "lockedList"],
  ["button", "btnUndo"], ["button", "btnRedo"], ["button", "btnSave"], ["span", "saveStatus"],
  ["button", "btnLockSelection"], ["button", "btnLyricsPreview"], ["button", "btnExportTxt"], ["div", "headerLyricistBar", {{ hidden: true }}],
  ["div", "lyricContextMenu", {{ hidden: true }}],
  ["button", "ctxCut"], ["button", "ctxCopy"], ["button", "ctxPaste"], ["button", "ctxSelectAll"],
  ["button", "ctxGenerateNext"], ["button", "ctxRewriteSelection"], ["button", "ctxSuggestRhymes"], ["button", "ctxLockLine"],
  ["div", "cowriterDock"], ["button", "btnMinimizeDock"], ["button", "floatingMagicDockBtn", {{ hidden: true }}],
  ["div", "cowriterDropdown", {{ hidden: true }}], ["button", "btnToggleCowriterDropdown"], ["button", "btnCloseDropdown"],
  ["input", "inputCustomBtnLabel"], ["textarea", "inputCustomBtnInstruction"],
  ["button", "btnAddCustomAiButton"], ["div", "customButtonsError", {{ hidden: true }}], ["div", "customButtonsManageList", {{ hidden: true }}],
  ["div", "aiButtonHoldMenu", {{ hidden: true }}],
  ["button", "btnAiHoldEdit", {{ textContent: "Edit" }}],
  ["button", "btnAiHoldReset", {{ hidden: true, textContent: "Reset" }}],
  ["button", "btnAiHoldDelete", {{ textContent: "Delete" }}],
  ["button", "btnAiHoldUndo", {{ textContent: "Undo" }}],
  ["div", "dockDirectError", {{ hidden: true }}], ["div", "aiError", {{ hidden: true }}], ["div", "aiThinking", {{ hidden: true }}],
  ["div", "suggestionsWrap", {{ hidden: true }}], ["div", "suggestionsList"], ["button", "btnClearSuggestions"],
  ["div", "dockChipsRow"], ["span", "dockCustomChips"], ["div", "dockScrollTrack"], ["div", "dockScrollThumb"],
  ["button", "btnOpenLyricist", {{ textContent: "+ Lyricist" }}],
  ["input", "aiInstruction"], ["button", "btnDockSend"], ["span", "llamaBadge"],
  ["audio", "audioPlayer"], ["button", "btnPlayPause"], ["span", "btnPlayPauseIcon"], ["span", "btnPlayPauseLabel"],
  ["span", "playerTrackName"], ["input", "seekBar"], ["span", "timeCurrent"], ["span", "timeDuration"], ["input", "volumeBar", {{ value: "1" }}], ["button", "btnToggleLoop"],
  ["div", "tab-studio"], ["div", "tab-diagnostics", {{ hidden: true }}], ["tbody", "diagTableBody"], ["pre", "diagReportPre"],
  ["div", "diagActionMessage", {{ hidden: true }}], ["button", "btnCopyDiagTop"], ["button", "btnCopyDiag"],
  ["button", "btnRefreshDiag"], ["button", "btnExportSourceReview"], ["button", "btnTestInference"], ["button", "btnCleanTemp"],
  ["div", "exportModal", {{ hidden: true }}], ["button", "btnCloseExportModal"], ["button", "btnExportModeZip"], ["button", "btnExportModeSeparate"],
  ["div", "exportArchiveField"], ["input", "inputExportArchiveName"], ["select", "selectExportTextFormat", {{ value: "txt" }}],
  ["input", "inputExportCustomExt", {{ hidden: true }}], ["input", "exportSelectAll"], ["span", "exportSelectedSummary"],
  ["div", "exportItemsList"], ["div", "exportModalError", {{ hidden: true }}], ["button", "btnCancelExport"], ["button", "btnConfirmExport"]
].forEach(([t, id, ex]) => reg(t, id, ex));

const dockChips = ["continue", "rewrite", "rhymes", "hook", "shorten", "emotion"].map((action) => {{
  const b = new FakeElement("button");
  b.setAttribute("data-action", action);
  b.classList.add("dock-chip");
  return b;
}});

const s1Actions = new FakeElement("div");
const s1Wrap = new FakeElement("div");
s1Wrap.appendChild(byId["lyricsEditor"]);
byId["sheetCard-sheet-1"].append(byId["sheetBar-sheet-1"], s1Wrap);
byId["sheetsStage"].appendChild(byId["sheetCard-sheet-1"]);

const docListeners = {{}};
const lsStore = {{}};
const fakeDocument = {{
  activeElement: null,
  body: {{ classList: makeClassList(), appendChild: () => {{}} }},
  getElementById: (id) => byId[id] || null,
  createElement: (tag) => new FakeElement(tag),
  querySelectorAll: (sel) => {{
    if (sel === ".dock-chip, #btnDockSend") return [...dockChips, byId["btnDockSend"]];
    if (sel === ".dock-chip") return dockChips;
    return [];
  }},
  addEventListener: (type, fn) => {{
    if (!docListeners[type]) docListeners[type] = [];
    docListeners[type].push(fn);
  }},
}};

const fakeWindow = {{
  innerWidth: 1280,
  innerHeight: 800,
  localStorage: {{
    getItem: (k) => (k in lsStore ? lsStore[k] : null),
    setItem: (k, v) => {{ lsStore[k] = String(v); }},
    removeItem: (k) => {{ delete lsStore[k]; }},
  }},
  location: {{ href: baseUrl }},
  addEventListener: () => {{}},
}};

const aiCalls = [];
const realFetch = globalThis.fetch;
const wrappedFetch = async (url, init) => {{
  const resolved = String(url).startsWith("http") ? url : `${{baseUrl}}${{url}}`;
  if (String(url).includes("/api/lyrics/generate")) {{
    aiCalls.push(JSON.parse(init.body));
  }}
  return realFetch(resolved, init);
}};

const context = {{
  window: fakeWindow,
  document: fakeDocument,
  navigator: {{ clipboard: {{ writeText: async () => {{}}, readText: async () => "" }} }},
  fetch: wrappedFetch,
  URL,
  FormData: globalThis.FormData,
  Blob: globalThis.Blob,
  File: globalThis.File,
  alert: () => {{}},
  console,
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  requestAnimationFrame: (fn) => setTimeout(fn, 0),
}};

vm.createContext(context);
vm.runInContext(fs.readFileSync({json.dumps(str(win_root / "app" / "static" / "app.js"))}, "utf8"), context);

(async () => {{
  for (const h of docListeners["DOMContentLoaded"] || []) await h({{ type: "DOMContentLoaded" }});
  await new Promise((r) => setTimeout(r, 150));

  // Verify Setup / Hide Setup label and active class toggles cleanly
  assert.strictEqual(byId["btnToggleSetup"].textContent, "Hide Setup");
  assert.strictEqual(byId["btnToggleSetup"].classList.contains("active"), true);
  await byId["btnToggleSetup"].dispatch("click");
  assert.strictEqual(byId["btnToggleSetup"].textContent, "Setup");
  assert.strictEqual(byId["btnToggleSetup"].classList.contains("active"), false);
  await byId["btnToggleSetup"].dispatch("click");
  assert.strictEqual(byId["btnToggleSetup"].textContent, "Hide Setup");
  assert.strictEqual(byId["btnToggleSetup"].classList.contains("active"), true);

  // Hold-click on untouched default button ("Continue"): Reset hidden, Undo disabled, AI NOT triggered on mouse release!
  const continueChip = dockChips[0];
  await continueChip.dispatch("mousedown", {{ button: 0, clientX: 120, clientY: 620 }});
  await new Promise((r) => setTimeout(r, 470));
  await continueChip.dispatch("mouseup");
  await continueChip.dispatch("click");
  assert.strictEqual(aiCalls.length, 0);
  assert.strictEqual(byId["aiButtonHoldMenu"].classList.contains("hidden"), false);
  assert.strictEqual(byId["btnAiHoldReset"].classList.contains("hidden"), true);
  assert.strictEqual(byId["btnAiHoldUndo"].disabled, true);

  // Edit default button -> opens editor pre-filled -> OK updates button & shows Reset + enables Undo
  await byId["btnAiHoldEdit"].dispatch("click");
  assert.strictEqual(byId["cowriterDropdown"].classList.contains("hidden"), false);
  assert.strictEqual(byId["inputCustomBtnLabel"].value, "Continue");
  assert.ok(byId["inputCustomBtnInstruction"].value.length > 20);
  assert.strictEqual(byId["btnAddCustomAiButton"].textContent, "OK");

  byId["inputCustomBtnLabel"].value = "Continue Nocturnal";
  byId["inputCustomBtnInstruction"].value = "Write two moody nocturnal rhyming bars.";
  await byId["btnAddCustomAiButton"].dispatch("click");
  assert.strictEqual(byId["cowriterDropdown"].classList.contains("hidden"), true);
  assert.strictEqual(continueChip.textContent, "Continue Nocturnal");

  // Click edited default button -> sends mode: "custom" with edited label & instruction
  await continueChip.dispatch("click");
  await new Promise((r) => setTimeout(r, 120));
  assert.strictEqual(aiCalls.length, 1);
  assert.strictEqual(aiCalls[0].mode, "custom");
  assert.strictEqual(aiCalls[0].buttonLabel, "Continue Nocturnal");
  assert.strictEqual(aiCalls[0].buttonInstruction, "Write two moody nocturnal rhyming bars.");

  // Hold edited default button -> Reset visible & Undo enabled -> Reset restores factory default "Continue"
  await continueChip.dispatch("mousedown", {{ button: 0, clientX: 120, clientY: 620 }});
  await new Promise((r) => setTimeout(r, 470));
  await continueChip.dispatch("mouseup");
  assert.strictEqual(byId["btnAiHoldReset"].classList.contains("hidden"), false);
  assert.strictEqual(byId["btnAiHoldUndo"].disabled, false);
  await byId["btnAiHoldReset"].dispatch("click");
  assert.strictEqual(continueChip.textContent, "Continue");
  assert.strictEqual(byId["aiButtonHoldMenu"].classList.contains("hidden"), true);

  // Hold reset default button -> Reset hidden again, Undo enabled -> Undo restores "Continue Nocturnal"!
  await continueChip.dispatch("mousedown", {{ button: 0, clientX: 120, clientY: 620 }});
  await new Promise((r) => setTimeout(r, 470));
  await continueChip.dispatch("mouseup");
  assert.strictEqual(byId["btnAiHoldReset"].classList.contains("hidden"), true);
  assert.strictEqual(byId["btnAiHoldUndo"].disabled, false);
  await byId["btnAiHoldUndo"].dispatch("click");
  assert.strictEqual(continueChip.textContent, "Continue Nocturnal");

  // Delete default button -> hides default chip cleanly
  await continueChip.dispatch("mousedown", {{ button: 0, clientX: 120, clientY: 620 }});
  await new Promise((r) => setTimeout(r, 470));
  await continueChip.dispatch("mouseup");
  assert.strictEqual(byId["btnAiHoldReset"].classList.contains("hidden"), false);
  await byId["btnAiHoldDelete"].dispatch("click");
  assert.strictEqual(continueChip.classList.contains("hidden"), true);

  // Create Custom Button -> hold Reset hidden -> Edit -> hold Reset visible -> Reset -> Undo -> Delete
  await byId["btnToggleCowriterDropdown"].dispatch("click");
  byId["inputCustomBtnLabel"].value = "Midnight Hook";
  byId["inputCustomBtnInstruction"].value = "Craft a hypnotic midnight hook.";
  await byId["btnAddCustomAiButton"].dispatch("click");
  assert.strictEqual(byId["dockCustomChips"].children.length, 1);
  let customChip = byId["dockCustomChips"].children[0];
  assert.strictEqual(customChip.textContent, "Midnight Hook");

  await customChip.dispatch("mousedown", {{ button: 0, clientX: 120, clientY: 620 }});
  await new Promise((r) => setTimeout(r, 470));
  await customChip.dispatch("mouseup");
  assert.strictEqual(byId["btnAiHoldReset"].classList.contains("hidden"), true);
  assert.strictEqual(byId["btnAiHoldUndo"].disabled, true);

  await byId["btnAiHoldEdit"].dispatch("click");
  byId["inputCustomBtnLabel"].value = "Neon Hook";
  byId["inputCustomBtnInstruction"].value = "Craft a bright neon hook.";
  await byId["btnAddCustomAiButton"].dispatch("click");
  customChip = byId["dockCustomChips"].children[0];
  assert.strictEqual(customChip.textContent, "Neon Hook");

  await customChip.dispatch("mousedown", {{ button: 0, clientX: 120, clientY: 620 }});
  await new Promise((r) => setTimeout(r, 470));
  await customChip.dispatch("mouseup");
  assert.strictEqual(byId["btnAiHoldReset"].classList.contains("hidden"), false);
  assert.strictEqual(byId["btnAiHoldUndo"].disabled, false);

  await byId["btnAiHoldReset"].dispatch("click");
  customChip = byId["dockCustomChips"].children[0];
  assert.strictEqual(customChip.textContent, "Midnight Hook");

  await customChip.dispatch("mousedown", {{ button: 0, clientX: 120, clientY: 620 }});
  await new Promise((r) => setTimeout(r, 470));
  await customChip.dispatch("mouseup");
  assert.strictEqual(byId["btnAiHoldReset"].classList.contains("hidden"), true);
  assert.strictEqual(byId["btnAiHoldUndo"].disabled, false);
  await byId["btnAiHoldUndo"].dispatch("click");
  customChip = byId["dockCustomChips"].children[0];
  assert.strictEqual(customChip.textContent, "Neon Hook");

  await customChip.dispatch("mousedown", {{ button: 0, clientX: 120, clientY: 620 }});
  await new Promise((r) => setTimeout(r, 470));
  await customChip.dispatch("mouseup");
  await byId["btnAiHoldDelete"].dispatch("click");
  assert.strictEqual(byId["dockCustomChips"].children.length, 0);
}})().catch((e) => {{ console.error(e); process.exit(1); }});
"""
                    proc = subprocess.run(
                        ["node", "-e", script],
                        capture_output=True,
                        text=True,
                        timeout=30,
                        check=False,
                    )
                    self.assertEqual(proc.returncode, 0, f"STDERR:\n{proc.stderr}\nSTDOUT:\n{proc.stdout}")
                    self.assertEqual(ctx.store.list_custom_buttons(), [])
                finally:
                    server.shutdown()
                    server.server_close()
        finally:
            mock_llama.shutdown()
            mock_llama.server_close()

    def test_android_dex_upload_resilience_and_screen_capture_parity(self) -> None:
        root_dir = Path(__file__).resolve().parents[2]
        app_tsx = (root_dir / "src" / "App.tsx").read_text(encoding="utf-8")
        audio_utils_ts = (root_dir / "src" / "audioRecorderUtils.ts").read_text(encoding="utf-8")
        rec_player_tsx = (root_dir / "src" / "AudioRefRecorderPlayer.tsx").read_text(encoding="utf-8")
        audio_analysis_ts = (root_dir / "src" / "audioAnalysis.ts").read_text(encoding="utf-8")
        draft_store_ts = (root_dir / "src" / "sessionDraftStore.ts").read_text(encoding="utf-8")
        server_ts = (root_dir / "server.ts").read_text(encoding="utf-8")
        app_js = (root_dir / "windows_app" / "app" / "static" / "app.js").read_text(encoding="utf-8")
        server_py = (root_dir / "windows_app" / "app" / "server.py").read_text(encoding="utf-8")

        # 1. Root-mounted file inputs, deferred value reset, sequential ref decode, bounded memory, and draft recovery
        self.assertIn("mainAudioFileInputRef", app_tsx)
        self.assertIn("refAudioPickerWrapRef", app_tsx)
        self.assertIn("markFilePickerPending", app_tsx)
        self.assertIn("flushCloudRecoveryDraft", app_tsx)
        self.assertIn("shouldAttemptRecoveryRestore", draft_store_ts)
        self.assertIn("analyzeAudioBufferDsp", audio_analysis_ts)
        self.assertIn("maxChannelSamples", audio_analysis_ts)
        self.assertNotIn("await Promise.all(\n      stagedItems.map", app_tsx)

        # 2. Screen Record Audio constraints, no silent mic fallback, and pure digital passthrough recovery
        self.assertIn("noAudioTrackFromPicker", audio_utils_ts)
        self.assertIn("policyOrPermissionDenied", audio_utils_ts)
        self.assertIn("navigator.permissions?.query", audio_utils_ts)
        self.assertIn("sanitizeCaptureChunkInPlace(chans, dc, srDec, true, activeModeRef.current === 'screen')", rec_player_tsx)
        self.assertIn("keepScreenVideoAliveHeadlessJs", app_js)
        self.assertIn("if (cap.isFallbackCarrier)", app_js)

        # 3. Permissions-Policy header & model-agnostic Content[] adapter
        self.assertIn('Permissions-Policy', server_ts)
        self.assertIn('self.send_header("Permissions-Policy"', server_py)
        self.assertIn("isContentArray", server_ts)

    def test_default_input_detection_and_windows_wasapi_loopback_bridge(self) -> None:
        root_dir = Path(__file__).resolve().parents[2]
        audio_utils_ts = (root_dir / "src" / "audioRecorderUtils.ts").read_text(encoding="utf-8")
        rec_player_tsx = (root_dir / "src" / "AudioRefRecorderPlayer.tsx").read_text(encoding="utf-8")
        app_js = (root_dir / "windows_app" / "app" / "static" / "app.js").read_text(encoding="utf-8")
        index_html = (root_dir / "windows_app" / "app" / "static" / "index.html").read_text(encoding="utf-8")

        # 1. Live OS Default Input detection & devicechange listener in React + Windows UI
        self.assertIn("stripBrowserDefaultPrefix", audio_utils_ts)
        self.assertIn("deviceId: { exact: 'default' }", audio_utils_ts)
        self.assertIn("defaultInputInfo", rec_player_tsx)
        self.assertIn("'devicechange'", rec_player_tsx)
        self.assertIn("refRecInputSelect", index_html)
        self.assertIn("syncRefRecInputsJs", app_js)
        self.assertIn('"devicechange"', app_js)

        # 2. Honest Android 10 / DeX messaging — must NOT instruct users to check nonexistent "Share audio" in DeX picker
        self.assertNotIn('check "Share audio" in the DeX screen picker', audio_utils_ts)
        self.assertIn("probeLocalWindowsLoopbackBridge", audio_utils_ts)
        self.assertIn("isWindowsLoopbackBridge", rec_player_tsx)
        self.assertIn("isWindowsLoopbackBridge", app_js)

        # 3. DAW default input/output flags and HTTP WASAPI Loopback bridge + CORS / PNA headers
        with tempfile.TemporaryDirectory() as tmp:
            paths = AppPaths.from_root(Path(tmp))
            httpd, ctx = create_server(paths, port=0)
            thread = threading.Thread(target=httpd.serve_forever, daemon=True)
            thread.start()
            port = httpd.server_address[1]
            try:
                dev_info = ctx.daw.list_audio_devices()
                self.assertIn("apolloReminder", dev_info)

                # CORS & Private Network Access preflight from aistudio.google.com
                req_opt = urllib.request.Request(
                    f"http://127.0.0.1:{port}/api/system-audio/capture/status",
                    method="OPTIONS",
                    headers={"Origin": "https://aistudio.google.com"},
                )
                with urllib.request.urlopen(req_opt, timeout=5) as resp:
                    self.assertEqual(resp.status, 204)
                    self.assertEqual(resp.headers.get("Access-Control-Allow-Origin"), "https://aistudio.google.com")
                    self.assertEqual(resp.headers.get("Access-Control-Allow-Private-Network"), "true")

                # Loopback status + simulated ring recording -> real 24-bit WAV output
                req_start = urllib.request.Request(
                    f"http://127.0.0.1:{port}/api/system-audio/capture/start",
                    data=json.dumps({"simulateSilentIfNoDevice": True}).encode("utf-8"),
                    headers={"Content-Type": "application/json", "Origin": "https://aistudio.google.com"},
                    method="POST",
                )
                with urllib.request.urlopen(req_start, timeout=5) as resp:
                    st_data = json.loads(resp.read().decode("utf-8"))
                    self.assertTrue(st_data["recording"])
                    self.assertEqual(st_data["bitDepth"], 24)

                tone_l = [0.25 * math.sin(2.0 * math.pi * 440.0 * i / 48000.0) for i in range(4800)]
                tone_r = [0.25 * math.cos(2.0 * math.pi * 440.0 * i / 48000.0) for i in range(4800)]
                ctx.daw.get_system_loopback_recorder().push_test_frames([tone_l, tone_r])

                req_stop = urllib.request.Request(
                    f"http://127.0.0.1:{port}/api/system-audio/capture/stop",
                    data=json.dumps({}).encode("utf-8"),
                    headers={"Content-Type": "application/json", "Origin": "https://aistudio.google.com"},
                    method="POST",
                )
                with urllib.request.urlopen(req_stop, timeout=5) as resp:
                    stop_data = json.loads(resp.read().decode("utf-8"))
                    self.assertFalse(stop_data["recording"])
                    self.assertEqual(stop_data["wavUrl"], "/api/system-audio/capture/latest.wav")
                    self.assertGreater(stop_data["framesWritten"], 0)

                req_wav = urllib.request.Request(
                    f"http://127.0.0.1:{port}/api/system-audio/capture/latest.wav",
                    headers={"Origin": "https://aistudio.google.com"},
                    method="GET",
                )
                with urllib.request.urlopen(req_wav, timeout=5) as resp:
                    wav_bytes = resp.read()
                    self.assertTrue(wav_bytes.startswith(b"RIFF"))
                    self.assertEqual(resp.headers.get("Access-Control-Allow-Origin"), "https://aistudio.google.com")
                    self.assertGreater(len(wav_bytes), 4800 * 2 * 3)
            finally:
                httpd.shutdown()
                httpd.server_close()

