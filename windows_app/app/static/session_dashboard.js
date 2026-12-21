/* Pro Tools 2021-Style Startup Dashboard, Always-Visible Lyrics Top Menu Bar,
 * Global Ctrl+S, Blank Session Lifecycle, and Per-Session Folder Engine Client
 */
(() => {
  "use strict";

  const AUTO_SAVE_STORAGE_KEY = "aisong_realtime_autosave_v1";
  const FONT_SIZE_STORAGE_KEY = "aisong_lyrics_font_size_v1";
  const SYLLABLE_STORAGE_KEY = "aisong_syllable_counter_v1";
  const RHYME_STORAGE_KEY = "aisong_rhyme_helper_v1";
  const RHYME_SHOW_ENTERED_SYL_KEY = "aisong_rhyme_show_entered_syl_v1";
  const RHYME_SHOW_GEN_SYL_KEY = "aisong_rhyme_show_gen_syl_v1";

  const sessState = {
    lastSaveRoot: "",
    activeSessionId: null,
    activeEntry: null, // { id, sessionName, folderPath, aisongPath, isUnsaved, sampleRate, bitDepth }
    recentSessions: [],
    realTimeAutoSave: readBoolPref(AUTO_SAVE_STORAGE_KEY, true),
    syllableCounter: readBoolPref(SYLLABLE_STORAGE_KEY, false),
    rhymeHelper: readBoolPref(RHYME_STORAGE_KEY, true),
    rhymeShowEnteredSyllables: readBoolPref(RHYME_SHOW_ENTERED_SYL_KEY, true),
    rhymeShowGeneratedSyllables: readBoolPref(RHYME_SHOW_GEN_SYL_KEY, false),
    fontSize: readStrPref(FONT_SIZE_STORAGE_KEY, "large"),
    saveModalMode: "save-blank", // "save-blank" | "save-as"
    activeDashTab: "create",
    findIndex: 0,
    toastTimer: null,
    initialized: false,
    menuListenersAttached: false,
    rhymeTimer: null,
    rhymeReqSeq: 0,
    rhymeSeenByTarget: {},
    rhymeRefreshByTarget: {},
  };

  function readBoolPref(key, fallback) {
    try {
      const v = window.localStorage?.getItem(key);
      if (v === null) return fallback;
      return v !== "false";
    } catch {
      return fallback;
    }
  }

  function writeBoolPref(key, val) {
    try {
      window.localStorage?.setItem(key, val ? "true" : "false");
    } catch {}
  }

  function readStrPref(key, fallback) {
    try {
      return window.localStorage?.getItem(key) || fallback;
    } catch {
      return fallback;
    }
  }

  function writeStrPref(key, val) {
    try {
      window.localStorage?.setItem(key, String(val || fallbackOrEmpty(val)));
    } catch {}
  }

  function fallbackOrEmpty(v) {
    return v == null ? "" : String(v);
  }

  function $(id) {
    return document.getElementById(id);
  }

  function escHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  async function apiJson(url, opts = {}) {
    const resp = await fetch(url, opts);
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error(data.error || `Request failed (${resp.status})`);
    }
    return data;
  }

  function showToast(msg, durationMs = 3400) {
    const toast = $("globalSaveToast");
    if (!toast) return;
    toast.textContent = msg;
    toast.classList.remove("hidden");
    if (sessState.toastTimer) clearTimeout(sessState.toastTimer);
    sessState.toastTimer = setTimeout(() => {
      toast.classList.add("hidden");
    }, durationMs);
  }

  function applyFontSizeClass() {
    document.body.classList.remove("lyrics-font-compact", "lyrics-font-standard", "lyrics-font-large", "lyrics-font-xlarge");
    const size = ["compact", "standard", "large", "xlarge"].includes(sessState.fontSize) ? sessState.fontSize : "large";
    document.body.classList.add(`lyrics-font-${size}`);
  }

  function joinSessionPath(root, name) {
    const cleanRoot = String(root || "").trim().replace(/[\\/]+$/, "");
    const cleanName = String(name || "").trim() || "<SessionName>";
    const sep = cleanRoot.includes("/") && !cleanRoot.includes("\\") ? "/" : "\\";
    if (!cleanRoot) return cleanName;
    return `${cleanRoot}${sep}${cleanName}`;
  }

  function updateSessionHeaderStatus() {
    const entry = sessState.activeEntry;
    const statusEl = $("lyricsSessionStatus");
    const dawBadge = $("ptSessionStatusBadge");
    if (!entry) {
      if (statusEl) {
        statusEl.textContent = "Untitled (Unsaved)";
        statusEl.classList.add("is-unsaved");
      }
      document.title = "AI Songwriter Studio — Untitled (Unsaved)";
      return;
    }
    const isUnsaved = Boolean(entry.isUnsaved);
    const name = isUnsaved ? "Untitled (Unsaved)" : entry.sessionName || "Session";
    const srKhz = ((Number(entry.sampleRate) || 48000) / 1000).toFixed(entry.sampleRate % 1000 === 0 ? 0 : 1);
    const bd = Number(entry.bitDepth) || 24;
    const label = isUnsaved
      ? `Untitled (Unsaved) · ${srKhz} kHz / ${bd}-bit`
      : `${name} · ${srKhz} kHz / ${bd}-bit · ${entry.folderPath || ""}`;
    if (statusEl) {
      statusEl.textContent = label;
      statusEl.classList.toggle("is-unsaved", isUnsaved);
      statusEl.title = entry.aisongPath || entry.folderPath || name;
    }
    if (dawBadge && !isUnsaved && entry.folderPath) {
      dawBadge.title = entry.folderPath;
    }
    document.title = `${name} — AI Songwriter Studio`;
  }

  function updateCreatePathPreview() {
    const title = $("dashCreateTitle")?.value?.trim() || "<SessionName>";
    const root = $("dashCreateRoot")?.value?.trim() || sessState.lastSaveRoot || "";
    const elPrev = $("dashCreatePreviewPath");
    if (elPrev) {
      const folder = joinSessionPath(root, title);
      elPrev.textContent = `Creates ${folder} + ${title}.aisong`;
    }
  }

  function updateSaveModalPathPreview() {
    const title = $("saveModalTitle")?.value?.trim() || "<SessionName>";
    const root = $("saveModalRoot")?.value?.trim() || sessState.lastSaveRoot || "";
    const elPrev = $("saveModalPreviewPath");
    if (elPrev) {
      const folder = joinSessionPath(root, title);
      elPrev.textContent = `Writes ${folder} + ${title}.aisong`;
    }
  }

  function formatTimestamp(iso) {
    if (!iso) return "";
    try {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return String(iso);
      return d.toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch {
      return String(iso);
    }
  }

  function renderRecentList() {
    const list = $("dashRecentList");
    if (!list) return;
    list.innerHTML = "";
    const items = Array.isArray(sessState.recentSessions) ? sessState.recentSessions : [];
    if (items.length === 0) {
      const empty = document.createElement("div");
      empty.className = "meta-text";
      empty.style.padding = "18px 8px";
      empty.style.textAlign = "center";
      empty.textContent = "No saved folder sessions yet. Switch to Create to make your first session.";
      list.appendChild(empty);
      return;
    }

    items.forEach((item) => {
      const row = document.createElement("button");
      row.type = "button";
      const ready = Boolean(item.connected);
      row.className = `pt-dash-recent-item${ready ? "" : " is-offline"}`;
      row.disabled = !ready;
      row.title = ready
        ? `Click to reopen ${item.aisongPath || item.folderPath}`
        : `${item.driveStatus || "Drive disconnected"} — connect the drive and click Refresh Drives`;

      const left = document.createElement("div");
      left.style.minWidth = "0";
      const nm = document.createElement("div");
      nm.className = "pt-dash-recent-name";
      nm.textContent = item.sessionName || "Session";
      const pth = document.createElement("div");
      pth.className = "pt-dash-recent-path";
      pth.textContent = item.folderPath || item.aisongPath || "";
      left.append(nm, pth);

      const right = document.createElement("div");
      right.className = "pt-dash-recent-meta";
      const st = document.createElement("span");
      st.className = ready ? "pt-dash-status-ready" : "pt-dash-status-offline";
      st.textContent = ready ? "Ready" : item.driveStatus || "Drive not connected";
      const ts = document.createElement("span");
      ts.className = "meta-text";
      ts.textContent = `${formatTimestamp(item.lastSavedAt)} · ${Math.round((Number(item.sampleRate) || 48000) / 1000)}k/${item.bitDepth || 24}b`;
      right.append(st, ts);

      row.append(left, right);
      row.addEventListener("click", async () => {
        if (!ready) return;
        const errBox = $("dashRecentError");
        if (errBox) errBox.classList.add("hidden");
        try {
          await openRecentSession(item.id, item.aisongPath || item.folderPath);
        } catch (err) {
          if (errBox) {
            errBox.textContent = err.message || "Could not open session.";
            errBox.classList.remove("hidden");
          }
        }
      });
      list.appendChild(row);
    });
  }

  async function refreshDashboardState() {
    try {
      const dash = await apiJson("/api/sessions/dashboard");
      sessState.lastSaveRoot = dash.lastSaveRoot || sessState.lastSaveRoot;
      sessState.recentSessions = Array.isArray(dash.recentSessions) ? dash.recentSessions : [];
      if ($("dashCreateRoot") && !$("dashCreateRoot").value.trim()) {
        $("dashCreateRoot").value = sessState.lastSaveRoot || "";
      }
      if ($("prefsDefaultRoot") && !$("prefsDefaultRoot").value.trim()) {
        $("prefsDefaultRoot").value = sessState.lastSaveRoot || "";
      }
      updateCreatePathPreview();
      renderRecentList();
      return dash;
    } catch {
      return null;
    }
  }

  function setDashTab(tab) {
    const clean = ["create", "recent", "open"].includes(tab) ? tab : "create";
    sessState.activeDashTab = clean;
    document.querySelectorAll(".pt-dash-tab").forEach((b) => {
      const act = b.dataset.dashTab === clean;
      b.classList.toggle("active", act);
      b.setAttribute("aria-selected", act ? "true" : "false");
    });
    $("dashPanelCreate")?.classList.toggle("hidden", clean !== "create");
    $("dashPanelRecent")?.classList.toggle("hidden", clean !== "recent");
    $("dashPanelOpen")?.classList.toggle("hidden", clean !== "open");
    if (clean === "recent") refreshDashboardState();
  }

  async function openDashboard(initialTab = "create") {
    closeLyricsMenus();
    await refreshDashboardState();
    if ($("dashCreateRoot")) {
      $("dashCreateRoot").value = sessState.lastSaveRoot || "";
    }
    $("dashCreateError")?.classList.add("hidden");
    $("dashRecentError")?.classList.add("hidden");
    $("dashOpenError")?.classList.add("hidden");
    setDashTab(initialTab);
    updateCreatePathPreview();
    $("sessionDashboardModal")?.classList.remove("hidden");
    if (initialTab === "create") {
      setTimeout(() => $("dashCreateTitle")?.focus(), 25);
    } else if (initialTab === "open") {
      setTimeout(() => $("dashOpenPath")?.focus(), 25);
    }
  }

  function closeDashboard() {
    $("sessionDashboardModal")?.classList.add("hidden");
  }

  async function applyLoadedSessionPayload(res) {
    const proj = res.project;
    const dawSess = res.dawSession;
    const entry = res.entry || {
      id: res.sessionId || proj?.id,
      sessionName: res.sessionName || proj?.brief?.title || "Session",
      folderPath: res.folderPath || "",
      aisongPath: res.aisongPath || "",
      isUnsaved: Boolean(res.isUnsaved),
      sampleRate: dawSess?.sampleRate || 48000,
      bitDepth: dawSess?.bitDepth || 24,
    };
    sessState.activeSessionId = entry.id;
    sessState.activeEntry = entry;
    updateSessionHeaderStatus();

    if (window.SongwriterApp && typeof window.SongwriterApp.applyLoadedProject === "function") {
      await window.SongwriterApp.applyLoadedProject(proj, { isSessionSwitch: true });
    }
    if (window.SongwriterDaw && typeof window.SongwriterDaw.resetAndLoadSession === "function") {
      await window.SongwriterDaw.resetAndLoadSession(entry.id, dawSess);
    } else if (window.SongwriterDaw && typeof window.SongwriterDaw.loadProjectSession === "function") {
      await window.SongwriterDaw.loadProjectSession(entry.id);
    }
    if (window.SongwriterAiWorkspace && typeof window.SongwriterAiWorkspace.onSessionChanged === "function") {
      window.SongwriterAiWorkspace.onSessionChanged(entry.id, entry);
    }
    updateSyllableCounterUi();
    updateLyricsMenuStates();
  }

  async function openBlankSession() {
    const sr = Number($("dashCreateSampleRate")?.value || 48000) || 48000;
    const bd = Number($("dashCreateBitDepth")?.value || 24) || 24;
    const res = await apiJson("/api/sessions/blank", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sampleRate: sr, bitDepth: bd }),
    });
    closeDashboard();
    await applyLoadedSessionPayload(res);
    showToast("Started Blank Session: Untitled (Unsaved)", 2400);
  }

  async function createSessionFromDashboard() {
    const errEl = $("dashCreateError");
    if (errEl) errEl.classList.add("hidden");
    const sessionName = $("dashCreateTitle")?.value?.trim() || "";
    const saveRoot = $("dashCreateRoot")?.value?.trim() || sessState.lastSaveRoot || "";
    const sampleRate = Number($("dashCreateSampleRate")?.value || 48000) || 48000;
    const bitDepth = Number($("dashCreateBitDepth")?.value || 24) || 24;
    try {
      const res = await apiJson("/api/sessions/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionName, saveRoot, sampleRate, bitDepth }),
      });
      sessState.lastSaveRoot = saveRoot;
      if ($("dashCreateTitle")) $("dashCreateTitle").value = "";
      closeDashboard();
      await applyLoadedSessionPayload(res);
      await refreshDashboardState();
      showToast(`Created session "${res.sessionName}" in ${res.folderPath}`);
    } catch (err) {
      if (errEl) {
        errEl.textContent = err.message || "Failed to create session.";
        errEl.classList.remove("hidden");
      }
    }
  }

  async function openRecentSession(sessionId, fallbackPath) {
    const res = await apiJson("/api/sessions/open", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId, path: fallbackPath }),
    });
    closeDashboard();
    await applyLoadedSessionPayload(res);
    await refreshDashboardState();
    showToast(`Opened "${res.sessionName}"`, 2200);
  }

  async function openSessionFromDiskPath(pathStr) {
    const res = await apiJson("/api/sessions/open", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: String(pathStr || "").trim() }),
    });
    closeDashboard();
    await applyLoadedSessionPayload(res);
    await refreshDashboardState();
    showToast(`Opened "${res.sessionName}"`, 2200);
  }

  async function browseNativeDialog(mode, initialDir) {
    const res = await apiJson("/api/sessions/browse-dialog", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode, initialDir: initialDir || sessState.lastSaveRoot || "" }),
    });
    return res;
  }

  function openSaveModal(mode = "save-blank") {
    closeLyricsMenus();
    sessState.saveModalMode = mode === "save-as" ? "save-as" : "save-blank";
    const heading = $("saveModalHeading");
    const sub = $("saveModalSubheading");
    if (heading) {
      heading.textContent = mode === "save-as" ? "Save As / Save Copy In" : "Save Session";
    }
    if (sub) {
      sub.textContent =
        mode === "save-as"
          ? "Copy this session into a new isolated self-contained folder with all media."
          : "Pick a Session Title and Save Location to create the session folder and migrate all current work.";
    }
    const briefTitle = window.SongwriterApp?.getBriefTitle?.() || "";
    const curName = sessState.activeEntry && !sessState.activeEntry.isUnsaved ? `${sessState.activeEntry.sessionName} Copy` : "";
    if ($("saveModalTitle")) {
      $("saveModalTitle").value = briefTitle || curName || "";
    }
    if ($("saveModalRoot")) {
      $("saveModalRoot").value = sessState.lastSaveRoot || "";
    }
    if ($("saveModalSampleRate") && sessState.activeEntry?.sampleRate) {
      $("saveModalSampleRate").value = String(sessState.activeEntry.sampleRate);
    }
    if ($("saveModalBitDepth") && sessState.activeEntry?.bitDepth) {
      $("saveModalBitDepth").value = String(sessState.activeEntry.bitDepth);
    }
    $("saveModalError")?.classList.add("hidden");
    updateSaveModalPathPreview();
    $("saveSessionModal")?.classList.remove("hidden");
    setTimeout(() => $("saveModalTitle")?.focus(), 25);
  }

  function closeSaveModal() {
    $("saveSessionModal")?.classList.add("hidden");
  }

  async function collectLiveProjectAndDaw() {
    let savedProj = null;
    if (window.SongwriterApp && typeof window.SongwriterApp.saveCurrentProject === "function") {
      savedProj = await window.SongwriterApp.saveCurrentProject(false, { skipSessionFlush: true });
    }
    const dawSess = window.SongwriterDaw?.getState?.()?.session || null;
    const sid = sessState.activeSessionId || savedProj?.id || window.SongwriterApp?.getProjectId?.();
    return { sid, proj: savedProj, dawSess };
  }

  async function confirmSaveModal() {
    const errEl = $("saveModalError");
    if (errEl) errEl.classList.add("hidden");
    const sessionName = $("saveModalTitle")?.value?.trim() || "";
    const saveRoot = $("saveModalRoot")?.value?.trim() || sessState.lastSaveRoot || "";
    const sampleRate = Number($("saveModalSampleRate")?.value || 48000) || 48000;
    const bitDepth = Number($("saveModalBitDepth")?.value || 24) || 24;
    if (!sessionName) {
      if (errEl) {
        errEl.textContent = "Please enter a Session Title.";
        errEl.classList.remove("hidden");
      }
      return;
    }
    try {
      const { sid, proj, dawSess } = await collectLiveProjectAndDaw();
      const res = await apiJson("/api/sessions/save-as", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId: sid,
          sessionName,
          saveRoot,
          sampleRate,
          bitDepth,
          project: proj,
          dawSession: dawSess,
        }),
      });
      sessState.lastSaveRoot = saveRoot;
      closeSaveModal();
      await applyLoadedSessionPayload(res);
      await refreshDashboardState();
      showToast(`Saved "${res.sessionName}" to ${res.folderPath}`);
    } catch (err) {
      if (errEl) {
        errEl.textContent = err.message || "Could not save session.";
        errEl.classList.remove("hidden");
      }
    }
  }

  async function saveCurrentAll(opts = {}) {
    const silent = Boolean(opts.silent);
    const { sid, proj, dawSess } = await collectLiveProjectAndDaw();
    if (!sid) return null;
    const res = await apiJson("/api/sessions/save", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sessionId: sid,
        project: proj,
        dawSession: dawSess,
      }),
    });
    if (res.needsLocation || res.isUnsaved) {
      if (!silent) {
        openSaveModal("save-blank");
      }
      return res;
    }
    if (sessState.activeEntry) {
      sessState.activeEntry.folderPath = res.folderPath || sessState.activeEntry.folderPath;
      sessState.activeEntry.aisongPath = res.aisongPath || sessState.activeEntry.aisongPath;
      sessState.activeEntry.isUnsaved = false;
    }
    updateSessionHeaderStatus();
    if (!silent) {
      showToast(`Saved — ${res.folderPath}`);
    }
    return res;
  }

  async function handleGlobalCtrlS() {
    if (!$("sessionDashboardModal")?.classList.contains("hidden")) {
      return;
    }
    try {
      if (sessState.activeEntry?.isUnsaved) {
        await collectLiveProjectAndDaw();
        openSaveModal("save-blank");
        return;
      }
      await saveCurrentAll({ silent: false });
    } catch (err) {
      showToast(`Save error: ${err.message || "Failed"}`, 4000);
    }
  }

  async function exportLyricsPdf() {
    const sid = sessState.activeSessionId || window.SongwriterApp?.getProjectId?.();
    if (!sid) return;
    try {
      const { proj } = await collectLiveProjectAndDaw();
      const body = {
        title: proj?.brief?.title || sessState.activeEntry?.sessionName || "Untitled Song",
        sheets: proj?.sheets || [],
        bpm: proj?.instrumental?.manualBpm || proj?.instrumental?.estimatedBpm || "",
        musicalKey: proj?.instrumental?.manualKey || proj?.instrumental?.estimatedKey || "",
      };
      const resp = await fetch(`/api/sessions/${encodeURIComponent(sid)}/export-lyrics-pdf`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!resp.ok) {
        const d = await resp.json().catch(() => ({}));
        throw new Error(d.error || "PDF export failed.");
      }
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const safeName = String(body.title || sid).replace(/[^A-Za-z0-9._ -]+/g, "_").trim() || sid;
      a.download = `${safeName}_Lyrics.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      showToast(`Exported ${safeName}_Lyrics.pdf`);
    } catch (err) {
      showToast(`PDF export error: ${err.message}`, 4000);
    }
  }

  // ---- Syllable Counter & Rhyme Helper ----
  function countWordSyllables(word) {
    const clean = String(word || "")
      .toLowerCase()
      .replace(/[^a-z']/g, "")
      .replace(/'/g, "");
    if (!clean) return 0;
    if (clean.length <= 3) return 1;
    let w = clean.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, "").replace(/^y/, "");
    const groups = w.match(/[aeiouy]{1,2}/g);
    return Math.max(1, groups ? groups.length : 1);
  }

  function countLineSyllables(line) {
    const trimmed = String(line || "").trim();
    if (!trimmed || /^\[[^\]]+\]$/.test(trimmed)) return 0;
    const words = trimmed.split(/\s+/).filter(Boolean);
    return words.reduce((acc, wd) => acc + countWordSyllables(wd), 0);
  }

  function updateSyllableCounterUi() {
    const strip = $("syllableRhymeStrip");
    const sylBox = $("syllableStripBox");
    const rhymeBox = $("rhymeStripBox");
    if (!strip) return;
    const showAny = sessState.syllableCounter || sessState.rhymeHelper;
    strip.classList.toggle("hidden", !showAny);
    sylBox?.classList.toggle("hidden", !sessState.syllableCounter);
    rhymeBox?.classList.toggle("hidden", !sessState.rhymeHelper);

    if (sessState.syllableCounter) {
      const ed = window.SongwriterApp?.getActiveEditor?.();
      const text = ed?.value || "";
      const lines = text.split("\n");
      const summary = lines
        .map((ln, idx) => {
          const cnt = countLineSyllables(ln);
          if (cnt <= 0) return null;
          return `L${idx + 1}:${cnt}`;
        })
        .filter(Boolean)
        .slice(0, 24)
        .join("  ");
      const elOut = $("syllableCountsInline");
      if (elOut) elOut.textContent = summary || "Write lyrics to see line syllable counts";
    }
  }

  const RHYME_BANK = {
    ight: ["night", "light", "bright", "fight", "sight", "flight", "tight", "might"],
    ame: ["name", "flame", "game", "fame", "same", "blame", "frame", "claim"],
    ove: ["love", "above", "dove", "glove", "shove"],
    art: ["heart", "start", "part", "apart", "art", "chart", "smart"],
    ime: ["time", "rhyme", "climb", "prime", "shine", "chime"],
    ire: ["fire", "wire", "higher", "desire", "choir"],
    ow: ["flow", "glow", "know", "show", "slow", "grow", "shadow", "tomorrow"],
    all: ["all", "fall", "call", "wall", "tall", "small"],
    ay: ["day", "way", "stay", "say", "play", "away", "gray"],
    eam: ["dream", "beam", "stream", "gleam", "team", "seem"],
    one: ["alone", "stone", "tone", "bone", "throne", "own", "home"],
    ound: ["sound", "ground", "found", "around", "bound", "crown"],
    ain: ["rain", "pain", "chain", "vain", "brain", "again", "remain"],
    old: ["cold", "gold", "hold", "bold", "told", "soul"],
    ear: ["fear", "clear", "near", "tear", "hear", "year"],
  };

  function findRhymesForWord(word) {
    const clean = String(word || "").toLowerCase().replace(/[^a-z]/g, "");
    if (!clean) return [];
    const results = new Set();
    for (const [tail, words] of Object.entries(RHYME_BANK)) {
      if (clean.endsWith(tail) || words.includes(clean)) {
        words.forEach((w) => {
          if (w !== clean) results.add(w);
        });
      }
    }
    if (results.size === 0 && clean.length >= 2) {
      const end2 = clean.slice(-2);
      for (const words of Object.values(RHYME_BANK)) {
        words.forEach((w) => {
          if (w !== clean && w.endsWith(end2)) results.add(w);
        });
      }
    }
    return Array.from(results).slice(0, 10);
  }

  function syncRhymeInputSizing(rawValue) {
    const val = String(rawValue || "");
    const wrap = $("rhymeInputWrap");
    const mirror = $("rhymeInputMirror");
    const btnRefresh = $("btnRhymeRefresh");
    const hasText = val.trim().length > 0;
    if (mirror) mirror.textContent = val || "word or phrase...";
    wrap?.classList.toggle("has-text", hasText);
    btnRefresh?.classList.toggle("hidden", !hasText);
    const sylBadge = $("rhymeTargetSylBadge");
    if (sylBadge) {
      const sylCount = hasText ? countLineSyllables(val) : 0;
      if (sylCount > 0) {
        sylBadge.textContent = `${sylCount} syl`;
        sylBadge.classList.remove("hidden");
      } else {
        sylBadge.classList.add("hidden");
      }
    }
  }

  function collectRhymeSessionContext() {
    const ed = window.SongwriterApp?.getActiveEditor?.();
    const sheets = [];
    document.querySelectorAll(".lyrics-textarea").forEach((node, idx) => {
      sheets.push({
        sheetNumber: idx + 1,
        lyricsText: String(node.value || "").slice(0, 2200),
        isActive: node === ed,
      });
    });
    return {
      brief: {
        title: $("briefTitle")?.value?.trim() || "",
        subject: $("briefSubject")?.value?.trim() || "",
        perspective: $("briefPerspective")?.value?.trim() || "",
        emotionalDirection: $("briefEmotion")?.value?.trim() || "",
      },
      instrumental: {
        displayName: $("mainCardName")?.textContent?.trim() || "None uploaded",
        bpm: $("inputManualBpm")?.value?.trim() || "",
        musicalKey: $("inputManualKey")?.value?.trim() || "",
        vibeSummary: $("mainCardVibeBtn")?.textContent?.trim() || "",
      },
      sheets,
    };
  }

  function insertRhymeIntoActiveEditor(text) {
    const ed = window.SongwriterApp?.getActiveEditor?.();
    if (!ed) return;
    const start = ed.selectionStart || 0;
    const end = ed.selectionEnd || 0;
    const val = ed.value || "";
    const prefix = start > 0 && !/\s/.test(val[start - 1]) ? " " : "";
    ed.value = val.slice(0, start) + prefix + text + val.slice(end);
    const pos = start + prefix.length + text.length;
    ed.selectionStart = ed.selectionEnd = pos;
    ed.dispatchEvent(new Event("input", { bubbles: true }));
    ed.focus();
  }

  async function renderRhymeResults(word, isRefresh = false) {
    const box = $("rhymeResultsInline");
    const btnRefresh = $("btnRhymeRefresh");
    const target = String(word || "").trim();
    syncRhymeInputSizing($("rhymeQueryInput")?.value || "");
    if (!box) return;
    if (!target) {
      box.innerHTML = "";
      const hint = document.createElement("span");
      hint.className = "meta-text";
      hint.textContent = "Enter a word or phrase for contextual rhymes";
      box.appendChild(hint);
      return;
    }

    const seq = ++sessState.rhymeReqSeq;
    const key = target.toLowerCase();
    const prevSeen = sessState.rhymeSeenByTarget[key] || [];
    const prevCount = sessState.rhymeRefreshByTarget[key] || 0;
    const nextCount = isRefresh ? prevCount + 1 : prevCount;
    const excludeList = isRefresh ? prevSeen : [];
    const localSyl = countLineSyllables(target);

    if (btnRefresh) btnRefresh.disabled = true;
    box.innerHTML = "";
    const loadingEl = document.createElement("span");
    loadingEl.className = "meta-text";
    loadingEl.textContent = "Finding contextual rhymes...";
    box.appendChild(loadingEl);

    try {
      const data = await apiJson("/api/ai/rhymes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targetText: target,
          targetSyllables: localSyl > 0 ? localSyl : null,
          excludeList,
          refreshCount: nextCount,
          sessionContext: collectRhymeSessionContext(),
        }),
      });
      if (seq !== sessState.rhymeReqSeq) return;
      const suggestions = Array.isArray(data.suggestions) ? data.suggestions : [];
      const updatedSeen = Array.from(new Set([...(isRefresh ? prevSeen : []), ...suggestions.map((s) => String(s.text || s))]));
      sessState.rhymeSeenByTarget[key] = updatedSeen;
      sessState.rhymeRefreshByTarget[key] = nextCount;
      box.innerHTML = "";
      if (suggestions.length === 0) {
        const emptyEl = document.createElement("span");
        emptyEl.className = "meta-text";
        emptyEl.textContent = `No new rhymes returned for "${target}" — click refresh to retry.`;
        box.appendChild(emptyEl);
        return;
      }
      suggestions.forEach((item) => {
        const text = typeof item === "string" ? item : String(item.text || "").trim();
        if (!text) return;
        const syl = typeof item === "object" && Number(item.syllables) > 0 ? Math.round(Number(item.syllables)) : countLineSyllables(text);
        const rType = typeof item === "object" ? String(item.rhymeType || "") : "";
        const why = typeof item === "object" ? String(item.whyItFits || "") : "";
        const b = document.createElement("button");
        b.type = "button";
        b.className = `rhyme-word-btn${rType === "exact-syllable" ? " is-exact-syl" : ""}`;
        b.textContent = sessState.rhymeShowGeneratedSyllables && syl > 0 ? `${text} (${syl}s)` : text;
        b.dataset.rhymeWord = text;
        b.dataset.rhymeSyl = String(syl || 0);
        b.title = `Insert "${text}"${sessState.rhymeShowGeneratedSyllables && syl > 0 ? ` · ${syl} syl` : ""}${rType ? ` · ${rType}` : ""}${why ? ` — ${why}` : ""}`;
        b.addEventListener("click", () => insertRhymeIntoActiveEditor(text));
        box.appendChild(b);
      });
    } catch (err) {
      if (seq !== sessState.rhymeReqSeq) return;
      box.innerHTML = "";
      const errEl = document.createElement("span");
      errEl.className = "meta-text";
      errEl.textContent = err.message || "Unable to fetch contextual rhymes.";
      box.appendChild(errEl);
    } finally {
      if (seq === sessState.rhymeReqSeq && btnRefresh) {
        btnRefresh.disabled = false;
      }
    }
  }

  // ---- Find & Replace ----
  function openFindReplaceModal() {
    closeLyricsMenus();
    sessState.findIndex = 0;
    const status = $("findReplaceStatus");
    if (status) status.textContent = "";
    $("findReplaceModal")?.classList.remove("hidden");
    setTimeout(() => $("inputFindQuery")?.focus(), 25);
  }

  function closeFindReplaceModal() {
    $("findReplaceModal")?.classList.add("hidden");
  }

  function findNextInActiveEditor() {
    const ed = window.SongwriterApp?.getActiveEditor?.();
    const query = $("inputFindQuery")?.value || "";
    const status = $("findReplaceStatus");
    if (!ed || !query) {
      if (status) status.textContent = "Enter search text.";
      return false;
    }
    const matchCase = Boolean($("chkFindMatchCase")?.checked);
    const hay = matchCase ? ed.value : ed.value.toLowerCase();
    const needle = matchCase ? query : query.toLowerCase();
    const startFrom = Math.max(ed.selectionEnd || 0, sessState.findIndex || 0);
    let idx = hay.indexOf(needle, startFrom);
    if (idx === -1 && startFrom > 0) {
      idx = hay.indexOf(needle, 0);
    }
    if (idx === -1) {
      if (status) status.textContent = `"${query}" not found.`;
      return false;
    }
    ed.focus();
    ed.setSelectionRange(idx, idx + query.length);
    sessState.findIndex = idx + query.length;
    if (status) status.textContent = `Match at character ${idx}`;
    return true;
  }

  function replaceOneInActiveEditor() {
    const ed = window.SongwriterApp?.getActiveEditor?.();
    const query = $("inputFindQuery")?.value || "";
    const rep = $("inputReplaceText")?.value ?? "";
    const status = $("findReplaceStatus");
    if (!ed || !query) return;
    const matchCase = Boolean($("chkFindMatchCase")?.checked);
    const sel = ed.value.slice(ed.selectionStart || 0, ed.selectionEnd || 0);
    const same = matchCase ? sel === query : sel.toLowerCase() === query.toLowerCase();
    if (!same) {
      findNextInActiveEditor();
      return;
    }
    const s = ed.selectionStart || 0;
    const e = ed.selectionEnd || 0;
    ed.value = ed.value.slice(0, s) + rep + ed.value.slice(e);
    ed.setSelectionRange(s, s + rep.length);
    ed.dispatchEvent(new Event("input", { bubbles: true }));
    if (status) status.textContent = "Replaced 1 occurrence.";
    sessState.findIndex = s + rep.length;
  }

  function replaceAllInActiveEditor() {
    const ed = window.SongwriterApp?.getActiveEditor?.();
    const query = $("inputFindQuery")?.value || "";
    const rep = $("inputReplaceText")?.value ?? "";
    const status = $("findReplaceStatus");
    if (!ed || !query) return;
    const matchCase = Boolean($("chkFindMatchCase")?.checked);
    const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const rx = new RegExp(escaped, matchCase ? "g" : "gi");
    const matches = ed.value.match(rx);
    if (!matches || matches.length === 0) {
      if (status) status.textContent = `"${query}" not found.`;
      return;
    }
    ed.value = ed.value.replace(rx, rep);
    ed.dispatchEvent(new Event("input", { bubbles: true }));
    if (status) status.textContent = `Replaced ${matches.length} occurrence(s).`;
  }

  // ---- Preferences & Shortcuts Modals ----
  function openPrefsModal() {
    closeLyricsMenus();
    if ($("prefsDefaultRoot")) $("prefsDefaultRoot").value = sessState.lastSaveRoot || "";
    if ($("prefsFontSize")) $("prefsFontSize").value = sessState.fontSize || "large";
    if ($("chkPrefsAutoSave")) $("chkPrefsAutoSave").checked = sessState.realTimeAutoSave;
    $("prefsError")?.classList.add("hidden");
    $("sessionPrefsModal")?.classList.remove("hidden");
  }

  async function savePrefsModal() {
    const rootVal = $("prefsDefaultRoot")?.value?.trim() || "";
    const fontVal = $("prefsFontSize")?.value || "large";
    const autoVal = Boolean($("chkPrefsAutoSave")?.checked);
    if (rootVal) {
      try {
        const res = await apiJson("/api/sessions/default-root", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ saveRoot: rootVal }),
        });
        sessState.lastSaveRoot = res.lastSaveRoot || rootVal;
      } catch (err) {
        if ($("prefsError")) {
          $("prefsError").textContent = err.message || "Could not update default save root.";
          $("prefsError").classList.remove("hidden");
        }
        return;
      }
    }
    sessState.fontSize = fontVal;
    writeStrPref(FONT_SIZE_STORAGE_KEY, fontVal);
    applyFontSizeClass();
    sessState.realTimeAutoSave = autoVal;
    writeBoolPref(AUTO_SAVE_STORAGE_KEY, autoVal);
    $("sessionPrefsModal")?.classList.add("hidden");
    buildLyricsMenuBar();
    showToast("Preferences updated.", 2000);
  }

  // ---- Always-Visible Lyrics Top Menu Bar (5 Menus) ----
  function closeLyricsMenus() {
    document.querySelectorAll(".lyrics-menu-wrap").forEach((w) => {
      w.classList.remove("open");
      w.querySelector(".lyrics-menu-dropdown")?.classList.add("hidden");
    });
  }

  function execEditorClipboard(cmd) {
    const ed = window.SongwriterApp?.getActiveEditor?.();
    if (!ed) return;
    ed.focus();
    const s = ed.selectionStart || 0;
    const e = ed.selectionEnd || 0;
    const selected = ed.value.slice(s, e);
    if (cmd === "selectAll") {
      ed.setSelectionRange(0, ed.value.length);
      return;
    }
    if (cmd === "copy") {
      if (selected) {
        if (window.songwriterDesktop?.writeClipboardText) {
          window.songwriterDesktop.writeClipboardText(selected).catch(() => {});
        } else if (navigator.clipboard?.writeText) {
          navigator.clipboard.writeText(selected).catch(() => {});
        } else {
          try { document.execCommand("copy"); } catch {}
        }
      } else {
        try { document.execCommand("copy"); } catch {}
      }
      return;
    }
    if (cmd === "cut") {
      if (selected) {
        if (window.songwriterDesktop?.writeClipboardText) {
          window.songwriterDesktop.writeClipboardText(selected).catch(() => {});
        } else if (navigator.clipboard?.writeText) {
          navigator.clipboard.writeText(selected).catch(() => {});
        }
        ed.value = ed.value.slice(0, s) + ed.value.slice(e);
        ed.setSelectionRange(s, s);
        ed.dispatchEvent(new Event("input", { bubbles: true }));
      }
      return;
    }
    if (cmd === "paste") {
      const applyPaste = (txt) => {
        if (typeof txt !== "string" || !txt.length) return;
        const cs = ed.selectionStart || 0;
        const ce = ed.selectionEnd || 0;
        ed.value = ed.value.slice(0, cs) + txt + ed.value.slice(ce);
        ed.setSelectionRange(cs + txt.length, cs + txt.length);
        ed.dispatchEvent(new Event("input", { bubbles: true }));
      };
      if (window.songwriterDesktop?.readClipboardText) {
        window.songwriterDesktop.readClipboardText().then(applyPaste).catch(() => {});
      } else if (navigator.clipboard?.readText) {
        navigator.clipboard.readText().then(applyPaste).catch(() => {});
      }
    }
  }

  function buildLyricsMenuBar() {
    const container = $("lyricsMenuItems");
    if (!container) return;
    const spellOn = window.SongwriterSpellcheck?.isEnabled?.() ?? true;

    const menus = [
      {
        label: "File",
        items: [
          { label: "New Session...", k: "", action: () => openDashboard("create") },
          { label: "Open Session...", k: "", action: () => openDashboard("open") },
          { label: "Open Recent...", k: "", action: () => openDashboard("recent") },
          { sep: true },
          { label: "Save", k: "Ctrl+S", action: () => handleGlobalCtrlS() },
          { label: "Save As / Save Copy In...", k: "", action: () => openSaveModal("save-as") },
          { label: "Close / Switch Session", k: "", action: () => openDashboard("recent") },
          { sep: true },
          {
            label: "Folder",
            k: "",
            action: async () => {
              const sid = sessState.activeSessionId || window.SongwriterApp?.getProjectId?.();
              try {
                const res = await apiJson("/api/sessions/open-folder", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ sessionId: sid }),
                });
                showToast(`Folder: ${res.folderPath}`);
              } catch (err) {
                showToast(err.message || "Folder not saved yet.", 3000);
              }
            },
          },
          { label: "Dashboard", k: "", action: () => openDashboard("recent") },
          { label: "Export Lyrics (.txt/Custom)", k: "", action: () => window.SongwriterApp?.openExportModal?.() },
          { label: "Export Lyrics (.pdf)...", k: "", action: () => exportLyricsPdf() },
        ],
      },
      {
        label: "Edit",
        items: [
          { label: "Undo", k: "Ctrl+Z", action: () => window.SongwriterApp?.performUndo?.() },
          { label: "Redo", k: "Ctrl+Shift+Z", action: () => window.SongwriterApp?.performRedo?.() },
          { sep: true },
          { label: "Cut", k: "Ctrl+X", action: () => execEditorClipboard("cut") },
          { label: "Copy", k: "Ctrl+C", action: () => execEditorClipboard("copy") },
          { label: "Paste", k: "Ctrl+V", action: () => execEditorClipboard("paste") },
          { label: "Select All", k: "Ctrl+A", action: () => execEditorClipboard("selectAll") },
          { sep: true },
          { label: "Find & Replace...", k: "Ctrl+F", action: () => openFindReplaceModal() },
          {
            label: "Save Lyric Snapshot (Backup)",
            k: "",
            action: async () => {
              if (sessState.activeEntry?.isUnsaved) {
                openSaveModal("save-blank");
                return;
              }
              await saveCurrentAll({ silent: false });
            },
          },
        ],
      },
      {
        label: "Options",
        items: [
          {
            label: `${sessState.realTimeAutoSave ? "✓ " : ""}Real-Time Auto-Save`,
            k: "",
            action: () => {
              sessState.realTimeAutoSave = !sessState.realTimeAutoSave;
              writeBoolPref(AUTO_SAVE_STORAGE_KEY, sessState.realTimeAutoSave);
              buildLyricsMenuBar();
              showToast(`Real-Time Auto-Save ${sessState.realTimeAutoSave ? "Enabled" : "Disabled"}`, 1800);
            },
          },
          {
            label: `${sessState.syllableCounter ? "✓ " : ""}Syllable Counter`,
            k: "",
            action: () => {
              sessState.syllableCounter = !sessState.syllableCounter;
              writeBoolPref(SYLLABLE_STORAGE_KEY, sessState.syllableCounter);
              updateSyllableCounterUi();
              buildLyricsMenuBar();
            },
          },
          {
            label: `${sessState.rhymeHelper ? "✓ " : ""}Rhyme Zone`,
            k: "",
            action: () => {
              sessState.rhymeHelper = !sessState.rhymeHelper;
              writeBoolPref(RHYME_STORAGE_KEY, sessState.rhymeHelper);
              updateSyllableCounterUi();
              buildLyricsMenuBar();
              if (sessState.rhymeHelper) {
                setTimeout(() => $("rhymeQueryInput")?.focus(), 20);
              }
            },
          },
          {
            label: `${spellOn ? "✓ " : ""}Real-Time Spellcheck Underlines`,
            k: "",
            action: () => {
              window.SongwriterSpellcheck?.setEnabled?.(!spellOn);
              buildLyricsMenuBar();
            },
          },
          { sep: true },
          {
            label: `${sessState.fontSize === "compact" ? "✓ " : ""}Editor Size: Compact`,
            k: "",
            action: () => {
              sessState.fontSize = "compact";
              writeStrPref(FONT_SIZE_STORAGE_KEY, "compact");
              applyFontSizeClass();
              buildLyricsMenuBar();
            },
          },
          {
            label: `${sessState.fontSize === "standard" ? "✓ " : ""}Editor Size: Standard`,
            k: "",
            action: () => {
              sessState.fontSize = "standard";
              writeStrPref(FONT_SIZE_STORAGE_KEY, "standard");
              applyFontSizeClass();
              buildLyricsMenuBar();
            },
          },
          {
            label: `${sessState.fontSize === "large" ? "✓ " : ""}Editor Size: Large`,
            k: "",
            action: () => {
              sessState.fontSize = "large";
              writeStrPref(FONT_SIZE_STORAGE_KEY, "large");
              applyFontSizeClass();
              buildLyricsMenuBar();
            },
          },
          {
            label: `${sessState.fontSize === "xlarge" ? "✓ " : ""}Editor Size: Extra Large`,
            k: "",
            action: () => {
              sessState.fontSize = "xlarge";
              writeStrPref(FONT_SIZE_STORAGE_KEY, "xlarge");
              applyFontSizeClass();
              buildLyricsMenuBar();
            },
          },
        ],
      },
      {
        label: "Setup",
        items: [
          { label: "Default Save Location...", k: "", action: () => openPrefsModal() },
          {
            label: "Audio Playback Settings...",
            k: "",
            action: () => {
              const btnSetup = $("btnToggleSetup");
              if (btnSetup && btnSetup.getAttribute("aria-expanded") !== "true") btnSetup.click();
              $("foobarAudioEngineCard")?.scrollIntoView({ behavior: "smooth", block: "center" });
            },
          },
          {
            label: "AI Model Settings...",
            k: "",
            action: () => {
              window.SongwriterApp?.switchToTab?.("diagnostics");
            },
          },
          { sep: true },
          { label: "Preferences...", k: "", action: () => openPrefsModal() },
        ],
      },
      {
        label: "Help",
        items: [
          { label: "Keyboard Shortcuts Guide...", k: "", action: () => $("shortcutsHelpModal")?.classList.remove("hidden") },
          {
            label: "Open Current Session Folder",
            k: "",
            action: async () => {
              const sid = sessState.activeSessionId || window.SongwriterApp?.getProjectId?.();
              try {
                const res = await apiJson("/api/sessions/open-folder", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ sessionId: sid }),
                });
                showToast(`Folder: ${res.folderPath}`);
              } catch (err) {
                showToast(err.message || "Folder not saved yet.", 3000);
              }
            },
          },
          { label: "Diagnostics...", k: "", action: () => window.SongwriterApp?.switchToTab?.("diagnostics") },
        ],
      },
    ];

    container.innerHTML = "";
    const openWrap = (wrap) => {
      closeLyricsMenus();
      wrap.classList.add("open");
      wrap.querySelector(".lyrics-menu-dropdown")?.classList.remove("hidden");
    };

    menus.forEach((m) => {
      const wrap = document.createElement("div");
      wrap.className = "lyrics-menu-wrap";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "lyrics-menu-btn";
      btn.textContent = m.label;
      btn.setAttribute("aria-haspopup", "menu");
      const drop = document.createElement("div");
      drop.className = "lyrics-menu-dropdown hidden";
      drop.setAttribute("role", "menu");

      m.items.forEach((it) => {
        if (it.sep) {
          const sep = document.createElement("div");
          sep.className = "lyrics-menu-sep";
          drop.appendChild(sep);
          return;
        }
        const row = document.createElement("button");
        row.type = "button";
        row.className = "lyrics-menu-item";
        row.setAttribute("role", "menuitem");
        row.innerHTML = `<span>${escHtml(it.label)}</span><span class="lm-k">${escHtml(it.k || "")}</span>`;
        row.addEventListener("mousedown", (e) => e.stopPropagation());
        row.addEventListener("click", (e) => {
          e.stopPropagation();
          closeLyricsMenus();
          it.action();
        });
        drop.appendChild(row);
      });

      btn.addEventListener("mousedown", (e) => e.stopPropagation());
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const wasOpen = wrap.classList.contains("open");
        closeLyricsMenus();
        if (!wasOpen) openWrap(wrap);
      });
      wrap.addEventListener("mouseenter", () => {
        const anyOpen = Boolean(container.querySelector(".lyrics-menu-wrap.open"));
        if (anyOpen && !wrap.classList.contains("open")) {
          openWrap(wrap);
        }
      });

      wrap.append(btn, drop);
      container.appendChild(wrap);
    });

    if (!sessState.menuListenersAttached) {
      sessState.menuListenersAttached = true;
      document.addEventListener("mousedown", (e) => {
        if (!e.target?.closest?.("#lyricsMenuBar")) {
          closeLyricsMenus();
        }
      });
      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          closeLyricsMenus();
        }
      });
    }
  }

  function updateLyricsMenuStates() {
    updateSessionHeaderStatus();
  }

  function wireDashboardAndModalDom() {
    $("btnOpenSessionDashboard")?.addEventListener("click", () => openDashboard("recent"));
    $("btnDashClose")?.addEventListener("click", async () => {
      if (!sessState.activeSessionId) {
        await openBlankSession();
      } else {
        closeDashboard();
      }
    });
    document.querySelectorAll(".pt-dash-tab").forEach((tabBtn) => {
      tabBtn.addEventListener("click", () => setDashTab(tabBtn.dataset.dashTab));
    });
    $("dashCreateTitle")?.addEventListener("input", updateCreatePathPreview);
    $("dashCreateRoot")?.addEventListener("input", updateCreatePathPreview);
    $("btnDashDoCreate")?.addEventListener("click", createSessionFromDashboard);
    $("dashCreateTitle")?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        createSessionFromDashboard();
      }
    });
    $("btnDashBlankCreate")?.addEventListener("click", openBlankSession);
    $("btnDashBlankRecent")?.addEventListener("click", openBlankSession);
    $("btnDashBlankOpen")?.addEventListener("click", openBlankSession);
    $("btnDashRefreshRecent")?.addEventListener("click", refreshDashboardState);

    $("btnDashBrowseCreateRoot")?.addEventListener("click", async () => {
      const res = await browseNativeDialog("folder", $("dashCreateRoot")?.value);
      if (res.ok && res.path && $("dashCreateRoot")) {
        $("dashCreateRoot").value = res.path;
        updateCreatePathPreview();
      }
    });
    $("btnDashBrowseOpen")?.addEventListener("click", async () => {
      const res = await browseNativeDialog("aisong", $("dashCreateRoot")?.value);
      if (res.ok && res.path && $("dashOpenPath")) {
        $("dashOpenPath").value = res.path;
      }
    });
    $("btnDashDoOpen")?.addEventListener("click", async () => {
      const errEl = $("dashOpenError");
      if (errEl) errEl.classList.add("hidden");
      const p = $("dashOpenPath")?.value?.trim() || "";
      try {
        await openSessionFromDiskPath(p);
      } catch (err) {
        if (errEl) {
          errEl.textContent = err.message || "Could not open session file.";
          errEl.classList.remove("hidden");
        }
      }
    });

    // Save / Save As Modal
    $("saveModalTitle")?.addEventListener("input", updateSaveModalPathPreview);
    $("saveModalRoot")?.addEventListener("input", updateSaveModalPathPreview);
    $("btnSaveModalBrowse")?.addEventListener("click", async () => {
      const res = await browseNativeDialog("folder", $("saveModalRoot")?.value);
      if (res.ok && res.path && $("saveModalRoot")) {
        $("saveModalRoot").value = res.path;
        updateSaveModalPathPreview();
      }
    });
    $("btnSaveModalClose")?.addEventListener("click", closeSaveModal);
    $("btnSaveModalCancel")?.addEventListener("click", closeSaveModal);
    $("btnSaveModalConfirm")?.addEventListener("click", confirmSaveModal);
    $("saveModalTitle")?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        confirmSaveModal();
      }
    });

    // Find & Replace
    $("btnCloseFindReplace")?.addEventListener("click", closeFindReplaceModal);
    $("btnFindNext")?.addEventListener("click", findNextInActiveEditor);
    $("btnReplaceOne")?.addEventListener("click", replaceOneInActiveEditor);
    $("btnReplaceAll")?.addEventListener("click", replaceAllInActiveEditor);

    // Preferences & Shortcuts
    $("btnClosePrefsModal")?.addEventListener("click", () => $("sessionPrefsModal")?.classList.add("hidden"));
    $("btnPrefsCancel")?.addEventListener("click", () => $("sessionPrefsModal")?.classList.add("hidden"));
    $("btnPrefsBrowseRoot")?.addEventListener("click", async () => {
      const res = await browseNativeDialog("folder", $("prefsDefaultRoot")?.value);
      if (res.ok && res.path && $("prefsDefaultRoot")) {
        $("prefsDefaultRoot").value = res.path;
      }
    });
    $("btnPrefsSave")?.addEventListener("click", savePrefsModal);
    $("btnCloseShortcutsHelp")?.addEventListener("click", () => $("shortcutsHelpModal")?.classList.add("hidden"));
    $("btnShortcutsOk")?.addEventListener("click", () => $("shortcutsHelpModal")?.classList.add("hidden"));

    // Rhyme Helper & Syllable updates (starts ONLY after text is entered and Enter is pressed)
    $("rhymeQueryInput")?.addEventListener("input", (e) => {
      const val = e.target.value;
      syncRhymeInputSizing(val);
      if (sessState.rhymeTimer) {
        clearTimeout(sessState.rhymeTimer);
        sessState.rhymeTimer = null;
      }
      if (!val.trim()) {
        void renderRhymeResults("", false);
      }
    });
    $("rhymeQueryInput")?.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && e.target.value.trim()) {
        e.preventDefault();
        if (sessState.rhymeTimer) clearTimeout(sessState.rhymeTimer);
        const key = e.target.value.trim().toLowerCase();
        const alreadyFetched = (sessState.rhymeSeenByTarget[key] || []).length > 0;
        void renderRhymeResults(e.target.value, alreadyFetched);
      }
    });
    $("btnRhymeRefresh")?.addEventListener("click", () => {
      const val = $("rhymeQueryInput")?.value?.trim() || "";
      if (!val) return;
      if (sessState.rhymeTimer) clearTimeout(sessState.rhymeTimer);
      void renderRhymeResults(val, true);
    });
    const refreshRhymeSylVisibility = () => {
      const badge = $("rhymeTargetSylBadge");
      if (badge) badge.classList.toggle("hidden", !sessState.rhymeShowEnteredSyllables);
      document.querySelectorAll(".rhyme-word-btn").forEach((btn) => {
        const w = btn.dataset.rhymeWord || "";
        const s = Number(btn.dataset.rhymeSyl || 0);
        if (w) btn.textContent = sessState.rhymeShowGeneratedSyllables && s > 0 ? `${w} (${s}s)` : w;
      });
    };
    const closeRhymeCtxMenu = () => {
      const el = document.getElementById("rhymeSylContextMenu");
      if (el) el.remove();
    };
    $("rhymeStripBox")?.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      closeRhymeCtxMenu();
      const menu = document.createElement("div");
      menu.id = "rhymeSylContextMenu";
      menu.style.cssText = `position:fixed;left:${Math.min(e.clientX, window.innerWidth - 260)}px;top:${Math.min(e.clientY, window.innerHeight - 90)}px;z-index:10050;background:#2b2b2b;border:1px solid #444;border-radius:3px;padding:4px 0;min-width:245px;box-shadow:0 8px 24px rgba(0,0,0,.55);font-size:11px;`;
      const makeItem = (label, checked, onToggle) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.style.cssText = "width:100%;padding:6px 12px;text-align:left;background:transparent;border:0;color:#e6e7eb;display:flex;justify-content:space-between;gap:12px;cursor:pointer;";
        btn.innerHTML = `<span>${label}</span><span style="font-family:monospace;font-size:10px">${checked ? "ON" : "OFF"}</span>`;
        btn.addEventListener("click", () => {
          onToggle();
          closeRhymeCtxMenu();
        });
        return btn;
      };
      menu.appendChild(
        makeItem("Show syllables for entered text", sessState.rhymeShowEnteredSyllables, () => {
          sessState.rhymeShowEnteredSyllables = !sessState.rhymeShowEnteredSyllables;
          writeBoolPref(RHYME_SHOW_ENTERED_SYL_KEY, sessState.rhymeShowEnteredSyllables);
          refreshRhymeSylVisibility();
        })
      );
      menu.appendChild(
        makeItem("Show syllables for generated rhymes", sessState.rhymeShowGeneratedSyllables, () => {
          sessState.rhymeShowGeneratedSyllables = !sessState.rhymeShowGeneratedSyllables;
          writeBoolPref(RHYME_SHOW_GEN_SYL_KEY, sessState.rhymeShowGeneratedSyllables);
          refreshRhymeSylVisibility();
        })
      );
      const sep = document.createElement("div");
      sep.style.cssText = "height:1px;background:#3d3d42;margin:4px 0;";
      menu.appendChild(sep);
      const hideBtn = document.createElement("button");
      hideBtn.type = "button";
      hideBtn.style.cssText = "width:100%;padding:6px 12px;text-align:left;background:transparent;border:0;color:#e6e7eb;display:flex;justify-content:space-between;gap:12px;cursor:pointer;";
      hideBtn.textContent = "Hide Rhyme Zone";
      hideBtn.addEventListener("click", () => {
        sessState.rhymeHelper = false;
        writeBoolPref(RHYME_STORAGE_KEY, false);
        updateSyllableCounterUi();
        buildLyricsMenuBar();
        closeRhymeCtxMenu();
      });
      menu.appendChild(hideBtn);
      document.body.appendChild(menu);
      setTimeout(() => {
        document.addEventListener("mousedown", (ev) => {
          if (!menu.contains(ev.target)) closeRhymeCtxMenu();
        }, { once: true });
      }, 0);
    });
    const alignRhymeInputRightEdge = () => {
      const wrap = $("rhymeInputWrap");
      const setupPanel = $("panelSetup");
      if (!wrap || !setupPanel || document.body?.classList?.contains("is-lyrics-fullscreen") || setupPanel.offsetParent === null) {
        if (wrap) wrap.style.minWidth = "";
        return;
      }
      const pRect = setupPanel.getBoundingClientRect();
      const wRect = wrap.getBoundingClientRect();
      const targetRight = pRect.right - 11;
      const minW = Math.floor(targetRight - wRect.left);
      wrap.style.minWidth = minW >= 132 ? `${minW}px` : "132px";
    };
    window.addEventListener("resize", alignRhymeInputRightEdge);
    if (typeof ResizeObserver !== "undefined" && $("panelSetup")) {
      new ResizeObserver(alignRhymeInputRightEdge).observe($("panelSetup"));
    }
    setTimeout(alignRhymeInputRightEdge, 0);
    document.addEventListener("input", (e) => {
      if (e.target && e.target.classList?.contains("lyrics-textarea") && sessState.syllableCounter) {
        updateSyllableCounterUi();
      }
    });

    // GLOBAL Ctrl+S across Lyrics, Studio, Diagnostics (works even inside textareas)
    window.addEventListener(
      "keydown",
      (e) => {
        const ctrl = Boolean(e.ctrlKey || e.metaKey);
        if (!ctrl || e.altKey) return;
        const low = String(e.key || "").toLowerCase();
        if (!e.shiftKey && low === "s") {
          e.preventDefault();
          e.stopPropagation();
          handleGlobalCtrlS();
          return;
        }
        if (!e.shiftKey && low === "f") {
          const inDaw = !$("tab-daw")?.classList.contains("hidden");
          if (!inDaw) {
            e.preventDefault();
            e.stopPropagation();
            openFindReplaceModal();
          }
        }
      },
      true
    );
  }

  async function initOnLaunch() {
    if (!sessState.initialized) {
      sessState.initialized = true;
      applyFontSizeClass();
      wireDashboardAndModalDom();
      buildLyricsMenuBar();
    }

    // 1. Check direct launch URL (?open_aisong=...) or pending CLI/Explorer open
    try {
      const params = new URLSearchParams(window.location.search || "");
      const directParam = params.get("open_aisong");
      if (directParam) {
        const opened = await apiJson("/api/sessions/open", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ path: directParam }),
        });
        await applyLoadedSessionPayload(opened);
        await refreshDashboardState();
        return;
      }
      const pending = await apiJson("/api/sessions/pending-open");
      if (pending && pending.hasPending && pending.opened) {
        await applyLoadedSessionPayload(pending.opened);
        await refreshDashboardState();
        return;
      }
    } catch {
      // Fall through cleanly to Startup Dashboard on missing/invalid direct path
    }

    // 2. Otherwise pre-initialize a hidden Untitled blank scratch session AND show Startup Dashboard!
    await refreshDashboardState();
    const sr = Number($("dashCreateSampleRate")?.value || 48000) || 48000;
    const bd = Number($("dashCreateBitDepth")?.value || 24) || 24;
    const blankRes = await apiJson("/api/sessions/blank", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sampleRate: sr, bitDepth: bd }),
    });
    await applyLoadedSessionPayload(blankRes);
    const initialTab = sessState.recentSessions.length > 0 ? "recent" : "create";
    await openDashboard(initialTab);
  }

  window.SongwriterSessions = {
    initOnLaunch,
    openDashboard,
    closeDashboard,
    openSaveModal,
    closeSaveModal,
    handleGlobalCtrlS,
    saveCurrentAll,
    createSessionFromDashboard,
    openBlankSession,
    openRecentSession,
    openSessionFromDiskPath,
    exportLyricsPdf,
    refreshDashboardState,
    isRealTimeAutoSaveEnabled: () => Boolean(sessState.realTimeAutoSave),
    getActiveEntry: () => sessState.activeEntry,
    updateSyllableCounterUi,
  };
})();
