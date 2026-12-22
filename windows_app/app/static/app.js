(() => {
  "use strict";

  const state = {
    project: null,
    projects: [],
    lyricists: [],
    savedLyricistRefs: [],
    editingLyricistId: null,
    draftLyricistRefs: [],
    editingDraftRefIndex: null,
    editingRefTarget: null,
    newLyricsReturnView: "form",
    browseTab: "lyrics",
    browseSearch: "",
    browseCandidates: [],
    undoStack: [],
    redoStack: [],
    suggestions: [],
    activeMode: "continue",
    numAlternatives: 1,
    autosaveTimer: null,
    loopEnabled: false,
    setupOpen: window.innerWidth > 960,
    setupWidth: 260,
    contextCursorPos: null,
    internalClipboard: "",
    playingRefId: null,
    refAudioMap: {},
    customButtons: [],
    defaultAiButtons: {},
    editingCustomButtonId: null,
    editingButtonTarget: null,
    aiBtnHoldMenu: null,
    aiBtnHoldTriggered: false,
    lastEditorSelection: null,
    syncDockScrollbar: null,
    dockMinimized: false,
    magicCirclePos: null,
    dockWidth: null,
    sheets: [
      {
        id: "sheet-1",
        sheetNumber: 1,
        title: null,
        lyricsText: "",
        lockedLines: [],
        width: null,
        minimized: false,
        minimizedAt: null,
        lastSelection: { selStart: 0, selEnd: 0 },
      },
      {
        id: "sheet-2",
        sheetNumber: 2,
        title: null,
        lyricsText: "",
        lockedLines: [],
        width: null,
        minimized: false,
        minimizedAt: null,
        lastSelection: { selStart: 0, selEnd: 0 },
      },
    ],
    activeSheetId: "sheet-1",
    editingSheetTitleId: null,
    sharedSheetHeight: null,
    lyricsPreviewFullscreen: false,
    fullscreenSheetWidths: {},
    fullscreenSheetHeight: null,
    contextTargetSheetId: null,
    syncResponsiveSheetLayout: null,
    syncAllSheetTitleUis: null,
    sheetDomMap: {},
    exportModal: {
      open: false,
      mode: "zip",
      archiveName: "",
      archiveEdited: false,
      defaultTextFormat: "txt",
      customExt: "",
      items: [],
      prevFullscreen: false,
    },
    gaplessMainLoop: {
      ctx: null,
      gainNode: null,
      source: null,
      buffer: null,
      loadedSrc: "",
      playing: false,
      startOffset: 0,
      startedAtCtxTime: 0,
      rafId: null,
    },
    editingMainVibe: false,
    editingRefVibeId: null,
    refRecorder: {
      chooserOpen: false,
      open: false,
      phase: "idle",
      isPlaying: false,
      screenAudioArmed: false,
      activeCaptureMode: "mic",
      editingRefId: null,
      editingFileName: null,
      sampleRate: 48000,
      clips: [],
      activeTakeChannels: [],
      activeTakeSamples: 0,
      insertSample: 0,
      lastTakeStartSample: 0,
      trimStartSec: 0,
      trimEndSec: 0,
      playheadSec: 0,
      zoom: 1,
      viewStartSec: 0,
      selectedClipIndex: null,
      undoStack: [],
      redoStack: [],
      dragState: null,
      dragMoved: false,
      contextMenu: null,
      rafId: null,
      recCtx: null,
      recSource: null,
      recProcessor: null,
      recSilenceGain: null,
      micStream: null,
      screenStream: null,
      playCtx: null,
      playSource: null,
      playGain: null,
      playStartOffsetSec: 0,
      playStartedAtCtxTime: 0,
      playStopBoundSec: 0,
    },
    refRecorderSessions: {},
    openRefPencilMenuId: null,
    _recorderApi: null,
    artworkCrop: { zoom: 1, panX: 0, panY: 0 },
    artworkHoverTarget: null,
    artworkModalEditingField: null,
    artworkMetaOrder: ["filename", "description"],
    artworkModalLayout: { above: [], below: ["title", "filename", "description"] },
    artworkCropSyncTimer: null,
    artworkBackdropDownTarget: null,
    suppressArtworkClick: false,
    suppressArtworkMetaClick: false,
    setupViewState: { width: 260, mainInstOpen: true, refOpen: true, imgOpen: true, scrollTop: 0 },
    foobarPlayback: {
      engine: "browser-fallback",
      installed: false,
      beefwebInstalled: false,
      beefwebConnected: false,
      playbackState: "stopped",
      activeProjectId: null,
      activeSourceKey: null,
      position: 0,
      duration: 0,
      volume: 1,
      loop: false,
      pollTimer: null,
      seekTimer: null,
      volTimer: null,
      seekPendingUntil: 0,
    },
    refUiMap: {},
    undoSyncEpoch: 0,
    undoSyncChain: Promise.resolve(),
    typingSnapshotTimer: null,
    preTypingSnap: null,
    artworkGestureBaseline: null,
    artworkGestureTimer: null,
  };

  function isFoobarEngineActive() {
    const eng = state.foobarPlayback?.engine;
    return eng === "foobar2000-beefweb" || eng === "foobar2000-cli";
  }

  function applyFoobarStatusSnapshot(snap) {
    if (!snap || typeof snap !== "object") return;
    const fb = state.foobarPlayback;
    fb.engine = snap.engine || "browser-fallback";
    fb.installed = Boolean(snap.installed);
    fb.beefwebInstalled = Boolean(snap.beefwebInstalled);
    fb.beefwebConnected = Boolean(snap.beefwebConnected);
    fb.playbackState = snap.playbackState || "stopped";
    fb.activeProjectId = snap.activeProjectId || null;
    fb.activeSourceKey = snap.activeSourceKey || null;
    const isSeeking = Date.now() < (fb.seekPendingUntil || 0);
    if (!isSeeking) {
      fb.position = Number.isFinite(Number(snap.position)) ? Number(snap.position) : 0;
    }
    fb.duration = Number.isFinite(Number(snap.duration)) ? Number(snap.duration) : 0;

    if (isFoobarEngineActive()) {
      const sk = fb.activeSourceKey || "";
      if (sk.startsWith("ref:")) {
        const rid = sk.slice(4);
        state.playingRefId = fb.playbackState === "playing" ? rid : null;
        const ui = state.refUiMap?.[rid];
        if (ui) {
          if (fb.duration > 0 && ui.seekSlider) {
            ui.seekSlider.max = String(fb.duration);
          }
          if (!isSeeking) {
            if (ui.seekSlider) ui.seekSlider.value = String(fb.position);
            if (ui.timeCur) ui.timeCur.textContent = fmtTime(fb.position);
          }
          if (fb.duration > 0 && ui.timeDur) ui.timeDur.textContent = fmtTime(fb.duration);
        }
      } else {
        state.playingRefId = null;
      }
      if (sk === "instrumental" && fb.beefwebConnected) {
        const sb = el("seekBar");
        const tc = el("timeCurrent");
        const td = el("timeDuration");
        if (fb.duration > 0 && sb) sb.max = String(fb.duration);
        if (!isSeeking) {
          if (sb) sb.value = String(fb.position);
          if (tc) tc.textContent = fmtTime(fb.position);
        }
        if (fb.duration > 0 && td) td.textContent = fmtTime(fb.duration);
      }
      syncMainInstrumentalPlaybackUi();
      syncRefPlayButtons();
    }

    if (fb.playbackState === "playing" && fb.beefwebConnected) {
      startFoobarPoll();
    } else if (fb.playbackState !== "playing") {
      stopFoobarPoll();
    }
  }

  function stopFoobarPoll() {
    const fb = state.foobarPlayback;
    if (fb?.pollTimer) {
      clearInterval(fb.pollTimer);
      fb.pollTimer = null;
    }
  }

  function startFoobarPoll() {
    const fb = state.foobarPlayback;
    if (!fb || fb.pollTimer || !fb.beefwebConnected) return;
    fb.pollTimer = setInterval(async () => {
      if (fb.playbackState !== "playing") {
        stopFoobarPoll();
        return;
      }
      try {
        const snap = await apiJson("/api/playback/status");
        applyFoobarStatusSnapshot(snap);
      } catch {
        stopFoobarPoll();
      }
    }, 250);
  }

  async function refreshFoobarEngineStatus() {
    try {
      const snap = await apiJson("/api/playback/status");
      applyFoobarStatusSnapshot(snap);
    } catch {}
  }

  async function foobarApiPost(path, payload = null) {
    const opts = { method: "POST" };
    if (payload !== null) {
      opts.headers = { "Content-Type": "application/json" };
      opts.body = JSON.stringify(payload);
    }
    const snap = await apiJson(path, opts);
    applyFoobarStatusSnapshot(snap);
    return snap;
  }

  const el = (id) => document.getElementById(id);

  function fmtTime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return "00:00";
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  function applyBitTransparentAudioProps(audioEl) {
    if (!audioEl) return;
    audioEl.playbackRate = 1.0;
    audioEl.defaultPlaybackRate = 1.0;
    try {
      audioEl.preservesPitch = false;
      audioEl.mozPreservesPitch = false;
      audioEl.webkitPreservesPitch = false;
    } catch {}
  }

  function sanitizeExportFilenameJS(name, fallback = "Untitled Song") {
    let cleaned = String(name || "").replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").trim();
    cleaned = cleaned.replace(/[. ]+$/g, "").trim();
    return cleaned || fallback;
  }

  function isDefaultOrBlankSheetTitleJS(titleVal, sheetNumber) {
    if (titleVal === null || titleVal === undefined) return true;
    const trimmed = String(titleVal).trim();
    if (!trimmed) return true;
    return trimmed.toLowerCase() === `sheet ${sheetNumber}`;
  }

  function getSheetDisplayTitle(sheet) {
    if (!sheet) return "";
    if (sheet.title === null || sheet.title === undefined) {
      return `Sheet ${sheet.sheetNumber}`;
    }
    if (String(sheet.title).trim() === "") return "";
    return String(sheet.title);
  }

  function resolveSheetExportFilenameJS(songTitle, sheetNumber, titleVal, ext = "txt") {
    const cleanExt = String(ext || "txt").replace(/^\.+/, "").replace(/[^A-Za-z0-9_-]/g, "") || "txt";
    const cleanSong = sanitizeExportFilenameJS(songTitle, "");
    let stem;
    if (isDefaultOrBlankSheetTitleJS(titleVal, sheetNumber)) {
      stem = cleanSong ? `${cleanSong}-${sheetNumber}` : `Sheet ${sheetNumber}`;
    } else {
      stem = sanitizeExportFilenameJS(titleVal, `Sheet ${sheetNumber}`);
    }
    return `${stem}.${cleanExt}`;
  }

  function replaceFileExtensionJS(filename, newExt) {
    const cleanExt = String(newExt || "txt").replace(/^\.+/, "").replace(/[^A-Za-z0-9_-]/g, "") || "txt";
    const raw = String(filename || "file");
    const lastDot = raw.lastIndexOf(".");
    const base = lastDot > 0 ? raw.slice(0, lastDot) : raw;
    return `${base}.${cleanExt}`;
  }

  function formatBytesLabelJS(bytes) {
    const n = Number(bytes || 0);
    if (!Number.isFinite(n) || n <= 0) return "Text";
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  }

  function makeDefaultSheet(lyricsText = "", lockedLines = [], sheetNumber = 1, title = null) {
    return {
      id: `sheet-${sheetNumber}`,
      sheetNumber,
      title: title === undefined ? null : title,
      lyricsText: String(lyricsText || ""),
      lockedLines: [...(lockedLines || [])],
      width: null,
      minimized: false,
      minimizedAt: null,
      lastSelection: { selStart: 0, selEnd: 0 },
    };
  }

  function makeDefaultSheetsList(lyricsText = "", lockedLines = []) {
    return [
      makeDefaultSheet(lyricsText, lockedLines, 1, null),
      makeDefaultSheet("", [], 2, null),
    ];
  }

  function getVisibleSheets() {
    return (state.sheets || []).filter((s) => s && !s.minimized);
  }

  function getSheetById(sheetId) {
    return (state.sheets || []).find((s) => s && s.id === sheetId) || null;
  }

  function getActiveSheet() {
    const active = getSheetById(state.activeSheetId);
    if (active && !active.minimized) return active;
    const vis = getVisibleSheets();
    if (vis.length > 0) return vis[0];
    return state.sheets[0] || makeDefaultSheet();
  }

  function getEditorForSheet(sheetId) {
    const dom = state.sheetDomMap && state.sheetDomMap[sheetId];
    if (dom && dom.textarea) return dom.textarea;
    if (sheetId === "sheet-1") return el("lyricsEditor");
    return null;
  }

  function getActiveEditor() {
    const active = getActiveSheet();
    return (active && getEditorForSheet(active.id)) || el("lyricsEditor");
  }

  function sheetsStorageKey(p = state.project) {
    return p?.id ? `songwriter_sheets_${p.id}` : null;
  }

  function persistSheetsToLocalStorage() {
    const key = sheetsStorageKey();
    if (!key || typeof localStorage === "undefined") return;
    try {
      localStorage.setItem(
        key,
        JSON.stringify({
          sheets: (state.sheets || []).map((s) => ({
            id: s.id,
            sheetNumber: s.sheetNumber,
            title: s.title === undefined ? null : s.title,
            lyricsText: s.lyricsText || "",
            lockedLines: [...(s.lockedLines || [])],
            width: s.width ?? null,
            minimized: Boolean(s.minimized),
            minimizedAt: s.minimizedAt ?? null,
          })),
          activeSheetId: state.activeSheetId,
          sharedSheetHeight: state.sharedSheetHeight ?? null,
        })
      );
    } catch {}
  }

  function syncPrimaryProjectFromSheets() {
    if (!state.project) return;
    const primary = getSheetById("sheet-1") || getVisibleSheets()[0] || state.sheets[0];
    if (primary) {
      state.project.lyricsText = primary.lyricsText || "";
      state.project.lockedLines = [...(primary.lockedLines || [])];
    }
    persistSheetsToLocalStorage();
  }

  function fullscreenSheetsStorageKey(p = state.project) {
    return p?.id ? `songwriter_fs_sheets_${p.id}` : null;
  }

  function persistFullscreenSheetsToLocalStorage(p = state.project) {
    const key = fullscreenSheetsStorageKey(p);
    if (!key || typeof localStorage === "undefined") return;
    try {
      localStorage.setItem(
        key,
        JSON.stringify({
          widths: state.fullscreenSheetWidths || {},
          sharedHeight: state.fullscreenSheetHeight ?? null,
        })
      );
    } catch {}
  }

  function loadFullscreenSheetsFromLocalStorage(p) {
    const key = fullscreenSheetsStorageKey(p);
    const cleanWidths = {};
    let cleanH = null;
    if (key && typeof localStorage !== "undefined") {
      try {
        const raw = localStorage.getItem(key);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && parsed.widths && typeof parsed.widths === "object") {
            for (const [k, v] of Object.entries(parsed.widths)) {
              const num = Number(v);
              if (Number.isFinite(num) && num >= 160 && num <= 2400) {
                cleanWidths[k] = Math.round(num);
              }
            }
          }
          const shH = Number(parsed?.sharedHeight);
          if (Number.isFinite(shH) && shH >= 150 && shH <= 1600) {
            cleanH = Math.round(shH);
          }
        }
      } catch {}
    }
    state.fullscreenSheetWidths = cleanWidths;
    state.fullscreenSheetHeight = cleanH;
  }

  function initSheetsForLoadedProject(p) {
    loadFullscreenSheetsFromLocalStorage(p);
    state.editingSheetTitleId = null;
    const key = sheetsStorageKey(p);
    let restored = null;
    if (key && typeof localStorage !== "undefined") {
      try {
        const raw = localStorage.getItem(key);
        if (raw) restored = JSON.parse(raw);
      } catch {}
    }
    const serverSheets = Array.isArray(p?.sheets) ? p.sheets : [];
    const serverById = new Map(serverSheets.map((item) => [String(item?.id || ""), item]));
    if (restored && Array.isArray(restored.sheets) && restored.sheets.length > 0) {
      state.sheets = restored.sheets.slice(0, 3).map((s, idx) => {
        const sid = String(s.id || `sheet-${idx + 1}`);
        const srv = serverById.get(sid);
        const rawTitle = s.title !== undefined ? s.title : srv ? srv.title : null;
        return {
          id: sid,
          sheetNumber: Number(s.sheetNumber) || idx + 1,
          title: rawTitle === undefined ? null : rawTitle,
          lyricsText: s.id === "sheet-1" && p.lyricsText && !s.lyricsText ? p.lyricsText : String(s.lyricsText || ""),
          lockedLines:
            s.id === "sheet-1" && Array.isArray(p.lockedLines) && p.lockedLines.length > 0 && !(s.lockedLines || []).length
              ? [...p.lockedLines]
              : [...(s.lockedLines || [])],
          width: Number.isFinite(Number(s.width)) ? Number(s.width) : null,
          minimized: Boolean(s.minimized),
          minimizedAt: s.minimizedAt ?? null,
          lastSelection: { selStart: 0, selEnd: 0 },
        };
      });
      if (!state.sheets.some((s) => !s.minimized) && state.sheets[0]) {
        state.sheets[0].minimized = false;
        state.sheets[0].minimizedAt = null;
      }
      const nextAct =
        restored.activeSheetId && state.sheets.some((s) => s.id === restored.activeSheetId && !s.minimized)
          ? restored.activeSheetId
          : (state.sheets.find((s) => !s.minimized) || state.sheets[0]).id;
      state.activeSheetId = nextAct;
      const shH = Number(restored.sharedSheetHeight);
      state.sharedSheetHeight = Number.isFinite(shH) && shH > 0 ? shH : null;
    } else if (serverSheets.length > 0) {
      state.sheets = serverSheets.slice(0, 3).map((s, idx) => ({
        id: String(s.id || `sheet-${idx + 1}`),
        sheetNumber: Number(s.sheetNumber) || idx + 1,
        title: s.title === undefined ? null : s.title,
        lyricsText: s.id === "sheet-1" && p.lyricsText && !s.lyricsText ? p.lyricsText : String(s.lyricsText || ""),
        lockedLines: [...(s.lockedLines || [])],
        width: Number.isFinite(Number(s.width)) ? Number(s.width) : null,
        minimized: Boolean(s.minimized),
        minimizedAt: s.minimizedAt ?? null,
        lastSelection: { selStart: 0, selEnd: 0 },
      }));
      if (!state.sheets.some((s) => !s.minimized) && state.sheets[0]) {
        state.sheets[0].minimized = false;
        state.sheets[0].minimizedAt = null;
      }
      state.activeSheetId = (state.sheets.find((s) => !s.minimized) || state.sheets[0]).id;
      state.sharedSheetHeight = null;
    } else {
      state.sheets = makeDefaultSheetsList(p.lyricsText || "", p.lockedLines || []);
      state.activeSheetId = "sheet-1";
      state.sharedSheetHeight = null;
    }
  }

  function deepCloneJson(val) {
    if (val === undefined) return undefined;
    if (val === null || typeof val !== "object") return val;
    try {
      return JSON.parse(JSON.stringify(val));
    } catch {
      return Array.isArray(val) ? [...val] : { ...val };
    }
  }

  function cloneRecorderTimelineSnap(snap) {
    if (!snap || typeof snap !== "object") return null;
    return {
      clips: (snap.clips || []).map((c) => ({
        id: c.id,
        channels: Array.isArray(c.channels) ? c.channels.slice() : [],
        sampleRate: c.sampleRate || 48000,
        fadeInSec: Math.max(0, Number(c.fadeInSec) || 0),
        fadeOutSec: Math.max(0, Number(c.fadeOutSec) || 0),
        crossfadeInSec: Math.max(0, Number(c.crossfadeInSec) || 0),
        crossfadeOffsetSec: Number(c.crossfadeOffsetSec) || 0,
      })),
      trimStartSec: Number(snap.trimStartSec) || 0,
      trimEndSec: Number(snap.trimEndSec) || 0,
      playheadSec: Number(snap.playheadSec) || 0,
      insertSample: Math.max(0, Math.floor(Number(snap.insertSample) || 0)),
      selectedClipIndex: snap.selectedClipIndex ?? null,
    };
  }

  function cloneRefRecorderSessionsMap(src) {
    const out = {};
    if (!src || typeof src !== "object") return out;
    for (const [k, s] of Object.entries(src)) {
      if (!s || typeof s !== "object") continue;
      out[k] = {
        ...cloneRecorderTimelineSnap(s),
        sampleRate: s.sampleRate || 48000,
        zoom: s.zoom || 1,
        viewStartSec: s.viewStartSec || 0,
        undoStack: Array.isArray(s.undoStack) ? s.undoStack.map(cloneRecorderTimelineSnap).filter(Boolean) : [],
        redoStack: Array.isArray(s.redoStack) ? s.redoStack.map(cloneRecorderTimelineSnap).filter(Boolean) : [],
      };
    }
    return out;
  }

  function snapshotEditor() {
    if (!state.project) return null;
    const active = getActiveSheet();
    return {
      projectId: state.project.id,
      brief: deepCloneJson(state.project.brief || { title: "" }),
      lyricsText: active ? active.lyricsText || "" : state.project.lyricsText || "",
      lockedLines: active ? [...(active.lockedLines || [])] : [...(state.project.lockedLines || [])],
      sheets: (state.sheets || []).map((s) => ({
        id: s.id,
        sheetNumber: s.sheetNumber,
        title: s.title === undefined ? null : s.title,
        lyricsText: s.lyricsText || "",
        lockedLines: [...(s.lockedLines || [])],
        width: s.width ?? null,
        minimized: Boolean(s.minimized),
        minimizedAt: s.minimizedAt ?? null,
        lastSelection: s.lastSelection ? { ...s.lastSelection } : { selStart: 0, selEnd: 0 },
      })),
      activeSheetId: state.activeSheetId,
      sharedSheetHeight: state.sharedSheetHeight ?? null,
      instrumental: deepCloneJson(state.project.instrumental || {}),
      audioReferences: deepCloneJson(state.project.audioReferences || []),
      imageReference: deepCloneJson(state.project.imageReference || null),
      activeLyricistId: state.project.activeLyricistId || null,
      activeLyricistIds: [...getActiveLyricistIds()],
      lyricists: deepCloneJson(state.lyricists || []),
      customButtons: deepCloneJson(state.customButtons || []),
      defaultAiButtons: deepCloneJson(state.defaultAiButtons || {}),
      activeMode: state.activeMode || "continue",
      artworkCrop: deepCloneJson(state.artworkCrop || { zoom: 1, panX: 0, panY: 0 }),
      artworkModalLayout: deepCloneJson(
        state.artworkModalLayout || { above: [], below: ["title", "filename", "description"] }
      ),
      artworkMetaOrder: deepCloneJson(state.artworkMetaOrder || ["filename", "description"]),
      loopEnabled: Boolean(state.loopEnabled),
      refRecorderSessions: cloneRefRecorderSessionsMap(state.refRecorderSessions),
    };
  }

  function refreshRestoredMediaElements() {
    const p = state.project;
    if (!p) return;
    const audio = el("audioPlayer");
    if (audio && p.instrumental?.status === "ready") {
      const targetSrc = `/api/projects/${p.id}/instrumental?t=${encodeURIComponent(p.instrumental.sha256 || "1")}`;
      if (!audio.src || !audio.src.endsWith(targetSrc) || audio.error || audio.readyState === 0) {
        audio.src = targetSrc;
        audio.load?.();
      }
    }
    for (const ref of p.audioReferences || []) {
      const rAudio = state.refAudioMap?.[ref.id];
      if (rAudio && ref.status === "ready") {
        const refSrc = `/api/projects/${p.id}/references/${ref.id}?t=${encodeURIComponent(ref.sha256 || "1")}`;
        if (!rAudio.src || !rAudio.src.endsWith(refSrc) || rAudio.error || rAudio.readyState === 0) {
          rAudio.src = refSrc;
          rAudio.load?.();
        }
      }
    }
    const img = p.imageReference;
    if (img && img.status === "ready") {
      const imgSrc = `/api/projects/${p.id}/image?t=${encodeURIComponent(img.sha256 || img.id || "1")}`;
      const thumb = el("artworkThumbImg");
      if (thumb && (!thumb.complete || thumb.naturalWidth === 0)) {
        thumb.src = `${imgSrc}&u=${Date.now()}`;
      }
      const fullImg = el("artworkFullImg");
      const modal = el("artworkModal");
      if (fullImg && modal && !modal.classList?.contains?.("hidden")) {
        fullImg.src = `${imgSrc}&u=${Date.now()}`;
      }
    }
  }

  function queueUndoBackendSync(snap) {
    if (!snap || !state.project?.id) return;
    const pid = snap.projectId || state.project.id;
    const epoch = ++state.undoSyncEpoch;
    setSaveStatus("Syncing Undo/Redo...");
    state.undoSyncChain = state.undoSyncChain
      .catch(() => {})
      .then(async () => {
        if (epoch !== state.undoSyncEpoch) return;
        const customButtonsPromise = Array.isArray(snap.customButtons)
          ? fetch("/api/custom-buttons/sync", {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ buttons: snap.customButtons }),
            }).catch(() => null)
          : Promise.resolve(null);
        const lyricistsPromise = Array.isArray(snap.lyricists)
          ? fetch("/api/lyricists/sync", {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ lyricists: snap.lyricists }),
            }).catch(() => null)
          : Promise.resolve(null);
        await Promise.all([customButtonsPromise, lyricistsPromise]);
        if (epoch !== state.undoSyncEpoch) return;

        const restoreBody = {
          brief: snap.brief,
          lyricsText: state.project?.lyricsText ?? snap.lyricsText,
          lockedLines: state.project?.lockedLines ?? snap.lockedLines,
          sheets: (snap.sheets || []).map((s) => ({
            id: s.id,
            sheetNumber: s.sheetNumber,
            title: s.title === undefined ? null : s.title,
            lyricsText: s.lyricsText || "",
            lockedLines: [...(s.lockedLines || [])],
            width: s.width ?? null,
            minimized: Boolean(s.minimized),
            minimizedAt: s.minimizedAt ?? null,
          })),
          instrumental: snap.instrumental,
          audioReferences: snap.audioReferences,
          imageReference: snap.imageReference,
          activeLyricistId: snap.activeLyricistId || null,
          activeLyricistIds: Array.isArray(snap.activeLyricistIds) ? snap.activeLyricistIds : [],
        };
        const resp = await fetch(`/api/projects/${pid}/restore-undo-state`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(restoreBody),
        });
        if (!resp.ok || epoch !== state.undoSyncEpoch) return;
        const restoredProj = await resp.json().catch(() => null);
        if (restoredProj && state.project?.id === pid && epoch === state.undoSyncEpoch) {
          state.project = restoredProj;
          refreshRestoredMediaElements();
          setSaveStatus("Saved on D:");
          refreshProjectList(restoredProj.id).catch(() => {});
        }
      })
      .catch((err) => {
        if (epoch === state.undoSyncEpoch) {
          setSaveStatus(`Save error: ${err?.message || "Sync failed"}`);
        }
      });
  }

  function cancelPendingUndoTimers() {
    if (state.autosaveTimer) {
      clearTimeout(state.autosaveTimer);
      state.autosaveTimer = null;
    }
    if (state.artworkCropSyncTimer) {
      clearTimeout(state.artworkCropSyncTimer);
      state.artworkCropSyncTimer = null;
    }
    if (state.typingSnapshotTimer) {
      clearTimeout(state.typingSnapshotTimer);
      state.typingSnapshotTimer = null;
    }
    state.preTypingSnap = null;
    if (state.artworkGestureTimer) {
      clearTimeout(state.artworkGestureTimer);
      state.artworkGestureTimer = null;
    }
    state.artworkGestureBaseline = null;
  }

  function applyEditorSnapshot(snap) {
    if (!snap || !state.project) return;
    cancelPendingUndoTimers();

    // Stop any playback cleanly if media changed/removed
    const mainAudio = el("audioPlayer");
    const prevInstSha = state.project.instrumental?.sha256 || null;
    const nextInstSha = snap.instrumental?.sha256 || null;
    const nextInstReady = snap.instrumental?.status === "ready";
    if (!nextInstReady || prevInstSha !== nextInstSha) {
      if (mainAudio && !mainAudio.paused) mainAudio.pause();
      if (typeof stopGaplessEngine === "function") stopGaplessEngine();
    }
    const nextRefIds = new Set((snap.audioReferences || []).map((r) => r.id));
    if (state.playingRefId) {
      const prevRef = (state.project.audioReferences || []).find((r) => r.id === state.playingRefId);
      const nextRef = (snap.audioReferences || []).find((r) => r.id === state.playingRefId);
      if (!nextRefIds.has(state.playingRefId) || prevRef?.sha256 !== nextRef?.sha256) {
        if (typeof pauseAllReferenceAudio === "function") pauseAllReferenceAudio();
        state.playingRefId = null;
      }
    }
    if (isFoobarEngineActive() && state.foobarPlayback?.activeSourceKey) {
      foobarApiPost("/api/playback/stop").catch(() => {});
    }

    if (snap.brief) {
      state.project.brief = deepCloneJson(snap.brief);
    }
    if ("instrumental" in snap) {
      state.project.instrumental = deepCloneJson(snap.instrumental || {});
    }
    if (Array.isArray(snap.audioReferences)) {
      state.project.audioReferences = deepCloneJson(snap.audioReferences);
    }
    if ("imageReference" in snap) {
      state.project.imageReference = deepCloneJson(snap.imageReference);
    }
    if ("activeLyricistIds" in snap || "activeLyricistId" in snap) {
      const nextIds = Array.isArray(snap.activeLyricistIds)
        ? [...snap.activeLyricistIds]
        : snap.activeLyricistId
        ? [snap.activeLyricistId]
        : [];
      state.project.activeLyricistIds = nextIds;
      state.project.activeLyricistId = nextIds[0] || null;
    }
    if (Array.isArray(snap.lyricists)) {
      state.lyricists = deepCloneJson(snap.lyricists);
    }
    if (Array.isArray(snap.customButtons)) {
      state.customButtons = snap.customButtons.map(normalizeCustomButtonEntry).filter(Boolean);
    }
    if (snap.defaultAiButtons && typeof snap.defaultAiButtons === "object") {
      state.defaultAiButtons = deepCloneJson(snap.defaultAiButtons);
      saveDefaultAiButtonsState();
    }
    if (snap.activeMode) {
      state.activeMode = snap.activeMode;
      document.querySelectorAll(".mode-chip").forEach((b) => {
        b.classList?.toggle?.("active", b.dataset?.action === state.activeMode);
      });
    }
    if ("loopEnabled" in snap) {
      state.loopEnabled = Boolean(snap.loopEnabled);
      if (mainAudio) mainAudio.loop = state.loopEnabled;
    }
    if (snap.refRecorderSessions && typeof snap.refRecorderSessions === "object") {
      state.refRecorderSessions = cloneRefRecorderSessionsMap(snap.refRecorderSessions);
    }
    if (snap.artworkCrop) {
      state.artworkCrop = deepCloneJson(snap.artworkCrop);
      const cropKey = artworkCropStorageKey(state.project);
      if (cropKey && typeof localStorage !== "undefined") {
        try {
          if ((state.artworkCrop.zoom || 1) <= 1) localStorage.removeItem(cropKey);
          else localStorage.setItem(cropKey, JSON.stringify(state.artworkCrop));
        } catch {}
      }
      if (state.project.imageReference) {
        state.project.imageReference.crop = { ...state.artworkCrop, summary: describeArtworkCrop(state.artworkCrop) };
      }
    }
    if (snap.artworkModalLayout) {
      state.artworkModalLayout = deepCloneJson(snap.artworkModalLayout);
      const layoutKey = artworkMetaLayoutStorageKey(state.project);
      if (layoutKey && typeof localStorage !== "undefined") {
        try { localStorage.setItem(layoutKey, JSON.stringify(state.artworkModalLayout)); } catch {}
      }
      if (state.project.imageReference) {
        state.project.imageReference.metaLayout = deepCloneJson(state.artworkModalLayout);
      }
    }
    if (Array.isArray(snap.artworkMetaOrder)) {
      state.artworkMetaOrder = [...snap.artworkMetaOrder];
      const orderKey = artworkMetaOrderStorageKey(state.project);
      if (orderKey && typeof localStorage !== "undefined") {
        try { localStorage.setItem(orderKey, JSON.stringify(state.artworkMetaOrder)); } catch {}
      }
      if (state.project.imageReference) {
        state.project.imageReference.metaOrder = [...state.artworkMetaOrder];
      }
    }

    if (Array.isArray(snap.sheets) && snap.sheets.length > 0) {
      const currentWidths = new Map((state.sheets || []).map((s) => [s.id, s.width ?? null]));
      state.sheets = snap.sheets.map((s) => ({
        id: s.id,
        sheetNumber: s.sheetNumber,
        title: s.title === undefined ? null : s.title,
        lyricsText: s.lyricsText || "",
        lockedLines: [...(s.lockedLines || [])],
        width: state.lyricsPreviewFullscreen && currentWidths.has(s.id) ? currentWidths.get(s.id) : s.width ?? null,
        minimized: Boolean(s.minimized),
        minimizedAt: s.minimizedAt ?? null,
        lastSelection: s.lastSelection ? { ...s.lastSelection } : { selStart: 0, selEnd: 0 },
      }));
      state.activeSheetId = snap.activeSheetId || (getVisibleSheets()[0]?.id || state.sheets[0].id);
      if (!state.lyricsPreviewFullscreen && "sharedSheetHeight" in snap) {
        const shH = Number(snap.sharedSheetHeight);
        state.sharedSheetHeight = Number.isFinite(shH) && shH > 0 ? shH : null;
      }
      for (const sh of state.sheets) {
        const ed = getEditorForSheet(sh.id);
        if (ed) ed.value = sh.lyricsText || "";
      }
      syncPrimaryProjectFromSheets();
      persistSheetsToLocalStorage();
    } else {
      const active = getActiveSheet();
      if (active) {
        active.lyricsText = snap.lyricsText || "";
        active.lockedLines = [...(snap.lockedLines || [])];
      }
      state.project.lyricsText = snap.lyricsText || "";
      state.project.lockedLines = [...(snap.lockedLines || [])];
      const ed = getActiveEditor();
      if (ed) ed.value = snap.lyricsText || "";
    }

    state.editingSheetTitleId = null;
    state.editingMainVibe = false;
    state.editingRefVibeId = null;
    if (state.project.imageReference?.status !== "ready") {
      closeArtworkModal();
    }

    renderProject();
    syncDefaultAiButtonChipDom();
    renderCustomButtons();
    if (state.project.imageReference?.status === "ready") {
      const modal = el("artworkModal");
      if (modal && !modal.classList?.contains?.("hidden")) {
        renderArtworkModalMeta();
      }
    }
    updateHistoryButtons();
    queueUndoBackendSync(snap);
  }

  function pushCapturedUndo(snap) {
    if (!snap) return;
    state.undoStack.push(snap);
    if (state.undoStack.length > 60) state.undoStack.shift();
    state.redoStack = [];
    updateHistoryButtons();
  }

  function pushUndo() {
    if (state.preTypingSnap) {
      if (state.typingSnapshotTimer) {
        clearTimeout(state.typingSnapshotTimer);
        state.typingSnapshotTimer = null;
      }
      const typedBaseline = state.preTypingSnap;
      state.preTypingSnap = null;
      state.undoStack.push(typedBaseline);
      if (state.undoStack.length > 60) state.undoStack.shift();
    }
    pushCapturedUndo(snapshotEditor());
  }

  function updateHistoryButtons() {
    const hasUndo = state.undoStack.length > 0 || Boolean(state.preTypingSnap);
    el("btnUndo").disabled = !hasUndo;
    el("btnRedo").disabled = state.redoStack.length === 0;
  }

  function performUndo() {
    if (!state.project) return;
    if (state.preTypingSnap) {
      if (state.typingSnapshotTimer) {
        clearTimeout(state.typingSnapshotTimer);
        state.typingSnapshotTimer = null;
      }
      const typedBaseline = state.preTypingSnap;
      state.preTypingSnap = null;
      state.undoStack.push(typedBaseline);
      if (state.undoStack.length > 60) state.undoStack.shift();
      state.redoStack = [];
    }
    if (state.undoStack.length === 0) return;
    state.redoStack.push(snapshotEditor());
    const prev = state.undoStack.pop();
    applyEditorSnapshot(prev);
  }

  function performRedo() {
    if (!state.project || state.redoStack.length === 0) return;
    state.undoStack.push(snapshotEditor());
    const next = state.redoStack.pop();
    applyEditorSnapshot(next);
  }

  async function apiJson(url, options = {}) {
    const resp = await fetch(url, options);
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error(data.error || `Request failed (${resp.status})`);
    }
    return data;
  }

  function setSaveStatus(text) {
    el("saveStatus").textContent = text;
  }

  function scheduleAutosave() {
    setSaveStatus("Unsaved...");
    if (window.SongwriterSessions && typeof window.SongwriterSessions.isRealTimeAutoSaveEnabled === "function") {
      if (!window.SongwriterSessions.isRealTimeAutoSaveEnabled()) return;
    }
    if (state.autosaveTimer) clearTimeout(state.autosaveTimer);
    state.autosaveTimer = setTimeout(() => saveCurrentProject(true), 1200);
  }

  async function saveCurrentProject(isAuto = false, opts = {}) {
    if (!state.project) return null;
    if (state.autosaveTimer) {
      clearTimeout(state.autosaveTimer);
      state.autosaveTimer = null;
    }
    setSaveStatus(isAuto ? "Autosaving..." : "Saving...");
    try {
      const putBody = {
        brief: state.project.brief,
        lyricsText: state.project.lyricsText,
        lockedLines: state.project.lockedLines,
        sheets: (state.sheets || []).map((s) => ({
          id: s.id,
          sheetNumber: s.sheetNumber,
          title: s.title === undefined ? null : s.title,
          lyricsText: s.lyricsText || "",
          lockedLines: [...(s.lockedLines || [])],
          width: s.width ?? null,
          minimized: Boolean(s.minimized),
          minimizedAt: s.minimizedAt ?? null,
        })),
        activeLyricistId: state.project.activeLyricistId || null,
        activeLyricistIds: getActiveLyricistIds(),
        instrumental: {
          estimatedBpm: state.project.instrumental.estimatedBpm ?? null,
          estimatedKey: state.project.instrumental.estimatedKey || "",
          manualBpm: state.project.instrumental.manualBpm,
          manualKey: state.project.instrumental.manualKey,
          loopStart: state.project.instrumental.loopStart,
          loopEnd: state.project.instrumental.loopEnd,
          vibeSummary: state.project.instrumental.vibeSummary || "",
          userLockedVibe: Boolean(state.project.instrumental.userLockedVibe),
          lyricsText: state.project.instrumental.lyricsText || "",
        },
      };
      if (Array.isArray(state.project.audioReferences) && state.project.audioReferences.length > 0) {
        putBody.audioReferences = state.project.audioReferences.map((r) => ({
          id: r.id,
          lyricsText: r.lyricsText || "",
          vibeSummary: (r.analysis && r.analysis.vibeSummary) || "",
          userLockedVibe: Boolean(r.userLockedVibe),
        }));
      }
      if (state.project.imageReference && state.project.imageReference.status === "ready") {
        putBody.imageReference = {
          crop: {
            ...(state.artworkCrop || state.project.imageReference.crop || { zoom: 1, panX: 0, panY: 0 }),
          },
          metaOrder: normalizeMetaOrder(state.artworkMetaOrder || state.project.imageReference.metaOrder),
        };
      }
      const saved = await apiJson(`/api/projects/${state.project.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(putBody),
      });
      state.project = saved;
      const primary = getSheetById("sheet-1") || getVisibleSheets()[0] || state.sheets[0];
      if (primary) {
        primary.lyricsText = saved.lyricsText || primary.lyricsText || "";
        primary.lockedLines = [...(saved.lockedLines || [])];
        const pEd = getEditorForSheet(primary.id);
        if (pEd) pEd.value = primary.lyricsText;
      }
      renderLockedLines();
      const activeSessEntry = window.SongwriterSessions?.getActiveEntry?.();
      const isBlank = Boolean(activeSessEntry && activeSessEntry.isUnsaved);
      if (!opts.skipSessionFlush && window.SongwriterSessions) {
        if (!isAuto && isBlank) {
          window.SongwriterSessions.openSaveModal("save-blank");
        } else if (!isBlank && saved?.id) {
          fetch("/api/sessions/save", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              sessionId: saved.id,
              project: saved,
              dawSession: window.SongwriterDaw?.getState?.()?.session || null,
            }),
          }).catch(() => {});
        }
      }
      setSaveStatus(isBlank ? "Unsaved (Blank)" : "Saved");
      await refreshProjectList(saved.id);
      return saved;
    } catch (err) {
      setSaveStatus(`Save error: ${err.message}`);
      return null;
    }
  }

  async function refreshProjectList(selectId) {
    const data = await apiJson("/api/projects");
    state.projects = data.projects || [];
    const select = el("projectSelect");
    select.innerHTML = "";
    for (const p of state.projects) {
      const opt = document.createElement("option");
      opt.value = p.id;
      opt.textContent = p.title || p.id;
      if (selectId && p.id === selectId) opt.selected = true;
      select.appendChild(opt);
    }
  }

  async function applyLoadedProject(proj, opts = {}) {
    if (!proj) return;
    const prevId = state.project?.id;
    if ((opts.isSessionSwitch || (prevId && prevId !== proj.id)) && isFoobarEngineActive() && state.foobarPlayback?.activeSourceKey) {
      await foobarApiPost("/api/playback/stop").catch(() => {});
    }
    if (state.gaplessMainLoop?.playing && typeof stopGaplessMainLoop === "function") {
      try { stopGaplessMainLoop(); } catch {}
    }
    state.project = proj;
    state.editingMainVibe = false;
    state.editingRefVibeId = null;
    state.refAudioMap = {};
    state.refRecorderSessions = {};
    initSheetsForLoadedProject(proj);
    cancelPendingUndoTimers();
    state.undoStack = [];
    state.redoStack = [];
    state.suggestions = [];
    updateHistoryButtons();
    renderProject();
    renderSuggestions();
    await refreshProjectList(proj.id);
    const activeSessEntry = window.SongwriterSessions?.getActiveEntry?.();
    setSaveStatus(activeSessEntry?.isUnsaved ? "Unsaved (Blank)" : "Session Loaded");
    window.dispatchEvent(new CustomEvent("songwriter:state-sync", { detail: { projectId: proj.id } }));
    if (window.SongwriterAiWorkspace && typeof window.SongwriterAiWorkspace.onSessionChanged === "function") {
      window.SongwriterAiWorkspace.onSessionChanged(proj.id, activeSessEntry || null);
    }
  }

  async function loadProject(projectId) {
    el("projectError").classList.add("hidden");
    try {
      const proj = await apiJson(`/api/projects/${projectId}`);
      await applyLoadedProject(proj);
    } catch (err) {
      el("projectError").textContent = err.message;
      el("projectError").classList.remove("hidden");
    }
  }

  async function refreshLyricists() {
    try {
      const data = await apiJson("/api/lyricists");
      state.lyricists = Array.isArray(data.lyricists) ? data.lyricists : [];
    } catch {
      state.lyricists = [];
    }
    try {
      const refData = await apiJson("/api/lyricist-references");
      state.savedLyricistRefs = Array.isArray(refData.references) ? refData.references : [];
    } catch {
      state.savedLyricistRefs = state.savedLyricistRefs || [];
    }
    renderLyricistButton();
    renderLyricistModalList();
  }

  const DEFAULT_AI_BUTTON_SPECS = [
    {
      id: "continue",
      defaultLabel: "Continue",
      defaultInstruction:
        "Continue the lyrics directly following the cursor / last line written with 1 to 2 cohesive rhyming lines fitting the song BPM, Key, and context (do NOT repeat existing lyrics).",
    },
    {
      id: "rewrite",
      defaultLabel: "Rewrite Selection",
      defaultInstruction:
        "Rewrite the selected lyric passage (or polish the current draft if none is selected) keeping rhyming flow, BPM/Key fit, and locked lines intact.",
    },
    {
      id: "rhymes",
      defaultLabel: "Suggest Rhymes",
      defaultInstruction:
        "Write crisp, singable rhyming lines or rhyme pairs fitting the selected text or last line, paced for the song BPM and Key.",
    },
    {
      id: "hook",
      defaultLabel: "Write Hook",
      defaultInstruction:
        "Write a memorable, rhyming [Hook] or [Chorus] section (2 to 4 lines) matching the song brief, prior lyrics, BPM, and Key.",
    },
    {
      id: "shorten",
      defaultLabel: "Shorten",
      defaultInstruction:
        "Write a tighter, shorter version of the selected text (or current lyrics if none selected) preserving rhymes, core imagery, and locked lines.",
    },
    {
      id: "emotion",
      defaultLabel: "Adjust Emotion",
      defaultInstruction:
        "Adjust the emotional intensity and depth of the selected text (or current lyrics if none selected) toward the song emotional direction within BPM and Key.",
    },
  ];

  function createInitialDefaultAiButtonsMap() {
    const out = {};
    for (const spec of DEFAULT_AI_BUTTON_SPECS) {
      out[spec.id] = {
        id: spec.id,
        defaultLabel: spec.defaultLabel,
        defaultInstruction: spec.defaultInstruction,
        label: spec.defaultLabel,
        instruction: spec.defaultInstruction,
        edited: false,
        deleted: false,
        history: [],
      };
    }
    return out;
  }

  function loadDefaultAiButtonsState() {
    const base = createInitialDefaultAiButtonsMap();
    try {
      const ls = typeof window !== "undefined" ? window.localStorage : null;
      const raw = ls ? ls.getItem("songwriter_default_ai_buttons") : null;
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") {
          for (const spec of DEFAULT_AI_BUTTON_SPECS) {
            const saved = parsed[spec.id];
            if (!saved || typeof saved !== "object") continue;
            base[spec.id] = {
              ...base[spec.id],
              label:
                typeof saved.label === "string" && saved.label.trim()
                  ? saved.label.trim().slice(0, 64)
                  : spec.defaultLabel,
              instruction:
                typeof saved.instruction === "string" ? saved.instruction : spec.defaultInstruction,
              edited: Boolean(saved.edited),
              deleted: Boolean(saved.deleted),
              history: Array.isArray(saved.history) ? saved.history.slice(-40) : [],
            };
          }
        }
      }
    } catch {
      // Ignore unavailable storage
    }
    state.defaultAiButtons = base;
    return base;
  }

  function saveDefaultAiButtonsState() {
    try {
      const ls = typeof window !== "undefined" ? window.localStorage : null;
      if (ls) {
        ls.setItem("songwriter_default_ai_buttons", JSON.stringify(state.defaultAiButtons || {}));
      }
    } catch {
      // Ignore storage quota errors
    }
  }

  function syncDefaultAiButtonChipDom() {
    const defMap = state.defaultAiButtons || {};
    document.querySelectorAll(".dock-chip").forEach((btn) => {
      const action = btn.dataset?.action || btn.getAttribute?.("data-action") || "";
      if (!action || !defMap[action]) return;
      const entry = defMap[action];
      btn.textContent = entry.label || entry.defaultLabel || action;
      btn.classList?.toggle?.("hidden", Boolean(entry.deleted));
      btn.title = entry.edited
        ? `${entry.label}: ${entry.instruction} (Click and hold to Edit, Reset, Delete, or Undo)`
        : `${entry.label} (Click and hold for options)`;
    });
    if (typeof state.syncDockScrollbar === "function") {
      state.syncDockScrollbar();
    }
  }

  function normalizeCustomButtonEntry(b) {
    if (!b || typeof b !== "object") return null;
    const label = String(b.label || "").trim().slice(0, 64);
    if (!label) return null;
    const instruction = typeof b.instruction === "string" ? b.instruction : "";
    const initialLabel =
      typeof b.initialLabel === "string" && b.initialLabel.trim()
        ? b.initialLabel.trim().slice(0, 64)
        : label;
    const initialInstruction =
      typeof b.initialInstruction === "string" ? b.initialInstruction : instruction;
    return {
      ...b,
      label,
      instruction,
      initialLabel,
      initialInstruction,
      edited: Boolean(b.edited),
      history: Array.isArray(b.history) ? b.history.slice(-40) : [],
    };
  }

  async function refreshCustomButtons() {
    try {
      const data = await apiJson("/api/custom-buttons");
      state.customButtons = Array.isArray(data.buttons)
        ? data.buttons.map(normalizeCustomButtonEntry).filter(Boolean)
        : [];
    } catch {
      state.customButtons = (state.customButtons || []).map(normalizeCustomButtonEntry).filter(Boolean);
    }
    renderCustomButtons();
  }

  async function initProjects() {
    await refreshLyricists();
    await refreshCustomButtons();
    if (window.SongwriterSessions && typeof window.SongwriterSessions.initOnLaunch === "function") {
      await window.SongwriterSessions.initOnLaunch();
      return;
    }
    await refreshProjectList();
    if (state.projects.length === 0) {
      const created = await apiJson("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "" }),
      });
      await refreshProjectList(created.id);
      await loadProject(created.id);
    } else {
      await loadProject(state.projects[0].id);
    }
  }

  function renderLockedLines() {
    const activeSheet = getActiveSheet();
    const locked = activeSheet ? activeSheet.lockedLines || [] : state.project?.lockedLines || [];
    if (state.project && activeSheet?.id === "sheet-1") {
      state.project.lockedLines = locked;
    }
    el("lockedBar").classList.toggle("hidden", locked.length === 0);
    el("lockedCount").textContent = `${locked.length} locked`;
    const list = el("lockedList");
    list.innerHTML = "";
    locked.forEach((line, idx) => {
      const item = document.createElement("div");
      item.className = "locked-item";
      const txt = document.createElement("span");
      txt.className = "locked-item-text";
      txt.textContent = line;
      txt.title = line;

      const unlockBtn = document.createElement("button");
      unlockBtn.type = "button";
      unlockBtn.className = "btn btn-ghost btn-compact";
      unlockBtn.textContent = "Unlock";
      unlockBtn.addEventListener("click", () => {
        pushUndo();
        if (activeSheet && Array.isArray(activeSheet.lockedLines)) {
          activeSheet.lockedLines.splice(idx, 1);
        } else if (state.project?.lockedLines) {
          state.project.lockedLines.splice(idx, 1);
        }
        syncPrimaryProjectFromSheets();
        renderLockedLines();
        scheduleAutosave();
      });
      item.append(txt, unlockBtn);
      list.appendChild(item);
    });
  }

  function getMainInstrumentalVibeDisplay(inst) {
    if (!inst) return "";
    const direct = String(inst.vibeSummary || inst.analysis?.vibeSummary || "").trim();
    if (direct) return direct;
    const parts = [];
    if (inst.estimatedBpm) parts.push(`${inst.estimatedBpm} BPM`);
    if (inst.estimatedKey) parts.push(inst.estimatedKey);
    if (inst.durationSeconds) parts.push(`(${fmtTime(inst.durationSeconds)})`);
    return parts.join(" · ") || (inst.displayName ? `Uploaded audio (${inst.displayName})` : "Ready instrumental");
  }

  function autoResizeVibeTextarea(node) {
    if (!node || !node.style) return;
    node.style.height = "auto";
    const sh = Number(node.scrollHeight || 0);
    node.style.height = `${Math.max(22, sh)}px`;
  }

  function syncMainInstrumentalPlaybackUi() {
    const audio = el("audioPlayer");
    const fb = state.foobarPlayback;
    const fbInstPlaying = Boolean(
      isFoobarEngineActive() && fb?.activeSourceKey === "instrumental" && fb?.playbackState === "playing"
    );
    const playing = fbInstPlaying || Boolean(audio && !audio.paused) || Boolean(state.gaplessMainLoop?.playing);
    const playBtn = el("btnPlayPause");
    const playIcon = el("btnPlayPauseIcon");
    const playLabel = el("btnPlayPauseLabel");
    if (playIcon) {
      playIcon.innerHTML = playing
        ? '<svg width="10" height="10" viewBox="0 0 24 24" fill="#101012" stroke="#101012" stroke-width="1.5" aria-hidden="true"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>'
        : '<svg width="10" height="10" viewBox="0 0 24 24" fill="#101012" stroke="#101012" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><polygon points="6,4 20,12 6,20"/></svg>';
    }
    if (playLabel) {
      playLabel.textContent = playing ? "Pause" : "Play";
    } else if (playBtn) {
      playBtn.textContent = playing ? "Pause" : "Play";
    }

    const cardPlayBtn = el("btnMainCardPlayPause");
    const inst = state.project?.instrumental;
    if (cardPlayBtn) {
      cardPlayBtn.classList.toggle("playing", playing);
      cardPlayBtn.innerHTML = createPlaySvg(playing);
      cardPlayBtn.setAttribute(
        "aria-label",
        playing
          ? `Pause ${inst?.displayName || "Main Instrumental"}`
          : `Play ${inst?.displayName || "Main Instrumental"}`
      );
    }
    const cardSeek = el("mainCardSeekSlider");
    const cardCur = el("mainCardTimeCurrent");
    const cardDur = el("mainCardTimeDuration");
    const fbActiveInst = Boolean(isFoobarEngineActive() && fb?.activeSourceKey === "instrumental" && fb?.beefwebConnected);
    const curTime = fbActiveInst ? fb.position : (audio?.currentTime || 0);
    const durVal = fbActiveInst && fb.duration > 0
      ? fb.duration
      : (Number.isFinite(audio?.duration) && audio.duration > 0 ? audio.duration : inst?.durationSeconds);
    if (cardSeek) {
      const dur = Number.isFinite(durVal) && durVal > 0 ? durVal : 100;
      cardSeek.max = String(dur);
      cardSeek.value = String(curTime);
    }
    if (cardCur) {
      cardCur.textContent = fmtTime(curTime);
    }
    if (cardDur) {
      cardDur.textContent = Number.isFinite(durVal) && durVal > 0 ? fmtTime(durVal) : "00:00";
    }
  }

  function renderMainInstrumentalCard() {
    const p = state.project;
    if (!p) return;
    const inst = p.instrumental || {};
    const isReady = inst.status === "ready";
    const card = el("mainInstCard");
    const nameEl = el("mainCardName");
    const lyricsBtn = el("btnMainCardLyrics");
    const vibeBtn = el("mainCardVibeBtn");
    const vibeInput = el("mainCardVibeInput");
    const removeBtn = el("btnRemoveAudio");
    const statusEl = el("audioStatus");

    if (card) card.classList.toggle("hidden", !isReady);
    if (removeBtn) removeBtn.classList.toggle("hidden", !(isReady || inst.relativePath));
    if (statusEl) {
      statusEl.textContent = isReady ? "" : (inst.statusMessage || "No instrumental uploaded.");
      statusEl.classList.toggle("hidden", isReady);
    }
    if (!isReady) {
      state.editingMainVibe = false;
      if (vibeInput) vibeInput.classList.add("hidden");
      syncMainInstrumentalPlaybackUi();
      return;
    }

    if (nameEl) {
      nameEl.textContent = inst.displayName || "Main Instrumental";
      nameEl.title = inst.displayName || "";
    }
    if (lyricsBtn) {
      const hasNotes = Boolean(String(inst.lyricsText || "").trim());
      lyricsBtn.classList.toggle("has-lyrics", hasNotes);
      lyricsBtn.title = hasNotes
        ? "View / edit locked text & lyrics for Main Instrumental"
        : "Add text & lyrics for Main Instrumental";
    }
    const vibeDisplay = getMainInstrumentalVibeDisplay(inst);
    if (vibeBtn) {
      vibeBtn.textContent = vibeDisplay;
      vibeBtn.title = `${vibeDisplay} — Click to edit vibe, BPM, or Key`;
      vibeBtn.classList.toggle("is-locked-vibe", Boolean(inst.userLockedVibe));
      vibeBtn.classList.toggle("hidden", Boolean(state.editingMainVibe));
    }
    if (vibeInput) {
      vibeInput.classList.toggle("hidden", !state.editingMainVibe);
      if (state.editingMainVibe) {
        if (vibeInput.value !== vibeDisplay) {
          vibeInput.value = vibeDisplay;
        }
        autoResizeVibeTextarea(vibeInput);
      } else if (vibeInput.style) {
        vibeInput.style.height = "";
      }
    }
    syncMainInstrumentalPlaybackUi();
  }

  function renderProject() {
    const p = state.project;
    if (!p) return;

    el("briefTitle").value = p.brief.title || "";
    renderTitleLockSummary(false);

    if (typeof renderSheetsStage === "function") {
      renderSheetsStage();
    } else {
      el("lyricsEditor").value = p.lyricsText || "";
    }
    renderLockedLines();

    const inst = p.instrumental || {};
    el("inputManualBpm").value = inst.manualBpm || "";
    el("inputManualKey").value = inst.manualKey || "";
    renderTempoKeySummary(false);

    const audio = el("audioPlayer");
    const volVal = Number(el("volumeBar").value);
    audio.volume = Number.isFinite(volVal) ? volVal : 1;
    applyBitTransparentAudioProps(audio);
    audio.loop = state.loopEnabled;
    if (inst.status === "ready") {
      el("playerTrackName").textContent = inst.displayName || "Instrumental";
      const targetSrc = `/api/projects/${p.id}/instrumental?t=${encodeURIComponent(inst.sha256 || "1")}`;
      if (!audio.src.endsWith(targetSrc)) {
        if (state.gaplessMainLoop) {
          state.gaplessMainLoop.buffer = null;
          state.gaplessMainLoop.loadedSrc = "";
        }
        audio.src = targetSrc;
      }
      el("btnPlayPause").disabled = false;
      el("seekBar").disabled = false;
      el("btnToggleLoop").disabled = false;
    } else {
      if (state.gaplessMainLoop) {
        state.gaplessMainLoop.buffer = null;
        state.gaplessMainLoop.loadedSrc = "";
      }
      audio.removeAttribute("src");
      audio.load();
      el("playerTrackName").textContent = "No instrumental";
      el("btnPlayPause").disabled = true;
      el("seekBar").disabled = true;
      el("btnToggleLoop").disabled = true;
    }
    const audioUploadLabel = el("audioUploadLabel");
    if (audioUploadLabel) {
      audioUploadLabel.classList.toggle("hidden", inst.status === "ready" || Boolean(inst.relativePath));
    }
    renderMainInstrumentalCard();
    updateLoopButton();
    renderAudioReferences();
    renderImageReference();
    renderLyricistButton();
    renderLyricistModalList();
  }

  function renderTitleLockSummary() {
    const lockedTitle = String(state.project?.brief?.title || "").trim();
    const titleInput = el("briefTitle");
    const itemEl = el("titleLockItem");
    const textEl = el("titleLockText");
    const clearBtn = el("btnClearTitleLock");
    const hasTitle = Boolean(lockedTitle);

    if (titleInput) {
      titleInput.classList.toggle("hidden", hasTitle);
    }
    if (itemEl && textEl) {
      if (hasTitle) {
        textEl.textContent = lockedTitle;
        itemEl.classList.remove("hidden");
        if (clearBtn) clearBtn.classList.remove("hidden");
      } else {
        textEl.textContent = "";
        itemEl.classList.add("hidden");
        if (clearBtn) clearBtn.classList.add("hidden");
      }
    }
  }

  function renderTempoKeySummary() {
    const inst = state.project?.instrumental || {};
    const bpmInput = el("inputManualBpm");
    const keyInput = el("inputManualKey");
    const bpmItem = el("bpmLockItem");
    const bpmText = el("bpmLockText");
    const clearBpmBtn = el("btnClearBpmLock");
    const keyItem = el("keyLockItem");
    const keyText = el("keyLockText");
    const clearKeyBtn = el("btnClearKeyLock");

    const manualBpm = String(inst.manualBpm || "").trim();
    const manualKey = String(inst.manualKey || "").trim();
    const hasBpmLock = Boolean(manualBpm);
    const hasKeyLock = Boolean(manualKey);

    if (bpmInput) {
      bpmInput.classList.toggle("hidden", hasBpmLock);
    }
    if (bpmItem && bpmText) {
      if (hasBpmLock) {
        bpmText.textContent = `${manualBpm} BPM`;
        bpmItem.classList.remove("hidden");
        if (clearBpmBtn) clearBpmBtn.classList.remove("hidden");
      } else {
        bpmText.textContent = "";
        bpmItem.classList.add("hidden");
        if (clearBpmBtn) clearBpmBtn.classList.add("hidden");
      }
    }

    if (keyInput) {
      keyInput.classList.toggle("hidden", hasKeyLock);
    }
    if (keyItem && keyText) {
      if (hasKeyLock) {
        keyText.textContent = manualKey;
        keyItem.classList.remove("hidden");
        if (clearKeyBtn) clearKeyBtn.classList.remove("hidden");
      } else {
        keyText.textContent = "";
        keyItem.classList.add("hidden");
        if (clearKeyBtn) clearKeyBtn.classList.add("hidden");
      }
    }
  }

  function createPlaySvg(isPlaying) {
    if (isPlaying) {
      return '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>';
    }
    return '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="7,4 20,12 7,20"/></svg>';
  }

  function pauseAllReferenceAudio(exceptRefId = null) {
    for (const [rid, a] of Object.entries(state.refAudioMap || {})) {
      if (rid !== exceptRefId && a && !a.paused) {
        a.pause();
      }
    }
  }

  function syncRefPlayButtons() {
    const fb = state.foobarPlayback;
    const fbEng = isFoobarEngineActive();
    document.querySelectorAll(".ref-play-btn[data-ref-id]").forEach((btn) => {
      const rid = btn.getAttribute("data-ref-id");
      const rAudio = state.refAudioMap[rid];
      const fbPlaying = Boolean(fbEng && fb?.activeSourceKey === `ref:${rid}` && fb?.playbackState === "playing");
      const playing = fbPlaying || Boolean(rAudio && !rAudio.paused && state.playingRefId === rid);
      btn.classList.toggle("playing", playing);
      btn.innerHTML = createPlaySvg(playing);
      const disp = btn.getAttribute("data-ref-name") || "reference";
      btn.setAttribute("aria-label", playing ? `Pause ${disp}` : `Play ${disp}`);
    });
  }

  function renderAudioReferences() {
    const p = state.project;
    const list = el("refList");
    const status = el("refStatus");
    const uploadLabel = el("refUploadLabel");
    if (!p || !list) return;

    const refs = p.audioReferences || [];
    const badge = el("refCountBadge");
    if (badge) {
      if (refs.length > 0) {
        badge.textContent = `${refs.length}/8`;
        badge.classList.remove("hidden");
      } else {
        badge.textContent = "";
        badge.classList.add("hidden");
      }
    }
    const recBusy = Boolean(state.refRecorder?.chooserOpen || state.refRecorder?.open);
    uploadLabel.classList.toggle("hidden", refs.length >= 8 || recBusy);
    if (refs.length >= 8 && state.refRecorder) {
      state.refRecorder.chooserOpen = false;
      el("refActionChooser")?.classList.add("hidden");
    }
    if (status) {
      if (refs.length === 0) {
        status.textContent = "No audio references uploaded.";
        status.classList.remove("hidden");
      } else {
        status.textContent = "";
        status.classList.add("hidden");
      }
    }

    // Stop and clean up any removed reference audio elements & saved recorder sessions
    const activeIds = new Set(refs.map((r) => r.id));
    for (const [rid, a] of Object.entries(state.refAudioMap)) {
      if (!activeIds.has(rid)) {
        a.pause();
        a.removeAttribute("src");
        delete state.refAudioMap[rid];
        delete state.refUiMap[rid];
      }
    }
    if (state.refRecorderSessions) {
      for (const rid of Object.keys(state.refRecorderSessions)) {
        if (!activeIds.has(rid)) delete state.refRecorderSessions[rid];
      }
    }
    if (state.openRefPencilMenuId && !activeIds.has(state.openRefPencilMenuId)) {
      state.openRefPencilMenuId = null;
    }
    state.refUiMap = {};
    if (state.playingRefId && !activeIds.has(state.playingRefId)) {
      state.playingRefId = null;
    }

    const syncOpenPencilMenus = () => {
      const refListEl = el("refList");
      if (!refListEl || typeof refListEl.querySelectorAll !== "function") return;
      const menus = refListEl.querySelectorAll(".ref-pencil-menu");
      menus.forEach((m) => {
        const isOpen = m.getAttribute("data-ref-menu-id") === state.openRefPencilMenuId;
        m.classList.toggle("hidden", !isOpen);
      });
    };

    const volVal = Number(el("volumeBar").value);
    const currentVol = Number.isFinite(volVal) ? volVal : 1;

    list.innerHTML = "";
    for (const ref of refs) {
      const item = document.createElement("div");
      item.className = "ref-item";

      const top = document.createElement("div");
      top.className = "ref-row-top";

      const playBtn = document.createElement("button");
      playBtn.type = "button";
      playBtn.className = "ref-play-btn";
      playBtn.setAttribute("data-ref-id", ref.id);
      playBtn.setAttribute("data-ref-name", ref.displayName || "Reference audio");
      playBtn.setAttribute("aria-label", `Play ${ref.displayName || "Reference audio"}`);
      playBtn.innerHTML = createPlaySvg(false);
      playBtn.disabled = ref.status !== "ready";

      const nameSpan = document.createElement("span");
      nameSpan.className = "ref-name";
      nameSpan.textContent = ref.displayName || "Reference audio";
      nameSpan.title = ref.displayName || "";

      const actionsWrap = document.createElement("div");
      actionsWrap.className = "ref-row-actions";

      const hasLockedText = Boolean(String(ref.lyricsText || "").trim());
      const lyricsBtn = document.createElement("button");
      lyricsBtn.type = "button";
      lyricsBtn.className = hasLockedText ? "ref-lyrics-btn has-lyrics" : "ref-lyrics-btn";
      lyricsBtn.classList.add("ref-lyrics-btn");
      if (hasLockedText) lyricsBtn.classList.add("has-lyrics");
      lyricsBtn.setAttribute("data-ref-lyrics-id", ref.id);
      lyricsBtn.setAttribute(
        "aria-label",
        hasLockedText
          ? `Edit text or audio for ${ref.displayName || "Audio Reference"}`
          : `Add text or edit audio for ${ref.displayName || "Audio Reference"}`
      );
      lyricsBtn.title = "Add Text or Edit Audio";
      lyricsBtn.innerHTML =
        '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z"/></svg>';

      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "tempo-unlock-btn";
      removeBtn.classList.add("tempo-unlock-btn");
      removeBtn.textContent = "×";
      removeBtn.title = "Remove Audio Reference";
      removeBtn.setAttribute("aria-label", `Remove ${ref.displayName || "Audio Reference"}`);
      removeBtn.addEventListener("click", () => removeAudioReference(ref.id));

      const pencilMenu = document.createElement("div");
      pencilMenu.className = state.openRefPencilMenuId === ref.id ? "ref-pencil-menu" : "ref-pencil-menu hidden";
      pencilMenu.setAttribute("role", "menu");
      pencilMenu.setAttribute("data-ref-menu-id", ref.id);
      pencilMenu.setAttribute("aria-label", `Actions for ${ref.displayName || "Audio Reference"}`);
      pencilMenu.addEventListener("click", (ev) => ev.stopPropagation());

      const addTextMenuBtn = document.createElement("button");
      addTextMenuBtn.type = "button";
      addTextMenuBtn.className = "ref-rec-ctx-item";
      addTextMenuBtn.setAttribute("role", "menuitem");
      addTextMenuBtn.setAttribute("data-ref-menu-action", "text");
      addTextMenuBtn.textContent = "Add Text";
      addTextMenuBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        state.openRefPencilMenuId = null;
        pencilMenu.classList.add("hidden");
        openAudioRefLyricsModal(ref);
      });

      const editAudioMenuBtn = document.createElement("button");
      editAudioMenuBtn.type = "button";
      editAudioMenuBtn.className = "ref-rec-ctx-item";
      editAudioMenuBtn.setAttribute("role", "menuitem");
      editAudioMenuBtn.setAttribute("data-ref-menu-action", "edit-audio");
      editAudioMenuBtn.textContent = "Edit Audio";
      editAudioMenuBtn.disabled = ref.status !== "ready";
      editAudioMenuBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        state.openRefPencilMenuId = null;
        pencilMenu.classList.add("hidden");
        state._recorderApi?.openForEdit(ref);
      });

      pencilMenu.append(addTextMenuBtn, editAudioMenuBtn);

      lyricsBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        state.openRefPencilMenuId = state.openRefPencilMenuId === ref.id ? null : ref.id;
        syncOpenPencilMenus();
      });

      actionsWrap.append(lyricsBtn, removeBtn, pencilMenu);
      top.append(playBtn, nameSpan, actionsWrap);

      // Per-reference mini audio time play bar directly under the title
      const miniBar = document.createElement("div");
      miniBar.className = "ref-mini-player";

      const timeCur = document.createElement("span");
      timeCur.className = "ref-time";
      timeCur.textContent = "00:00";

      const seekSlider = document.createElement("input");
      seekSlider.type = "range";
      seekSlider.className = "ref-seek-slider";
      seekSlider.min = "0";
      seekSlider.max = "100";
      seekSlider.step = "0.1";
      seekSlider.value = "0";
      seekSlider.disabled = ref.status !== "ready";
      seekSlider.setAttribute("aria-label", `Seek ${ref.displayName || "reference audio"}`);

      const timeDur = document.createElement("span");
      timeDur.className = "ref-time";
      timeDur.textContent =
        ref.analysis && Number.isFinite(ref.analysis.durationSeconds)
          ? fmtTime(ref.analysis.durationSeconds)
          : "00:00";

      miniBar.append(timeCur, seekSlider, timeDur);

      const rAudio = new Audio();
      rAudio.preload = "metadata";
      rAudio.volume = currentVol;
      applyBitTransparentAudioProps(rAudio);
      rAudio.loop = false;
      if (ref.status === "ready") {
        rAudio.src = `/api/projects/${p.id}/references/${ref.id}?t=${encodeURIComponent(ref.sha256 || "1")}`;
      }
      state.refAudioMap[ref.id] = rAudio;
      state.refUiMap[ref.id] = { seekSlider, timeCur, timeDur };

      rAudio.addEventListener("loadedmetadata", () => {
        if (Number.isFinite(rAudio.duration) && rAudio.duration > 0) {
          seekSlider.max = String(rAudio.duration);
          timeDur.textContent = fmtTime(rAudio.duration);
        }
      });
      rAudio.addEventListener("timeupdate", () => {
        if (isFoobarEngineActive()) return;
        seekSlider.value = String(rAudio.currentTime || 0);
        timeCur.textContent = fmtTime(rAudio.currentTime);
      });
      rAudio.addEventListener("play", () => {
        state.playingRefId = ref.id;
        syncRefPlayButtons();
      });
      rAudio.addEventListener("pause", () => {
        syncRefPlayButtons();
      });
      rAudio.addEventListener("ended", () => {
        if (state.playingRefId === ref.id) state.playingRefId = null;
        rAudio.currentTime = 0;
        seekSlider.value = "0";
        timeCur.textContent = "00:00";
        syncRefPlayButtons();
      });

      seekSlider.addEventListener("input", () => {
        const nextPos = Number(seekSlider.value);
        timeCur.textContent = fmtTime(nextPos);
        if (isFoobarEngineActive() && state.foobarPlayback?.activeSourceKey === `ref:${ref.id}` && state.foobarPlayback?.beefwebConnected) {
          state.foobarPlayback.position = nextPos;
          state.foobarPlayback.seekPendingUntil = Date.now() + 450;
          if (state.foobarPlayback.seekTimer) clearTimeout(state.foobarPlayback.seekTimer);
          state.foobarPlayback.seekTimer = setTimeout(() => {
            foobarApiPost("/api/playback/seek", { position: nextPos }).catch(() => {});
          }, 50);
          return;
        }
        if (Number.isFinite(rAudio.duration) && rAudio.duration > 0) {
          rAudio.currentTime = nextPos;
        }
      });

      playBtn.addEventListener("click", () => toggleReferencePlay(ref));

      const hasExplicitVibe =
        ref.analysis && Object.prototype.hasOwnProperty.call(ref.analysis, "vibeSummary");
      const rawVibeSummary = hasExplicitVibe ? String(ref.analysis.vibeSummary || "") : "";
      const isBlankVibe =
        ref.status === "ready" && (Boolean(ref.userClearedVibe) || (hasExplicitVibe && !rawVibeSummary.trim()));
      const vibeText =
        ref.status === "ready"
          ? isBlankVibe
            ? ""
            : rawVibeSummary || "Analyzed reference"
          : `Status: ${ref.status || "unavailable"}`;
      const vibeBtn = document.createElement("button");
      vibeBtn.type = "button";
      vibeBtn.className = "ref-vibe-btn";
      if (ref.userLockedVibe) vibeBtn.classList.add("is-locked-vibe");
      if (isBlankVibe) vibeBtn.classList.add("is-blank-vibe");
      vibeBtn.setAttribute("data-ref-vibe-id", ref.id);
      vibeBtn.textContent = vibeText;
      vibeBtn.title = isBlankVibe
        ? "Blank description (AI uses audio file directly) — Click to add text"
        : `${vibeText} — Click to edit or delete description`;

      const vibeInput = document.createElement("textarea");
      vibeInput.rows = 1;
      vibeInput.className = "ref-vibe-input hidden";
      vibeInput.setAttribute("data-ref-vibe-input-id", ref.id);
      vibeInput.setAttribute("aria-label", `Edit description for ${ref.displayName || "Audio Reference"}`);
      vibeInput.placeholder = "Describe reference vibe, BPM, and Key (or leave blank to use audio directly)...";
      vibeInput.value = vibeText;

      let committingRefVibe = false;
      const commitRefVibe = async () => {
        if (committingRefVibe || state.editingRefVibeId !== ref.id) return;
        committingRefVibe = true;
        const nextVal = String(vibeInput.value || "").trim().slice(0, 300);
        const cleared = nextVal === "";
        const liveRef = (state.project?.audioReferences || []).find((r) => r.id === ref.id) || ref;
        const prevVal = String((liveRef.analysis && liveRef.analysis.vibeSummary) || "").trim();
        const prevCleared = Boolean(liveRef.userClearedVibe);
        const prevLocked = Boolean(liveRef.userLockedVibe);
        const changed = nextVal !== prevVal || cleared !== prevCleared || !prevLocked;
        if (changed) pushUndo();
        state.editingRefVibeId = null;
        liveRef.userLockedVibe = true;
        liveRef.userClearedVibe = cleared;
        liveRef.analysis = { ...(liveRef.analysis || {}), vibeSummary: nextVal };
        ref.userLockedVibe = true;
        ref.userClearedVibe = cleared;
        ref.analysis = liveRef.analysis;
        vibeBtn.textContent = nextVal;
        vibeBtn.classList.add("is-locked-vibe");
        vibeBtn.classList.toggle("is-blank-vibe", cleared);
        vibeBtn.title = cleared
          ? "Blank description (AI uses audio file directly) — Click to add text"
          : `${nextVal} — Click to edit or delete description`;
        vibeInput.classList.add("hidden");
        if (vibeInput.style) vibeInput.style.height = "";
        vibeBtn.classList.remove("hidden");
        try {
          if (state.project?.id) {
            const updatedProj = await apiJson(`/api/projects/${state.project.id}/references/${ref.id}`, {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ vibeSummary: nextVal, userLockedVibe: true, userClearedVibe: cleared }),
            });
            if (updatedProj && Array.isArray(updatedProj.audioReferences) && state.project) {
              state.project.audioReferences = updatedProj.audioReferences;
            }
          }
        } catch {}
        committingRefVibe = false;
      };

      vibeBtn.addEventListener("click", () => {
        const liveRef = (state.project?.audioReferences || []).find((r) => r.id === ref.id) || ref;
        if (liveRef.status !== "ready") return;
        state.editingRefVibeId = ref.id;
        vibeInput.value = String((liveRef.analysis && liveRef.analysis.vibeSummary) || vibeBtn.textContent || "").trim();
        vibeBtn.classList.add("hidden");
        vibeInput.classList.remove("hidden");
        autoResizeVibeTextarea(vibeInput);
        if (typeof vibeInput.focus === "function") vibeInput.focus();
        if (typeof vibeInput.select === "function") vibeInput.select();
      });
      vibeInput.addEventListener("input", () => {
        autoResizeVibeTextarea(vibeInput);
      });
      vibeInput.addEventListener("keydown", async (e) => {
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          await commitRefVibe();
          if (typeof vibeInput.blur === "function") vibeInput.blur();
        } else if (e.key === "Escape") {
          e.preventDefault();
          state.editingRefVibeId = null;
          vibeInput.classList.add("hidden");
          if (vibeInput.style) vibeInput.style.height = "";
          vibeBtn.classList.remove("hidden");
        }
      });
      vibeInput.addEventListener("blur", () => {
        commitRefVibe();
      });

      item.append(top, miniBar, vibeBtn, vibeInput);
      list.appendChild(item);
    }
    syncRefPlayButtons();
  }

  async function toggleReferencePlay(ref) {
    if (!state.project || ref.status !== "ready") return;
    const rAudio = state.refAudioMap[ref.id];
    const mainAudio = el("audioPlayer");
    if (!rAudio) return;

    const volVal = Number(el("volumeBar").value);
    const vol = Number.isFinite(volVal) ? volVal : 1;

    if (isFoobarEngineActive()) {
      pauseAllReferenceAudio();
      if (mainAudio && !mainAudio.paused) mainAudio.pause();
      const fb = state.foobarPlayback;
      const targetKey = `ref:${ref.id}`;
      try {
        if (fb.activeSourceKey === targetKey && fb.playbackState === "playing") {
          await foobarApiPost("/api/playback/pause");
        } else if (fb.activeSourceKey === targetKey && fb.playbackState === "paused") {
          await foobarApiPost("/api/playback/resume");
        } else {
          const ui = state.refUiMap?.[ref.id];
          const offset = Number(ui?.seekSlider?.value || 0);
          await foobarApiPost("/api/playback/play", {
            projectId: state.project.id,
            sourceType: "reference",
            refId: ref.id,
            offset,
            volume: vol,
            loop: false,
          });
        }
      } catch (err) {
        el("refStatus").textContent = `Playback error: ${err.message}`;
      }
      syncRefPlayButtons();
      syncMainInstrumentalPlaybackUi();
      return;
    }

    if (!rAudio.paused) {
      rAudio.pause();
      syncRefPlayButtons();
      return;
    }

    pauseAllReferenceAudio(ref.id);
    if (mainAudio && !mainAudio.paused) {
      mainAudio.pause();
    }

    rAudio.volume = vol;
    applyBitTransparentAudioProps(rAudio);
    rAudio.loop = false;
    state.playingRefId = ref.id;
    rAudio.play().catch((err) => {
      el("refStatus").textContent = `Playback error: ${err.message}`;
      state.playingRefId = null;
      syncRefPlayButtons();
    });
    syncRefPlayButtons();
  }

  async function removeAudioReference(refId) {
    if (!state.project) return;
    const preSnap = snapshotEditor();
    const rAudio = state.refAudioMap[refId];
    if (rAudio) {
      rAudio.pause();
      rAudio.removeAttribute("src");
      delete state.refAudioMap[refId];
    }
    if (state.refRecorderSessions) {
      delete state.refRecorderSessions[refId];
    }
    if (state.openRefPencilMenuId === refId) {
      state.openRefPencilMenuId = null;
    }
    if (state.refRecorder?.editingRefId === refId) {
      state._recorderApi?.resetAndClose?.();
    }
    if (state.playingRefId === refId) {
      state.playingRefId = null;
    }
    try {
      const updated = await apiJson(`/api/projects/${state.project.id}/references/${refId}`, {
        method: "DELETE",
      });
      state.project = updated;
      renderAudioReferences();
      pushCapturedUndo(preSnap);
      await refreshFoobarEngineStatus();
    } catch (err) {
      el("refStatus").textContent = `Remove error: ${err.message}`;
    }
  }

  function clampArtworkCrop(zoom, panX, panY = 0) {
    const z = Math.max(1, Math.min(4, Number(zoom) || 1));
    if (z <= 1.001) return { zoom: 1, panX: 0, panY: 0 };
    const maxPan = Math.max(0, (z - 1) / 2);
    return {
      zoom: Number(z.toFixed(4)),
      panX: Math.max(-maxPan, Math.min(maxPan, Number(panX) || 0)),
      panY: Math.max(-maxPan, Math.min(maxPan, Number(panY) || 0)),
    };
  }

  function describeArtworkCrop(crop) {
    const c = clampArtworkCrop(crop?.zoom, crop?.panX, crop?.panY);
    if (c.zoom <= 1.001) return "Full uncropped image (1.0x)";
    const maxPan = Math.max(0.001, (c.zoom - 1) / 2);
    const horiz = c.panX > maxPan * 0.25 ? "left edge" : c.panX < -maxPan * 0.25 ? "right edge" : "horizontal center";
    const vert = c.panY > maxPan * 0.25 ? "top area" : c.panY < -maxPan * 0.25 ? "bottom area" : "vertical center";
    const region = vert !== "vertical center" || horiz !== "horizontal center" ? `${vert}, ${horiz}` : "center";
    return `Zoomed ${c.zoom.toFixed(2)}x focused on ${region} (panX=${c.panX >= 0 ? "+" : ""}${c.panX.toFixed(3)}, panY=${c.panY >= 0 ? "+" : ""}${c.panY.toFixed(3)})`;
  }

  function artworkCropStorageKey(p = state.project) {
    const img = p?.imageReference;
    if (!p?.id || !img || img.status !== "ready") return null;
    return `songwriter_artcrop_${p.id}_${img.sha256 || img.id || "1"}`;
  }

  function artworkMetaOrderStorageKey(p = state.project) {
    if (!p?.id) return null;
    return `songwriter_artmeta_order_${p.id}`;
  }

  function artworkMetaLayoutStorageKey(p = state.project) {
    if (!p?.id) return null;
    return `songwriter_art_layout_${p.id}`;
  }

  function normalizeMetaOrder(orderRaw) {
    if (Array.isArray(orderRaw) && orderRaw.length === 2) {
      const clean = orderRaw.map((x) => String(x || "").trim().toLowerCase());
      if (clean.includes("filename") && clean.includes("description")) return clean;
    }
    return ["filename", "description"];
  }

  function normalizeArtworkModalLayout(layoutRaw, legacyOrder = null) {
    const valid = ["title", "filename", "description"];
    const seen = new Set();
    const pick = (arr) => {
      const out = [];
      if (Array.isArray(arr)) {
        for (const item of arr) {
          const k = String(item || "").trim().toLowerCase();
          if (valid.includes(k) && !seen.has(k)) {
            seen.add(k);
            out.push(k);
          }
        }
      }
      return out;
    };
    if (layoutRaw && typeof layoutRaw === "object" && (Array.isArray(layoutRaw.above) || Array.isArray(layoutRaw.below))) {
      const above = pick(layoutRaw.above);
      const below = pick(layoutRaw.below);
      for (const k of valid) {
        if (!seen.has(k)) {
          seen.add(k);
          below.push(k);
        }
      }
      return { above, below };
    }
    const leg = normalizeMetaOrder(legacyOrder);
    return { above: [], below: ["title", ...leg] };
  }

  function metaOrderFromLayout(layout) {
    const combined = [...(layout?.above || []), ...(layout?.below || [])].filter(
      (k) => k === "filename" || k === "description"
    );
    return combined.length === 2 ? combined : ["filename", "description"];
  }

  function restoreArtworkModalLayoutForProject(p = state.project) {
    let layout = null;
    if (p?.imageReference?.metaLayout && typeof p.imageReference.metaLayout === "object") {
      layout = normalizeArtworkModalLayout(p.imageReference.metaLayout, p.imageReference.metaOrder);
    } else if (Array.isArray(p?.imageReference?.metaOrder)) {
      layout = normalizeArtworkModalLayout(null, p.imageReference.metaOrder);
    } else {
      const layoutKey = artworkMetaLayoutStorageKey(p);
      const legacyKey = artworkMetaOrderStorageKey(p);
      if (typeof localStorage !== "undefined") {
        try {
          if (layoutKey) {
            const rawLayout = localStorage.getItem(layoutKey);
            if (rawLayout) layout = normalizeArtworkModalLayout(JSON.parse(rawLayout));
          }
          if (!layout && legacyKey) {
            const rawLegacy = localStorage.getItem(legacyKey);
            if (rawLegacy) layout = normalizeArtworkModalLayout(null, JSON.parse(rawLegacy));
          }
        } catch {}
      }
    }
    if (!layout) {
      layout = { above: [], below: ["title", "filename", "description"] };
    }
    state.artworkModalLayout = layout;
    state.artworkMetaOrder = metaOrderFromLayout(layout);
    return layout;
  }

  function restoreArtworkMetaOrderForProject(p = state.project) {
    const layout = restoreArtworkModalLayoutForProject(p);
    return metaOrderFromLayout(layout);
  }

  function restoreArtworkCropForProject(p = state.project) {
    const backendCrop = p?.imageReference?.crop;
    if (backendCrop && Number(backendCrop.zoom || 1) > 1.001) {
      state.artworkCrop = clampArtworkCrop(backendCrop.zoom, backendCrop.panX, backendCrop.panY || 0);
      return;
    }
    const key = artworkCropStorageKey(p);
    if (!key || typeof localStorage === "undefined") {
      state.artworkCrop = { zoom: 1, panX: 0, panY: 0 };
      return;
    }
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw);
        state.artworkCrop = clampArtworkCrop(parsed.zoom, parsed.panX, parsed.panY || 0);
        return;
      }
    } catch {}
    state.artworkCrop = { zoom: 1, panX: 0, panY: 0 };
  }

  function persistArtworkCrop(crop) {
    const key = artworkCropStorageKey();
    if (key && typeof localStorage !== "undefined") {
      try {
        if (crop.zoom <= 1) localStorage.removeItem(key);
        else localStorage.setItem(key, JSON.stringify(crop));
      } catch {}
    }
    if (state.project?.id && state.project?.imageReference?.status === "ready") {
      if (state.artworkCropSyncTimer) clearTimeout(state.artworkCropSyncTimer);
      state.artworkCropSyncTimer = setTimeout(() => {
        if (!state.project?.id || !state.project?.imageReference) return;
        apiJson(`/api/projects/${state.project.id}/image`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            crop: { ...crop, summary: describeArtworkCrop(crop) },
          }),
        }).catch(() => {});
      }, 280);
    }
  }

  function applyArtworkCropTransform() {
    const crop = state.artworkCrop || { zoom: 1, panX: 0, panY: 0 };
    const panYVal = Number(crop.panY) || 0;
    const panYStr = Math.abs(panYVal) < 0.00005 ? "0%" : `${(panYVal * 100).toFixed(4)}%`;
    const tf =
      crop.zoom > 1
        ? `translate(${((Number(crop.panX) || 0) * 100).toFixed(4)}%, ${panYStr}) scale(${crop.zoom})`
        : "";
    const thumbImg = el("artworkThumbImg");
    const fullImg = el("artworkFullImg");
    const thumbBtn = el("artworkThumbBtn");
    const fullStage = el("artworkFullStage");
    if (thumbImg && thumbImg.style) thumbImg.style.transform = tf;
    if (fullImg && fullImg.style) fullImg.style.transform = tf;
    if (thumbBtn && thumbBtn.classList) {
      thumbBtn.classList.toggle("is-zoomed", crop.zoom > 1);
    }
    if (fullStage && fullStage.classList) {
      fullStage.classList.toggle("is-zoomed", crop.zoom > 1);
    }
  }

  function setArtworkCrop(zoom, panX, panY = 0, persist = true) {
    const next = clampArtworkCrop(zoom, panX, panY);
    state.artworkCrop = next;
    if (state.project?.imageReference) {
      state.project.imageReference.crop = { ...next, summary: describeArtworkCrop(next) };
    }
    if (persist) {
      persistArtworkCrop(next);
    } else if (state.artworkCropSyncTimer) {
      clearTimeout(state.artworkCropSyncTimer);
      state.artworkCropSyncTimer = null;
    }
    applyArtworkCropTransform();
    return next;
  }

  function scheduleArtworkGestureUndoCommit() {
    if (state.artworkGestureTimer) clearTimeout(state.artworkGestureTimer);
    state.artworkGestureTimer = setTimeout(() => {
      if (state.artworkGestureBaseline) {
        pushCapturedUndo(state.artworkGestureBaseline);
        state.artworkGestureBaseline = null;
      }
      state.artworkGestureTimer = null;
    }, 450);
  }

  function handleArtworkWheel(deltaY) {
    if (!Number.isFinite(deltaY) || deltaY === 0) return;
    if (!state.artworkGestureBaseline) {
      state.artworkGestureBaseline = snapshotEditor();
    }
    const cur = state.artworkCrop || { zoom: 1, panX: 0, panY: 0 };
    const step = Math.min(0.35, Math.max(0.08, Math.abs(deltaY) * 0.0015));
    const candidateZoom = deltaY < 0 ? cur.zoom * (1 + step) : cur.zoom / (1 + step);
    const nextZoom = deltaY > 0 && candidateZoom <= 1.03 ? 1 : candidateZoom;
    setArtworkCrop(nextZoom, cur.panX, cur.panY || 0, true);
    scheduleArtworkGestureUndoCommit();
  }

  function getImageDimensionsText(img) {
    if (!img) return "";
    const a = img.analysis || {};
    if (a.dimensionsText) return String(a.dimensionsText).trim();
    if (a.width && a.height) return `(${a.width}x${a.height})`;
    const match = String(a.vibeSummary || "").match(/\(\d+x\d+\)/);
    return match ? match[0] : "";
  }

  function getImageEditableDescription(img) {
    if (!img) return "";
    const a = img.analysis || {};
    if (typeof a.description === "string" && a.description.trim()) return a.description.trim();
    const raw = String(a.vibeSummary || "").replace(/\s*\(\d+x\d+\)\s*$/, "").trim();
    return raw;
  }

  function resizeArtworkModalDescInput() {
    const descInputEl = el("artworkModalDescInput");
    if (!descInputEl || !descInputEl.style) return;
    descInputEl.style.height = "auto";
    const sh = Number(descInputEl.scrollHeight || 0);
    descInputEl.style.height = `${Math.max(28, sh)}px`;
  }

  function renderArtworkModalMeta() {
    const p = state.project;
    const img = p?.imageReference;
    if (!img) return;

    const songTitle = String((p.brief && p.brief.title) || "").trim();
    const modalTitleEl = el("artworkModalTitle");
    const modalTitleInput = el("artworkModalTitleInput");
    const titleRowEl = el("artworkModalTitleRow");
    const editingTitle = state.artworkModalEditingField === "title";

    if (titleRowEl) {
      titleRowEl.classList.toggle("hidden", !songTitle && !editingTitle);
    }
    if (modalTitleEl) {
      if (editingTitle) {
        modalTitleEl.classList.add("hidden");
      } else if (songTitle) {
        modalTitleEl.textContent = songTitle;
        modalTitleEl.classList.remove("hidden");
      } else {
        modalTitleEl.textContent = "";
        modalTitleEl.classList.add("hidden");
      }
    }
    if (modalTitleInput) {
      modalTitleInput.classList.toggle("hidden", !editingTitle);
      if (editingTitle && modalTitleInput.value !== songTitle) {
        modalTitleInput.value = songTitle;
      }
    }

    const modalFileEl = el("artworkModalFilename");
    if (modalFileEl) {
      modalFileEl.textContent = img.displayName || "";
      modalFileEl.classList.toggle("hidden", !img.displayName);
    }

    const descText = getImageEditableDescription(img);
    const dimsText = getImageDimensionsText(img);
    const editingDesc = state.artworkModalEditingField === "description";
    const descBtnEl = el("artworkModalDescText");
    const descInputEl = el("artworkModalDescInput");
    const dimsEl = el("artworkModalDims");

    if (descBtnEl) {
      descBtnEl.textContent = descText || "Click to describe artwork";
      descBtnEl.classList.toggle("hidden", editingDesc);
    }
    if (descInputEl) {
      descInputEl.classList.toggle("hidden", !editingDesc);
      if (editingDesc) {
        if (descInputEl.value !== descText) descInputEl.value = descText;
        resizeArtworkModalDescInput();
      }
    }
    if (dimsEl) {
      dimsEl.textContent = dimsText ? ` ${dimsText}` : "";
      dimsEl.classList.toggle("hidden", !dimsText);
    }

    const topMetaEl = el("artworkModalTopMeta");
    const metaListEl = el("artworkModalMetaList");
    const fileRowEl = el("artworkModalFilenameRow");
    const descRowEl = el("artworkModalDescRow");
    if (metaListEl && titleRowEl && fileRowEl && descRowEl) {
      const layout = restoreArtworkModalLayoutForProject(p);
      const rowMap = {
        title: titleRowEl,
        filename: fileRowEl,
        description: descRowEl,
      };
      if (topMetaEl) topMetaEl.innerHTML = "";
      metaListEl.innerHTML = "";
      for (const key of layout.above) {
        if (rowMap[key] && topMetaEl) topMetaEl.appendChild(rowMap[key]);
      }
      for (const key of layout.below) {
        if (rowMap[key]) metaListEl.appendChild(rowMap[key]);
      }
      if (topMetaEl) {
        const hasVisibleAbove = layout.above.some(
          (k) => k !== "title" || editingTitle || Boolean(songTitle)
        );
        topMetaEl.classList.toggle("hidden", !hasVisibleAbove);
      }
    }
  }

  function renderImageReference() {
    const p = state.project;
    if (!p) return;
    const img = p.imageReference;
    const uploadLabel = el("imgUploadLabel");
    const stage = el("artworkThumbStage");
    const btn = el("artworkThumbBtn");
    const thumb = el("artworkThumbImg");
    const status = el("imgStatus");
    const vibeEl = el("imgVibeText");
    const removeBtn = el("btnRemoveImg");
    const isReady = Boolean(img && img.status === "ready");

    if (uploadLabel) {
      uploadLabel.classList.toggle("hidden", isReady);
    }
    if (stage) {
      stage.classList.toggle("hidden", !isReady);
    }

    if (isReady) {
      restoreArtworkCropForProject(p);
      restoreArtworkMetaOrderForProject(p);
      const src = `/api/projects/${p.id}/image?t=${encodeURIComponent(img.sha256 || img.id || "1")}`;
      if (!thumb.src.endsWith(src)) {
        thumb.src = src;
      }
      btn.classList.remove("hidden");
      removeBtn.classList.remove("hidden");
      if (status) {
        status.textContent = "";
        status.classList.add("hidden");
      }
      const vibeSummary = (img.analysis && img.analysis.vibeSummary) || "Analyzed artwork vibe active.";
      if (vibeEl) {
        vibeEl.textContent = vibeSummary;
        vibeEl.classList.add("hidden");
      }
      applyArtworkCropTransform();
      if (el("artworkModal") && !el("artworkModal").classList.contains("hidden")) {
        renderArtworkModalMeta();
      }
    } else {
      state.artworkCrop = { zoom: 1, panX: 0, panY: 0 };
      state.artworkModalEditingField = null;
      thumb.removeAttribute("src");
      btn.classList.add("hidden");
      removeBtn.classList.toggle("hidden", !img);
      if (vibeEl) vibeEl.classList.add("hidden");
      if (status) {
        status.classList.remove("hidden");
        status.textContent = img ? `Artwork status: ${img.status}` : "No image uploaded.";
      }
      applyArtworkCropTransform();
      closeArtworkModal();
    }
  }

  function openArtworkModal() {
    const p = state.project;
    const img = p?.imageReference;
    if (!img || img.status !== "ready") return;
    state.artworkModalEditingField = null;
    const src = `/api/projects/${p.id}/image?t=${encodeURIComponent(img.sha256 || img.id || "1")}`;
    el("artworkFullImg").src = src;
    renderArtworkModalMeta();
    applyArtworkCropTransform();
    el("artworkModal").classList.remove("hidden");
  }

  function closeArtworkModal() {
    state.artworkModalEditingField = null;
    if (state.artworkHoverTarget === "full") state.artworkHoverTarget = null;
    const modal = el("artworkModal");
    if (modal) modal.classList.add("hidden");
  }

  async function analyzeImageReferenceFile(file) {
    if (typeof Image === "undefined" || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
      return null;
    }
    return new Promise((resolve) => {
      const url = URL.createObjectURL(file);
      const image = new Image();
      image.onload = () => {
        try {
          const width = image.naturalWidth || image.width || 0;
          const height = image.naturalHeight || image.height || 0;
          const size = 64;
          const canvas = document.createElement("canvas");
          canvas.width = size;
          canvas.height = size;
          const ctx = canvas.getContext("2d");
          if (!ctx) {
            URL.revokeObjectURL(url);
            resolve(null);
            return;
          }
          ctx.drawImage(image, 0, 0, size, size);
          const pixels = ctx.getImageData(0, 0, size, size).data;
          const total = size * size;
          let sumR = 0, sumG = 0, sumB = 0, sumLuma = 0, sumSat = 0;
          const lumas = [];
          const grid = Array.from({ length: 9 }, () => ({ n: 0, r: 0, g: 0, b: 0, l: 0, s: 0 }));
          for (let y = 0; y < size; y++) {
            const gy = Math.min(2, Math.floor((y * 3) / size));
            for (let x = 0; x < size; x++) {
              const gx = Math.min(2, Math.floor((x * 3) / size));
              const idx = (y * size + x) * 4;
              const r = pixels[idx], g = pixels[idx + 1], b = pixels[idx + 2];
              sumR += r; sumG += g; sumB += b;
              const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
              sumLuma += luma;
              lumas.push(luma);
              const mx = Math.max(r, g, b);
              const mn = Math.min(r, g, b);
              const sat = mx === 0 ? 0 : (mx - mn) / mx;
              sumSat += sat;
              const cell = grid[gy * 3 + gx];
              cell.n += 1; cell.r += r; cell.g += g; cell.b += b; cell.l += luma; cell.s += sat;
            }
          }
          const avgR = sumR / total;
          const avgG = sumG / total;
          const avgB = sumB / total;
          const avgLuma = sumLuma / total;
          const avgSat = sumSat / total;
          let varLuma = 0;
          for (const l of lumas) varLuma += (l - avgLuma) * (l - avgLuma);
          const stdLuma = Math.sqrt(varLuma / total);

          const describeCell = (r, g, b, l, s) => {
            const light = l < 58 ? "deep shadow" : l < 110 ? "dim moody light" : l > 185 ? "bright glow" : "balanced light";
            let hue = "neutral tones";
            if (s < 0.14) hue = "monochrome tones";
            else if (r > b + 28 && r >= g) hue = g > 110 ? "warm amber & gold" : "crimson & warm red";
            else if (b > r + 24 && b >= g) hue = "cool blue & cyan";
            else if (r > g + 20 && b > g + 20) hue = "violet & magenta";
            else if (g >= r && g >= b) hue = "emerald & forest green";
            return `${light}, ${hue}`;
          };

          const regionKeys = [
            "top-left", "top-center", "top-right",
            "middle-left", "center", "middle-right",
            "bottom-left", "bottom-center", "bottom-right",
          ];
          const regionNotes = {};
          regionKeys.forEach((k, i) => {
            const c = grid[i];
            if (c.n > 0) regionNotes[k] = describeCell(c.r / c.n, c.g / c.n, c.b / c.n, c.l / c.n, c.s / c.n);
          });

          let brightnessLabel = "twilight / balanced lighting";
          if (avgLuma < 58) brightnessLabel = "dark / nocturnal shadow";
          else if (avgLuma < 105) brightnessLabel = "moody / dim atmosphere";
          else if (avgLuma > 185) brightnessLabel = "bright / sunlit clarity";

          let paletteLabel = "neutral balanced tones";
          if (avgSat < 0.14) paletteLabel = "monochrome / muted grayscale";
          else if (avgR > avgB + 28 && avgR >= avgG) paletteLabel = avgG > 110 ? "warm amber & golden glow" : "fiery crimson & warm red";
          else if (avgB > avgR + 24 && avgB >= avgG) paletteLabel = "cool midnight blue & cyan";
          else if (avgR > avgG + 20 && avgB > avgG + 20) paletteLabel = "neon violet & magenta dusk";
          else if (avgG >= avgR && avgG >= avgB) paletteLabel = "earthy forest & emerald";

          let contrastLabel = "soft hazy texture";
          if (stdLuma > 68) contrastLabel = "high-contrast dramatic";
          else if (avgSat > 0.45) contrastLabel = "vivid saturated mood";

          const dimensionsText = width && height ? `(${width}x${height})` : "";
          const description = `${brightnessLabel} · ${paletteLabel} · ${contrastLabel}`;
          const vibeSummary = `${description}${dimensionsText ? ` ${dimensionsText}` : ""}`;
          URL.revokeObjectURL(url);
          resolve({
            width,
            height,
            dimensionsText,
            description,
            regionNotes,
            brightnessLabel,
            paletteLabel,
            contrastLabel,
            vibeSummary,
          });
        } catch {
          URL.revokeObjectURL(url);
          resolve(null);
        }
      };
      image.onerror = () => {
        URL.revokeObjectURL(url);
        resolve(null);
      };
      image.src = url;
    });
  }

  function radix2FftMag(re, im) {
    const n = re.length;
    let j = 0;
    for (let i = 0; i < n; i++) {
      if (i < j) {
        [re[i], re[j]] = [re[j], re[i]];
        [im[i], im[j]] = [im[j], im[i]];
      }
      let m = n >> 1;
      while (m >= 1 && j >= m) {
        j -= m;
        m >>= 1;
      }
      j += m;
    }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1;
      const step = (-2 * Math.PI) / size;
      for (let i = 0; i < n; i += size) {
        for (let k = 0; k < half; k++) {
          const angle = k * step;
          const wr = Math.cos(angle);
          const wi = Math.sin(angle);
          const idx = i + k + half;
          const tr = wr * re[idx] - wi * im[idx];
          const ti = wr * im[idx] + wi * re[idx];
          re[idx] = re[i + k] - tr;
          im[idx] = im[i + k] - ti;
          re[i + k] += tr;
          im[i + k] += ti;
        }
      }
    }
    const mag = new Float32Array(n >> 1);
    for (let i = 0; i < mag.length; i++) {
      mag[i] = Math.hypot(re[i], im[i]);
    }
    return mag;
  }

  const KEY_NAMES_MAJ = ["C maj", "C# maj", "D maj", "Eb maj", "E maj", "F maj", "F# maj", "G maj", "Ab maj", "A maj", "Bb maj", "B maj"];
  const KEY_NAMES_MIN = ["Cm", "C#m", "Dm", "Ebm", "Em", "Fm", "F#m", "Gm", "G#m", "Am", "Bbm", "Bm"];
  const KS_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  const KS_MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

  function pearsonCorr(a, b) {
    let ma = 0, mb = 0;
    for (let i = 0; i < 12; i++) { ma += a[i]; mb += b[i]; }
    ma /= 12; mb /= 12;
    let num = 0, da = 0, db = 0;
    for (let i = 0; i < 12; i++) {
      const xa = a[i] - ma;
      const xb = b[i] - mb;
      num += xa * xb;
      da += xa * xa;
      db += xb * xb;
    }
    const den = Math.sqrt(da * db);
    return den > 1e-12 ? num / den : 0;
  }

  function detectKeyJs(mono, sr) {
    if (mono.length < 2048 || sr <= 0) return "";
    const ds = Math.max(1, Math.round(sr / 22050));
    const workLen = Math.floor(mono.length / ds);
    const workSr = sr / ds;
    let fftSize = 4096;
    if (workLen < fftSize) fftSize = workLen >= 2048 ? 2048 : 1024;
    if (workLen < fftSize) return "";

    const binHz = workSr / fftSize;
    const minBin = Math.max(1, Math.floor(55 / binHz));
    const maxBin = Math.min((fftSize >> 1) - 1, Math.ceil(2200 / binHz));
    if (maxBin <= minBin) return "";

    const re = new Float32Array(fftSize);
    const im = new Float32Array(fftSize);
    const hann = new Float32Array(fftSize);
    for (let k = 0; k < fftSize; k++) {
      hann[k] = 0.5 * (1 - Math.cos((2 * Math.PI * k) / (fftSize - 1)));
    }

    const binPc = [];
    const binW = [];
    const binIdx = [];
    for (let b = minBin; b <= maxBin; b++) {
      const hz = b * binHz;
      const midi = 69 + 12 * Math.log2(hz / 440);
      const rounded = Math.round(midi);
      const pc = ((rounded % 12) + 12) % 12;
      const w = Math.max(0, 1 - Math.abs(midi - rounded) * 1.4);
      if (w > 0) {
        binIdx.push(b);
        binPc.push(pc);
        binW.push(w);
      }
    }

    const maxFrames = 32;
    const step = Math.max(fftSize >> 1, Math.floor((workLen - fftSize) / maxFrames));
    const chroma = new Float64Array(12);
    let used = 0;
    for (let pos = 0; pos + fftSize <= workLen && used < maxFrames; pos += step) {
      let frameE = 0;
      for (let k = 0; k < fftSize; k++) {
        const s = mono[(pos + k) * ds];
        frameE += s * s;
        re[k] = s * hann[k];
        im[k] = 0;
      }
      if (frameE / fftSize < 1e-7) continue;
      const mag = radix2FftMag(re, im);
      for (let i = 0; i < binIdx.length; i++) {
        chroma[binPc[i]] += mag[binIdx[i]] * binW[i];
      }
      used++;
    }

    let tot = 0;
    for (let i = 0; i < 12; i++) tot += chroma[i];
    if (tot <= 1e-9) return "";
    const chromaNorm = Array.from(chroma, (c) => c / tot);

    let bestScore = -2;
    let bestKey = "";
    for (let tonic = 0; tonic < 12; tonic++) {
      const rot = [];
      for (let i = 0; i < 12; i++) rot.push(chromaNorm[(tonic + i) % 12]);
      const sMaj = pearsonCorr(rot, KS_MAJOR);
      if (sMaj > bestScore) { bestScore = sMaj; bestKey = KEY_NAMES_MAJ[tonic]; }
      const sMin = pearsonCorr(rot, KS_MINOR);
      if (sMin > bestScore) { bestScore = sMin; bestKey = KEY_NAMES_MIN[tonic]; }
    }
    return bestScore >= 0.25 ? bestKey : "";
  }

  function detectBpmJs(mono, sr) {
    if (mono.length < sr || sr <= 0) return null;
    const hop = Math.max(128, Math.round(sr * 0.01));
    const envRate = sr / hop;
    const alpha = Math.min(0.9, (2 * Math.PI * 240) / (sr + 2 * Math.PI * 240));
    const betaEnv = Math.min(0.9, (2 * Math.PI * 22) / (sr + 2 * Math.PI * 22));
    const limit = Math.min(mono.length, Math.round(sr * 60));
    const lowLog = [];
    const fullLog = [];
    let lp = 0;
    let eLow = 0;
    let eFull = 0;
    for (let i = 0; i < limit; i++) {
      const v = mono[i];
      lp += alpha * (v - lp);
      eLow += betaEnv * (lp * lp - eLow);
      eFull += betaEnv * (v * v - eFull);
      if ((i + 1) % hop === 0) {
        lowLog.push(Math.log1p(120 * Math.sqrt(Math.max(0, eLow))));
        fullLog.push(Math.log1p(120 * Math.sqrt(Math.max(0, eFull))));
      }
    }
    const nFrames = fullLog.length;
    if (nFrames < 120) return null;

    const odf = new Float64Array(nFrames);
    for (let t = 1; t < nFrames; t++) {
      const dl = Math.max(0, lowLog[t] - lowLog[t - 1]);
      const df = Math.max(0, fullLog[t] - fullLog[t - 1]);
      odf[t] = 1.6 * dl + df;
    }

    const win = 10;
    const centered = new Float64Array(nFrames);
    for (let t = 0; t < nFrames; t++) {
      const lo = Math.max(0, t - win);
      const hi = Math.min(nFrames, t + win + 1);
      let m = 0;
      for (let k = lo; k < hi; k++) m += odf[k];
      centered[t] = Math.max(0, odf[t] - m / (hi - lo));
    }

    const minLag = Math.max(4, Math.round((envRate * 60) / 210));
    const maxLag = Math.min(nFrames >> 1, Math.round((envRate * 60) / 35));
    if (maxLag <= minLag) return null;

    const acf = new Float64Array(maxLag + 2);
    let meanAcf = 0;
    let lagCount = 0;
    for (let lag = minLag; lag <= maxLag; lag++) {
      let s = 0;
      const limitI = nFrames - lag;
      for (let i = 0; i < limitI; i++) s += centered[i] * centered[i + lag];
      const val = s / Math.max(1, limitI);
      acf[lag] = val;
      meanAcf += val;
      lagCount++;
    }
    meanAcf /= Math.max(1, lagCount);

    const acfInterp = (lagF) => {
      if (lagF < minLag || lagF >= maxLag) return 0;
      const i0 = Math.floor(lagF);
      const frac = lagF - i0;
      return acf[i0] * (1 - frac) + acf[i0 + 1] * frac;
    };

    let bestBpm = 0;
    let bestScore = 0;
    for (let stepIdx = 60 * 2; stepIdx <= 175 * 2; stepIdx++) {
      const bpm = stepIdx / 2;
      const lag = (envRate * 60) / bpm;
      const c1 = acfInterp(lag);
      const c2 = acfInterp(lag * 2);
      const c3 = acfInterp(lag * 3);
      const prior = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 108) / 0.62, 2));
      const score = (c1 + 0.5 * c2 + 0.25 * c3) * (0.85 + 0.15 * prior);
      if (score > bestScore) {
        bestScore = score;
        bestBpm = bpm;
      }
    }

    const directBest = acfInterp((envRate * 60) / Math.max(1, bestBpm));
    if (bestBpm <= 0 || directBest < Math.max(1e-7, meanAcf * 1.35)) return null;

    if (bestBpm < 82 && bestBpm * 2 <= 175) {
      if (acfInterp((envRate * 60) / (bestBpm * 2)) > 0.72 * directBest) bestBpm *= 2;
    } else if (bestBpm > 142) {
      if (acfInterp((envRate * 60) / (bestBpm * 0.5)) > 1.12 * directBest) bestBpm *= 0.5;
    }
    return Math.round(bestBpm);
  }

  async function analyzeAudioReferenceFile(file) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    let ctx = null;
    try {
      const buf = await file.arrayBuffer();
      ctx = new AudioCtx();
      const decoded = await ctx.decodeAudioData(buf);
      const sr = decoded.sampleRate || 44100;
      const channels = decoded.numberOfChannels || 1;
      const totalSamples = decoded.length;
      const durationSeconds = Number((decoded.duration || 0).toFixed(2));
      if (totalSamples < 1024) return null;

      // Mix down evenly into Float32 mono buffer for acoustic feature extraction
      const c0 = decoded.getChannelData(0);
      const c1 = channels > 1 ? decoded.getChannelData(1) : null;
      const mono = new Float32Array(totalSamples);
      let sumSq = 0;
      let peak = 0;
      for (let i = 0; i < totalSamples; i++) {
        const v = c1 ? (c0[i] + c1[i]) * 0.5 : c0[i];
        mono[i] = v;
        sumSq += v * v;
        const av = Math.abs(v);
        if (av > peak) peak = av;
      }
      const rms = Math.sqrt(sumSq / totalSamples);
      const crest = peak / Math.max(rms, 1e-6);

      // Multi-band FFT spectral balance across 24 evenly spaced frames
      const fftSize = 1024;
      const frames = 24;
      const step = Math.max(fftSize, Math.floor((totalSamples - fftSize) / frames));
      let lowE = 0;
      let midE = 0;
      let highE = 0;
      const re = new Float32Array(fftSize);
      const im = new Float32Array(fftSize);
      const binHz = sr / fftSize;

      for (let f = 0; f < frames && f * step + fftSize <= totalSamples; f++) {
        const offset = f * step;
        for (let k = 0; k < fftSize; k++) {
          const hann = 0.5 * (1 - Math.cos((2 * Math.PI * k) / (fftSize - 1)));
          re[k] = mono[offset + k] * hann;
          im[k] = 0;
        }
        const mag = radix2FftMag(re, im);
        for (let b = 1; b < mag.length; b++) {
          const hz = b * binHz;
          const pwr = mag[b] * mag[b];
          if (hz < 250) lowE += pwr;
          else if (hz < 2500) midE += pwr;
          else highE += pwr;
        }
      }

      const totE = lowE + midE + highE || 1;
      const lowRatio = lowE / totE;
      const highRatio = highE / totE;

      const bestBpm = detectBpmJs(mono, sr);
      const bestKey = detectKeyJs(mono, sr);

      // Estimate envelope modulation depth for speech/vocal cadence vs steady noise vs instrumentation
      const envHop = Math.max(1, Math.floor(sr * 0.02));
      let envSum = 0;
      let envCount = 0;
      const envArr = [];
      for (let pos = 0; pos < totalSamples; pos += envHop) {
        const endP = Math.min(totalSamples, pos + envHop);
        let sq = 0;
        for (let k = pos; k < endP; k++) sq += mono[k] * mono[k];
        const eVal = Math.sqrt(sq / Math.max(1, endP - pos));
        envArr.push(eVal);
        envSum += eVal;
        envCount++;
      }
      const envMean = envSum / Math.max(1, envCount);
      let envVar = 0;
      for (let i = 0; i < envArr.length; i++) {
        const d = envArr[i] - envMean;
        envVar += d * d;
      }
      const modDepth = Math.sqrt(envVar / Math.max(1, envCount)) / Math.max(envMean, 1e-6);
      const midRatio = midE / totE;

      let energyLabel = "balanced mid-energy";
      if (rms < 0.045) energyLabel = "intimate / soft dynamics";
      else if (rms >= 0.14) energyLabel = "punchy / high-energy";
      if (crest > 6.8 && rms >= 0.03) energyLabel += " (dynamic build)";

      let toneLabel = "midrange chord/vocal-forward";
      if (lowRatio > 0.55 && highRatio < 0.08) toneLabel = "deep / bass-heavy warm";
      else if (lowRatio > 0.45) toneLabel = "warm / low-mid rich";
      else if (highRatio > 0.22) toneLabel = "bright / crisp top-end";

      let paceLabel = "steady groove";
      if (modDepth > 0.75 && midRatio > 0.48 && bestBpm === null) {
        paceLabel = "speech / vocal cadence";
      } else if (modDepth < 0.18 && highRatio > 0.35 && !bestKey) {
        paceLabel = "broadband / ambient texture";
      } else if (bestBpm !== null) {
        if (bestBpm < 84) paceLabel = "slow / atmospheric";
        else if (bestBpm <= 116) paceLabel = "mid-tempo groove";
        else paceLabel = "driving / upbeat pulse";
      }

      const parts = [];
      if (bestBpm !== null) parts.push(`${bestBpm} BPM`);
      if (bestKey) parts.push(bestKey);
      parts.push(paceLabel, toneLabel, energyLabel);
      const vibeSummary = `${parts.join(" · ")} (${durationSeconds.toFixed(1)}s ${channels > 1 ? "stereo" : "mono"})`;

      return {
        durationSeconds,
        channels,
        sampleRate: sr,
        energyLabel,
        toneLabel,
        paceLabel,
        estimatedBpm: bestBpm,
        estimatedKey: bestKey,
        vibeSummary,
      };
    } catch {
      return null;
    } finally {
      if (ctx && typeof ctx.close === "function") {
        ctx.close().catch(() => {});
      }
    }
  }

  function updateLoopButton() {
    const audio = el("audioPlayer");
    if (audio) {
      applyBitTransparentAudioProps(audio);
      audio.loop = state.loopEnabled;
    }
    const btn = el("btnToggleLoop");
    btn.setAttribute("aria-pressed", state.loopEnabled ? "true" : "false");
    btn.classList.toggle("btn-player-gray", state.loopEnabled);
    btn.classList.toggle("btn-secondary", !state.loopEnabled);
    btn.textContent = state.loopEnabled ? "Loop On" : "Loop Off";
  }

  function selectionTouchesLocked(textSlice, explicitLocked = null) {
    const activeSheet = getActiveSheet();
    const locked = explicitLocked || (activeSheet ? activeSheet.lockedLines : state.project?.lockedLines) || [];
    if (!locked.length) return null;
    const selectedLines = textSlice.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    for (const ln of selectedLines) {
      if (locked.includes(ln)) return ln;
    }
    return null;
  }

  function clampMagicCirclePos(left, top) {
    const vw = Number(window.innerWidth) || 1280;
    const vh = Number(window.innerHeight) || 720;
    return {
      left: Math.round(Math.max(8, Math.min(Math.max(8, vw - 52), left))),
      top: Math.round(Math.max(8, Math.min(Math.max(8, vh - 52), top))),
    };
  }

  function applyMagicCirclePos(pos) {
    const fab = el("floatingMagicDockBtn");
    if (!fab || !pos) return;
    const clamped = clampMagicCirclePos(pos.left, pos.top);
    state.magicCirclePos = clamped;
    fab.style.left = `${clamped.left}px`;
    fab.style.top = `${clamped.top}px`;
  }

  function minimizeDockToMagicCircle() {
    const dock = el("cowriterDock");
    const fab = el("floatingMagicDockBtn");
    if (!dock || !fab) return;
    if (state.magicCirclePos) {
      applyMagicCirclePos(state.magicCirclePos);
    } else {
      const rect = typeof dock.getBoundingClientRect === "function" ? dock.getBoundingClientRect() : null;
      const vw = Number(window.innerWidth) || 1280;
      const vh = Number(window.innerHeight) || 720;
      const initLeft =
        rect && rect.width > 0 ? rect.left + rect.width / 2 - 22 : vw / 2 - 22;
      const initTop =
        rect && rect.height > 0 ? rect.bottom - 52 : vh - 106;
      applyMagicCirclePos({ left: initLeft, top: initTop });
    }
    closeDropdown();
    dock.classList.add("hidden");
    fab.classList.remove("hidden");
    state.dockMinimized = true;
  }

  function restoreDockFromMagicCircle() {
    const dock = el("cowriterDock");
    const fab = el("floatingMagicDockBtn");
    state.dockMinimized = false;
    if (fab) fab.classList.add("hidden");
    if (dock) dock.classList.remove("hidden");
    if (typeof state.syncDockScrollbar === "function") {
      state.syncDockScrollbar();
    }
  }

  function openDropdown() {
    if (state.dockMinimized) restoreDockFromMagicCircle();
    el("cowriterDropdown")?.classList.remove("hidden");
    el("btnToggleCowriterDropdown")?.setAttribute("aria-expanded", "true");
  }

  function closeDropdown() {
    el("cowriterDropdown")?.classList.add("hidden");
    el("btnToggleCowriterDropdown")?.setAttribute("aria-expanded", "false");
    state.editingCustomButtonId = null;
    state.editingButtonTarget = null;
    const submitBtn = el("btnAddCustomAiButton");
    if (submitBtn) submitBtn.textContent = "+ Add Button";
    const errEl = el("customButtonsError");
    if (errEl) errEl.classList.add("hidden");
  }

  function hideAiButtonHoldMenu() {
    state.aiBtnHoldMenu = null;
    el("aiButtonHoldMenu")?.classList.add("hidden");
  }

  function getHeldAiButtonRecord(kind, id) {
    if (kind === "default") {
      const item = state.defaultAiButtons?.[id];
      return item && !item.deleted ? item : null;
    }
    return (state.customButtons || []).find((b) => b.id === id) || null;
  }

  function showAiButtonHoldMenuFor(targetEl, kind, id) {
    const menuEl = el("aiButtonHoldMenu");
    const rec = getHeldAiButtonRecord(kind, id);
    if (!menuEl || !rec) return;
    state.aiBtnHoldMenu = { kind, id };
    const rect =
      targetEl && typeof targetEl.getBoundingClientRect === "function"
        ? targetEl.getBoundingClientRect()
        : { left: 24, top: 200 };
    const vw = Number(window.innerWidth) || 1280;
    const menuLeft = Math.max(8, Math.min(vw - 240, Number(rect.left) || 24));
    const menuTop = Math.max(46, (Number(rect.top) || 200) - 6);
    menuEl.style.left = `${menuLeft}px`;
    menuEl.style.top = `${menuTop}px`;

    const resetBtn = el("btnAiHoldReset");
    const undoBtn = el("btnAiHoldUndo");
    const canReset = Boolean(rec.edited);
    const canUndo = Array.isArray(rec.history) && rec.history.length > 0;
    if (resetBtn) resetBtn.classList.toggle("hidden", !canReset);
    if (undoBtn) undoBtn.disabled = !canUndo;

    menuEl.classList.remove("hidden");
  }

  function attachAiButtonHoldHandlers(btnEl, getTargetInfo) {
    if (!btnEl || typeof btnEl.addEventListener !== "function") return;
    let holdTimer = null;
    let origin = null;

    const clearTimer = () => {
      if (holdTimer !== null) {
        clearTimeout(holdTimer);
        holdTimer = null;
      }
      origin = null;
    };

    btnEl.addEventListener("mousedown", (e) => {
      if (e && typeof e.button === "number" && e.button !== 0) return;
      clearTimer();
      state.aiBtnHoldTriggered = false;
      origin = { x: Number(e?.clientX || 0), y: Number(e?.clientY || 0) };
      const info = typeof getTargetInfo === "function" ? getTargetInfo() : null;
      if (!info) return;
      holdTimer = setTimeout(() => {
        holdTimer = null;
        origin = null;
        state.aiBtnHoldTriggered = true;
        showAiButtonHoldMenuFor(btnEl, info.kind, info.id);
      }, 420);
    });
    btnEl.addEventListener("mousemove", (e) => {
      if (!origin || holdTimer === null) return;
      const dx = Number(e?.clientX || 0) - origin.x;
      const dy = Number(e?.clientY || 0) - origin.y;
      if (Math.hypot(dx, dy) > 8) {
        clearTimer();
      }
    });
    btnEl.addEventListener("mouseup", clearTimer);
    btnEl.addEventListener("mouseleave", clearTimer);
  }

  function openAiButtonEditor(target) {
    if (!target || !target.id) return;
    hideAiButtonHoldMenu();
    state.editingButtonTarget = { kind: target.kind, id: target.id };
    state.editingCustomButtonId = target.kind === "custom" ? target.id : null;
    const labelEl = el("inputCustomBtnLabel");
    const instrEl = el("inputCustomBtnInstruction");
    const submitBtn = el("btnAddCustomAiButton");
    const manageList = el("customButtonsManageList");
    const errEl = el("customButtonsError");
    if (labelEl) labelEl.value = target.label || "";
    if (instrEl) {
      instrEl.value = target.instruction || "";
      if (instrEl.style) {
        instrEl.style.height = "auto";
        const h = Number(instrEl.scrollHeight || 0);
        if (h > 0) instrEl.style.height = `${Math.max(54, h)}px`;
      }
    }
    if (submitBtn) submitBtn.textContent = "OK";
    if (manageList) manageList.classList.add("hidden");
    if (errEl) errEl.classList.add("hidden");
    openDropdown();
  }

  function openCustomButtonEditor(btnData) {
    if (!btnData || !btnData.id) return;
    openAiButtonEditor({
      kind: "custom",
      id: btnData.id,
      label: btnData.label || "",
      instruction: btnData.instruction || "",
    });
  }

  async function handleResetHeldAiButton() {
    const target = state.aiBtnHoldMenu;
    if (!target) return;
    const preSnap = snapshotEditor();
    if (target.kind === "default") {
      const item = state.defaultAiButtons?.[target.id];
      if (!item) return;
      const snapshot = {
        label: item.label,
        instruction: item.instruction,
        edited: Boolean(item.edited),
      };
      item.history = [...(item.history || []), snapshot].slice(-40);
      item.label = item.defaultLabel;
      item.instruction = item.defaultInstruction;
      item.edited = false;
      saveDefaultAiButtonsState();
      syncDefaultAiButtonChipDom();
      pushCapturedUndo(preSnap);
    } else {
      const item = (state.customButtons || []).find((b) => b.id === target.id);
      if (!item) return;
      const snapshot = {
        label: item.label,
        instruction: item.instruction,
        edited: Boolean(item.edited),
      };
      const nextHistory = [...(item.history || []), snapshot].slice(-40);
      const resetLabel = item.initialLabel || item.label;
      const resetInstr =
        typeof item.initialInstruction === "string" ? item.initialInstruction : item.instruction || "";
      try {
        const resp = await apiJson(`/api/custom-buttons/${target.id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            label: resetLabel,
            instruction: resetInstr,
            initialLabel: resetLabel,
            initialInstruction: resetInstr,
            edited: false,
            history: nextHistory,
          }),
        });
        if (Array.isArray(resp.buttons)) {
          state.customButtons = resp.buttons.map(normalizeCustomButtonEntry).filter(Boolean);
        } else {
          item.label = resetLabel;
          item.instruction = resetInstr;
          item.edited = false;
          item.history = nextHistory;
        }
      } catch {
        item.label = resetLabel;
        item.instruction = resetInstr;
        item.edited = false;
        item.history = nextHistory;
      }
      renderCustomButtons();
      pushCapturedUndo(preSnap);
    }
    hideAiButtonHoldMenu();
  }

  async function handleDeleteHeldAiButton() {
    const target = state.aiBtnHoldMenu;
    if (!target) return;
    const preSnap = snapshotEditor();
    if (target.kind === "default") {
      const item = state.defaultAiButtons?.[target.id];
      if (item) {
        item.deleted = true;
        saveDefaultAiButtonsState();
        syncDefaultAiButtonChipDom();
        pushCapturedUndo(preSnap);
      }
    } else {
      try {
        const resp = await apiJson(`/api/custom-buttons/${target.id}`, { method: "DELETE" });
        state.customButtons = Array.isArray(resp.buttons)
          ? resp.buttons.map(normalizeCustomButtonEntry).filter(Boolean)
          : (state.customButtons || []).filter((b) => b.id !== target.id);
      } catch {
        state.customButtons = (state.customButtons || []).filter((b) => b.id !== target.id);
      }
      renderCustomButtons();
      pushCapturedUndo(preSnap);
    }
    if (
      state.editingButtonTarget &&
      state.editingButtonTarget.kind === target.kind &&
      state.editingButtonTarget.id === target.id
    ) {
      closeDropdown();
    }
    hideAiButtonHoldMenu();
  }

  async function handleUndoHeldAiButton() {
    const target = state.aiBtnHoldMenu;
    if (!target) return;
    const preSnap = snapshotEditor();
    if (target.kind === "default") {
      const item = state.defaultAiButtons?.[target.id];
      if (!item || !Array.isArray(item.history) || item.history.length === 0) return;
      const snap = item.history[item.history.length - 1];
      item.history = item.history.slice(0, -1);
      item.label = snap.label;
      item.instruction = snap.instruction;
      item.edited = Boolean(snap.edited);
      saveDefaultAiButtonsState();
      syncDefaultAiButtonChipDom();
      pushCapturedUndo(preSnap);
    } else {
      const item = (state.customButtons || []).find((b) => b.id === target.id);
      if (!item || !Array.isArray(item.history) || item.history.length === 0) return;
      const snap = item.history[item.history.length - 1];
      const nextHistory = item.history.slice(0, -1);
      try {
        const resp = await apiJson(`/api/custom-buttons/${target.id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            label: snap.label,
            instruction: snap.instruction,
            initialLabel: item.initialLabel || item.label,
            initialInstruction:
              typeof item.initialInstruction === "string" ? item.initialInstruction : item.instruction || "",
            edited: Boolean(snap.edited),
            history: nextHistory,
          }),
        });
        if (Array.isArray(resp.buttons)) {
          state.customButtons = resp.buttons.map(normalizeCustomButtonEntry).filter(Boolean);
        } else {
          item.label = snap.label;
          item.instruction = snap.instruction;
          item.edited = Boolean(snap.edited);
          item.history = nextHistory;
        }
      } catch {
        item.label = snap.label;
        item.instruction = snap.instruction;
        item.edited = Boolean(snap.edited);
        item.history = nextHistory;
      }
      renderCustomButtons();
      pushCapturedUndo(preSnap);
    }
    hideAiButtonHoldMenu();
  }

  function renderSuggestions() {
    const wrap = el("suggestionsWrap");
    const list = el("suggestionsList");
    if (!wrap || !list) return;
    list.innerHTML = "";
    wrap.classList.add("hidden");
  }

  function getActiveLyricistIds() {
    const p = state.project;
    if (!p) return [];
    if (Array.isArray(p.activeLyricistIds) && p.activeLyricistIds.length > 0) {
      return p.activeLyricistIds.filter(Boolean);
    }
    return p.activeLyricistId ? [p.activeLyricistId] : [];
  }

  function getActiveLyricists() {
    const ids = getActiveLyricistIds();
    return ids
      .map((id) => state.lyricists.find((l) => l.id === id))
      .filter(Boolean);
  }

  function getActiveLyricist() {
    return getActiveLyricists()[0] || null;
  }

  function summarizeLyricistPersonality(lyr) {
    if (!lyr) return "";
    const raw = String(lyr.personality || lyr.styleNotes || lyr.voiceProfile || "")
      .trim()
      .replace(/\s+/g, " ");
    if (!raw) return "Custom lyrics persona";
    return raw.length > 48 ? `${raw.slice(0, 45).trimEnd()}...` : raw;
  }

  async function unapplyLyricistFromContext(lyricistId) {
    if (!state.project) return;
    pushUndo();
    const nextIds = getActiveLyricistIds().filter((id) => id !== lyricistId);
    state.project.activeLyricistIds = nextIds;
    state.project.activeLyricistId = nextIds[0] || null;
    renderLyricistButton();
    renderLyricistModalList();
    await saveCurrentProject(false);
  }

  function renderHeaderLyricistBar() {
    const bar = el("headerLyricistBar");
    if (!bar) return;
    const activeList = getActiveLyricists();
    bar.innerHTML = "";
    if (activeList.length === 0) {
      bar.classList.add("hidden");
      return;
    }
    bar.classList.remove("hidden");

    const lbl = document.createElement("span");
    lbl.className = "header-lyricist-label";
    lbl.textContent = activeList.length > 1 ? "Active Lyricists:" : "Active Lyricist:";
    bar.appendChild(lbl);

    for (const lyr of activeList) {
      const summary = summarizeLyricistPersonality(lyr);
      const fullPersonality = String(lyr.personality || lyr.styleNotes || lyr.voiceProfile || "").trim();
      const chip = document.createElement("span");
      chip.className = "header-lyricist-chip";
      chip.title = fullPersonality ? `${lyr.name}: ${fullPersonality}` : `${lyr.name}`;

      const nameSpan = document.createElement("span");
      nameSpan.className = "header-lyricist-name";
      nameSpan.textContent = lyr.name || "Untitled Lyricist";

      const sepSpan = document.createElement("span");
      sepSpan.className = "meta-text";
      sepSpan.textContent = "·";

      const sumSpan = document.createElement("span");
      sumSpan.className = "header-lyricist-summary";
      sumSpan.textContent = summary;

      const rmBtn = document.createElement("button");
      rmBtn.type = "button";
      rmBtn.className = "header-lyricist-remove";
      rmBtn.textContent = "×";
      rmBtn.title = "Remove from active context (keeps saved in library)";
      rmBtn.setAttribute("aria-label", `Remove ${lyr.name || "Lyricist"} from active context`);
      rmBtn.addEventListener("click", () => unapplyLyricistFromContext(lyr.id));

      chip.append(nameSpan, sepSpan, sumSpan, rmBtn);
      bar.appendChild(chip);
    }
  }

  function renderLyricistButton() {
    renderHeaderLyricistBar();
    const btn = el("btnOpenLyricist");
    if (!btn) return;
    const activeList = getActiveLyricists();
    if (activeList.length === 1) {
      btn.textContent = `+ Lyricist · ${activeList[0].name}`;
      btn.classList.add("active");
      btn.title = `Active Lyricist: ${activeList[0].name}`;
    } else if (activeList.length > 1) {
      const names = activeList.map((l) => l.name).join(", ");
      btn.textContent = `+ Lyricist · ${activeList[0].name} (+${activeList.length - 1})`;
      btn.classList.add("active");
      btn.title = `Active Lyricists (${activeList.length}): ${names}`;
    } else {
      btn.textContent = "+ Lyricist";
      btn.classList.remove("active");
      btn.title = "Save or apply a Lyricist persona";
    }
    if (typeof state.syncDockScrollbar === "function") {
      state.syncDockScrollbar();
    }
  }

  function showLyricistSubView(viewName) {
    const views = {
      list: el("lyricistListView"),
      form: el("lyricistFormView"),
      browse: el("lyricistBrowseView"),
      new_lyrics: el("lyricistNewLyricsView"),
    };
    for (const [k, node] of Object.entries(views)) {
      if (node) node.classList.toggle("hidden", k !== viewName);
    }
    const modal = el("lyricistModal");
    const card = modal && typeof modal.querySelector === "function" ? modal.querySelector(".lyricist-modal-card") : null;
    if (card) {
      card.scrollTop = 0;
      card.classList.toggle("is-browse", viewName === "browse");
      card.classList.toggle("is-subview", viewName !== "list");
    }
  }

  function countNonEmptyLines(text) {
    return String(text || "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean).length;
  }

  function deriveLyricsTitle(text, fallback = "New lyrics") {
    const lines = String(text || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    const firstLyric = lines.find((ln) => !/^\[.+\]$/.test(ln)) || lines[0] || "";
    return firstLyric ? firstLyric.slice(0, 42) : fallback;
  }

  function isImageReferenceCandidate(file) {
    const fname = String(file?.name || "").toLowerCase();
    const ftype = String(file?.type || "").toLowerCase();
    return (
      ftype.startsWith("image/") ||
      /\.(png|jpe?g|webp|gif|bmp|svg|avif|ico|tiff?|heic|heif)$/i.test(fname)
    );
  }

  function applyCreamPillButtonState(btn, isReady) {
    if (!btn) return;
    btn.classList.remove("is-player-gray");
    btn.classList.toggle("is-incomplete", !isReady);
    if (btn.style) {
      btn.style.backgroundColor = isReady ? "#f4f3ef" : "#27272c";
      btn.style.color = isReady ? "#09090b" : "#71717a";
      btn.style.borderColor = "";
      btn.style.colorScheme = isReady ? "only light" : "dark";
      btn.style.forcedColorAdjust = "none";
    }
  }

  function applyPlayerGrayButtonState(btn, isReady) {
    if (!btn) return;
    btn.classList.toggle("is-player-gray", Boolean(isReady));
    btn.classList.toggle("is-incomplete", !isReady);
    if (btn.style) {
      btn.style.backgroundColor = isReady ? "#6e6e70" : "#27272c";
      btn.style.color = isReady ? "#101012" : "#71717a";
      btn.style.borderColor = isReady ? "#6e6e70" : "";
      btn.style.colorScheme = "dark";
      btn.style.forcedColorAdjust = "none";
    }
  }

  function updateAddLyricsOkState() {
    const okBtn = el("btnNewLyricsConfirmOk");
    const txt = String(el("inputNewRefText")?.value || "").trim();
    if (okBtn) okBtn.disabled = !txt;
    const mode = state.editingRefTarget?.mode;
    if (mode === "audio_ref" || mode === "main_instrumental") {
      applyPlayerGrayButtonState(okBtn, Boolean(txt));
    } else {
      applyCreamPillButtonState(okBtn, Boolean(txt));
    }
  }

  function updateBrowseApplyState() {
    const applyBtn = el("btnBrowseConfirmApply");
    const hasSelected = (state.browseCandidates || []).some((c) => Boolean(c.checked));
    applyCreamPillButtonState(applyBtn, hasSelected);
  }

  function updateLyricistFormState() {
    const nameInput = el("inputLyricistName");
    const persInput = el("inputLyricistPersonality");
    const countEl = el("personalityCharCount");
    const refsListEl = el("lyricistRefsList");
    const refsCountEl = el("lyricistRefsCount");
    const submitBtn = el("btnSaveLyricist");

    const persVal = persInput ? String(persInput.value || "") : "";
    if (countEl) {
      countEl.textContent = `${persVal.length.toLocaleString()} ${persVal.length === 1 ? "char" : "chars"}`;
    }

    const refs = state.draftLyricistRefs || [];
    if (refsCountEl) {
      refsCountEl.textContent = `${refs.length} added`;
      refsCountEl.classList.toggle("hidden", refs.length === 0);
    }
    if (refsListEl) {
      refsListEl.innerHTML = "";
      refsListEl.classList.toggle("hidden", refs.length === 0);
      refs.forEach((ref, idx) => {
        const chip = document.createElement("div");
        chip.className = "lyricist-ref-chip";

        const removeBtn = document.createElement("button");
        removeBtn.type = "button";
        removeBtn.className = "lyricist-ref-remove-corner";
        removeBtn.textContent = "×";
        removeBtn.title = "Delete file from Lyricist";
        removeBtn.setAttribute("aria-label", `Delete ${ref.title || "reference lyrics"}`);
        removeBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          state.draftLyricistRefs.splice(idx, 1);
          updateLyricistFormState();
        });
        chip.appendChild(removeBtn);

        if (ref.source === "image" && ref.imageUrl) {
          const thumb = document.createElement("img");
          thumb.className = "lyricist-ref-thumb";
          thumb.src = ref.imageUrl;
          thumb.alt = ref.title || "Reference image";
          chip.appendChild(thumb);
        }

        const meta = document.createElement("div");
        meta.className = "lyricist-ref-chip-meta";

        const titleEl = document.createElement("div");
        titleEl.className = "lyricist-ref-chip-title";
        const lc = ref.lineCount || countNonEmptyLines(ref.text);
        titleEl.textContent =
          ref.source === "image"
            ? `${ref.title || `Image ${idx + 1}`}`
            : `${ref.title || `Reference ${idx + 1}`} (${lc} line${lc === 1 ? "" : "s"})`;

        const previewEl = document.createElement("div");
        previewEl.className = "lyricist-ref-chip-preview";
        const previewStr =
          ref.source === "image"
            ? ref.ocrText || ref.vibeSummary || ref.text || "Image aesthetic"
            : String(ref.text || "").split(/\r?\n/).map((s) => s.trim()).find(Boolean) || "";
        previewEl.textContent = previewStr;

        meta.append(titleEl, previewEl);
        chip.appendChild(meta);

        if (ref.source !== "image") {
          const btnRow = document.createElement("div");
          btnRow.className = "lyricist-card-actions";
          const editBtn = document.createElement("button");
          editBtn.type = "button";
          editBtn.className = "browse-ref-edit-btn";
          editBtn.textContent = "Edit";
          editBtn.addEventListener("click", () => {
            openNewLyricsSubView({ mode: "draft", index: idx }, "form");
          });
          btnRow.appendChild(editBtn);
          chip.appendChild(btnRow);
        }

        refsListEl.appendChild(chip);
      });
    }

    if (submitBtn) {
      const hasName = Boolean((nameInput?.value || "").trim());
      const hasContent = Boolean(persVal.trim()) || refs.length > 0;
      applyCreamPillButtonState(submitBtn, hasName && hasContent);
    }
  }

  async function deleteLibraryReferenceById(refId) {
    const strId = String(refId || "");
    if (!strId) return;
    if (strId.startsWith("libref_") || strId.startsWith("limg_")) {
      try {
        const resp = await apiJson(`/api/lyricist-references/${strId}`, { method: "DELETE" });
        state.savedLyricistRefs = Array.isArray(resp.references)
          ? resp.references
          : state.savedLyricistRefs.filter((r) => r.id !== strId);
      } catch (err) {
        const errEl = el("browseLyricsError");
        if (errEl) {
          errEl.textContent = err.message;
          errEl.classList.remove("hidden");
        }
        return;
      }
    } else {
      state.savedLyricistRefs = (state.savedLyricistRefs || []).filter((r) => r.id !== strId);
    }
    state.browseCandidates = (state.browseCandidates || []).filter((c) => c.id !== strId);
    state.draftLyricistRefs = (state.draftLyricistRefs || []).filter(
      (r) => r.id !== strId && r.libraryId !== strId
    );
    updateLyricistFormState();
    renderBrowseCandidates();
  }

  function renderBrowseCardsInContainer(gridEl, items, includeAddCard) {
    if (!gridEl) return;
    const addCard = includeAddCard ? el("btnAddOrWriteNewLyrics") : null;
    gridEl.innerHTML = "";
    if (addCard) {
      gridEl.appendChild(addCard);
    }
    gridEl.classList.toggle("is-empty", includeAddCard && items.length === 0);

    items.forEach((cand) => {
      const card = document.createElement("div");
      card.className = `browse-ref-card${cand.checked ? " selected" : ""}`;
      card.setAttribute("role", "button");
      card.setAttribute("tabindex", "0");
      card.setAttribute("aria-pressed", cand.checked ? "true" : "false");

      if (cand.source !== "library") {
        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "lyricist-ref-remove-corner";
        delBtn.textContent = "×";
        delBtn.title = "Delete file";
        delBtn.setAttribute("aria-label", `Delete ${cand.title || "reference file"}`);
        delBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          return deleteLibraryReferenceById(cand.id);
        });
        card.appendChild(delBtn);
      }

      if (cand.source === "image" && cand.imageUrl) {
        const img = document.createElement("img");
        img.className = "browse-ref-card-thumb";
        img.src = cand.imageUrl;
        img.alt = cand.title || "Reference image";
        card.appendChild(img);
      }

      const titleEl = document.createElement("div");
      titleEl.className = "browse-ref-card-title";
      titleEl.textContent = cand.title || "Untitled lyrics";

      const prevEl = document.createElement("div");
      prevEl.className = "browse-ref-card-preview";
      prevEl.textContent =
        cand.source === "image"
          ? cand.ocrText || cand.vibeSummary || cand.text || "Visual reference vibe"
          : String(cand.text || "");

      const foot = document.createElement("div");
      foot.className = "browse-ref-card-foot";

      const badge = document.createElement("span");
      const lc = cand.lineCount || countNonEmptyLines(cand.text);
      badge.textContent =
        cand.source === "image"
          ? "Image"
          : cand.source === "library"
          ? `Song · ${lc}L`
          : `${lc} line${lc === 1 ? "" : "s"}`;
      foot.appendChild(badge);

      if (cand.source !== "image" && cand.source !== "library") {
        const editBtn = document.createElement("button");
        editBtn.type = "button";
        editBtn.className = "browse-ref-edit-btn";
        editBtn.textContent = "Edit";
        editBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          openNewLyricsSubView({ mode: "library", id: cand.id }, "browse");
        });
        foot.appendChild(editBtn);
      }

      const toggleCardChecked = () => {
        cand.checked = !cand.checked;
        card.classList.toggle("selected", Boolean(cand.checked));
        card.setAttribute("aria-pressed", cand.checked ? "true" : "false");
        updateBrowseApplyState();
      };
      card.addEventListener("click", toggleCardChecked);
      card.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          toggleCardChecked();
        }
      });

      card.append(titleEl, prevEl, foot);
      gridEl.appendChild(card);
    });
  }

  function renderBrowseCandidates() {
    const tab = state.browseTab || "lyrics";
    const query = String(state.browseSearch || "").trim().toLowerCase();

    const btnTabLyrics = el("btnBrowseTabLyrics");
    const btnTabSongs = el("btnBrowseTabSongs");
    const lyricsPanel = el("browseLyricsTabPanel");
    const songsPanel = el("browseSongsTabPanel");
    const searchInput = el("inputBrowseSearch");

    if (btnTabLyrics) {
      btnTabLyrics.classList.toggle("active", tab === "lyrics");
      btnTabLyrics.setAttribute("aria-selected", tab === "lyrics" ? "true" : "false");
    }
    if (btnTabSongs) {
      btnTabSongs.classList.toggle("active", tab === "songs");
      btnTabSongs.setAttribute("aria-selected", tab === "songs" ? "true" : "false");
    }
    if (lyricsPanel) lyricsPanel.classList.toggle("hidden", tab !== "lyrics");
    if (songsPanel) songsPanel.classList.toggle("hidden", tab !== "songs");
    if (searchInput) {
      searchInput.placeholder = tab === "songs" || tab === "audio" ? "Search audio" : tab === "images" ? "Search images" : tab === "videos" ? "Search videos" : "Search lyrics";
    }

    const all = state.browseCandidates || [];
    const matches = (c) => {
      if (!query) return true;
      return `${c.title || ""} ${c.text || ""} ${c.vibeSummary || ""}`.toLowerCase().includes(query);
    };

    const lyricItems = all.filter((c) => c.source !== "library" && matches(c));
    const songItems = all.filter((c) => c.source === "library" && matches(c));

    renderBrowseCardsInContainer(el("browseCardsGrid"), lyricItems, true);

    const songsEmpty = el("browseSongsEmpty");
    const songsGrid = el("browseSongsGrid");
    if (songsEmpty && songsGrid) {
      songsEmpty.classList.toggle("hidden", songItems.length > 0);
      songsGrid.classList.toggle("hidden", songItems.length === 0);
      renderBrowseCardsInContainer(songsGrid, songItems, false);
    }
    updateBrowseApplyState();
  }

  async function ingestLyricistFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    const errEl = el("browseLyricsError");
    if (errEl) {
      errEl.textContent = "";
      errEl.classList.add("hidden");
    }
    const rejected = [];
    const existingIds = new Set((state.browseCandidates || []).map((c) => c.id));
    for (const file of files) {
      const fname = String(file.name || "reference.txt");
      const isImg = isImageReferenceCandidate(file);
      let imgAnalysis = null;
      if (isImg) {
        imgAnalysis = await analyzeImageReferenceFile(file).catch(() => null);
      }
      try {
        let bodyPayload = file;
        if (typeof file.arrayBuffer === "function") {
          bodyPayload = await file.arrayBuffer();
        } else if (typeof file.text === "function") {
          bodyPayload = await file.text();
        }
        const headers = {
          "X-Filename": encodeURIComponent(fname),
          "X-File-Type": file.type || (isImg ? "image/png" : "text/plain"),
        };
        if (imgAnalysis) {
          headers["X-Image-Analysis"] = encodeURIComponent(JSON.stringify(imgAnalysis));
        }
        const resp = await fetch("/api/lyricist-references/upload", {
          method: "POST",
          headers,
          body: bodyPayload,
        });
        const saved = await resp.json().catch(() => ({}));
        if (!resp.ok) {
          rejected.push(`${fname} (${saved.error || "rejected"})`);
          continue;
        }
        state.savedLyricistRefs = [
          saved,
          ...(state.savedLyricistRefs || []).filter((r) => r.id !== saved.id),
        ];
        if (!existingIds.has(saved.id)) {
          state.browseCandidates = [
            { ...saved, checked: true },
            ...(state.browseCandidates || []),
          ];
          existingIds.add(saved.id);
        }
      } catch (err) {
        rejected.push(`${fname} (${err.message || "upload failed"})`);
      }
    }
    if (rejected.length && errEl) {
      errEl.textContent = `Skipped: ${rejected.join(", ")}`;
      errEl.classList.remove("hidden");
    }
    state.browseTab = "lyrics";
    renderBrowseCandidates();
  }

  async function openBrowseSubView() {
    const errEl = el("browseLyricsError");
    if (errEl) {
      errEl.textContent = "";
      errEl.classList.add("hidden");
    }
    const fileInput = el("inputLyricistTxtFiles");
    if (fileInput) fileInput.value = "";
    state.browseTab = "lyrics";
    state.browseSearch = "";
    if (el("inputBrowseSearch")) el("inputBrowseSearch").value = "";

    try {
      const refData = await apiJson("/api/lyricist-references");
      if (Array.isArray(refData.references)) {
        state.savedLyricistRefs = refData.references;
      }
    } catch {
      // Keep local state if offline/unavailable
    }

    const attachedIds = new Set(
      (state.draftLyricistRefs || []).map((r) => r.libraryId || r.id)
    );
    const prevChecked = new Map(
      (state.browseCandidates || []).map((c) => [c.id, Boolean(c.checked)])
    );

    const nextCandidates = (state.savedLyricistRefs || []).map((r) => ({
      ...r,
      checked: prevChecked.has(r.id) ? prevChecked.get(r.id) : attachedIds.has(r.id),
    }));

    const currentText = (el("lyricsEditor")?.value || "").trim();
    if (currentText) {
      const curTitle = (el("briefTitle")?.value || "").trim() || "Current song lyrics";
      nextCandidates.push({
        id: "ws_current",
        title: curTitle,
        source: "library",
        text: currentText.slice(0, 24000),
        lineCount: countNonEmptyLines(currentText),
        checked: Boolean(prevChecked.get("ws_current")),
      });
    }

    const otherProjects = (state.projects || [])
      .filter((p) => !state.project || p.id !== state.project.id)
      .slice(0, 12);
    for (const p of otherProjects) {
      try {
        const full = await apiJson(`/api/projects/${p.id}`);
        const ltxt = (full.lyricsText || "").trim();
        if (ltxt) {
          const wsId = `ws_${p.id}`;
          nextCandidates.push({
            id: wsId,
            title: (full.brief && full.brief.title) || full.title || p.id,
            source: "library",
            text: ltxt.slice(0, 24000),
            lineCount: countNonEmptyLines(ltxt),
            checked: Boolean(prevChecked.get(wsId)),
          });
        }
      } catch {
        // Ignore unreadable workspace project while browsing
      }
    }

    state.browseCandidates = nextCandidates;
    renderBrowseCandidates();
    showLyricistSubView("browse");
  }

  function openNewLyricsSubView(target = null, returnView = "form") {
    state.newLyricsReturnView = returnView;
    const errEl = el("newLyricsError");
    if (errEl) {
      errEl.textContent = "";
      errEl.classList.add("hidden");
    }

    let resolvedTarget = null;
    let existing = null;
    if (Number.isInteger(target)) {
      resolvedTarget = { mode: "draft", index: target };
      existing = state.draftLyricistRefs[target] || null;
      state.editingDraftRefIndex = target;
    } else if (target && typeof target === "object") {
      resolvedTarget = target;
      if (target.mode === "draft") {
        existing = state.draftLyricistRefs[target.index] || null;
        state.editingDraftRefIndex = target.index;
      } else if (target.mode === "library") {
        existing =
          (state.browseCandidates || []).find((c) => c.id === target.id) ||
          (state.savedLyricistRefs || []).find((r) => r.id === target.id) ||
          null;
        state.editingDraftRefIndex = null;
      }
    } else {
      state.editingDraftRefIndex = null;
    }

    state.editingRefTarget = resolvedTarget;
    const textInput = el("inputNewRefText");
    if (textInput) textInput.value = existing ? existing.text || "" : "";
    updateAddLyricsOkState();
    showLyricistSubView("new_lyrics");
  }

  function openAudioRefLyricsModal(ref) {
    const modal = el("lyricistModal");
    if (!modal || !ref) return;
    ["lyricistFormError", "browseLyricsError", "newLyricsError"].forEach((id) => {
      const node = el(id);
      if (node) {
        node.textContent = "";
        node.classList.add("hidden");
      }
    });
    const currentTxt = String(ref.lyricsText || "");
    state.editingLyricistId = null;
    state.editingDraftRefIndex = null;
    state.newLyricsReturnView = "close";
    state.editingRefTarget = {
      mode: "audio_ref",
      id: ref.id,
      hadText: Boolean(currentTxt.trim()),
    };
    const textInput = el("inputNewRefText");
    if (textInput) textInput.value = currentTxt;
    updateAddLyricsOkState();
    showLyricistSubView("new_lyrics");
    modal.classList.remove("hidden");
    const triggerBtn = el("btnOpenLyricist");
    if (triggerBtn) triggerBtn.setAttribute("aria-expanded", "false");
    if (textInput && typeof textInput.focus === "function") {
      try {
        textInput.focus();
      } catch {}
    }
  }

  function openMainInstrumentalLyricsModal() {
    const modal = el("lyricistModal");
    const inst = state.project?.instrumental;
    if (!modal || !inst || inst.status !== "ready") return;
    ["lyricistFormError", "browseLyricsError", "newLyricsError"].forEach((id) => {
      const node = el(id);
      if (node) {
        node.textContent = "";
        node.classList.add("hidden");
      }
    });
    const currentTxt = String(inst.lyricsText || "");
    state.editingLyricistId = null;
    state.editingDraftRefIndex = null;
    state.newLyricsReturnView = "close";
    state.editingRefTarget = {
      mode: "main_instrumental",
      id: "main",
      hadText: Boolean(currentTxt.trim()),
    };
    const textInput = el("inputNewRefText");
    if (textInput) textInput.value = currentTxt;
    updateAddLyricsOkState();
    showLyricistSubView("new_lyrics");
    modal.classList.remove("hidden");
    const triggerBtn = el("btnOpenLyricist");
    if (triggerBtn) triggerBtn.setAttribute("aria-expanded", "false");
    if (textInput && typeof textInput.focus === "function") {
      try {
        textInput.focus();
      } catch {}
    }
  }

  function openLyricistModal(mode = "list", editItem = null) {
    const modal = el("lyricistModal");
    if (!modal) return;
    ["lyricistFormError", "browseLyricsError", "newLyricsError"].forEach((id) => {
      const node = el(id);
      if (node) {
        node.textContent = "";
        node.classList.add("hidden");
      }
    });
    const helpBox = el("personalityHelpBox");
    if (helpBox) helpBox.classList.add("hidden");

    if (mode === "form") {
      state.editingLyricistId = editItem ? editItem.id : null;
      state.browseCandidates = [];
      state.editingDraftRefIndex = null;
      state.editingRefTarget = null;
      if (el("lyricistFormTitle")) {
        el("lyricistFormTitle").textContent = "Lyricist Profile";
      }
      if (el("btnSaveLyricist")) {
        el("btnSaveLyricist").textContent = editItem ? "Save Lyricist" : "Create Lyricist";
      }
      if (el("inputLyricistName")) {
        el("inputLyricistName").value = editItem ? (editItem.name || "") : "";
      }
      if (el("inputLyricistPersonality")) {
        const pText = editItem ? (editItem.personality ?? editItem.styleNotes ?? "") : "";
        el("inputLyricistPersonality").value = String(pText);
      }
      if (editItem && Array.isArray(editItem.referenceLyrics) && editItem.referenceLyrics.length > 0) {
        state.draftLyricistRefs = editItem.referenceLyrics.map((r, i) => ({
          ...r,
          id: r.id || `lref_${i + 1}`,
          title: r.title || `Reference Lyrics ${i + 1}`,
          source: r.source || "manual",
          text: r.text || "",
          lineCount: r.lineCount || countNonEmptyLines(r.text),
        }));
      } else if (editItem && String(editItem.sampleLyrics || "").trim()) {
        const legacyTxt = String(editItem.sampleLyrics || "").trim();
        state.draftLyricistRefs = [
          {
            id: "lref_legacy_1",
            title: "Reference Lyrics",
            source: "manual",
            text: legacyTxt,
            lineCount: countNonEmptyLines(legacyTxt),
          },
        ];
      } else {
        state.draftLyricistRefs = [];
      }
      updateLyricistFormState();
      showLyricistSubView("form");
    } else {
      state.editingLyricistId = null;
      showLyricistSubView("list");
      renderLyricistModalList();
    }

    modal.classList.remove("hidden");
    const triggerBtn = el("btnOpenLyricist");
    if (triggerBtn) triggerBtn.setAttribute("aria-expanded", "true");
  }

  function closeLyricistModal() {
    const modal = el("lyricistModal");
    const target = state.editingRefTarget;
    const isModalOpen = modal && modal.classList && !modal.classList.contains("hidden");
    const currentDraft = String(el("inputNewRefText")?.value || "").trim();
    if (
      isModalOpen &&
      target &&
      (target.mode === "main_instrumental" || target.mode === "audio_ref") &&
      currentDraft === "" &&
      state.project?.id
    ) {
      const pid = state.project.id;
      if (target.mode === "main_instrumental") {
        if (String(state.project.instrumental?.lyricsText || "").trim()) {
          pushUndo();
        }
        if (state.project.instrumental) {
          state.project.instrumental.lyricsText = "";
        }
        renderMainInstrumentalCard();
        apiJson(`/api/projects/${pid}/instrumental`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ lyricsText: "" }),
        })
          .then((updatedProj) => {
            if (updatedProj && updatedProj.instrumental && state.project?.id === pid) {
              state.project.instrumental = updatedProj.instrumental;
              renderMainInstrumentalCard();
            }
          })
          .catch(() => {});
      } else if (target.mode === "audio_ref") {
        const prevRef = (state.project.audioReferences || []).find((r) => r.id === target.id);
        if (String(prevRef?.lyricsText || "").trim()) {
          pushUndo();
        }
        state.project.audioReferences = (state.project.audioReferences || []).map((r) =>
          r.id === target.id ? { ...r, lyricsText: "" } : r
        );
        renderAudioReferences();
        apiJson(`/api/projects/${pid}/references/${target.id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ lyricsText: "" }),
        })
          .then((updatedProj) => {
            if (updatedProj && Array.isArray(updatedProj.audioReferences) && state.project?.id === pid) {
              state.project = updatedProj;
              renderAudioReferences();
            }
          })
          .catch(() => {});
      }
    }
    if (modal) modal.classList.add("hidden");
    const triggerBtn = el("btnOpenLyricist");
    if (triggerBtn) triggerBtn.setAttribute("aria-expanded", "false");
    state.editingLyricistId = null;
    state.editingDraftRefIndex = null;
    state.editingRefTarget = null;
  }

  async function toggleApplyLyricist(lyricistId) {
    if (!state.project) return;
    pushUndo();
    const currentIds = getActiveLyricistIds();
    const nextIds = currentIds.includes(lyricistId)
      ? currentIds.filter((id) => id !== lyricistId)
      : [...currentIds, lyricistId];
    state.project.activeLyricistIds = nextIds;
    state.project.activeLyricistId = nextIds[0] || null;
    renderLyricistButton();
    renderLyricistModalList();
    await saveCurrentProject(false);
  }

  async function deleteLyricistById(lyricistId) {
    const preSnap = snapshotEditor();
    try {
      const resp = await apiJson(`/api/lyricists/${lyricistId}`, { method: "DELETE" });
      state.lyricists = Array.isArray(resp.lyricists) ? resp.lyricists : state.lyricists.filter((l) => l.id !== lyricistId);
      if (state.project) {
        const nextIds = getActiveLyricistIds().filter((id) => id !== lyricistId);
        state.project.activeLyricistIds = nextIds;
        state.project.activeLyricistId = nextIds[0] || null;
      }
      renderLyricistButton();
      renderLyricistModalList();
      pushCapturedUndo(preSnap);
    } catch (err) {
      const errEl = el("lyricistFormError");
      if (errEl) {
        errEl.textContent = err.message;
        errEl.classList.remove("hidden");
      }
    }
  }

  function renderLyricistModalList() {
    const listEl = el("lyricistList");
    const emptyEl = el("lyricistEmpty");
    const hintEl = el("lyricistLimitHint");
    if (!listEl || !emptyEl) return;

    const items = state.lyricists || [];
    const activeIds = new Set(getActiveLyricistIds());

    if (items.length === 0) {
      emptyEl.classList.remove("hidden");
      listEl.classList.add("hidden");
      if (hintEl) hintEl.classList.add("hidden");
      listEl.innerHTML = "";
      return;
    }

    emptyEl.classList.add("hidden");
    listEl.classList.remove("hidden");
    if (hintEl) hintEl.classList.remove("hidden");
    listEl.innerHTML = "";

    for (const lyr of items) {
      const isApplied = activeIds.has(lyr.id);
      const card = document.createElement("div");
      card.className = `lyricist-card${isApplied ? " active" : ""}`;

      const top = document.createElement("div");
      top.className = "lyricist-card-top";

      const nameSpan = document.createElement("span");
      nameSpan.className = "lyricist-card-name";
      nameSpan.textContent = lyr.name || "Untitled Lyricist";
      nameSpan.title = lyr.name || "";

      const actions = document.createElement("div");
      actions.className = "lyricist-card-actions";

      const btnApply = document.createElement("button");
      btnApply.type = "button";
      btnApply.className = `btn btn-compact ${isApplied ? "btn-primary" : "btn-secondary"}`;
      btnApply.textContent = isApplied ? "Applied ×" : "Apply";
      btnApply.addEventListener("click", () => toggleApplyLyricist(lyr.id));

      const btnEdit = document.createElement("button");
      btnEdit.type = "button";
      btnEdit.className = "btn btn-ghost btn-compact";
      btnEdit.textContent = "Edit";
      btnEdit.addEventListener("click", () => openLyricistModal("form", lyr));

      const btnDelete = document.createElement("button");
      btnDelete.type = "button";
      btnDelete.className = "btn btn-ghost btn-compact";
      btnDelete.textContent = "Delete";
      btnDelete.addEventListener("click", () => deleteLyricistById(lyr.id));

      actions.append(btnApply, btnEdit, btnDelete);
      top.append(nameSpan, actions);

      const profileEl = document.createElement("div");
      profileEl.className = "lyricist-card-profile";
      const persText = String(lyr.personality || lyr.styleNotes || "").trim();
      profileEl.textContent = persText || lyr.voiceProfile || "Saved lyrics persona";

      const refs = Array.isArray(lyr.referenceLyrics) ? lyr.referenceLyrics : [];
      const sampleEl = document.createElement("div");
      sampleEl.className = "lyricist-card-sample";
      if (refs.length > 0) {
        const titles = refs.map((r) => r.title || "Reference").join(", ");
        sampleEl.textContent = `${refs.length} reference lyric(s): ${titles}${lyr.sampleLyrics ? ` — ${lyr.sampleLyrics}` : ""}`;
      } else {
        sampleEl.textContent = lyr.sampleLyrics || lyr.voiceProfile || "";
      }

      card.append(top, profileEl, sampleEl);
      listEl.appendChild(card);
    }
  }

  function renderCustomButtons() {
    const dockContainer = el("dockCustomChips");
    const manageList = el("customButtonsManageList");
    const items = state.customButtons || [];

    if (dockContainer) {
      dockContainer.innerHTML = "";
      for (const btnData of items) {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "dock-chip dock-custom-chip";
        chip.textContent = btnData.label || "Custom";
        chip.title = btnData.instruction
          ? `${btnData.label}: ${btnData.instruction} (Click and hold or right-click to edit)`
          : `${btnData.label} (Click and hold or right-click to edit)`;
        attachAiButtonHoldHandlers(chip, () => ({ kind: "custom", id: btnData.id }));
        chip.addEventListener("click", (e) => {
          if (state.aiBtnHoldTriggered) {
            state.aiBtnHoldTriggered = false;
            if (typeof e?.preventDefault === "function") e.preventDefault();
            if (typeof e?.stopPropagation === "function") e.stopPropagation();
            return;
          }
          hideAiButtonHoldMenu();
          const anchor = computeLineInsertAnchor(getActiveEditor());
          state.activeMode = "custom";
          requestAi("custom", {
            ...anchor,
            sheetId: state.activeSheetId,
            buttonLabel: btnData.label || "",
            buttonInstruction: btnData.instruction || "",
          });
        });
        chip.addEventListener("contextmenu", (e) => {
          if (typeof e.preventDefault === "function") e.preventDefault();
          if (typeof e.stopPropagation === "function") e.stopPropagation();
          openCustomButtonEditor(btnData);
        });
        dockContainer.appendChild(chip);
      }
    }

    if (manageList) {
      manageList.innerHTML = "";
      manageList.classList.toggle("hidden", items.length === 0 || Boolean(state.editingButtonTarget));
      for (const btnData of items) {
        const pill = document.createElement("span");
        pill.className = "custom-btn-manage-pill";

        const labelSpan = document.createElement("span");
        labelSpan.textContent = btnData.label || "Custom";
        if (btnData.instruction) labelSpan.title = btnData.instruction;

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "custom-btn-remove";
        delBtn.textContent = "×";
        delBtn.setAttribute("aria-label", `Remove button ${btnData.label}`);
        delBtn.addEventListener("click", async () => {
          const preSnap = snapshotEditor();
          try {
            const resp = await apiJson(`/api/custom-buttons/${btnData.id}`, { method: "DELETE" });
            state.customButtons = Array.isArray(resp.buttons)
              ? resp.buttons.map(normalizeCustomButtonEntry).filter(Boolean)
              : state.customButtons.filter((b) => b.id !== btnData.id);
          } catch {
            state.customButtons = state.customButtons.filter((b) => b.id !== btnData.id);
          }
          renderCustomButtons();
          pushCapturedUndo(preSnap);
        });

        pill.append(labelSpan, delBtn);
        manageList.appendChild(pill);
      }
    }

    if (typeof state.syncDockScrollbar === "function") {
      state.syncDockScrollbar();
    }
  }

  function applyTextToSheet(sheet, generatedText, applyMode, selStart, selEnd, opts = {}) {
    if (!sheet || sheet.minimized) return false;
    const editor = getEditorForSheet(sheet.id);
    const current = editor ? editor.value || "" : sheet.lyricsText || "";
    const modeLow = String(applyMode || "append").toLowerCase();

    let updated = current;
    let nextCaret = current.length;
    if (modeLow === "replace_selection" && selEnd > selStart) {
      updated = current.slice(0, selStart) + generatedText + current.slice(selEnd);
      nextCaret = selStart + generatedText.length;
    } else if (modeLow === "replace_all") {
      updated = generatedText;
      nextCaret = updated.length;
    } else if (
      opts.insertPos != null &&
      opts.insertPos < current.length &&
      (opts.mode === "next_line" || opts.mode === "continue")
    ) {
      const pos = Math.max(0, Math.min(current.length, opts.insertPos));
      const before = current.slice(0, pos);
      const after = current.slice(pos);
      const sep = before.length === 0 || before.endsWith("\n") ? "" : "\n";
      const trail = after && !after.startsWith("\n") && !generatedText.endsWith("\n") ? "\n" : "";
      updated = before + sep + generatedText + trail + after;
      nextCaret = (before + sep + generatedText).length;
    } else {
      const baseTrimmed = current.replace(/\s+$/, "");
      updated = baseTrimmed ? `${baseTrimmed}\n${generatedText}` : generatedText;
      nextCaret = updated.length;
    }

    sheet.lyricsText = updated;
    sheet.lastSelection = { selStart: nextCaret, selEnd: nextCaret };
    if (editor) {
      editor.value = updated;
      if (sheet.id === state.activeSheetId) {
        if (typeof editor.focus === "function") editor.focus();
        if (typeof editor.setSelectionRange === "function") editor.setSelectionRange(nextCaret, nextCaret);
      }
    }
    return true;
  }

  function showAiErrorBanner(message) {
    const dockErrEl = el("dockDirectError");
    const floatingEl = el("floatingAiError");
    const floatingTextEl = el("floatingAiErrorText");
    const dockHiddenOrFullscreen = Boolean(state.dockMinimized || state.lyricsPreviewFullscreen);
    if (dockHiddenOrFullscreen && floatingEl && floatingTextEl) {
      floatingTextEl.textContent = message;
      floatingEl.classList.remove("hidden");
      if (dockErrEl) dockErrEl.classList.add("hidden");
    } else if (dockErrEl) {
      dockErrEl.textContent = message;
      dockErrEl.classList.remove("hidden");
      if (floatingEl) floatingEl.classList.add("hidden");
    }
  }

  function clearAiErrorBanner() {
    el("dockDirectError")?.classList.add("hidden");
    el("floatingAiError")?.classList.add("hidden");
    el("aiError")?.classList.add("hidden");
  }

  function applyDirectLyricsResult(resp, selStart, selEnd, opts = {}) {
    if (!state.project) return;
    const targetSheet = getSheetById(opts.sheetId || state.activeSheetId) || getActiveSheet();
    const visibleMap = new Map(getVisibleSheets().map((s) => [s.id, s]));

    if (Array.isArray(resp.sheetUpdates) && resp.sheetUpdates.length > 0) {
      const validUpdates = resp.sheetUpdates.filter((u) => u && visibleMap.has(u.sheetId) && String(u.lyrics || "").trim());
      if (validUpdates.length > 0) {
        for (const u of validUpdates) {
          const sh = visibleMap.get(u.sheetId);
          if (String(u.applyMode || "").toLowerCase() === "replace_selection") {
            const ed = getEditorForSheet(sh.id);
            const cur = ed ? ed.value || "" : sh.lyricsText || "";
            const st = sh.id === targetSheet?.id ? selStart : sh.lastSelection?.selStart ?? 0;
            const en = sh.id === targetSheet?.id ? selEnd : sh.lastSelection?.selEnd ?? 0;
            if (en > st) {
              const hit = selectionTouchesLocked(cur.slice(st, en), sh.lockedLines);
              if (hit) {
                showAiErrorBanner(`Protected locked line cannot be replaced: "${hit}"`);
                return;
              }
            }
          }
        }
        pushUndo();
        for (const u of validUpdates) {
          const sh = visibleMap.get(u.sheetId);
          const st = sh.id === targetSheet?.id ? selStart : sh.lastSelection?.selStart ?? 0;
          const en = sh.id === targetSheet?.id ? selEnd : sh.lastSelection?.selEnd ?? 0;
          applyTextToSheet(sh, String(u.lyrics || "").trim(), u.applyMode, st, en, {
            ...opts,
            insertPos: sh.id === targetSheet?.id ? opts.insertPos : null,
          });
        }
        syncPrimaryProjectFromSheets();
        scheduleAutosave();
        return;
      }
    }

    const rawGenerated = String(resp.text || (resp.suggestions && resp.suggestions[0]) || "").trim();
    if (!rawGenerated || !targetSheet || targetSheet.minimized) return;

    const applyMode = String(resp.applyMode || "append").toLowerCase();
    const editor = getEditorForSheet(targetSheet.id);
    const current = editor ? editor.value || "" : targetSheet.lyricsText || "";

    if (applyMode === "replace_selection" && selEnd > selStart) {
      const targetSlice = current.slice(selStart, selEnd);
      const lockedHit = selectionTouchesLocked(targetSlice, targetSheet.lockedLines);
      if (lockedHit) {
        showAiErrorBanner(`Protected locked line cannot be replaced: "${lockedHit}"`);
        return;
      }
    }

    pushUndo();
    applyTextToSheet(targetSheet, rawGenerated, applyMode, selStart, selEnd, opts);
    syncPrimaryProjectFromSheets();
    scheduleAutosave();
  }

  async function requestAi(mode, opts = {}) {
    if (!state.project) return;
    clearAiErrorBanner();

    const targetSheet = getSheetById(opts.sheetId || state.activeSheetId) || getActiveSheet();
    const editor = (targetSheet && getEditorForSheet(targetSheet.id)) || getActiveEditor();
    const editorVal = editor ? editor.value || "" : targetSheet?.lyricsText || "";
    const selStart = opts.selStart ?? editor?.selectionStart ?? targetSheet?.lastSelection?.selStart ?? state.lastEditorSelection?.selStart ?? 0;
    const selEnd = opts.selEnd ?? editor?.selectionEnd ?? targetSheet?.lastSelection?.selEnd ?? state.lastEditorSelection?.selEnd ?? 0;
    const selectedText = selEnd > selStart ? editorVal.slice(selStart, selEnd) : "";

    const insertPos = opts.insertPos ?? null;
    const priorContext = opts.priorContext ?? "";
    const activeLyricistIds = getActiveLyricistIds();
    const activeLyricists = getActiveLyricists();
    const activeLyricist = activeLyricists[0] || null;

    const visibleSheetsPayload = getVisibleSheets().map((sh) => {
      const shEd = getEditorForSheet(sh.id);
      const txt = shEd ? shEd.value || "" : sh.lyricsText || "";
      const s0 = sh.id === targetSheet?.id ? selStart : sh.lastSelection?.selStart ?? 0;
      const s1 = sh.id === targetSheet?.id ? selEnd : sh.lastSelection?.selEnd ?? 0;
      return {
        id: sh.id,
        sheetNumber: sh.sheetNumber,
        title: sh.title === undefined ? null : sh.title,
        lyricsText: txt,
        lockedLines: [...(sh.lockedLines || [])],
        selectedText: s1 > s0 ? txt.slice(s0, s1) : "",
        minimized: false,
      };
    });

    document.querySelectorAll(".dock-chip, #btnDockSend").forEach((b) => (b.disabled = true));
    const sendBtnEl = el("btnDockSend");
    if (sendBtnEl) sendBtnEl.classList.add("is-loading");
    el("llamaBadge").textContent = "Thinking...";

    try {
      const resp = await apiJson("/api/lyrics/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode,
          directApply: true,
          buttonLabel: opts.buttonLabel || "",
          buttonInstruction: opts.buttonInstruction || "",
          brief: state.project.brief,
          lyricsText: editorVal,
          priorContext,
          selectedText,
          lockedLines: targetSheet ? targetSheet.lockedLines || [] : state.project.lockedLines || [],
          visibleSheets: visibleSheetsPayload,
          activeSheetId: targetSheet?.id || state.activeSheetId,
          numAlternatives: 1,
          instruction: opts.instruction !== undefined
            ? opts.instruction
            : mode === "prompt"
            ? String(el("aiInstruction")?.value || "").trim()
            : (opts.buttonLabel || ""),
          syllableTarget: Number(state.project.brief.syllableTarget) || null,
          emotionalIntensity: state.project.brief.emotionalIntensity || "Medium",
          projectId: state.project.id,
          activeLyricistId: activeLyricistIds[0] || null,
          activeLyricistIds,
          lyricist: activeLyricist,
          lyricists: activeLyricists,
          instrumental: state.project.instrumental,
          audioReferences: state.project.audioReferences || [],
          imageReference: state.project.imageReference || null,
        }),
      });

      applyDirectLyricsResult(resp, selStart, selEnd, {
        mode,
        insertPos,
        sheetId: targetSheet?.id || state.activeSheetId,
      });
      el("llamaBadge").textContent = `Ready (${resp.elapsed_ms} ms)`;
    } catch (err) {
      showAiErrorBanner(err.message);
      await refreshDiagnostics();
    } finally {
      el("aiThinking")?.classList.add("hidden");
      if (sendBtnEl) sendBtnEl.classList.remove("is-loading");
      document.querySelectorAll(".dock-chip, #btnDockSend").forEach((b) => (b.disabled = false));
    }
  }

  function insertSectionTag(tagName, explicitPos = null, targetSheetId = null) {
    if (!state.project) return;
    const sheet = getSheetById(targetSheetId || state.activeSheetId) || getActiveSheet();
    const editor = (sheet && getEditorForSheet(sheet.id)) || getActiveEditor();
    if (!editor || !sheet) return;
    pushUndo();
    const text = editor.value || "";
    const existingCount = (text.match(new RegExp(`\\[${tagName}(?:\\s+\\d+)?\\]`, "gi")) || []).length;
    const label = tagName === "Verse" || tagName === "Hook" ? `[${tagName} ${existingCount + 1}]` : `[${tagName}]`;

    const pos = explicitPos != null ? explicitPos : (editor.selectionStart ?? text.length);
    const before = text.slice(0, pos);
    const after = text.slice(pos);
    const prefix = before.length === 0 ? "" : before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
    const updated = before + prefix + label + "\n" + after;

    sheet.lyricsText = updated;
    editor.value = updated;
    const nextPos = (before + prefix + label + "\n").length;
    sheet.lastSelection = { selStart: nextPos, selEnd: nextPos };
    syncPrimaryProjectFromSheets();
    if (typeof editor.focus === "function") editor.focus();
    if (typeof editor.setSelectionRange === "function") editor.setSelectionRange(nextPos, nextPos);
    scheduleAutosave();
  }

  function lockSelectedLines(targetSheetId = null, anchorOverride = null) {
    if (!state.project) return;
    const sheet = getSheetById(targetSheetId || state.activeSheetId) || getActiveSheet();
    const editor = (sheet && getEditorForSheet(sheet.id)) || getActiveEditor();
    if (!editor || !sheet) return;
    const start = anchorOverride?.selStart ?? editor.selectionStart ?? sheet.lastSelection?.selStart ?? 0;
    const end = anchorOverride?.selEnd ?? editor.selectionEnd ?? sheet.lastSelection?.selEnd ?? 0;
    const text = editor.value || "";
    if (!text.trim()) return;

    const lineStart = text.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
    let lineEnd = text.indexOf("\n", end);
    if (lineEnd === -1) lineEnd = text.length;

    const chosen = text
      .slice(lineStart, lineEnd)
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !/^\[.+\]$/.test(l));

    if (!chosen.length) return;
    pushUndo();
    const currentLocked = sheet.lockedLines || [];
    for (const ln of chosen) {
      if (!currentLocked.includes(ln)) currentLocked.push(ln);
    }
    sheet.lockedLines = currentLocked;
    syncPrimaryProjectFromSheets();
    renderLockedLines();
    scheduleAutosave();
  }

  function computeLineInsertAnchor(editor, sheet = null) {
    const val = editor?.value || "";
    let selStart = Number.isFinite(editor?.selectionStart) ? editor.selectionStart : null;
    let selEnd = Number.isFinite(editor?.selectionEnd) ? editor.selectionEnd : null;
    const isFocused = typeof document !== "undefined" && document.activeElement === editor;
    const savedSel = sheet?.lastSelection || state.lastEditorSelection;
    if (
      !isFocused &&
      (selStart === null || (selStart === 0 && (selEnd === null || selEnd === 0))) &&
      savedSel &&
      savedSel.selEnd > 0
    ) {
      selStart = Math.min(val.length, Math.max(0, savedSel.selStart));
      selEnd = Math.min(val.length, Math.max(selStart, savedSel.selEnd ?? selStart));
    }
    if (selStart === null) selStart = val.length;
    if (selEnd === null) selEnd = selStart;
    const nextNl = val.indexOf("\n", selEnd);
    const lineEnd = nextNl === -1 ? val.length : nextNl;
    return {
      selStart,
      selEnd,
      insertPos: lineEnd,
      priorContext: val.slice(0, lineEnd),
    };
  }

  function hideContextMenu() {
    el("lyricContextMenu").classList.add("hidden");
    const sub = document.getElementById("spellingSubmenu");
    if (sub && sub.classList) sub.classList.add("hidden");
    const gMenu = document.getElementById("globalSpellContextMenu");
    if (gMenu && gMenu.classList) gMenu.classList.add("hidden");
  }

  function getMaxSetupWidth() {
    const vw = Number(window.innerWidth) || 1280;
    return Math.max(260, Math.min(680, Math.floor(vw * 0.56)));
  }

  function applySetupWidth(widthPx) {
    const clamped = Math.round(Math.max(260, Math.min(getMaxSetupWidth(), Number(widthPx) || 260)));
    state.setupWidth = clamped;
    const layout = el("studioLayout");
    if (layout && layout.style && typeof layout.style.setProperty === "function") {
      layout.style.setProperty("--setup-width", `${clamped}px`);
    }
    if (typeof state.syncDockScrollbar === "function") {
      state.syncDockScrollbar();
    }
    if (typeof state.syncResponsiveSheetLayout === "function") {
      state.syncResponsiveSheetLayout();
    }
  }

  const SETUP_VIEW_STORAGE_KEY = "songwriter_setup_view_state_v2";

  function loadSavedSetupViewState() {
    if (typeof localStorage !== "undefined") {
      try {
        const raw = localStorage.getItem(SETUP_VIEW_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === "object") {
            state.setupViewState = {
              width: Number.isFinite(Number(parsed.width)) ? Number(parsed.width) : state.setupWidth || 260,
              mainInstOpen: typeof parsed.mainInstOpen === "boolean" ? parsed.mainInstOpen : true,
              refOpen: typeof parsed.refOpen === "boolean" ? parsed.refOpen : true,
              imgOpen: typeof parsed.imgOpen === "boolean" ? parsed.imgOpen : true,
              scrollTop: Number.isFinite(Number(parsed.scrollTop)) ? Number(parsed.scrollTop) : 0,
            };
            state.setupWidth = state.setupViewState.width;
          }
        }
      } catch {}
    }
    return state.setupViewState;
  }

  function captureSetupViewState() {
    const mainD = el("mainInstDetails");
    const refD = el("refDetails");
    const imgD = el("imgDetails");
    const panel = el("panelSetup");
    const prev = state.setupViewState || { width: 260, mainInstOpen: true, refOpen: true, imgOpen: true, scrollTop: 0 };
    const next = {
      width: state.setupWidth || prev.width || 260,
      mainInstOpen: mainD ? Boolean(mainD.open) : prev.mainInstOpen,
      refOpen: refD ? Boolean(refD.open) : prev.refOpen,
      imgOpen: imgD ? Boolean(imgD.open) : prev.imgOpen,
      scrollTop: state.setupOpen && panel ? Number(panel.scrollTop || 0) : prev.scrollTop || 0,
    };
    state.setupViewState = next;
    if (typeof localStorage !== "undefined") {
      try {
        localStorage.setItem(SETUP_VIEW_STORAGE_KEY, JSON.stringify(next));
      } catch {}
    }
    return next;
  }

  function restoreSetupViewState() {
    const snap = state.setupViewState || loadSavedSetupViewState();
    const mainD = el("mainInstDetails");
    const refD = el("refDetails");
    const imgD = el("imgDetails");
    const panel = el("panelSetup");
    if (mainD) mainD.open = Boolean(snap.mainInstOpen);
    if (refD) refD.open = Boolean(snap.refOpen);
    if (imgD) imgD.open = Boolean(snap.imgOpen);
    if (Number.isFinite(Number(snap.width))) {
      state.setupWidth = Number(snap.width);
    }
    if (panel && Number.isFinite(Number(snap.scrollTop))) {
      panel.scrollTop = Number(snap.scrollTop);
    }
  }

  function applySetupVisibility() {
    if (state.setupOpen) {
      restoreSetupViewState();
    }
    el("studioLayout").classList.toggle("setup-collapsed", !state.setupOpen);
    const toggleBtn = el("btnToggleSetup");
    if (toggleBtn) {
      toggleBtn.setAttribute("aria-expanded", state.setupOpen ? "true" : "false");
      toggleBtn.textContent = state.setupOpen ? "Hide Setup" : "Setup";
      toggleBtn.classList?.toggle?.("active", Boolean(state.setupOpen));
    }
    const isNarrow = window.innerWidth <= 960;
    el("drawerBackdrop").classList.toggle("hidden", !(isNarrow && state.setupOpen));
    applySetupWidth(state.setupWidth);
    if (state.setupOpen) {
      const panel = el("panelSetup");
      if (panel && state.setupViewState && Number.isFinite(Number(state.setupViewState.scrollTop))) {
        panel.scrollTop = Number(state.setupViewState.scrollTop);
      }
    }
    if (typeof state.syncResponsiveSheetLayout === "function") {
      state.syncResponsiveSheetLayout();
    }
  }

  function renderModelSwitcher(modelsInfo) {
    const sel = el("diagModelSelect");
    const hint = el("diagModelHint");
    const switchBtn = el("btnSwitchModel");
    if (!sel || !hint) return;
    sel.innerHTML = "";
    const models = Array.isArray(modelsInfo?.models) ? modelsInfo.models : [];
    if (models.length === 0) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "No .gguf models found in models\\";
      sel.appendChild(opt);
      if (switchBtn) switchBtn.disabled = true;
      hint.textContent = `Copy any .gguf model file into ${modelsInfo?.models_dir || "D:\\SongwriterAI\\models"} and click Refresh Model List.`;
      return;
    }
    for (const m of models) {
      const opt = document.createElement("option");
      opt.value = m.filename;
      const tags = [];
      if (m.is_active) tags.push("Active");
      if (m.is_loaded) tags.push("Loaded in RAM");
      if (m.is_default) tags.push("Default");
      const suffix = tags.length ? ` [${tags.join(", ")}]` : "";
      opt.textContent = `${m.filename} (${m.size_gb} GB)${suffix}`;
      if (m.is_active) opt.selected = true;
      sel.appendChild(opt);
    }
    if (switchBtn) switchBtn.disabled = false;
    hint.textContent = `Active model: ${modelsInfo.active_filename}${modelsInfo.loaded_filename ? ` | Loaded: ${modelsInfo.loaded_filename}` : ""} | Folder: ${modelsInfo.models_dir}`;
  }

  async function refreshDiagnostics() {
    try {
      const diag = await apiJson("/api/diagnostics");
      el("llamaBadge").textContent = diag.llama.state;

      const tbody = el("diagTableBody");
      tbody.innerHTML = "";
      for (const c of diag.components) {
        const tr = document.createElement("tr");
        const td1 = document.createElement("td");
        td1.textContent = c.name;
        const td2 = document.createElement("td");
        td2.textContent = c.status;
        const td3 = document.createElement("td");
        td3.textContent = c.detail;
        tr.append(td1, td2, td3);
        tbody.appendChild(tr);
      }
      el("diagReportPre").textContent = diag.text_report || "";
      if (diag.models) renderModelSwitcher(diag.models);
      return diag;
    } catch (err) {
      el("llamaBadge").textContent = "Diagnostics unavailable";
      return null;
    }
  }

  let openExportModalRef = () => {};
  let toggleMainInstrumentalPlayRef = () => {};

  function wireEvents() {
    document.querySelectorAll(".nav-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        hideContextMenu();
        document.querySelectorAll(".nav-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        const tab = btn.dataset.tab;
        el("tab-studio").classList.toggle("hidden", tab !== "studio");
        const dawEl = el("tab-daw");
        if (dawEl) dawEl.classList.toggle("hidden", tab !== "daw");
        const aiEl = el("tab-ai");
        if (aiEl) aiEl.classList.toggle("hidden", tab !== "ai");
        el("tab-diagnostics").classList.toggle("hidden", tab !== "diagnostics");
        if (window.SongwriterDaw && typeof window.SongwriterDaw.onTabChange === "function") {
          window.SongwriterDaw.onTabChange(tab);
        }
        if (tab === "ai" && window.SongwriterAiWorkspace?.onTabActivated) {
          window.SongwriterAiWorkspace.onTabActivated();
        }
        if (tab === "diagnostics") refreshDiagnostics();
      });
    });

    // Collapsible + right-edge draggable Song Setup with exact width/section/scroll memory
    ["mainInstDetails", "refDetails", "imgDetails"].forEach((id) => {
      const det = el(id);
      if (det) {
        det.addEventListener("toggle", () => {
          captureSetupViewState();
        });
      }
    });
    const panelSetupEl = el("panelSetup");
    if (panelSetupEl) {
      panelSetupEl.addEventListener("scroll", () => {
        if (state.setupOpen) captureSetupViewState();
      });
    }

    el("btnToggleSetup").addEventListener("click", () => {
      if (state.setupOpen) {
        captureSetupViewState();
        state.setupOpen = false;
      } else {
        state.setupOpen = true;
      }
      applySetupVisibility();
    });
    el("btnCloseSetup").addEventListener("click", () => {
      captureSetupViewState();
      state.setupOpen = false;
      applySetupVisibility();
    });
    el("drawerBackdrop").addEventListener("click", () => {
      captureSetupViewState();
      state.setupOpen = false;
      applySetupVisibility();
    });
    window.addEventListener("resize", () => {
      applySetupVisibility();
      if (state.dockMinimized && state.magicCirclePos) {
        applyMagicCirclePos(state.magicCirclePos);
      }
    });

    const setupHandle = el("setupResizeHandle");
    if (setupHandle) {
      let resizingSetup = false;
      let startX = 0;
      let startWidth = state.setupWidth || 260;

      const xFromEv = (ev) =>
        ev.touches && ev.touches.length ? ev.touches[0].clientX : Number(ev.clientX || 0);

      const onSetupResizeStart = (ev) => {
        if (!state.setupOpen || window.innerWidth <= 960) return;
        if (ev.cancelable) ev.preventDefault();
        resizingSetup = true;
        startX = xFromEv(ev);
        startWidth = state.setupWidth || 260;
        if (document.body && document.body.classList) {
          document.body.classList.add("is-resizing-setup");
        }
      };

      const onSetupResizeMove = (ev) => {
        if (!resizingSetup) return;
        const dx = xFromEv(ev) - startX;
        applySetupWidth(startWidth + dx);
      };

      const onSetupResizeEnd = () => {
        if (!resizingSetup) return;
        resizingSetup = false;
        if (document.body && document.body.classList) {
          document.body.classList.remove("is-resizing-setup");
        }
        captureSetupViewState();
      };

      setupHandle.addEventListener("mousedown", onSetupResizeStart);
      setupHandle.addEventListener("touchstart", onSetupResizeStart, { passive: false });
      document.addEventListener("mousemove", onSetupResizeMove);
      document.addEventListener("touchmove", onSetupResizeMove, { passive: false });
      document.addEventListener("mouseup", onSetupResizeEnd);
      document.addEventListener("touchend", onSetupResizeEnd);
    }

    let resizingSheetId = null;
    let sheetStartX = 0;
    let sheetStartY = 0;
    let sheetStartWidth = 360;
    let sheetStartHeight = 420;
    let sheetGestureStartSnap = null;
    let sheetSwapMoved = false;

    let draggingSwapSheetId = null;
    let swapStartX = 0;
    let swapTriggeredDist = 0;

    const getEffectiveSheetWidth = (sheet) => {
      if (!sheet) return null;
      const raw = state.lyricsPreviewFullscreen ? state.fullscreenSheetWidths?.[sheet.id] : sheet.width;
      return Number.isFinite(raw) && raw > 0 ? raw : null;
    };

    const getEffectiveSharedHeight = () => {
      const raw = state.lyricsPreviewFullscreen ? state.fullscreenSheetHeight : state.sharedSheetHeight;
      return Number.isFinite(raw) && raw > 0 ? raw : null;
    };

    const getMaxSheetWidth = () => {
      const stage = el("sheetsStage") || el("centerStage");
      const rect = stage && typeof stage.getBoundingClientRect === "function" ? stage.getBoundingClientRect() : null;
      const avail =
        rect && rect.width > 200
          ? Math.floor(rect.width - 24)
          : stage && stage.clientWidth > 200
          ? Math.floor(stage.clientWidth - 24)
          : state.lyricsPreviewFullscreen
          ? 1200
          : 760;
      const visCount = getVisibleSheets().length;
      if (state.lyricsPreviewFullscreen) {
        return Math.max(200, avail);
      }
      if (visCount <= 1) return Math.min(760, Math.max(200, avail));
      return Math.max(320, Math.min(760, avail));
    };

    const xFromEv = (ev) =>
      ev.touches && ev.touches.length ? ev.touches[0].clientX : Number(ev.clientX || 0);
    const yFromEv = (ev) => {
      if (ev && ev.touches && ev.touches.length) return Number(ev.touches[0].clientY);
      return Number(ev?.clientY);
    };

    const applyResponsiveSheetLayout = () => {
      const stage = el("sheetsStage");
      const centerStage = el("centerStage");
      const lyricCol = el("lyricColumn");
      const visible = getVisibleSheets();
      const stageRect =
        stage && typeof stage.getBoundingClientRect === "function" ? stage.getBoundingClientRect() : null;
      const centerRect =
        centerStage && typeof centerStage.getBoundingClientRect === "function"
          ? centerStage.getBoundingClientRect()
          : null;
      const availW =
        stageRect && stageRect.width > 120
          ? Math.floor(stageRect.width)
          : centerRect && centerRect.width > 120
          ? Math.max(200, Math.floor(centerRect.width - 48))
          : Math.max(
              260,
              (Number(window.innerWidth) || 1280) -
                (!state.lyricsPreviewFullscreen && state.setupOpen ? state.setupWidth || 260 : 0) -
                64
            );

      const activeSharedH = getEffectiveSharedHeight();
      const hasSharedH = Number.isFinite(activeSharedH) && activeSharedH > 0;
      if (stage?.classList) {
        stage.classList.toggle("single-sheet", visible.length <= 1);
        stage.classList.toggle("has-custom-height", hasSharedH);
      }

      if (visible.length <= 1) {
        const sh = visible[0];
        const explicitW = getEffectiveSheetWidth(sh);
        const clampedSingleW = explicitW ? Math.min(explicitW, Math.max(200, availW)) : null;
        if (lyricCol?.style) {
          lyricCol.style.maxWidth = clampedSingleW
            ? `${clampedSingleW}px`
            : state.lyricsPreviewFullscreen
            ? "960px"
            : "";
        }
        if (sh) {
          const dom = state.sheetDomMap?.[sh.id];
          if (dom?.card?.style) {
            dom.card.style.width = clampedSingleW ? `${clampedSingleW}px` : "";
            dom.card.style.flex = clampedSingleW ? "0 1 auto" : "";
            dom.card.style.maxWidth = "100%";
            dom.card.style.height = hasSharedH ? `${activeSharedH}px` : "";
          }
        }
        return;
      }

      if (lyricCol?.style) {
        lyricCol.style.maxWidth = "100%";
      }
      const gapTotal = 10 * Math.max(0, visible.length - 1);
      const availCardsW = Math.max(120, availW - gapTotal);
      const fallbackPrefW = Math.min(
        state.lyricsPreviewFullscreen ? 680 : 420,
        Math.max(180, Math.floor(availCardsW / Math.max(1, visible.length)))
      );
      const prefWidths = visible.map((s) => {
        const w = getEffectiveSheetWidth(s);
        return Number.isFinite(w) && w > 0 ? w : fallbackPrefW;
      });
      const sumPrefW = prefWidths.reduce((a, b) => a + b, 0);
      const fitScale = sumPrefW > availCardsW ? availCardsW / sumPrefW : 1;

      visible.forEach((sh, i) => {
        const dom = state.sheetDomMap?.[sh.id];
        if (!dom?.card?.style) return;
        const prefW = prefWidths[i];
        const scaledW = Math.max(80, Math.floor(prefW * fitScale));
        dom.card.style.width = `${prefW}px`;
        dom.card.style.flex = `0 1 ${prefW}px`;
        dom.card.style.maxWidth = fitScale < 1 ? `${scaledW}px` : "100%";
        dom.card.style.height = hasSharedH ? `${activeSharedH}px` : "";
      });
    };
    state.syncResponsiveSheetLayout = applyResponsiveSheetLayout;

    const syncActiveCardHighlight = () => {
      for (const sh of state.sheets || []) {
        const d = state.sheetDomMap?.[sh.id];
        if (d?.card?.classList) {
          d.card.classList.toggle("active", sh.id === state.activeSheetId && !sh.minimized);
        }
      }
    };

    const syncSheetTitleUi = (sh, dom) => {
      if (!sh || !dom) return;
      const isEditing = state.editingSheetTitleId === sh.id && Boolean(dom.titleInput);
      const disp = getSheetDisplayTitle(sh);
      if (dom.title) {
        dom.title.classList?.toggle("hidden", isEditing);
        dom.title.classList?.toggle("is-blank", disp === "");
        dom.title.textContent = disp;
        dom.title.setAttribute(
          "aria-label",
          disp ? `Edit title ${disp}` : `Add or edit title for Sheet ${sh.sheetNumber}`
        );
      }
      if (dom.titleInput) {
        dom.titleInput.classList?.toggle("hidden", !isEditing);
      }
    };

    const syncAllSheetTitleUis = () => {
      for (const sh of state.sheets || []) {
        const dom = state.sheetDomMap?.[sh.id];
        if (dom) syncSheetTitleUi(sh, dom);
      }
    };
    state.syncAllSheetTitleUis = syncAllSheetTitleUis;

    const openContextMenuForSheet = (sheetId, e) => {
      if (e && typeof e.preventDefault === "function") e.preventDefault();
      state.activeSheetId = sheetId;
      state.contextTargetSheetId = sheetId;
      const sheet = getSheetById(sheetId);
      const ed = getEditorForSheet(sheetId);
      if (!ed) return;
      if (sheet && typeof ed.value === "string" && ed.value !== (sheet.lyricsText || "")) {
        sheet.lyricsText = ed.value;
      }
      // Snapshot cursor & selection SYNCHRONOUSLY before focus shifts to menu buttons
      const anchor = computeLineInsertAnchor(ed, sheet);
      if (sheet) {
        sheet.lastSelection = { selStart: anchor.selStart, selEnd: anchor.selEnd };
        state.lastEditorSelection = sheet.lastSelection;
      }
      state.contextCursorPos = anchor;
      const hasSel = anchor.selEnd > anchor.selStart;
      el("ctxCut").disabled = !hasSel;
      el("ctxCopy").disabled = !hasSel;
      el("ctxRewriteSelection").disabled = !hasSel;

      const menu = el("lyricContextMenu");
      if (menu) {
        menu.classList.remove("hidden");
        const menuW = menu.offsetWidth || 215;
        const menuH = menu.offsetHeight || 380;
        const maxX = Math.max(8, (Number(window.innerWidth) || 1280) - menuW - 8);
        const maxY = Math.max(8, (Number(window.innerHeight) || 800) - menuH - 8);
        menu.style.left = `${Math.max(8, Math.min(Number(e?.clientX || 0), maxX))}px`;
        menu.style.top = `${Math.max(8, Math.min(Number(e?.clientY || 0), maxY))}px`;
      }
      if (sheet) syncActiveCardHighlight();
    };

    const bindSheetEvents = (sheetId, dom) => {
      if (!dom || dom.bound) return;
      dom.bound = true;
      const ed = dom.textarea;
      const captureSheetSelection = () => {
        const sh = getSheetById(sheetId);
        if (!sh || !ed) return;
        if (Number.isFinite(ed.selectionStart)) {
          const sel = {
            selStart: ed.selectionStart,
            selEnd: Number.isFinite(ed.selectionEnd) ? ed.selectionEnd : ed.selectionStart,
          };
          sh.lastSelection = sel;
          if (sheetId === state.activeSheetId) {
            state.lastEditorSelection = sel;
          }
        }
      };
      const activateThisSheet = () => {
        const prev = state.activeSheetId;
        state.activeSheetId = sheetId;
        captureSheetSelection();
        if (prev !== sheetId) {
          syncActiveCardHighlight();
          renderLockedLines();
        }
      };
      ["focus", "click"].forEach((evt) => {
        ed.addEventListener(evt, activateThisSheet);
      });
      ["keyup", "mouseup", "select", "blur"].forEach((evt) => {
        ed.addEventListener(evt, captureSheetSelection);
      });
      ed.addEventListener("input", () => {
        state.activeSheetId = sheetId;
        captureSheetSelection();
        const sh = getSheetById(sheetId);
        if (!state.project || !sh) return;
        if (!state.preTypingSnap) {
          state.preTypingSnap = snapshotEditor();
          updateHistoryButtons();
        }
        sh.lyricsText = ed.value;
        syncPrimaryProjectFromSheets();
        clearTimeout(state.typingSnapshotTimer);
        state.typingSnapshotTimer = setTimeout(() => {
          if (state.preTypingSnap) {
            state.undoStack.push(state.preTypingSnap);
            if (state.undoStack.length > 60) state.undoStack.shift();
            state.redoStack = [];
            state.preTypingSnap = null;
            updateHistoryButtons();
          }
        }, 600);
        scheduleAutosave();
      });
      ed.addEventListener("contextmenu", (e) => openContextMenuForSheet(sheetId, e));

      if (dom.title) {
        dom.title.addEventListener("click", (ev) => {
          if (typeof ev.stopPropagation === "function") ev.stopPropagation();
          const sh = getSheetById(sheetId);
          if (!sh || !dom.titleInput) return;
          state.activeSheetId = sheetId;
          state.editingSheetTitleId = sheetId;
          dom.titleInput.value = getSheetDisplayTitle(sh);
          syncSheetTitleUi(sh, dom);
          syncActiveCardHighlight();
          if (typeof dom.titleInput.focus === "function") dom.titleInput.focus();
          if (typeof dom.titleInput.select === "function") dom.titleInput.select();
        });
      }

      if (dom.titleInput) {
        const commitTitleEdit = (cancel = false) => {
          if (state.editingSheetTitleId !== sheetId) return;
          const sh = getSheetById(sheetId);
          state.editingSheetTitleId = null;
          if (!sh) return;
          if (!cancel) {
            const raw = String(dom.titleInput.value || "").trim().slice(0, 80);
            const nextTitle =
              raw === ""
                ? ""
                : raw.toLowerCase() === `sheet ${sh.sheetNumber}`
                ? null
                : raw;
            const prevNorm = sh.title === undefined ? null : sh.title;
            if (nextTitle !== prevNorm) {
              pushUndo();
              sh.title = nextTitle;
              syncPrimaryProjectFromSheets();
              scheduleAutosave();
            }
          }
          syncSheetTitleUi(sh, dom);
        };
        dom.titleInput.addEventListener("keydown", (ev) => {
          if (ev.key === "Enter") {
            ev.preventDefault();
            if (typeof ev.stopPropagation === "function") ev.stopPropagation();
            commitTitleEdit(false);
            if (typeof dom.titleInput.blur === "function") dom.titleInput.blur();
          } else if (ev.key === "Escape") {
            ev.preventDefault();
            if (typeof ev.stopPropagation === "function") ev.stopPropagation();
            commitTitleEdit(true);
          }
        });
        dom.titleInput.addEventListener("blur", () => {
          commitTitleEdit(false);
        });
      }

      if (dom.resizeBtn) {
        const onStartResize = (ev) => {
          if (ev.cancelable) ev.preventDefault();
          if (typeof ev.stopPropagation === "function") ev.stopPropagation();
          const sh = getSheetById(sheetId);
          const rect =
            dom.card && typeof dom.card.getBoundingClientRect === "function"
              ? dom.card.getBoundingClientRect()
              : null;
          const effectiveW = getEffectiveSheetWidth(sh);
          const effectiveH = getEffectiveSharedHeight();
          sheetStartWidth =
            rect && rect.width > 0
              ? rect.width
              : effectiveW
              ? effectiveW
              : getVisibleSheets().length === 1
              ? state.lyricsPreviewFullscreen
                ? 960
                : 760
              : 360;
          sheetStartHeight =
            rect && rect.height > 0
              ? rect.height
              : effectiveH
              ? effectiveH
              : 420;
          sheetStartX = xFromEv(ev);
          sheetStartY = yFromEv(ev);
          sheetGestureStartSnap = snapshotEditor();
          resizingSheetId = sheetId;
          if (document.body?.classList) {
            document.body.classList.add("is-resizing-lyric-width");
          }
        };
        dom.resizeBtn.addEventListener("mousedown", onStartResize);
        dom.resizeBtn.addEventListener("touchstart", onStartResize, { passive: false });
      }

      if (dom.bar) {
        const onStartSwap = (ev) => {
          if (getVisibleSheets().length < 2) return;
          const target = ev.target;
          if (
            target &&
            ((dom.actions && (target === dom.minBtn || target === dom.delBtn || dom.actions.contains?.(target))) ||
              target === dom.title ||
              target === dom.titleInput ||
              dom.title?.contains?.(target))
          ) {
            return;
          }
          if (ev.cancelable) ev.preventDefault();
          sheetGestureStartSnap = snapshotEditor();
          sheetSwapMoved = false;
          draggingSwapSheetId = sheetId;
          swapStartX = xFromEv(ev);
          swapTriggeredDist = 0;
        };
        dom.bar.addEventListener("mousedown", onStartSwap);
        dom.bar.addEventListener("touchstart", onStartSwap, { passive: false });
      }

      if (dom.minBtn) {
        dom.minBtn.addEventListener("click", (ev) => {
          if (typeof ev.stopPropagation === "function") ev.stopPropagation();
          minimizeSheetById(sheetId);
        });
      }
      if (dom.delBtn) {
        dom.delBtn.addEventListener("click", (ev) => {
          if (typeof ev.stopPropagation === "function") ev.stopPropagation();
          deleteSheetById(sheetId);
        });
      }
    };

    const ensureSheetDom = (sheet) => {
      if (!sheet) return null;
      if (state.sheetDomMap[sheet.id]) {
        return state.sheetDomMap[sheet.id];
      }
      if (sheet.id === "sheet-1") {
        const card = el("sheetCard-sheet-1");
        const bar = el("sheetBar-sheet-1");
        const textarea = el("lyricsEditor");
        const resizeBtn = el("lyricWidthResizeHandle");
        const minBtn = card ? card.querySelector?.(".sheet-min-btn") || document.querySelectorAll?.(`.sheet-min-btn[data-sheet-id="sheet-1"]`)?.[0] : null;
        const delBtn = card ? card.querySelector?.(".sheet-del-btn") || document.querySelectorAll?.(`.sheet-del-btn[data-sheet-id="sheet-1"]`)?.[0] : null;
        const actions = card ? card.querySelector?.(".sheet-card-actions") : null;
        const titleBtn = bar?.querySelector?.(".sheet-card-title") || bar?.children?.[0] || null;
        let titleInput = bar?.querySelector?.(".sheet-card-title-input") || null;
        if (!titleInput && bar && typeof document.createElement === "function") {
          titleInput = document.createElement("input");
          titleInput.id = "sheetTitleInput-sheet-1";
          titleInput.type = "text";
          titleInput.maxLength = 80;
          titleInput.className = "sheet-card-title-input hidden";
          titleInput.placeholder = "Sheet 1 (leave empty for blank)";
          titleInput.setAttribute("aria-label", "Edit Sheet 1 title");
          if (typeof bar.insertBefore === "function" && actions) {
            bar.insertBefore(titleInput, actions);
          } else {
            bar.appendChild(titleInput);
          }
        }
        const dom = {
          card,
          bar,
          title: titleBtn,
          titleInput,
          actions,
          minBtn,
          delBtn,
          textarea,
          resizeBtn,
          bound: false,
        };
        state.sheetDomMap[sheet.id] = dom;
        bindSheetEvents(sheet.id, dom);
        return dom;
      }

      const card = document.createElement("div");
      card.id = `sheetCard-${sheet.id}`;
      card.className = "sheet-card";
      card.setAttribute("data-sheet-id", sheet.id);

      const bar = document.createElement("div");
      bar.id = `sheetBar-${sheet.id}`;
      bar.className = "sheet-card-bar";
      bar.title = "Click title to edit/delete, or drag bar to swap sheet position";

      const titleBtn = document.createElement("button");
      titleBtn.type = "button";
      titleBtn.className = "sheet-card-title";
      titleBtn.setAttribute("data-sheet-id", sheet.id);
      titleBtn.title = "Click to edit or clear sheet title";
      titleBtn.textContent = getSheetDisplayTitle(sheet);

      const titleInput = document.createElement("input");
      titleInput.id = `sheetTitleInput-${sheet.id}`;
      titleInput.type = "text";
      titleInput.maxLength = 80;
      titleInput.className = "sheet-card-title-input hidden";
      titleInput.placeholder = `Sheet ${sheet.sheetNumber} (leave empty for blank)`;
      titleInput.setAttribute("aria-label", `Edit Sheet ${sheet.sheetNumber} title`);

      const actions = document.createElement("div");
      actions.className = "sheet-card-actions";

      const minBtn = document.createElement("button");
      minBtn.id = `sheetMinBtn-${sheet.id}`;
      minBtn.type = "button";
      minBtn.className = "sheet-card-btn sheet-min-btn";
      minBtn.setAttribute("data-sheet-id", sheet.id);
      minBtn.title = "Minimize sheet";
      minBtn.setAttribute("aria-label", `Minimize Sheet ${sheet.sheetNumber}`);
      minBtn.textContent = "−";

      const delBtn = document.createElement("button");
      delBtn.id = `sheetDelBtn-${sheet.id}`;
      delBtn.type = "button";
      delBtn.className = "sheet-card-btn sheet-del-btn";
      delBtn.setAttribute("data-sheet-id", sheet.id);
      delBtn.title = "Delete sheet";
      delBtn.setAttribute("aria-label", `Delete Sheet ${sheet.sheetNumber}`);
      delBtn.textContent = "×";

      actions.append(minBtn, delBtn);
      bar.append(titleBtn, titleInput, actions);

      const wrap = document.createElement("div");
      wrap.className = "editor-wrap";

      const textarea = document.createElement("textarea");
      textarea.id = `lyricsEditor-${sheet.id}`;
      textarea.className = "lyrics-textarea";
      textarea.setAttribute("data-sheet-id", sheet.id);
      textarea.setAttribute("aria-label", `Sheet ${sheet.sheetNumber} lyrics editor`);
      textarea.placeholder = el("lyricsEditor")?.placeholder || "";
      textarea.value = sheet.lyricsText || "";

      const resizeBtn = document.createElement("button");
      resizeBtn.id = `lyricWidthResizeHandle-${sheet.id}`;
      resizeBtn.type = "button";
      resizeBtn.className = "lyric-width-resize-handle";
      resizeBtn.setAttribute("data-sheet-id", sheet.id);
      resizeBtn.title = `Drag left/right to resize Sheet ${sheet.sheetNumber} width, or up/down to resize all sheets' height`;
      resizeBtn.setAttribute("aria-label", `Resize Sheet ${sheet.sheetNumber} width`);
      resizeBtn.innerHTML =
        '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true"><line x1="12" y1="4" x2="4" y2="12" stroke="#f4f4f5" stroke-width="1.35" stroke-linecap="round" /><line x1="12" y1="8.5" x2="8.5" y2="12" stroke="#f4f4f5" stroke-width="1.35" stroke-linecap="round" /></svg>';

      wrap.append(textarea, resizeBtn);
      card.append(bar, wrap);

      const dom = {
        card,
        bar,
        title: titleBtn,
        titleInput,
        actions,
        minBtn,
        delBtn,
        textarea,
        resizeBtn,
        bound: false,
      };
      state.sheetDomMap[sheet.id] = dom;
      bindSheetEvents(sheet.id, dom);
      return dom;
    };

    renderSheetsStage = function renderSheetsStageImpl() {
      const stage = el("sheetsStage");
      const lyricCol = el("lyricColumn");
      const badge = el("sheetCountBadge");
      const addBtn = el("btnAddLyricSheet");
      const visible = getVisibleSheets();
      const minimized = (state.sheets || []).filter((s) => s.minimized);

      if (badge) {
        badge.textContent = `${visible.length}/3`;
      }
      if (addBtn) {
        addBtn.disabled = visible.length >= 3 && minimized.length === 0;
        addBtn.title =
          minimized.length > 0
            ? "Restore minimized lyrics sheet"
            : visible.length >= 3
            ? "Maximum 3 lyrics sheets displayed"
            : "Add another lyrics sheet side-by-side";
      }
      if (stage) {
        stage.classList.toggle("single-sheet", visible.length <= 1);
        stage.innerHTML = "";
      }
      if (lyricCol && lyricCol.style) {
        if (visible.length <= 1) {
          const singleW = getEffectiveSheetWidth(visible[0]);
          lyricCol.style.maxWidth = Number.isFinite(singleW) && singleW > 0 ? `${singleW}px` : state.lyricsPreviewFullscreen ? "960px" : "";
        } else {
          lyricCol.style.maxWidth = "100%";
        }
      }

      for (const sh of state.sheets || []) {
        const dom = ensureSheetDom(sh);
        if (!dom) continue;
        if (dom.textarea && dom.textarea.value !== (sh.lyricsText || "")) {
          dom.textarea.value = sh.lyricsText || "";
        }
        syncSheetTitleUi(sh, dom);
        if (dom.card) {
          dom.card.classList.toggle("hidden", Boolean(sh.minimized));
          dom.card.classList.toggle("active", sh.id === state.activeSheetId && !sh.minimized);
          if (dom.card.style) {
            const effW = getEffectiveSheetWidth(sh);
            if (visible.length <= 1) {
              dom.card.style.width = Number.isFinite(effW) && effW > 0 ? `${effW}px` : "";
            } else {
              dom.card.style.width = `${Number.isFinite(effW) && effW > 0 ? effW : state.lyricsPreviewFullscreen ? 680 : 420}px`;
            }
          }
          if (stage) stage.appendChild(dom.card);
        }
        if (dom.bar) {
          dom.bar.classList.toggle("hidden", Boolean(sh.minimized));
        }
      }

      for (const knownId of Object.keys(state.sheetDomMap)) {
        if (!state.sheets.some((s) => s.id === knownId) && knownId !== "sheet-1") {
          delete state.sheetDomMap[knownId];
        }
      }
      applyResponsiveSheetLayout();
    };

    function minimizeSheetById(sheetId) {
      if (getVisibleSheets().length < 2) return;
      const sh = getSheetById(sheetId);
      if (!sh || sh.minimized) return;
      pushUndo();
      sh.minimized = true;
      sh.minimizedAt = Date.now();
      if (state.activeSheetId === sheetId) {
        const rem = getVisibleSheets();
        state.activeSheetId = rem[0]?.id || state.sheets[0]?.id || "sheet-1";
      }
      syncPrimaryProjectFromSheets();
      renderSheetsStage();
      renderLockedLines();
      scheduleAutosave();
    }

    function deleteSheetById(sheetId) {
      if (getVisibleSheets().length < 2) return;
      const idx = (state.sheets || []).findIndex((s) => s.id === sheetId);
      if (idx === -1) return;
      pushUndo();
      state.sheets.splice(idx, 1);
      if (state.activeSheetId === sheetId) {
        const rem = getVisibleSheets();
        state.activeSheetId = rem[0]?.id || state.sheets[0]?.id || "sheet-1";
      }
      syncPrimaryProjectFromSheets();
      renderSheetsStage();
      renderLockedLines();
      scheduleAutosave();
    }

    function handleAddOrRestoreSheet() {
      const minimizedList = (state.sheets || [])
        .filter((s) => s.minimized)
        .sort((a, b) => (b.minimizedAt || 0) - (a.minimizedAt || 0));
      if (minimizedList.length > 0) {
        pushUndo();
        const target = minimizedList[0];
        target.minimized = false;
        target.minimizedAt = null;
        state.activeSheetId = target.id;
        syncPrimaryProjectFromSheets();
        renderSheetsStage();
        renderLockedLines();
        scheduleAutosave();
        return;
      }

      const visible = getVisibleSheets();
      if (visible.length >= 3) return;
      pushUndo();

      const mainSheet = getSheetById("sheet-1") || visible[0];
      const mainDom = mainSheet ? state.sheetDomMap[mainSheet.id] : null;
      const mainRect =
        mainDom?.card && typeof mainDom.card.getBoundingClientRect === "function"
          ? mainDom.card.getBoundingClientRect()
          : null;
      const inheritedNormalWidth =
        mainSheet && Number.isFinite(mainSheet.width) && mainSheet.width > 0
          ? mainSheet.width
          : !state.lyricsPreviewFullscreen && mainRect && mainRect.width > 0
          ? Math.round(mainRect.width)
          : 360;

      const usedNums = new Set((state.sheets || []).map((s) => Number(s.sheetNumber)));
      let nextNum = 2;
      for (const n of [1, 2, 3]) {
        if (!usedNums.has(n)) {
          nextNum = n;
          break;
        }
      }
      const nextId = `sheet-${nextNum}`;
      const newSheet = {
        id: nextId,
        sheetNumber: nextNum,
        title: null,
        lyricsText: "",
        lockedLines: [],
        width: inheritedNormalWidth,
        minimized: false,
        minimizedAt: null,
        lastSelection: { selStart: 0, selEnd: 0 },
      };
      if (state.lyricsPreviewFullscreen) {
        const fsMainW = mainSheet ? state.fullscreenSheetWidths?.[mainSheet.id] : null;
        if (Number.isFinite(fsMainW) && fsMainW > 0) {
          state.fullscreenSheetWidths[nextId] = fsMainW;
          persistFullscreenSheetsToLocalStorage();
        }
      } else if (mainSheet && (!Number.isFinite(mainSheet.width) || mainSheet.width <= 0)) {
        mainSheet.width = inheritedNormalWidth;
      }
      state.sheets.push(newSheet);
      state.activeSheetId = nextId;
      syncPrimaryProjectFromSheets();
      renderSheetsStage();
      renderLockedLines();
      const newEd = getEditorForSheet(nextId);
      if (newEd && typeof newEd.focus === "function") newEd.focus();
      scheduleAutosave();
    }

    el("btnAddLyricSheet")?.addEventListener("click", handleAddOrRestoreSheet);

    const onStagePointerMove = (ev) => {
      if (resizingSheetId) {
        const sh = getSheetById(resizingSheetId);
        if (!sh) return;
        const vis = getVisibleSheets();
        const hasX = Boolean(ev.touches?.length) || Number.isFinite(ev.clientX);
        const dx = hasX ? xFromEv(ev) - sheetStartX : 0;
        if (hasX && Math.abs(dx) >= 1) {
          const mult = vis.length === 1 ? 2 : 1;
          const maxW = getMaxSheetWidth();
          const clamped = Math.round(Math.max(200, Math.min(maxW, sheetStartWidth + dx * mult)));
          if (state.lyricsPreviewFullscreen) {
            state.fullscreenSheetWidths = { ...(state.fullscreenSheetWidths || {}), [sh.id]: clamped };
          } else {
            sh.width = clamped;
          }
        }
        const curY = yFromEv(ev);
        const hasY = Number.isFinite(curY) && Number.isFinite(sheetStartY);
        const dy = hasY ? curY - sheetStartY : 0;
        if (hasY && Math.abs(dy) >= 2) {
          const clampedH = Math.round(Math.max(150, Math.min(1200, sheetStartHeight + dy)));
          if (state.lyricsPreviewFullscreen) {
            state.fullscreenSheetHeight = clampedH;
          } else {
            state.sharedSheetHeight = clampedH;
          }
        }
        applyResponsiveSheetLayout();
        return;
      }

      if (draggingSwapSheetId) {
        const curX = xFromEv(ev);
        const visible = getVisibleSheets();
        const curVisIdx = visible.findIndex((s) => s.id === draggingSwapSheetId);
        if (curVisIdx === -1 || visible.length < 2) return;

        let swapTargetIdx = -1;
        for (let i = 0; i < visible.length; i++) {
          if (i === curVisIdx) continue;
          const dom = state.sheetDomMap[visible[i].id];
          const rect =
            dom?.card && typeof dom.card.getBoundingClientRect === "function"
              ? dom.card.getBoundingClientRect()
              : null;
          if (rect && rect.width > 0) {
            const center = rect.left + rect.width / 2;
            if ((i < curVisIdx && curX < center) || (i > curVisIdx && curX > center)) {
              swapTargetIdx = i;
              break;
            }
          }
        }
        if (swapTargetIdx === -1) {
          const dx = curX - swapStartX;
          if (dx > 50 && curVisIdx + 1 < visible.length && swapTriggeredDist <= 0) {
            swapTargetIdx = curVisIdx + 1;
            swapTriggeredDist = 1;
            swapStartX = curX;
          } else if (dx < -50 && curVisIdx - 1 >= 0 && swapTriggeredDist >= 0) {
            swapTargetIdx = curVisIdx - 1;
            swapTriggeredDist = -1;
            swapStartX = curX;
          }
        }
        if (swapTargetIdx !== -1) {
          const idA = visible[curVisIdx].id;
          const idB = visible[swapTargetIdx].id;
          const idxA = state.sheets.findIndex((s) => s.id === idA);
          const idxB = state.sheets.findIndex((s) => s.id === idB);
          if (idxA !== -1 && idxB !== -1) {
            const tmp = state.sheets[idxA];
            state.sheets[idxA] = state.sheets[idxB];
            state.sheets[idxB] = tmp;
            sheetSwapMoved = true;
            persistSheetsToLocalStorage();
            renderSheetsStage();
          }
        }
      }
    };

    const onStagePointerEnd = () => {
      if (resizingSheetId) {
        const rId = resizingSheetId;
        resizingSheetId = null;
        if (document.body?.classList) {
          document.body.classList.remove("is-resizing-lyric-width");
        }
        if (state.lyricsPreviewFullscreen) {
          persistFullscreenSheetsToLocalStorage();
        } else {
          persistSheetsToLocalStorage();
        }
        const shAfter = getSheetById(rId);
        const startSnap = sheetGestureStartSnap;
        sheetGestureStartSnap = null;
        if (!state.lyricsPreviewFullscreen && startSnap) {
          const prevSh = (startSnap.sheets || []).find((x) => x.id === rId);
          if (
            (prevSh && shAfter && prevSh.width !== shAfter.width) ||
            startSnap.sharedSheetHeight !== (state.sharedSheetHeight ?? null)
          ) {
            pushCapturedUndo(startSnap);
          }
        }
      }
      if (draggingSwapSheetId) {
        draggingSwapSheetId = null;
        swapTriggeredDist = 0;
        const startSnap = sheetGestureStartSnap;
        sheetGestureStartSnap = null;
        if (sheetSwapMoved && startSnap) {
          pushCapturedUndo(startSnap);
        }
        sheetSwapMoved = false;
      }
    };

    document.addEventListener("mousemove", onStagePointerMove);
    document.addEventListener("touchmove", onStagePointerMove, { passive: false });
    document.addEventListener("mouseup", onStagePointerEnd);
    document.addEventListener("touchend", onStagePointerEnd);

    // Ensure initial Sheet 1 & Sheet 2 DOM are wired immediately
    for (const sh of state.sheets || []) {
      ensureSheetDom(sh);
    }

    document.addEventListener("click", (e) => {
      const menu = el("lyricContextMenu");
      if (!menu.classList.contains("hidden") && !menu.contains(e.target)) {
        hideContextMenu();
      }
    });

    el("lyricContextMenu")?.addEventListener("contextmenu", (e) => {
      if (e && typeof e.preventDefault === "function") e.preventDefault();
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        if (state.exportModal && state.exportModal.open) {
          closeExportModal();
          e.stopPropagation();
          return;
        }
        if (state.artworkModalEditingField) {
          state.artworkModalEditingField = null;
          renderArtworkModalMeta();
          e.stopPropagation();
          return;
        }
        if (state.lyricsPreviewFullscreen) {
          setLyricsPreviewFullscreen(false);
        }
        hideContextMenu();
        closeArtworkModal();
        closeLyricistModal();
        return;
      }

      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        const keyLow = String(e.key || "").toLowerCase();
        if (keyLow === "z" || keyLow === "y") {
          const active = document.activeElement;
          const activeTag = String(active?.tagName || "").toUpperCase();
          const isSheetTextarea = activeTag === "TEXTAREA" && active?.classList?.contains?.("lyrics-textarea");
          const isOtherTextEntry =
            activeTag === "INPUT" ||
            activeTag === "SELECT" ||
            active?.isContentEditable ||
            (activeTag === "TEXTAREA" && !isSheetTextarea);
          if (!state.refRecorder?.open && !state.exportModal?.open && !isOtherTextEntry) {
            if (typeof e.preventDefault === "function") e.preventDefault();
            if (keyLow === "z" && !e.shiftKey) {
              performUndo();
            } else {
              performRedo();
            }
            return;
          }
        }
      }

      if (e.key === "ArrowUp" || e.key === "ArrowDown" || e.key === "ArrowLeft" || e.key === "ArrowRight") {
        const active = document.activeElement;
        const activeTag = String(active?.tagName || "").toUpperCase();
        if (
          activeTag === "INPUT" ||
          activeTag === "TEXTAREA" ||
          activeTag === "SELECT" ||
          active?.isContentEditable
        ) {
          return;
        }
        if (state.artworkHoverTarget === "thumb" || state.artworkHoverTarget === "full") {
          const cur = state.artworkCrop || { zoom: 1, panX: 0, panY: 0 };
          if (cur.zoom > 1) {
            if (e.preventDefault) e.preventDefault();
            if (!state.artworkGestureBaseline) {
              state.artworkGestureBaseline = snapshotEditor();
            }
            const step = 0.06;
            const dx = e.key === "ArrowLeft" ? step : e.key === "ArrowRight" ? -step : 0;
            const dy = e.key === "ArrowUp" ? step : e.key === "ArrowDown" ? -step : 0;
            setArtworkCrop(cur.zoom, (cur.panX || 0) + dx, (cur.panY || 0) + dy, true);
            scheduleArtworkGestureUndoCommit();
          }
        }
      }

      if (
        (e.code === "Space" || e.key === " " || e.key === "Spacebar") &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !e.repeat
      ) {
        const studioTab = el("tab-studio");
        const inLyricsTab = Boolean(studioTab && !studioTab.classList?.contains?.("hidden"));
        const hasMainAudio = state.project?.instrumental?.status === "ready";
        const blockedByModal = Boolean(
          state.exportModal?.open ||
            state.refRecorder?.open ||
            state.refRecorder?.chooserOpen
        );
        const isTypingNode = (node) => {
          if (!node || typeof node !== "object") return false;
          const tag = String(node.tagName || "").toUpperCase();
          if (tag === "TEXTAREA" || tag === "SELECT") return true;
          if (tag === "INPUT") {
            const t = String(node.type || node.getAttribute?.("type") || "text").toLowerCase();
            return ![
              "range",
              "checkbox",
              "radio",
              "button",
              "submit",
              "reset",
              "file",
              "color",
              "image",
            ].includes(t);
          }
          if (node.isContentEditable) return true;
          if (typeof node.closest === "function") {
            if (node.closest('[contenteditable="true"], [contenteditable=""], [role="textbox"]')) {
              return true;
            }
          }
          return false;
        };
        if (
          inLyricsTab &&
          hasMainAudio &&
          !blockedByModal &&
          !isTypingNode(e.target) &&
          !isTypingNode(document.activeElement)
        ) {
          if (typeof e.preventDefault === "function") e.preventDefault();
          if (typeof e.stopPropagation === "function") e.stopPropagation();
          toggleMainInstrumentalPlayRef();
          return;
        }
      }
    });

    async function writeClipboardText(txt, edOverride = null) {
      const str = typeof txt === "string" ? txt : String(txt ?? "");
      state.internalClipboard = str;
      try {
        if (window.songwriterDesktop && typeof window.songwriterDesktop.writeClipboardText === "function") {
          const ok = await window.songwriterDesktop.writeClipboardText(str);
          if (ok !== false) return true;
        }
      } catch {}
      try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
          await navigator.clipboard.writeText(str);
          return true;
        }
      } catch {}
      try {
        const helper = document.createElement("textarea");
        helper.value = str;
        helper.setAttribute("readonly", "true");
        helper.style.position = "fixed";
        helper.style.left = "-9999px";
        helper.style.top = "-9999px";
        document.body.appendChild(helper);
        helper.focus();
        helper.select();
        helper.setSelectionRange(0, str.length);
        const copied = document.execCommand("copy");
        document.body.removeChild(helper);
        (edOverride || getActiveEditor())?.focus();
        return copied;
      } catch {
        return false;
      }
    }

    const getCtxTarget = () => {
      const tid = state.contextTargetSheetId || state.activeSheetId;
      const sh = getSheetById(tid) || getActiveSheet();
      const ed = (sh && getEditorForSheet(sh.id)) || getActiveEditor();
      return { sheet: sh, editor: ed };
    };

    el("ctxCut").addEventListener("click", async () => {
      hideContextMenu();
      if (!state.project) return;
      const { sheet, editor: targetEd } = getCtxTarget();
      if (!sheet || !targetEd) return;
      const anchor = state.contextCursorPos || computeLineInsertAnchor(targetEd, sheet);
      if (anchor.selEnd <= anchor.selStart) return;
      const current = targetEd.value;
      const selected = current.slice(anchor.selStart, anchor.selEnd);
      pushUndo();
      await writeClipboardText(selected, targetEd);
      const updated = current.slice(0, anchor.selStart) + current.slice(anchor.selEnd);
      sheet.lyricsText = updated;
      sheet.lastSelection = { selStart: anchor.selStart, selEnd: anchor.selStart };
      targetEd.value = updated;
      syncPrimaryProjectFromSheets();
      targetEd.focus();
      targetEd.setSelectionRange(anchor.selStart, anchor.selStart);
      scheduleAutosave();
    });

    el("ctxCopy").addEventListener("click", async () => {
      hideContextMenu();
      const { sheet, editor: targetEd } = getCtxTarget();
      if (!targetEd) return;
      const anchor = state.contextCursorPos || computeLineInsertAnchor(targetEd, sheet);
      if (anchor.selEnd <= anchor.selStart) return;
      const selected = targetEd.value.slice(anchor.selStart, anchor.selEnd);
      targetEd.focus();
      targetEd.setSelectionRange(anchor.selStart, anchor.selEnd);
      await writeClipboardText(selected, targetEd);
    });

    el("ctxPaste").addEventListener("click", async () => {
      hideContextMenu();
      if (!state.project) return;
      const { sheet, editor: targetEd } = getCtxTarget();
      if (!sheet || !targetEd) return;
      const anchor = state.contextCursorPos || computeLineInsertAnchor(targetEd, sheet);
      let pasteText = "";
      let readFromBrowser = false;
      try {
        if (window.songwriterDesktop && typeof window.songwriterDesktop.readClipboardText === "function") {
          const deskTxt = await window.songwriterDesktop.readClipboardText();
          if (typeof deskTxt === "string") {
            pasteText = deskTxt;
            readFromBrowser = true;
          }
        }
      } catch {}
      if (!readFromBrowser) {
        try {
          if (navigator.clipboard && typeof navigator.clipboard.readText === "function") {
            pasteText = await navigator.clipboard.readText();
            readFromBrowser = true;
          }
        } catch {
          readFromBrowser = false;
        }
      }
      if (readFromBrowser) {
        if (!pasteText) {
          targetEd.focus();
          targetEd.setSelectionRange(anchor.selStart, anchor.selEnd);
          return;
        }
      } else if (state.internalClipboard) {
        pasteText = state.internalClipboard;
      }
      if (!pasteText) {
        targetEd.focus();
        targetEd.setSelectionRange(anchor.selStart, anchor.selEnd);
        if (!readFromBrowser) {
          setSaveStatus("Clipboard access blocked; use Ctrl+V");
        }
        return;
      }
      state.internalClipboard = pasteText;
      pushUndo();
      const current = targetEd.value;
      const updated = current.slice(0, anchor.selStart) + pasteText + current.slice(anchor.selEnd);
      const nextCaret = anchor.selStart + pasteText.length;
      sheet.lyricsText = updated;
      sheet.lastSelection = { selStart: nextCaret, selEnd: nextCaret };
      targetEd.value = updated;
      syncPrimaryProjectFromSheets();
      targetEd.focus();
      targetEd.setSelectionRange(nextCaret, nextCaret);
      scheduleAutosave();
    });

    el("ctxSelectAll").addEventListener("click", () => {
      hideContextMenu();
      const { sheet, editor: targetEd } = getCtxTarget();
      if (!targetEd) return;
      if (sheet) {
        sheet.lastSelection = { selStart: 0, selEnd: targetEd.value.length };
      }
      targetEd.focus();
      targetEd.setSelectionRange(0, targetEd.value.length);
    });

    el("ctxGenerateNext").addEventListener("click", () => {
      hideContextMenu();
      const { sheet, editor: targetEd } = getCtxTarget();
      const anchor = state.contextCursorPos || computeLineInsertAnchor(targetEd, sheet);
      requestAi("next_line", {
        ...anchor,
        sheetId: sheet?.id || state.activeSheetId,
        buttonLabel: "Generate next line",
        instruction: "Generate next line",
      });
    });
    el("ctxRewriteSelection").addEventListener("click", () => {
      hideContextMenu();
      const { sheet, editor: targetEd } = getCtxTarget();
      if (!targetEd) return;
      const anchor = state.contextCursorPos || computeLineInsertAnchor(targetEd, sheet);
      targetEd.focus();
      targetEd.setSelectionRange(anchor.selStart, anchor.selEnd);
      requestAi("rewrite", {
        ...anchor,
        sheetId: sheet?.id || state.activeSheetId,
        buttonLabel: "Rewrite Selection",
        instruction: "Rewrite Selection",
      });
    });
    el("ctxSuggestRhymes").addEventListener("click", () => {
      hideContextMenu();
      const { sheet, editor: targetEd } = getCtxTarget();
      if (!targetEd) return;
      const anchor = state.contextCursorPos || computeLineInsertAnchor(targetEd, sheet);
      targetEd.focus();
      targetEd.setSelectionRange(anchor.selStart, anchor.selEnd);
      requestAi("rhymes", {
        ...anchor,
        sheetId: sheet?.id || state.activeSheetId,
        buttonLabel: "Suggest Rhymes",
        instruction: "Suggest Rhymes",
      });
    });
    el("ctxLockLine").addEventListener("click", () => {
      hideContextMenu();
      const { sheet, editor: targetEd } = getCtxTarget();
      if (!targetEd) return;
      const anchor = state.contextCursorPos || computeLineInsertAnchor(targetEd, sheet);
      targetEd.focus();
      targetEd.setSelectionRange(anchor.selStart, anchor.selEnd);
      lockSelectedLines(sheet?.id || state.activeSheetId, anchor);
    });
    document.querySelectorAll(".ctx-insert-tag").forEach((btn) => {
      btn.addEventListener("click", () => {
        hideContextMenu();
        const { sheet, editor: targetEd } = getCtxTarget();
        const anchor = state.contextCursorPos || computeLineInsertAnchor(targetEd, sheet);
        insertSectionTag(
          btn.dataset.tag,
          anchor?.insertPos ?? null,
          sheet?.id || state.activeSheetId
        );
      });
    });

    function setLyricsPreviewFullscreen(enabled) {
      const next = Boolean(enabled);
      state.lyricsPreviewFullscreen = next;
      if (document.body?.classList) {
        document.body.classList.toggle("is-lyrics-fullscreen", next);
      }
      const btn = el("btnLyricsPreview");
      if (btn) {
        btn.setAttribute("aria-pressed", next ? "true" : "false");
        btn.title = next ? "Exit fullscreen lyrics Preview" : "Preview displayed lyrics sheets fullscreen";
        if (btn.classList) btn.classList.toggle("is-active", next);
      }
      if (typeof renderSheetsStage === "function") renderSheetsStage();
      if (typeof state.syncResponsiveSheetLayout === "function") state.syncResponsiveSheetLayout();
    }

    function getActiveExportTextExt() {
      const em = state.exportModal;
      if (!em) return "txt";
      if (em.defaultTextFormat === "custom") {
        const cleaned = String(em.customExt || "").replace(/^\.+/, "").replace(/[^A-Za-z0-9_-]/g, "");
        return cleaned || "txt";
      }
      return String(em.defaultTextFormat || "txt").replace(/^\.+/, "") || "txt";
    }

    function renderExportModal() {
      const em = state.exportModal;
      const modal = el("exportModal");
      if (!modal || !em) return;
      modal.classList.toggle("hidden", !em.open);
      if (!em.open) return;

      el("btnExportModeZip")?.classList.toggle("active", em.mode === "zip");
      el("btnExportModeSeparate")?.classList.toggle("active", em.mode === "separate");
      el("exportArchiveField")?.classList.toggle("hidden", em.mode !== "zip");

      const archiveInput = el("inputExportArchiveName");
      if (archiveInput && archiveInput.value !== em.archiveName) {
        archiveInput.value = em.archiveName || "";
      }
      const fmtSel = el("selectExportTextFormat");
      if (fmtSel) fmtSel.value = em.defaultTextFormat || "txt";
      const customExtInput = el("inputExportCustomExt");
      if (customExtInput) {
        customExtInput.classList.toggle("hidden", em.defaultTextFormat !== "custom");
        if (customExtInput.value !== (em.customExt || "")) {
          customExtInput.value = em.customExt || "";
        }
      }

      const items = em.items || [];
      const selectedCount = items.filter((it) => Boolean(it.include)).length;
      const allBox = el("exportSelectAll");
      if (allBox) {
        allBox.checked = items.length > 0 && selectedCount === items.length;
        allBox.indeterminate = selectedCount > 0 && selectedCount < items.length;
      }
      const sumEl = el("exportSelectedSummary");
      if (sumEl) {
        sumEl.textContent = `${selectedCount} of ${items.length} file${items.length === 1 ? "" : "s"} selected`;
      }

      const listEl = el("exportItemsList");
      if (listEl) {
        listEl.innerHTML = "";
        for (const item of items) {
          const row = document.createElement("div");
          row.className = "export-item-row";

          const cb = document.createElement("input");
          cb.type = "checkbox";
          cb.checked = Boolean(item.include);
          cb.setAttribute("aria-label", `Include ${item.label}`);
          cb.addEventListener("change", () => {
            item.include = Boolean(cb.checked);
            renderExportModal();
          });

          const main = document.createElement("div");
          main.className = "export-item-main";

          const top = document.createElement("div");
          top.className = "export-item-top";

          const kindEl = document.createElement("span");
          kindEl.className = "export-item-kind";
          kindEl.textContent = item.label || item.filename;

          const sizeEl = document.createElement("span");
          sizeEl.className = "export-item-size";
          sizeEl.textContent = item.sizeLabel || (item.isText ? "Text" : "Media");

          top.append(kindEl, sizeEl);

          const inputs = document.createElement("div");
          inputs.className = "export-item-inputs";

          const fnameInput = document.createElement("input");
          fnameInput.type = "text";
          fnameInput.className = "control export-item-filename";
          fnameInput.value = item.filename || "";
          fnameInput.setAttribute("aria-label", `Export filename for ${item.label}`);
          fnameInput.addEventListener("input", () => {
            item.filename = String(fnameInput.value || "");
            item.nameEdited = true;
          });
          inputs.appendChild(fnameInput);

          if (item.isText) {
            const extInput = document.createElement("input");
            extInput.type = "text";
            extInput.className = "control export-item-format";
            extInput.value = `.${item.format || "txt"}`;
            extInput.setAttribute("aria-label", `File extension for ${item.label}`);
            extInput.addEventListener("change", () => {
              const cleaned = String(extInput.value || "").replace(/^\.+/, "").replace(/[^A-Za-z0-9_-]/g, "") || "txt";
              item.format = cleaned;
              item.filename = replaceFileExtensionJS(item.filename, cleaned);
              fnameInput.value = item.filename;
              extInput.value = `.${cleaned}`;
            });
            inputs.appendChild(extInput);
          }

          main.append(top, inputs);
          row.append(cb, main);
          listEl.appendChild(row);
        }
      }

      const okBtn = el("btnConfirmExport");
      if (okBtn) {
        okBtn.disabled = selectedCount === 0;
      }
    }

    function renderLosslessCroppedArtworkPngBase64(imageUrl, crop) {
      if (!imageUrl || !crop || Number(crop.zoom || 1) <= 1.001) return Promise.resolve(null);
      if (typeof Image !== "function" || typeof document?.createElement !== "function") {
        return Promise.resolve(null);
      }
      return new Promise((resolve) => {
        try {
          const img = new Image();
          img.onload = () => {
            try {
              const nw = img.naturalWidth || img.width || 1024;
              const nh = img.naturalHeight || img.height || 1024;
              const side = Math.min(8192, Math.max(64, nw, nh));
              const canvas = document.createElement("canvas");
              if (!canvas || typeof canvas.getContext !== "function") {
                resolve(null);
                return;
              }
              canvas.width = side;
              canvas.height = side;
              const ctx = canvas.getContext("2d");
              if (!ctx) {
                resolve(null);
                return;
              }
              ctx.imageSmoothingEnabled = true;
              ctx.imageSmoothingQuality = "high";
              ctx.fillStyle = "#09090b";
              ctx.fillRect(0, 0, side, side);
              const fitScale = Math.min(side / nw, side / nh);
              const dw = nw * fitScale;
              const dh = nh * fitScale;
              ctx.save();
              ctx.translate(side / 2 + (Number(crop.panX) || 0) * side, side / 2 + (Number(crop.panY) || 0) * side);
              ctx.scale(Number(crop.zoom) || 1, Number(crop.zoom) || 1);
              ctx.drawImage(img, -dw / 2, -dh / 2, dw, dh);
              ctx.restore();
              if (typeof canvas.toBlob === "function") {
                canvas.toBlob(
                  async (blob) => {
                    if (!blob) {
                      try {
                        const dataUrl = canvas.toDataURL("image/png");
                        resolve((dataUrl && dataUrl.split(",")[1]) || null);
                      } catch {
                        resolve(null);
                      }
                      return;
                    }
                    try {
                      if (typeof FileReader === "function") {
                        const reader = new FileReader();
                        reader.onload = () => {
                          const res = String(reader.result || "");
                          resolve(res.split(",")[1] || null);
                        };
                        reader.onerror = () => resolve(null);
                        reader.readAsDataURL(blob);
                        return;
                      }
                      const ab = await blob.arrayBuffer();
                      const bytes = new Uint8Array(ab);
                      let bin = "";
                      for (let i = 0; i < bytes.length; i += 0x8000) {
                        bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
                      }
                      resolve(typeof btoa === "function" ? btoa(bin) : null);
                    } catch {
                      resolve(null);
                    }
                  },
                  "image/png"
                );
              } else if (typeof canvas.toDataURL === "function") {
                const dataUrl = canvas.toDataURL("image/png");
                resolve((dataUrl && dataUrl.split(",")[1]) || null);
              } else {
                resolve(null);
              }
            } catch {
              resolve(null);
            }
          };
          img.onerror = () => resolve(null);
          img.src = imageUrl;
        } catch {
          resolve(null);
        }
      });
    }

    function openExportModal() {
      if (!state.project) return;
      hideContextMenu();
      if (state.editingSheetTitleId) {
        const curDom = state.sheetDomMap?.[state.editingSheetTitleId];
        if (curDom?.titleInput && typeof curDom.titleInput.blur === "function") {
          curDom.titleInput.blur();
        }
      }
      const p = state.project;
      const liveTitle = String(el("briefTitle")?.value ?? p.brief?.title ?? "").trim();
      const songStem = sanitizeExportFilenameJS(liveTitle, "Untitled Song");
      const ext = "txt";
      const items = [];

      for (const sh of getVisibleSheets()) {
        const ed = getEditorForSheet(sh.id);
        const txt = ed ? ed.value || "" : sh.lyricsText || "";
        const disp = getSheetDisplayTitle(sh);
        items.push({
          id: `sheet:${sh.id}`,
          label: disp ? `Lyrics — ${disp}` : `Lyrics — Sheet ${sh.sheetNumber} (Blank Title)`,
          isText: true,
          include: true,
          format: ext,
          filename: resolveSheetExportFilenameJS(liveTitle, sh.sheetNumber, sh.title, ext),
          nameEdited: false,
          sizeLabel: `${txt.length} chars`,
        });
      }

      const inst = p.instrumental || {};
      if (inst.status === "ready") {
        const instName = sanitizeExportFilenameJS(inst.displayName || inst.filename || "Instrumental.wav", "Instrumental.wav");
        items.push({
          id: "instrumental:audio",
          label: `Main Instrumental — ${instName}`,
          isText: false,
          include: true,
          format: "",
          filename: instName,
          nameEdited: false,
          sizeLabel: formatBytesLabelJS(inst.sizeBytes),
        });
      }
      const instNotes = String(inst.lyricsText || "").trim();
      if (instNotes) {
        const rawInstName = String(inst.displayName || inst.filename || "Main Instrumental");
        const dotIdx = rawInstName.lastIndexOf(".");
        const instStem = dotIdx > 0 ? rawInstName.slice(0, dotIdx) : rawInstName;
        items.push({
          id: "instrumental:notes",
          label: `Main Instrumental Notes (${instStem})`,
          isText: true,
          include: true,
          format: ext,
          filename: `${sanitizeExportFilenameJS(instStem, "Main Instrumental")} - Notes.${ext}`,
          nameEdited: false,
          sizeLabel: `${instNotes.length} chars`,
        });
      }

      (p.audioReferences || []).forEach((ref, idx) => {
        if (!ref) return;
        if (ref.status === "ready") {
          const refName = sanitizeExportFilenameJS(ref.displayName || ref.filename || `Reference_${idx + 1}.wav`, `Reference_${idx + 1}.wav`);
          items.push({
            id: `ref:${ref.id}`,
            label: `Audio Reference #${idx + 1} — ${refName}`,
            isText: false,
            include: true,
            format: "",
            filename: refName,
            nameEdited: false,
            sizeLabel: formatBytesLabelJS(ref.sizeBytes),
          });
        }
        const refNotes = String(ref.lyricsText || "").trim();
        if (refNotes) {
          const rawRefName = String(ref.displayName || ref.filename || `Reference ${idx + 1}`);
          const dotIdx = rawRefName.lastIndexOf(".");
          const refStem = dotIdx > 0 ? rawRefName.slice(0, dotIdx) : rawRefName;
          items.push({
            id: `refnotes:${ref.id}`,
            label: `Reference #${idx + 1} Lyrics/Notes`,
            isText: true,
            include: true,
            format: ext,
            filename: `${sanitizeExportFilenameJS(refStem, `Reference ${idx + 1}`)} - Notes.${ext}`,
            nameEdited: false,
            sizeLabel: `${refNotes.length} chars`,
          });
        }
      });

      const img = p.imageReference;
      if (img && img.status === "ready") {
        const imgName = sanitizeExportFilenameJS(img.displayName || img.filename || "Artwork.png", "Artwork.png");
        const activeCrop =
          state.artworkCrop && Number(state.artworkCrop.zoom || 1) > 1.001
            ? state.artworkCrop
            : img.crop && Number(img.crop.zoom || 1) > 1.001
            ? img.crop
            : null;
        if (activeCrop) {
          const dotIdx = imgName.lastIndexOf(".");
          const imgStem = dotIdx > 0 ? imgName.slice(0, dotIdx) : imgName;
          const croppedName = sanitizeExportFilenameJS(`${imgStem} (Cropped).png`, "Artwork (Cropped).png");
          items.push({
            id: "image:artwork_cropped",
            label: `Album Artwork (1:1 Cropped) — ${croppedName}`,
            isText: false,
            include: true,
            format: "",
            filename: croppedName,
            nameEdited: false,
            sizeLabel: "1:1 PNG Lossless",
          });
          items.push({
            id: "image:artwork",
            label: `Album Artwork (Original Uncropped) — ${imgName}`,
            isText: false,
            include: false,
            format: "",
            filename: imgName,
            nameEdited: false,
            sizeLabel: formatBytesLabelJS(img.sizeBytes),
          });
        } else {
          items.push({
            id: "image:artwork",
            label: `Album Artwork — ${imgName}`,
            isText: false,
            include: true,
            format: "",
            filename: imgName,
            nameEdited: false,
            sizeLabel: formatBytesLabelJS(img.sizeBytes),
          });
        }
      }

      state.exportModal = {
        open: true,
        mode: "zip",
        archiveName: `${songStem}.zip`,
        archiveEdited: false,
        defaultTextFormat: "txt",
        customExt: "",
        items,
        prevFullscreen: Boolean(state.lyricsPreviewFullscreen),
      };
      const errEl = el("exportModalError");
      if (errEl) {
        errEl.textContent = "";
        errEl.classList.add("hidden");
      }
      renderExportModal();
    }
    openExportModalRef = openExportModal;

    function closeExportModal() {
      if (!state.exportModal) return;
      state.exportModal.open = false;
      el("exportModal")?.classList.add("hidden");
    }

    async function saveBlobToDevice(blob, suggestedName, mimeType = "application/octet-stream", allowPicker = true) {
      if (allowPicker && typeof window.showSaveFilePicker === "function") {
        try {
          const extMatch = String(suggestedName || "").match(/(\.[A-Za-z0-9_-]{1,16})$/);
          const extSuffix = extMatch ? extMatch[1] : "";
          const pickerOpts = { suggestedName };
          if (extSuffix) {
            pickerOpts.types = [
              {
                description: extSuffix === ".zip" ? "ZIP Archive" : "Exported File",
                accept: { [mimeType.split(";")[0] || "application/octet-stream"]: [extSuffix] },
              },
            ];
          }
          const handle = await window.showSaveFilePicker(pickerOpts);
          const writable = await handle.createWritable();
          await writable.write(blob);
          await writable.close();
          return;
        } catch (err) {
          if (err && err.name === "AbortError") throw err;
        }
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = suggestedName;
      a.style.display = "none";
      document.body?.appendChild?.(a);
      a.click();
      setTimeout(() => {
        a.remove?.();
        URL.revokeObjectURL(url);
      }, 1500);
    }

    async function confirmExportSession() {
      if (!state.project || !state.exportModal) return;
      const em = state.exportModal;
      const errEl = el("exportModalError");
      if (errEl) {
        errEl.textContent = "";
        errEl.classList.add("hidden");
      }
      const chosen = (em.items || []).filter((it) => Boolean(it.include));
      if (chosen.length === 0) {
        if (errEl) {
          errEl.textContent = "Please select at least one file to export.";
          errEl.classList.remove("hidden");
        }
        return;
      }

      const liveTitle = String(el("briefTitle")?.value ?? state.project.brief?.title ?? "").trim();
      const activeExt = getActiveExportTextExt();
      const sheetsPayload = (state.sheets || []).map((s) => {
        const ed = getEditorForSheet(s.id);
        return {
          id: s.id,
          sheetNumber: s.sheetNumber,
          title: s.title === undefined ? null : s.title,
          lyricsText: ed ? ed.value || "" : s.lyricsText || "",
          minimized: Boolean(s.minimized),
        };
      });
      const mainNotes = String(state.project.instrumental?.lyricsText || "");

      try {
        let croppedArtworkPngBase64 = null;
        if (chosen.some((it) => it.id === "image:artwork_cropped") && state.project.imageReference?.status === "ready") {
          const liveImgUrl = `/api/projects/${state.project.id}/image?t=${Date.now()}`;
          const activeCrop =
            state.artworkCrop && Number(state.artworkCrop.zoom || 1) > 1.001
              ? state.artworkCrop
              : state.project.imageReference.crop;
          croppedArtworkPngBase64 = await renderLosslessCroppedArtworkPngBase64(liveImgUrl, activeCrop);
        }

        if (em.mode === "separate" && chosen.length > 1) {
          for (const item of chosen) {
            const resp = await fetch(`/api/projects/${state.project.id}/export-bundle`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                exportMode: "separate",
                defaultTextFormat: activeExt,
                songTitle: liveTitle,
                mainInstNotes: mainNotes,
                sheets: sheetsPayload,
                ...(item.id === "image:artwork_cropped" && croppedArtworkPngBase64 ? { croppedArtworkPngBase64 } : {}),
                items: [
                  {
                    id: item.id,
                    include: true,
                    filename: item.filename,
                    format: item.format || activeExt,
                  },
                ],
              }),
            });
            if (!resp.ok) {
              const errData = await resp.json().catch(() => ({}));
              throw new Error(errData.error || `Export failed (${resp.status})`);
            }
            const blob = await resp.blob();
            await saveBlobToDevice(blob, item.filename, blob.type || "application/octet-stream", false);
          }
          closeExportModal();
          setSaveStatus(`Exported ${chosen.length} files`);
          return;
        }

        const archiveName =
          String(em.archiveName || "").trim() || `${sanitizeExportFilenameJS(liveTitle, "Untitled Song")}.zip`;
        const resp = await fetch(`/api/projects/${state.project.id}/export-bundle`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            exportMode: em.mode,
            archiveName,
            defaultTextFormat: activeExt,
            songTitle: liveTitle,
            mainInstNotes: mainNotes,
            sheets: sheetsPayload,
            ...(croppedArtworkPngBase64 ? { croppedArtworkPngBase64 } : {}),
            items: chosen.map((it) => ({
              id: it.id,
              include: true,
              filename: it.filename,
              format: it.format || activeExt,
            })),
          }),
        });
        if (!resp.ok) {
          const errData = await resp.json().catch(() => ({}));
          throw new Error(errData.error || `Export failed (${resp.status})`);
        }
        const blob = await resp.blob();
        const targetFilename =
          em.mode === "separate" && chosen.length === 1
            ? chosen[0].filename
            : archiveName.toLowerCase().endsWith(".zip")
            ? archiveName
            : `${archiveName}.zip`;
        await saveBlobToDevice(blob, targetFilename, blob.type || "application/zip", true);
        closeExportModal();
        setSaveStatus(`Exported ${targetFilename}`);
      } catch (err) {
        if (err && err.name === "AbortError") {
          return;
        }
        if (errEl) {
          errEl.textContent = err.message || "Export failed.";
          errEl.classList.remove("hidden");
        }
      }
    }

    el("btnUndo").addEventListener("click", performUndo);
    el("btnRedo").addEventListener("click", performRedo);
    el("btnSave").addEventListener("click", () => saveCurrentProject(false));
    el("btnLockSelection")?.addEventListener("click", () => lockSelectedLines());
    el("btnLyricsPreview")?.addEventListener("click", () => {
      setLyricsPreviewFullscreen(!state.lyricsPreviewFullscreen);
    });
    el("btnExportTxt").addEventListener("click", openExportModal);
    el("btnCloseExportModal")?.addEventListener("click", closeExportModal);
    el("btnCancelExport")?.addEventListener("click", closeExportModal);
    el("btnConfirmExport")?.addEventListener("click", confirmExportSession);
    el("exportModal")?.addEventListener("click", (e) => {
      if (e.target === el("exportModal")) closeExportModal();
    });
    el("btnExportModeZip")?.addEventListener("click", () => {
      if (!state.exportModal) return;
      state.exportModal.mode = "zip";
      renderExportModal();
    });
    el("btnExportModeSeparate")?.addEventListener("click", () => {
      if (!state.exportModal) return;
      state.exportModal.mode = "separate";
      renderExportModal();
    });
    el("inputExportArchiveName")?.addEventListener("input", (e) => {
      if (!state.exportModal) return;
      state.exportModal.archiveName = String(e.target.value || "");
      state.exportModal.archiveEdited = true;
    });
    const syncExportFormatToItems = () => {
      if (!state.exportModal) return;
      const ext = getActiveExportTextExt();
      for (const it of state.exportModal.items || []) {
        if (it.isText) {
          it.format = ext;
          it.filename = replaceFileExtensionJS(it.filename, ext);
        }
      }
      renderExportModal();
    };
    el("selectExportTextFormat")?.addEventListener("change", (e) => {
      if (!state.exportModal) return;
      state.exportModal.defaultTextFormat = String(e.target.value || "txt");
      syncExportFormatToItems();
    });
    el("inputExportCustomExt")?.addEventListener("input", (e) => {
      if (!state.exportModal) return;
      state.exportModal.customExt = String(e.target.value || "");
      syncExportFormatToItems();
    });
    el("exportSelectAll")?.addEventListener("change", (e) => {
      if (!state.exportModal) return;
      const checked = Boolean(e.target.checked);
      for (const it of state.exportModal.items || []) {
        it.include = checked;
      }
      renderExportModal();
    });

    document.querySelectorAll(".sec-insert-btn").forEach((btn) => {
      btn.addEventListener("click", () => insertSectionTag(btn.dataset.tag));
    });

    // Lyricist modal & dropdown bar controls
    el("btnOpenLyricist")?.addEventListener("click", () => openLyricistModal("list"));
    el("btnCloseLyricistModal")?.addEventListener("click", closeLyricistModal);
    el("lyricistModal")?.addEventListener("click", (e) => {
      if (e.target === el("lyricistModal")) closeLyricistModal();
    });
    el("btnStartCreateLyricist")?.addEventListener("click", () => openLyricistModal("form", null));
    el("btnLyricistBack")?.addEventListener("click", () => openLyricistModal("list"));

    el("inputLyricistName")?.addEventListener("input", updateLyricistFormState);
    el("inputLyricistName")?.addEventListener("change", updateLyricistFormState);
    el("inputLyricistPersonality")?.addEventListener("input", updateLyricistFormState);
    el("inputLyricistPersonality")?.addEventListener("change", updateLyricistFormState);
    el("btnPersonalityHelp")?.addEventListener("click", () => {
      el("personalityHelpBox")?.classList.toggle("hidden");
    });

    el("btnBrowseLyricist")?.addEventListener("click", openBrowseSubView);
    el("btnBrowseBack")?.addEventListener("click", () => showLyricistSubView("form"));
    el("btnBrowseTabLyrics")?.addEventListener("click", () => {
      state.browseTab = "lyrics";
      renderBrowseCandidates();
    });
    el("btnBrowseTabSongs")?.addEventListener("click", () => {
      state.browseTab = "songs";
      renderBrowseCandidates();
    });
    el("inputBrowseSearch")?.addEventListener("input", (e) => {
      state.browseSearch = String(e.target.value || "");
      renderBrowseCandidates();
    });
    el("btnBrowseUploadFiles")?.addEventListener("click", () => {
      el("inputLyricistTxtFiles")?.click();
    });
    el("btnAddOrWriteNewLyrics")?.addEventListener("click", () => {
      openNewLyricsSubView(null, "browse");
    });
    el("inputLyricistTxtFiles")?.addEventListener("change", async (e) => {
      const files = Array.from(e.target.files || []);
      await ingestLyricistFiles(files);
      e.target.value = "";
    });

    const wireDropTarget = (node) => {
      if (!node) return;
      node.addEventListener("dragover", (e) => {
        e.preventDefault();
      });
      node.addEventListener("drop", async (e) => {
        e.preventDefault();
        const files = Array.from(e.dataTransfer?.files || []);
        if (files.length > 0) {
          await ingestLyricistFiles(files);
          if (node === el("lyricistNewLyricsView") || node === el("inputNewRefText")) {
            showLyricistSubView("browse");
          }
        }
      });
    };
    wireDropTarget(el("lyricistBrowseView"));
    wireDropTarget(el("lyricistNewLyricsView"));

    el("btnBrowseConfirmApply")?.addEventListener("click", () => {
      const errEl = el("browseLyricsError");
      const chosen = (state.browseCandidates || []).filter((c) => c.checked);
      if (chosen.length === 0) {
        if (errEl) {
          errEl.textContent = "Please select or upload at least one reference item, then click Apply.";
          errEl.classList.remove("hidden");
        }
        return;
      }
      if (errEl) errEl.classList.add("hidden");
      const nextRefs = [...(state.draftLyricistRefs || [])];
      for (const c of chosen) {
        const refId = c.libraryId || c.id;
        const dup = nextRefs.some(
          (r) =>
            (r.libraryId && r.libraryId === refId) ||
            r.id === refId ||
            (r.title === c.title && r.text === c.text)
        );
        if (!dup) {
          nextRefs.push({
            id: `lref_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            libraryId: c.source !== "library" ? c.id : undefined,
            title: c.title,
            source: c.source || "file",
            text: c.text,
            vibeSummary: c.vibeSummary || "",
            ocrText: c.ocrText || "",
            imageUrl: c.imageUrl || "",
            mediaFile: c.mediaFile || "",
            lineCount: c.lineCount || countNonEmptyLines(c.text),
          });
        }
      }
      state.draftLyricistRefs = nextRefs;
      updateLyricistFormState();
      showLyricistSubView("form");
    });

    el("btnNewLyricistLyrics")?.addEventListener("click", () => openNewLyricsSubView(null, "form"));
    el("btnNewLyricsBack")?.addEventListener("click", () => {
      if (
        state.editingRefTarget?.mode === "audio_ref" ||
        state.editingRefTarget?.mode === "main_instrumental" ||
        state.newLyricsReturnView === "close"
      ) {
        closeLyricistModal();
        return;
      }
      showLyricistSubView(state.newLyricsReturnView === "browse" ? "browse" : "form");
    });
    el("inputNewRefText")?.addEventListener("input", updateAddLyricsOkState);
    el("inputNewRefText")?.addEventListener("change", updateAddLyricsOkState);

    el("btnNewLyricsConfirmOk")?.addEventListener("click", async () => {
      const target = state.editingRefTarget;
      const rawTxt = String(el("inputNewRefText")?.value || "");
      const txt = rawTxt.trim().slice(0, 24000);
      const errEl = el("newLyricsError");
      const allowEmptyClear = Boolean(
        target && (target.mode === "audio_ref" || target.mode === "main_instrumental") && target.hadText
      );
      if (!txt && !allowEmptyClear) {
        if (errEl) {
          errEl.textContent = "Please write or paste reference lyrics before clicking OK.";
          errEl.classList.remove("hidden");
        }
        return;
      }
      if (errEl) errEl.classList.add("hidden");

      const autoTitle = deriveLyricsTitle(txt, "New lyrics");

      try {
        if (target && target.mode === "main_instrumental" && state.project) {
          const exactTxt = txt ? rawTxt.slice(0, 24000) : "";
          const prevTxt = String(state.project.instrumental?.lyricsText || "");
          if (exactTxt !== prevTxt) pushUndo();
          const updatedProj = await apiJson(`/api/projects/${state.project.id}/instrumental`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ lyricsText: exactTxt }),
          });
          if (updatedProj && updatedProj.instrumental) {
            state.project.instrumental = updatedProj.instrumental;
          } else {
            state.project.instrumental = { ...(state.project.instrumental || {}), lyricsText: exactTxt };
          }
          renderMainInstrumentalCard();
          closeLyricistModal();
          return;
        }

        if (target && target.mode === "audio_ref" && state.project) {
          const exactTxt = txt ? rawTxt.slice(0, 24000) : "";
          const prevRef = (state.project.audioReferences || []).find((r) => r.id === target.id);
          if (exactTxt !== String(prevRef?.lyricsText || "")) pushUndo();
          const updatedProj = await apiJson(`/api/projects/${state.project.id}/references/${target.id}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ lyricsText: exactTxt }),
          });
          if (updatedProj && Array.isArray(updatedProj.audioReferences)) {
            state.project = updatedProj;
          } else {
            state.project.audioReferences = (state.project.audioReferences || []).map((r) =>
              r.id === target.id ? { ...r, lyricsText: exactTxt } : r
            );
          }
          renderAudioReferences();
          closeLyricistModal();
          return;
        }

        if (target && target.mode === "library") {
          const existingLib =
            (state.browseCandidates || []).find((c) => c.id === target.id) ||
            (state.savedLyricistRefs || []).find((r) => r.id === target.id);
          const nextTitle = existingLib?.fileName || existingLib?.title || autoTitle;
          let updatedItem = {
            ...(existingLib || {}),
            id: target.id,
            title: nextTitle,
            text: txt,
            lineCount: countNonEmptyLines(txt),
          };
          if (String(target.id).startsWith("libref_")) {
            updatedItem = await apiJson(`/api/lyricist-references/${target.id}`, {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ title: nextTitle, text: txt }),
            });
          }
          state.savedLyricistRefs = (state.savedLyricistRefs || []).map((r) =>
            r.id === updatedItem.id ? updatedItem : r
          );
          state.browseCandidates = (state.browseCandidates || []).map((c) =>
            c.id === updatedItem.id ? { ...updatedItem, checked: c.checked } : c
          );
          state.draftLyricistRefs = (state.draftLyricistRefs || []).map((r) =>
            r.libraryId === updatedItem.id || r.id === updatedItem.id
              ? { ...r, title: updatedItem.title, text: txt, lineCount: countNonEmptyLines(txt) }
              : r
          );
          state.editingRefTarget = null;
          state.editingDraftRefIndex = null;
          updateLyricistFormState();
          renderBrowseCandidates();
          showLyricistSubView(state.newLyricsReturnView === "browse" ? "browse" : "form");
          return;
        }

        if (target && target.mode === "draft" && state.draftLyricistRefs[target.index]) {
          const existingDraft = state.draftLyricistRefs[target.index];
          const nextTitle = existingDraft.fileName || existingDraft.title || autoTitle;
          if (existingDraft.libraryId && String(existingDraft.libraryId).startsWith("libref_")) {
            const updatedLib = await apiJson(`/api/lyricist-references/${existingDraft.libraryId}`, {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ title: nextTitle, text: txt }),
            });
            state.savedLyricistRefs = (state.savedLyricistRefs || []).map((r) =>
              r.id === updatedLib.id ? updatedLib : r
            );
          }
          state.draftLyricistRefs[target.index] = {
            ...existingDraft,
            title: nextTitle,
            text: txt,
            lineCount: countNonEmptyLines(txt),
          };
          state.editingRefTarget = null;
          state.editingDraftRefIndex = null;
          updateLyricistFormState();
          showLyricistSubView("form");
          return;
        }

        // Creating brand-new manual lyrics reference
        const created = await apiJson("/api/lyricist-references", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: autoTitle, source: "manual", text: txt }),
        });
        state.savedLyricistRefs = [
          created,
          ...(state.savedLyricistRefs || []).filter((r) => r.id !== created.id),
        ];

        if (state.newLyricsReturnView === "browse") {
          state.browseCandidates = [
            { ...created, checked: true },
            ...(state.browseCandidates || []),
          ];
          state.browseTab = "lyrics";
          state.editingRefTarget = null;
          state.editingDraftRefIndex = null;
          renderBrowseCandidates();
          showLyricistSubView("browse");
        } else {
          state.draftLyricistRefs = [
            ...(state.draftLyricistRefs || []),
            {
              id: `lref_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
              libraryId: created.id,
              title: created.title,
              source: created.source || "manual",
              text: created.text,
              lineCount: created.lineCount || countNonEmptyLines(txt),
            },
          ];
          state.editingRefTarget = null;
          state.editingDraftRefIndex = null;
          updateLyricistFormState();
          showLyricistSubView("form");
        }
      } catch (err) {
        if (errEl) {
          errEl.textContent = err.message || "Could not save reference lyrics.";
          errEl.classList.remove("hidden");
        }
      }
    });

    el("btnSaveLyricist")?.addEventListener("click", async () => {
      const name = (el("inputLyricistName")?.value || "").trim().slice(0, 80);
      const personality = (el("inputLyricistPersonality")?.value || "").trim();
      const refs = state.draftLyricistRefs || [];
      const joinedSamples = refs.map((r) => r.text).join("\n\n").trim();
      const errEl = el("lyricistFormError");
      if (!name) {
        if (errEl) {
          errEl.textContent = "Please enter a Name for your Lyricist.";
          errEl.classList.remove("hidden");
        }
        return;
      }
      if (!personality && refs.length === 0) {
        if (errEl) {
          errEl.textContent = "Please describe Personality or add reference lyrics.";
          errEl.classList.remove("hidden");
        }
        return;
      }
      if (errEl) errEl.classList.add("hidden");
      const preSnap = snapshotEditor();
      try {
        const payload = {
          name,
          personality,
          styleNotes: personality,
          referenceLyrics: refs,
          sampleLyrics: joinedSamples,
        };
        let saved;
        if (state.editingLyricistId) {
          saved = await apiJson(`/api/lyricists/${state.editingLyricistId}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          });
          state.lyricists = state.lyricists.map((l) => (l.id === saved.id ? saved : l));
        } else {
          saved = await apiJson("/api/lyricists", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          });
          state.lyricists = [saved, ...state.lyricists];
          if (state.project) {
            state.project.activeLyricistId = saved.id;
            state.project.activeLyricistIds = [saved.id];
            await saveCurrentProject(false);
          }
        }
        renderLyricistButton();
        pushCapturedUndo(preSnap);
        openLyricistModal("list");
      } catch (err) {
        if (errEl) {
          errEl.textContent = err.message;
          errEl.classList.remove("hidden");
        }
      }
    });

    const wireDockScrollbar = () => {
      const row = el("dockChipsRow");
      const track = el("dockScrollTrack");
      const thumb = el("dockScrollThumb");
      if (!row || !track || !thumb) return;

      const sync = () => {
        const sw = row.scrollWidth || 0;
        const cw = row.clientWidth || 0;
        if (sw <= cw + 1) {
          thumb.style.width = "100%";
          thumb.style.left = "0%";
          return;
        }
        const visibleRatio = Math.max(0.18, Math.min(1, cw / sw));
        const maxScroll = Math.max(1, sw - cw);
        const scrollRatio = Math.max(0, Math.min(1, (row.scrollLeft || 0) / maxScroll));
        const thumbPct = visibleRatio * 100;
        const leftPct = scrollRatio * (100 - thumbPct);
        thumb.style.width = `${thumbPct.toFixed(2)}%`;
        thumb.style.left = `${leftPct.toFixed(2)}%`;
      };

      let dragging = false;
      let dragStartX = 0;
      let dragStartScrollLeft = 0;

      const clientXFrom = (ev) =>
        ev.touches && ev.touches.length ? ev.touches[0].clientX : Number(ev.clientX || 0);

      const getRect = () =>
        typeof track.getBoundingClientRect === "function"
          ? track.getBoundingClientRect()
          : { left: 0, width: row.clientWidth || 320 };

      const onStart = (ev) => {
        const sw = row.scrollWidth || 0;
        const cw = row.clientWidth || 0;
        if (sw <= cw) return;
        if (ev.cancelable) ev.preventDefault();
        const x = clientXFrom(ev);
        const rect = getRect();
        const trackW = Math.max(1, rect.width || cw || 320);
        if (ev.target === track) {
          const ratio = Math.max(0, Math.min(1, (x - (rect.left || 0)) / trackW));
          row.scrollLeft = ratio * Math.max(0, sw - cw);
          sync();
        }
        dragging = true;
        dragStartX = x;
        dragStartScrollLeft = row.scrollLeft || 0;
        track.classList.add("is-dragging");
      };

      const onMove = (ev) => {
        if (!dragging) return;
        const sw = row.scrollWidth || 0;
        const cw = row.clientWidth || 0;
        const maxScroll = Math.max(0, sw - cw);
        if (maxScroll <= 0) return;
        const rect = getRect();
        const trackW = Math.max(1, rect.width || cw || 320);
        const thumbPx = Math.max(24, (cw / Math.max(1, sw)) * trackW);
        const usableTrack = Math.max(1, trackW - thumbPx);
        const dx = clientXFrom(ev) - dragStartX;
        row.scrollLeft = Math.max(0, Math.min(maxScroll, dragStartScrollLeft + (dx / usableTrack) * maxScroll));
        sync();
      };

      const onEnd = () => {
        if (!dragging) return;
        dragging = false;
        track.classList.remove("is-dragging");
      };

      track.addEventListener("mousedown", onStart);
      track.addEventListener("touchstart", onStart, { passive: false });
      document.addEventListener("mousemove", onMove);
      document.addEventListener("touchmove", onMove, { passive: false });
      document.addEventListener("mouseup", onEnd);
      document.addEventListener("touchend", onEnd);
      row.addEventListener("scroll", sync);
      row.addEventListener(
        "wheel",
        (ev) => {
          if (Math.abs(ev.deltaY) > Math.abs(ev.deltaX)) {
            row.scrollLeft = Math.max(0, (row.scrollLeft || 0) + ev.deltaY);
            sync();
          }
        },
        { passive: true }
      );
      window.addEventListener("resize", sync);
      state.syncDockScrollbar = sync;
      sync();
    };
    wireDockScrollbar();

    const resizeAutoExpandTextarea = (node) => {
      if (!node || !node.style) return;
      node.style.height = "auto";
      const h = Number(node.scrollHeight || 0);
      if (h > 0) node.style.height = `${Math.max(54, h)}px`;
    };

    const handleAddCustomButton = async () => {
      const labelEl = el("inputCustomBtnLabel");
      const instrEl = el("inputCustomBtnInstruction");
      const errEl = el("customButtonsError");
      const label = String(labelEl?.value || "").trim().slice(0, 64);
      const instruction = String(instrEl?.value || "").trim().slice(0, 24000);
      if (!label) {
        if (errEl) {
          errEl.textContent = "Please enter a Title first.";
          errEl.classList.remove("hidden");
        }
        return;
      }
      if (errEl) errEl.classList.add("hidden");
      const editTarget = state.editingButtonTarget || (state.editingCustomButtonId ? { kind: "custom", id: state.editingCustomButtonId } : null);
      const preSnap = snapshotEditor();
      try {
        if (editTarget?.kind === "default") {
          const item = state.defaultAiButtons?.[editTarget.id];
          if (item) {
            item.history = [
              ...(item.history || []),
              { label: item.label, instruction: item.instruction, edited: Boolean(item.edited) },
            ].slice(-40);
            item.label = label;
            item.instruction = instruction;
            item.edited = true;
            saveDefaultAiButtonsState();
            syncDefaultAiButtonChipDom();
          }
        } else if (editTarget?.kind === "custom") {
          const editId = editTarget.id;
          const existing = (state.customButtons || []).find((b) => b.id === editId);
          const nextHistory = [
            ...((existing && existing.history) || []),
            existing
              ? { label: existing.label, instruction: existing.instruction, edited: Boolean(existing.edited) }
              : null,
          ]
            .filter(Boolean)
            .slice(-40);
          const initLabel = existing?.initialLabel || existing?.label || label;
          const initInstr =
            existing && typeof existing.initialInstruction === "string"
              ? existing.initialInstruction
              : existing?.instruction || instruction;
          const resp = await apiJson(`/api/custom-buttons/${editId}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              label,
              instruction,
              initialLabel: initLabel,
              initialInstruction: initInstr,
              edited: true,
              history: nextHistory,
            }),
          });
          if (Array.isArray(resp.buttons)) {
            state.customButtons = resp.buttons.map(normalizeCustomButtonEntry).filter(Boolean);
          } else {
            state.customButtons = (state.customButtons || []).map((b) =>
              b.id === editId
                ? {
                    ...b,
                    label,
                    instruction,
                    initialLabel: initLabel,
                    initialInstruction: initInstr,
                    edited: true,
                    history: nextHistory,
                  }
                : b
            );
          }
        } else {
          const created = await apiJson("/api/custom-buttons", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ label, instruction }),
          });
          const normalized = normalizeCustomButtonEntry(created);
          if (normalized) {
            state.customButtons = [...(state.customButtons || []), normalized];
          }
        }
        pushCapturedUndo(preSnap);
        if (labelEl) labelEl.value = "";
        if (instrEl) {
          instrEl.value = "";
          if (instrEl.style) instrEl.style.height = "";
        }
        state.editingCustomButtonId = null;
        state.editingButtonTarget = null;
        renderCustomButtons();
        closeDropdown();
      } catch (err) {
        if (errEl) {
          errEl.textContent = err.message || "Could not save custom button.";
          errEl.classList.remove("hidden");
        }
      }
    };
    el("btnAddCustomAiButton")?.addEventListener("click", handleAddCustomButton);
    el("inputCustomBtnLabel")?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        handleAddCustomButton();
      }
    });
    el("inputCustomBtnInstruction")?.addEventListener("input", (e) => {
      resizeAutoExpandTextarea(e.target);
    });
    el("inputCustomBtnInstruction")?.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        handleAddCustomButton();
      }
    });

    el("btnToggleCowriterDropdown").addEventListener("click", () => {
      hideAiButtonHoldMenu();
      const dropdown = el("cowriterDropdown");
      if (dropdown.classList.contains("hidden") || state.editingButtonTarget || state.editingCustomButtonId) {
        if (state.editingButtonTarget || state.editingCustomButtonId) {
          state.editingCustomButtonId = null;
          state.editingButtonTarget = null;
          const labelEl = el("inputCustomBtnLabel");
          const instrEl = el("inputCustomBtnInstruction");
          if (labelEl) labelEl.value = "";
          if (instrEl) {
            instrEl.value = "";
            if (instrEl.style) instrEl.style.height = "";
          }
        }
        const submitBtn = el("btnAddCustomAiButton");
        if (submitBtn) submitBtn.textContent = "+ Add Button";
        renderCustomButtons();
        openDropdown();
      } else {
        closeDropdown();
      }
    });
    el("btnCloseDropdown").addEventListener("click", closeDropdown);

    el("btnMinimizeDock")?.addEventListener("click", (e) => {
      e.stopPropagation();
      minimizeDockToMagicCircle();
    });

    const magicBtn = el("floatingMagicDockBtn");
    if (magicBtn) {
      let draggingMagic = false;
      let movedMagic = false;
      let suppressMagicClick = false;
      let magicStartX = 0;
      let magicStartY = 0;
      let magicOrigLeft = 0;
      let magicOrigTop = 0;

      const coordsFromEvent = (ev) => {
        if (ev.touches && ev.touches.length) {
          return { x: ev.touches[0].clientX, y: ev.touches[0].clientY };
        }
        return { x: Number(ev.clientX || 0), y: Number(ev.clientY || 0) };
      };

      const onMagicStart = (ev) => {
        if (ev.cancelable) ev.preventDefault();
        const pt = coordsFromEvent(ev);
        const rect = typeof magicBtn.getBoundingClientRect === "function" ? magicBtn.getBoundingClientRect() : null;
        const fallback = state.magicCirclePos || {
          left: (Number(window.innerWidth) || 1280) / 2 - 22,
          top: (Number(window.innerHeight) || 720) - 106,
        };
        magicOrigLeft =
          rect && rect.width > 0 ? rect.left : (parseFloat(magicBtn.style.left) || fallback.left);
        magicOrigTop =
          rect && rect.height > 0 ? rect.top : (parseFloat(magicBtn.style.top) || fallback.top);
        magicStartX = pt.x;
        magicStartY = pt.y;
        draggingMagic = true;
        movedMagic = false;
        suppressMagicClick = false;
        magicBtn.classList.add("is-dragging");
      };

      const onMagicMove = (ev) => {
        if (!draggingMagic) return;
        const pt = coordsFromEvent(ev);
        const dx = pt.x - magicStartX;
        const dy = pt.y - magicStartY;
        if (Math.hypot(dx, dy) > 4) {
          movedMagic = true;
          suppressMagicClick = true;
        }
        applyMagicCirclePos({
          left: magicOrigLeft + dx,
          top: magicOrigTop + dy,
        });
      };

      const onMagicEnd = () => {
        if (!draggingMagic) return;
        draggingMagic = false;
        magicBtn.classList.remove("is-dragging");
        if (movedMagic) {
          setTimeout(() => {
            suppressMagicClick = false;
          }, 60);
        }
        movedMagic = false;
      };

      magicBtn.addEventListener("mousedown", onMagicStart);
      magicBtn.addEventListener("touchstart", onMagicStart, { passive: false });
      document.addEventListener("mousemove", onMagicMove);
      document.addEventListener("touchmove", onMagicMove, { passive: false });
      document.addEventListener("mouseup", onMagicEnd);
      document.addEventListener("touchend", onMagicEnd);
      magicBtn.addEventListener("click", () => {
        if (suppressMagicClick) {
          suppressMagicClick = false;
          return;
        }
        restoreDockFromMagicCircle();
      });
    }

    document.querySelectorAll(".mode-chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".mode-chip").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        state.activeMode = btn.dataset.mode || "continue";
      });
    });

    // Independent horizontal width resize along the AI magic rectangle itself (never alters lyrics sheets)
    const dockElForResize = el("cowriterDock");
    if (dockElForResize) {
      let resizingDockWidth = false;
      let dockStartX = 0;
      let dockStartW = 760;
      let dockDir = 1;

      const onDockResizeStart = (ev) => {
        const tgt = ev.target;
        if (tgt && tgt !== dockElForResize) {
          const tag = String(tgt.tagName || "").toUpperCase();
          if (tag === "BUTTON" || tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || tag === "A") {
            return;
          }
          const chipsRow = el("dockChipsRow");
          const scrollTrack = el("dockScrollTrack");
          if ((chipsRow && chipsRow.contains?.(tgt)) || (scrollTrack && scrollTrack.contains?.(tgt))) {
            return;
          }
        }
        if (ev.cancelable) ev.preventDefault();
        const anchorEl = el("dockAnchor");
        const rect =
          (anchorEl && typeof anchorEl.getBoundingClientRect === "function" ? anchorEl.getBoundingClientRect() : null) ||
          (typeof dockElForResize.getBoundingClientRect === "function" ? dockElForResize.getBoundingClientRect() : null);
        dockStartW = rect && rect.width > 0 ? rect.width : Number(state.dockWidth) || 760;
        dockStartX = xFromEv(ev);
        if (rect && rect.width > 0) {
          const midX = rect.left + rect.width / 2;
          dockDir = dockStartX < midX ? -1 : 1;
        } else {
          dockDir = 1;
        }
        resizingDockWidth = true;
        if (document.body?.classList) {
          document.body.classList.add("is-resizing-dock-width");
        }
      };

      const onDockResizeMove = (ev) => {
        if (!resizingDockWidth) return;
        const centerStage = el("centerStage");
        const stageRect =
          centerStage && typeof centerStage.getBoundingClientRect === "function"
            ? centerStage.getBoundingClientRect()
            : null;
        const maxDockW =
          stageRect && stageRect.width > 200
            ? Math.min(920, Math.floor(stageRect.width - 32))
            : 920;
        const dx = xFromEv(ev) - dockStartX;
        const nextW = Math.round(Math.max(300, Math.min(maxDockW, dockStartW + dx * 2 * dockDir)));
        state.dockWidth = nextW;
        const anchorEl = el("dockAnchor");
        if (anchorEl?.style) {
          anchorEl.style.maxWidth = `${nextW}px`;
        }
        if (typeof state.syncDockScrollbar === "function") {
          state.syncDockScrollbar();
        }
      };

      const onDockResizeEnd = () => {
        if (!resizingDockWidth) return;
        resizingDockWidth = false;
        if (document.body?.classList) {
          document.body.classList.remove("is-resizing-dock-width");
        }
      };

      dockElForResize.addEventListener("mousedown", onDockResizeStart);
      dockElForResize.addEventListener("touchstart", onDockResizeStart, { passive: false });
      document.addEventListener("mousemove", onDockResizeMove);
      document.addEventListener("touchmove", onDockResizeMove, { passive: false });
      document.addEventListener("mouseup", onDockResizeEnd);
      document.addEventListener("touchend", onDockResizeEnd);
    }

    document.querySelectorAll(".dock-chip").forEach((btn) => {
      const action = btn.dataset?.action || "";
      if (action) {
        attachAiButtonHoldHandlers(btn, () => ({ kind: "default", id: action }));
      }
      btn.addEventListener("click", (e) => {
        if (state.aiBtnHoldTriggered) {
          state.aiBtnHoldTriggered = false;
          if (typeof e?.preventDefault === "function") e.preventDefault();
          if (typeof e?.stopPropagation === "function") e.stopPropagation();
          return;
        }
        hideAiButtonHoldMenu();
        const mode = btn.dataset.action || "continue";
        const editedEntry = state.defaultAiButtons?.[mode];
        if (editedEntry && editedEntry.edited) {
          state.activeMode = "custom";
          const anchor = computeLineInsertAnchor(getActiveEditor());
          requestAi("custom", {
            ...anchor,
            sheetId: state.activeSheetId,
            buttonLabel: editedEntry.label || mode,
            buttonInstruction: editedEntry.instruction || "",
          });
          return;
        }
        state.activeMode = mode;
        document.querySelectorAll(".mode-chip").forEach((b) => {
          b.classList.toggle("active", b.dataset.mode === mode);
        });
        const labelMap = {
          continue: "Continue",
          rewrite: "Rewrite Selection",
          rhymes: "Suggest Rhymes",
          hook: "Write Hook",
          shorten: "Shorten",
          emotion: "Adjust Emotion",
        };
        const anchor = computeLineInsertAnchor(getActiveEditor());
        requestAi(mode, {
          ...anchor,
          sheetId: state.activeSheetId,
          buttonLabel: labelMap[mode] || mode,
          instruction: labelMap[mode] || mode,
        });
      });
    });

    el("btnAiHoldEdit")?.addEventListener("click", () => {
      const target = state.aiBtnHoldMenu;
      if (!target) return;
      const rec = getHeldAiButtonRecord(target.kind, target.id);
      if (!rec) return;
      openAiButtonEditor({
        kind: target.kind,
        id: target.id,
        label: rec.label || "",
        instruction: rec.instruction || "",
      });
    });
    el("btnAiHoldReset")?.addEventListener("click", () => handleResetHeldAiButton());
    el("btnAiHoldDelete")?.addEventListener("click", () => handleDeleteHeldAiButton());
    el("btnAiHoldUndo")?.addEventListener("click", () => handleUndoHeldAiButton());
    document.addEventListener("mousedown", (e) => {
      if (!state.aiBtnHoldMenu) return;
      const menuEl = el("aiButtonHoldMenu");
      if (menuEl && e?.target && typeof menuEl.contains === "function" && menuEl.contains(e.target)) {
        return;
      }
      hideAiButtonHoldMenu();
    });
    document.addEventListener("keydown", (e) => {
      if (e?.key === "Escape" && state.aiBtnHoldMenu) {
        hideAiButtonHoldMenu();
      }
    });

    el("btnDockSend").addEventListener("click", () => {
      const promptTxt = String(el("aiInstruction")?.value || "").trim();
      const anchor = computeLineInsertAnchor(getActiveEditor());
      requestAi(promptTxt ? "prompt" : state.activeMode, anchor);
    });
    el("aiInstruction").addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        const promptTxt = String(el("aiInstruction")?.value || "").trim();
        const anchor = computeLineInsertAnchor(getActiveEditor());
        requestAi(promptTxt ? "prompt" : state.activeMode, anchor);
      }
    });

    document.querySelectorAll(".seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".seg-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        state.numAlternatives = Number(btn.dataset.alts) || 1;
      });
    });

    el("btnClearSuggestions")?.addEventListener("click", () => {
      state.suggestions = [];
      renderSuggestions();
    });

    // Projects & brief
    el("projectSelect").addEventListener("change", (e) => loadProject(e.target.value));
    el("btnNewProject").addEventListener("click", async () => {
      if (window.SongwriterSessions && typeof window.SongwriterSessions.openDashboard === "function") {
        await window.SongwriterSessions.openDashboard("create");
        return;
      }
      const created = await apiJson("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "" }),
      });
      await refreshProjectList(created.id);
      await loadProject(created.id);
    });

    const commitBriefTitle = async () => {
      if (!state.project) return;
      const cleanTitle = (el("briefTitle").value || state.project.brief.title || "").trim();
      if (cleanTitle !== String(state.project.brief.title || "")) {
        pushUndo();
      }
      el("briefTitle").value = cleanTitle;
      state.project.brief.title = cleanTitle;
      renderTitleLockSummary();
      await saveCurrentProject(false);
    };

    const clearBriefTitle = async () => {
      if (!state.project) return;
      if (String(state.project.brief.title || "") !== "") {
        pushUndo();
      }
      el("briefTitle").value = "";
      state.project.brief.title = "";
      renderTitleLockSummary();
      if (typeof el("briefTitle").focus === "function") el("briefTitle").focus();
      await saveCurrentProject(false);
    };

    el("briefTitle").addEventListener("keydown", async (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        await commitBriefTitle();
        e.target.blur();
      }
    });
    el("btnClearTitleLock").addEventListener("click", clearBriefTitle);

    const commitManualTempoAndKey = async () => {
      if (!state.project) return;
      const cleanBpm = (el("inputManualBpm").value || state.project.instrumental.manualBpm || "")
        .trim()
        .replace(/\s*bpm$/i, "");
      const cleanKey = (el("inputManualKey").value || state.project.instrumental.manualKey || "").trim();
      if (
        cleanBpm !== String(state.project.instrumental.manualBpm || "") ||
        cleanKey !== String(state.project.instrumental.manualKey || "")
      ) {
        pushUndo();
      }
      el("inputManualBpm").value = cleanBpm;
      el("inputManualKey").value = cleanKey;
      state.project.instrumental.manualBpm = cleanBpm;
      state.project.instrumental.manualKey = cleanKey;
      renderTempoKeySummary();
      await saveCurrentProject(false);
    };

    const clearManualBpm = async () => {
      if (!state.project) return;
      if (String(state.project.instrumental.manualBpm || "") !== "") {
        pushUndo();
      }
      el("inputManualBpm").value = "";
      state.project.instrumental.manualBpm = "";
      renderTempoKeySummary();
      if (typeof el("inputManualBpm").focus === "function") el("inputManualBpm").focus();
      await saveCurrentProject(false);
    };

    const clearManualKey = async () => {
      if (!state.project) return;
      if (String(state.project.instrumental.manualKey || "") !== "") {
        pushUndo();
      }
      el("inputManualKey").value = "";
      state.project.instrumental.manualKey = "";
      renderTempoKeySummary();
      if (typeof el("inputManualKey").focus === "function") el("inputManualKey").focus();
      await saveCurrentProject(false);
    };

    el("btnClearBpmLock").addEventListener("click", clearManualBpm);
    el("btnClearKeyLock").addEventListener("click", clearManualKey);

    el("inputManualBpm").addEventListener("keydown", async (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        await commitManualTempoAndKey();
        e.target.blur();
      }
    });
    el("inputManualKey").addEventListener("keydown", async (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        await commitManualTempoAndKey();
        e.target.blur();
      }
    });

    // Audio upload & remove + Main Instrumental card interactive controls
    el("audioFileInput").addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file || !state.project) return;
      const preSnap = snapshotEditor();
      el("audioStatus").classList.remove("hidden");
      el("audioStatus").textContent = "Analyzing BPM/Key & saving instrumental to D:...";
      try {
        if (isFoobarEngineActive() && state.foobarPlayback?.activeSourceKey === "instrumental") {
          await foobarApiPost("/api/playback/stop").catch(() => {});
        }
        const analysis = await analyzeAudioReferenceFile(file);
        const headers = {
          "X-Filename": encodeURIComponent(file.name),
          "X-Audio-Type": file.type || "application/octet-stream",
        };
        if (analysis) {
          headers["X-Instrumental-Analysis"] = encodeURIComponent(JSON.stringify(analysis));
        }
        const resp = await fetch(`/api/projects/${state.project.id}/instrumental`, {
          method: "POST",
          headers,
          body: file,
        });
        const data = await resp.json();
        if (!resp.ok) throw new Error(data.error || "Upload failed");
        state.project = data;
        renderProject();
        pushCapturedUndo(preSnap);
      } catch (err) {
        el("audioStatus").textContent = `Upload error: ${err.message}`;
      } finally {
        e.target.value = "";
      }
    });

    el("btnRemoveAudio").addEventListener("click", async () => {
      if (!state.project) return;
      const preSnap = snapshotEditor();
      try {
        const updated = await apiJson(`/api/projects/${state.project.id}/instrumental`, {
          method: "DELETE",
        });
        state.project = updated;
        state.loopEnabled = false;
        renderProject();
        pushCapturedUndo(preSnap);
        await refreshFoobarEngineStatus();
      } catch (err) {
        el("audioStatus").textContent = `Remove error: ${err.message}`;
      }
    });

    el("btnMainCardLyrics")?.addEventListener("click", openMainInstrumentalLyricsModal);

    let committingMainVibe = false;
    const commitMainInstrumentalVibe = async () => {
      if (committingMainVibe || !state.editingMainVibe || !state.project) return;
      committingMainVibe = true;
      const vibeInput = el("mainCardVibeInput");
      const nextVal = String(vibeInput?.value || "").trim().slice(0, 300);
      state.editingMainVibe = false;
      if (!nextVal) {
        renderMainInstrumentalCard();
        committingMainVibe = false;
        return;
      }
      const prevVal = String(state.project.instrumental?.vibeSummary || "").trim();
      if (nextVal !== prevVal || !state.project.instrumental?.userLockedVibe) {
        pushUndo();
      }
      state.project.instrumental = {
        ...(state.project.instrumental || {}),
        vibeSummary: nextVal,
        userLockedVibe: true,
        analysis: {
          ...((state.project.instrumental && state.project.instrumental.analysis) || {}),
          vibeSummary: nextVal,
        },
      };
      renderMainInstrumentalCard();
      try {
        const updated = await apiJson(`/api/projects/${state.project.id}/instrumental`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ vibeSummary: nextVal, userLockedVibe: true }),
        });
        if (updated && updated.instrumental) {
          state.project.instrumental = updated.instrumental;
          renderMainInstrumentalCard();
        }
      } catch {}
      committingMainVibe = false;
    };

    el("mainCardVibeBtn")?.addEventListener("click", () => {
      const inst = state.project?.instrumental;
      if (!inst || inst.status !== "ready") return;
      state.editingMainVibe = true;
      const vibeInput = el("mainCardVibeInput");
      if (vibeInput) vibeInput.value = getMainInstrumentalVibeDisplay(inst);
      renderMainInstrumentalCard();
      if (vibeInput) autoResizeVibeTextarea(vibeInput);
      if (vibeInput && typeof vibeInput.focus === "function") vibeInput.focus();
      if (vibeInput && typeof vibeInput.select === "function") vibeInput.select();
    });

    el("mainCardVibeInput")?.addEventListener("input", () => {
      autoResizeVibeTextarea(el("mainCardVibeInput"));
    });

    el("mainCardVibeInput")?.addEventListener("keydown", async (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        await commitMainInstrumentalVibe();
        if (typeof e.target.blur === "function") e.target.blur();
      } else if (e.key === "Escape") {
        e.preventDefault();
        state.editingMainVibe = false;
        renderMainInstrumentalCard();
      }
    });

    el("mainCardVibeInput")?.addEventListener("blur", () => {
      commitMainInstrumentalVibe();
    });

    // Audio References upload & Audacity/ProTools style Recording Player (up to 8 references)
    const MAX_REFS_COUNT = 8;
    const MAX_REC_SEC = 600;
    const MICRO_DECLICK_SEC_JS = 0.002;

    function fmtRecClock(sec) {
      const s = Math.max(0, Number.isFinite(sec) ? sec : 0);
      const m = Math.floor(s / 60);
      const rem = s % 60;
      const whole = Math.floor(rem);
      const tenths = Math.floor((rem - whole) * 10);
      return `${String(m).padStart(2, "0")}:${String(whole).padStart(2, "0")}.${tenths}`;
    }

    function cloneTimelineClipJs(clip, clonePcm = false) {
      return {
        id: clip.id,
        channels: clonePcm
          ? (clip.channels || []).map((ch) => new Float32Array(ch))
          : (clip.channels || []).slice(),
        sampleRate: clip.sampleRate || 48000,
        fadeInSec: Math.max(0, Number(clip.fadeInSec) || 0),
        fadeOutSec: Math.max(0, Number(clip.fadeOutSec) || 0),
        crossfadeInSec: Math.max(0, Number(clip.crossfadeInSec) || 0),
        crossfadeOffsetSec: Number(clip.crossfadeOffsetSec) || 0,
      };
    }

    function cloneTimelineSnapshotJs(snap) {
      return {
        clips: (snap.clips || []).map((c) => cloneTimelineClipJs(c, false)),
        trimStartSec: Number(snap.trimStartSec) || 0,
        trimEndSec: Number(snap.trimEndSec) || 0,
        playheadSec: Number(snap.playheadSec) || 0,
        insertSample: Math.max(0, Math.floor(Number(snap.insertSample) || 0)),
        selectedClipIndex: snap.selectedClipIndex ?? null,
      };
    }

    function equalPowerGainJs(u, direction) {
      const c = Math.max(0, Math.min(1, u));
      return direction === "in" ? Math.sin(c * Math.PI * 0.5) : Math.cos(c * Math.PI * 0.5);
    }

    function getTimelineLayoutJs(clips) {
      if (!clips || !clips.length) {
        return { spans: [], boundaries: [], totalDurationSec: 0, totalSamples: 0, sampleRate: 48000 };
      }
      const sr = clips[0].sampleRate || 48000;
      const spans = [];
      const boundaries = [];
      let cursorSec = 0;
      for (let i = 0; i < clips.length; i++) {
        const clip = clips[i];
        const clipSr = clip.sampleRate || sr;
        const len = clip.channels?.[0]?.length || 0;
        const rawDurSec = len / clipSr;
        let overlapSec = 0;
        if (i > 0) {
          const prevSpan = spans[i - 1];
          const maxPrev = Math.max(0, prevSpan.rawDurSec * 0.48 - 0.002);
          const maxCurr = Math.max(0, rawDurSec * 0.48 - 0.002);
          const reqOverlap = Math.max(0, Number(clip.crossfadeInSec) || 0);
          overlapSec = Math.min(reqOverlap, maxPrev, maxCurr);
          if (overlapSec < 0.003) overlapSec = 0;
        }
        const startSec = Math.max(0, cursorSec - overlapSec);
        const endSec = startSec + rawDurSec;
        if (i > 0) {
          const prevSpan = spans[i - 1];
          const rawBoundary = cursorSec;
          const offsetMax = overlapSec * 0.45;
          const offsetClamped = Math.max(-offsetMax, Math.min(offsetMax, Number(clip.crossfadeOffsetSec) || 0));
          const xfadeCenter = startSec + overlapSec * 0.5 + offsetClamped;
          const half = overlapSec * 0.5;
          const xfadeStart = overlapSec > 0 ? Math.max(prevSpan.startSec + 0.001, xfadeCenter - half) : rawBoundary;
          const xfadeEnd = overlapSec > 0 ? Math.min(endSec - 0.001, xfadeCenter + half) : rawBoundary;
          boundaries.push({
            boundaryIndex: i - 1,
            leftClipIndex: i - 1,
            rightClipIndex: i,
            cutSec: overlapSec > 0 ? xfadeCenter : rawBoundary,
            crossfadeInSec: overlapSec,
            crossfadeOffsetSec: offsetClamped,
            xfadeStartSec: xfadeStart,
            xfadeEndSec: xfadeEnd,
          });
        }
        spans.push({ clipIndex: i, clip, startSec, endSec, rawDurSec, effectiveOverlapInSec: overlapSec });
        cursorSec = endSec;
      }
      const totalDurationSec = spans.length ? Math.max(0, ...spans.map((s) => s.endSec)) : 0;
      return { spans, boundaries, totalDurationSec, totalSamples: Math.round(totalDurationSec * sr), sampleRate: sr };
    }

    function renderTimelineToChannelsJs(clips, trimStartSec, trimEndSec) {
      const layout = getTimelineLayoutJs(clips);
      const sr = layout.sampleRate || 48000;
      if (layout.totalSamples <= 0 || !clips || !clips.length) {
        return { channels: [], sampleRate: sr, totalSamples: 0, durationSeconds: 0 };
      }
      const maxCh = clips.reduce((acc, c) => Math.max(acc, c.channels?.length || 1), 1);
      const numCh = Math.max(1, Math.min(2, maxCh));
      const fullSamples = Math.max(1, layout.totalSamples);
      const outChannels = Array.from({ length: numCh }, () => new Float32Array(fullSamples));

      for (let idx = 0; idx < layout.spans.length; idx++) {
        const span = layout.spans[idx];
        const clip = span.clip;
        const clipLen = clip.channels?.[0]?.length || 0;
        if (clipLen <= 0) continue;

        const startSample = Math.max(0, Math.round(span.startSec * sr));
        const prevBound = idx > 0 ? layout.boundaries[idx - 1] : null;
        const nextBound = idx < layout.boundaries.length ? layout.boundaries[idx] : null;
        const fadeInSamples = Math.min(Math.floor(clipLen * 0.48), Math.max(0, Math.round((clip.fadeInSec || 0) * sr)));
        const fadeOutSamples = Math.min(Math.floor(clipLen * 0.48), Math.max(0, Math.round((clip.fadeOutSec || 0) * sr)));
        const microDeclickSamples = Math.min(Math.floor(clipLen * 0.25), Math.round(MICRO_DECLICK_SEC_JS * sr));

        const xInStart = prevBound && prevBound.crossfadeInSec > 0 ? Math.round(prevBound.xfadeStartSec * sr) : -1;
        const xInEnd = prevBound && prevBound.crossfadeInSec > 0 ? Math.round(prevBound.xfadeEndSec * sr) : -1;
        const xOutStart = nextBound && nextBound.crossfadeInSec > 0 ? Math.round(nextBound.xfadeStartSec * sr) : -1;
        const xOutEnd = nextBound && nextBound.crossfadeInSec > 0 ? Math.round(nextBound.xfadeEndSec * sr) : -1;

        for (let i = 0; i < clipLen; i++) {
          const globalIdx = startSample + i;
          if (globalIdx < 0 || globalIdx >= fullSamples) continue;
          let g = 1.0;

          if (xInEnd > xInStart) {
            if (globalIdx < xInStart) g = 0;
            else if (globalIdx <= xInEnd) g *= equalPowerGainJs((globalIdx - xInStart) / (xInEnd - xInStart), "in");
          } else if (fadeInSamples > 0 && i < fadeInSamples) {
            g *= equalPowerGainJs(i / fadeInSamples, "in");
          } else if (microDeclickSamples > 1 && i < microDeclickSamples) {
            g *= equalPowerGainJs(i / microDeclickSamples, "in");
          }

          const remFromEnd = clipLen - 1 - i;
          if (xOutEnd > xOutStart) {
            if (globalIdx > xOutEnd) g = 0;
            else if (globalIdx >= xOutStart) g *= equalPowerGainJs((globalIdx - xOutStart) / (xOutEnd - xOutStart), "out");
          } else if (fadeOutSamples > 0 && remFromEnd < fadeOutSamples) {
            g *= equalPowerGainJs(remFromEnd / fadeOutSamples, "in");
          } else if (microDeclickSamples > 1 && remFromEnd < microDeclickSamples) {
            g *= equalPowerGainJs(remFromEnd / microDeclickSamples, "in");
          }

          for (let ch = 0; ch < numCh; ch++) {
            const src = clip.channels[ch] || clip.channels[0];
            if (src) outChannels[ch][globalIdx] += src[i] * g;
          }
        }
      }

      if (trimStartSec !== undefined || trimEndSec !== undefined) {
        const t0 = Math.max(0, Math.min(fullSamples - 1, Math.floor((trimStartSec || 0) * sr)));
        const t1 = Math.max(t0 + 1, Math.min(fullSamples, Math.ceil((trimEndSec || fullSamples / sr) * sr)));
        if (t0 > 0 || t1 < fullSamples) {
          const sliced = outChannels.map((ch) => ch.slice(t0, t1));
          const sliceLen = sliced[0]?.length || 0;
          const declickEdge = Math.min(Math.floor(sliceLen * 0.1), Math.round(0.0015 * sr));
          if (declickEdge > 1) {
            for (let ch = 0; ch < sliced.length; ch++) {
              for (let i = 0; i < declickEdge; i++) {
                const ramp = equalPowerGainJs(i / declickEdge, "in");
                if (t0 > 0) sliced[ch][i] *= ramp;
                if (t1 < fullSamples) sliced[ch][sliceLen - 1 - i] *= ramp;
              }
            }
          }
          return { channels: sliced, sampleRate: sr, totalSamples: sliceLen, durationSeconds: sliceLen / sr };
        }
      }
      return { channels: outChannels, sampleRate: sr, totalSamples: fullSamples, durationSeconds: fullSamples / sr };
    }

    function cutTimelineClipsAtSecJs(clips, cutSec) {
      const layout = getTimelineLayoutJs(clips);
      const targetSpan = layout.spans.find((sp) => cutSec > sp.startSec + 0.025 && cutSec < sp.endSec - 0.025);
      if (!targetSpan) return { clips, didCut: false };
      const clip = targetSpan.clip;
      const sr = clip.sampleRate || layout.sampleRate || 48000;
      const clipLen = clip.channels?.[0]?.length || 0;
      const localCutSample = Math.round((cutSec - targetSpan.startSec) * sr);
      if (localCutSample <= Math.round(0.02 * sr) || localCutSample >= clipLen - Math.round(0.02 * sr)) {
        return { clips, didCut: false };
      }

      const ch0 = clip.channels[0];
      let bestCut = localCutSample;
      if (ch0) {
        let minAbs = Math.abs(ch0[localCutSample]);
        const lo = Math.max(1, localCutSample - 128);
        const hi = Math.min(clipLen - 2, localCutSample + 128);
        for (let i = lo; i <= hi; i++) {
          if ((ch0[i - 1] <= 0 && ch0[i] >= 0) || (ch0[i - 1] >= 0 && ch0[i] <= 0)) {
            bestCut = i;
            break;
          }
          const av = Math.abs(ch0[i]);
          if (av < minAbs) {
            minAbs = av;
            bestCut = i;
          }
        }
      }

      const leftChannels = clip.channels.map((ch) => ch.slice(0, bestCut));
      const rightChannels = clip.channels.map((ch) => ch.slice(bestCut));
      const leftDur = bestCut / sr;
      const rightDur = (clipLen - bestCut) / sr;
      const leftClip = {
        id: `${clip.id}_L_${Date.now().toString(36)}`,
        channels: leftChannels,
        sampleRate: sr,
        fadeInSec: Math.min(clip.fadeInSec || 0, leftDur * 0.9),
        fadeOutSec: 0,
        crossfadeInSec: clip.crossfadeInSec || 0,
        crossfadeOffsetSec: clip.crossfadeOffsetSec || 0,
      };
      const rightClip = {
        id: `${clip.id}_R_${Date.now().toString(36)}`,
        channels: rightChannels,
        sampleRate: sr,
        fadeInSec: 0,
        fadeOutSec: Math.min(clip.fadeOutSec || 0, rightDur * 0.9),
        crossfadeInSec: 0,
        crossfadeOffsetSec: 0,
      };
      const next = clips.slice();
      next.splice(targetSpan.clipIndex, 1, leftClip, rightClip);
      return { clips: next, didCut: true };
    }

    function deleteTimelineClipAtIndexJs(clips, clipIndex) {
      if (clipIndex < 0 || clipIndex >= clips.length) return clips;
      const next = clips.filter((_, idx) => idx !== clipIndex).map((c) => cloneTimelineClipJs(c, false));
      if (next.length > 0 && clipIndex === 0) {
        next[0].crossfadeInSec = 0;
        next[0].crossfadeOffsetSec = 0;
      } else if (next[clipIndex]) {
        next[clipIndex].crossfadeInSec = 0;
        next[clipIndex].crossfadeOffsetSec = 0;
      }
      return next;
    }

    function computeLocalSmartCrossfadeJs(leftClip, rightClip) {
      const sr = leftClip.sampleRate || 48000;
      const lCh = leftClip.channels?.[0];
      const rCh = rightClip.channels?.[0];
      const lLen = lCh?.length || 0;
      const rLen = rCh?.length || 0;
      const maxSafe = Math.max(0.015, Math.min((lLen / sr) * 0.42, (rLen / sr) * 0.42, 0.45));
      const win = Math.min(Math.round(sr * 0.08), lLen, rLen);
      let lEnergy = 0;
      let rEnergy = 0;
      let lFlux = 0;
      let rFlux = 0;
      for (let i = 1; i < win; i++) {
        const ls = lCh[lLen - win + i] || 0;
        const rs = rCh[i] || 0;
        lEnergy += ls * ls;
        rEnergy += rs * rs;
        lFlux += Math.abs(ls - (lCh[lLen - win + i - 1] || 0));
        rFlux += Math.abs(rs - (rCh[i - 1] || 0));
      }
      const rmsAvg = Math.sqrt((lEnergy + rEnergy) / Math.max(1, 2 * win));
      const fluxAvg = (lFlux + rFlux) / Math.max(1, 2 * win);
      const rawRec = fluxAvg > rmsAvg * 0.45 ? 0.055 : rmsAvg > 0.08 ? 0.18 : 0.14;
      const durationSec = Math.max(0.015, Math.min(maxSafe, rawRec));
      const offsetRatio = Math.max(-0.25, Math.min(0.25, (lEnergy - rEnergy) * 0.5));
      return { durationSec: Number(durationSec.toFixed(3)), offsetRatio: Number(offsetRatio.toFixed(3)) };
    }

    function buildInternalAudioCaptureFallbackStreamJs() {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return typeof MediaStream !== "undefined" ? new MediaStream() : {};
      const ctx = new AudioCtx();
      const dest = ctx.createMediaStreamDestination();
      if (typeof document !== "undefined") {
        const els = Array.from(document.querySelectorAll("audio"));
        for (const aEl of els) {
          try {
            const capFn = aEl.captureStream || aEl.mozCaptureStream;
            if (typeof capFn === "function") {
              const cap = capFn.call(aEl);
              if (cap && cap.getAudioTracks().length > 0) {
                ctx.createMediaStreamSource(cap).connect(dest);
              }
            }
          } catch {}
        }
      }
      const osc = ctx.createOscillator();
      const zero = ctx.createGain();
      zero.gain.value = 0;
      osc.connect(zero);
      zero.connect(dest);
      osc.start();
      return dest.stream;
    }

    async function acquirePermissiveMicStreamJs() {
      const legacyGum = navigator.getUserMedia || navigator.webkitGetUserMedia || navigator.mozGetUserMedia;
      const tryGum = async (constraints) => {
        try {
          if (navigator.mediaDevices?.getUserMedia) return await navigator.mediaDevices.getUserMedia(constraints);
          if (legacyGum) return await new Promise((res, rej) => legacyGum.call(navigator, constraints, res, rej));
        } catch {
          return null;
        }
        return null;
      };
      const proRx = /apollo|universal audio|uad|twin|usb audio|focusrite|scarlett|steinberg|motu|rme|audient|ssl|presonus|behringer|m-audio|preamp|interface|line in/i;
      const loopRx = /stereo mix|loopback|what u hear|cable|voicemeeter|system|desktop|speaker|output|internal/i;
      try {
        const devs = await navigator.mediaDevices?.enumerateDevices?.();
        const inputs = (devs || []).filter((d) => d.kind === "audioinput" && d.deviceId && !loopRx.test(d.label || ""));
        const proDev = inputs.find((d) => proRx.test(d.label || ""));
        if (proDev) {
          let proStream = await tryGum({ audio: { deviceId: { ideal: proDev.deviceId }, echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 2 } } });
          if (proStream && proStream.getAudioTracks().length > 0) return { stream: proStream, sourceLabel: proDev.label || "Audio Interface" };
          proStream = await tryGum({ audio: { deviceId: { ideal: proDev.deviceId } } });
          if (proStream && proStream.getAudioTracks().length > 0) return { stream: proStream, sourceLabel: proDev.label || "Audio Interface" };
        }
      } catch {}
      let stream = await tryGum({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 2 } },
      });
      if (stream && stream.getAudioTracks().length > 0) return { stream };
      stream = await tryGum({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      if (stream && stream.getAudioTracks().length > 0) return { stream };
      stream = await tryGum({ audio: true });
      if (stream && stream.getAudioTracks().length > 0) return { stream };
      try {
        const devs = await navigator.mediaDevices?.enumerateDevices?.();
        const inputs = (devs || []).filter((d) => d.kind === "audioinput" && d.deviceId);
        for (const dev of inputs) {
          const ds = await tryGum({ audio: { deviceId: { ideal: dev.deviceId } } });
          if (ds && ds.getAudioTracks().length > 0) return { stream: ds };
        }
      } catch {}
      return { stream: buildInternalAudioCaptureFallbackStreamJs(), isFallbackCarrier: true };
    }

    function keepScreenVideoAliveHeadlessJs(stream, isPhoneOrDeX) {
      const vts = stream?.getVideoTracks ? stream.getVideoTracks() : [];
      if (!vts.length) return () => {};
      let vid = null;
      if (isPhoneOrDeX && typeof document !== "undefined") {
        try {
          vid = document.createElement("video");
          vid.muted = true;
          vid.playsInline = true;
          vid.autoplay = true;
          vid.style.cssText = "position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;bottom:0;right:0;z-index:-1;";
          vid.srcObject = new MediaStream(vts);
          document.body.appendChild(vid);
          vid.play().catch(() => {});
        } catch {}
      } else {
        vts.forEach((vt) => {
          try {
            vt.enabled = false;
          } catch {}
        });
      }
      return () => {
        if (vid) {
          try {
            vid.pause();
            vid.srcObject = null;
            vid.remove();
          } catch {}
          vid = null;
        }
      };
    }

    async function acquirePermissiveScreenAudioStreamJs() {
      const ua = navigator.userAgent || "";
      const isPhoneOrDeX = /Android|Mobile|Samsung|DeX/i.test(ua);
      let noAudioTrackFromPicker = false;
      let policyOrDenied = false;

      if (navigator.mediaDevices?.getDisplayMedia) {
        const tries = isPhoneOrDeX
          ? [
              { video: true, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }, systemAudio: "include" },
              { video: true, audio: true },
            ]
          : [
              { video: true, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, suppressLocalAudioPlayback: false }, systemAudio: "include", surfaceSwitching: "include" },
              { video: true, audio: true },
            ];
        for (const opts of tries) {
          try {
            const ds = await navigator.mediaDevices.getDisplayMedia(opts);
            const at = (ds.getAudioTracks ? ds.getAudioTracks() : []).filter((t) => t.readyState === "live");
            if (at.length > 0) {
              const releaseSink = keepScreenVideoAliveHeadlessJs(ds, isPhoneOrDeX);
              return { stream: ds, releaseVideoSink: releaseSink };
            }
            noAudioTrackFromPicker = true;
            ds.getTracks?.().forEach((t) => {
              try { t.stop(); } catch {}
            });
            break;
          } catch (err) {
            const nm = err && err.name ? err.name : "";
            if (nm === "TypeError" || nm === "OverconstrainedError") continue;
            policyOrDenied = true;
            break;
          }
        }
      }

      try {
        let micPerm = "unknown";
        if (navigator.permissions?.query) {
          const p = await navigator.permissions.query({ name: "microphone" });
          micPerm = p.state;
        }
        if (!isPhoneOrDeX || micPerm === "granted") {
          const devs = await navigator.mediaDevices?.enumerateDevices?.();
          const rx = /stereo mix|loopback|what u hear|cable|voicemeeter|system|desktop|speaker|output|internal/i;
          const phoneRx = /phone|handset|android|headset|built-in|mic/i;
          const loopbackInputs = (devs || []).filter(
            (d) => d.kind === "audioinput" && rx.test(d.label || "") && !phoneRx.test(d.label || "")
          );
          for (const dev of loopbackInputs) {
            try {
              const s = await navigator.mediaDevices.getUserMedia({
                audio: dev.deviceId ? { deviceId: { ideal: dev.deviceId }, echoCancellation: false, noiseSuppression: false, autoGainControl: false } : true,
              });
              if (s && s.getAudioTracks().length > 0) return { stream: s };
            } catch {}
          }
        }
      } catch {}

      const msg = noAudioTrackFromPicker
        ? 'Screen picker returned no audio track — check "Share audio" (mic excluded).'
        : policyOrDenied
        ? 'Screen audio capture cancelled or blocked — check "Share audio" (mic excluded).'
        : 'Select a screen/tab and check "Share audio" to record screen audio (mic excluded).';
      return { stream: buildInternalAudioCaptureFallbackStreamJs(), isFallbackCarrier: true, sourceLabel: msg };
    }

    function encodeLosslessWav24Js(channelData, sampleRate, startSample, endSample) {
      const numChannels = Math.max(1, Math.min(2, channelData.length));
      const sr = Math.max(8000, Math.round(Number(sampleRate) || 48000));
      const totalLen = channelData[0]?.length || 0;
      const cStart = Math.max(0, Math.min(totalLen, Math.floor(startSample || 0)));
      const cEnd = Math.max(cStart, Math.min(totalLen, endSample === undefined ? totalLen : Math.floor(endSample)));
      const frames = Math.max(0, cEnd - cStart);

      let peak = 0;
      for (let ch = 0; ch < numChannels; ch++) {
        const src = channelData[ch];
        if (!src) continue;
        for (let i = cStart; i < cEnd; i++) {
          const av = Math.abs(src[i]);
          if (av > peak) peak = av;
        }
      }
      const gain = peak > 0.985 ? 0.985 / peak : 1.0;
      const bytesPerSample = 3;
      const blockAlign = numChannels * bytesPerSample;
      const byteRate = sr * blockAlign;
      const dataBytes = frames * blockAlign;
      const buf = new ArrayBuffer(44 + dataBytes);
      const dv = new DataView(buf);
      const u8 = new Uint8Array(buf);
      const writeAscii = (off, str) => {
        for (let i = 0; i < str.length; i++) dv.setUint8(off + i, str.charCodeAt(i));
      };
      writeAscii(0, "RIFF");
      dv.setUint32(4, 36 + dataBytes, true);
      writeAscii(8, "WAVE");
      writeAscii(12, "fmt ");
      dv.setUint32(16, 16, true);
      dv.setUint16(20, 1, true);
      dv.setUint16(22, numChannels, true);
      dv.setUint32(24, sr, true);
      dv.setUint32(28, byteRate, true);
      dv.setUint16(32, blockAlign, true);
      dv.setUint16(34, 24, true);
      writeAscii(36, "data");
      dv.setUint32(40, dataBytes, true);

      let off = 44;
      const maxI24 = 8388607;
      const minI24 = -8388608;
      for (let i = cStart; i < cEnd; i++) {
        for (let ch = 0; ch < numChannels; ch++) {
          let scaled = (channelData[ch]?.[i] ?? 0) * gain;
          if (scaled > 1) scaled = 1;
          else if (scaled < -1) scaled = -1;
          let iv = Math.round(scaled * maxI24);
          if (iv > maxI24) iv = maxI24;
          else if (iv < minI24) iv = minI24;
          const uval = iv < 0 ? iv + 0x1000000 : iv;
          u8[off] = uval & 0xff;
          u8[off + 1] = (uval >> 8) & 0xff;
          u8[off + 2] = (uval >> 16) & 0xff;
          off += 3;
        }
      }
      return new Blob([u8], { type: "audio/wav" });
    }

    function captureRecSnapshotJs() {
      const rec = state.refRecorder;
      return cloneTimelineSnapshotJs({
        clips: rec.clips,
        trimStartSec: rec.trimStartSec,
        trimEndSec: rec.trimEndSec,
        playheadSec: rec.playheadSec,
        insertSample: rec.insertSample,
        selectedClipIndex: rec.selectedClipIndex,
      });
    }

    function pushRecUndoSnapshotJs(snap) {
      const rec = state.refRecorder;
      const targetSnap = snap ? cloneTimelineSnapshotJs(snap) : captureRecSnapshotJs();
      rec.undoStack = [...(rec.undoStack || []).slice(-49), targetSnap];
      rec.redoStack = [];
    }

    function applyRecSnapshotJs(snap) {
      const rec = state.refRecorder;
      rec.clips = (snap.clips || []).map((c) => cloneTimelineClipJs(c, false));
      const layout = getTimelineLayoutJs(rec.clips);
      const dur = layout.totalDurationSec;
      rec.sampleRate = layout.sampleRate || rec.sampleRate || 48000;
      rec.trimStartSec = Math.max(0, Math.min(dur, Number(snap.trimStartSec) || 0));
      rec.trimEndSec = Math.max(rec.trimStartSec, Math.min(dur, Number(snap.trimEndSec) || dur));
      rec.playheadSec = Math.max(0, Math.min(dur, Number(snap.playheadSec) || 0));
      rec.insertSample = Math.max(0, Math.min(layout.totalSamples, Math.floor(Number(snap.insertSample) || 0)));
      rec.selectedClipIndex =
        snap.selectedClipIndex !== null && snap.selectedClipIndex < rec.clips.length
          ? snap.selectedClipIndex
          : null;
      rec.phase = dur > 0.02 ? "paused" : "idle";
      const viewSpan = dur > 0 ? dur / Math.max(1, rec.zoom || 1) : 0;
      const maxStart = Math.max(0, dur - viewSpan);
      if ((rec.viewStartSec || 0) > maxStart) rec.viewStartSec = maxStart;
      syncRefRecorderUi();
    }

    function syncRecLayoutJs(opts = {}) {
      const rec = state.refRecorder;
      const layout = getTimelineLayoutJs(rec.clips);
      const dur = layout.totalDurationSec;
      rec.sampleRate = layout.sampleRate || rec.sampleRate || 48000;
      if (opts.resetTrimToEnd || rec.trimEndSec <= 0 || rec.trimEndSec > dur) rec.trimEndSec = dur;
      if (rec.trimStartSec >= rec.trimEndSec && dur > 0.05) rec.trimStartSec = 0;
      if (opts.clampPlayhead && rec.playheadSec > dur) rec.playheadSec = dur;
      const viewSpan = dur > 0 ? dur / Math.max(1, rec.zoom || 1) : 0;
      const maxStart = Math.max(0, dur - viewSpan);
      if ((rec.viewStartSec || 0) > maxStart) rec.viewStartSec = maxStart;
    }

    function hideRefRecContextMenu() {
      const rec = state.refRecorder;
      if (rec) rec.contextMenu = null;
      el("refRecContextMenu")?.classList.add("hidden");
    }

    function stopRefRecPlayback(seekSec) {
      const rec = state.refRecorder;
      if (rec.playSource) {
        try {
          rec.playSource.onended = null;
          rec.playSource.stop();
        } catch {}
        try {
          rec.playSource.disconnect();
        } catch {}
        rec.playSource = null;
      }
      rec.isPlaying = false;
      if (typeof seekSec === "number" && Number.isFinite(seekSec)) {
        const dur = getTimelineLayoutJs(rec.clips).totalDurationSec;
        rec.playheadSec = Math.max(0, Math.min(dur, seekSec));
      }
      syncRefRecorderUi();
    }

    function disconnectRefRecNodes() {
      const rec = state.refRecorder;
      if (rec.recProcessor) {
        try {
          rec.recProcessor.onaudioprocess = null;
          rec.recProcessor.disconnect();
        } catch {}
        rec.recProcessor = null;
      }
      if (rec.recSource) {
        try {
          rec.recSource.disconnect();
        } catch {}
        rec.recSource = null;
      }
      if (rec.recSilenceGain) {
        try {
          rec.recSilenceGain.disconnect();
        } catch {}
        rec.recSilenceGain = null;
      }
    }

    function cleanupRefRecorderStreamsAndReset(closeCard) {
      const rec = state.refRecorder;
      if (rec.rafId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rec.rafId);
        rec.rafId = null;
      }
      stopRefRecPlayback();
      disconnectRefRecNodes();
      if (rec.micStream) {
        rec.micStream.getTracks().forEach((t) => { try { t.stop(); } catch {} });
        rec.micStream = null;
      }
      if (rec.screenStream) {
        rec.screenStream.getTracks().forEach((t) => { try { t.stop(); } catch {} });
        rec.screenStream = null;
      }
      if (rec.recCtx) {
        rec.recCtx.close?.().catch(() => {});
        rec.recCtx = null;
      }
      if (rec.playCtx) {
        rec.playCtx.close?.().catch(() => {});
        rec.playCtx = null;
      }
      rec.phase = "idle";
      rec.isPlaying = false;
      rec.screenAudioArmed = false;
      rec.activeCaptureMode = "mic";
      rec.editingRefId = null;
      rec.editingFileName = null;
      rec.clips = [];
      rec.activeTakeChannels = [];
      rec.activeTakeSamples = 0;
      rec.insertSample = 0;
      rec.lastTakeStartSample = 0;
      rec.trimStartSec = 0;
      rec.trimEndSec = 0;
      rec.playheadSec = 0;
      rec.zoom = 1;
      rec.viewStartSec = 0;
      rec.selectedClipIndex = null;
      rec.undoStack = [];
      rec.redoStack = [];
      rec.dragState = null;
      rec.dragMoved = false;
      hideRefRecContextMenu();
      if (closeCard) {
        rec.open = false;
        rec.chooserOpen = false;
        el("refRecorderCard")?.classList.add("hidden");
        el("refActionChooser")?.classList.add("hidden");
        const refs = state.project?.audioReferences || [];
        el("refUploadLabel")?.classList.toggle("hidden", refs.length >= MAX_REFS_COUNT);
      }
      syncRefRecorderUi();
    }

    function drawRefRecorderWaveform() {
      const canvas = el("refRecCanvas");
      if (!canvas || typeof canvas.getContext !== "function") return;
      const rec = state.refRecorder;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const cssW = Math.max(160, canvas.clientWidth || 240);
      const cssH = Math.max(48, canvas.clientHeight || 68);
      if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
        canvas.width = Math.round(cssW * dpr);
        canvas.height = Math.round(cssH * dpr);
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.fillStyle = "#09090b";
      ctx.fillRect(0, 0, cssW, cssH);
      ctx.strokeStyle = "rgba(255,255,255,0.06)";
      ctx.lineWidth = 1;
      for (let i = 1; i < 4; i++) {
        const y = (cssH * i) / 4;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(cssW, y);
        ctx.stroke();
      }
      const midY = cssH / 2;
      ctx.strokeStyle = "rgba(255,255,255,0.16)";
      ctx.beginPath();
      ctx.moveTo(0, midY);
      ctx.lineTo(cssW, midY);
      ctx.stroke();

      const layout = getTimelineLayoutJs(rec.clips);
      const dur = layout.totalDurationSec;
      const sr = layout.sampleRate || rec.sampleRate || 48000;
      if (dur > 0 && layout.spans.length > 0) {
        const curZoom = Math.max(1, rec.zoom || 1);
        const viewSpan = dur / curZoom;
        const vStart = Math.max(0, Math.min(dur - viewSpan, rec.viewStartSec || 0));
        const vEnd = vStart + viewSpan;
        const secToX = (s) => ((s - vStart) / Math.max(1e-6, viewSpan)) * cssW;

        for (const span of layout.spans) {
          if (span.endSec < vStart || span.startSec > vEnd) continue;
          const cX0 = Math.max(0, secToX(span.startSec));
          const cX1 = Math.min(cssW, secToX(span.endSec));
          const cW = Math.max(1, cX1 - cX0);
          const isSel = rec.selectedClipIndex === span.clipIndex;

          ctx.fillStyle = isSel ? "rgba(59, 130, 246, 0.14)" : "rgba(255, 255, 255, 0.025)";
          ctx.fillRect(cX0, 0, cW, cssH);

          const visStartSec = Math.max(span.startSec, vStart);
          const visEndSec = Math.min(span.endSec, vEnd);
          const clipLen = span.clip.channels?.[0]?.length || 0;
          const localStart = Math.max(0, Math.floor((visStartSec - span.startSec) * sr));
          const localEnd = Math.min(clipLen, Math.ceil((visEndSec - span.startSec) * sr));
          const visX0 = secToX(visStartSec);
          const visX1 = secToX(visEndSec);
          const cols = Math.max(2, Math.floor(visX1 - visX0));
          const c0 = span.clip.channels?.[0];
          const c1 = span.clip.channels?.length > 1 ? span.clip.channels[1] : null;
          if (clipLen > 0 && localEnd > localStart && c0) {
            const sPerCol = (localEnd - localStart) / cols;
            for (let b = 0; b < cols; b++) {
              const s0 = localStart + Math.floor(b * sPerCol);
              const s1 = Math.min(localEnd, Math.max(s0 + 1, localStart + Math.floor((b + 1) * sPerCol)));
              const stride = Math.max(1, Math.floor((s1 - s0) / 64));
              let pk = 0;
              for (let i = s0; i < s1; i += stride) {
                const v0 = Math.abs(c0[i]);
                const v1 = c1 ? Math.abs(c1[i]) : 0;
                if (v0 > pk) pk = v0;
                if (v1 > pk) pk = v1;
              }
              const px = visX0 + (b / cols) * (visX1 - visX0);
              const tSec = visStartSec + ((b + 0.5) / cols) * (visEndSec - visStartSec);
              const localSec = tSec - span.startSec;
              if (span.clip.fadeInSec > 0 && localSec < span.clip.fadeInSec) {
                pk *= equalPowerGainJs(localSec / span.clip.fadeInSec, "in");
              }
              const rem = span.rawDurSec - localSec;
              if (span.clip.fadeOutSec > 0 && rem < span.clip.fadeOutSec) {
                pk *= equalPowerGainJs(Math.max(0, rem) / span.clip.fadeOutSec, "in");
              }
              const barH = Math.max(1.5, Math.min(1, pk) * (cssH - 12));
              const inKeep = tSec >= rec.trimStartSec - 0.001 && tSec <= (rec.trimEndSec || dur) + 0.001;
              ctx.fillStyle = !inKeep ? "#3f3f46" : isSel ? "#bfdbfe" : "#93c5fd";
              ctx.fillRect(px, midY - barH / 2, Math.max(1, (visX1 - visX0) / cols - 0.25), barH);
            }
          }

          if ((span.clip.fadeInSec || 0) > 0.002) {
            const fStart = secToX(span.startSec);
            const fEnd = secToX(Math.min(span.endSec, span.startSec + span.clip.fadeInSec));
            if (fEnd > 0 && fStart < cssW) {
              ctx.fillStyle = "rgba(0,0,0,0.38)";
              ctx.beginPath();
              ctx.moveTo(fStart, 0);
              ctx.lineTo(fEnd, 0);
              ctx.lineTo(fStart, cssH);
              ctx.closePath();
              ctx.fill();
              ctx.strokeStyle = "#fbbf24";
              ctx.lineWidth = 1.4;
              ctx.beginPath();
              ctx.moveTo(fStart, cssH);
              ctx.quadraticCurveTo(fStart + (fEnd - fStart) * 0.35, cssH * 0.28, fEnd, 1);
              ctx.stroke();
            }
          }
          if ((span.clip.fadeOutSec || 0) > 0.002) {
            const fStart = secToX(Math.max(span.startSec, span.endSec - span.clip.fadeOutSec));
            const fEnd = secToX(span.endSec);
            if (fEnd > 0 && fStart < cssW) {
              ctx.fillStyle = "rgba(0,0,0,0.38)";
              ctx.beginPath();
              ctx.moveTo(fStart, 0);
              ctx.lineTo(fEnd, 0);
              ctx.lineTo(fEnd, cssH);
              ctx.closePath();
              ctx.fill();
              ctx.strokeStyle = "#fbbf24";
              ctx.lineWidth = 1.4;
              ctx.beginPath();
              ctx.moveTo(fStart, 1);
              ctx.quadraticCurveTo(fStart + (fEnd - fStart) * 0.65, cssH * 0.28, fEnd, cssH);
              ctx.stroke();
            }
          }
          if (rec.phase !== "recording" && cW >= 18) {
            const tlX = secToX(span.startSec + (span.clip.fadeInSec || 0));
            const trX = secToX(span.endSec - (span.clip.fadeOutSec || 0));
            ctx.fillStyle = "#e4e4e7";
            if (tlX >= -6 && tlX <= cssW + 6) ctx.fillRect(Math.max(0, tlX - 3), 0, 6, 6);
            if (trX >= -6 && trX <= cssW + 6) ctx.fillRect(Math.min(cssW - 6, trX - 3), 0, 6, 6);
          }
        }

        for (const b of layout.boundaries) {
          if (b.crossfadeInSec > 0) {
            const x0 = secToX(b.xfadeStartSec);
            const x1 = secToX(b.xfadeEndSec);
            const xC = secToX(b.cutSec);
            if (x1 >= -2 && x0 <= cssW + 2) {
              ctx.fillStyle = "rgba(251, 191, 36, 0.14)";
              ctx.fillRect(x0, 0, Math.max(2, x1 - x0), cssH);
              ctx.strokeStyle = "#fbbf24";
              ctx.lineWidth = 1.6;
              ctx.beginPath();
              ctx.moveTo(x0, 2);
              ctx.quadraticCurveTo((x0 + x1) * 0.5, cssH * 0.35, x1, cssH - 2);
              ctx.stroke();
              ctx.strokeStyle = "#60a5fa";
              ctx.lineWidth = 1.6;
              ctx.beginPath();
              ctx.moveTo(x0, cssH - 2);
              ctx.quadraticCurveTo((x0 + x1) * 0.5, cssH * 0.35, x1, 2);
              ctx.stroke();
              ctx.fillStyle = "#fbbf24";
              ctx.fillRect(x0 - 2.5, cssH - 7, 5, 7);
              ctx.fillRect(x1 - 2.5, cssH - 7, 5, 7);
              ctx.fillRect(xC - 3, midY - 3, 6, 6);
            }
          } else {
            const cutX = secToX(b.cutSec);
            if (cutX >= -2 && cutX <= cssW + 2) {
              ctx.strokeStyle = "#f59e0b";
              ctx.lineWidth = 1.6;
              ctx.beginPath();
              ctx.moveTo(cutX, 0);
              ctx.lineTo(cutX, cssH);
              ctx.stroke();
            }
          }
        }

        const tStartX = secToX(rec.trimStartSec);
        const tEndX = secToX(rec.trimEndSec || dur);
        if (tStartX > 0.5) {
          ctx.fillStyle = "rgba(0,0,0,0.56)";
          ctx.fillRect(0, 0, Math.min(cssW, tStartX), cssH);
        }
        if (tEndX < cssW - 0.5) {
          const rx = Math.max(0, tEndX);
          ctx.fillStyle = "rgba(0,0,0,0.56)";
          ctx.fillRect(rx, 0, cssW - rx, cssH);
        }
        const playX = secToX(rec.playheadSec);
        if (playX >= -2 && playX <= cssW + 2) {
          ctx.strokeStyle = rec.phase === "recording" ? "#ef4444" : "#f4f3ef";
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(Math.max(0, Math.min(cssW - 1, playX)), 0);
          ctx.lineTo(Math.max(0, Math.min(cssW - 1, playX)), cssH);
          ctx.stroke();
        }
        if (rec.phase === "paused") {
          const insX = secToX(rec.insertSample / sr);
          if (Math.abs(insX - playX) > 2 && insX >= -2 && insX <= cssW + 2) {
            ctx.strokeStyle = "rgba(239,68,68,0.85)";
            ctx.setLineDash([3, 2]);
            ctx.lineWidth = 1.25;
            ctx.beginPath();
            ctx.moveTo(insX, 0);
            ctx.lineTo(insX, cssH);
            ctx.stroke();
            ctx.setLineDash([]);
          }
        }
      }
      ctx.restore();
    }

    function syncRefRecorderUi() {
      const rec = state.refRecorder;
      const layout = getTimelineLayoutJs(rec.clips);
      const dur = layout.totalDurationSec;
      const hasAudio = dur > 0.02;

      const dot = el("refRecDot");
      if (dot) {
        dot.classList.toggle("recording", rec.phase === "recording");
        dot.classList.toggle("ready", rec.phase !== "recording" && hasAudio);
      }
      const clock = el("refRecClock");
      if (clock) {
        clock.textContent = `${fmtRecClock(rec.phase === "recording" ? dur : rec.playheadSec)} / ${fmtRecClock(dur)}`;
      }
      const zoomResetBtn = el("btnRefRecZoomReset");
      if (zoomResetBtn) {
        const showZoom = (rec.zoom || 1) > 1.05;
        zoomResetBtn.classList.toggle("hidden", !showZoom);
        zoomResetBtn.textContent = `${Number(rec.zoom || 1).toFixed(1)}x`;
      }
      const undoBtn = el("btnRefRecUndo");
      const redoBtn = el("btnRefRecRedo");
      if (undoBtn) undoBtn.disabled = rec.phase === "recording" || !(rec.undoStack && rec.undoStack.length > 0);
      if (redoBtn) redoBtn.disabled = rec.phase === "recording" || !(rec.redoStack && rec.redoStack.length > 0);

      el("refRecScreenTag")?.classList.toggle("hidden", !rec.screenAudioArmed);
      el("refRecEmptyHint")?.classList.toggle("hidden", hasAudio || rec.phase === "recording");
      el("refRecWaveWrap")?.classList.toggle("clickable", hasAudio && rec.phase !== "recording");

      const viewSpan = hasAudio ? dur / Math.max(1, rec.zoom || 1) : 0;
      const clampedViewStart = hasAudio ? Math.max(0, Math.min(dur - viewSpan, rec.viewStartSec || 0)) : 0;
      const zoomPan = el("refRecZoomPan");
      if (zoomPan) {
        const showPan = hasAudio && (rec.zoom || 1) > 1.05 && dur > viewSpan;
        zoomPan.classList.toggle("hidden", !showPan);
        if (showPan) {
          zoomPan.min = "0";
          zoomPan.max = String(Math.max(0.01, dur - viewSpan));
          zoomPan.value = String(clampedViewStart);
        }
      }

      const trimStartEl = el("refRecTrimStartHandle");
      const trimEndEl = el("refRecTrimEndHandle");
      const trimMeta = el("refRecTrimMeta");
      const showTrim = hasAudio && rec.phase !== "recording";
      if (hasAudio && trimStartEl && trimEndEl) {
        const lp = ((rec.trimStartSec - clampedViewStart) / Math.max(1e-6, viewSpan)) * 100;
        const rp = (((rec.trimEndSec || dur) - clampedViewStart) / Math.max(1e-6, viewSpan)) * 100;
        trimStartEl.classList.toggle("hidden", !showTrim || lp < -2 || lp > 102);
        trimEndEl.classList.toggle("hidden", !showTrim || rp < -2 || rp > 102);
        trimStartEl.style.left = `${lp}%`;
        trimEndEl.style.left = `${rp}%`;
        const kept = Math.max(0, (rec.trimEndSec || dur) - rec.trimStartSec);
        if (el("refRecTrimKept")) el("refRecTrimKept").textContent = `Kept: ${fmtRecClock(kept)}`;
        if (el("refRecTrimRange")) el("refRecTrimRange").textContent = `${fmtRecClock(rec.trimStartSec)}–${fmtRecClock(rec.trimEndSec || dur)}`;
      } else {
        trimStartEl?.classList.add("hidden");
        trimEndEl?.classList.add("hidden");
      }
      trimMeta?.classList.toggle("hidden", !hasAudio);

      const punchBtn = el("btnRefRecPunch");
      if (punchBtn) punchBtn.classList.toggle("hidden", rec.phase !== "paused");

      const screenBtn = el("btnRefRecScreenAudio");
      const screenCircle = el("refRecScreenCircle");
      if (screenBtn) {
        screenBtn.classList.toggle("is-armed", rec.screenAudioArmed);
        screenBtn.setAttribute("aria-pressed", String(rec.screenAudioArmed));
      }
      if (screenCircle) screenCircle.setAttribute("fill", rec.screenAudioArmed ? "#ef4444" : "#52525b");

      const centerBtn = el("btnRefRecCenter");
      if (centerBtn) {
        centerBtn.classList.toggle("is-active", rec.phase === "recording" || (rec.phase === "paused" && rec.isPlaying));
        if (rec.phase === "idle") {
          centerBtn.setAttribute("aria-label", "Record Audio");
          centerBtn.title = "Start recording (Spacebar or Ctrl+Spacebar)";
          centerBtn.innerHTML = '<span class="ref-rec-red-dot-lg"></span>';
        } else if (rec.phase === "recording") {
          centerBtn.setAttribute("aria-label", "Stop Recording");
          centerBtn.title = "Stop recording temporarily (Spacebar)";
          centerBtn.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="1.5"/></svg>';
        } else {
          centerBtn.setAttribute("aria-label", rec.isPlaying ? "Stop Playback" : "Play Recorded Audio");
          centerBtn.title = rec.isPlaying ? "Stop playback (Spacebar)" : "Play recorded audio (Spacebar)";
          centerBtn.innerHTML = rec.isPlaying
            ? '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>'
            : '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="7,4 20,12 7,20"/></svg>';
        }
      }

      const doneBtn = el("btnRefRecDone");
      if (doneBtn) doneBtn.disabled = !hasAudio;
      drawRefRecorderWaveform();
    }

    function setRefRecError(msg) {
      const box = el("refRecError");
      if (!box) return;
      if (msg) {
        box.textContent = msg;
        box.classList.remove("hidden");
      } else {
        box.textContent = "";
        box.classList.add("hidden");
      }
    }

    function handleRefRecUndo() {
      const rec = state.refRecorder;
      if (rec.phase === "recording" || !rec.undoStack?.length) return;
      stopRefRecPlayback();
      hideRefRecContextMenu();
      const curr = captureRecSnapshotJs();
      const prev = rec.undoStack[rec.undoStack.length - 1];
      rec.undoStack = rec.undoStack.slice(0, -1);
      rec.redoStack = [...(rec.redoStack || []).slice(-49), curr];
      applyRecSnapshotJs(prev);
    }

    function handleRefRecRedo() {
      const rec = state.refRecorder;
      if (rec.phase === "recording" || !rec.redoStack?.length) return;
      stopRefRecPlayback();
      hideRefRecContextMenu();
      const curr = captureRecSnapshotJs();
      const next = rec.redoStack[rec.redoStack.length - 1];
      rec.redoStack = rec.redoStack.slice(0, -1);
      rec.undoStack = [...(rec.undoStack || []).slice(-49), curr];
      applyRecSnapshotJs(next);
    }

    function executeRefRecCutAt(cutSec) {
      const rec = state.refRecorder;
      if (rec.phase === "recording") return;
      stopRefRecPlayback();
      const prevSnap = captureRecSnapshotJs();
      const res = cutTimelineClipsAtSecJs(rec.clips, cutSec);
      if (!res.didCut) return;
      pushRecUndoSnapshotJs(prevSnap);
      rec.clips = res.clips;
      syncRecLayoutJs();
      hideRefRecContextMenu();
      syncRefRecorderUi();
    }

    function executeRefRecDeleteClip(clipIdx) {
      const rec = state.refRecorder;
      if (rec.phase === "recording" || clipIdx === null || clipIdx < 0 || clipIdx >= rec.clips.length) return;
      stopRefRecPlayback();
      const prevSnap = captureRecSnapshotJs();
      const nextClips = deleteTimelineClipAtIndexJs(rec.clips, clipIdx);
      pushRecUndoSnapshotJs(prevSnap);
      rec.clips = nextClips;
      rec.selectedClipIndex = null;
      const nextLayout = getTimelineLayoutJs(nextClips);
      const dur = nextLayout.totalDurationSec;
      rec.trimStartSec = Math.min(rec.trimStartSec, dur);
      rec.trimEndSec = dur;
      rec.playheadSec = Math.min(rec.playheadSec, dur);
      rec.insertSample = Math.min(rec.insertSample, nextLayout.totalSamples);
      rec.phase = nextClips.length === 0 ? "idle" : "paused";
      hideRefRecContextMenu();
      syncRecLayoutJs({ resetTrimToEnd: true, clampPlayhead: true });
      syncRefRecorderUi();
    }

    function executeRefRecCrossfade(boundaryIndex) {
      const rec = state.refRecorder;
      if (rec.phase === "recording") return;
      const leftClip = rec.clips[boundaryIndex];
      const rightClip = rec.clips[boundaryIndex + 1];
      if (!leftClip || !rightClip) return;
      stopRefRecPlayback();
      hideRefRecContextMenu();
      const prevSnap = captureRecSnapshotJs();
      const smart = computeLocalSmartCrossfadeJs(leftClip, rightClip);
      pushRecUndoSnapshotJs(prevSnap);
      rec.clips = rec.clips.map((c, idx) =>
        idx === boundaryIndex + 1
          ? {
              ...c,
              crossfadeInSec: smart.durationSec,
              crossfadeOffsetSec: Number((smart.durationSec * smart.offsetRatio).toFixed(4)),
            }
          : c
      );
      syncRecLayoutJs({ resetTrimToEnd: true, clampPlayhead: true });
      syncRefRecorderUi();
    }

    function stopRefRecRecordingTemporarily() {
      const rec = state.refRecorder;
      if (rec.phase !== "recording") return;
      if (rec.rafId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rec.rafId);
        rec.rafId = null;
      }
      disconnectRefRecNodes();
      if (rec.micStream) {
        rec.micStream.getTracks().forEach((t) => { try { t.stop(); } catch {} });
        rec.micStream = null;
      }
      rec.phase = "paused";
      const sr = rec.sampleRate || 48000;
      const layout = getTimelineLayoutJs(rec.clips);
      const totalDur = layout.totalDurationSec;
      rec.playheadSec = Math.max(0, Math.min(totalDur, rec.lastTakeStartSample / sr));
      if (rec.trimEndSec <= 0 || rec.trimEndSec > totalDur) rec.trimEndSec = totalDur;
      syncRefRecorderUi();
    }

    async function startRefRecRecording() {
      const rec = state.refRecorder;
      if (rec.phase === "recording") return;
      setRefRecError("");
      hideRefRecContextMenu();
      stopRefRecPlayback();

      const srInit = rec.sampleRate || 48000;
      if (rec.insertSample >= srInit * MAX_REC_SEC) {
        setRefRecError("Maximum 10:00 recording length reached.");
        return;
      }

      try {
        let stream = null;
        if (rec.screenAudioArmed) {
          const liveScreen = (rec.screenStream?.getAudioTracks() || []).some((t) => t.readyState === "live");
          if (liveScreen && rec.screenStream) {
            stream = rec.screenStream;
          } else {
            const cap = await acquirePermissiveScreenAudioStreamJs();
            if (cap.isFallbackCarrier) {
              cap.releaseVideoSink?.();
              cap.stream?.getTracks?.().forEach((t) => {
                try { t.stop(); } catch {}
              });
              setRefRecError(cap.sourceLabel || 'Check "Share audio" in the screen picker to record system audio.');
              rec.phase = rec.clips.length > 0 ? "paused" : "idle";
              syncRefRecorderUi();
              return;
            }
            stream = cap.stream;
            rec.releaseScreenVideoSink?.();
            rec.releaseScreenVideoSink = cap.releaseVideoSink || null;
            stream.getAudioTracks().forEach((at) => {
              at.onended = () => {
                if (rec.phase === "recording" && rec.activeCaptureMode === "screen") {
                  stopRefRecRecordingTemporarily();
                }
              };
            });
            rec.screenStream = stream;
          }
          rec.activeCaptureMode = "screen";
        } else {
          const cap = await acquirePermissiveMicStreamJs();
          stream = cap.stream;
          rec.micStream = stream;
          rec.activeCaptureMode = "mic";
        }

        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) throw new Error("Web Audio API unavailable.");
        if (!rec.recCtx || rec.recCtx.state === "closed") {
          rec.recCtx = new AudioCtx({ latencyHint: "interactive" });
        }
        if (rec.recCtx.state === "suspended") await rec.recCtx.resume().catch(() => {});

        if (rec.clips.length > 0) {
          pushRecUndoSnapshotJs();
          const rendered = renderTimelineToChannelsJs(rec.clips);
          rec.activeTakeChannels = rendered.channels.map((ch) => new Float32Array(ch));
          rec.activeTakeSamples = rendered.totalSamples;
          rec.sampleRate = rendered.sampleRate || rec.recCtx.sampleRate || 48000;
        } else {
          rec.sampleRate = rec.recCtx.sampleRate || 48000;
          rec.activeTakeChannels = [];
          rec.activeTakeSamples = 0;
        }

        const sr = rec.sampleRate || 48000;
        const maxSamples = sr * MAX_REC_SEC;
        const audioTracks = stream.getAudioTracks ? stream.getAudioTracks() : [];
        const audioOnly = audioTracks.length > 0 ? new MediaStream(audioTracks) : stream;
        const chNum = Math.min(2, Math.max(1, audioTracks[0]?.getSettings?.().channelCount || 2));

        disconnectRefRecNodes();
        const src = rec.recCtx.createMediaStreamSource(audioOnly);
        const proc = rec.recCtx.createScriptProcessor(2048, chNum, chNum);
        const zeroGain = rec.recCtx.createGain();
        zeroGain.gain.value = 0;

        rec.lastTakeStartSample = rec.insertSample;
        const prevAtEnd = rec.activeTakeSamples === 0 || Math.abs(rec.trimEndSec - rec.activeTakeSamples / sr) < 0.08;
        const activeClipId = `clip_${Date.now().toString(36)}`;

        proc.onaudioprocess = (ev) => {
          if (rec.phase !== "recording") return;
          const inBuf = ev.inputBuffer;
          const nCh = Math.max(1, Math.min(2, inBuf.numberOfChannels || 1));
          const chunkLen = inBuf.length;
          const safeIns = Math.max(0, Math.min(maxSamples, rec.insertSample));
          const copyLen = Math.min(chunkLen, Math.max(0, maxSamples - safeIns));
          const newTotal = Math.max(rec.activeTakeSamples, safeIns + copyLen);
          const nextChannels = [];
          for (let c = 0; c < nCh; c++) {
            const dst = new Float32Array(newTotal);
            const oldCh = rec.activeTakeChannels[c] || rec.activeTakeChannels[0];
            if (oldCh && rec.activeTakeSamples > 0) dst.set(oldCh.subarray(0, rec.activeTakeSamples), 0);
            dst.set(inBuf.getChannelData(c).subarray(0, copyLen), safeIns);
            nextChannels.push(dst);
          }
          rec.activeTakeChannels = nextChannels;
          rec.activeTakeSamples = newTotal;
          rec.insertSample = safeIns + copyLen;
          rec.clips = [
            {
              id: activeClipId,
              channels: nextChannels,
              sampleRate: sr,
              fadeInSec: 0,
              fadeOutSec: 0,
              crossfadeInSec: 0,
              crossfadeOffsetSec: 0,
            },
          ];
          rec.playheadSec = rec.insertSample / sr;
          if (prevAtEnd) rec.trimEndSec = newTotal / sr;
          if (rec.insertSample >= maxSamples) stopRefRecRecordingTemporarily();
        };

        src.connect(proc);
        proc.connect(zeroGain);
        zeroGain.connect(rec.recCtx.destination);
        rec.recSource = src;
        rec.recProcessor = proc;
        rec.recSilenceGain = zeroGain;
        rec.phase = "recording";
        syncRefRecorderUi();

        const tick = () => {
          if (rec.phase !== "recording") return;
          syncRefRecorderUi();
          rec.rafId = requestAnimationFrame(tick);
        };
        rec.rafId = requestAnimationFrame(tick);
      } catch (err) {
        setRefRecError(err.message || String(err));
        rec.phase = rec.clips.length > 0 ? "paused" : "idle";
        syncRefRecorderUi();
      }
    }

    async function startRefRecPlayback() {
      const rec = state.refRecorder;
      if (rec.phase === "recording" || !rec.clips.length) return;
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      try {
        stopRefRecPlayback();
        const rendered = renderTimelineToChannelsJs(rec.clips);
        if (rendered.totalSamples <= 0 || !rendered.channels.length) return;
        if (!rec.playCtx || rec.playCtx.state === "closed") rec.playCtx = new AudioCtx();
        if (rec.playCtx.state === "suspended") await rec.playCtx.resume().catch(() => {});
        const sr = rendered.sampleRate || 48000;
        const nCh = Math.max(1, Math.min(2, rendered.channels.length));
        const aBuf = rec.playCtx.createBuffer(nCh, rendered.totalSamples, sr);
        for (let c = 0; c < nCh; c++) aBuf.getChannelData(c).set(rendered.channels[c].subarray(0, rendered.totalSamples));
        if (!rec.playGain) {
          rec.playGain = rec.playCtx.createGain();
          rec.playGain.connect(rec.playCtx.destination);
        }
        const volVal = Number(el("volumeBar")?.value);
        rec.playGain.gain.value = Number.isFinite(volVal) ? volVal : 1;

        const dur = rendered.durationSeconds;
        const tStart = Math.max(0, Math.min(dur, rec.trimStartSec));
        const tEnd = Math.max(tStart + 0.02, Math.min(dur, rec.trimEndSec || dur));
        let startAt = rec.playheadSec;
        if (!Number.isFinite(startAt) || startAt < tStart || startAt >= tEnd - 0.02) startAt = tStart;

        const srcNode = rec.playCtx.createBufferSource();
        srcNode.buffer = aBuf;
        srcNode.connect(rec.playGain);
        rec.playStartOffsetSec = startAt;
        rec.playStartedAtCtxTime = rec.playCtx.currentTime;
        rec.playStopBoundSec = tEnd;
        rec.playSource = srcNode;
        rec.isPlaying = true;
        syncRefRecorderUi();

        srcNode.onended = () => {
          if (rec.playSource !== srcNode) return;
          rec.playSource = null;
          rec.isPlaying = false;
          const rst = Math.max(tStart, rec.lastTakeStartSample / sr);
          rec.playheadSec = rst <= tEnd - 0.05 ? rst : tStart;
          syncRefRecorderUi();
        };
        srcNode.start(0, startAt, Math.max(0.01, tEnd - startAt));

        const tickPlay = () => {
          if (!rec.isPlaying || !rec.playCtx) return;
          const pos = Math.min(rec.playStopBoundSec, rec.playStartOffsetSec + Math.max(0, rec.playCtx.currentTime - rec.playStartedAtCtxTime));
          rec.playheadSec = pos;
          syncRefRecorderUi();
          if (pos < rec.playStopBoundSec) rec.rafId = requestAnimationFrame(tickPlay);
        };
        rec.rafId = requestAnimationFrame(tickPlay);
      } catch (err) {
        setRefRecError(err.message || String(err));
        rec.isPlaying = false;
        syncRefRecorderUi();
      }
    }

    async function uploadAudioReferenceFiles(files, opts = {}) {
      if (!files.length || !state.project) return null;
      const existingCount = Array.isArray(state.project.audioReferences)
        ? state.project.audioReferences.length
        : 0;
      const remainingSlots = Math.max(0, MAX_REFS_COUNT - existingCount);
      if (remainingSlots <= 0) {
        const statusEl = el("refStatus");
        if (statusEl) {
          statusEl.textContent = `Maximum ${MAX_REFS_COUNT} audio references allowed per project.`;
          statusEl.classList.remove("hidden");
        }
        return null;
      }
      const filesToUpload = files.slice(0, remainingSlots);
      const preSnap = opts?.skipUndo ? null : snapshotEditor();
      let lastAddedRef = null;
      let uploadedAny = false;
      try {
        for (let i = 0; i < filesToUpload.length; i++) {
          const file = filesToUpload[i];
          const analysis = await analyzeAudioReferenceFile(file);
          const headers = {
            "X-Filename": encodeURIComponent(file.name),
            "X-Audio-Type": file.type || "application/octet-stream",
          };
          if (analysis) {
            headers["X-Reference-Analysis"] = encodeURIComponent(JSON.stringify(analysis));
          }
          const resp = await fetch(`/api/projects/${state.project.id}/references`, {
            method: "POST",
            headers,
            body: file,
          });
          const data = await resp.json();
          if (!resp.ok) throw new Error(data.error || "Reference upload failed");
          state.project = data;
          const refs = data.audioReferences || [];
          lastAddedRef = refs[refs.length - 1] || null;
          uploadedAny = true;
        }
        renderAudioReferences();
        if (uploadedAny && preSnap) pushCapturedUndo(preSnap);
        return lastAddedRef;
      } catch (err) {
        if (uploadedAny && preSnap) pushCapturedUndo(preSnap);
        const statusEl = el("refStatus");
        if (statusEl) {
          statusEl.textContent = `Reference error: ${err.message}`;
          statusEl.classList.remove("hidden");
        }
        return null;
      }
    }

    async function replaceEditedAudioReferenceFile(refId, file) {
      if (!state.project || !refId || !file) return false;
      try {
        const analysis = await analyzeAudioReferenceFile(file);
        const headers = {
          "X-Filename": encodeURIComponent(file.name),
          "X-Audio-Type": file.type || "audio/wav",
        };
        if (analysis) {
          headers["X-Reference-Analysis"] = encodeURIComponent(JSON.stringify(analysis));
        }
        const resp = await fetch(`/api/projects/${state.project.id}/references/${refId}/audio`, {
          method: "PUT",
          headers,
          body: file,
        });
        const data = await resp.json();
        if (!resp.ok) throw new Error(data.error || "Failed updating edited audio reference");
        state.project = data;
        renderAudioReferences();
        return true;
      } catch (err) {
        const statusEl = el("refStatus");
        if (statusEl) {
          statusEl.textContent = `Reference edit error: ${err.message}`;
          statusEl.classList.remove("hidden");
        }
        return false;
      }
    }

    async function openRefInRecorderForEdit(ref) {
      if (!state.project || !ref) return;
      cleanupRefRecorderStreamsAndReset(false);
      const rec = state.refRecorder;
      rec.chooserOpen = false;
      rec.open = true;
      rec.editingRefId = ref.id;
      rec.editingFileName = ref.displayName || null;
      setRefRecError("");
      el("refActionChooser")?.classList.add("hidden");
      el("refUploadLabel")?.classList.add("hidden");
      el("refRecorderCard")?.classList.remove("hidden");

      const saved = state.refRecorderSessions?.[ref.id];
      if (saved && Array.isArray(saved.clips) && saved.clips.length > 0) {
        rec.sampleRate = saved.sampleRate || 48000;
        rec.zoom = Math.max(1, saved.zoom || 1);
        rec.viewStartSec = Math.max(0, saved.viewStartSec || 0);
        rec.undoStack = (saved.undoStack || []).map((s) => cloneTimelineSnapshotJs(s));
        rec.redoStack = (saved.redoStack || []).map((s) => cloneTimelineSnapshotJs(s));
        applyRecSnapshotJs(saved);
        return;
      }

      try {
        const resp = await fetch(`/api/projects/${state.project.id}/references/${ref.id}?t=${encodeURIComponent(ref.sha256 || "1")}`);
        if (!resp.ok) throw new Error("Unable to load audio reference into editor.");
        const arrBuf = await resp.arrayBuffer();
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) throw new Error("Web Audio API unavailable.");
        const ctx = new AudioCtx();
        try {
          const decoded = await ctx.decodeAudioData(arrBuf);
          const chCount = Math.max(1, Math.min(2, decoded.numberOfChannels || 1));
          const channels = [];
          for (let c = 0; c < chCount; c++) channels.push(new Float32Array(decoded.getChannelData(c)));
          const dur = (channels[0]?.length || 0) / (decoded.sampleRate || 48000);
          rec.sampleRate = decoded.sampleRate || 48000;
          rec.clips = [
            {
              id: `clip_${Date.now().toString(36)}`,
              channels,
              sampleRate: rec.sampleRate,
              fadeInSec: 0,
              fadeOutSec: 0,
              crossfadeInSec: 0,
              crossfadeOffsetSec: 0,
            },
          ];
          rec.trimStartSec = 0;
          rec.trimEndSec = dur;
          rec.playheadSec = 0;
          rec.insertSample = channels[0]?.length || 0;
          rec.phase = dur > 0.02 ? "paused" : "idle";
          syncRefRecorderUi();
        } finally {
          ctx.close?.().catch(() => {});
        }
      } catch (err) {
        setRefRecError(err.message || "Could not decode audio reference.");
        syncRefRecorderUi();
      }
    }

    state._recorderApi = {
      openForEdit: openRefInRecorderForEdit,
      resetAndClose: () => cleanupRefRecorderStreamsAndReset(true),
      executeCutAt: executeRefRecCutAt,
      executeCrossfade: executeRefRecCrossfade,
      executeDeleteClip: executeRefRecDeleteClip,
      undo: handleRefRecUndo,
      redo: handleRefRecRedo,
    };

    function recXToTimeSec(clientX) {
      const box = el("refRecWaveWrap");
      const rec = state.refRecorder;
      const total = getTimelineLayoutJs(rec.clips).totalDurationSec;
      if (!box || total <= 0) return 0;
      const rect = box.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      const viewSpan = total / Math.max(1, rec.zoom || 1);
      const vStart = Math.max(0, Math.min(total - viewSpan, rec.viewStartSec || 0));
      return Math.max(0, Math.min(total, vStart + ratio * viewSpan));
    }

    el("refUploadLabel")?.addEventListener("click", (e) => {
      if (e.target === el("refFileInput")) return;
      e.preventDefault();
      if (!state.project) return;
      const refs = state.project.audioReferences || [];
      if (refs.length >= MAX_REFS_COUNT) return;
      state.refRecorder.chooserOpen = true;
      state.refRecorder.open = false;
      el("refUploadLabel")?.classList.add("hidden");
      el("refActionChooser")?.classList.remove("hidden");
    });

    el("btnRefChooserClose")?.addEventListener("click", () => {
      state.refRecorder.chooserOpen = false;
      el("refActionChooser")?.classList.add("hidden");
      const refs = state.project?.audioReferences || [];
      el("refUploadLabel")?.classList.toggle("hidden", refs.length >= MAX_REFS_COUNT);
    });

    el("btnRefChooseUpload")?.addEventListener("click", () => {
      state.refRecorder.chooserOpen = false;
      el("refActionChooser")?.classList.add("hidden");
      const refs = state.project?.audioReferences || [];
      el("refUploadLabel")?.classList.toggle("hidden", refs.length >= MAX_REFS_COUNT);
      el("refFileInput")?.click();
    });

    el("btnRefChooseRecord")?.addEventListener("click", () => {
      cleanupRefRecorderStreamsAndReset(false);
      state.refRecorder.chooserOpen = false;
      state.refRecorder.open = true;
      setRefRecError("");
      el("refActionChooser")?.classList.add("hidden");
      el("refUploadLabel")?.classList.add("hidden");
      el("refRecorderCard")?.classList.remove("hidden");
      syncRefRecorderUi();
    });

    el("btnRefRecClose")?.addEventListener("click", () => {
      cleanupRefRecorderStreamsAndReset(true);
    });

    el("btnRefRecUndo")?.addEventListener("click", handleRefRecUndo);
    el("btnRefRecRedo")?.addEventListener("click", handleRefRecRedo);
    el("btnRefRecZoomReset")?.addEventListener("click", () => {
      state.refRecorder.zoom = 1;
      state.refRecorder.viewStartSec = 0;
      syncRefRecorderUi();
    });
    el("refRecZoomPan")?.addEventListener("input", (e) => {
      state.refRecorder.viewStartSec = Number(e.target.value) || 0;
      syncRefRecorderUi();
    });

    el("btnRefRecScreenAudio")?.addEventListener("click", () => {
      const rec = state.refRecorder;
      if (rec.phase === "recording" && rec.activeCaptureMode === "screen") {
        stopRefRecRecordingTemporarily();
        return;
      }
      rec.screenAudioArmed = !rec.screenAudioArmed;
      if (!rec.screenAudioArmed && rec.screenStream && rec.phase !== "recording") {
        rec.screenStream.getTracks().forEach((t) => { try { t.stop(); } catch {} });
        rec.screenStream = null;
      }
      syncRefRecorderUi();
    });

    el("btnRefRecPunch")?.addEventListener("click", () => {
      startRefRecRecording();
    });

    el("btnRefRecCenter")?.addEventListener("click", () => {
      const rec = state.refRecorder;
      if (rec.phase === "idle") startRefRecRecording();
      else if (rec.phase === "recording") stopRefRecRecordingTemporarily();
      else if (rec.isPlaying) stopRefRecPlayback();
      else startRefRecPlayback();
    });

    el("btnRefRecDone")?.addEventListener("click", async () => {
      const rec = state.refRecorder;
      if (rec.phase === "recording") stopRefRecRecordingTemporarily();
      stopRefRecPlayback();
      hideRefRecContextMenu();
      if (!rec.clips.length) return;
      const rendered = renderTimelineToChannelsJs(rec.clips, rec.trimStartSec, rec.trimEndSec);
      if (rendered.totalSamples <= 0 || !rendered.channels.length) return;
      const wavBlob = encodeLosslessWav24Js(rendered.channels, rendered.sampleRate);
      const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, "");
      const targetRefId = rec.editingRefId;
      const baseStem = rec.editingFileName
        ? String(rec.editingFileName).replace(/\.[^.]+$/, "")
        : `Recording_${(state.project?.audioReferences?.length || 0) + 1}_${stamp}`;
      const wavFile = new File([wavBlob], `${baseStem}.wav`, { type: "audio/wav" });
      const preSnap = snapshotEditor();
      const savedSessionState = {
        ...captureRecSnapshotJs(),
        sampleRate: rec.sampleRate || 48000,
        zoom: rec.zoom || 1,
        viewStartSec: rec.viewStartSec || 0,
        undoStack: (rec.undoStack || []).map((s) => cloneTimelineSnapshotJs(s)),
        redoStack: (rec.redoStack || []).map((s) => cloneTimelineSnapshotJs(s)),
      };
      cleanupRefRecorderStreamsAndReset(true);
      if (targetRefId) {
        state.refRecorderSessions[targetRefId] = savedSessionState;
        const replaced = await replaceEditedAudioReferenceFile(targetRefId, wavFile);
        if (replaced) pushCapturedUndo(preSnap);
      } else {
        const added = await uploadAudioReferenceFiles([wavFile], { skipUndo: true });
        if (added?.id) {
          state.refRecorderSessions[added.id] = savedSessionState;
          pushCapturedUndo(preSnap);
        }
      }
    });

    el("btnRefCtxCut")?.addEventListener("click", (e) => {
      e.stopPropagation();
      const cm = state.refRecorder.contextMenu;
      if (cm?.canCut) executeRefRecCutAt(cm.clickSec);
    });
    el("btnRefCtxCrossfade")?.addEventListener("click", (e) => {
      e.stopPropagation();
      const cm = state.refRecorder.contextMenu;
      if (cm?.canCrossfade && cm.boundaryIndex !== null) executeRefRecCrossfade(cm.boundaryIndex);
    });
    el("btnRefCtxDelete")?.addEventListener("click", (e) => {
      e.stopPropagation();
      const cm = state.refRecorder.contextMenu;
      if (cm?.canDelete && cm.clipIndex !== null) executeRefRecDeleteClip(cm.clipIndex);
    });

    el("refRecWaveWrap")?.addEventListener(
      "wheel",
      (e) => {
        const rec = state.refRecorder;
        const total = getTimelineLayoutJs(rec.clips).totalDurationSec;
        if (total <= 0.02) return;
        e.preventDefault();
        e.stopPropagation();
        const box = e.currentTarget;
        const rect = box.getBoundingClientRect();
        const pointerRatio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));

        if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
          const viewSpan = total / Math.max(1, rec.zoom || 1);
          const maxStart = Math.max(0, total - viewSpan);
          const delta = ((e.deltaX || e.deltaY) / 300) * viewSpan;
          rec.viewStartSec = Math.max(0, Math.min(maxStart, (rec.viewStartSec || 0) + delta));
          syncRefRecorderUi();
          return;
        }
        const oldZoom = Math.max(1, rec.zoom || 1);
        const oldSpan = total / oldZoom;
        const oldStart = Math.max(0, Math.min(total - oldSpan, rec.viewStartSec || 0));
        const anchorSec = oldStart + pointerRatio * oldSpan;
        const factor = e.deltaY < 0 ? 1.25 : 0.8;
        const nextZoom = Math.max(1, Math.min(50, Number((oldZoom * factor).toFixed(3))));
        const nextSpan = total / nextZoom;
        const rawStart = anchorSec - pointerRatio * nextSpan;
        rec.zoom = nextZoom <= 1.01 ? 1 : nextZoom;
        rec.viewStartSec = rec.zoom <= 1.01 ? 0 : Math.max(0, Math.min(total - nextSpan, rawStart));
        syncRefRecorderUi();
      },
      { passive: false }
    );

    el("refRecWaveWrap")?.addEventListener("pointerdown", (e) => {
      const rec = state.refRecorder;
      if (e.button !== 0 || rec.phase === "recording") return;
      const box = e.currentTarget;
      const layout = getTimelineLayoutJs(rec.clips);
      if (!box || layout.totalDurationSec <= 0) return;
      const rect = box.getBoundingClientRect();
      const localY = e.clientY - rect.top;
      const localX = e.clientX - rect.left;
      const dur = layout.totalDurationSec;
      const viewSpan = dur / Math.max(1, rec.zoom || 1);
      const vStart = Math.max(0, Math.min(dur - viewSpan, rec.viewStartSec || 0));
      const secToPx = (s) => ((s - vStart) / Math.max(1e-6, viewSpan)) * rect.width;

      if (localY <= 22) {
        for (const span of layout.spans) {
          const tlPx = secToPx(span.startSec + (span.clip.fadeInSec || 0));
          const trPx = secToPx(span.endSec - (span.clip.fadeOutSec || 0));
          if (Math.abs(localX - tlPx) <= 10) {
            e.stopPropagation();
            rec.dragMoved = false;
            rec.dragState = { kind: "fadeIn", clipIndex: span.clipIndex, spanStartSec: span.startSec, rawDurSec: span.rawDurSec, baseline: captureRecSnapshotJs() };
            return;
          }
          if (Math.abs(localX - trPx) <= 10) {
            e.stopPropagation();
            rec.dragMoved = false;
            rec.dragState = { kind: "fadeOut", clipIndex: span.clipIndex, spanEndSec: span.endSec, rawDurSec: span.rawDurSec, baseline: captureRecSnapshotJs() };
            return;
          }
        }
      }

      for (const b of layout.boundaries) {
        if (b.crossfadeInSec <= 0) continue;
        const x0Px = secToPx(b.xfadeStartSec);
        const x1Px = secToPx(b.xfadeEndSec);
        const xCPx = secToPx(b.cutSec);
        const maxDur = Math.max(0.02, Math.min(layout.spans[b.leftClipIndex].rawDurSec * 0.48, layout.spans[b.rightClipIndex].rawDurSec * 0.48));
        if (localY >= rect.height - 20 && Math.abs(localX - x0Px) <= 10) {
          e.stopPropagation();
          rec.dragMoved = false;
          rec.dragState = { kind: "xfadeLeft", rightClipIndex: b.rightClipIndex, fixedEndSec: b.xfadeEndSec, maxDurSec: maxDur, baseline: captureRecSnapshotJs() };
          return;
        }
        if (localY >= rect.height - 20 && Math.abs(localX - x1Px) <= 10) {
          e.stopPropagation();
          rec.dragMoved = false;
          rec.dragState = { kind: "xfadeRight", rightClipIndex: b.rightClipIndex, fixedStartSec: b.xfadeStartSec, maxDurSec: maxDur, baseline: captureRecSnapshotJs() };
          return;
        }
        if (Math.abs(localX - xCPx) <= 9) {
          e.stopPropagation();
          rec.dragMoved = false;
          rec.dragState = { kind: "xfadeCenter", rightClipIndex: b.rightClipIndex, startXSec: recXToTimeSec(e.clientX), origOffsetSec: b.crossfadeOffsetSec, maxOffsetSec: b.crossfadeInSec * 0.45, baseline: captureRecSnapshotJs() };
          return;
        }
      }
    });

    el("refRecWaveWrap")?.addEventListener("click", (e) => {
      hideRefRecContextMenu();
      const rec = state.refRecorder;
      if (rec.dragState || rec.dragMoved || rec.phase === "recording") {
        rec.dragMoved = false;
        return;
      }
      const layout = getTimelineLayoutJs(rec.clips);
      if (layout.totalDurationSec <= 0) return;
      const clickedSec = recXToTimeSec(e.clientX);
      const sr = layout.sampleRate || 48000;
      const samplePos = Math.max(0, Math.min(layout.totalSamples, Math.round(clickedSec * sr)));
      const hitSpan = layout.spans.find((s) => clickedSec >= s.startSec && clickedSec <= s.endSec);
      rec.selectedClipIndex = hitSpan ? hitSpan.clipIndex : null;
      rec.insertSample = samplePos;
      rec.lastTakeStartSample = samplePos;
      rec.playheadSec = clickedSec;
      if (rec.isPlaying) startRefRecPlayback();
      else syncRefRecorderUi();
    });

    el("refRecWaveWrap")?.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const rec = state.refRecorder;
      if (rec.phase === "recording") return;
      const box = e.currentTarget;
      const layout = getTimelineLayoutJs(rec.clips);
      const total = layout.totalDurationSec;
      if (!box || total <= 0.04 || layout.spans.length === 0) return;
      const rect = box.getBoundingClientRect();
      const clickSec = recXToTimeSec(e.clientX);
      const viewSpan = total / Math.max(1, rec.zoom || 1);
      const vStart = Math.max(0, Math.min(total - viewSpan, rec.viewStartSec || 0));
      const clickPx = e.clientX - rect.left;
      const secToPx = (s) => ((s - vStart) / Math.max(1e-6, viewSpan)) * rect.width;

      let hitBoundary = null;
      let bestDist = Infinity;
      for (const b of layout.boundaries) {
        const dist = Math.min(
          Math.abs(clickPx - secToPx(b.cutSec)),
          Math.abs(clickPx - secToPx(b.xfadeStartSec)),
          Math.abs(clickPx - secToPx(b.xfadeEndSec))
        );
        if (dist <= 16 && dist < bestDist) {
          bestDist = dist;
          hitBoundary = b;
        }
      }
      const hitSpan = layout.spans.find((s) => clickSec >= s.startSec && clickSec <= s.endSec) || layout.spans[0];
      if (hitSpan) rec.selectedClipIndex = hitSpan.clipIndex;
      const canCut = Boolean(hitSpan && clickSec > hitSpan.startSec + 0.025 && clickSec < hitSpan.endSec - 0.025);
      const canCrossfade = hitBoundary !== null;
      const canDelete = Boolean(hitSpan);
      rec.contextMenu = {
        clickSec,
        clipIndex: hitSpan ? hitSpan.clipIndex : null,
        boundaryIndex: hitBoundary ? hitBoundary.boundaryIndex : null,
        canCut,
        canCrossfade,
        canDelete,
      };
      const menuEl = el("refRecContextMenu");
      if (menuEl) {
        menuEl.style.left = `${Math.min(window.innerWidth - 165, Math.max(8, e.clientX || rect.left + 20))}px`;
        menuEl.style.top = `${Math.min(window.innerHeight - 130, Math.max(8, e.clientY || rect.top + 20))}px`;
        const cutBtn = el("btnRefCtxCut");
        const xfadeBtn = el("btnRefCtxCrossfade");
        const delBtn = el("btnRefCtxDelete");
        if (cutBtn) cutBtn.disabled = !canCut;
        if (xfadeBtn) xfadeBtn.disabled = !canCrossfade;
        if (delBtn) delBtn.disabled = !canDelete;
        menuEl.classList.remove("hidden");
      }
      syncRefRecorderUi();
    });

    el("refRecTrimStartHandle")?.addEventListener("pointerdown", (e) => {
      e.stopPropagation();
      state.refRecorder.dragMoved = false;
      state.refRecorder.dragState = { kind: "trimStart", baseline: captureRecSnapshotJs() };
    });
    el("refRecTrimEndHandle")?.addEventListener("pointerdown", (e) => {
      e.stopPropagation();
      state.refRecorder.dragMoved = false;
      state.refRecorder.dragState = { kind: "trimEnd", baseline: captureRecSnapshotJs() };
    });
    window.addEventListener("pointermove", (ev) => {
      const rec = state.refRecorder;
      const drag = rec.dragState;
      if (!drag) return;
      rec.dragMoved = true;
      const total = getTimelineLayoutJs(rec.clips).totalDurationSec;
      if (total <= 0) return;
      const sec = recXToTimeSec(ev.clientX);
      if (drag.kind === "trimStart") {
        rec.trimStartSec = Math.max(0, Math.min((rec.trimEndSec || total) - 0.05, sec));
        if (rec.playheadSec < rec.trimStartSec) rec.playheadSec = rec.trimStartSec;
      } else if (drag.kind === "trimEnd") {
        rec.trimEndSec = Math.max(rec.trimStartSec + 0.05, Math.min(total, sec));
        if (rec.playheadSec > rec.trimEndSec) rec.playheadSec = rec.trimEndSec;
      } else if (drag.kind === "fadeIn") {
        const target = rec.clips[drag.clipIndex];
        if (!target) return;
        const maxFade = Math.max(0, drag.rawDurSec - (target.fadeOutSec || 0) - 0.01);
        const nextFadeIn = Math.max(0, Math.min(maxFade, sec - drag.spanStartSec));
        rec.clips = rec.clips.map((c, idx) => (idx === drag.clipIndex ? { ...c, fadeInSec: Number(nextFadeIn.toFixed(4)) } : c));
      } else if (drag.kind === "fadeOut") {
        const target = rec.clips[drag.clipIndex];
        if (!target) return;
        const maxFade = Math.max(0, drag.rawDurSec - (target.fadeInSec || 0) - 0.01);
        const nextFadeOut = Math.max(0, Math.min(maxFade, drag.spanEndSec - sec));
        rec.clips = rec.clips.map((c, idx) => (idx === drag.clipIndex ? { ...c, fadeOutSec: Number(nextFadeOut.toFixed(4)) } : c));
      } else if (drag.kind === "xfadeCenter") {
        const delta = sec - drag.startXSec;
        const nextOffset = Math.max(-drag.maxOffsetSec, Math.min(drag.maxOffsetSec, drag.origOffsetSec + delta));
        rec.clips = rec.clips.map((c, idx) => (idx === drag.rightClipIndex ? { ...c, crossfadeOffsetSec: Number(nextOffset.toFixed(4)) } : c));
      } else if (drag.kind === "xfadeLeft") {
        const nextDur = Math.max(0.01, Math.min(drag.maxDurSec, drag.fixedEndSec - sec));
        rec.clips = rec.clips.map((c, idx) => (idx === drag.rightClipIndex ? { ...c, crossfadeInSec: Number(nextDur.toFixed(4)) } : c));
        syncRecLayoutJs({ resetTrimToEnd: true, clampPlayhead: true });
      } else if (drag.kind === "xfadeRight") {
        const nextDur = Math.max(0.01, Math.min(drag.maxDurSec, sec - drag.fixedStartSec));
        rec.clips = rec.clips.map((c, idx) => (idx === drag.rightClipIndex ? { ...c, crossfadeInSec: Number(nextDur.toFixed(4)) } : c));
        syncRecLayoutJs({ resetTrimToEnd: true, clampPlayhead: true });
      }
      syncRefRecorderUi();
    });
    window.addEventListener("pointerup", () => {
      const rec = state.refRecorder;
      const drag = rec?.dragState;
      if (rec) rec.dragState = null;
      if (drag && rec.dragMoved) {
        pushRecUndoSnapshotJs(drag.baseline);
        syncRefRecorderUi();
      }
      if (rec) rec.dragMoved = false;
    });

    window.addEventListener("click", () => {
      if (state.openRefPencilMenuId) {
        state.openRefPencilMenuId = null;
        el("refList")?.querySelectorAll?.(".ref-pencil-menu").forEach((m) => m.classList.add("hidden"));
      }
      hideRefRecContextMenu();
    });

    window.addEventListener(
      "keydown",
      (e) => {
        if (e.key === "Escape") {
          if (state.openRefPencilMenuId) {
            state.openRefPencilMenuId = null;
            el("refList")?.querySelectorAll?.(".ref-pencil-menu").forEach((m) => m.classList.add("hidden"));
          }
          hideRefRecContextMenu();
        }
        const rec = state.refRecorder;
        if (!rec?.open) return;
        const target = e.target;
        const tag = target?.tagName?.toUpperCase() || "";
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target?.isContentEditable) return;

        if ((e.ctrlKey || e.metaKey) && String(e.key || "").toLowerCase() === "z") {
          e.preventDefault();
          e.stopPropagation();
          if (e.shiftKey) handleRefRecRedo();
          else handleRefRecUndo();
          return;
        }
        if ((e.ctrlKey || e.metaKey) && String(e.key || "").toLowerCase() === "y") {
          e.preventDefault();
          e.stopPropagation();
          handleRefRecRedo();
          return;
        }
        if ((e.key === "Delete" || e.key === "Backspace") && rec.selectedClipIndex !== null && rec.phase !== "recording") {
          e.preventDefault();
          e.stopPropagation();
          executeRefRecDeleteClip(rec.selectedClipIndex);
          return;
        }

        if (e.code !== "Space" && e.key !== " ") return;
        e.preventDefault();
        e.stopPropagation();
        if (e.ctrlKey || e.metaKey) {
          if (rec.phase !== "recording") startRefRecRecording();
          return;
        }
        if (rec.phase === "idle") startRefRecRecording();
        else if (rec.phase === "recording") stopRefRecRecordingTemporarily();
        else if (rec.isPlaying) stopRefRecPlayback();
        else startRefRecPlayback();
      },
      true
    );

    el("refFileInput").addEventListener("change", async (e) => {
      const files = Array.from(e.target.files || []);
      e.target.value = "";
      state.refRecorder.chooserOpen = false;
      el("refActionChooser")?.classList.add("hidden");
      await uploadAudioReferenceFiles(files);
    });

    // Image Reference (Album Artwork) upload, remove in header, 2D omnidirectional crop + hover arrow pan + fullscreen metadata editing & reorder
    el("imgFileInput").addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file || !state.project) return;
      const preSnap = snapshotEditor();
      el("imgStatus").classList.remove("hidden");
      el("imgStatus").textContent = "Analyzing artwork vibe & saving to D:...";
      try {
        const analysis = await analyzeImageReferenceFile(file);
        const headers = {
          "X-Filename": encodeURIComponent(file.name),
          "X-Image-Type": file.type || "application/octet-stream",
        };
        if (analysis) {
          headers["X-Image-Analysis"] = encodeURIComponent(JSON.stringify(analysis));
        }
        const resp = await fetch(`/api/projects/${state.project.id}/image`, {
          method: "POST",
          headers,
          body: file,
        });
        const data = await resp.json();
        if (!resp.ok) throw new Error(data.error || "Image upload failed");
        const oldKey = artworkCropStorageKey(state.project);
        if (oldKey && typeof localStorage !== "undefined") {
          try { localStorage.removeItem(oldKey); } catch {}
        }
        state.project = data;
        setArtworkCrop(1, 0, 0, false);
        renderImageReference();
        pushCapturedUndo(preSnap);
      } catch (err) {
        el("imgStatus").classList.remove("hidden");
        el("imgStatus").textContent = `Artwork error: ${err.message}`;
      } finally {
        e.target.value = "";
      }
    });

    el("btnRemoveImg").addEventListener("click", async (e) => {
      if (e.preventDefault) e.preventDefault();
      if (e.stopPropagation) e.stopPropagation();
      if (!state.project) return;
      const preSnap = snapshotEditor();
      if (state.artworkCropSyncTimer) {
        clearTimeout(state.artworkCropSyncTimer);
        state.artworkCropSyncTimer = null;
      }
      try {
        const oldKey = artworkCropStorageKey(state.project);
        if (oldKey && typeof localStorage !== "undefined") {
          try { localStorage.removeItem(oldKey); } catch {}
        }
        const updated = await apiJson(`/api/projects/${state.project.id}/image`, {
          method: "DELETE",
        });
        state.project = updated;
        setArtworkCrop(1, 0, 0, false);
        renderImageReference();
        pushCapturedUndo(preSnap);
      } catch (err) {
        el("imgStatus").classList.remove("hidden");
        el("imgStatus").textContent = `Remove error: ${err.message}`;
      }
    });

    const thumbBtnEl = el("artworkThumbBtn");
    const fullStageEl = el("artworkFullStage");
    let artworkDragState = {
      dragging: false,
      moved: false,
      startX: 0,
      startY: 0,
      startPanX: 0,
      startPanY: 0,
      boxWidth: 240,
      boxHeight: 240,
      sourceEl: null,
      startSnap: null,
    };

    const startArtworkDrag = (sourceEl, clientX, clientY) => {
      const rect =
        sourceEl && typeof sourceEl.getBoundingClientRect === "function"
          ? sourceEl.getBoundingClientRect()
          : null;
      const defaultSide = sourceEl === fullStageEl ? 520 : 240;
      const bw = rect && rect.width > 0 ? rect.width : defaultSide;
      const bh = rect && rect.height > 0 ? rect.height : bw;
      artworkDragState = {
        dragging: true,
        moved: false,
        startX: Number(clientX || 0),
        startY: Number(clientY || 0),
        startPanX: (state.artworkCrop && state.artworkCrop.panX) || 0,
        startPanY: (state.artworkCrop && state.artworkCrop.panY) || 0,
        boxWidth: bw,
        boxHeight: bh,
        sourceEl,
        startSnap: snapshotEditor(),
      };
      if (state.artworkCrop && state.artworkCrop.zoom > 1 && sourceEl?.classList) {
        sourceEl.classList.add("is-dragging");
      }
    };

    const onArtworkDragMove = (ev) => {
      if (!artworkDragState.dragging) return;
      const clientX =
        ev.touches && ev.touches.length ? ev.touches[0].clientX : Number(ev.clientX || 0);
      const clientY =
        ev.touches && ev.touches.length ? ev.touches[0].clientY : Number(ev.clientY ?? artworkDragState.startY);
      const dx = clientX - artworkDragState.startX;
      const dy = clientY - artworkDragState.startY;
      if (Math.hypot(dx, dy) > 4) {
        artworkDragState.moved = true;
        state.suppressArtworkClick = true;
      }
      const curZoom = (state.artworkCrop && state.artworkCrop.zoom) || 1;
      if (curZoom > 1) {
        if (ev.cancelable) ev.preventDefault();
        const boxW = Math.max(80, artworkDragState.boxWidth || 240);
        const boxH = Math.max(80, artworkDragState.boxHeight || boxW);
        setArtworkCrop(
          curZoom,
          artworkDragState.startPanX + dx / boxW,
          artworkDragState.startPanY + dy / boxH,
          true
        );
      }
    };

    const onArtworkDragEnd = () => {
      if (!artworkDragState.dragging) return;
      const wasMoved = artworkDragState.moved;
      const src = artworkDragState.sourceEl;
      const startSnap = artworkDragState.startSnap;
      artworkDragState.dragging = false;
      artworkDragState.moved = false;
      artworkDragState.sourceEl = null;
      artworkDragState.startSnap = null;
      if (src?.classList) src.classList.remove("is-dragging");
      if (wasMoved && ((state.artworkCrop?.zoom || 1) > 1) && startSnap) {
        pushCapturedUndo(startSnap);
      }
      if (wasMoved) {
        setTimeout(() => {
          state.suppressArtworkClick = false;
        }, 60);
      } else {
        state.suppressArtworkClick = false;
      }
    };

    document.addEventListener("mousemove", onArtworkDragMove);
    document.addEventListener("touchmove", onArtworkDragMove, { passive: false });
    document.addEventListener("mouseup", onArtworkDragEnd);
    document.addEventListener("touchend", onArtworkDragEnd);

    const bindArtworkInteract = (targetEl, hoverKey) => {
      if (!targetEl) return;
      targetEl.addEventListener("mouseenter", () => {
        state.artworkHoverTarget = hoverKey;
      });
      targetEl.addEventListener("mouseleave", () => {
        if (state.artworkHoverTarget === hoverKey) state.artworkHoverTarget = null;
      });
      targetEl.addEventListener(
        "wheel",
        (e) => {
          if (e.cancelable) e.preventDefault();
          e.stopPropagation();
          state.artworkHoverTarget = hoverKey;
          handleArtworkWheel(e.deltaY);
        },
        { passive: false }
      );
      targetEl.addEventListener("mousedown", (e) => {
        if (e.button !== undefined && e.button !== 0) return;
        if (e.stopPropagation) e.stopPropagation();
        state.artworkBackdropDownTarget = targetEl;
        state.artworkHoverTarget = hoverKey;
        startArtworkDrag(targetEl, e.clientX, e.clientY);
      });
      targetEl.addEventListener(
        "touchstart",
        (e) => {
          if (!e.touches || !e.touches.length) return;
          if (e.stopPropagation) e.stopPropagation();
          state.artworkHoverTarget = hoverKey;
          startArtworkDrag(targetEl, e.touches[0].clientX, e.touches[0].clientY);
        },
        { passive: true }
      );
    };

    bindArtworkInteract(thumbBtnEl, "thumb");
    bindArtworkInteract(fullStageEl, "full");
    if (fullStageEl) {
      fullStageEl.addEventListener("click", (e) => e.stopPropagation());
    }

    thumbBtnEl.addEventListener("click", () => {
      if (state.suppressArtworkClick) {
        state.suppressArtworkClick = false;
        return;
      }
      openArtworkModal();
    });
    el("btnCloseArtworkModal").addEventListener("click", closeArtworkModal);
    el("artworkModal").addEventListener("mousedown", (e) => {
      state.artworkBackdropDownTarget = e.target;
    });
    el("artworkModal").addEventListener("click", (e) => {
      const clickedModalBackdrop =
        e.target === el("artworkModal") && state.artworkBackdropDownTarget === el("artworkModal");
      state.artworkBackdropDownTarget = null;
      if (clickedModalBackdrop) closeArtworkModal();
    });

    // Fullscreen modal inline Title editing (Enter saves & locks into Song Setup + AI context)
    const modalTitleBtn = el("artworkModalTitle");
    const modalTitleInput = el("artworkModalTitleInput");
    if (modalTitleBtn && modalTitleInput) {
      modalTitleBtn.addEventListener("click", (e) => {
        if (e.stopPropagation) e.stopPropagation();
        if (state.suppressArtworkMetaClick) {
          state.suppressArtworkMetaClick = false;
          return;
        }
        if (!state.project) return;
        state.artworkModalEditingField = "title";
        modalTitleInput.value = String((state.project.brief && state.project.brief.title) || "").trim();
        renderArtworkModalMeta();
        if (typeof modalTitleInput.focus === "function") modalTitleInput.focus();
        if (typeof modalTitleInput.select === "function") modalTitleInput.select();
      });
      modalTitleInput.addEventListener("keydown", async (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          if (e.stopPropagation) e.stopPropagation();
          if (!state.project) return;
          const cleanTitle = String(modalTitleInput.value || "").trim().slice(0, 120);
          if (cleanTitle !== String(state.project.brief.title || "")) {
            pushUndo();
          }
          state.project.brief.title = cleanTitle;
          el("briefTitle").value = cleanTitle;
          renderTitleLockSummary();
          state.artworkModalEditingField = null;
          renderArtworkModalMeta();
          await saveCurrentProject(false);
        } else if (e.key === "Escape") {
          e.preventDefault();
          if (e.stopPropagation) e.stopPropagation();
          state.artworkModalEditingField = null;
          renderArtworkModalMeta();
        }
      });
    }

    // Fullscreen modal inline Description editing (Enter saves & locks into image reference + AI context; Dimensions stay read-only)
    const modalDescBtn = el("artworkModalDescText");
    const modalDescInput = el("artworkModalDescInput");
    if (modalDescBtn && modalDescInput) {
      modalDescBtn.addEventListener("click", (e) => {
        if (e.stopPropagation) e.stopPropagation();
        if (state.suppressArtworkMetaClick) {
          state.suppressArtworkMetaClick = false;
          return;
        }
        if (!state.project?.imageReference) return;
        state.artworkModalEditingField = "description";
        modalDescInput.value = getImageEditableDescription(state.project.imageReference);
        renderArtworkModalMeta();
        resizeArtworkModalDescInput();
        if (typeof modalDescInput.focus === "function") modalDescInput.focus();
        if (typeof modalDescInput.select === "function") modalDescInput.select();
      });
      modalDescInput.addEventListener("input", () => {
        resizeArtworkModalDescInput();
      });
      modalDescInput.addEventListener("keydown", async (e) => {
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          if (e.stopPropagation) e.stopPropagation();
          if (!state.project?.imageReference) return;
          const cleanDesc = String(modalDescInput.value || "").trim().slice(0, 1500);
          const locked = Boolean(cleanDesc);
          const prevDesc = getImageEditableDescription(state.project.imageReference);
          const prevLocked = Boolean(state.project.imageReference.userLockedDescription);
          const preSnap =
            cleanDesc !== prevDesc || locked !== prevLocked ? snapshotEditor() : null;
          try {
            const updated = await apiJson(`/api/projects/${state.project.id}/image`, {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                description: cleanDesc,
                userLockedDescription: locked,
              }),
            });
            state.project = updated;
          } catch {
            const a = state.project.imageReference.analysis || {};
            const dims = getImageDimensionsText(state.project.imageReference);
            a.description = cleanDesc;
            a.vibeSummary = `${cleanDesc}${dims ? ` ${dims}` : ""}`.trim();
            state.project.imageReference.analysis = a;
            state.project.imageReference.userLockedDescription = locked;
          }
          if (preSnap) pushCapturedUndo(preSnap);
          state.artworkModalEditingField = null;
          renderImageReference();
          renderArtworkModalMeta();
        } else if (e.key === "Escape") {
          e.preventDefault();
          if (e.stopPropagation) e.stopPropagation();
          state.artworkModalEditingField = null;
          renderArtworkModalMeta();
        }
      });
    }

    // Fullscreen modal metadata row pointer drag-to-reorder across Above/Below zones (Title, Filename, Description)
    let metaReorderState = {
      dragging: false,
      moved: false,
      key: null,
      startY: 0,
      startAbove: [],
      startBelow: ["title", "filename", "description"],
      activeRowEl: null,
      startSnap: null,
    };

    const persistMetaLayout = async (nextLayout) => {
      const cleanLayout = normalizeArtworkModalLayout(nextLayout);
      const cleanOrder = metaOrderFromLayout(cleanLayout);
      state.artworkModalLayout = cleanLayout;
      state.artworkMetaOrder = cleanOrder;
      if (state.project?.imageReference) {
        state.project.imageReference.metaLayout = cleanLayout;
        state.project.imageReference.metaOrder = cleanOrder;
      }
      const layoutKey = artworkMetaLayoutStorageKey(state.project);
      const orderKey = artworkMetaOrderStorageKey(state.project);
      if (typeof localStorage !== "undefined") {
        try {
          if (layoutKey) localStorage.setItem(layoutKey, JSON.stringify(cleanLayout));
          if (orderKey) localStorage.setItem(orderKey, JSON.stringify(cleanOrder));
        } catch {}
      }
      renderArtworkModalMeta();
      if (state.project?.id && state.project?.imageReference) {
        apiJson(`/api/projects/${state.project.id}/image`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ metaLayout: cleanLayout, metaOrder: cleanOrder }),
        }).catch(() => {});
      }
    };

    const startMetaReorder = (rowEl, key, clientY, target) => {
      if (target === el("artworkModalTitleInput") || target === el("artworkModalDescInput")) return;
      const curLayout = restoreArtworkModalLayoutForProject(state.project);
      metaReorderState = {
        dragging: true,
        moved: false,
        key,
        startY: Number(clientY || 0),
        startAbove: [...curLayout.above],
        startBelow: [...curLayout.below],
        activeRowEl: rowEl,
        startSnap: snapshotEditor(),
      };
    };

    const onMetaReorderMove = (ev) => {
      if (!metaReorderState.dragging || !metaReorderState.key) return;
      const k = metaReorderState.key;
      const clientY =
        ev.touches && ev.touches.length ? ev.touches[0].clientY : Number(ev.clientY || 0);
      const dy = clientY - metaReorderState.startY;
      if (Math.abs(dy) > 5) {
        metaReorderState.moved = true;
        state.suppressArtworkMetaClick = true;
        if (metaReorderState.activeRowEl?.classList) {
          metaReorderState.activeRowEl.classList.add("is-dragging");
        }
      }
      if (Math.abs(dy) >= 8) {
        const cur = restoreArtworkModalLayoutForProject(state.project);
        const fullStage = el("artworkFullStage");
        const stageRect =
          fullStage && typeof fullStage.getBoundingClientRect === "function"
            ? fullStage.getBoundingClientRect()
            : null;
        let nextAbove = [...cur.above];
        let nextBelow = [...cur.below];

        if (stageRect && stageRect.height > 40) {
          const stageMidY = stageRect.top + stageRect.height / 2;
          const targetZone = clientY < stageMidY ? "above" : "below";
          const cleanAbove = cur.above.filter((x) => x !== k);
          const cleanBelow = cur.below.filter((x) => x !== k);
          const zoneItems = targetZone === "above" ? [...cleanAbove] : [...cleanBelow];
          const rowMap = {
            title: el("artworkModalTitleRow"),
            filename: el("artworkModalFilenameRow"),
            description: el("artworkModalDescRow"),
          };
          let insertAt = 0;
          for (let i = 0; i < zoneItems.length; i++) {
            const rowEl = rowMap[zoneItems[i]];
            const r = rowEl && typeof rowEl.getBoundingClientRect === "function" ? rowEl.getBoundingClientRect() : null;
            if (r && r.height > 0 && clientY > r.top + r.height / 2) {
              insertAt = i + 1;
            }
          }
          zoneItems.splice(insertAt, 0, k);
          nextAbove = targetZone === "above" ? zoneItems : cleanAbove;
          nextBelow = targetZone === "below" ? zoneItems : cleanBelow;
        } else {
          const flat = [...metaReorderState.startAbove, "__IMAGE__", ...metaReorderState.startBelow];
          const startIdx = flat.indexOf(k);
          if (startIdx !== -1) {
            const steps = Math.trunc(dy / 16);
            if (steps !== 0) {
              const targetIdx = Math.max(0, Math.min(flat.length - 1, startIdx + steps));
              const reordered = flat.filter((x) => x !== k);
              reordered.splice(targetIdx, 0, k);
              const imgSep = reordered.indexOf("__IMAGE__");
              nextAbove = reordered.slice(0, imgSep).filter((x) => x !== "__IMAGE__");
              nextBelow = reordered.slice(imgSep + 1).filter((x) => x !== "__IMAGE__");
            }
          }
        }

        if (nextAbove.join(",") !== cur.above.join(",") || nextBelow.join(",") !== cur.below.join(",")) {
          persistMetaLayout({ above: nextAbove, below: nextBelow });
        }
      }
    };

    const onMetaReorderEnd = () => {
      if (!metaReorderState.dragging) return;
      const wasMoved = metaReorderState.moved;
      const startAbove = metaReorderState.startAbove;
      const startBelow = metaReorderState.startBelow;
      const startSnap = metaReorderState.startSnap;
      if (metaReorderState.activeRowEl?.classList) {
        metaReorderState.activeRowEl.classList.remove("is-dragging");
      }
      metaReorderState = {
        dragging: false,
        moved: false,
        key: null,
        startY: 0,
        startAbove: [],
        startBelow: ["title", "filename", "description"],
        activeRowEl: null,
        startSnap: null,
      };
      if (wasMoved && startSnap) {
        const curAbove = state.artworkModalLayout?.above || [];
        const curBelow = state.artworkModalLayout?.below || [];
        if (curAbove.join(",") !== startAbove.join(",") || curBelow.join(",") !== startBelow.join(",")) {
          pushCapturedUndo(startSnap);
        }
      }
      if (wasMoved) {
        setTimeout(() => {
          state.suppressArtworkMetaClick = false;
        }, 60);
      } else {
        state.suppressArtworkMetaClick = false;
      }
    };

    const bindMetaRowReorder = (rowEl, key) => {
      if (!rowEl) return;
      rowEl.addEventListener("mousedown", (e) => {
        if (e.button !== undefined && e.button !== 0) return;
        startMetaReorder(rowEl, key, e.clientY, e.target);
      });
      rowEl.addEventListener(
        "touchstart",
        (e) => {
          if (!e.touches || !e.touches.length) return;
          startMetaReorder(rowEl, key, e.touches[0].clientY, e.target);
        },
        { passive: true }
      );
    };

    bindMetaRowReorder(el("artworkModalTitleRow"), "title");
    bindMetaRowReorder(el("artworkModalFilenameRow"), "filename");
    bindMetaRowReorder(el("artworkModalDescRow"), "description");
    document.addEventListener("mousemove", onMetaReorderMove);
    document.addEventListener("touchmove", onMetaReorderMove, { passive: true });
    document.addEventListener("mouseup", onMetaReorderEnd);
    document.addEventListener("touchend", onMetaReorderEnd);

    // Audio player (Foobar2000 bit-transparent native stereo output + sample-accurate gapless Loop)
    const audio = el("audioPlayer");
    el("volumeBar").value = "1";
    audio.volume = 1;
    applyBitTransparentAudioProps(audio);
    audio.loop = state.loopEnabled;

    const stopGaplessEngine = () => {
      const g = state.gaplessMainLoop;
      if (!g) return;
      if (g.rafId && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(g.rafId);
        g.rafId = null;
      }
      if (g.source) {
        try { g.source.stop(); } catch {}
        try { g.source.disconnect(); } catch {}
        g.source = null;
      }
      g.playing = false;
    };

    const ensureGaplessBufferForSrc = async (srcUrl) => {
      const g = state.gaplessMainLoop;
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx || !srcUrl) return null;
      if (g.buffer && g.loadedSrc === srcUrl) return g.buffer;
      try {
        const resp = await fetch(srcUrl);
        if (!resp.ok) return null;
        const arr = await resp.arrayBuffer();
        if (!g.ctx) g.ctx = new AudioCtx();
        const decoded = await g.ctx.decodeAudioData(arr);
        g.buffer = decoded;
        g.loadedSrc = srcUrl;
        return decoded;
      } catch {
        return null;
      }
    };

    const startGaplessPlay = async (offsetSec = 0) => {
      const g = state.gaplessMainLoop;
      const srcUrl = audio?.src || "";
      const decoded = await ensureGaplessBufferForSrc(srcUrl);
      if (!decoded || !g.ctx || !state.loopEnabled) return false;
      stopGaplessEngine();
      if (g.ctx.state === "suspended" && typeof g.ctx.resume === "function") {
        await g.ctx.resume().catch(() => {});
      }
      if (!g.gainNode) {
        g.gainNode = g.ctx.createGain();
        g.gainNode.connect(g.ctx.destination);
      }
      const vol = Number(el("volumeBar")?.value ?? 1);
      g.gainNode.gain.value = Number.isFinite(vol) ? vol : 1;
      const srcNode = g.ctx.createBufferSource();
      srcNode.buffer = decoded;
      srcNode.loop = true;
      srcNode.loopStart = 0;
      srcNode.loopEnd = decoded.duration;
      srcNode.connect(g.gainNode);
      const dur = Math.max(0.001, decoded.duration);
      const startAt = ((Number(offsetSec) || 0) % dur + dur) % dur;
      g.startOffset = startAt;
      g.startedAtCtxTime = g.ctx.currentTime;
      g.playing = true;
      g.source = srcNode;
      srcNode.start(0, startAt);

      const tickGapless = () => {
        if (!g.playing || !g.ctx || !g.buffer) return;
        const elapsed = g.ctx.currentTime - g.startedAtCtxTime;
        const pos = (g.startOffset + Math.max(0, elapsed)) % Math.max(0.001, g.buffer.duration);
        el("seekBar").value = String(pos);
        el("timeCurrent").textContent = fmtTime(pos);
        const cardSeek = el("mainCardSeekSlider");
        const cardCur = el("mainCardTimeCurrent");
        if (cardSeek) cardSeek.value = String(pos);
        if (cardCur) cardCur.textContent = fmtTime(pos);
        if (typeof requestAnimationFrame === "function") {
          g.rafId = requestAnimationFrame(tickGapless);
        }
      };
      if (typeof requestAnimationFrame === "function") {
        g.rafId = requestAnimationFrame(tickGapless);
      }
      return true;
    };

    const syncGaplessPlayLabel = (isPlaying) => {
      const playIcon = el("btnPlayPauseIcon");
      const playLabel = el("btnPlayPauseLabel");
      if (playIcon) {
        playIcon.innerHTML = isPlaying
          ? '<svg width="10" height="10" viewBox="0 0 24 24" fill="#101012" stroke="#101012" stroke-width="1.5" aria-hidden="true"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>'
          : '<svg width="10" height="10" viewBox="0 0 24 24" fill="#101012" stroke="#101012" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><polygon points="6,4 20,12 6,20"/></svg>';
      }
      if (playLabel) playLabel.textContent = isPlaying ? "Pause" : "Play";
      const cardPlayBtn = el("btnMainCardPlayPause");
      if (cardPlayBtn) {
        cardPlayBtn.classList.toggle("playing", isPlaying);
        cardPlayBtn.innerHTML = createPlaySvg(isPlaying);
      }
    };

    const toggleMainInstrumentalPlay = async () => {
      if (state.project?.instrumental?.status !== "ready") return;
      const g = state.gaplessMainLoop;
      if (isFoobarEngineActive()) {
        stopGaplessEngine();
        pauseAllReferenceAudio();
        if (!audio.paused) audio.pause();
        const fb = state.foobarPlayback;
        const volVal = Number(el("volumeBar")?.value ?? 1);
        const vol = Number.isFinite(volVal) ? volVal : 1;
        try {
          if (fb.activeSourceKey === "instrumental" && fb.playbackState === "playing") {
            await foobarApiPost("/api/playback/pause");
          } else if (fb.activeSourceKey === "instrumental" && fb.playbackState === "paused") {
            await foobarApiPost("/api/playback/resume");
          } else {
            const offset = Number(el("seekBar")?.value || 0);
            await foobarApiPost("/api/playback/play", {
              projectId: state.project.id,
              sourceType: "instrumental",
              offset,
              volume: vol,
              loop: state.loopEnabled,
            });
          }
        } catch (err) {
          el("audioStatus").textContent = `Playback error: ${err.message}`;
        }
        syncMainInstrumentalPlaybackUi();
        syncRefPlayButtons();
        return;
      }
      if (g?.playing) {
        const dur = Math.max(0.001, g.buffer?.duration || audio.duration || 1);
        const pos = g.ctx ? (g.startOffset + Math.max(0, g.ctx.currentTime - g.startedAtCtxTime)) % dur : audio.currentTime;
        audio.currentTime = pos;
        stopGaplessEngine();
        syncMainInstrumentalPlaybackUi();
        return;
      }
      if (audio.paused) {
        pauseAllReferenceAudio();
        syncRefPlayButtons();
        if (state.loopEnabled && (window.AudioContext || window.webkitAudioContext)) {
          const startedGapless = await startGaplessPlay(audio.currentTime || 0);
          if (startedGapless) {
            syncGaplessPlayLabel(true);
            return;
          }
        }
        applyBitTransparentAudioProps(audio);
        audio.play();
      } else {
        audio.pause();
      }
      syncMainInstrumentalPlaybackUi();
    };
    toggleMainInstrumentalPlayRef = toggleMainInstrumentalPlay;

    el("btnPlayPause").addEventListener("click", toggleMainInstrumentalPlay);
    el("btnMainCardPlayPause")?.addEventListener("click", toggleMainInstrumentalPlay);
    audio.addEventListener("play", () => {
      syncMainInstrumentalPlaybackUi();
    });
    audio.addEventListener("pause", () => {
      if (!state.gaplessMainLoop?.playing) {
        syncMainInstrumentalPlaybackUi();
      }
    });
    audio.addEventListener("ended", () => {
      if (state.loopEnabled) {
        audio.currentTime = 0;
        audio.play().catch(() => {});
      } else {
        syncMainInstrumentalPlaybackUi();
      }
    });
    audio.addEventListener("loadedmetadata", () => {
      el("seekBar").max = String(audio.duration || 100);
      el("timeDuration").textContent = fmtTime(audio.duration);
      syncMainInstrumentalPlaybackUi();
    });
    audio.addEventListener("timeupdate", () => {
      if (state.gaplessMainLoop?.playing || isFoobarEngineActive()) return;
      el("seekBar").value = String(audio.currentTime || 0);
      el("timeCurrent").textContent = fmtTime(audio.currentTime);
      syncMainInstrumentalPlaybackUi();
    });
    el("seekBar").addEventListener("input", () => {
      const nextTime = Number(el("seekBar").value);
      audio.currentTime = nextTime;
      el("timeCurrent").textContent = fmtTime(nextTime);
      if (isFoobarEngineActive() && state.foobarPlayback?.activeSourceKey === "instrumental" && state.foobarPlayback?.beefwebConnected) {
        state.foobarPlayback.position = nextTime;
        state.foobarPlayback.seekPendingUntil = Date.now() + 450;
        if (state.foobarPlayback.seekTimer) clearTimeout(state.foobarPlayback.seekTimer);
        state.foobarPlayback.seekTimer = setTimeout(() => {
          foobarApiPost("/api/playback/seek", { position: nextTime }).catch(() => {});
        }, 50);
        syncMainInstrumentalPlaybackUi();
        return;
      }
      if (state.gaplessMainLoop?.playing) {
        startGaplessPlay(nextTime).catch(() => {});
      } else {
        syncMainInstrumentalPlaybackUi();
      }
    });
    el("mainCardSeekSlider")?.addEventListener("input", () => {
      const nextTime = Number(el("mainCardSeekSlider").value);
      audio.currentTime = nextTime;
      el("seekBar").value = String(nextTime);
      el("timeCurrent").textContent = fmtTime(nextTime);
      if (isFoobarEngineActive() && state.foobarPlayback?.activeSourceKey === "instrumental" && state.foobarPlayback?.beefwebConnected) {
        state.foobarPlayback.position = nextTime;
        state.foobarPlayback.seekPendingUntil = Date.now() + 450;
        if (state.foobarPlayback.seekTimer) clearTimeout(state.foobarPlayback.seekTimer);
        state.foobarPlayback.seekTimer = setTimeout(() => {
          foobarApiPost("/api/playback/seek", { position: nextTime }).catch(() => {});
        }, 50);
        syncMainInstrumentalPlaybackUi();
        return;
      }
      if (state.gaplessMainLoop?.playing) {
        startGaplessPlay(nextTime).catch(() => {});
      } else {
        syncMainInstrumentalPlaybackUi();
      }
    });
    el("volumeBar").addEventListener("input", () => {
      const vol = Number(el("volumeBar").value);
      audio.volume = vol;
      if (state.gaplessMainLoop?.gainNode) {
        state.gaplessMainLoop.gainNode.gain.value = Number.isFinite(vol) ? vol : 1;
      }
      for (const rAudio of Object.values(state.refAudioMap)) {
        if (rAudio) rAudio.volume = vol;
      }
      if (isFoobarEngineActive() && state.foobarPlayback?.beefwebConnected) {
        if (state.foobarPlayback.volTimer) clearTimeout(state.foobarPlayback.volTimer);
        state.foobarPlayback.volTimer = setTimeout(() => {
          foobarApiPost("/api/playback/volume", { volume: Number.isFinite(vol) ? vol : 1 }).catch(() => {});
        }, 60);
      }
    });

    el("btnToggleLoop").addEventListener("click", async () => {
      pushUndo();
      state.loopEnabled = !state.loopEnabled;
      audio.loop = state.loopEnabled;
      updateLoopButton();
      if (isFoobarEngineActive()) {
        foobarApiPost("/api/playback/loop", { loop: state.loopEnabled }).catch(() => {});
        return;
      }
      const g = state.gaplessMainLoop;
      if (state.loopEnabled && !audio.paused && (window.AudioContext || window.webkitAudioContext)) {
        const curPos = audio.currentTime || 0;
        const ok = await startGaplessPlay(curPos);
        if (ok) {
          audio.pause();
          syncGaplessPlayLabel(true);
        }
      } else if (!state.loopEnabled && g?.playing) {
        const dur = Math.max(0.001, g.buffer?.duration || audio.duration || 1);
        const curPos = g.ctx ? (g.startOffset + Math.max(0, g.ctx.currentTime - g.startedAtCtxTime)) % dur : audio.currentTime;
        stopGaplessEngine();
        audio.currentTime = curPos;
        applyBitTransparentAudioProps(audio);
        audio.play().catch(() => {});
        syncMainInstrumentalPlaybackUi();
      }
    });

    // Diagnostics & Copy Diagnostic Report
    const copyReport = async () => {
      const diag = await refreshDiagnostics();
      if (diag && diag.text_report) {
        await navigator.clipboard.writeText(diag.text_report);
        const msg = el("diagActionMessage");
        if (msg) {
          msg.textContent = "Diagnostic report copied (private lyrics and audio filenames excluded).";
          msg.classList.remove("hidden");
        }
        el("saveStatus").textContent = "Diagnostic report copied";
      }
    };

    el("btnCopyDiagTop").addEventListener("click", copyReport);
    el("btnCopyDiag").addEventListener("click", copyReport);
    el("btnRefreshDiag").addEventListener("click", refreshDiagnostics);
    el("btnExportSourceReview").addEventListener("click", () => {
      window.location.href = "/api/source-review";
    });
    el("btnTestInference").addEventListener("click", async () => {
      const msg = el("diagActionMessage");
      msg.textContent = "Running real inference test against local llama-server...";
      msg.classList.remove("hidden");
      try {
        const res = await apiJson("/api/diagnostics/test-inference", { method: "POST" });
        msg.textContent = `Real inference passed in ${res.elapsed_ms} ms (${res.sample_length_chars} chars).`;
      } catch (err) {
        msg.textContent = `Inference test failed: ${err.message}`;
      }
      await refreshDiagnostics();
    });
    el("btnCleanTemp").addEventListener("click", async () => {
      const res = await apiJson("/api/diagnostics/clean-temp", { method: "POST" });
      const msg = el("diagActionMessage");
      msg.textContent = `Cleaned ${res.cleaned_files} temporary file(s) from D:\\SongwriterAI\\temp.`;
      msg.classList.remove("hidden");
      await refreshDiagnostics();
    });
    el("btnRefreshModels")?.addEventListener("click", async () => {
      const info = await apiJson("/api/models");
      renderModelSwitcher(info);
      await refreshDiagnostics();
    });
    el("btnSwitchModel")?.addEventListener("click", async () => {
      const sel = el("diagModelSelect");
      const msg = el("diagActionMessage");
      const filename = sel ? String(sel.value || "").trim() : "";
      if (!filename) return;
      msg.textContent = `Switching active AI model to ${filename}...`;
      msg.classList.remove("hidden");
      try {
        const info = await apiJson("/api/models/select", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ filename }),
        });
        renderModelSwitcher(info);
        msg.textContent = `Switched active AI model to ${info.active_filename}. The next generation or inference test will load it cleanly.`;
      } catch (err) {
        msg.textContent = `Failed to switch model: ${err.message}`;
      }
      await refreshDiagnostics();
    });
    el("btnCloseFloatingAiError")?.addEventListener("click", () => {
      clearAiErrorBanner();
    });
  }

  window.SongwriterApp = {
    applyLoadedProject,
    loadProject,
    saveCurrentProject,
    getActiveEditor,
    getProjectId: () => state.project?.id || null,
    getBriefTitle: () => String(state.project?.brief?.title || "").trim(),
    getLiveProjectSnapshot: () => {
      if (!state.project) return null;
      const copy = JSON.parse(JSON.stringify(state.project));
      copy.sheets = (state.sheets || []).map((sh) => {
        const ed = getEditorForSheet(sh.id);
        return {
          ...sh,
          lyricsText: ed ? ed.value : sh.lyricsText || "",
        };
      });
      return copy;
    },
    performUndo,
    performRedo,
    openExportModal: (...args) => openExportModalRef(...args),
    switchToTab: (tabName) => {
      const btn = document.querySelector(`.nav-btn[data-tab="${tabName}"]`);
      if (btn) btn.click();
    },
  };

  function initGlobalHoverTooltips() {
    if (document.getElementById("studioHoverTooltip")) return;
    const tipEl = document.createElement("div");
    tipEl.id = "studioHoverTooltip";
    tipEl.className = "studio-hover-tooltip";
    tipEl.setAttribute("role", "tooltip");
    tipEl.setAttribute("data-visible", "false");
    document.body.appendChild(tipEl);

    const HOVER_DELAY_MS = 180;
    const GAP = 8;
    const PAD = 8;
    let activeTarget = null;
    let showTimer = null;
    let observer = null;
    let isVisible = false;

    const clearTimer = () => {
      if (showTimer !== null) {
        window.clearTimeout(showTimer);
        showTimer = null;
      }
    };
    const disconnectObs = () => {
      if (observer) {
        observer.disconnect();
        observer = null;
      }
    };
    const restoreTitle = (node) => {
      if (!node) return;
      const saved = node.getAttribute("data-studio-saved-title");
      if (saved !== null) {
        if (!node.hasAttribute("title")) node.setAttribute("title", saved);
        node.removeAttribute("data-studio-saved-title");
      }
    };
    const stashTitle = (node) => {
      const explicit = node.getAttribute("data-tooltip");
      if (explicit && explicit.trim()) return explicit.trim();
      const cur = node.getAttribute("title");
      if (cur && cur.trim()) {
        node.setAttribute("data-studio-saved-title", cur);
        node.removeAttribute("title");
        return cur.trim();
      }
      const saved = node.getAttribute("data-studio-saved-title");
      return saved ? saved.trim() : "";
    };
    const positionTip = (node) => {
      const rect = node.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return;
      const tipRect = tipEl.getBoundingClientRect();
      const vw = window.innerWidth || 1280;
      const vh = window.innerHeight || 720;
      let left = rect.left + rect.width / 2 - tipRect.width / 2;
      left = Math.max(PAD, Math.min(left, vw - tipRect.width - PAD));
      let top = rect.bottom + GAP;
      if (top + tipRect.height + PAD > vh) {
        top = rect.top - tipRect.height - GAP;
      }
      top = Math.max(PAD, Math.min(top, vh - tipRect.height - PAD));
      tipEl.style.left = `${Math.round(left)}px`;
      tipEl.style.top = `${Math.round(top)}px`;
    };
    const showFor = (node, text) => {
      if (!text) return;
      tipEl.textContent = text;
      tipEl.setAttribute("data-visible", "true");
      isVisible = true;
      positionTip(node);
    };
    const hide = () => {
      clearTimer();
      isVisible = false;
      tipEl.setAttribute("data-visible", "false");
      disconnectObs();
      restoreTitle(activeTarget);
      activeTarget = null;
    };
    const findHost = (target) => {
      if (!(target instanceof Element)) return null;
      const host = target.closest("[data-tooltip], [title], [data-studio-saved-title]");
      if (!(host instanceof HTMLElement)) return null;
      const txt =
        host.getAttribute("data-tooltip") ||
        host.getAttribute("title") ||
        host.getAttribute("data-studio-saved-title") ||
        "";
      return txt.trim() ? host : null;
    };
    const watch = (node) => {
      disconnectObs();
      observer = new MutationObserver(() => {
        if (activeTarget !== node) return;
        const newTitle = node.getAttribute("title");
        const newDataTip = node.getAttribute("data-tooltip");
        if (newTitle !== null && newTitle.trim()) {
          const updated = newTitle.trim();
          node.setAttribute("data-studio-saved-title", updated);
          node.removeAttribute("title");
          if (isVisible) showFor(node, updated);
        } else if (newDataTip !== null && newDataTip.trim() && isVisible) {
          showFor(node, newDataTip.trim());
        }
      });
      observer.observe(node, { attributes: true, attributeFilter: ["title", "data-tooltip"] });
    };

    document.addEventListener("pointerover", (e) => {
      if (e.pointerType === "touch") return;
      const host = findHost(e.target);
      if (!host) {
        if (activeTarget) hide();
        return;
      }
      if (host === activeTarget) return;
      hide();
      activeTarget = host;
      const text = stashTitle(host);
      if (!text) {
        activeTarget = null;
        return;
      }
      watch(host);
      showTimer = window.setTimeout(() => {
        if (activeTarget === host && host.isConnected) {
          const liveText =
            (host.getAttribute("data-tooltip") || "").trim() ||
            (host.getAttribute("data-studio-saved-title") || "").trim() ||
            (host.getAttribute("title") || "").trim() ||
            text;
          showFor(host, liveText);
        }
      }, HOVER_DELAY_MS);
    }, true);

    document.addEventListener("pointerout", (e) => {
      if (!activeTarget) return;
      const related = e.relatedTarget;
      if (related instanceof Node && activeTarget.contains(related)) return;
      hide();
    }, true);

    document.addEventListener("pointerdown", (e) => {
      if (!activeTarget) return;
      if (e.target instanceof Node && activeTarget.contains(e.target) && activeTarget.hasAttribute("aria-pressed")) {
        return;
      }
      hide();
    }, true);

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") hide();
    }, true);
    window.addEventListener("scroll", () => { if (activeTarget) hide(); }, true);
    window.addEventListener("blur", () => { if (activeTarget) hide(); });
  }

  document.addEventListener("DOMContentLoaded", async () => {
    loadSavedSetupViewState();
    loadDefaultAiButtonsState();
    syncDefaultAiButtonChipDom();
    applySetupVisibility();
    wireEvents();
    initGlobalHoverTooltips();
    await refreshFoobarEngineStatus();
    await initProjects();
    await refreshDiagnostics();
  });
})();
