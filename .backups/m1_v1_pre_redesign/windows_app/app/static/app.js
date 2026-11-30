(() => {
  "use strict";

  const state = {
    project: null,
    projects: [],
    undoStack: [],
    selectedLines: {}, // { sectionId: Set<lineIndex> }
    pendingSuggestion: null, // { mode, sectionId, text, selectedIndices }
    autosaveTimer: null,
    loopEnabled: false,
  };

  const el = (id) => document.getElementById(id);

  function fmtTime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return "00:00";
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  function cloneData(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function pushUndo() {
    if (!state.project) return;
    state.undoStack.push(cloneData({
      brief: state.project.brief,
      sections: state.project.sections,
    }));
    if (state.undoStack.length > 40) state.undoStack.shift();
    el("btnUndo").disabled = state.undoStack.length === 0;
  }

  function performUndo() {
    if (!state.project || state.undoStack.length === 0) return;
    const prev = state.undoStack.pop();
    state.project.brief = prev.brief;
    state.project.sections = prev.sections;
    el("btnUndo").disabled = state.undoStack.length === 0;
    renderProject();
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
    setSaveStatus("Unsaved changes...");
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
          sections: state.project.sections,
          instrumental: {
            manualBpm: state.project.instrumental.manualBpm,
            manualKey: state.project.instrumental.manualKey,
            loopStart: state.project.instrumental.loopStart,
            loopEnd: state.project.instrumental.loopEnd,
          },
        }),
      });
      state.project = saved;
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
      state.selectedLines = {};
      state.pendingSuggestion = null;
      el("btnUndo").disabled = true;
      renderProject();
      renderSuggestion();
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

  function renderProject() {
    const p = state.project;
    if (!p) return;

    // Brief
    el("briefTitle").value = p.brief.title || "";
    el("briefSubject").value = p.brief.subject || "";
    el("briefPerspective").value = p.brief.perspective || "";
    el("briefNarrative").value = p.brief.narrative || "";
    el("briefEmotion").value = p.brief.emotionalDirection || "";
    el("briefIntensity").value = p.brief.emotionalIntensity || "Medium";
    el("briefSyllables").value = p.brief.syllableTarget || 8;

    // Instrumental
    const inst = p.instrumental || {};
    el("inputManualBpm").value = inst.manualBpm || "";
    el("inputManualKey").value = inst.manualKey || "";

    const audio = el("audioPlayer");
    if (inst.status === "ready") {
      el("audioStatus").textContent = `${inst.displayName} (ready)`;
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
      el("btnPlayPause").disabled = true;
      el("seekBar").disabled = true;
      el("btnSetLoopA").disabled = true;
      el("btnSetLoopB").disabled = true;
      el("btnToggleLoop").disabled = true;
      el("btnClearLoop").disabled = true;
    }
    updateLoopDisplay();

    // Sections & AI target selector
    const container = el("sectionsContainer");
    container.innerHTML = "";
    const targetSel = el("aiTargetSection");
    const prevTarget = targetSel.value;
    targetSel.innerHTML = "";

    for (const sec of p.sections) {
      const opt = document.createElement("option");
      opt.value = sec.id;
      opt.textContent = sec.name;
      if (sec.id === prevTarget) opt.selected = true;
      targetSel.appendChild(opt);

      const card = document.createElement("div");
      card.className = "section-card";

      const head = document.createElement("div");
      head.className = "section-head";

      const titleInput = document.createElement("input");
      titleInput.type = "text";
      titleInput.className = "section-title-input";
      titleInput.value = sec.name;
      titleInput.addEventListener("change", () => {
        pushUndo();
        sec.name = titleInput.value.trim() || "Section";
        renderProject();
        scheduleAutosave();
      });

      const headActions = document.createElement("div");
      headActions.style.display = "flex";
      headActions.style.gap = "6px";

      const addLineBtn = document.createElement("button");
      addLineBtn.type = "button";
      addLineBtn.className = "btn btn-small";
      addLineBtn.textContent = "+ Line";
      addLineBtn.addEventListener("click", () => {
        pushUndo();
        sec.lines.push({ id: `line_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`, text: "", locked: false });
        renderProject();
        scheduleAutosave();
      });

      const delSecBtn = document.createElement("button");
      delSecBtn.type = "button";
      delSecBtn.className = "btn btn-small";
      delSecBtn.textContent = "Remove";
      delSecBtn.disabled = p.sections.length <= 1;
      delSecBtn.addEventListener("click", () => {
        if (sec.lines.some((l) => l.locked)) {
          alert("Unlock locked lines before removing this section.");
          return;
        }
        pushUndo();
        p.sections = p.sections.filter((s) => s.id !== sec.id);
        renderProject();
        scheduleAutosave();
      });

      headActions.append(addLineBtn, delSecBtn);
      head.append(titleInput, headActions);
      card.appendChild(head);

      const selSet = state.selectedLines[sec.id] || new Set();

      sec.lines.forEach((line, idx) => {
        const row = document.createElement("div");
        row.className = "line-row";

        const chk = document.createElement("input");
        chk.type = "checkbox";
        chk.title = "Select line for AI revision";
        chk.checked = selSet.has(idx);
        chk.disabled = Boolean(line.locked);
        chk.addEventListener("change", () => {
          if (!state.selectedLines[sec.id]) state.selectedLines[sec.id] = new Set();
          if (chk.checked) state.selectedLines[sec.id].add(idx);
          else state.selectedLines[sec.id].delete(idx);
        });

        const input = document.createElement("input");
        input.type = "text";
        input.className = `line-input ${line.locked ? "locked" : ""}`;
        input.value = line.text || "";
        input.readOnly = Boolean(line.locked);
        input.placeholder = `Line ${idx + 1}...`;
        input.addEventListener("input", () => {
          line.text = input.value;
          scheduleAutosave();
        });
        input.addEventListener("focus", () => {
          input.dataset.beforeEdit = line.text || "";
        });
        input.addEventListener("blur", () => {
          if (input.dataset.beforeEdit !== undefined && input.dataset.beforeEdit !== line.text) {
            // Capture undo snapshot prior to line change
            state.undoStack.push(cloneData({
              brief: p.brief,
              sections: p.sections.map((s) =>
                s.id === sec.id
                  ? {
                      ...s,
                      lines: s.lines.map((l, lIdx) =>
                        lIdx === idx ? { ...l, text: input.dataset.beforeEdit } : l
                      ),
                    }
                  : s
              ),
            }));
            el("btnUndo").disabled = false;
          }
        });

        const lockBtn = document.createElement("button");
        lockBtn.type = "button";
        lockBtn.className = "btn btn-small";
        lockBtn.textContent = line.locked ? "Locked" : "Lock";
        lockBtn.addEventListener("click", () => {
          pushUndo();
          line.locked = !line.locked;
          if (line.locked && state.selectedLines[sec.id]) {
            state.selectedLines[sec.id].delete(idx);
          }
          renderProject();
          scheduleAutosave();
        });

        const delLineBtn = document.createElement("button");
        delLineBtn.type = "button";
        delLineBtn.className = "btn btn-small";
        delLineBtn.textContent = "Del";
        delLineBtn.disabled = Boolean(line.locked) || sec.lines.length <= 1;
        delLineBtn.addEventListener("click", () => {
          pushUndo();
          sec.lines.splice(idx, 1);
          renderProject();
          scheduleAutosave();
        });

        const sylLabel = document.createElement("span");
        sylLabel.className = "meta-text tabular-nums";
        const words = (line.text || "").trim().split(/\s+/).filter(Boolean).length;
        sylLabel.textContent = `${words}w`;

        row.append(chk, input, sylLabel, lockBtn, delLineBtn);
        card.appendChild(row);
      });

      container.appendChild(card);
    }
  }

  function updateLoopDisplay() {
    const inst = state.project?.instrumental;
    if (!inst) return;
    const a = inst.loopStart;
    const b = inst.loopEnd;
    el("btnToggleLoop").textContent = `Loop: ${state.loopEnabled ? "On" : "Off"}`;
    if (a != null && b != null) {
      el("loopInfo").textContent = `Loop: ${fmtTime(a)} -> ${fmtTime(b)}`;
    } else if (a != null) {
      el("loopInfo").textContent = `Loop A: ${fmtTime(a)} (set B)`;
    } else {
      el("loopInfo").textContent = "Loop: none";
    }
  }

  function renderSuggestion() {
    const s = state.pendingSuggestion;
    if (!s) {
      el("suggestionEmpty").classList.remove("hidden");
      el("suggestionBox").classList.add("hidden");
      el("suggestionPreview").textContent = "";
    } else {
      el("suggestionEmpty").classList.add("hidden");
      el("suggestionBox").classList.remove("hidden");
      el("suggestionPreview").textContent = s.text;
    }
  }

  async function requestAi(mode) {
    if (!state.project) return;
    el("aiError").classList.add("hidden");
    const sectionId = el("aiTargetSection").value;
    const section = state.project.sections.find((s) => s.id === sectionId) || state.project.sections[0];
    if (!section) return;

    const selected = Array.from(state.selectedLines[section.id] || []);
    const btns = ["btnGenContinue", "btnGenAlternatives", "btnGenRevise"];
    btns.forEach((id) => (el(id).disabled = true));
    el("llamaBadge").textContent = "Running local Qwen3-4B on 127.0.0.1...";

    try {
      const resp = await apiJson("/api/lyrics/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode,
          brief: state.project.brief,
          sectionName: section.name,
          lines: section.lines,
          selectedIndices: selected,
          instruction: el("aiInstruction").value,
          syllableTarget: Number(state.project.brief.syllableTarget) || null,
          emotionalIntensity: state.project.brief.emotionalIntensity || "Medium",
          instrumental: state.project.instrumental,
        }),
      });
      state.pendingSuggestion = {
        mode,
        sectionId: section.id,
        selectedIndices: selected,
        text: resp.text,
      };
      renderSuggestion();
      el("llamaBadge").textContent = `Real inference passed (${resp.elapsed_ms} ms)`;
    } catch (err) {
      el("aiError").textContent = err.message;
      el("aiError").classList.remove("hidden");
      await refreshDiagnostics();
    } finally {
      btns.forEach((id) => (el(id).disabled = false));
    }
  }

  function acceptPendingSuggestion() {
    const s = state.pendingSuggestion;
    if (!s || !state.project) return;
    const sec = state.project.sections.find((item) => item.id === s.sectionId);
    if (!sec) return;

    pushUndo();

    const rawLines = s.text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !/^Option\s+\d+:/i.test(l));

    if (s.mode === "revise" && s.selectedIndices.length > 0) {
      let ptr = 0;
      for (const idx of s.selectedIndices.sort((a, b) => a - b)) {
        if (sec.lines[idx] && !sec.lines[idx].locked && ptr < rawLines.length) {
          sec.lines[idx].text = rawLines[ptr++];
        }
      }
    } else {
      // Remove trailing blank unlocked line if section started empty
      if (sec.lines.length === 1 && !sec.lines[0].text.trim() && !sec.lines[0].locked) {
        sec.lines = [];
      }
      for (const txt of rawLines) {
        sec.lines.push({
          id: `line_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`,
          text: txt,
          locked: false,
        });
      }
    }

    state.pendingSuggestion = null;
    renderProject();
    renderSuggestion();
    scheduleAutosave();
  }

  async function refreshDiagnostics() {
    try {
      const diag = await apiJson("/api/diagnostics");
      el("llamaBadge").textContent = `Model status: ${diag.llama.state}`;

      const tbody = el("diagTableBody");
      tbody.innerHTML = "";
      for (const c of diag.components) {
        const tr = document.createElement("tr");
        const td1 = document.createElement("td");
        td1.textContent = c.name;

        const td2 = document.createElement("td");
        const st = c.status;
        let cls = "status-muted";
        if (st.includes("passed") || st === "Integrity verified" || st === "Model loaded") cls = "status-ok";
        else if (st === "File present" || st === "Offline acceptance not yet tested") cls = "status-warn";
        else if (st === "File missing" || st === "Not configured") cls = "status-err";
        td2.className = cls;
        td2.textContent = st;

        const td3 = document.createElement("td");
        td3.textContent = c.detail;

        tr.append(td1, td2, td3);
        tbody.appendChild(tr);
      }

      el("diagReportPre").textContent = diag.text_report || "";
    } catch (err) {
      el("llamaBadge").textContent = `Diagnostics unavailable: ${err.message}`;
    }
  }

  function wireEvents() {
    // Tabs
    document.querySelectorAll(".nav-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".nav-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        const tab = btn.dataset.tab;
        el("tab-studio").classList.toggle("hidden", tab !== "studio");
        el("tab-diagnostics").classList.toggle("hidden", tab !== "diagnostics");
        if (tab === "diagnostics") refreshDiagnostics();
      });
    });

    el("btnUndo").addEventListener("click", performUndo);
    el("btnSave").addEventListener("click", () => saveCurrentProject(false));
    el("btnExportTxt").addEventListener("click", () => {
      if (!state.project) return;
      window.location.href = `/api/projects/${state.project.id}/export`;
    });

    el("projectSelect").addEventListener("change", (e) => {
      loadProject(e.target.value);
    });

    el("btnNewProject").addEventListener("click", async () => {
      const created = await apiJson("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: `Song Draft ${state.projects.length + 1}` }),
      });
      await refreshProjectList(created.id);
      await loadProject(created.id);
    });

    // Brief bindings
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
    bindBrief("briefNarrative", "narrative");
    bindBrief("briefEmotion", "emotionalDirection");
    bindBrief("briefIntensity", "emotionalIntensity");
    bindBrief("briefSyllables", "syllableTarget", (v) => Number(v) || 8);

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

    // Audio upload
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
      el("timeDisplay").textContent = `${fmtTime(audio.currentTime)} / ${fmtTime(audio.duration)}`;
    });
    audio.addEventListener("timeupdate", () => {
      el("seekBar").value = String(audio.currentTime || 0);
      el("timeDisplay").textContent = `${fmtTime(audio.currentTime)} / ${fmtTime(audio.duration)}`;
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
      updateLoopDisplay();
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
      updateLoopDisplay();
      scheduleAutosave();
    });
    el("btnToggleLoop").addEventListener("click", () => {
      state.loopEnabled = !state.loopEnabled;
      updateLoopDisplay();
    });
    el("btnClearLoop").addEventListener("click", () => {
      if (!state.project) return;
      state.project.instrumental.loopStart = null;
      state.project.instrumental.loopEnd = null;
      state.loopEnabled = false;
      updateLoopDisplay();
      scheduleAutosave();
    });

    // Add section
    el("btnAddSection").addEventListener("click", () => {
      if (!state.project) return;
      pushUndo();
      const base = el("newSectionType").value;
      const count = state.project.sections.filter((s) => s.name.startsWith(base)).length + 1;
      state.project.sections.push({
        id: `sec_${Date.now()}`,
        name: count > 1 ? `${base} ${count}` : base,
        lines: [{ id: `line_${Date.now()}`, text: "", locked: false }],
      });
      renderProject();
      scheduleAutosave();
    });

    // AI generation & review
    el("btnGenContinue").addEventListener("click", () => requestAi("continue"));
    el("btnGenAlternatives").addEventListener("click", () => requestAi("alternatives"));
    el("btnGenRevise").addEventListener("click", () => requestAi("revise"));
    el("btnAcceptSuggestion").addEventListener("click", acceptPendingSuggestion);
    el("btnRejectSuggestion").addEventListener("click", () => {
      state.pendingSuggestion = null;
      renderSuggestion();
    });

    // Diagnostics controls
    el("btnRefreshDiag").addEventListener("click", refreshDiagnostics);
    el("btnTestInference").addEventListener("click", async () => {
      const msg = el("diagActionMessage");
      msg.textContent = "Running real inference probe against local llama-server...";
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
    el("btnCopyDiag").addEventListener("click", async () => {
      const txt = el("diagReportPre").textContent || "";
      await navigator.clipboard.writeText(txt);
      const msg = el("diagActionMessage");
      msg.textContent = "Diagnostic report copied to clipboard (lyrics and audio filenames excluded).";
      msg.classList.remove("hidden");
    });
  }

  document.addEventListener("DOMContentLoaded", async () => {
    wireEvents();
    await initProjects();
    await refreshDiagnostics();
  });
})();
