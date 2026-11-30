(() => {
  "use strict";

  const state = {
    project: null,
    projects: [],
    undoStack: [],
    redoStack: [],
    suggestions: [], // [{ id, text, selectionStart, selectionEnd }]
    numAlternatives: 1,
    autosaveTimer: null,
    loopEnabled: false,
    lastSelection: { start: 0, end: 0 },
  };

  const el = (id) => document.getElementById(id);

  function fmtTime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return "00:00";
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  function snapshotEditor() {
    if (!state.project) return null;
    return {
      lyricsText: state.project.lyricsText || "",
      lockedLines: [...(state.project.lockedLines || [])],
    };
  }

  function pushUndo() {
    const snap = snapshotEditor();
    if (!snap) return;
    state.undoStack.push(snap);
    if (state.undoStack.length > 60) state.undoStack.shift();
    state.redoStack = [];
    updateHistoryButtons();
  }

  function updateHistoryButtons() {
    el("btnUndo").disabled = state.undoStack.length === 0;
    el("btnRedo").disabled = state.redoStack.length === 0;
  }

  function performUndo() {
    if (!state.project || state.undoStack.length === 0) return;
    state.redoStack.push(snapshotEditor());
    const prev = state.undoStack.pop();
    state.project.lyricsText = prev.lyricsText;
    state.project.lockedLines = prev.lockedLines;
    el("lyricsEditor").value = prev.lyricsText;
    renderLockedLines();
    updateHistoryButtons();
    scheduleAutosave();
  }

  function performRedo() {
    if (!state.project || state.redoStack.length === 0) return;
    state.undoStack.push(snapshotEditor());
    const next = state.redoStack.pop();
    state.project.lyricsText = next.lyricsText;
    state.project.lockedLines = next.lockedLines;
    el("lyricsEditor").value = next.lyricsText;
    renderLockedLines();
    updateHistoryButtons();
    scheduleAutosave();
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
    if (state.autosaveTimer) clearTimeout(state.autosaveTimer);
    state.autosaveTimer = setTimeout(() => saveCurrentProject(true), 1200);
  }

  async function saveCurrentProject(isAuto = false) {
    if (!state.project) return;
    if (state.autosaveTimer) {
      clearTimeout(state.autosaveTimer);
      state.autosaveTimer = null;
    }
    setSaveStatus(isAuto ? "Autosaving..." : "Saving...");
    try {
      const saved = await apiJson(`/api/projects/${state.project.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          brief: state.project.brief,
          lyricsText: state.project.lyricsText,
          lockedLines: state.project.lockedLines,
          instrumental: {
            manualBpm: state.project.instrumental.manualBpm,
            manualKey: state.project.instrumental.manualKey,
            loopStart: state.project.instrumental.loopStart,
            loopEnd: state.project.instrumental.loopEnd,
          },
        }),
      });
      state.project = saved;
      el("lyricsEditor").value = saved.lyricsText || "";
      renderLockedLines();
      setSaveStatus("Saved on D:");
      await refreshProjectList(saved.id);
    } catch (err) {
      setSaveStatus(`Save error: ${err.message}`);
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

  async function loadProject(projectId) {
    el("projectError").classList.add("hidden");
    try {
      const proj = await apiJson(`/api/projects/${projectId}`);
      state.project = proj;
      state.undoStack = [];
      state.redoStack = [];
      state.suggestions = [];
      updateHistoryButtons();
      renderProject();
      renderSuggestions();
      setSaveStatus("Loaded from D:");
    } catch (err) {
      el("projectError").textContent = err.message;
      el("projectError").classList.remove("hidden");
    }
  }

  async function initProjects() {
    await refreshProjectList();
    if (state.projects.length === 0) {
      const created = await apiJson("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "First Song Draft" }),
      });
      await refreshProjectList(created.id);
      await loadProject(created.id);
    } else {
      await loadProject(state.projects[0].id);
    }
  }

  function renderLockedLines() {
    const locked = state.project?.lockedLines || [];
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
        state.project.lockedLines.splice(idx, 1);
        renderLockedLines();
        scheduleAutosave();
      });
      item.append(txt, unlockBtn);
      list.appendChild(item);
    });
  }

  function renderProject() {
    const p = state.project;
    if (!p) return;

    el("briefTitle").value = p.brief.title || "";
    el("briefSubject").value = p.brief.subject || "";
    el("briefPerspective").value = p.brief.perspective || "";
    el("briefEmotion").value = p.brief.emotionalDirection || "";
    el("briefIntensity").value = p.brief.emotionalIntensity || "Medium";
    el("briefSyllables").value = p.brief.syllableTarget || 8;
    el("briefReferences").value = p.brief.acceptedReferences || "";

    el("lyricsEditor").value = p.lyricsText || "";
    renderLockedLines();

    const inst = p.instrumental || {};
    el("inputManualBpm").value = inst.manualBpm || "";
    el("inputManualKey").value = inst.manualKey || "";

    const audio = el("audioPlayer");
    if (inst.status === "ready") {
      el("audioStatus").textContent = `${inst.displayName} (ready)`;
      el("playerTrackName").textContent = inst.displayName || "Instrumental";
      el("btnRemoveAudio").classList.remove("hidden");
      const targetSrc = `/api/projects/${p.id}/instrumental?t=${encodeURIComponent(inst.sha256 || "1")}`;
      if (!audio.src.endsWith(targetSrc)) {
        audio.src = targetSrc;
      }
      el("btnPlayPause").disabled = false;
      el("seekBar").disabled = false;
      el("btnSetLoopA").disabled = false;
      el("btnSetLoopB").disabled = false;
      el("btnToggleLoop").disabled = false;
      el("btnClearLoop").disabled = false;
    } else {
      audio.removeAttribute("src");
      audio.load();
      el("audioStatus").textContent = inst.statusMessage || "No instrumental uploaded.";
      el("playerTrackName").textContent = "No instrumental";
      el("btnRemoveAudio").classList.toggle("hidden", !inst.relativePath);
      el("btnPlayPause").disabled = true;
      el("seekBar").disabled = true;
      el("btnSetLoopA").disabled = true;
      el("btnSetLoopB").disabled = true;
      el("btnToggleLoop").disabled = true;
      el("btnClearLoop").disabled = true;
    }
    updateLoopButton();
  }

  function updateLoopButton() {
    const inst = state.project?.instrumental;
    const hasRange = inst && inst.loopStart != null && inst.loopEnd != null;
    if (state.loopEnabled && hasRange) {
      el("btnToggleLoop").textContent = `Loop ${fmtTime(inst.loopStart)}-${fmtTime(inst.loopEnd)}`;
    } else if (hasRange) {
      el("btnToggleLoop").textContent = "Loop Off";
    } else {
      el("btnToggleLoop").textContent = "Loop Off";
    }
  }

  function selectionTouchesLocked(textSlice) {
    const locked = state.project?.lockedLines || [];
    if (!locked.length) return null;
    const selectedLines = textSlice.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    for (const ln of selectedLines) {
      if (locked.includes(ln)) return ln;
    }
    return null;
  }

  function renderSuggestions() {
    const list = el("suggestionsList");
    list.innerHTML = "";
    const empty = el("suggestionsEmpty");
    const clearBtn = el("btnClearSuggestions");

    if (!state.suggestions.length) {
      empty.classList.remove("hidden");
      clearBtn.classList.add("hidden");
      return;
    }

    empty.classList.add("hidden");
    clearBtn.classList.remove("hidden");

    for (const s of state.suggestions) {
      const card = document.createElement("div");
      card.className = "suggestion-card";

      const pre = document.createElement("pre");
      pre.className = "suggestion-text";
      pre.textContent = s.text;

      const btns = document.createElement("div");
      btns.className = "suggestion-btns";

      const btnInsert = document.createElement("button");
      btnInsert.type = "button";
      btnInsert.className = "btn btn-primary btn-compact";
      btnInsert.textContent = "Insert";
      btnInsert.addEventListener("click", () => {
        applySuggestion(s, false);
      });

      const btnReplace = document.createElement("button");
      btnReplace.type = "button";
      btnReplace.className = "btn btn-secondary btn-compact";
      btnReplace.textContent = "Replace Selection";
      btnReplace.disabled = s.selectionEnd <= s.selectionStart;
      btnReplace.addEventListener("click", () => {
        applySuggestion(s, true);
      });

      const btnDismiss = document.createElement("button");
      btnDismiss.type = "button";
      btnDismiss.className = "btn btn-ghost btn-compact";
      btnDismiss.textContent = "Dismiss";
      btnDismiss.addEventListener("click", () => {
        state.suggestions = state.suggestions.filter((item) => item.id !== s.id);
        renderSuggestions();
      });

      btns.append(btnInsert, btnReplace, btnDismiss);
      card.append(pre, btns);
      list.appendChild(card);
    }
  }

  function applySuggestion(suggestion, replaceMode) {
    if (!state.project) return;
    el("aiError").classList.add("hidden");
    const editor = el("lyricsEditor");
    const current = editor.value;

    if (replaceMode && suggestion.selectionEnd > suggestion.selectionStart) {
      const targetSlice = current.slice(suggestion.selectionStart, suggestion.selectionEnd);
      const lockedHit = selectionTouchesLocked(targetSlice);
      if (lockedHit) {
        el("aiError").textContent = `Protected locked line cannot be replaced: "${lockedHit}"`;
        el("aiError").classList.remove("hidden");
        return;
      }
      pushUndo();
      const updated =
        current.slice(0, suggestion.selectionStart) +
        suggestion.text +
        current.slice(suggestion.selectionEnd);
      state.project.lyricsText = updated;
      editor.value = updated;
    } else {
      pushUndo();
      const pos = Number.isFinite(editor.selectionStart) ? editor.selectionStart : current.length;
      const prefix = pos > 0 && !current.slice(0, pos).endsWith("\n") ? "\n" : "";
      const suffix = pos < current.length && !current.slice(pos).startsWith("\n") ? "\n" : "";
      const updated = current.slice(0, pos) + prefix + suggestion.text + suffix + current.slice(pos);
      state.project.lyricsText = updated;
      editor.value = updated;
    }

    state.suggestions = state.suggestions.filter((item) => item.id !== suggestion.id);
    renderSuggestions();
    scheduleAutosave();
  }

  async function requestAi(mode) {
    if (!state.project) return;
    el("aiError").classList.add("hidden");
    const editor = el("lyricsEditor");
    const selStart = editor.selectionStart ?? 0;
    const selEnd = editor.selectionEnd ?? 0;
    const selectedText = selEnd > selStart ? editor.value.slice(selStart, selEnd) : "";

    const actionIds = [
      "btnActContinue",
      "btnActRewrite",
      "btnActRhymes",
      "btnActHook",
      "btnActShorten",
      "btnActEmotion",
    ];
    actionIds.forEach((id) => (el(id).disabled = true));
    el("llamaBadge").textContent = "Generating...";

    try {
      const resp = await apiJson("/api/lyrics/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode,
          brief: state.project.brief,
          lyricsText: state.project.lyricsText,
          selectedText,
          lockedLines: state.project.lockedLines || [],
          numAlternatives: state.numAlternatives,
          instruction: el("aiInstruction").value,
          syllableTarget: Number(state.project.brief.syllableTarget) || null,
          emotionalIntensity: state.project.brief.emotionalIntensity || "Medium",
          instrumental: state.project.instrumental,
        }),
      });

      const items = (resp.suggestions && resp.suggestions.length ? resp.suggestions : [resp.text]).map(
        (txt, idx) => ({
          id: `sug_${Date.now()}_${idx}`,
          text: txt,
          selectionStart: selStart,
          selectionEnd: selEnd,
        })
      );
      state.suggestions = items;
      renderSuggestions();
      el("llamaBadge").textContent = `Ready (${resp.elapsed_ms} ms)`;
    } catch (err) {
      el("aiError").textContent = err.message;
      el("aiError").classList.remove("hidden");
      await refreshDiagnostics();
    } finally {
      actionIds.forEach((id) => (el(id).disabled = false));
    }
  }

  function insertSectionTag(tagName) {
    if (!state.project) return;
    pushUndo();
    const editor = el("lyricsEditor");
    const text = editor.value;
    const existingCount = (text.match(new RegExp(`\\[${tagName}(?:\\s+\\d+)?\\]`, "gi")) || []).length;
    const label = tagName === "Verse" || tagName === "Hook" ? `[${tagName} ${existingCount + 1}]` : `[${tagName}]`;

    const pos = editor.selectionStart ?? text.length;
    const before = text.slice(0, pos);
    const after = text.slice(pos);
    const prefix = before.length === 0 ? "" : before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
    const updated = before + prefix + label + "\n" + after;

    state.project.lyricsText = updated;
    editor.value = updated;
    const nextPos = (before + prefix + label + "\n").length;
    editor.focus();
    editor.setSelectionRange(nextPos, nextPos);
    scheduleAutosave();
  }

  function lockSelectedLines() {
    if (!state.project) return;
    const editor = el("lyricsEditor");
    const start = editor.selectionStart ?? 0;
    const end = editor.selectionEnd ?? 0;
    const text = editor.value;
    if (!text.trim()) return;

    // Expand selection to full lines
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
    const currentLocked = state.project.lockedLines || [];
    for (const ln of chosen) {
      if (!currentLocked.includes(ln)) currentLocked.push(ln);
    }
    state.project.lockedLines = currentLocked;
    renderLockedLines();
    scheduleAutosave();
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
      return diag;
    } catch (err) {
      el("llamaBadge").textContent = "Diagnostics unavailable";
      return null;
    }
  }

  function closeDrawers() {
    el("panelSetup").classList.remove("drawer-open");
    el("panelCowriter").classList.remove("drawer-open");
    el("drawerBackdrop").classList.add("hidden");
  }

  function wireEvents() {
    document.querySelectorAll(".nav-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        closeDrawers();
        document.querySelectorAll(".nav-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        const tab = btn.dataset.tab;
        el("tab-studio").classList.toggle("hidden", tab !== "studio");
        el("tab-diagnostics").classList.toggle("hidden", tab !== "diagnostics");
        if (tab === "diagnostics") refreshDiagnostics();
      });
    });

    // Responsive drawers
    el("btnToggleSetup").addEventListener("click", () => {
      const open = !el("panelSetup").classList.contains("drawer-open");
      closeDrawers();
      if (open) {
        el("panelSetup").classList.add("drawer-open");
        el("drawerBackdrop").classList.remove("hidden");
      }
    });
    el("btnToggleCowriter").addEventListener("click", () => {
      const open = !el("panelCowriter").classList.contains("drawer-open");
      closeDrawers();
      if (open) {
        el("panelCowriter").classList.add("drawer-open");
        el("drawerBackdrop").classList.remove("hidden");
      }
    });
    el("btnCloseSetup").addEventListener("click", closeDrawers);
    el("btnCloseCowriter").addEventListener("click", closeDrawers);
    el("drawerBackdrop").addEventListener("click", closeDrawers);

    // Lyrics editor undo/redo/input
    let typingSnapshotTimer = null;
    let preTypingSnap = null;
    el("lyricsEditor").addEventListener("input", () => {
      if (!state.project) return;
      if (!preTypingSnap) {
        preTypingSnap = snapshotEditor();
      }
      state.project.lyricsText = el("lyricsEditor").value;
      clearTimeout(typingSnapshotTimer);
      typingSnapshotTimer = setTimeout(() => {
        if (preTypingSnap && preTypingSnap.lyricsText !== state.project.lyricsText) {
          state.undoStack.push(preTypingSnap);
          if (state.undoStack.length > 60) state.undoStack.shift();
          state.redoStack = [];
          updateHistoryButtons();
        }
        preTypingSnap = null;
      }, 600);
      scheduleAutosave();
    });

    el("btnUndo").addEventListener("click", performUndo);
    el("btnRedo").addEventListener("click", performRedo);
    el("btnSave").addEventListener("click", () => saveCurrentProject(false));
    el("btnLockSelection").addEventListener("click", lockSelectedLines);
    el("btnExportTxt").addEventListener("click", () => {
      if (!state.project) return;
      window.location.href = `/api/projects/${state.project.id}/export`;
    });

    document.querySelectorAll(".sec-insert-btn").forEach((btn) => {
      btn.addEventListener("click", () => insertSectionTag(btn.dataset.tag));
    });

    // Alternatives selector
    document.querySelectorAll(".seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".seg-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        state.numAlternatives = Number(btn.dataset.alts) || 1;
      });
    });

    // Projects
    el("projectSelect").addEventListener("change", (e) => loadProject(e.target.value));
    el("btnNewProject").addEventListener("click", async () => {
      const created = await apiJson("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: `Song Draft ${state.projects.length + 1}` }),
      });
      await refreshProjectList(created.id);
      await loadProject(created.id);
    });

    // Brief & manual BPM/Key
    const bindBrief = (id, key, transform = (v) => v) => {
      el(id).addEventListener("input", () => {
        if (!state.project) return;
        state.project.brief[key] = transform(el(id).value);
        scheduleAutosave();
      });
    };
    bindBrief("briefTitle", "title");
    bindBrief("briefSubject", "subject");
    bindBrief("briefPerspective", "perspective");
    bindBrief("briefEmotion", "emotionalDirection");
    bindBrief("briefIntensity", "emotionalIntensity");
    bindBrief("briefSyllables", "syllableTarget", (v) => Number(v) || 8);
    bindBrief("briefReferences", "acceptedReferences");

    el("inputManualBpm").addEventListener("input", () => {
      if (!state.project) return;
      state.project.instrumental.manualBpm = el("inputManualBpm").value;
      scheduleAutosave();
    });
    el("inputManualKey").addEventListener("input", () => {
      if (!state.project) return;
      state.project.instrumental.manualKey = el("inputManualKey").value;
      scheduleAutosave();
    });

    // Audio upload & remove
    el("audioFileInput").addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file || !state.project) return;
      el("audioStatus").textContent = "Uploading instrumental to D:...";
      try {
        const resp = await fetch(`/api/projects/${state.project.id}/instrumental`, {
          method: "POST",
          headers: { "X-Filename": encodeURIComponent(file.name) },
          body: file,
        });
        const data = await resp.json();
        if (!resp.ok) throw new Error(data.error || "Upload failed");
        state.project = data;
        renderProject();
      } catch (err) {
        el("audioStatus").textContent = `Upload error: ${err.message}`;
      } finally {
        e.target.value = "";
      }
    });

    el("btnRemoveAudio").addEventListener("click", async () => {
      if (!state.project) return;
      try {
        const updated = await apiJson(`/api/projects/${state.project.id}/instrumental`, {
          method: "DELETE",
        });
        state.project = updated;
        state.loopEnabled = false;
        renderProject();
      } catch (err) {
        el("audioStatus").textContent = `Remove error: ${err.message}`;
      }
    });

    // Audio player
    const audio = el("audioPlayer");
    el("btnPlayPause").addEventListener("click", () => {
      if (audio.paused) audio.play();
      else audio.pause();
    });
    audio.addEventListener("play", () => (el("btnPlayPause").textContent = "Pause"));
    audio.addEventListener("pause", () => (el("btnPlayPause").textContent = "Play"));
    audio.addEventListener("loadedmetadata", () => {
      el("seekBar").max = String(audio.duration || 100);
      el("timeDuration").textContent = fmtTime(audio.duration);
    });
    audio.addEventListener("timeupdate", () => {
      el("seekBar").value = String(audio.currentTime || 0);
      el("timeCurrent").textContent = fmtTime(audio.currentTime);
      const inst = state.project?.instrumental;
      if (state.loopEnabled && inst && inst.loopStart != null && inst.loopEnd != null) {
        if (audio.currentTime >= inst.loopEnd) {
          audio.currentTime = inst.loopStart;
        }
      }
    });
    el("seekBar").addEventListener("input", () => {
      audio.currentTime = Number(el("seekBar").value);
    });
    el("volumeBar").addEventListener("input", () => {
      audio.volume = Number(el("volumeBar").value);
    });

    el("btnSetLoopA").addEventListener("click", () => {
      if (!state.project) return;
      state.project.instrumental.loopStart = Number(audio.currentTime.toFixed(2));
      updateLoopButton();
      scheduleAutosave();
    });
    el("btnSetLoopB").addEventListener("click", () => {
      if (!state.project) return;
      const a = state.project.instrumental.loopStart ?? 0;
      const b = Number(audio.currentTime.toFixed(2));
      if (b > a) {
        state.project.instrumental.loopEnd = b;
        state.loopEnabled = true;
      }
      updateLoopButton();
      scheduleAutosave();
    });
    el("btnToggleLoop").addEventListener("click", () => {
      state.loopEnabled = !state.loopEnabled;
      updateLoopButton();
    });
    el("btnClearLoop").addEventListener("click", () => {
      if (!state.project) return;
      state.project.instrumental.loopStart = null;
      state.project.instrumental.loopEnd = null;
      state.loopEnabled = false;
      updateLoopButton();
      scheduleAutosave();
    });

    // AI co-writer actions
    el("btnActContinue").addEventListener("click", () => requestAi("continue"));
    el("btnActRewrite").addEventListener("click", () => requestAi("rewrite"));
    el("btnActRhymes").addEventListener("click", () => requestAi("rhymes"));
    el("btnActHook").addEventListener("click", () => requestAi("hook"));
    el("btnActShorten").addEventListener("click", () => requestAi("shorten"));
    el("btnActEmotion").addEventListener("click", () => requestAi("emotion"));
    el("btnClearSuggestions").addEventListener("click", () => {
      state.suggestions = [];
      renderSuggestions();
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
  }

  document.addEventListener("DOMContentLoaded", async () => {
    wireEvents();
    await initProjects();
    await refreshDiagnostics();
  });
})();
