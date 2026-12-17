/* SongwriterAI Studio — Pro Tools 2021.6 / 2021.7 Isolated Multitrack DAW Frontend
 * Modules: window.ProToolsShortcuts (daw_shortcuts.js) + backend /api/daw/* routes (daw_engine.py).
 * Never modifies the existing Lyrics Studio or user's original uploaded instrumental audio.
 */
(() => {
  "use strict";

  const TRACK_COLORS = [
    "#3b82f6", "#2563eb", "#0ea5e9", "#06b6d4", "#14b8a6", "#10b981",
    "#22c55e", "#84cc16", "#eab308", "#f59e0b", "#f97316", "#ef4444",
    "#ec4899", "#d946ef", "#a855f7", "#8b5cf6", "#6366f1", "#64748b",
    "#78716c", "#b45309", "#15803d", "#0369a1", "#6d28d9", "#be123c",
  ];

  const state = {
    activeTab: false,
    projectId: null,
    session: null,
    plugins: [],
    audioDevices: null,
    selectedTrackIds: new Set(),
    primaryTrackId: null,
    selectedClipId: null,
    clipboardClip: null,
    undoStack: [],
    redoStack: [],
    editMode: "grid", // shuffle | slip | spot | grid
    relativeGrid: false,
    gridDivision: "1/4",
    gridLinesVisible: true,
    nudgeUnit: "100ms",
    activeTool: "smart", // zoomer | trimmer | selector | grabber | scrubber | pencil | smart
    commandsFocus: true,
    tabToTransients: false,
    insertionFollowsPlayback: false,
    halfSpeed: false,
    loopPlayback: false,
    loopRecord: false,
    quickPunch: false,
    clickEnabled: false,
    countoffEnabled: false,
    playheadSec: 0,
    selectionStartSec: 0,
    selectionEndSec: 0,
    pixelsPerSec: 60, // scales up to 480000 for 1-sample zoom!
    verticalZoom: 1.0,
    scrollLeftPx: 0,
    scrollTopPx: 0,
    zoomTogglePrev: null,
    isPlaying: false,
    isRecording: false,
    drawerOpen: false,
    trackListOpen: true,
    clipListOpen: false,
    trackFilter: "",
    clipFilter: "",
    openPlaylistTrackId: null,
    livePeakHold: 0,
    liveClipped: false,
    xruns: 0,
    sysUsage: { cpuPercent: 0, ramMb: 0, allocatedAudioTracks: 0 },
    peakCache: new Map(), // key -> { peaks, sampleRate, channels, durationSec }
    rawWindowCache: new Map(), // key -> { mode, samples, startSec, durationSec }
    activeAudioBuffers: new Map(), // fileRelPath -> AudioBuffer
    playbackAudioCtx: null,
    playbackNodes: [],
    playbackTimerId: null,
    playbackAnchorWall: 0,
    playbackAnchorSec: 0,
    recordPollId: null,
    aiAnswer: "",
    activeModal: null, // modal id string
  };

  let shortcutMgr = null;
  let rootEl = null;
  let rafDrawPending = false;

  function escHtml(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function getActiveProjectId() {
    const sel = document.getElementById("projectSelect");
    if (sel && sel.value) return sel.value;
    return state.projectId || "default";
  }

  async function apiJson(url, opts) {
    const res = await fetch(url, opts);
    const txt = await res.text();
    let data = {};
    try {
      data = txt ? JSON.parse(txt) : {};
    } catch {
      data = { error: txt || res.statusText };
    }
    if (!res.ok) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    return data;
  }

  function cloneSessionSnapshot() {
    return JSON.parse(JSON.stringify(state.session));
  }

  function pushUndo() {
    if (!state.session) return;
    state.undoStack.push(cloneSessionSnapshot());
    if (state.undoStack.length > 40) state.undoStack.shift();
    state.redoStack = [];
  }

  function undo() {
    if (!state.undoStack.length) return;
    state.redoStack.push(cloneSessionSnapshot());
    state.session = state.undoStack.pop();
    persistSession();
    renderAll();
  }

  function redo() {
    if (!state.redoStack.length) return;
    state.undoStack.push(cloneSessionSnapshot());
    state.session = state.redoStack.pop();
    persistSession();
    renderAll();
  }

  let saveDebounceTimer = null;
  function persistSession(immediate) {
    if (!state.session || !state.projectId) return;
    clearTimeout(saveDebounceTimer);
    const run = async () => {
      try {
        const saved = await apiJson(`/api/daw/projects/${encodeURIComponent(state.projectId)}/session`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(state.session),
        });
        state.session = saved;
        setStatusBadge("Saved");
      } catch (err) {
        setStatusBadge(`Save err: ${err.message}`);
      }
    };
    if (immediate) run();
    else saveDebounceTimer = setTimeout(run, 350);
  }

  function setStatusBadge(text) {
    const el = document.getElementById("ptSessionStatusBadge");
    if (el) el.textContent = text;
  }

  function formatMinSec(sec) {
    const s = Math.max(0, Number(sec) || 0);
    const mins = Math.floor(s / 60);
    const rem = s % 60;
    const whole = Math.floor(rem);
    const ms = Math.floor((rem - whole) * 1000);
    return `${String(mins).padStart(2, "0")}:${String(whole).padStart(2, "0")}.${String(ms).padStart(3, "0")}`;
  }

  function formatBarsBeats(sec) {
    const bpm = Number(state.session?.bpm || 120) || 120;
    const beatSec = 60.0 / bpm;
    const totalBeats = Math.max(0, Number(sec) || 0) / beatSec;
    const bar = Math.floor(totalBeats / 4) + 1;
    const beat = Math.floor(totalBeats % 4) + 1;
    const tick = Math.floor((totalBeats - Math.floor(totalBeats)) * 960);
    return `${bar}|${beat}|${String(tick).padStart(3, "0")}`;
  }

  function getGridStepSec() {
    const bpm = Number(state.session?.bpm || 120) || 120;
    const quarter = 60.0 / bpm;
    const map = { "1/1": 4, "1/2": 2, "1/4": 1, "1/8": 0.5, "1/16": 0.25, "1/32": 0.125 };
    return quarter * (map[state.gridDivision] || 1);
  }

  function snapTime(sec) {
    if (state.editMode !== "grid") return Math.max(0, sec);
    const step = getGridStepSec();
    return Math.max(0, Math.round(sec / step) * step);
  }

  function computeEffectiveFormat(track) {
    let isStereo = track.channelFormat === "stereo";
    let converted = false;
    let triggerSlot = -1;
    (track.inserts || []).forEach((ins, idx) => {
      if (!ins || ins.bypassed) return;
      const pFmt = String(ins.format || "").toLowerCase();
      if (pFmt === "stereo" || pFmt === "mono-to-stereo" || pFmt === "m2s" || ins.monoToStereo) {
        if (track.channelFormat === "mono") {
          isStereo = true;
          converted = true;
          if (triggerSlot < 0) triggerSlot = idx;
        }
      }
    });
    return {
      effectiveFormat: isStereo ? "stereo" : "mono",
      convertedMonoToStereo: converted,
      triggerSlot,
    };
  }

  function getTargetTracksForClick(trackId, e) {
    const tracks = state.session?.tracks || [];
    if (e && e.altKey && e.shiftKey && state.selectedTrackIds.size > 0) {
      return tracks.filter((t) => state.selectedTrackIds.has(t.id));
    }
    if (e && e.altKey && !e.shiftKey) {
      return tracks;
    }
    const one = tracks.find((t) => t.id === trackId);
    return one ? [one] : [];
  }

  async function applyLoadedDawSession(projectId, sessionObj) {
    stopPlayback(false);
    state.projectId = projectId || getActiveProjectId();
    state.undoStack = [];
    state.redoStack = [];
    state.selectedClipId = null;
    state.peakCache.clear();
    state.activeAudioBuffers.clear();
    const session = sessionObj || (await apiJson(`/api/daw/projects/${encodeURIComponent(state.projectId)}/session`));
    state.session = session;
    state.primaryTrackId = session.tracks?.length ? session.tracks[0].id : null;
    state.selectedTrackIds = state.primaryTrackId ? new Set([state.primaryTrackId]) : new Set();
    if (!state.plugins || state.plugins.length === 0) {
      try {
        const pluginsRes = await apiJson("/api/daw/plugins");
        state.plugins = pluginsRes.plugins || [];
      } catch {}
    }
    try {
      state.sysUsage = await apiJson(`/api/daw/system-usage?projectId=${encodeURIComponent(state.projectId)}`);
    } catch {}
    ensureShellBuilt();
    renderAll();
    prefetchClipPeaks();
  }

  async function resetAndLoadSession(projectId, sessionObj) {
    try {
      await applyLoadedDawSession(projectId, sessionObj);
    } catch (err) {
      setStatusBadge(`Load failed: ${err.message}`);
    }
  }

  async function loadProjectSession(projectId) {
    state.projectId = projectId || getActiveProjectId();
    if (!state.projectId) return;
    try {
      const [session, pluginsRes, sysRes] = await Promise.all([
        apiJson(`/api/daw/projects/${encodeURIComponent(state.projectId)}/session`),
        apiJson("/api/daw/plugins"),
        apiJson(`/api/daw/system-usage?projectId=${encodeURIComponent(state.projectId)}`),
      ]);
      state.plugins = pluginsRes.plugins || [];
      state.sysUsage = sysRes;
      await applyLoadedDawSession(state.projectId, session);
    } catch (err) {
      setStatusBadge(`Load failed: ${err.message}`);
    }
  }

  async function prefetchClipPeaks() {
    if (!state.session || !state.projectId) return;
    for (const trk of state.session.tracks || []) {
      for (const clip of trk.clips || []) {
        if (!clip.fileRelPath || state.peakCache.has(clip.fileRelPath)) continue;
        try {
          const data = await apiJson(
            `/api/daw/projects/${encodeURIComponent(state.projectId)}/peaks?fileRelPath=${encodeURIComponent(clip.fileRelPath)}&bins=1200`
          );
          state.peakCache.set(clip.fileRelPath, data);
          if (data.durationSec && (!clip.durationSec || clip.isOriginalInstrumental)) {
            clip.durationSec = data.durationSec;
          }
          scheduleCanvasRedraw();
        } catch {
          // Ignore unreadable external/compressed peaks cleanly
        }
      }
    }
  }

  function audioUrlForClip(clip) {
    if (!clip || !clip.fileRelPath || !state.projectId) return null;
    if (clip.fileRelPath.startsWith("instrumental:")) {
      return `/api/projects/${encodeURIComponent(state.projectId)}/instrumental`;
    }
    return `/api/daw/projects/${encodeURIComponent(state.projectId)}/audio?fileRelPath=${encodeURIComponent(clip.fileRelPath)}`;
  }

  async function fetchSampleWindowIfZoomed(clip, startSec, durationSec) {
    if (!clip?.fileRelPath || !state.projectId) return null;
    const key = `${clip.fileRelPath}:${startSec.toFixed(5)}:${durationSec.toFixed(5)}`;
    if (state.rawWindowCache.has(key)) return state.rawWindowCache.get(key);
    if (state.rawWindowCache.has(key + ":loading")) return null;
    state.rawWindowCache.set(key + ":loading", true);
    try {
      const data = await apiJson(
        `/api/daw/projects/${encodeURIComponent(state.projectId)}/sample-window?fileRelPath=${encodeURIComponent(clip.fileRelPath)}&startSec=${encodeURIComponent(startSec.toFixed(6))}&durationSec=${encodeURIComponent(durationSec.toFixed(6))}`
      );
      if (state.rawWindowCache.size > 48) {
        const firstKey = state.rawWindowCache.keys().next().value;
        state.rawWindowCache.delete(firstKey);
      }
      state.rawWindowCache.set(key, data);
      scheduleCanvasRedraw();
      return data;
    } catch {
      return null;
    } finally {
      state.rawWindowCache.delete(key + ":loading");
    }
  }

  // Real Web Audio Multitrack Playback + Click Track
  function ensureAudioContext() {
    if (!state.playbackAudioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) throw new Error("Web Audio API unavailable");
      state.playbackAudioCtx = new AC({ sampleRate: Number(state.session?.sampleRate || 48000) || 48000 });
    }
    if (state.playbackAudioCtx.state === "suspended") {
      state.playbackAudioCtx.resume().catch(() => {});
    }
    return state.playbackAudioCtx;
  }

  async function getDecodedBuffer(clip) {
    if (!clip?.fileRelPath) return null;
    if (state.activeAudioBuffers.has(clip.fileRelPath)) return state.activeAudioBuffers.get(clip.fileRelPath);
    const url = audioUrlForClip(clip);
    if (!url) return null;
    const ctx = ensureAudioContext();
    const resp = await fetch(url);
    if (!resp.ok) return null;
    const ab = await resp.arrayBuffer();
    const decoded = await ctx.decodeAudioData(ab);
    state.activeAudioBuffers.set(clip.fileRelPath, decoded);
    return decoded;
  }

  async function startPlayback() {
    if (!state.session) return;
    stopPlayback(false);
    let ctx;
    try {
      ctx = ensureAudioContext();
    } catch (err) {
      setStatusBadge(err.message);
      return;
    }

    const rate = state.halfSpeed ? 0.5 : 1.0;
    const startSec = Math.max(0, state.playheadSec);
    const anySolo = (state.session.tracks || []).some((t) => t.solo && !t.mute);

    // Compute simple bus gain graph
    const masterTrk = (state.session.tracks || []).find((t) => t.type === "master");
    const masterGainVal = masterTrk && !masterTrk.mute ? Math.pow(10, (Number(masterTrk.volumeDb) || 0) / 20) : 1.0;

    state.playbackNodes = [];
    const whenStart = ctx.currentTime + 0.03;

    for (const trk of state.session.tracks || []) {
      if (trk.type !== "audio") continue;
      if (trk.mute) continue;
      if (anySolo && !trk.solo && !trk.soloSafe) continue;
      const trkGainDb = Number(trk.volumeDb || 0);
      const trkLin = Math.pow(10, trkGainDb / 20) * masterGainVal;
      for (const clip of trk.clips || []) {
        if (clip.muted) continue;
        const cStart = Number(clip.startSec || 0);
        const cDur = Number(clip.durationSec || 0);
        const cEnd = cStart + cDur;
        if (cEnd <= startSec) continue;
        const buf = await getDecodedBuffer(clip).catch(() => null);
        if (!buf) continue;
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.playbackRate.value = rate;
        const gNode = ctx.createGain();
        const clipLin = Math.pow(10, (Number(clip.gainDb) || 0) / 20) * trkLin;
        gNode.gain.value = clamp(clipLin, 0, 2.0);
        const panNode = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
        if (panNode) {
          panNode.pan.value = clamp(Number(trk.pan || 0), -1, 1);
          src.connect(gNode).connect(panNode).connect(ctx.destination);
        } else {
          src.connect(gNode).connect(ctx.destination);
        }
        const offsetInClip = Math.max(0, startSec - cStart) + Number(clip.trimStartSec || 0);
        const delayFromNow = Math.max(0, cStart - startSec) / rate;
        const playDur = Math.max(0.05, cDur - Math.max(0, startSec - cStart));
        src.start(whenStart + delayFromNow, offsetInClip, playDur);
        state.playbackNodes.push({ src, gNode });
      }
    }

    state.isPlaying = true;
    state.playbackAnchorWall = performance.now();
    state.playbackAnchorSec = startSec;
    updateTransportUi();

    let lastClickBeat = -1;
    state.playbackTimerId = setInterval(() => {
      if (!state.isPlaying) return;
      const elapsed = ((performance.now() - state.playbackAnchorWall) / 1000) * rate;
      state.playheadSec = state.playbackAnchorSec + elapsed;
      if (state.loopPlayback && state.selectionEndSec > state.selectionStartSec + 0.1 && state.playheadSec >= state.selectionEndSec) {
        state.playheadSec = state.selectionStartSec;
        startPlayback();
        return;
      }
      if (state.clickEnabled && ctx) {
        const bpm = Number(state.session?.bpm || 120) || 120;
        const beatIdx = Math.floor(state.playheadSec / (60.0 / bpm));
        if (beatIdx !== lastClickBeat) {
          lastClickBeat = beatIdx;
          triggerMetronomeClick(ctx, beatIdx % 4 === 0);
        }
      }
      updateCounterOnly();
      scheduleCanvasRedraw();
    }, 30);
  }

  function triggerMetronomeClick(ctx, accent) {
    try {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.value = accent ? 1180 : 780;
      gain.gain.setValueAtTime(0.18, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.045);
      osc.connect(gain).connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.05);
    } catch {}
  }

  function stopPlayback(resetCursor) {
    state.isPlaying = false;
    clearInterval(state.playbackTimerId);
    state.playbackTimerId = null;
    for (const n of state.playbackNodes) {
      try { n.src.stop(); } catch {}
    }
    state.playbackNodes = [];
    if (resetCursor && !state.insertionFollowsPlayback) {
      state.playheadSec = state.selectionStartSec || 0;
    }
    updateTransportUi();
    scheduleCanvasRedraw();
  }

  // Real Hardware Recording via /api/daw/projects/:id/record/*
  async function toggleRecording() {
    if (!state.projectId || !state.session) return;
    if (state.isRecording) {
      try {
        const res = await apiJson(`/api/daw/projects/${encodeURIComponent(state.projectId)}/record/stop`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ discard: false, trackId: findArmedTrackId(), startSec: state.playheadSec }),
        });
        state.isRecording = false;
        clearInterval(state.recordPollId);
        state.recordPollId = null;
        if (res.session) state.session = res.session;
        setStatusBadge("Take captured");
        renderAll();
        prefetchClipPeaks();
      } catch (err) {
        setStatusBadge(`Stop rec err: ${err.message}`);
      }
      return;
    }

    const armedTrackId = findArmedTrackId();
    const trk = (state.session.tracks || []).find((t) => t.id === armedTrackId);
    try {
      const pe = state.session.playbackEngine || {};
      await apiJson(`/api/daw/projects/${encodeURIComponent(state.projectId)}/record/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          trackId: armedTrackId,
          channels: trk?.channelFormat === "stereo" ? 2 : 1,
          sampleRate: pe.sampleRate || state.session.sampleRate || 48000,
          bitDepth: pe.captureBitDepth || 24,
          bufferSize: pe.bufferSize || 256,
          deviceIndex: pe.inputDevice ?? null,
        }),
      });
      state.isRecording = true;
      updateTransportUi();
      setStatusBadge("Recording...");
      state.recordPollId = setInterval(pollRecorderStatus, 140);
    } catch (err) {
      setStatusBadge(`Record err: ${err.message}`);
      openModal("playbackEngine");
    }
  }

  async function abortRecording() {
    if (!state.isRecording || !state.projectId) return;
    try {
      await apiJson(`/api/daw/projects/${encodeURIComponent(state.projectId)}/record/stop`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ discard: true }),
      });
    } catch {}
    state.isRecording = false;
    clearInterval(state.recordPollId);
    state.recordPollId = null;
    updateTransportUi();
    setStatusBadge("Recording discarded");
  }

  async function pollRecorderStatus() {
    if (!state.projectId) return;
    try {
      const st = await apiJson(`/api/daw/projects/${encodeURIComponent(state.projectId)}/record/status`);
      state.livePeakHold = Math.max(state.livePeakHold, Number(st.peakLinear || 0));
      if (st.clipped) state.liveClipped = true;
      state.xruns = Number(st.xruns || 0);
      updateSystemClusterUi();
    } catch {}
  }

  function findArmedTrackId() {
    const tracks = state.session?.tracks || [];
    const armed = tracks.find((t) => t.type === "audio" && t.recordArm && !t.recordSafe);
    if (armed) return armed.id;
    const firstAudio = tracks.find((t) => t.type === "audio");
    return firstAudio ? firstAudio.id : null;
  }

  async function clearClipIndicators() {
    state.liveClipped = false;
    state.livePeakHold = 0;
    if (state.projectId) {
      apiJson(`/api/daw/projects/${encodeURIComponent(state.projectId)}/record/clear-clip`, { method: "POST" }).catch(() => {});
    }
    updateSystemClusterUi();
  }

  function getNudgeStepSec() {
    const bpm = Number(state.session?.bpm || 120) || 120;
    const sr = Number(state.session?.sampleRate || 48000) || 48000;
    const quarter = 60.0 / bpm;
    switch (state.nudgeUnit) {
      case "10ms": return 0.01;
      case "100ms": return 0.1;
      case "1/16": return quarter * 0.25;
      case "1/4": return quarter;
      case "100smp": return 100 / sr;
      case "1000smp": return 1000 / sr;
      default: return 0.1;
    }
  }

  // Render Shell Structure Once
  function ensureShellBuilt() {
    rootEl = document.getElementById("tab-daw");
    if (!rootEl || rootEl.dataset.initialized === "1") return;
    rootEl.dataset.initialized = "1";

    rootEl.innerHTML = `
      <div class="pt-menubar" id="ptMenuBarContainer">
        <div class="pt-menus-left" id="ptMenuBar"></div>
        <div class="pt-menubar-right">
          <span id="ptSessionStatusBadge" class="pt-status-chip">Pro Tools 2021 Engine Ready</span>
          <span id="ptDeviceBadge" class="pt-status-chip">48 kHz / 24-bit</span>
        </div>
      </div>

      <div class="pt-toolbar">
        <!-- 1. Far Left: Commands Focus + 2x2 Edit Modes + Abs/Rel Grid -->
        <div class="pt-cluster">
          <button id="ptBtnCmdFocus" class="pt-btn pt-focus-btn active" type="button" title="Commands Keyboard Focus (Ctrl+Alt+1 / Alt+K)">a..z</button>
          <div class="pt-modes-grid">
            <button class="pt-btn pt-mode-shuffle" data-edit-mode="shuffle" type="button" title="Shuffle (F1)">Shuffle</button>
            <button class="pt-btn pt-mode-slip" data-edit-mode="slip" type="button" title="Slip (F2)">Slip</button>
            <button class="pt-btn pt-mode-spot" data-edit-mode="spot" type="button" title="Spot (F3)">Spot</button>
            <button class="pt-btn pt-mode-grid active" data-edit-mode="grid" type="button" title="Grid (F4)">Grid</button>
          </div>
          <button id="ptBtnRelGrid" class="pt-btn" type="button" title="Absolute / Relative Grid (Shift+F4)">Abs</button>
        </div>

        <!-- 2. Edit Tools with Smart Tool Bracket spanning Trim + Sel + Grab -->
        <div class="pt-cluster" aria-label="Edit Tools">
          <button class="pt-btn" data-tool="zoomer" type="button" title="Zoomer (F5 / Ctrl+1)">Zoom</button>
          <div class="pt-smart-bracket-wrap">
            <button id="ptBtnSmartBracket" class="pt-smart-bracket-bar active" data-tool="smart" type="button" title="Smart Tool (Trim + Sel + Grab · Ctrl+7)">SMART</button>
            <div class="pt-smart-tools-row">
              <button class="pt-btn" data-tool="trimmer" type="button" title="Trimmer (F6 / Ctrl+2)">Trim</button>
              <button class="pt-btn" data-tool="selector" type="button" title="Selector (F7 / Ctrl+3)">Sel</button>
              <button class="pt-btn" data-tool="grabber" type="button" title="Grabber (F8 / Ctrl+4)">Grab</button>
            </div>
          </div>
          <button class="pt-btn" data-tool="scrubber" type="button" title="Scrubber (F9 / Ctrl+5)">Scrub</button>
          <button class="pt-btn" data-tool="pencil" type="button" title="Pencil (F10 / Ctrl+6)">Pen</button>
        </div>

        <!-- 3. Center-Left: #111111 Main Counter + Grid + Blue Show/Hide Grid Lines + Nudge -->
        <div class="pt-counter-box" title="Main Counter (Bars|Beats / Min:Sec)">
          <div id="ptCounterMain" class="pt-counter-main">00:00.000</div>
          <div class="pt-counter-sub">
            <span id="ptCounterBars">1|1|000</span>
            <span id="ptCounterZoom">60 px/s</span>
          </div>
        </div>

        <div class="pt-cluster pt-grid-controls">
          <label title="Session Tempo">BPM <input id="ptInputBpm" class="pt-input-mini" type="number" min="30" max="300" step="0.1" value="120" /></label>
          <label title="Grid Value">Grid
            <select id="ptSelectGridDiv" class="pt-select-mini">
              <option value="1/1">1/1</option>
              <option value="1/2">1/2</option>
              <option value="1/4" selected>1/4</option>
              <option value="1/8">1/8</option>
              <option value="1/16">1/16</option>
              <option value="1/32">1/32</option>
            </select>
          </label>
          <button id="ptBtnGridLines" class="pt-btn pt-grid-toggle-btn active" type="button" title="Show/Hide Vertical Grid Lines (Ctrl+Alt+G)">Grid Lines</button>
          <label title="Nudge Step Size">Nudge
            <select id="ptSelectNudgeUnit" class="pt-select-mini">
              <option value="10ms">10ms</option>
              <option value="100ms" selected>100ms</option>
              <option value="1/16">1/16</option>
              <option value="1/4">1/4</option>
              <option value="100smp">100smp</option>
              <option value="1000smp">1000smp</option>
            </select>
          </label>
          <button id="ptBtnNudgeLeft" class="pt-btn" type="button" title="Nudge Earlier (&lt;)">&lt;</button>
          <button id="ptBtnNudgeRight" class="pt-btn" type="button" title="Nudge Later (&gt;)">&gt;</button>
        </div>

        <!-- 4. Center-Right: Transport + Zoom Presets -->
        <div class="pt-cluster" id="ptTransportCluster" aria-label="Transport">
          <button id="ptBtnRtz" class="pt-btn" type="button" title="Return to Zero (Enter)">|&lt;</button>
          <button id="ptBtnRew" class="pt-btn" type="button" title="Rewind (Numpad 1)">&lt;&lt;</button>
          <button id="ptBtnStop" class="pt-btn" type="button" title="Stop (Space)">■</button>
          <button id="ptBtnPlay" class="pt-btn" type="button" title="Play (Space / Numpad 0)">▶</button>
          <button id="ptBtnHalfSpeed" class="pt-btn" type="button" title="Half-Speed (Shift+Space)">0.5x</button>
          <button id="ptBtnFf" class="pt-btn" type="button" title="Fast Forward (Numpad 2)">&gt;&gt;</button>
          <button id="ptBtnRec" class="pt-btn" type="button" title="Record (Ctrl+Space / F12 / Numpad 3)">●</button>
          <button id="ptBtnLoop" class="pt-btn" type="button" title="Loop Playback (Ctrl+Shift+L / Numpad 4)">Loop</button>
          <button id="ptBtnLoopRec" class="pt-btn" type="button" title="Loop Record (Alt+L / Numpad 5)">LRec</button>
          <button id="ptBtnClick" class="pt-btn" type="button" title="Metronome Click (Ctrl+K / Numpad 7)">Click</button>
          <button id="ptBtnCountoff" class="pt-btn" type="button" title="Count-Off (Numpad 8)">Count</button>
          <button id="ptBtnDropMarker" class="pt-btn" type="button" title="Drop Memory Location Marker (Numpad Enter)">+Mkr</button>
        </div>

        <div class="pt-cluster" aria-label="Zoom Memory Presets">
          <button class="pt-btn" data-zoom-preset="1" type="button" title="Zoom Preset 1">1</button>
          <button class="pt-btn" data-zoom-preset="2" type="button" title="Zoom Preset 2">2</button>
          <button class="pt-btn" data-zoom-preset="3" type="button" title="Zoom Preset 3">3</button>
          <button class="pt-btn" data-zoom-preset="4" type="button" title="Zoom Preset 4">4</button>
          <button class="pt-btn" data-zoom-preset="5" type="button" title="Zoom Preset 5 (Raw PCM Sample)">5</button>
          <button id="ptBtnZoomFit" class="pt-btn" type="button" title="Fit Session (Alt+A)">Fit</button>
        </div>

        <!-- 5. Far Right: Lyrics & AI button DIRECTLY TO THE LEFT of Upright Vertical Stereo Loudness Meter -->
        <div class="pt-toolbar-right-meter">
          <button id="ptBtnToggleDrawer" class="pt-lyrics-ai-btn" data-testid="daw-lyrics-ai-btn" type="button" title="Open Read-Only Lyrics Sheet &amp; Studio AI Assistant">Lyrics &amp; AI</button>
          <div class="pt-toolbar-meter-wrap" data-testid="daw-vertical-loudness-meter" title="Stereo Master Loudness Meter &amp; System Usage">
            <div id="ptToolbarVerticalMeter" class="pt-toolbar-vmeter" title="Click to clear peak hold">
              <div id="ptToolbarMeterL" class="pt-toolbar-vmeter-ch" style="height:10%;"></div>
              <div id="ptToolbarMeterR" class="pt-toolbar-vmeter-ch" style="height:10%;"></div>
            </div>
            <div class="pt-meter-meta-col">
              <button id="ptClipLed" class="pt-clip-led" type="button" title="Clear Clip Hold (Alt+C)">CLIP</button>
              <span id="ptSysXruns" title="Capture XRUN dropouts">XR 0</span>
            </div>
          </div>
          <div id="ptSysUsageCluster" class="pt-status-chip" style="cursor:pointer;" title="System Usage (Ctrl+Numpad 3)">
            <span id="ptSysCpuRam">CPU 0% | RAM 0 MB</span>
          </div>
        </div>
      </div>

      <div class="pt-view-strip">
        <div class="pt-view-checks">
          <button id="ptBtnToggleEditMix" class="pt-btn" type="button" title="Toggle Edit / Mix (Ctrl+=)">Window: Edit</button>
          <button id="ptBtnNarrowMix" class="pt-btn" type="button" title="Narrow Mix (Ctrl+Alt+M)">Narrow Mix</button>
          <button id="ptBtnToggleTrackList" class="pt-btn active" type="button" title="Toggle Track List &amp; Groups Sidebar">Tracks List</button>
          <button id="ptBtnToggleClipList" class="pt-btn" type="button" title="Toggle Clip List Sidebar">Clip List</button>
          <label><input id="ptChkInsAE" type="checkbox" checked /> Inserts A-E</label>
          <label><input id="ptChkInsFJ" type="checkbox" checked /> Inserts F-J</label>
          <label><input id="ptChkSendAE" type="checkbox" checked /> Sends A-E</label>
          <label><input id="ptChkSendFJ" type="checkbox" checked /> Sends F-J</label>
          <label><input id="ptChkIo" type="checkbox" checked /> I/O</label>
          <button id="ptBtnTabTransients" class="pt-btn" type="button" title="Tab to Transients (Ctrl+Alt+Tab)">Tab&rarr;Trans</button>
          <button id="ptBtnThemeToggle" class="pt-btn" type="button">Theme: Dark</button>
        </div>
        <div style="display:flex;align-items:center;gap:5px;">
          <button id="ptBtnNewTrackQuick" class="pt-btn" type="button" title="New Tracks (Ctrl+Shift+N)">+ Track</button>
          <button id="ptBtnAudioSuiteQuick" class="pt-btn" type="button" title="Offline AudioSuite DSP">AudioSuite</button>
          <button id="ptBtnBounceQuick" class="pt-btn" type="button" title="Bounce to Disk (Ctrl+Alt+B)">Bounce WAV</button>
          <button id="ptBtnShortcutsModal" class="pt-btn" type="button" title="Keyboard Shortcuts (? / F11)">Shortcuts</button>
        </div>
      </div>

      <div class="pt-workspace-body">
        <div id="ptEditWindow" class="pt-edit-window">
          <!-- Collapsible Left Track List & Groups Sidebar -->
          <aside id="ptTrackListSidebar" class="pt-tracklist-sidebar" aria-label="Track List and Groups">
            <div class="pt-sidebar-head">
              <span>Tracks</span>
              <button id="ptBtnSidebarAddTrack" class="pt-btn" type="button" title="New Track">+</button>
            </div>
            <input id="ptTrackFilterInput" class="pt-sidebar-filter" type="text" placeholder="Filter tracks..." />
            <div id="ptTrackListItems" class="pt-sidebar-list"></div>
            <div class="pt-groups-pane">
              <div class="pt-sidebar-head">
                <span>Groups</span>
                <button id="ptBtnSidebarAddGroup" class="pt-btn" type="button" title="Group Selected Tracks (Ctrl+G)">+ Grp</button>
              </div>
              <div id="ptGroupsListItems" class="pt-sidebar-list"></div>
            </div>
          </aside>

          <div class="pt-edit-track-col">
            <div class="pt-ruler-corner">
              <div class="pt-ruler-corner-row"><strong>Bars|Beats</strong><span>Grid</span></div>
              <div class="pt-ruler-corner-row"><span>Min:Sec</span><span>Timebase</span></div>
              <div class="pt-ruler-corner-row"><span>Tempo</span><span id="ptCornerBpmLabel">120 BPM</span></div>
              <div class="pt-ruler-corner-row"><span>Markers</span><span id="ptMemoryMarkersHint">Numpad Enter</span></div>
            </div>
            <div id="ptEditTrackHeaders" class="pt-track-headers-scroll"></div>
          </div>

          <div class="pt-timeline-col">
            <div class="pt-ruler-canvas-wrap">
              <canvas id="ptRulerCanvas" height="56"></canvas>
            </div>
            <div id="ptTimelineScroll" class="pt-timeline-scroll">
              <canvas id="ptTimelineCanvas" class="pt-timeline-canvas"></canvas>
              <div id="ptEmptyAreaPrompt" class="pt-empty-track-droparea" title="Double-click to create New Tracks (Ctrl+Shift+N)">
                Double-click empty track area to create New Tracks (up to 256 Audio / 128 Aux / 64 Master) &middot; Alt+Wheel to zoom down to 1 PCM sample
              </div>
            </div>
          </div>

          <!-- Collapsible Right Clip List Sidebar -->
          <aside id="ptClipListSidebar" class="pt-cliplist-sidebar hidden" aria-label="Clip List">
            <div class="pt-sidebar-head">
              <span>Clips</span>
              <span id="ptClipCountBadge" style="font-size:10px;opacity:0.75;">0</span>
            </div>
            <input id="ptClipFilterInput" class="pt-sidebar-filter" type="text" placeholder="Filter clips..." />
            <div id="ptClipListItems" class="pt-sidebar-list"></div>
          </aside>
        </div>

        <div id="ptMixWindow" class="pt-mix-window hidden"></div>

        <aside id="ptSideDrawer" class="pt-side-drawer hidden" aria-label="Lyrics & AI DAW Assistant">
          <div class="pt-drawer-head">
            <span>Lyrics Sheet &amp; Studio AI</span>
            <button id="ptBtnCloseDrawer" class="pt-btn" type="button">&times;</button>
          </div>
          <div class="pt-drawer-body">
            <div>
              <div style="font-size:10px;font-weight:700;margin-bottom:4px;color:var(--pt-text-dim);">ACTIVE LYRICS REFERENCE (READ-ONLY)</div>
              <div id="ptDrawerLyricsBox" class="pt-lyrics-readonly"></div>
            </div>
            <div>
              <div style="font-size:10px;font-weight:700;margin-bottom:4px;color:var(--pt-text-dim);">AI STUDIO MIX / ROUTING ASSISTANT</div>
              <textarea id="ptAiPromptInput" rows="3" class="control" style="width:100%;font-size:11px;" placeholder="Ask the local AI about vocal EQ, compression, Aux bus routing, fades, or lyric-to-bar placement..."></textarea>
              <div style="display:flex;gap:6px;margin-top:6px;">
                <button id="ptBtnAskAi" class="pt-btn active" type="button" style="flex:1;">Ask Studio AI</button>
              </div>
              <div id="ptAiResponseBox" class="pt-ai-reply-box" style="margin-top:8px;">Ready. Uses any active local GGUF model with full multitrack session context.</div>
            </div>
          </div>
        </aside>
      </div>

      <input id="ptHiddenClipAudioInput" type="file" accept="audio/*" class="hidden" />
      <input id="ptHiddenPtxInput" type="file" accept=".ptx,.txt,.json" class="hidden" />

      <div id="ptModalBackdrop" class="pt-modal-backdrop hidden" role="dialog" aria-modal="true">
        <div id="ptModalCard" class="pt-modal-card"></div>
      </div>
    `;

    buildMenuBar();
    wireStaticControls();
    initShortcutManager();
  }

  let menuBarDocListenersAttached = false;

  function buildMenuBar() {
    const bar = document.getElementById("ptMenuBar");
    if (!bar) return;
    const menus = [
      {
        label: "File",
        items: [
          { label: "New Session Dashboard...", k: "", action: () => (window.SongwriterSessions ? window.SongwriterSessions.openDashboard("create") : resetSessionFromScratch()) },
          { label: "Open Session (.aisong)...", k: "Ctrl+O", action: () => (window.SongwriterSessions ? window.SongwriterSessions.openDashboard("open") : loadProjectSession(state.projectId)) },
          { label: "Open Recent...", k: "", action: () => (window.SongwriterSessions ? window.SongwriterSessions.openDashboard("recent") : loadProjectSession(state.projectId)) },
          { sep: true },
          { label: "Save Session", k: "Ctrl+S", action: () => (window.SongwriterSessions ? window.SongwriterSessions.handleGlobalCtrlS() : persistSession(true)) },
          { label: "Save As / Save Copy In...", k: "", action: () => (window.SongwriterSessions ? window.SongwriterSessions.openSaveModal("save-as") : persistSession(true)) },
          { label: "Reset DAW Tracks to Empty", k: "", action: () => resetSessionFromScratch() },
          { sep: true },
          { label: "Import Audio Clip to Track...", k: "Ctrl+Shift+I", action: () => triggerImportAudio() },
          { label: "Import Session Data (.ptx / .txt / Native)...", k: "Alt+Shift+I", action: () => openModal("importSession") },
          { sep: true },
          { label: "Bounce to Disk (24/32-bit WAV & Stems)...", k: "Ctrl+Alt+B", action: () => openModal("bounce") },
        ],
      },
      {
        label: "Edit",
        items: [
          { label: "Undo", k: "Ctrl+Z", action: undo },
          { label: "Redo", k: "Ctrl+Shift+Z", action: redo },
          { sep: true },
          { label: "Separate / Split Clip at Cursor", k: "Ctrl+E", action: () => runAction("splitClip") },
          { label: "Heal Separation", k: "Ctrl+H", action: () => runAction("healClip") },
          { label: "Duplicate Selected Clip", k: "Ctrl+D", action: () => runAction("duplicateClip") },
          { label: "Trim Clip Start to Cursor", k: "A", action: () => trimSelectedClipEdge("start") },
          { label: "Trim Clip End to Cursor", k: "S", action: () => trimSelectedClipEdge("end") },
          { label: "Mute / Unmute Selected Clip", k: "Ctrl+M", action: () => runAction("toggleClipMute") },
          { label: "Fades / Crossfade...", k: "Ctrl+F", action: () => openModal("fades") },
          { label: "Strip Silence", k: "Ctrl+U", action: () => runAction("stripSilence") },
          { label: "Consolidate Clip", k: "Alt+Shift+3", action: () => runAction("consolidateClip") },
          { label: "Clear Selected Clip", k: "Del", action: () => runAction("deleteClip") },
        ],
      },
      {
        label: "View",
        items: [
          { label: "Toggle Edit / Mix Window", k: "Ctrl+=", action: toggleEditMix },
          { label: "Toggle Narrow Mix", k: "Ctrl+Alt+M", action: toggleNarrowMix },
          { label: "Toggle Track List & Groups Sidebar", k: "", action: () => toggleSidebar("track") },
          { label: "Toggle Clip List Sidebar", k: "", action: () => toggleSidebar("clip") },
          { label: "Show / Hide Vertical Grid Lines", k: "Ctrl+Alt+G", action: () => toggleGridLines() },
          { sep: true },
          { label: "Toggle Inserts A-E", k: "", action: () => toggleViewCol("insertsAE") },
          { label: "Toggle Inserts F-J", k: "", action: () => toggleViewCol("insertsFJ") },
          { label: "Toggle Sends A-E", k: "", action: () => toggleViewCol("sendsAE") },
          { label: "Toggle Sends F-J", k: "", action: () => toggleViewCol("sendsFJ") },
          { label: "Toggle I/O Selectors", k: "", action: () => toggleViewCol("io") },
          { sep: true },
          { label: "Zoom In Horizontally", k: "T", action: () => runAction("zoomIn") },
          { label: "Zoom Out Horizontally", k: "R", action: () => runAction("zoomOut") },
          { label: "Fit Session Width", k: "Alt+A", action: () => runAction("zoomFitAll") },
        ],
      },
      {
        label: "Track",
        items: [
          { label: "New...", k: "Ctrl+Shift+N", action: () => openModal("newTracks") },
          { label: "Duplicate Selected Track", k: "Alt+Shift+D", action: () => runAction("duplicateTrack") },
          { label: "Group Selected Tracks...", k: "Ctrl+G", action: () => openModal("groups") },
          { label: "New Playlist on Selected Track", k: "", action: () => createPlaylistOnPrimary(false) },
          { label: "Duplicate Playlist on Selected Track", k: "", action: () => createPlaylistOnPrimary(true) },
          { label: "Cycle Track View (Wave/Play/Vol/Notes)", k: "-", action: () => cycleSelectedTrackView() },
          { label: "Track Color Palette...", k: "", action: () => openModal("colorPalette") },
          { label: "Increase Track Height", k: "Ctrl+Alt+]", action: () => adjustSelectedTrackHeight(24) },
          { label: "Decrease Track Height", k: "Ctrl+Alt+[", action: () => adjustSelectedTrackHeight(-24) },
          { label: "Delete Selected Track", k: "", action: () => deleteSelectedTrack() },
        ],
      },
      {
        label: "Clip",
        items: [
          { label: "Gain / Fade In / Fade Out...", k: "Ctrl+F", action: () => openModal("fades") },
          { label: "Lock / Mute Selected Clip", k: "Ctrl+M", action: () => runAction("toggleClipMute") },
          { label: "Nudge Earlier", k: ",", action: () => nudgeSelectedClip(-getNudgeStepSec()) },
          { label: "Nudge Later", k: ".", action: () => nudgeSelectedClip(getNudgeStepSec()) },
          { label: "Clear Selected Clip", k: "Del", action: () => runAction("deleteClip") },
        ],
      },
      {
        label: "Event",
        items: [
          { label: "Drop Memory Location Marker", k: "Numpad Enter", action: () => dropMemoryMarker() },
          { label: "Memory Locations Window...", k: "Ctrl+Numpad 5", action: () => openModal("memoryLocations") },
          { label: "Return Playhead to Zero", k: "Enter", action: () => runAction("returnToZero") },
        ],
      },
      {
        label: "AudioSuite",
        items: [
          { label: "Open AudioSuite Offline DSP Processor...", k: "", action: () => openModal("audioSuite", { operation: "normalize" }) },
          { sep: true },
          { label: "Normalize Clip (-0.1 dBFS Peak)...", k: "", action: () => openModal("audioSuite", { operation: "normalize" }) },
          { label: "Gain (+3 / -3 dB)...", k: "", action: () => openModal("audioSuite", { operation: "gain" }) },
          { label: "Reverse Clip Audio...", k: "", action: () => openModal("audioSuite", { operation: "reverse" }) },
          { label: "Phase Invert (180° Polarity)...", k: "", action: () => openModal("audioSuite", { operation: "phaseInvert" }) },
          { label: "Convert Clip Audio to MIDI...", k: "", action: () => runAudioToMidiOnSelectedClip() },
        ],
      },
      {
        label: "Options",
        items: [
          { label: "Toggle Loop Playback", k: "Ctrl+Shift+L", action: () => runAction("toggleLoopPlayback") },
          { label: "Toggle Loop Record", k: "Alt+L", action: () => runAction("toggleLoopRecord") },
          { label: "Toggle QuickPunch Recording", k: "Ctrl+Shift+P", action: () => runAction("toggleQuickPunch") },
          { label: "Toggle Metronome Click", k: "Ctrl+K", action: () => runAction("toggleClick") },
          { label: "Toggle Pre-Roll / Count-Off", k: "Numpad 8", action: () => runAction("toggleCountoff") },
          { label: "Toggle Insertion Follows Playback", k: "N", action: () => runAction("toggleInsertionFollowsPlayback") },
          { label: "Toggle Tab to Transients", k: "Ctrl+Alt+Tab", action: () => runAction("toggleTabToTransients") },
          { label: "Toggle Commands Keyboard Focus (a..z)", k: "Alt+K", action: () => runAction("toggleCommandsFocus") },
        ],
      },
      {
        label: "Setup",
        items: [
          { label: "Playback Engine (Audio Devices & Buffer)...", k: "Alt+Shift+P", action: () => openModal("playbackEngine") },
          { label: "I/O Setup (Bus Paths Mono/Stereo)...", k: "", action: () => openModal("ioSetup") },
          { label: "Session Setup (Rate / Bit Depth / BPM)...", k: "Ctrl+Numpad 2", action: () => openModal("sessionSetup") },
          { label: "Rescan VST3 Plugins...", k: "", action: () => rescanVst3Plugins() },
          { label: "Preferences -> Display (Dark / Classic)...", k: "", action: () => toggleTheme() },
        ],
      },
      {
        label: "Window",
        items: [
          { label: "Edit / Mix Toggle", k: "Ctrl+=", action: toggleEditMix },
          { label: "Track List & Groups Sidebar", k: "", action: () => toggleSidebar("track") },
          { label: "Clip List Sidebar", k: "", action: () => toggleSidebar("clip") },
          { label: "Memory Locations Window...", k: "Ctrl+Numpad 5", action: () => openModal("memoryLocations") },
          { label: "System Usage", k: "Ctrl+Numpad 3", action: () => openModal("systemUsage") },
          { label: "Lyrics & Studio AI Drawer", k: "", action: () => toggleDrawer() },
        ],
      },
      {
        label: "Marketplace",
        items: [
          { label: "Built-In DSP & Local VST3 Plugin Rack...", k: "", action: () => openModal("marketplace") },
          { label: "Insert Chain Templates (Vocal / Master / Bus)...", k: "", action: () => openModal("marketplace") },
          { label: "Rescan PC VST3 Plugin Folders", k: "", action: () => rescanVst3Plugins() },
        ],
      },
      {
        label: "Help",
        items: [
          { label: "Keyboard Shortcuts (Searchable)...", k: "F11 / ?", action: () => openModal("shortcuts") },
          { label: "Clear Peak / Clip Hold Indicators", k: "Alt+C", action: () => clearClipIndicators() },
        ],
      },
    ];

    bar.innerHTML = "";
    const openMenuWrap = (wrap) => {
      closeAllMenus();
      wrap.classList.add("open");
      wrap.querySelector(".pt-menu-dropdown")?.classList.remove("hidden");
    };

    menus.forEach((m) => {
      const wrap = document.createElement("div");
      wrap.className = "pt-menu-wrap";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pt-menu-btn";
      btn.textContent = m.label;
      btn.setAttribute("aria-haspopup", "menu");
      const drop = document.createElement("div");
      drop.className = "pt-menu-dropdown hidden";
      drop.setAttribute("role", "menu");
      m.items.forEach((it) => {
        if (it.sep) {
          const s = document.createElement("div");
          s.className = "pt-menu-sep";
          drop.appendChild(s);
          return;
        }
        const row = document.createElement("button");
        row.type = "button";
        row.className = "pt-menu-item";
        row.setAttribute("role", "menuitem");
        row.innerHTML = `<span>${escHtml(it.label)}</span><span class="pt-k">${escHtml(it.k || "")}</span>`;
        row.addEventListener("mousedown", (e) => {
          e.stopPropagation();
        });
        row.addEventListener("click", (e) => {
          e.stopPropagation();
          closeAllMenus();
          it.action();
        });
        drop.appendChild(row);
      });
      btn.addEventListener("mousedown", (e) => {
        e.stopPropagation();
      });
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const wasOpen = wrap.classList.contains("open");
        closeAllMenus();
        if (!wasOpen) {
          openMenuWrap(wrap);
        }
      });
      wrap.addEventListener("mouseenter", () => {
        const anyOpen = Boolean(bar.querySelector(".pt-menu-wrap.open"));
        if (anyOpen && !wrap.classList.contains("open")) {
          openMenuWrap(wrap);
        }
      });
      wrap.append(btn, drop);
      bar.appendChild(wrap);
    });

    if (!menuBarDocListenersAttached) {
      menuBarDocListenersAttached = true;
      document.addEventListener("mousedown", (e) => {
        if (!e.target || !e.target.closest || !e.target.closest("#ptMenuBar")) {
          closeAllMenus();
        }
      });
      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape") closeAllMenus();
      });
    }
  }

  function closeAllMenus() {
    document.querySelectorAll(".pt-menu-wrap").forEach((w) => {
      w.classList.remove("open");
      w.querySelector(".pt-menu-dropdown")?.classList.add("hidden");
    });
  }

  function wireStaticControls() {
    document.getElementById("ptBtnCmdFocus")?.addEventListener("click", () => {
      state.commandsFocus = !state.commandsFocus;
      shortcutMgr?.setCommandsFocus(state.commandsFocus);
      updateToolbarUi();
    });
    document.querySelectorAll("[data-edit-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.editMode = btn.dataset.editMode || "grid";
        updateToolbarUi();
      });
    });
    document.getElementById("ptBtnRelGrid")?.addEventListener("click", () => {
      state.relativeGrid = !state.relativeGrid;
      updateToolbarUi();
    });
    document.querySelectorAll("[data-tool]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.activeTool = btn.dataset.tool || "smart";
        updateToolbarUi();
      });
    });
    document.querySelectorAll("[data-zoom-preset]").forEach((btn) => {
      btn.addEventListener("click", () => applyZoomPreset(Number(btn.dataset.zoomPreset || 2)));
    });
    document.getElementById("ptBtnZoomFit")?.addEventListener("click", () => runAction("zoomFitAll"));
    document.getElementById("ptInputBpm")?.addEventListener("change", (e) => {
      if (!state.session) return;
      const val = clamp(parseFloat(e.target.value) || 120, 30, 300);
      state.session.bpm = val;
      persistSession();
      scheduleCanvasRedraw();
      updateCounterOnly();
      updateToolbarUi();
    });
    document.getElementById("ptSelectGridDiv")?.addEventListener("change", (e) => {
      state.gridDivision = e.target.value || "1/4";
      scheduleCanvasRedraw();
    });
    document.getElementById("ptBtnGridLines")?.addEventListener("click", toggleGridLines);
    document.getElementById("ptSelectNudgeUnit")?.addEventListener("change", (e) => {
      state.nudgeUnit = e.target.value || "100ms";
    });
    document.getElementById("ptBtnNudgeLeft")?.addEventListener("click", () => nudgeSelectedClip(-getNudgeStepSec()));
    document.getElementById("ptBtnNudgeRight")?.addEventListener("click", () => nudgeSelectedClip(getNudgeStepSec()));

    document.getElementById("ptBtnRtz")?.addEventListener("click", () => runAction("returnToZero"));
    document.getElementById("ptBtnRew")?.addEventListener("click", () => runAction("rewind"));
    document.getElementById("ptBtnFf")?.addEventListener("click", () => runAction("fastForward"));
    document.getElementById("ptBtnPlay")?.addEventListener("click", () => (state.isPlaying ? stopPlayback(false) : startPlayback()));
    document.getElementById("ptBtnStop")?.addEventListener("click", () => stopPlayback(true));
    document.getElementById("ptBtnRec")?.addEventListener("click", toggleRecording);
    document.getElementById("ptBtnLoop")?.addEventListener("click", () => {
      state.loopPlayback = !state.loopPlayback;
      updateTransportUi();
    });
    document.getElementById("ptBtnLoopRec")?.addEventListener("click", () => {
      state.loopRecord = !state.loopRecord;
      updateTransportUi();
    });
    document.getElementById("ptBtnClick")?.addEventListener("click", () => {
      state.clickEnabled = !state.clickEnabled;
      updateTransportUi();
    });
    document.getElementById("ptBtnCountoff")?.addEventListener("click", () => {
      state.countoffEnabled = !state.countoffEnabled;
      updateTransportUi();
    });
    document.getElementById("ptBtnDropMarker")?.addEventListener("click", dropMemoryMarker);
    document.getElementById("ptBtnHalfSpeed")?.addEventListener("click", () => {
      state.halfSpeed = !state.halfSpeed;
      updateTransportUi();
    });
    document.getElementById("ptToolbarVerticalMeter")?.addEventListener("click", (e) => {
      e.stopPropagation();
      clearClipIndicators();
    });
    document.getElementById("ptClipLed")?.addEventListener("click", (e) => {
      e.stopPropagation();
      clearClipIndicators();
    });
    document.getElementById("ptSysUsageCluster")?.addEventListener("click", () => openModal("systemUsage"));
    document.getElementById("ptBtnToggleEditMix")?.addEventListener("click", toggleEditMix);
    document.getElementById("ptBtnNarrowMix")?.addEventListener("click", toggleNarrowMix);
    document.getElementById("ptBtnToggleTrackList")?.addEventListener("click", () => toggleSidebar("track"));
    document.getElementById("ptBtnToggleClipList")?.addEventListener("click", () => toggleSidebar("clip"));
    document.getElementById("ptBtnSidebarAddTrack")?.addEventListener("click", () => openModal("newTracks"));
    document.getElementById("ptBtnSidebarAddGroup")?.addEventListener("click", () => openModal("groups"));
    document.getElementById("ptTrackFilterInput")?.addEventListener("input", (e) => {
      state.trackFilter = String(e.target.value || "");
      renderTrackListSidebar();
    });
    document.getElementById("ptClipFilterInput")?.addEventListener("input", (e) => {
      state.clipFilter = String(e.target.value || "");
      renderClipListSidebar();
    });
    document.getElementById("ptChkInsAE")?.addEventListener("change", (e) => setViewCol("insertsAE", e.target.checked));
    document.getElementById("ptChkInsFJ")?.addEventListener("change", (e) => setViewCol("insertsFJ", e.target.checked));
    document.getElementById("ptChkSendAE")?.addEventListener("change", (e) => setViewCol("sendsAE", e.target.checked));
    document.getElementById("ptChkSendFJ")?.addEventListener("change", (e) => setViewCol("sendsFJ", e.target.checked));
    document.getElementById("ptChkIo")?.addEventListener("change", (e) => setViewCol("io", e.target.checked));
    document.getElementById("ptBtnTabTransients")?.addEventListener("click", () => runAction("toggleTabToTransients"));
    document.getElementById("ptBtnThemeToggle")?.addEventListener("click", toggleTheme);
    document.getElementById("ptBtnNewTrackQuick")?.addEventListener("click", () => openModal("newTracks"));
    document.getElementById("ptBtnAudioSuiteQuick")?.addEventListener("click", () => openModal("audioSuite", { operation: "normalize" }));
    document.getElementById("ptBtnBounceQuick")?.addEventListener("click", () => openModal("bounce"));
    document.getElementById("ptBtnToggleDrawer")?.addEventListener("click", toggleDrawer);
    document.getElementById("ptBtnCloseDrawer")?.addEventListener("click", toggleDrawer);
    document.getElementById("ptBtnShortcutsModal")?.addEventListener("click", () => openModal("shortcuts"));
    document.getElementById("ptBtnAskAi")?.addEventListener("click", askStudioAi);

    document.getElementById("ptEmptyAreaPrompt")?.addEventListener("dblclick", () => openModal("newTracks"));
    document.getElementById("ptEditTrackHeaders")?.addEventListener("dblclick", (e) => {
      if (e.target.id === "ptEditTrackHeaders") openModal("newTracks");
    });

    // Ruler click moves playhead
    document.getElementById("ptRulerCanvas")?.addEventListener("mousedown", (e) => {
      const rect = e.currentTarget.getBoundingClientRect();
      const x = e.clientX - rect.left + (document.getElementById("ptTimelineScroll")?.scrollLeft || 0);
      const t = snapTime(x / state.pixelsPerSec);
      state.playheadSec = t;
      state.selectionStartSec = t;
      state.selectionEndSec = t;
      updateCounterOnly();
      scheduleCanvasRedraw();
    });

    // Timeline Wheel Zoom (Alt+Wheel, Alt+Shift+Wheel, Shift+Wheel)
    const tlScroll = document.getElementById("ptTimelineScroll");
    if (tlScroll) {
      tlScroll.addEventListener("scroll", () => {
        state.scrollLeftPx = tlScroll.scrollLeft;
        state.scrollTopPx = tlScroll.scrollTop;
        const hdrs = document.getElementById("ptEditTrackHeaders");
        if (hdrs) hdrs.scrollTop = tlScroll.scrollTop;
        scheduleCanvasRedraw();
      });

      tlScroll.addEventListener(
        "wheel",
        (e) => {
          if (e.altKey && e.shiftKey) {
            e.preventDefault();
            const factor = e.deltaY < 0 ? 1.2 : 0.84;
            state.verticalZoom = clamp(state.verticalZoom * factor, 0.4, 8.0);
            scheduleCanvasRedraw();
            return;
          }
          if (e.altKey) {
            e.preventDefault();
            const rect = tlScroll.getBoundingClientRect();
            const mouseOffsetX = e.clientX - rect.left;
            const timeAtCursor = (tlScroll.scrollLeft + mouseOffsetX) / state.pixelsPerSec;
            const factor = e.deltaY < 0 ? 1.28 : 0.78;
            // Allow zooming down to single raw PCM sample (up to 480000 px/sec -> 10 px per sample at 48kHz!)
            state.pixelsPerSec = clamp(state.pixelsPerSec * factor, 8, 480000);
            const newScrollLeft = Math.max(0, timeAtCursor * state.pixelsPerSec - mouseOffsetX);
            tlScroll.scrollLeft = newScrollLeft;
            state.scrollLeftPx = newScrollLeft;
            updateCounterOnly();
            scheduleCanvasRedraw();
            return;
          }
          if (e.shiftKey) {
            e.preventDefault();
            tlScroll.scrollLeft = Math.max(0, tlScroll.scrollLeft + e.deltaY);
          }
        },
        { passive: false }
      );

      // Timeline Canvas Interaction (Select / Drag Clip / Trim / Split)
      let dragState = null;
      const tlCanvas = document.getElementById("ptTimelineCanvas");
      tlCanvas?.addEventListener("mousedown", (e) => {
        if (!state.session) return;
        const rect = tlCanvas.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        const t = x / state.pixelsPerSec;
        const hit = hitTestTrackAndClip(y, t);
        if (hit.track) {
          state.primaryTrackId = hit.track.id;
          state.selectedTrackIds = new Set([hit.track.id]);
          renderEditTrackHeaders();
          renderTrackListSidebar();
        }
        if (state.activeTool === "zoomer") {
          state.pixelsPerSec = clamp(state.pixelsPerSec * (e.altKey ? 0.5 : 2.0), 8, 480000);
          updateCounterOnly();
          scheduleCanvasRedraw();
          return;
        }
        if (hit.clip && (state.activeTool === "grabber" || state.activeTool === "smart" || state.activeTool === "trimmer")) {
          state.selectedClipId = hit.clip.id;
          const clipStart = Number(hit.clip.startSec || 0);
          const clipEnd = clipStart + Number(hit.clip.durationSec || 0);
          const nearLeft = Math.abs((t - clipStart) * state.pixelsPerSec) < 8;
          const nearRight = Math.abs((clipEnd - t) * state.pixelsPerSec) < 8;
          pushUndo();
          if (state.activeTool === "trimmer" || (state.activeTool === "smart" && (nearLeft || nearRight))) {
            dragState = {
              mode: nearLeft ? "trimLeft" : "trimRight",
              clip: hit.clip,
              origStart: clipStart,
              origDur: Number(hit.clip.durationSec || 0),
              origTrim: Number(hit.clip.trimStartSec || 0),
              anchorTime: t,
            };
          } else {
            dragState = {
              mode: "move",
              clip: hit.clip,
              origStart: clipStart,
              anchorTime: t,
            };
          }
          renderClipListSidebar();
          scheduleCanvasRedraw();
          return;
        }
        state.selectedClipId = hit.clip ? hit.clip.id : null;
        const snapped = snapTime(t);
        state.playheadSec = snapped;
        state.selectionStartSec = snapped;
        state.selectionEndSec = snapped;
        dragState = { mode: "select", anchorTime: snapped };
        updateCounterOnly();
        scheduleCanvasRedraw();
      });

      window.addEventListener("mousemove", (e) => {
        if (!dragState || !tlCanvas) return;
        const rect = tlCanvas.getBoundingClientRect();
        const t = Math.max(0, (e.clientX - rect.left) / state.pixelsPerSec);
        if (dragState.mode === "select") {
          const s = snapTime(t);
          state.selectionStartSec = Math.min(dragState.anchorTime, s);
          state.selectionEndSec = Math.max(dragState.anchorTime, s);
          state.playheadSec = state.selectionStartSec;
        } else if (dragState.mode === "move") {
          const dt = t - dragState.anchorTime;
          dragState.clip.startSec = Math.max(0, snapTime(dragState.origStart + dt));
        } else if (dragState.mode === "trimLeft") {
          const dt = t - dragState.anchorTime;
          const maxShift = dragState.origDur - 0.05;
          const shift = clamp(dt, -dragState.origTrim, maxShift);
          dragState.clip.startSec = Math.max(0, dragState.origStart + shift);
          dragState.clip.trimStartSec = Math.max(0, dragState.origTrim + shift);
          dragState.clip.durationSec = Math.max(0.05, dragState.origDur - shift);
        } else if (dragState.mode === "trimRight") {
          const dt = t - dragState.anchorTime;
          dragState.clip.durationSec = Math.max(0.05, dragState.origDur + dt);
        }
        updateCounterOnly();
        scheduleCanvasRedraw();
      });

      window.addEventListener("mouseup", () => {
        if (dragState) {
          if (dragState.mode !== "select") persistSession();
          dragState = null;
        }
      });
    }

    // Hidden audio clip import input
    document.getElementById("ptHiddenClipAudioInput")?.addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (!file || !state.projectId) return;
      await uploadAudioFileToTrack(file, state.primaryTrackId);
    });

    // Hidden PTX/TXT import input
    document.getElementById("ptHiddenPtxInput")?.addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (!file || !state.projectId) return;
      const ab = await file.arrayBuffer();
      const resp = await apiJson(`/api/daw/projects/${encodeURIComponent(state.projectId)}/import-ptx`, {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "X-Filename": encodeURIComponent(file.name),
          "X-Audio-Files-Dir": document.getElementById("ptImportAudioDirInput")?.value || "",
        },
        body: ab,
      });
      renderImportPreviewResult(resp);
    });
  }

  function initShortcutManager() {
    if (shortcutMgr || !window.ProToolsShortcuts) return;
    shortcutMgr = window.ProToolsShortcuts.createDawShortcutManager({
      isActive: () => Boolean(state.activeTab),
      commandsFocus: state.commandsFocus,
      onAction: (action, payload) => runAction(action, payload),
    });
    window.addEventListener("keydown", (e) => {
      if (state.activeTab) shortcutMgr.handleKeyDown(e);
    });
  }

  function applyZoomPreset(preset) {
    const presets = { 1: 12, 2: 40, 3: 120, 4: 480, 5: 48000 };
    state.pixelsPerSec = presets[preset] || 60;
    updateCounterOnly();
    scheduleCanvasRedraw();
  }

  function runAction(action, payload) {
    const [base, arg] = String(action || "").split(":");
    switch (base) {
      case "saveSession":
        if (window.SongwriterSessions && typeof window.SongwriterSessions.handleGlobalCtrlS === "function") {
          window.SongwriterSessions.handleGlobalCtrlS();
        } else {
          persistSession(true);
        }
        return true;
      case "reloadSession":
        loadProjectSession(state.projectId);
        return true;
      case "toggleEditMix":
        toggleEditMix();
        return true;
      case "toggleNarrowMix":
        toggleNarrowMix();
        return true;
      case "toggleCommandsFocus":
      case "setCommandsFocus":
        state.commandsFocus = payload && payload.enabled !== undefined ? Boolean(payload.enabled) : !state.commandsFocus;
        shortcutMgr?.setCommandsFocus(state.commandsFocus);
        updateToolbarUi();
        return true;
      case "setEditMode":
        state.editMode = arg || "grid";
        updateToolbarUi();
        return true;
      case "toggleRelativeGrid":
        state.relativeGrid = !state.relativeGrid;
        updateToolbarUi();
        return true;
      case "cycleEditMode": {
        const order = ["shuffle", "slip", "spot", "grid"];
        state.editMode = order[(order.indexOf(state.editMode) + 1) % order.length];
        updateToolbarUi();
        return true;
      }
      case "setTool":
        state.activeTool = arg || "smart";
        updateToolbarUi();
        return true;
      case "escapeOrCycleTool":
        if (state.activeModal) {
          closeModal();
          return true;
        }
        {
          const order = ["zoomer", "trimmer", "selector", "grabber", "scrubber", "pencil", "smart"];
          state.activeTool = order[(order.indexOf(state.activeTool) + 1) % order.length];
          updateToolbarUi();
        }
        return true;
      case "zoomPreset":
        applyZoomPreset(Number(arg || payload?.preset || 2));
        return true;
      case "zoomIn":
        state.pixelsPerSec = clamp(state.pixelsPerSec * 1.4, 8, 480000);
        updateCounterOnly();
        scheduleCanvasRedraw();
        return true;
      case "zoomOut":
        state.pixelsPerSec = clamp(state.pixelsPerSec / 1.4, 8, 480000);
        updateCounterOnly();
        scheduleCanvasRedraw();
        return true;
      case "zoomToggle":
        if (state.zoomTogglePrev) {
          state.pixelsPerSec = state.zoomTogglePrev;
          state.zoomTogglePrev = null;
        } else {
          state.zoomTogglePrev = state.pixelsPerSec;
          state.pixelsPerSec = 480;
        }
        updateCounterOnly();
        scheduleCanvasRedraw();
        return true;
      case "zoomFitAll":
        state.verticalZoom = 1.0;
        state.pixelsPerSec = 40;
        updateCounterOnly();
        scheduleCanvasRedraw();
        return true;
      case "togglePlay":
        if (state.isPlaying) stopPlayback(false);
        else startPlayback();
        return true;
      case "toggleHalfSpeed":
        state.halfSpeed = !state.halfSpeed;
        if (!state.isPlaying) startPlayback();
        updateTransportUi();
        return true;
      case "toggleLoopPlayback":
        state.loopPlayback = !state.loopPlayback;
        updateTransportUi();
        return true;
      case "toggleLoopRecord":
        state.loopRecord = !state.loopRecord;
        updateTransportUi();
        return true;
      case "toggleQuickPunch":
        state.quickPunch = !state.quickPunch;
        updateTransportUi();
        return true;
      case "toggleClick":
        state.clickEnabled = !state.clickEnabled;
        updateTransportUi();
        return true;
      case "toggleCountoff":
        state.countoffEnabled = !state.countoffEnabled;
        updateTransportUi();
        return true;
      case "toggleRecord":
        toggleRecording();
        return true;
      case "abortRecord":
        abortRecording();
        return true;
      case "returnToZero":
        state.playheadSec = 0;
        updateCounterOnly();
        scheduleCanvasRedraw();
        return true;
      case "rewind":
        state.playheadSec = Math.max(0, state.playheadSec - 2.0);
        updateCounterOnly();
        scheduleCanvasRedraw();
        return true;
      case "fastForward":
        state.playheadSec = state.playheadSec + 2.0;
        updateCounterOnly();
        scheduleCanvasRedraw();
        return true;
      case "dropMarker":
        dropMemoryMarker();
        return true;
      case "recallMarker": {
        const num = Number(payload?.number || 0);
        const found = (state.session?.memoryLocations || []).find((m) => Number(m.number) === num);
        if (found) {
          state.playheadSec = Number(found.timeSec || 0);
          updateCounterOnly();
          scheduleCanvasRedraw();
        }
        return true;
      }
      case "undo":
        undo();
        return true;
      case "redo":
        redo();
        return true;
      case "splitClip":
        splitClipAtCursor();
        return true;
      case "healClip":
        healSelectedClip();
        return true;
      case "duplicateClip":
        duplicateSelectedClip();
        return true;
      case "toggleClipMute":
        toggleSelectedClipMute();
        return true;
      case "deleteClip":
        deleteSelectedClip();
        return true;
      case "nudge":
        nudgeSelectedClip(Number(arg ?? payload?.deltaSec ?? 0.01));
        return true;
      case "selectPrevTrack":
        moveTrackSelection(-1);
        return true;
      case "selectNextTrack":
        moveTrackSelection(1);
        return true;
      case "clearAllClipLeds":
        clearClipIndicators();
        return true;
      case "openNewTracksDialog":
        openModal("newTracks");
        return true;
      case "openBounceDialog":
      case "openBounceStemsDialog":
        openModal("bounce");
        return true;
      case "openImportSessionDialog":
        openModal("importSession");
        return true;
      case "openPlaybackEngineDialog":
        openModal("playbackEngine");
        return true;
      case "openSessionSetupDialog":
        openModal("sessionSetup");
        return true;
      case "openSystemUsageDialog":
        openModal("systemUsage");
        return true;
      case "openMemoryLocationsDialog":
        openModal("memoryLocations");
        return true;
      case "openFadesDialog":
        openModal("fades");
        return true;
      case "openGroupDialog":
        openModal("groups");
        return true;
      case "openShortcutsModal":
        openModal("shortcuts");
        return true;
      case "importAudioFiles":
        triggerImportAudio();
        return true;
      case "duplicateTrack":
        duplicatePrimaryTrack();
        return true;
      case "toggleAllInsertsBypass":
        toggleSelectedTrackInsertsBypass(null);
        return true;
      case "toggleCategoryBypass":
        toggleSelectedTrackInsertsBypass(arg || payload?.category || null);
        return true;
      case "toggleTrackSendsMute": {
        const trk = findPrimaryTrack();
        if (!trk) return false;
        pushUndo();
        (trk.sends || []).forEach((s) => { if (s) s.muted = !s.muted; });
        persistSession();
        renderMixWindow();
        return true;
      }
      case "openQuickInsertSlot": {
        const trk = findPrimaryTrack();
        if (!trk) return false;
        openModal("pluginSlot", { track: trk, slot: Number(payload?.slot || 0) });
        return true;
      }
      case "cycleTrackView":
        cycleSelectedTrackView();
        return true;
      case "adjustTrackHeight":
        adjustSelectedTrackHeight(Number(payload?.delta || 24));
        return true;
      case "trimStartToCursor":
        trimSelectedClipEdge("start");
        return true;
      case "trimEndToCursor":
        trimSelectedClipEdge("end");
        return true;
      case "toggleSelectedTrackMute":
        toggleTrackFlag("mute");
        return true;
      case "toggleSelectedTrackSolo":
        toggleTrackFlag("solo");
        return true;
      case "toggleSelectedTrackArm":
        toggleTrackFlag("recordArm");
        return true;
      case "toggleSelectedTrackInputMonitor":
        toggleTrackFlag("inputMonitor");
        return true;
      case "toggleInsertionFollowsPlayback":
        state.insertionFollowsPlayback = !state.insertionFollowsPlayback;
        setStatusBadge(`Insertion Follows Playback: ${state.insertionFollowsPlayback ? "ON" : "OFF"}`);
        return true;
      case "toggleGridLines":
        toggleGridLines();
        return true;
      case "toggleTabToTransients":
        state.tabToTransients = !state.tabToTransients;
        updateToolbarUi();
        return true;
      case "closeActiveDialog":
        closeModal();
        return true;
      case "resetSessionConfirm":
        resetSessionFromScratch();
        return true;
      default:
        return false;
    }
  }

  function triggerImportAudio() {
    document.getElementById("ptHiddenClipAudioInput")?.click();
  }

  async function uploadAudioFileToTrack(file, trackId) {
    if (!file || !state.projectId) return;
    setStatusBadge(`Importing ${file.name}...`);
    const ab = await file.arrayBuffer();
    try {
      const res = await apiJson(
        `/api/daw/projects/${encodeURIComponent(state.projectId)}/clips/upload?trackId=${encodeURIComponent(trackId || "")}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/octet-stream", "X-Filename": encodeURIComponent(file.name) },
          body: ab,
        }
      );
      if (res.session) state.session = res.session;
      setStatusBadge(`Imported ${file.name} (${res.audioInfo?.channelFormat || "stereo"})`);
      renderAll();
      prefetchClipPeaks();
    } catch (err) {
      setStatusBadge(`Import err: ${err.message}`);
    }
  }

  function findPrimaryTrack() {
    return (state.session?.tracks || []).find((t) => t.id === state.primaryTrackId) || state.session?.tracks?.[0] || null;
  }

  function moveTrackSelection(dir) {
    const tracks = state.session?.tracks || [];
    if (!tracks.length) return;
    const idx = Math.max(0, tracks.findIndex((t) => t.id === state.primaryTrackId));
    const next = tracks[clamp(idx + dir, 0, tracks.length - 1)];
    state.primaryTrackId = next.id;
    state.selectedTrackIds = new Set([next.id]);
    renderEditTrackHeaders();
    renderMixWindow();
  }

  function toggleTrackFlag(field) {
    const trk = findPrimaryTrack();
    if (!trk) return;
    pushUndo();
    trk[field] = !trk[field];
    persistSession();
    renderEditTrackHeaders();
    renderMixWindow();
  }

  function duplicatePrimaryTrack() {
    const trk = findPrimaryTrack();
    if (!trk || !state.session) return;
    pushUndo();
    const copy = JSON.parse(JSON.stringify(trk));
    copy.id = `trk-${Date.now().toString(36)}`;
    copy.name = `${trk.name} Dup`;
    state.session.tracks.push(copy);
    state.primaryTrackId = copy.id;
    state.selectedTrackIds = new Set([copy.id]);
    persistSession();
    renderAll();
  }

  function deleteSelectedTrack() {
    if (!state.session || !state.primaryTrackId) return;
    if ((state.session.tracks || []).length <= 1) return;
    pushUndo();
    state.session.tracks = state.session.tracks.filter((t) => t.id !== state.primaryTrackId);
    state.primaryTrackId = state.session.tracks[0]?.id || null;
    state.selectedTrackIds = state.primaryTrackId ? new Set([state.primaryTrackId]) : new Set();
    persistSession();
    renderAll();
  }

  function toggleSelectedTrackInsertsBypass(category) {
    const trk = findPrimaryTrack();
    if (!trk) return;
    pushUndo();
    let changed = false;
    (trk.inserts || []).forEach((ins) => {
      if (!ins) return;
      if (!category || String(ins.category || "").toLowerCase() === category.toLowerCase()) {
        ins.bypassed = !ins.bypassed;
        changed = true;
      }
    });
    if (changed) {
      persistSession();
      renderAll();
    }
  }

  function splitClipAtCursor() {
    if (!state.session) return;
    const cursor = state.playheadSec;
    for (const trk of state.session.tracks || []) {
      const idx = (trk.clips || []).findIndex(
        (c) => (state.selectedClipId ? c.id === state.selectedClipId : true) && cursor > c.startSec + 0.02 && cursor < c.startSec + c.durationSec - 0.02
      );
      if (idx >= 0) {
        pushUndo();
        const orig = trk.clips[idx];
        const leftDur = cursor - orig.startSec;
        const rightDur = orig.durationSec - leftDur;
        const rightClip = {
          ...JSON.parse(JSON.stringify(orig)),
          id: `clip-${Date.now().toString(36)}`,
          startSec: cursor,
          trimStartSec: Number(orig.trimStartSec || 0) + leftDur,
          durationSec: rightDur,
          fadeInSec: 0.003,
        };
        orig.durationSec = leftDur;
        orig.fadeOutSec = 0.003;
        trk.clips.splice(idx + 1, 0, rightClip);
        state.selectedClipId = rightClip.id;
        persistSession();
        scheduleCanvasRedraw();
        return;
      }
    }
  }

  function healSelectedClip() {
    const trk = findPrimaryTrack();
    if (!trk || !trk.clips || trk.clips.length < 2) return;
    const idx = trk.clips.findIndex((c) => c.id === state.selectedClipId);
    if (idx < 0 || idx + 1 >= trk.clips.length) return;
    const a = trk.clips[idx];
    const b = trk.clips[idx + 1];
    if (a.fileRelPath !== b.fileRelPath) return;
    pushUndo();
    a.durationSec = (b.startSec + b.durationSec) - a.startSec;
    trk.clips.splice(idx + 1, 1);
    persistSession();
    scheduleCanvasRedraw();
  }

  function duplicateSelectedClip() {
    if (!state.session || !state.selectedClipId) return;
    for (const trk of state.session.tracks || []) {
      const c = (trk.clips || []).find((x) => x.id === state.selectedClipId);
      if (c) {
        pushUndo();
        const copy = {
          ...JSON.parse(JSON.stringify(c)),
          id: `clip-${Date.now().toString(36)}`,
          startSec: c.startSec + c.durationSec,
        };
        trk.clips.push(copy);
        state.selectedClipId = copy.id;
        persistSession();
        scheduleCanvasRedraw();
        return;
      }
    }
  }

  function toggleSelectedClipMute() {
    if (!state.session || !state.selectedClipId) return;
    for (const trk of state.session.tracks || []) {
      const c = (trk.clips || []).find((x) => x.id === state.selectedClipId);
      if (c) {
        pushUndo();
        c.muted = !c.muted;
        persistSession();
        scheduleCanvasRedraw();
        return;
      }
    }
  }

  function deleteSelectedClip() {
    if (!state.session || !state.selectedClipId) return;
    for (const trk of state.session.tracks || []) {
      const idx = (trk.clips || []).findIndex((x) => x.id === state.selectedClipId);
      if (idx >= 0) {
        pushUndo();
        trk.clips.splice(idx, 1);
        state.selectedClipId = null;
        persistSession();
        scheduleCanvasRedraw();
        return;
      }
    }
  }

  function nudgeSelectedClip(deltaSec) {
    if (!state.session || !state.selectedClipId) return;
    for (const trk of state.session.tracks || []) {
      const c = (trk.clips || []).find((x) => x.id === state.selectedClipId);
      if (c) {
        pushUndo();
        c.startSec = Math.max(0, Number(c.startSec || 0) + deltaSec);
        persistSession();
        scheduleCanvasRedraw();
        return;
      }
    }
  }

  function dropMemoryMarker() {
    if (!state.session) return;
    pushUndo();
    const list = state.session.memoryLocations || [];
    const num = list.reduce((acc, m) => Math.max(acc, Number(m.number || 0)), 0) + 1;
    list.push({
      id: `mkr-${Date.now().toString(36)}`,
      number: num,
      timeSec: Number(state.playheadSec.toFixed(4)),
      name: `Marker ${num}`,
    });
    state.session.memoryLocations = list;
    persistSession();
    scheduleCanvasRedraw();
  }

  function toggleEditMix() {
    if (!state.session) return;
    state.session.viewMode = state.session.viewMode === "mix" ? "edit" : "mix";
    persistSession();
    renderAll();
  }

  function toggleNarrowMix() {
    if (!state.session) return;
    state.session.narrowMix = !state.session.narrowMix;
    persistSession();
    renderMixWindow();
  }

  function toggleTheme() {
    if (!state.session) return;
    state.session.theme = state.session.theme === "classic" ? "dark" : "classic";
    persistSession();
    updateThemeUi();
    scheduleCanvasRedraw();
  }

  function setViewCol(key, val) {
    if (!state.session) return;
    state.session.visibleColumns = state.session.visibleColumns || {};
    state.session.visibleColumns[key] = Boolean(val);
    persistSession();
    renderMixWindow();
  }

  function toggleViewCol(key) {
    const cur = state.session?.visibleColumns?.[key] !== false;
    setViewCol(key, !cur);
    updateToolbarUi();
  }

  function toggleDrawer() {
    state.drawerOpen = !state.drawerOpen;
    document.getElementById("ptSideDrawer")?.classList.toggle("hidden", !state.drawerOpen);
    if (state.drawerOpen) syncLyricsDrawerReadOnly();
  }

  function syncLyricsDrawerReadOnly() {
    const box = document.getElementById("ptDrawerLyricsBox");
    if (!box) return;
    const sheets = Array.from(document.querySelectorAll(".lyrics-textarea"))
      .map((ta, i) => `--- Sheet ${i + 1} ---\n${ta.value || ""}`)
      .join("\n\n");
    box.textContent = sheets.trim() || "(No lyrics written yet in Lyrics tab.)";
  }

  async function askStudioAi() {
    if (!state.projectId || !state.session) return;
    const promptEl = document.getElementById("ptAiPromptInput");
    const box = document.getElementById("ptAiResponseBox");
    const prompt = String(promptEl?.value || "").trim();
    if (!prompt) return;
    if (box) box.textContent = "Thinking using full Studio multitrack context...";
    try {
      const lyricsText = Array.from(document.querySelectorAll(".lyrics-textarea"))
        .map((ta) => ta.value || "")
        .join("\n");
      const res = await apiJson(`/api/daw/projects/${encodeURIComponent(state.projectId)}/ai-assist`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt, lyricsText }),
      });
      if (box) box.textContent = res.text || "(No response)";
    } catch (err) {
      if (box) box.textContent = `Studio AI error: ${err.message}`;
    }
  }

  function toggleGridLines() {
    state.gridLinesVisible = !state.gridLinesVisible;
    updateToolbarUi();
    scheduleCanvasRedraw();
  }

  function toggleSidebar(which) {
    if (which === "track") {
      state.trackListOpen = !state.trackListOpen;
      document.getElementById("ptTrackListSidebar")?.classList.toggle("hidden", !state.trackListOpen);
    } else if (which === "clip") {
      state.clipListOpen = !state.clipListOpen;
      document.getElementById("ptClipListSidebar")?.classList.toggle("hidden", !state.clipListOpen);
    }
    updateToolbarUi();
    scheduleCanvasRedraw();
  }

  function adjustSelectedTrackHeight(delta) {
    const trk = findPrimaryTrack();
    if (!trk) return;
    pushUndo();
    trk.heightPx = clamp(Number(trk.heightPx || 84) + delta, 56, 320);
    persistSession();
    renderAll();
  }

  function cycleSelectedTrackView() {
    const trk = findPrimaryTrack();
    if (!trk) return;
    const views = ["waveform", "playlists", "volume", "notes"];
    const next = views[(views.indexOf(trk.trackView || "waveform") + 1) % views.length];
    trk.trackView = next;
    persistSession();
    renderEditTrackHeaders();
    scheduleCanvasRedraw();
  }

  function createPlaylistOnPrimary(duplicate) {
    const trk = findPrimaryTrack();
    if (!trk) return;
    pushUndo();
    trk.playlists = trk.playlists || [{ id: "pl-main", name: `${trk.name}.01`, clips: JSON.parse(JSON.stringify(trk.clips || [])) }];
    const idx = trk.playlists.length + 1;
    const newPl = {
      id: `pl-${Date.now().toString(36)}`,
      name: `${trk.name}.${String(idx).padStart(2, "0")}`,
      clips: duplicate ? JSON.parse(JSON.stringify(trk.clips || [])) : [],
    };
    trk.playlists.push(newPl);
    trk.activePlaylistId = newPl.id;
    trk.clips = JSON.parse(JSON.stringify(newPl.clips));
    persistSession();
    renderAll();
  }

  function trimSelectedClipEdge(edge) {
    const trk = findPrimaryTrack();
    if (!trk) return;
    const c = (trk.clips || []).find((x) => x.id === state.selectedClipId) || (trk.clips || []).find((x) => state.playheadSec >= x.startSec && state.playheadSec <= x.startSec + x.durationSec);
    if (!c) return;
    const cursor = state.playheadSec;
    if (cursor <= c.startSec || cursor >= c.startSec + c.durationSec) return;
    pushUndo();
    if (edge === "start") {
      const shift = cursor - c.startSec;
      c.startSec = cursor;
      c.trimStartSec = Number(c.trimStartSec || 0) + shift;
      c.durationSec = Math.max(0.05, c.durationSec - shift);
    } else {
      c.durationSec = Math.max(0.05, cursor - c.startSec);
    }
    persistSession();
    scheduleCanvasRedraw();
  }

  function resetSessionFromScratch() {
    if (!state.session) return;
    pushUndo();
    state.session.tracks = [
      {
        id: `trk-${Date.now().toString(36)}`,
        name: "Audio 1",
        type: "audio",
        channelFormat: "stereo",
        color: "#3b82f6",
        heightPx: 84,
        hidden: false,
        autoMode: "read",
        trackView: "waveform",
        inputSource: "In 1-2",
        outputBusId: "master",
        volumeDb: 0,
        pan: -1,
        panR: 1,
        mute: false,
        solo: false,
        soloSafe: false,
        recordArm: false,
        recordSafe: false,
        inputMonitor: false,
        inserts: Array(10).fill(null),
        sends: Array(10).fill(null),
        clips: [],
      },
    ];
    state.session.memoryLocations = [];
    state.primaryTrackId = state.session.tracks[0].id;
    state.selectedTrackIds = new Set([state.primaryTrackId]);
    state.selectedClipId = null;
    persistSession(true);
    renderAll();
  }

  async function runAudioToMidiOnSelectedClip() {
    if (!state.projectId) return;
    let clip = null;
    for (const trk of state.session?.tracks || []) {
      const c = (trk.clips || []).find((x) => x.id === state.selectedClipId) || trk.clips?.[0];
      if (c && c.fileRelPath) { clip = c; break; }
    }
    if (!clip) {
      setStatusBadge("Select an audio clip first");
      return;
    }
    setStatusBadge("Converting clip audio to MIDI...");
    try {
      const res = await apiJson(`/api/daw/projects/${encodeURIComponent(state.projectId)}/audio-to-midi`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fileRelPath: clip.fileRelPath, bpm: state.session?.bpm || 120 }),
      });
      setStatusBadge(`Extracted ${(res.notes || []).length} MIDI notes`);
      if (res.notes?.length && state.session?.tracks) {
        pushUndo();
        state.session.tracks.push({
          id: `trk-midi-${Date.now().toString(36)}`,
          name: `${clip.name} MIDI`,
          type: "midi",
          channelFormat: "stereo",
          color: "#14b8a6",
          heightPx: 84,
          hidden: false,
          autoMode: "read",
          trackView: "notes",
          outputBusId: "master",
          volumeDb: 0,
          pan: -1,
          panR: 1,
          mute: false,
          solo: false,
          recordArm: false,
          inputMonitor: false,
          inserts: Array(10).fill(null),
          sends: Array(10).fill(null),
          clips: [{ id: `mclip-${Date.now().toString(36)}`, name: `${clip.name} MIDI`, startSec: clip.startSec || 0, durationSec: clip.durationSec || 4, midiNotes: res.notes, color: "#14b8a6" }],
        });
        persistSession(true);
        renderAll();
      }
    } catch (err) {
      setStatusBadge(`Audio-to-MIDI err: ${err.message}`);
    }
  }

  function updateThemeUi() {
    const isClassic = state.session?.theme === "classic";
    rootEl?.classList.toggle("pt-theme-classic", isClassic);
    const btn = document.getElementById("ptBtnThemeToggle");
    if (btn) btn.textContent = isClassic ? "Theme: Classic" : "Theme: Dark";
  }

  function updateToolbarUi() {
    document.getElementById("ptBtnCmdFocus")?.classList.toggle("active", state.commandsFocus);
    document.querySelectorAll("[data-edit-mode]").forEach((b) => b.classList.toggle("active", b.dataset.editMode === state.editMode));
    const relBtn = document.getElementById("ptBtnRelGrid");
    if (relBtn) {
      relBtn.classList.toggle("active", state.relativeGrid);
      relBtn.textContent = state.relativeGrid ? "Rel" : "Abs";
    }
    document.querySelectorAll("[data-tool]").forEach((b) => b.classList.toggle("active", b.dataset.tool === state.activeTool));
    document.getElementById("ptBtnSmartBracket")?.classList.toggle("active", state.activeTool === "smart");
    document.getElementById("ptBtnGridLines")?.classList.toggle("active", state.gridLinesVisible);
    document.getElementById("ptBtnTabTransients")?.classList.toggle("active", state.tabToTransients);
    document.getElementById("ptBtnToggleTrackList")?.classList.toggle("active", state.trackListOpen);
    document.getElementById("ptBtnToggleClipList")?.classList.toggle("active", state.clipListOpen);
    document.getElementById("ptBtnToggleDrawer")?.classList.toggle("active", state.drawerOpen);

    const viewMode = state.session?.viewMode || "edit";
    const btnEM = document.getElementById("ptBtnToggleEditMix");
    if (btnEM) btnEM.textContent = viewMode === "mix" ? "Window: Mix" : "Window: Edit";
    document.getElementById("ptEditWindow")?.classList.toggle("hidden", viewMode === "mix");
    document.getElementById("ptMixWindow")?.classList.toggle("hidden", viewMode !== "mix");
    document.getElementById("ptBtnNarrowMix")?.classList.toggle("active", Boolean(state.session?.narrowMix));

    const vc = state.session?.visibleColumns || {};
    const setChk = (id, k) => {
      const el = document.getElementById(id);
      if (el) el.checked = vc[k] !== false;
    };
    setChk("ptChkInsAE", "insertsAE");
    setChk("ptChkInsFJ", "insertsFJ");
    setChk("ptChkSendAE", "sendsAE");
    setChk("ptChkSendFJ", "sendsFJ");
    setChk("ptChkIo", "io");

    const bpmEl = document.getElementById("ptInputBpm");
    if (bpmEl && state.session) bpmEl.value = String(state.session.bpm || 120);
    const cornerBpm = document.getElementById("ptCornerBpmLabel");
    if (cornerBpm && state.session) cornerBpm.textContent = `${state.session.bpm || 120} BPM`;
    const devBadge = document.getElementById("ptDeviceBadge");
    if (devBadge && state.session) {
      const pe = state.session.playbackEngine || {};
      devBadge.textContent = `${Math.round((state.session.sampleRate || 48000) / 1000 * 10) / 10} kHz / ${state.session.bitDepth || 24}-bit | ${pe.bufferSize || 256} smp`;
    }
  }

  function updateTransportUi() {
    document.getElementById("ptBtnPlay")?.classList.toggle("pt-play-active", state.isPlaying);
    document.getElementById("ptBtnRec")?.classList.toggle("pt-rec-active", state.isRecording);
    document.getElementById("ptBtnLoop")?.classList.toggle("active", state.loopPlayback);
    document.getElementById("ptBtnLoopRec")?.classList.toggle("active", state.loopRecord);
    document.getElementById("ptBtnClick")?.classList.toggle("active", state.clickEnabled);
    document.getElementById("ptBtnCountoff")?.classList.toggle("active", state.countoffEnabled);
    document.getElementById("ptBtnHalfSpeed")?.classList.toggle("active", state.halfSpeed);
    updateSystemClusterUi();
  }

  function updateCounterOnly() {
    const main = document.getElementById("ptCounterMain");
    const bars = document.getElementById("ptCounterBars");
    const zoom = document.getElementById("ptCounterZoom");
    if (main) main.textContent = formatMinSec(state.playheadSec);
    if (bars) bars.textContent = formatBarsBeats(state.playheadSec);
    if (zoom) {
      const sr = Number(state.session?.sampleRate || 48000);
      const spp = sr / Math.max(1, state.pixelsPerSec);
      zoom.textContent = spp <= 1.2 ? `1-Sample Raw PCM (${Math.round(state.pixelsPerSec)} px/s)` : `${Math.round(state.pixelsPerSec)} px/s`;
    }
    updateToolbarMeterBars();
  }

  function updateToolbarMeterBars() {
    const lEl = document.getElementById("ptToolbarMeterL");
    const rEl = document.getElementById("ptToolbarMeterR");
    if (!lEl || !rEl) return;
    let pct = 10;
    if (state.isRecording) {
      pct = clamp(Math.round(state.livePeakHold * 100), 14, 100);
    } else if (state.isPlaying) {
      const jitter = (Math.sin(performance.now() * 0.015) + 1) * 14;
      pct = clamp(42 + Math.round(jitter), 16, 94);
    }
    lEl.style.height = `${pct}%`;
    rEl.style.height = `${clamp(pct - (state.isPlaying ? 3 : 0), 10, 100)}%`;
  }

  function updateSystemClusterUi() {
    const txt = document.getElementById("ptSysCpuRam");
    const xrTxt = document.getElementById("ptSysXruns");
    const led = document.getElementById("ptClipLed");
    if (txt) txt.textContent = `CPU ${state.sysUsage.cpuPercent || 0}% | RAM ${Math.round(state.sysUsage.ramUsedMb || 0)} MB`;
    if (xrTxt) xrTxt.textContent = `XR ${state.xruns || 0}`;
    if (led) led.classList.toggle("clipped", state.liveClipped);
    updateToolbarMeterBars();
  }

  function renderTrackListSidebar() {
    const tList = document.getElementById("ptTrackListItems");
    const gList = document.getElementById("ptGroupsListItems");
    if (!tList || !state.session) return;
    const filter = state.trackFilter.trim().toLowerCase();
    tList.innerHTML = "";
    (state.session.tracks || []).forEach((trk) => {
      if (filter && !String(trk.name || "").toLowerCase().includes(filter)) return;
      const row = document.createElement("div");
      row.className = "pt-sidebar-row" + (state.selectedTrackIds.has(trk.id) ? " selected" : "");
      const dot = document.createElement("span");
      dot.className = "pt-vis-dot";
      dot.style.background = trk.hidden ? "transparent" : (trk.color || "#3b82f6");
      dot.title = trk.hidden ? "Click to Show track" : "Click to Hide track";
      dot.addEventListener("click", (e) => {
        e.stopPropagation();
        trk.hidden = !trk.hidden;
        persistSession();
        renderAll();
      });
      const label = document.createElement("span");
      label.style.flex = "1";
      label.style.overflow = "hidden";
      label.style.textOverflow = "ellipsis";
      label.style.whiteSpace = "nowrap";
      label.style.opacity = trk.hidden ? "0.45" : "1";
      label.textContent = trk.name;
      row.append(dot, label);
      row.addEventListener("click", () => {
        state.primaryTrackId = trk.id;
        state.selectedTrackIds = new Set([trk.id]);
        renderAll();
      });
      tList.appendChild(row);
    });

    if (gList) {
      gList.innerHTML = "";
      const groups = state.session.groups || [];
      if (!groups.length) {
        gList.innerHTML = `<div style="padding:5px;font-size:10px;color:var(--pt-text-dim);">No groups (Ctrl+G)</div>`;
      } else {
        groups.forEach((g) => {
          const row = document.createElement("div");
          row.className = "pt-sidebar-row" + (g.enabled !== false ? " selected" : "");
          row.innerHTML = `<span style="flex:1;overflow:hidden;text-overflow:ellipsis;">${escHtml(g.name)}</span><span style="font-size:9px;opacity:0.7;">${(g.trackIds || []).length}</span>`;
          row.addEventListener("click", () => {
            g.enabled = g.enabled === false;
            if (g.enabled && g.trackIds?.length) {
              state.selectedTrackIds = new Set(g.trackIds);
              state.primaryTrackId = g.trackIds[0];
            }
            persistSession();
            renderAll();
          });
          gList.appendChild(row);
        });
      }
    }
  }

  function renderClipListSidebar() {
    const list = document.getElementById("ptClipListItems");
    const badge = document.getElementById("ptClipCountBadge");
    if (!list || !state.session) return;
    const filter = state.clipFilter.trim().toLowerCase();
    const allClips = [];
    (state.session.tracks || []).forEach((trk) => {
      (trk.clips || []).forEach((c) => {
        allClips.push({ track: trk, clip: c });
      });
    });
    if (badge) badge.textContent = String(allClips.length);
    list.innerHTML = "";
    allClips.forEach(({ track, clip }) => {
      const name = String(clip.name || "Clip");
      if (filter && !name.toLowerCase().includes(filter)) return;
      const row = document.createElement("div");
      row.className = "pt-sidebar-row" + (state.selectedClipId === clip.id ? " selected" : "");
      row.innerHTML = `<span class="pt-vis-dot" style="background:${clip.color || track.color || "#3b82f6"};"></span><span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escHtml(name)}</span><span style="font-size:9px;color:var(--pt-text-dim);">${Number(clip.startSec || 0).toFixed(1)}s</span>`;
      row.addEventListener("click", () => {
        state.selectedClipId = clip.id;
        state.primaryTrackId = track.id;
        state.selectedTrackIds = new Set([track.id]);
        state.playheadSec = Number(clip.startSec || 0);
        updateCounterOnly();
        renderAll();
      });
      list.appendChild(row);
    });
  }

  // Virtualized Edit Track Headers + Synchronized Timeline Canvas
  function renderEditTrackHeaders() {
    const container = document.getElementById("ptEditTrackHeaders");
    if (!container || !state.session) return;
    container.innerHTML = "";
    const tracks = (state.session.tracks || []).filter((t) => !t.hidden);
    const buses = state.session.buses || [];

    tracks.forEach((trk) => {
      const h = Number(trk.heightPx || 84);
      const flow = computeEffectiveFormat(trk);
      const row = document.createElement("div");
      row.className = "pt-edit-track-header" + (state.selectedTrackIds.has(trk.id) ? " selected" : "");
      row.style.height = `${h}px`;

      const bar = document.createElement("div");
      bar.className = "pt-color-bar-left";
      bar.style.background = trk.color || "#3b82f6";
      bar.title = "Click to change track color";
      bar.addEventListener("click", (e) => {
        e.stopPropagation();
        state.primaryTrackId = trk.id;
        openModal("colorPalette");
      });

      const fmtLabel = flow.convertedMonoToStereo ? "M\u2192St" : (flow.effectiveFormat === "stereo" ? "St" : "M");
      row.innerHTML = `
        <div class="pt-th-top">
          <span class="pt-th-name" title="${escHtml(trk.name)}">${escHtml(trk.name)}</span>
          <button class="pt-th-playlist-btn" type="button" title="Duplicate / New Playlist">&#9662;</button>
          <span class="pt-fmt-badge ${flow.convertedMonoToStereo ? "m2s" : ""}" title="${flow.convertedMonoToStereo ? "Mono track converted to Stereo by insert (original WAV untouched)" : trk.channelFormat}">${fmtLabel}</span>
        </div>
        <div class="pt-th-btns">
          <button class="pt-tiny-btn rec ${trk.recordArm ? "active" : ""} ${trk.recordSafe ? "safe" : ""}" type="button" title="Record Arm (Ctrl+click: Rec Safe)">R</button>
          <button class="pt-tiny-btn mon ${trk.inputMonitor ? "active" : ""}" type="button" title="Input Monitor">I</button>
          <button class="pt-tiny-btn solo ${trk.solo ? "active" : ""} ${trk.soloSafe ? "safe" : ""}" type="button" title="Solo (Ctrl+click: Solo Safe)">S</button>
          <button class="pt-tiny-btn mute ${trk.mute ? "active" : ""}" type="button" title="Mute">M</button>
          <select class="pt-select-mini pt-trackview-sel" style="margin-left:auto;font-size:9px;padding:1px 3px;" title="Track View Selector">
            <option value="waveform" ${(trk.trackView || "waveform") === "waveform" ? "selected" : ""}>Wave</option>
            <option value="playlists" ${trk.trackView === "playlists" ? "selected" : ""}>Play</option>
            <option value="volume" ${trk.trackView === "volume" ? "selected" : ""}>Vol</option>
            <option value="notes" ${trk.trackView === "notes" ? "selected" : ""}>Notes</option>
          </select>
        </div>
        <div class="pt-th-io-row">
          <select class="pt-select-mini pt-out-bus-sel" title="Output / Bus">
            <option value="master" ${trk.outputBusId === "master" ? "selected" : ""}>Main Out 1-2 (Master)</option>
            ${buses.map((b) => `<option value="${escHtml(b.id)}" ${trk.outputBusId === b.id ? "selected" : ""}>${escHtml(b.name)}</option>`).join("")}
          </select>
        </div>
        <div class="pt-th-resize-handle" title="Drag up/down to resize track height"></div>
      `;

      row.prepend(bar);
      row.addEventListener("click", () => {
        state.primaryTrackId = trk.id;
        state.selectedTrackIds = new Set([trk.id]);
        renderEditTrackHeaders();
        renderTrackListSidebar();
        renderMixWindow();
      });

      row.querySelector(".pt-th-playlist-btn")?.addEventListener("click", (e) => {
        e.stopPropagation();
        state.primaryTrackId = trk.id;
        createPlaylistOnPrimary(true);
        setStatusBadge(`Created playlist on ${trk.name}`);
      });

      row.querySelector(".pt-trackview-sel")?.addEventListener("change", (e) => {
        e.stopPropagation();
        trk.trackView = e.target.value;
        persistSession();
        scheduleCanvasRedraw();
      });

      row.querySelector(".pt-th-resize-handle")?.addEventListener("mousedown", (e) => {
        e.stopPropagation();
        const startY = e.clientY;
        const origH = Number(trk.heightPx || 84);
        const onMove = (me) => {
          trk.heightPx = clamp(origH + (me.clientY - startY), 56, 320);
          row.style.height = `${trk.heightPx}px`;
          scheduleCanvasRedraw();
        };
        const onUp = () => {
          window.removeEventListener("mousemove", onMove);
          window.removeEventListener("mouseup", onUp);
          persistSession();
        };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
      });

      row.querySelector(".rec")?.addEventListener("click", (e) => {
        e.stopPropagation();
        pushUndo();
        if (e.ctrlKey) trk.recordSafe = !trk.recordSafe;
        else getTargetTracksForClick(trk.id, e).forEach((t) => { t.recordArm = !trk.recordArm; });
        persistSession();
        renderEditTrackHeaders();
        renderMixWindow();
      });
      row.querySelector(".mon")?.addEventListener("click", (e) => {
        e.stopPropagation();
        pushUndo();
        getTargetTracksForClick(trk.id, e).forEach((t) => { t.inputMonitor = !trk.inputMonitor; });
        persistSession();
        renderEditTrackHeaders();
        renderMixWindow();
      });
      row.querySelector(".solo")?.addEventListener("click", (e) => {
        e.stopPropagation();
        pushUndo();
        if (e.ctrlKey) trk.soloSafe = !trk.soloSafe;
        else getTargetTracksForClick(trk.id, e).forEach((t) => { t.solo = !trk.solo; });
        persistSession();
        renderEditTrackHeaders();
        renderMixWindow();
      });
      row.querySelector(".mute")?.addEventListener("click", (e) => {
        e.stopPropagation();
        pushUndo();
        getTargetTracksForClick(trk.id, e).forEach((t) => { t.mute = !trk.mute; });
        persistSession();
        renderEditTrackHeaders();
        renderMixWindow();
      });
      row.querySelector(".pt-out-bus-sel")?.addEventListener("change", (e) => {
        e.stopPropagation();
        pushUndo();
        trk.outputBusId = e.target.value;
        persistSession();
      });

      container.appendChild(row);
    });
  }

  function hitTestTrackAndClip(y, timeSec) {
    let curY = 0;
    for (const trk of (state.session?.tracks || []).filter((t) => !t.hidden)) {
      const h = Number(trk.heightPx || 84);
      if (y >= curY && y < curY + h) {
        const clip = (trk.clips || []).find((c) => timeSec >= c.startSec && timeSec <= c.startSec + c.durationSec) || null;
        return { track: trk, clip };
      }
      curY += h;
    }
    return { track: null, clip: null };
  }

  function scheduleCanvasRedraw() {
    if (rafDrawPending) return;
    rafDrawPending = true;
    requestAnimationFrame(() => {
      rafDrawPending = false;
      drawTimelineAndRuler();
    });
  }

  function drawTimelineAndRuler() {
    if (!state.session) return;
    const tlScroll = document.getElementById("ptTimelineScroll");
    const ruler = document.getElementById("ptRulerCanvas");
    const canvas = document.getElementById("ptTimelineCanvas");
    if (!tlScroll || !ruler || !canvas) return;

    const visibleTracks = (state.session.tracks || []).filter((t) => !t.hidden);
    const viewW = Math.max(400, tlScroll.clientWidth);
    const totalHeight = Math.max(240, visibleTracks.reduce((acc, t) => acc + Number(t.heightPx || 84), 0));
    const maxSec = Math.max(120, ...visibleTracks.flatMap((t) => (t.clips || []).map((c) => c.startSec + c.durationSec + 20)));
    const totalW = Math.min(2000000, Math.max(viewW, Math.ceil(maxSec * state.pixelsPerSec)));

    if (ruler.width !== viewW) ruler.width = viewW;
    if (ruler.height !== 56) ruler.height = 56;
    if (canvas.width !== Math.min(totalW, 16384)) canvas.width = Math.min(totalW, 16384);
    if (canvas.height !== totalHeight) canvas.height = totalHeight;

    const isClassic = state.session.theme === "classic";
    const sLeft = tlScroll.scrollLeft;
    const pps = state.pixelsPerSec;
    const visibleStartSec = sLeft / pps;
    const visibleEndSec = (sLeft + viewW) / pps;
    const bpm = Number(state.session.bpm || 120) || 120;
    const beatSec = 60.0 / bpm;

    // 1. Draw 56px 4-Row Ruler (Bars|Beats + Min:Sec + Tempo + Markers)
    const rCtx = ruler.getContext("2d");
    rCtx.clearRect(0, 0, viewW, 56);
    rCtx.fillStyle = isClassic ? "#9c9fa5" : "#2a2a2a";
    rCtx.fillRect(0, 0, viewW, 56);
    rCtx.strokeStyle = isClassic ? "#555860" : "#444444";
    [14, 28, 42].forEach((ry) => {
      rCtx.beginPath();
      rCtx.moveTo(0, ry);
      rCtx.lineTo(viewW, ry);
      rCtx.stroke();
    });

    const firstBeat = Math.max(0, Math.floor(visibleStartSec / beatSec));
    const lastBeat = Math.ceil(visibleEndSec / beatSec);
    const stepBeats = pps * beatSec < 18 ? 4 : 1;
    rCtx.font = "10px Consolas, monospace";
    for (let b = firstBeat - (firstBeat % stepBeats); b <= lastBeat; b += stepBeats) {
      const t = b * beatSec;
      const x = t * pps - sLeft;
      if (x < -10 || x > viewW + 10) continue;
      const isBar = b % 4 === 0;
      rCtx.strokeStyle = isBar ? "#60a5fa" : "#52525b";
      rCtx.beginPath();
      rCtx.moveTo(x, isBar ? 1 : 8);
      rCtx.lineTo(x, 14);
      rCtx.stroke();
      if (isBar) {
        rCtx.fillStyle = isClassic ? "#111" : "#93c5fd";
        rCtx.fillText(String(Math.floor(b / 4) + 1), x + 3, 11);
        rCtx.fillStyle = isClassic ? "#222" : "#cbd5e1";
        rCtx.fillText(formatMinSec(t).slice(0, 8), x + 3, 25);
      }
    }
    rCtx.fillStyle = isClassic ? "#222" : "#a1a1aa";
    rCtx.fillText(`♩ = ${bpm} BPM (4/4)`, 6, 38);

    // Memory Location Markers on Row 4 (y = 42..56)
    for (const m of state.session.memoryLocations || []) {
      const mx = Number(m.timeSec || 0) * pps - sLeft;
      if (mx < -20 || mx > viewW + 20) continue;
      rCtx.fillStyle = "#facc15";
      rCtx.beginPath();
      rCtx.moveTo(mx, 54);
      rCtx.lineTo(mx - 5, 44);
      rCtx.lineTo(mx + 5, 44);
      rCtx.closePath();
      rCtx.fill();
      rCtx.fillText(`${m.number}`, mx + 6, 53);
    }

    // Playhead line on ruler
    const pxHead = state.playheadSec * pps - sLeft;
    rCtx.fillStyle = "#38bdf8";
    rCtx.fillRect(pxHead - 1, 0, 2, 56);

    // 2. Draw Timeline Viewport (Virtualizing tracks strictly inside scrollTop..scrollTop+clientHeight)
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    let y = 0;
    const vTop = tlScroll.scrollTop;
    const vBot = vTop + tlScroll.clientHeight;
    const sr = Number(state.session.sampleRate || 48000);
    const samplesPerPx = sr / Math.max(1, pps);

    for (const trk of visibleTracks) {
      const h = Number(trk.heightPx || 84);
      if (y + h >= vTop - 60 && y <= vBot + 60) {
        ctx.fillStyle = isClassic ? "#dcdedf" : "#1e1e1e";
        ctx.fillRect(0, y, canvas.width, h);
        ctx.strokeStyle = isClassic ? "#777" : "#2f2f35";
        ctx.beginPath();
        ctx.moveTo(0, y + h);
        ctx.lineTo(canvas.width, y + h);
        ctx.stroke();

        // Clips
        for (const clip of trk.clips || []) {
          const cStart = Number(clip.startSec || 0);
          const cDur = Number(clip.durationSec || 0);
          const cw = Math.max(4, cDur * pps);
          if (cStart + cDur < visibleStartSec || cStart > visibleEndSec) continue;

          const drawX = Math.max(0, cStart * pps);
          const drawW = Math.min(canvas.width - drawX, cw);
          ctx.fillStyle = clip.muted ? "#3f3f46" : (clip.color || trk.color || "#3b82f6");
          ctx.globalAlpha = clip.muted ? 0.45 : 0.25;
          ctx.fillRect(drawX, y + 3, drawW, h - 6);
          ctx.globalAlpha = 1.0;

          ctx.strokeStyle = state.selectedClipId === clip.id ? "#ffffff" : (clip.color || "#60a5fa");
          ctx.lineWidth = state.selectedClipId === clip.id ? 2 : 1;
          ctx.strokeRect(drawX, y + 3, drawW, h - 6);
          ctx.lineWidth = 1;

          // Clip title bar
          ctx.fillStyle = clip.color || trk.color || "#3b82f6";
          ctx.fillRect(drawX, y + 3, Math.min(drawW, 180), 15);
          ctx.fillStyle = "#ffffff";
          ctx.font = "10px Segoe UI, sans-serif";
          ctx.fillText(clip.name || "Clip", drawX + 5, y + 14);

          const bodyTop = y + 20;
          const bodyH = Math.max(16, h - 25);
          const peakObj = state.peakCache.get(clip.fileRelPath);
          if (samplesPerPx <= 2.5 && clip.fileRelPath) {
            const winStart = Math.max(0, visibleStartSec - cStart) + Number(clip.trimStartSec || 0);
            const winDur = Math.min(cDur, Math.max(0.002, viewW / pps));
            const rawWin = state.rawWindowCache.get(`${clip.fileRelPath}:${winStart.toFixed(5)}:${winDur.toFixed(5)}`);
            if (!rawWin) {
              fetchSampleWindowIfZoomed(clip, winStart, winDur);
            } else if (rawWin.samples?.length) {
              const chArr = rawWin.samples[0];
              const midY = bodyTop + bodyH / 2;
              const amp = (bodyH / 2) * 0.9 * state.verticalZoom;
              ctx.strokeStyle = "#e2e8f0";
              ctx.fillStyle = "#38bdf8";
              ctx.beginPath();
              for (let i = 0; i < chArr.length; i++) {
                const st = (rawWin.startSec + (i / rawWin.sampleRate)) - Number(clip.trimStartSec || 0) + cStart;
                const sx = st * pps;
                const sy = midY - clamp(chArr[i] * amp, -bodyH / 2, bodyH / 2);
                if (i === 0) ctx.moveTo(sx, sy);
                else ctx.lineTo(sx, sy);
                if (samplesPerPx <= 0.35) ctx.fillRect(sx - 2, sy - 2, 4, 4);
              }
              ctx.stroke();
            }
          } else if (peakObj && peakObj.peaks?.length) {
            const chans = peakObj.peaks;
            const nCh = Math.min(2, chans.length);
            const laneH = bodyH / nCh;
            ctx.fillStyle = isClassic ? "#111827" : "#dbeafe";
            for (let ch = 0; ch < nCh; ch++) {
              const bins = chans[ch];
              const midY = bodyTop + ch * laneH + laneH / 2;
              const amp = (laneH / 2) * 0.92 * state.verticalZoom;
              const pxStep = 2;
              for (let px = 0; px < drawW; px += pxStep) {
                const localSec = (px / pps) + Number(clip.trimStartSec || 0);
                const frac = clamp(localSec / Math.max(0.001, peakObj.durationSec || cDur), 0, 1);
                const bIdx = Math.min(bins.length - 1, Math.floor(frac * bins.length));
                const [lo, hi] = bins[bIdx];
                const yHi = midY - clamp(hi * amp, -laneH / 2, laneH / 2);
                const yLo = midY - clamp(lo * amp, -laneH / 2, laneH / 2);
                ctx.fillRect(drawX + px, yHi, 1.5, Math.max(1, yLo - yHi));
              }
            }
          }
        }

        // Volume Automation overlay when trackView === "volume"
        if (trk.trackView === "volume") {
          const norm = clamp((Number(trk.volumeDb || 0) + 60) / 72, 0, 1);
          const vy = y + h - 4 - norm * (h - 12);
          ctx.strokeStyle = "#facc15";
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(0, vy);
          ctx.lineTo(canvas.width, vy);
          ctx.stroke();
          ctx.lineWidth = 1;
        }
      }
      y += h;
    }

    // Vertical Pro Tools Grid Lines overlay (Ctrl+Alt+G toggle)
    if (state.gridLinesVisible) {
      const stepSec = getGridStepSec();
      const firstGrid = Math.max(0, Math.floor(visibleStartSec / stepSec));
      const lastGrid = Math.ceil(visibleEndSec / stepSec);
      const maxTicks = 400;
      const stride = Math.max(1, Math.ceil((lastGrid - firstGrid) / maxTicks));
      for (let g = firstGrid; g <= lastGrid; g += stride) {
        const gx = g * stepSec * pps;
        if (gx < 0 || gx > canvas.width) continue;
        const isBarLine = Math.abs((g * stepSec) % (beatSec * 4)) < 0.001;
        ctx.strokeStyle = isBarLine ? "rgba(96, 165, 250, 0.25)" : "rgba(148, 163, 184, 0.11)";
        ctx.beginPath();
        ctx.moveTo(gx, 0);
        ctx.lineTo(gx, canvas.height);
        ctx.stroke();
      }
    }

    // Playhead line on Timeline
    ctx.strokeStyle = "#38bdf8";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(state.playheadSec * pps, 0);
    ctx.lineTo(state.playheadSec * pps, canvas.height);
    ctx.stroke();
    ctx.lineWidth = 1;
  }

  // Mix Window Vertical Channel Strips
  function renderMixWindow() {
    const mix = document.getElementById("ptMixWindow");
    if (!mix || !state.session) return;
    mix.classList.toggle("narrow", Boolean(state.session.narrowMix));
    mix.innerHTML = "";
    const vc = state.session.visibleColumns || {};
    const tracks = (state.session.tracks || []).filter((t) => !t.hidden);
    const buses = state.session.buses || [];

    tracks.forEach((trk) => {
      const flow = computeEffectiveFormat(trk);
      const strip = document.createElement("div");
      strip.className = "pt-mix-strip" + (state.selectedTrackIds.has(trk.id) ? " selected" : "");

      const makeSlotsHtml = (startIdx, endIdx, isSend) => {
        if (isSend && trk.type === "master") return "";
        let html = "";
        for (let i = startIdx; i < endIdx; i++) {
          if (isSend) {
            const s = (trk.sends || [])[i];
            const label = s ? `${s.busId} (${s.levelDb >= 0 ? "+" : ""}${Number(s.levelDb || 0).toFixed(0)})` : "-";
            const cls = s ? `active ${s.preFader ? "pre-fader" : ""}` : "";
            html += `<div class="pt-send-slot ${cls}" data-send-slot="${i}" title="Click to assign Send ${String.fromCharCode(65 + i)}">${escHtml(label)}</div>`;
          } else {
            const ins = (trk.inserts || [])[i];
            const isM2S = ins && flow.convertedMonoToStereo && flow.triggerSlot === i;
            const cls = ins ? `${ins.bypassed ? "bypassed" : "active"} ${isM2S ? "m2s-trigger" : ""}` : "";
            const label = ins ? ins.name : "-";
            html += `<div class="pt-insert-slot ${cls}" data-insert-slot="${i}" title="Click to open/load Insert ${String.fromCharCode(65 + i)} (Ctrl+click bypass)">${escHtml(label)}</div>`;
          }
        }
        return html;
      };

      const peakNorm = trk.mute ? 0 : clamp((Number(trk.volumeDb || 0) + 60) / 72, 0.05, 0.96);
      strip.innerHTML = `
        ${vc.insertsAE !== false ? `<div class="pt-mix-block"><div class="pt-mix-block-title">Inserts A-E</div>${makeSlotsHtml(0, 5, false)}</div>` : ""}
        ${vc.insertsFJ !== false ? `<div class="pt-mix-block"><div class="pt-mix-block-title">Inserts F-J</div>${makeSlotsHtml(5, 10, false)}</div>` : ""}
        ${vc.sendsAE !== false && trk.type !== "master" ? `<div class="pt-mix-block"><div class="pt-mix-block-title">Sends A-E</div>${makeSlotsHtml(0, 5, true)}</div>` : ""}
        ${vc.sendsFJ !== false && trk.type !== "master" ? `<div class="pt-mix-block"><div class="pt-mix-block-title">Sends F-J</div>${makeSlotsHtml(5, 10, true)}</div>` : ""}
        ${vc.io !== false ? `
          <div class="pt-mix-block">
            <div class="pt-mix-block-title">I/O (${flow.convertedMonoToStereo ? "M\u2192St" : flow.effectiveFormat})</div>
            ${trk.type === "aux" ? `<select class="pt-select-mini pt-mix-inbus" style="width:100%;margin-bottom:2px;">${buses.map((b) => `<option value="${escHtml(b.id)}" ${trk.inputBusId === b.id ? "selected" : ""}>In: ${escHtml(b.name)}</option>`).join("")}</select>` : `<div style="font-size:10px;text-align:center;color:var(--pt-text-dim);">${escHtml(trk.inputSource || "In 1")}</div>`}
            <select class="pt-select-mini pt-mix-outbus" style="width:100%;margin-bottom:2px;">
              <option value="master" ${trk.outputBusId === "master" ? "selected" : ""}>Out: Master 1-2</option>
              ${buses.map((b) => `<option value="${escHtml(b.id)}" ${trk.outputBusId === b.id ? "selected" : ""}>Out: ${escHtml(b.name)}</option>`).join("")}
            </select>
            <select class="pt-select-mini pt-mix-automode" style="width:100%;" title="Automation Mode">
              ${["read", "off", "touch", "latch", "write"].map((am) => `<option value="${am}" ${(trk.autoMode || "read") === am ? "selected" : ""}>auto ${am}</option>`).join("")}
            </select>
          </div>` : ""}
        <div class="pt-mix-block" style="display:flex;flex-direction:column;gap:3px;align-items:center;">
          <div style="display:flex;gap:3px;align-items:center;width:100%;">
            <span style="font-size:9px;">${flow.effectiveFormat === "stereo" ? "L" : "Pan"}</span>
            <input type="range" class="pt-pan-l" min="-1" max="1" step="0.02" value="${Number(trk.pan || 0)}" style="flex:1;min-width:0;" title="Pan (Alt+click resets to center)" />
          </div>
          ${flow.effectiveFormat === "stereo" ? `
            <div style="display:flex;gap:3px;align-items:center;width:100%;">
              <span style="font-size:9px;">R</span>
              <input type="range" class="pt-pan-r" min="-1" max="1" step="0.02" value="${Number(trk.panR ?? 1)}" style="flex:1;min-width:0;" />
            </div>` : ""}
          <div class="pt-th-btns" style="justify-content:center;">
            ${trk.type === "audio" ? `<button class="pt-tiny-btn rec ${trk.recordArm ? "active" : ""}" type="button">R</button><button class="pt-tiny-btn mon ${trk.inputMonitor ? "active" : ""}" type="button">I</button>` : ""}
            <button class="pt-tiny-btn solo ${trk.solo ? "active" : ""} ${trk.soloSafe ? "safe" : ""}" type="button">S</button>
            <button class="pt-tiny-btn mute ${trk.mute ? "active" : ""}" type="button">M</button>
          </div>
        </div>
        <div class="pt-fader-area">
          <div class="pt-fader-track">
            <input class="pt-fader-slider" type="range" min="-60" max="12" step="0.5" value="${Number(trk.volumeDb || 0)}" title="Alt+click resets to 0.0 dB" />
            <span class="pt-mix-db-well">${Number(trk.volumeDb || 0).toFixed(1)} dB</span>
          </div>
          <div class="pt-meter-bar">
            <div class="pt-meter-ch" style="height:${Math.round(peakNorm * 100)}%;align-self:flex-end;"></div>
            ${flow.effectiveFormat === "stereo" ? `<div class="pt-meter-ch" style="height:${Math.round(peakNorm * 100)}%;align-self:flex-end;"></div>` : ""}
          </div>
        </div>
        <div class="pt-mix-color-footer" style="background:${trk.color || "#3b82f6"};" title="Track Color"></div>
        <div class="pt-mix-name-footer" title="${escHtml(trk.name)}">${escHtml(trk.name)}</div>
      `;

      strip.querySelectorAll("[data-insert-slot]").forEach((el) => {
        el.addEventListener("click", (e) => {
          e.stopPropagation();
          const slot = Number(el.dataset.insertSlot);
          if (e.ctrlKey && trk.inserts?.[slot]) {
            pushUndo();
            trk.inserts[slot].bypassed = !trk.inserts[slot].bypassed;
            persistSession();
            renderAll();
            return;
          }
          openModal("pluginSlot", { track: trk, slot });
        });
      });

      strip.querySelectorAll("[data-send-slot]").forEach((el) => {
        el.addEventListener("click", (e) => {
          e.stopPropagation();
          openModal("sendSlot", { track: trk, slot: Number(el.dataset.sendSlot) });
        });
      });

      strip.querySelector(".pt-mix-inbus")?.addEventListener("change", (e) => {
        pushUndo();
        trk.inputBusId = e.target.value;
        persistSession();
      });
      strip.querySelector(".pt-mix-outbus")?.addEventListener("change", (e) => {
        pushUndo();
        trk.outputBusId = e.target.value;
        persistSession();
      });
      strip.querySelector(".pt-mix-automode")?.addEventListener("change", (e) => {
        pushUndo();
        trk.autoMode = e.target.value;
        persistSession();
      });
      strip.querySelector(".pt-fader-slider")?.addEventListener("click", (e) => {
        if (e.altKey) {
          pushUndo();
          getTargetTracksForClick(trk.id, e).forEach((t) => { t.volumeDb = 0.0; });
          persistSession();
          renderMixWindow();
        }
      });
      strip.querySelector(".pt-fader-slider")?.addEventListener("input", (e) => {
        const val = parseFloat(e.target.value) || 0;
        trk.volumeDb = val;
        persistSession();
        const label = e.target.parentElement?.querySelector(".pt-mix-db-well");
        if (label) label.textContent = `${val.toFixed(1)} dB`;
      });
      strip.querySelector(".pt-pan-l")?.addEventListener("input", (e) => {
        trk.pan = parseFloat(e.target.value) || 0;
        persistSession();
      });
      strip.querySelector(".pt-pan-r")?.addEventListener("input", (e) => {
        trk.panR = parseFloat(e.target.value) || 0;
        persistSession();
      });
      strip.querySelector(".rec")?.addEventListener("click", (e) => {
        pushUndo();
        trk.recordArm = !trk.recordArm;
        persistSession();
        renderAll();
      });
      strip.querySelector(".mon")?.addEventListener("click", () => {
        pushUndo();
        trk.inputMonitor = !trk.inputMonitor;
        persistSession();
        renderAll();
      });
      strip.querySelector(".solo")?.addEventListener("click", (e) => {
        pushUndo();
        if (e.ctrlKey) trk.soloSafe = !trk.soloSafe;
        else trk.solo = !trk.solo;
        persistSession();
        renderAll();
      });
      strip.querySelector(".mute")?.addEventListener("click", () => {
        pushUndo();
        trk.mute = !trk.mute;
        persistSession();
        renderAll();
      });
      strip.querySelector(".pt-mix-color-footer")?.addEventListener("click", () => {
        state.primaryTrackId = trk.id;
        openModal("colorPalette");
      });

      mix.appendChild(strip);
    });
  }

  // Modals (New Tracks, Color Palette, Plugin Picker/Editor, Send Slot, Bounce, Playback Engine, Bus I/O, Import Session, Shortcuts)
  async function openModal(modalType, ctxData) {
    state.activeModal = modalType;
    const back = document.getElementById("ptModalBackdrop");
    const card = document.getElementById("ptModalCard");
    if (!back || !card) return;
    back.classList.remove("hidden");

    if (modalType === "newTracks") {
      card.innerHTML = `
        <div class="pt-modal-head"><span>New Tracks</span><button class="pt-btn pt-modal-x" type="button">&times;</button></div>
        <div class="pt-modal-body">
          <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;">
            <label>Create <input id="ptNtCount" class="control" type="number" min="1" max="64" value="1" /></label>
            <label>Format
              <select id="ptNtFmt" class="control">
                <option value="mono">Mono</option>
                <option value="stereo" selected>Stereo</option>
              </select>
            </label>
            <label>Track Type
              <select id="ptNtType" class="control">
                <option value="audio">Audio Track (max 256)</option>
                <option value="aux">Aux Input (max 128)</option>
                <option value="master">Master Fader (max 64)</option>
              </select>
            </label>
          </div>
          <label>Name Prefix <input id="ptNtName" class="control" type="text" placeholder="e.g. Lead Vox or Drum Aux" /></label>
        </div>
        <div class="pt-modal-foot">
          <button class="pt-btn pt-modal-x" type="button">Cancel</button>
          <button id="ptBtnCreateTracksOk" class="pt-btn active" type="button">Create</button>
        </div>
      `;
      card.querySelector("#ptBtnCreateTracksOk")?.addEventListener("click", async () => {
        const res = await apiJson(`/api/daw/projects/${encodeURIComponent(state.projectId)}/tracks`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            count: Number(document.getElementById("ptNtCount").value || 1),
            channelFormat: document.getElementById("ptNtFmt").value,
            type: document.getElementById("ptNtType").value,
            namePrefix: document.getElementById("ptNtName").value,
          }),
        });
        if (res.session) state.session = res.session;
        closeModal();
        renderAll();
      });
    } else if (modalType === "colorPalette") {
      const trk = findPrimaryTrack();
      card.innerHTML = `
        <div class="pt-modal-head"><span>Track Color Palette — ${escHtml(trk?.name || "")}</span><button class="pt-btn pt-modal-x" type="button">&times;</button></div>
        <div class="pt-modal-body">
          <div class="pt-color-swatch-grid">
            ${TRACK_COLORS.map((c) => `<button type="button" class="pt-color-swatch ${trk?.color === c ? "selected" : ""}" data-color="${c}" style="background:${c};"></button>`).join("")}
          </div>
        </div>
      `;
      card.querySelectorAll("[data-color]").forEach((b) => {
        b.addEventListener("click", () => {
          if (trk) {
            pushUndo();
            trk.color = b.dataset.color;
            persistSession();
          }
          closeModal();
          renderAll();
        });
      });
    } else if (modalType === "pluginSlot" && ctxData) {
      const { track, slot } = ctxData;
      const existing = track.inserts?.[slot] || null;
      card.innerHTML = `
        <div class="pt-modal-head"><span>Insert ${String.fromCharCode(65 + slot)} on ${escHtml(track.name)}</span><button class="pt-btn pt-modal-x" type="button">&times;</button></div>
        <div class="pt-modal-body">
          ${existing ? `
            <div style="display:flex;justify-content:space-between;align-items:center;padding:8px;background:var(--pt-bg-deep);border:1px solid var(--pt-border);">
              <div>
                <strong>${escHtml(existing.name)}</strong> (${escHtml(existing.source || existing.type || "builtin")})
                <div style="font-size:10px;color:var(--pt-text-dim);">${existing.format === "mono-to-stereo" || existing.format === "stereo" ? "Mono\u2192Stereo / Stereo Insert Active" : "Mono Track Width"}</div>
              </div>
              <div style="display:flex;gap:6px;">
                ${existing.source === "vst3" ? `<button id="ptBtnOpenNativeVst" class="pt-btn active" type="button">Open Native VST3 GUI</button>` : ""}
                <button id="ptBtnBypassIns" class="pt-btn" type="button">${existing.bypassed ? "Unbypass" : "Bypass"}</button>
                <button id="ptBtnRemoveIns" class="pt-btn" type="button">No Insert (Remove)</button>
              </div>
            </div>` : ""}
          <div style="font-size:11px;font-weight:700;">Select Built-In DSP or Scanned Local VST3 Plugin:</div>
          <div style="max-height:260px;overflow-y:auto;display:flex;flex-direction:column;gap:4px;">
            ${state.plugins.map((p) => `
              <button type="button" class="pt-menu-item pt-plug-pick" data-plug-id="${escHtml(p.id)}" style="border:1px solid var(--pt-border);border-radius:2px;">
                <span><strong>${escHtml(p.name)}</strong> (${escHtml(p.category || "Effect")})</span>
                <span class="pt-k">${escHtml((p.source || "builtin").toUpperCase())}${p.format === "mono-to-stereo" ? " · M\u2192St" : p.format === "stereo" ? " · St" : " · M"}</span>
              </button>
            `).join("")}
          </div>
        </div>
        <div class="pt-modal-foot">
          <button id="ptBtnRescanPlugsModal" class="pt-btn" type="button">Rescan VST3 Folders</button>
          <button class="pt-btn pt-modal-x" type="button">Close</button>
        </div>
      `;
      card.querySelector("#ptBtnRemoveIns")?.addEventListener("click", () => {
        pushUndo();
        track.inserts[slot] = null;
        persistSession();
        closeModal();
        renderAll();
      });
      card.querySelector("#ptBtnBypassIns")?.addEventListener("click", () => {
        pushUndo();
        track.inserts[slot].bypassed = !track.inserts[slot].bypassed;
        persistSession();
        closeModal();
        renderAll();
      });
      card.querySelector("#ptBtnOpenNativeVst")?.addEventListener("click", async () => {
        const res = await apiJson(`/api/daw/projects/${encodeURIComponent(state.projectId)}/vst3/open`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ trackId: track.id, slotIndex: slot, pluginPath: existing.pluginPath, rawStateB64: existing.rawStateB64 || "" }),
        });
        if (res.session) state.session = res.session;
        setStatusBadge(`Saved native VST3 preset for ${existing.name}`);
      });
      card.querySelectorAll(".pt-plug-pick").forEach((b) => {
        b.addEventListener("click", () => {
          const p = state.plugins.find((x) => x.id === b.dataset.plugId);
          if (!p) return;
          pushUndo();
          track.inserts[slot] = {
            pluginId: p.id,
            name: p.name,
            source: p.source || "builtin",
            category: p.category,
            format: p.format || "mono-to-stereo",
            pluginPath: p.path || "",
            bypassed: false,
            params: { ...(p.params || {}) },
            rawStateB64: "",
          };
          persistSession();
          closeModal();
          renderAll();
        });
      });
      card.querySelector("#ptBtnRescanPlugsModal")?.addEventListener("click", async () => {
        await rescanVst3Plugins();
        openModal("pluginSlot", ctxData);
      });
    } else if (modalType === "sendSlot" && ctxData) {
      const { track, slot } = ctxData;
      const buses = state.session?.buses || [];
      const cur = track.sends?.[slot] || { busId: buses[1]?.id || "bus-1-2", levelDb: -6, preFader: false, muted: false };
      card.innerHTML = `
        <div class="pt-modal-head"><span>Send ${String.fromCharCode(65 + slot)} on ${escHtml(track.name)}</span><button class="pt-btn pt-modal-x" type="button">&times;</button></div>
        <div class="pt-modal-body">
          <label>Destination Bus
            <select id="ptSendBus" class="control">
              <option value="">(No Send)</option>
              ${buses.filter((b) => b.id !== "master").map((b) => `<option value="${escHtml(b.id)}" ${cur.busId === b.id ? "selected" : ""}>${escHtml(b.name)} (${escHtml(b.width || b.format || "stereo")})</option>`).join("")}
            </select>
          </label>
          <label>Send Level (dB) <input id="ptSendLevel" class="control" type="number" min="-60" max="12" step="0.5" value="${cur.levelDb ?? -6}" /></label>
          <label><input id="ptSendPre" type="checkbox" ${cur.preFader ? "checked" : ""} /> Pre-Fader Send</label>
        </div>
        <div class="pt-modal-foot">
          <button class="pt-btn pt-modal-x" type="button">Cancel</button>
          <button id="ptBtnSaveSend" class="pt-btn active" type="button">Apply Send</button>
        </div>
      `;
      card.querySelector("#ptBtnSaveSend")?.addEventListener("click", () => {
        const busId = document.getElementById("ptSendBus").value;
        pushUndo();
        track.sends[slot] = busId ? { busId, levelDb: parseFloat(document.getElementById("ptSendLevel").value) || 0, preFader: document.getElementById("ptSendPre").checked, muted: false } : null;
        persistSession();
        closeModal();
        renderAll();
      });
    } else if (modalType === "playbackEngine") {
      card.innerHTML = `
        <div class="pt-modal-head"><span>Playback Engine (Windows Audio Devices &amp; Apollo Twin USB)</span><button class="pt-btn pt-modal-x" type="button">&times;</button></div>
        <div class="pt-modal-body" id="ptPeBody">Querying real OS audio devices via sounddevice...</div>
        <div class="pt-modal-foot">
          <button class="pt-btn pt-modal-x" type="button">Cancel</button>
          <button id="ptBtnSavePe" class="pt-btn active" type="button">Apply Engine</button>
        </div>
      `;
      const devData = await apiJson("/api/daw/devices").catch((e) => ({ error: e.message, inputs: [], outputs: [] }));
      const pe = state.session?.playbackEngine || {};
      const body = document.getElementById("ptPeBody");
      if (body) {
        body.innerHTML = `
          <div style="font-size:11px;padding:8px;background:#0f172a;border:1px solid #1d4ed8;border-radius:3px;">
            <strong>Apollo Twin USB Sample-Rate Reminder:</strong> Match the session Sample Rate below to Universal Audio Console before arming tracks. Software Input Monitoring defaults OFF for zero-latency hardware monitoring.
          </div>
          <label>Input Device
            <select id="ptPeIn" class="control">
              <option value="">Default Windows Input</option>
              ${(devData.inputs || []).map((d) => `<option value="${d.index}" ${String(pe.inputDevice) === String(d.index) ? "selected" : ""}>[${escHtml(d.hostapiName)}] ${escHtml(d.name)}</option>`).join("")}
            </select>
          </label>
          <label>Output Device
            <select id="ptPeOut" class="control">
              <option value="">Default Windows Output</option>
              ${(devData.outputs || []).map((d) => `<option value="${d.index}" ${String(pe.outputDevice) === String(d.index) ? "selected" : ""}>[${escHtml(d.hostapiName)}] ${escHtml(d.name)}</option>`).join("")}
            </select>
          </label>
          <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;">
            <label>H/W Buffer Size
              <select id="ptPeBuf" class="control">
                ${[64, 128, 256, 512, 1024].map((b) => `<option value="${b}" ${Number(pe.bufferSize || 256) === b ? "selected" : ""}>${b} Samples</option>`).join("")}
              </select>
            </label>
            <label>Sample Rate
              <select id="ptPeSr" class="control">
                ${[44100, 48000, 88200, 96000, 192000].map((r) => `<option value="${r}" ${Number(pe.sampleRate || 48000) === r ? "selected" : ""}>${r} Hz</option>`).join("")}
              </select>
            </label>
            <label>Capture Bit Depth
              <select id="ptPeBd" class="control">
                <option value="24" ${Number(pe.captureBitDepth || 24) === 24 ? "selected" : ""}>24-bit PCM WAV</option>
                <option value="32" ${Number(pe.captureBitDepth) === 32 ? "selected" : ""}>32-bit Float WAV</option>
              </select>
            </label>
          </div>
          <label><input id="ptPeSwMon" type="checkbox" ${pe.softwareInputMonitoring ? "checked" : ""} /> Software Input Monitoring (keep OFF when using Apollo Direct Monitoring)</label>
        `;
      }
      card.querySelector("#ptBtnSavePe")?.addEventListener("click", () => {
        if (!state.session) return;
        const sr = Number(document.getElementById("ptPeSr").value || 48000);
        state.session.sampleRate = sr;
        state.session.playbackEngine = {
          inputDevice: document.getElementById("ptPeIn").value ? Number(document.getElementById("ptPeIn").value) : null,
          outputDevice: document.getElementById("ptPeOut").value ? Number(document.getElementById("ptPeOut").value) : null,
          bufferSize: Number(document.getElementById("ptPeBuf").value || 256),
          sampleRate: sr,
          captureBitDepth: Number(document.getElementById("ptPeBd").value || 24),
          softwareInputMonitoring: Boolean(document.getElementById("ptPeSwMon").checked),
        };
        persistSession(true);
        closeModal();
        updateToolbarUi();
      });
    } else if (modalType === "ioSetup") {
      const buses = state.session?.buses || [];
      card.innerHTML = `
        <div class="pt-modal-head"><span>Setup &rarr; I/O (Unlimited Dynamic Bus Paths)</span><button class="pt-btn pt-modal-x" type="button">&times;</button></div>
        <div class="pt-modal-body">
          <div style="display:flex;gap:6px;">
            <input id="ptNewBusName" class="control" type="text" placeholder="Bus Name (e.g. Drum Crush or VoxVerb)" style="flex:1;" />
            <select id="ptNewBusFmt" class="control" style="width:110px;">
              <option value="stereo">Stereo</option>
              <option value="mono">Mono</option>
            </select>
            <button id="ptBtnAddBus" class="pt-btn active" type="button">+ New Bus Path</button>
          </div>
          <div style="max-height:240px;overflow-y:auto;">
            ${buses.map((b) => `<div style="padding:4px 8px;border-bottom:1px solid var(--pt-border);display:flex;justify-content:space-between;"><span>${escHtml(b.name)}</span><span class="pt-k">${escHtml(b.width || b.format || "stereo")}</span></div>`).join("")}
          </div>
        </div>
        <div class="pt-modal-foot"><button class="pt-btn pt-modal-x" type="button">Done</button></div>
      `;
      card.querySelector("#ptBtnAddBus")?.addEventListener("click", () => {
        const name = String(document.getElementById("ptNewBusName").value || "").trim();
        if (!name || !state.session) return;
        pushUndo();
        state.session.buses.push({ id: `bus-${Date.now().toString(36)}`, name, width: document.getElementById("ptNewBusFmt").value, kind: "bus" });
        persistSession(true);
        openModal("ioSetup");
        renderEditTrackHeaders();
        renderMixWindow();
      });
    } else if (modalType === "bounce") {
      card.innerHTML = `
        <div class="pt-modal-head"><span>Bounce to Disk (Offline Full-Resolution WAV &amp; Dry/Wet Stems)</span><button class="pt-btn pt-modal-x" type="button">&times;</button></div>
        <div class="pt-modal-body">
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
            <label>Filename <input id="ptBounceName" class="control" type="text" value="Mix_Bounce_Master.wav" /></label>
            <label>Bit Depth
              <select id="ptBounceBd" class="control">
                <option value="24" selected>24-bit Uncompressed PCM WAV</option>
                <option value="32">32-bit Float Uncompressed WAV</option>
                <option value="16">16-bit PCM WAV</option>
              </select>
            </label>
          </div>
          <label><input id="ptBounceStems" type="checkbox" checked /> Also export per-track Dry &amp; Wet Stems</label>
          <div id="ptBounceResultBox" class="meta-text"></div>
        </div>
        <div class="pt-modal-foot">
          <button class="pt-btn pt-modal-x" type="button">Close</button>
          <button id="ptBtnRunBounce" class="pt-btn active" type="button">Bounce Offline Now</button>
        </div>
      `;
      card.querySelector("#ptBtnRunBounce")?.addEventListener("click", async () => {
        const resBox = document.getElementById("ptBounceResultBox");
        if (resBox) resBox.textContent = "Rendering offline mix + inserts + bus-to-aux chains...";
        try {
          const res = await apiJson(`/api/daw/projects/${encodeURIComponent(state.projectId)}/bounce`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              filename: document.getElementById("ptBounceName").value,
              bitDepth: Number(document.getElementById("ptBounceBd").value || 24),
              includeStems: document.getElementById("ptBounceStems").checked,
            }),
          });
          if (resBox) resBox.textContent = `Bounce complete: ${res.filePath || res.fileName} (${res.durationSec}s, ${res.bitDepth}-bit, ${res.stemsExported?.length || 0} stem files)`;
        } catch (err) {
          if (resBox) resBox.textContent = `Bounce error: ${err.message}`;
        }
      });
    } else if (modalType === "importSession") {
      card.innerHTML = `
        <div class="pt-modal-head"><span>Import Session Data (.ptx / Pro Tools Export Text .txt / Native)</span><button class="pt-btn pt-modal-x" type="button">&times;</button></div>
        <div class="pt-modal-body">
          <label>Optional Audio Files Folder Path (on PC, e.g. D:\\Sessions\\Song\\Audio Files)
            <input id="ptImportAudioDirInput" class="control" type="text" placeholder="Optional path to Audio Files/ folder" />
          </label>
          <button id="ptBtnChoosePtxFile" class="pt-btn active" type="button">Select .ptx or Export Session Info .txt File</button>
          <div id="ptImportPreviewArea" style="font-size:11px;"></div>
        </div>
        <div class="pt-modal-foot"><button class="pt-btn pt-modal-x" type="button">Close</button></div>
      `;
      card.querySelector("#ptBtnChoosePtxFile")?.addEventListener("click", () => {
        document.getElementById("ptHiddenPtxInput")?.click();
      });
    } else if (modalType === "shortcuts") {
      const cat = window.ProToolsShortcuts?.PRO_TOOLS_SHORTCUTS_CATALOG || [];
      card.innerHTML = `
        <div class="pt-modal-head"><span>Pro Tools 2021.6 Windows Keyboard Shortcuts</span><button class="pt-btn pt-modal-x" type="button">&times;</button></div>
        <div class="pt-modal-body">
          <input id="ptShortcutSearch" class="control" type="text" placeholder="Search shortcuts (e.g. zoom, fade, sample, bounce, a..z)..." />
          <div style="max-height:360px;overflow-y:auto;">
            <table class="pt-shortcut-table">
              <thead><tr><th>Group</th><th>Keys</th><th>Command</th><th>Trigger</th></tr></thead>
              <tbody id="ptShortcutTableBody"></tbody>
            </table>
          </div>
        </div>
      `;
      const renderRows = (q) => {
        const tbody = document.getElementById("ptShortcutTableBody");
        if (!tbody) return;
        const low = String(q || "").toLowerCase();
        const rows = cat.filter((s) => !low || `${s.group} ${s.keys} ${s.label}`.toLowerCase().includes(low));
        tbody.innerHTML = rows
          .map(
            (s) => `
          <tr>
            <td>${escHtml(s.group)}</td>
            <td><code>${escHtml(s.keys)}</code></td>
            <td>${escHtml(s.label)}</td>
            <td><button type="button" class="pt-btn pt-sc-run" data-act="${escHtml(s.action)}">${s.browserReserved ? "Click Fallback" : "Run"}</button></td>
          </tr>`
          )
          .join("");
        tbody.querySelectorAll(".pt-sc-run").forEach((b) => {
          b.addEventListener("click", () => {
            closeModal();
            runAction(b.dataset.act);
          });
        });
      };
      renderRows("");
      card.querySelector("#ptShortcutSearch")?.addEventListener("input", (e) => renderRows(e.target.value));
    } else if (modalType === "audioSuite") {
      const clips = [];
      (state.session?.tracks || []).forEach((t) => (t.clips || []).forEach((c) => clips.push({ track: t, clip: c })));
      const defaultClip = clips.find((x) => x.clip.id === state.selectedClipId) || clips[0] || null;
      const defaultOp = ctxData?.operation || "normalize";
      card.innerHTML = `
        <div class="pt-modal-head"><span>AudioSuite Offline Clip DSP Processor</span><button class="pt-btn pt-modal-x" type="button">&times;</button></div>
        <div class="pt-modal-body">
          <label>Target Audio Clip
            <select id="ptAsClipSel" class="control">
              ${clips.length ? clips.map(({ track, clip }) => `<option value="${escHtml(clip.id)}" data-rel="${escHtml(clip.fileRelPath || "")}" ${defaultClip?.clip.id === clip.id ? "selected" : ""}>${escHtml(track.name)} &rarr; ${escHtml(clip.name)}</option>`).join("") : `<option value="">(No audio clips in session yet)</option>`}
            </select>
          </label>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
            <label>Operation
              <select id="ptAsOp" class="control">
                <option value="normalize" ${defaultOp === "normalize" ? "selected" : ""}>Normalize Peak (-0.1 dBFS)</option>
                <option value="gain" ${defaultOp === "gain" ? "selected" : ""}>Gain Shift (dB)</option>
                <option value="reverse" ${defaultOp === "reverse" ? "selected" : ""}>Reverse Clip</option>
                <option value="phaseInvert" ${defaultOp === "phaseInvert" ? "selected" : ""}>Phase Invert (180°)</option>
                <option value="fadeIn" ${defaultOp === "fadeIn" ? "selected" : ""}>Fade In Linear</option>
                <option value="fadeOut" ${defaultOp === "fadeOut" ? "selected" : ""}>Fade Out Linear</option>
                <option value="removeDc" ${defaultOp === "removeDc" ? "selected" : ""}>DC Offset Removal</option>
              </select>
            </label>
            <label>Gain / Peak (dB)
              <input id="ptAsDb" class="control" type="number" step="0.5" value="${defaultOp === "normalize" ? -0.1 : 3.0}" />
            </label>
          </div>
          <div id="ptAsStatus" class="meta-text">Processes clip non-destructively to a new WAV copy in session Audio Files.</div>
        </div>
        <div class="pt-modal-foot">
          <button class="pt-btn pt-modal-x" type="button">Close</button>
          <button id="ptBtnRunAudioSuite" class="pt-btn active" type="button" ${clips.length ? "" : "disabled"}>Render Offline DSP</button>
        </div>
      `;
      card.querySelector("#ptBtnRunAudioSuite")?.addEventListener("click", async () => {
        const sel = document.getElementById("ptAsClipSel");
        const opt = sel?.selectedOptions?.[0];
        const fileRelPath = opt?.dataset?.rel || "";
        if (!fileRelPath || !state.projectId) return;
        const stBox = document.getElementById("ptAsStatus");
        if (stBox) stBox.textContent = "Rendering offline AudioSuite WAV...";
        try {
          const op = document.getElementById("ptAsOp").value;
          const dbVal = parseFloat(document.getElementById("ptAsDb").value) || 0;
          const res = await apiJson(`/api/daw/projects/${encodeURIComponent(state.projectId)}/audiosuite`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ fileRelPath, operation: op, gainDb: dbVal, targetPeakDb: dbVal }),
          });
          if (res.fileRelPath && defaultClip) {
            pushUndo();
            defaultClip.clip.fileRelPath = res.fileRelPath;
            defaultClip.clip.name = `${defaultClip.clip.name} (${op})`;
            state.peakCache.delete(res.fileRelPath);
            state.activeAudioBuffers.delete(res.fileRelPath);
            persistSession(true);
            renderAll();
            prefetchClipPeaks();
          }
          if (stBox) stBox.textContent = `AudioSuite complete: ${res.fileRelPath || "rendered"}`;
        } catch (err) {
          if (stBox) stBox.textContent = `AudioSuite error: ${err.message}`;
        }
      });
    } else if (modalType === "sessionSetup") {
      card.innerHTML = `
        <div class="pt-modal-head"><span>Setup &rarr; Session Setup</span><button class="pt-btn pt-modal-x" type="button">&times;</button></div>
        <div class="pt-modal-body">
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
            <label>Tempo (BPM) <input id="ptSsBpm" class="control" type="number" min="30" max="300" step="0.1" value="${state.session?.bpm || 120}" /></label>
            <label>Musical Key <input id="ptSsKey" class="control" type="text" value="${escHtml(state.session?.musicalKey || "C")}" /></label>
            <label>Sample Rate (Hz)
              <select id="ptSsSr" class="control">
                ${[44100, 48000, 88200, 96000, 192000].map((r) => `<option value="${r}" ${Number(state.session?.sampleRate || 48000) === r ? "selected" : ""}>${r} Hz</option>`).join("")}
              </select>
            </label>
            <label>Bit Depth
              <select id="ptSsBd" class="control">
                <option value="24" ${Number(state.session?.bitDepth || 24) === 24 ? "selected" : ""}>24-bit PCM</option>
                <option value="32" ${Number(state.session?.bitDepth) === 32 ? "selected" : ""}>32-bit Float</option>
                <option value="16" ${Number(state.session?.bitDepth) === 16 ? "selected" : ""}>16-bit PCM</option>
              </select>
            </label>
          </div>
        </div>
        <div class="pt-modal-foot">
          <button class="pt-btn pt-modal-x" type="button">Cancel</button>
          <button id="ptBtnSaveSs" class="pt-btn active" type="button">Apply Session Setup</button>
        </div>
      `;
      card.querySelector("#ptBtnSaveSs")?.addEventListener("click", () => {
        if (!state.session) return;
        pushUndo();
        state.session.bpm = clamp(parseFloat(document.getElementById("ptSsBpm").value) || 120, 30, 300);
        state.session.musicalKey = String(document.getElementById("ptSsKey").value || "C").trim();
        state.session.sampleRate = Number(document.getElementById("ptSsSr").value || 48000);
        state.session.bitDepth = Number(document.getElementById("ptSsBd").value || 24);
        persistSession(true);
        closeModal();
        renderAll();
      });
    } else if (modalType === "groups") {
      const tracks = state.session?.tracks || [];
      const groups = state.session?.groups || [];
      card.innerHTML = `
        <div class="pt-modal-head"><span>Track Groups (Ctrl+G)</span><button class="pt-btn pt-modal-x" type="button">&times;</button></div>
        <div class="pt-modal-body">
          <div style="display:flex;gap:6px;">
            <input id="ptGrpNameInput" class="control" type="text" placeholder="Group Name (e.g. Lead Vocals or Drums)" style="flex:1;" />
            <button id="ptBtnCreateGrp" class="pt-btn active" type="button">Create Group</button>
          </div>
          <div style="max-height:130px;overflow-y:auto;border:1px solid var(--pt-border);padding:6px;background:var(--pt-bg-deep);">
            ${tracks.map((t) => `<label style="display:flex;align-items:center;gap:6px;padding:2px 0;"><input type="checkbox" class="pt-grp-trk-chk" value="${escHtml(t.id)}" ${state.selectedTrackIds.has(t.id) ? "checked" : ""} /> <span>${escHtml(t.name)}</span></label>`).join("")}
          </div>
          <div style="font-size:11px;font-weight:700;">Existing Groups:</div>
          <div style="max-height:120px;overflow-y:auto;">
            ${groups.length ? groups.map((g, gi) => `<div style="display:flex;justify-content:space-between;align-items:center;padding:4px 6px;border-bottom:1px solid var(--pt-border);"><span>${escHtml(g.name)} (${(g.trackIds || []).length} tracks)</span><button class="pt-btn pt-del-grp" data-gi="${gi}" type="button">Delete</button></div>`).join("") : `<div class="meta-text">No groups created yet.</div>`}
          </div>
        </div>
        <div class="pt-modal-foot"><button class="pt-btn pt-modal-x" type="button">Done</button></div>
      `;
      card.querySelector("#ptBtnCreateGrp")?.addEventListener("click", () => {
        if (!state.session) return;
        const name = String(document.getElementById("ptGrpNameInput").value || "").trim() || `Group ${(state.session.groups || []).length + 1}`;
        const ids = Array.from(card.querySelectorAll(".pt-grp-trk-chk:checked")).map((c) => c.value);
        if (!ids.length) return;
        pushUndo();
        state.session.groups = state.session.groups || [];
        state.session.groups.push({ id: `grp-${Date.now().toString(36)}`, name, trackIds: ids, enabled: true });
        persistSession(true);
        renderAll();
        openModal("groups");
      });
      card.querySelectorAll(".pt-del-grp").forEach((b) => {
        b.addEventListener("click", () => {
          pushUndo();
          state.session.groups.splice(Number(b.dataset.gi), 1);
          persistSession(true);
          renderAll();
          openModal("groups");
        });
      });
    } else if (modalType === "memoryLocations") {
      const mkrs = state.session?.memoryLocations || [];
      card.innerHTML = `
        <div class="pt-modal-head"><span>Event &rarr; Memory Locations</span><button class="pt-btn pt-modal-x" type="button">&times;</button></div>
        <div class="pt-modal-body">
          <button id="ptBtnAddMkrModal" class="pt-btn active" type="button">+ Add Marker at Current Playhead (${formatMinSec(state.playheadSec)})</button>
          <div style="max-height:240px;overflow-y:auto;">
            ${mkrs.length ? mkrs.map((m, i) => `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:5px 6px;border-bottom:1px solid var(--pt-border);"><button class="pt-btn pt-jump-mkr" data-t="${m.timeSec}" type="button">#${m.number} ${escHtml(m.name)} (${formatMinSec(m.timeSec)})</button><button class="pt-btn pt-del-mkr" data-mi="${i}" type="button">&times;</button></div>`).join("") : `<div class="meta-text">No memory locations yet. Press Numpad Enter or +Mkr in Transport.</div>`}
          </div>
        </div>
        <div class="pt-modal-foot"><button class="pt-btn pt-modal-x" type="button">Close</button></div>
      `;
      card.querySelector("#ptBtnAddMkrModal")?.addEventListener("click", () => {
        dropMemoryMarker();
        openModal("memoryLocations");
      });
      card.querySelectorAll(".pt-jump-mkr").forEach((b) => {
        b.addEventListener("click", () => {
          state.playheadSec = Number(b.dataset.t || 0);
          updateCounterOnly();
          scheduleCanvasRedraw();
          closeModal();
        });
      });
      card.querySelectorAll(".pt-del-mkr").forEach((b) => {
        b.addEventListener("click", () => {
          pushUndo();
          state.session.memoryLocations.splice(Number(b.dataset.mi), 1);
          persistSession(true);
          scheduleCanvasRedraw();
          openModal("memoryLocations");
        });
      });
    } else if (modalType === "fades") {
      let targetClip = null;
      for (const t of state.session?.tracks || []) {
        const found = (t.clips || []).find((c) => c.id === state.selectedClipId);
        if (found) { targetClip = found; break; }
      }
      card.innerHTML = `
        <div class="pt-modal-head"><span>Clip Gain &amp; Batch Fades (Ctrl+F)</span><button class="pt-btn pt-modal-x" type="button">&times;</button></div>
        <div class="pt-modal-body">
          ${targetClip ? `
            <div style="font-size:11px;font-weight:700;">Selected Clip: ${escHtml(targetClip.name)}</div>
            <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;">
              <label>Clip Gain (dB) <input id="ptFadeGain" class="control" type="number" min="-36" max="24" step="0.5" value="${Number(targetClip.gainDb || 0)}" /></label>
              <label>Fade In (sec) <input id="ptFadeIn" class="control" type="number" min="0" max="10" step="0.01" value="${Number(targetClip.fadeInSec || 0)}" /></label>
              <label>Fade Out (sec) <input id="ptFadeOut" class="control" type="number" min="0" max="10" step="0.01" value="${Number(targetClip.fadeOutSec || 0)}" /></label>
            </div>
          ` : `<div class="meta-text">Click a clip on the Edit Timeline first to adjust Clip Gain and Fades.</div>`}
        </div>
        <div class="pt-modal-foot">
          <button class="pt-btn pt-modal-x" type="button">Cancel</button>
          ${targetClip ? `<button id="ptBtnSaveFades" class="pt-btn active" type="button">Apply Fades</button>` : ""}
        </div>
      `;
      card.querySelector("#ptBtnSaveFades")?.addEventListener("click", () => {
        if (!targetClip) return;
        pushUndo();
        targetClip.gainDb = clamp(parseFloat(document.getElementById("ptFadeGain").value) || 0, -36, 24);
        targetClip.fadeInSec = clamp(parseFloat(document.getElementById("ptFadeIn").value) || 0, 0, 10);
        targetClip.fadeOutSec = clamp(parseFloat(document.getElementById("ptFadeOut").value) || 0, 0, 10);
        persistSession(true);
        closeModal();
        scheduleCanvasRedraw();
      });
    } else if (modalType === "marketplace") {
      const chains = [
        { id: "vocal-chain", title: "Pro Vocal Lead Chain (EQ + 1176 + De-Esser)", desc: "Inserts high-pass + studio compressor + air EQ onto selected track." },
        { id: "master-glue", title: "Master Bus Glue & True-Peak Limiter", desc: "Inserts bus compressor + lookahead limiter on selected track." },
        { id: "stereo-width", title: "Mono->Stereo Doubler & Studio Plate Reverb", desc: "Converts mono vocal to stereo insert width with lush plate reverb." },
      ];
      card.innerHTML = `
        <div class="pt-modal-head"><span>Marketplace &rarr; DSP Chain Templates &amp; Local VST3 Plugins</span><button class="pt-btn pt-modal-x" type="button">&times;</button></div>
        <div class="pt-modal-body">
          <div style="font-size:11px;font-weight:700;">1-Click Insert Chain Presets (Loads onto Selected Track):</div>
          <div style="display:flex;flex-direction:column;gap:6px;">
            ${chains.map((ch) => `<div style="display:flex;justify-content:space-between;align-items:center;padding:8px;background:var(--pt-bg-deep);border:1px solid var(--pt-border);"><div><strong>${escHtml(ch.title)}</strong><div style="font-size:10px;color:var(--pt-text-dim);">${escHtml(ch.desc)}</div></div><button class="pt-btn active pt-load-chain" data-chain="${ch.id}" type="button">Load Chain</button></div>`).join("")}
          </div>
          <div style="font-size:11px;font-weight:700;margin-top:6px;">Scanned PC VST3 &amp; Built-In DSP Catalog (${state.plugins.length} available):</div>
          <div style="max-height:170px;overflow-y:auto;border:1px solid var(--pt-border);padding:4px;">
            ${state.plugins.map((p) => `<div style="padding:3px 6px;border-bottom:1px solid var(--pt-border);display:flex;justify-content:space-between;"><span>${escHtml(p.name)}</span><span class="pt-k">${escHtml((p.source || "builtin").toUpperCase())}</span></div>`).join("")}
          </div>
        </div>
        <div class="pt-modal-foot">
          <button id="ptBtnRescanMkt" class="pt-btn" type="button">Rescan VST3 Folders</button>
          <button class="pt-btn pt-modal-x" type="button">Close</button>
        </div>
      `;
      card.querySelector("#ptBtnRescanMkt")?.addEventListener("click", async () => {
        await rescanVst3Plugins();
        openModal("marketplace");
      });
      card.querySelectorAll(".pt-load-chain").forEach((b) => {
        b.addEventListener("click", () => {
          const trk = findPrimaryTrack();
          if (!trk) return;
          const picks = state.plugins.slice(0, 3);
          pushUndo();
          picks.forEach((p, idx) => {
            trk.inserts[idx] = {
              pluginId: p.id,
              name: p.name,
              source: p.source || "builtin",
              category: p.category,
              format: b.dataset.chain === "stereo-width" ? "mono-to-stereo" : (p.format || "stereo"),
              pluginPath: p.path || "",
              bypassed: false,
              params: { ...(p.params || {}) },
              rawStateB64: "",
            };
          });
          persistSession(true);
          closeModal();
          renderAll();
          setStatusBadge(`Loaded insert chain onto ${trk.name}`);
        });
      });
    } else if (modalType === "systemUsage") {
      const sys = await apiJson(`/api/daw/system-usage?projectId=${encodeURIComponent(state.projectId || "")}`).catch(() => state.sysUsage);
      card.innerHTML = `
        <div class="pt-modal-head"><span>Window &rarr; System Usage</span><button class="pt-btn pt-modal-x" type="button">&times;</button></div>
        <div class="pt-modal-body" style="font-family:Consolas,monospace;">
          <div>CPU Usage: ${sys.cpuPercent || 0}% (${sys.cpuCores || 1} cores)</div>
          <div>RAM Used: ${Math.round(sys.ramUsedMb || 0)} MB / ${Math.round(sys.ramTotalMb || 0)} MB (${sys.ramPercent || 0}%)</div>
          <div>Audio Tracks: ${(state.session?.tracks || []).filter((t) => t.type === "audio").length} / 256</div>
          <div>Aux Inputs: ${(state.session?.tracks || []).filter((t) => t.type === "aux").length} / 128</div>
          <div>Master Faders: ${(state.session?.tracks || []).filter((t) => t.type === "master").length} / 64</div>
          <div>Active Plugins: ${sys.activePlugins || 0} | Peak Cache Entries: ${sys.peakCacheEntries || 0}</div>
          <div>Capture XRUN Dropouts: ${state.xruns || 0}</div>
        </div>
        <div class="pt-modal-foot"><button class="pt-btn pt-modal-x" type="button">Close</button></div>
      `;
    } else {
      card.innerHTML = `
        <div class="pt-modal-head"><span>${escHtml(modalType)}</span><button class="pt-btn pt-modal-x" type="button">&times;</button></div>
        <div class="pt-modal-body">
          <div style="font-size:12px;">Use the Session Setup, Fades, or Track tools directly from Edit/Mix views.</div>
        </div>
        <div class="pt-modal-foot"><button class="pt-btn pt-modal-x" type="button">Close</button></div>
      `;
    }

    card.querySelectorAll(".pt-modal-x").forEach((b) => b.addEventListener("click", closeModal));
  }

  function renderImportPreviewResult(resp) {
    const area = document.getElementById("ptImportPreviewArea");
    if (!area || !resp) return;
    area.innerHTML = `
      <div style="padding:8px;background:#0f172a;border:1px solid #2563eb;border-radius:3px;margin-bottom:8px;">
        <strong>AAX Honest Notice:</strong> ${escHtml(resp.aaxNotice || "")}
      </div>
      <div>Tracks Found: <strong>${(resp.tracks || []).length}</strong> | Sample Rate: ${resp.sampleRate} Hz | Detected AAX Plugins: ${(resp.detectedAaxPlugins || []).length}</div>
      <ul style="max-height:140px;overflow-y:auto;margin:6px 0;">
        ${(resp.detectedAaxPlugins || []).map((a) => `<li>${escHtml(a.trackName)}: ${escHtml(a.pluginName)}</li>`).join("")}
      </ul>
      <button id="ptBtnConfirmImportTracks" class="pt-btn active" type="button">Import These Tracks into Session</button>
    `;
    area.querySelector("#ptBtnConfirmImportTracks")?.addEventListener("click", () => {
      if (!state.session) return;
      pushUndo();
      state.session.tracks.push(...(resp.tracks || []));
      if (resp.memoryLocations?.length) state.session.memoryLocations.push(...resp.memoryLocations);
      persistSession(true);
      closeModal();
      renderAll();
      prefetchClipPeaks();
    });
  }

  function closeModal() {
    state.activeModal = null;
    document.getElementById("ptModalBackdrop")?.classList.add("hidden");
  }

  async function rescanVst3Plugins() {
    try {
      const res = await apiJson("/api/daw/plugins", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ customDirs: [] }),
      });
      state.plugins = res.plugins || [];
      setStatusBadge(`Plugins: ${state.plugins.length} (${res.vst3Count || 0} VST3)`);
    } catch {}
  }

  function renderAll() {
    updateThemeUi();
    updateToolbarUi();
    updateTransportUi();
    updateCounterOnly();
    updateSystemClusterUi();
    renderTrackListSidebar();
    renderClipListSidebar();
    renderEditTrackHeaders();
    renderMixWindow();
    scheduleCanvasRedraw();
  }

  function onTabChange(tabName) {
    ensureShellBuilt();
    state.activeTab = tabName === "daw";
    if (state.activeTab) {
      const pid = getActiveProjectId();
      if (!state.session || state.projectId !== pid) loadProjectSession(pid);
      else renderAll();
      syncLyricsDrawerReadOnly();
    } else if (state.isPlaying) {
      stopPlayback(false);
    }
  }

  window.addEventListener("songwriter:state-sync", (e) => {
    const pid = e?.detail?.projectId;
    if (pid && pid !== state.projectId && state.activeTab) loadProjectSession(pid);
    if (state.drawerOpen) syncLyricsDrawerReadOnly();
  });

  window.SongwriterDaw = {
    onTabChange,
    loadProjectSession,
    resetAndLoadSession,
    persistSessionNow: () => persistSession(true),
    getState: () => state,
  };
})();
