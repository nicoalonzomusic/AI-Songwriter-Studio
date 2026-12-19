/* Model-Agnostic, Session-Isolated AI Workspace Controller (Windows App) */
(() => {
  "use strict";

  const aiState = {
    sessionId: null,
    sessionEntry: null,
    sidebarCollapsed: false,
    temporaryChat: false,
    tempThread: {
      id: "temp_thread",
      title: "Temporary Chat",
      messages: [],
    },
    threads: [],
    activeThreadId: null,
    pinnedList: [],
    recentList: [],
    library: [],
    searchQuery: "",
    searchResults: null,
    slotsInfo: null,
    mentions: [], // { key, type, label, contextText }
    attachments: [], // { id, name, mimeType, base64, textContent, size }
    sending: false,
    recordingMic: false,
    mediaRecorder: null,
    speechRec: null,
    micChunks: [],
    voiceActive: false,
    voicePhase: "idle", // idle | listening | thinking | speaking
    voiceHistory: [],
    voiceAnimId: 0,
    voiceAudioCtx: null,
    voiceAnalyser: null,
    voiceStream: null,
    voiceAudioEl: null,
    previewLibItem: null,
    lastImagePromptMode: false,
  };

  function el(id) {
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
    if (!resp.ok && data.ok !== false) {
      throw new Error(data.error || `Request failed (${resp.status})`);
    }
    return data;
  }

  function getActiveSessionId() {
    if (aiState.sessionId) return aiState.sessionId;
    const fromSess = window.SongwriterSessions?.getActiveSessionId?.();
    if (fromSess) return fromSess;
    const fromApp = window.SongwriterApp?.getProjectId?.();
    return fromApp || null;
  }

  function getLiveSessionAssets() {
    const proj = window.SongwriterApp?.getLiveProjectSnapshot?.() || {};
    const daw = window.SongwriterDaw?.getState?.()?.session || null;
    const brief = proj.brief || {};
    const inst = proj.instrumental || {};
    const bpm = inst.manualBpm || inst.estimatedBpm || daw?.bpm || "Unset";
    const key = inst.manualKey || inst.estimatedKey || daw?.musicalKey || "Unset";

    const items = [];

    items.push({
      key: "bpm_key",
      type: "BPM & Key",
      label: `BPM & Key (${bpm} BPM / ${key})`,
      contextText: `BPM=${bpm}, Musical Key=${key}, Song Title=${brief.title || "Untitled"}, Emotional Direction=${brief.emotionalDirection || "n/a"} (${brief.emotionalIntensity || "Medium"})`,
    });

    const sheets = Array.isArray(proj.sheets) && proj.sheets.length > 0
      ? proj.sheets
      : [{ id: "sheet-1", sheetNumber: 1, title: "Sheet 1", lyricsText: proj.lyricsText || "" }];
    sheets.forEach((sh, idx) => {
      const num = sh.sheetNumber || idx + 1;
      const lbl = sh.title ? `${sh.title} (Sheet ${num})` : `Sheet ${num}`;
      const body = String(sh.lyricsText || "").trim();
      items.push({
        key: `sheet:${sh.id || num}`,
        type: "Lyrics Sheet",
        label: lbl,
        contextText: `${lbl} lyrics:\n${body || "(empty sheet)"}`,
      });
    });

    if (inst.displayName || inst.filename) {
      const mName = inst.displayName || inst.filename;
      const vibe = inst.vibeSummary || inst.analysis?.vibeSummary || "n/a";
      items.push({
        key: "main_instrumental",
        type: "Main Instrumental",
        label: mName,
        contextText: `Main Instrumental '${mName}' | BPM=${bpm}, Key=${key}, Vibe=${vibe}`,
      });
    }

    (proj.audioReferences || []).forEach((ref, idx) => {
      const rName = ref.displayName || ref.name || `Audio Ref ${idx + 1}`;
      items.push({
        key: `audio_ref:${ref.id || idx}`,
        type: "Audio Reference",
        label: rName,
        contextText: `Audio Reference '${rName}' | Vibe=${ref.vibeSummary || ref.analysis?.vibeSummary || "n/a"} | Lyrics=${ref.lyricsText || ""}`,
      });
    });

    if (proj.imageReference && (proj.imageReference.displayName || proj.imageReference.filename)) {
      const im = proj.imageReference;
      const iName = im.displayName || im.filename;
      const desc = im.analysis?.description || "";
      items.push({
        key: "image_ref:active",
        type: "Image Reference",
        label: iName,
        contextText: `Image Reference '${iName}' | Description=${desc || "uploaded artwork"}`,
      });
    }

    if (daw && Array.isArray(daw.tracks)) {
      daw.tracks.forEach((trk, idx) => {
        const tType = String(trk.type || "audio").toLowerCase();
        const kindLabel = tType === "aux" || tType === "master" ? "Bus / Aux" : "DAW Track";
        const inserts = (trk.inserts || []).map((ins) => ins?.pluginName || ins?.name).filter(Boolean);
        const clips = (trk.clips || []).map((c) => c?.name || "clip");
        items.push({
          key: `daw_track:${trk.id || idx}`,
          type: kindLabel,
          label: `${trk.name || `Track ${idx + 1}`}`,
          contextText: `${kindLabel} '${trk.name}' (${tType}/${trk.channelFormat || "mono"}), vol=${trk.volume ?? 1}, mute=${Boolean(trk.muted)}, solo=${Boolean(trk.solo)}, inserts=[${inserts.join(", ") || "none"}], clips=[${clips.join(", ") || "none"}]`,
        });
      });
    }

    return items;
  }

  function renderSidebarState() {
    const shell = el("tab-ai");
    if (shell) {
      shell.classList.toggle("ai-sidebar-collapsed", Boolean(aiState.sidebarCollapsed));
    }

    const tempBtn = el("btnAiTempToggle");
    const tempBanner = el("aiTempBanner");
    if (tempBtn) {
      tempBtn.classList.toggle("active", Boolean(aiState.temporaryChat));
      tempBtn.setAttribute("aria-pressed", aiState.temporaryChat ? "true" : "false");
    }
    if (tempBanner) {
      tempBanner.classList.toggle("hidden", !aiState.temporaryChat);
    }

    // Search results vs Pinned + Recents
    const searchResEl = el("aiSearchResults");
    const sectionsWrap = el("aiSidebarSections");
    if (aiState.searchQuery.trim()) {
      searchResEl?.classList.remove("hidden");
      sectionsWrap?.classList.add("hidden");
      renderSearchResults();
    } else {
      searchResEl?.classList.add("hidden");
      sectionsWrap?.classList.remove("hidden");
      renderThreadList(el("aiPinnedList"), aiState.pinnedList, "No pinned chats in this session.");
      renderThreadList(el("aiRecentsList"), aiState.recentList, "No saved chats in this session yet.");
    }

    renderLibraryGrid();
    renderActiveMessages();
  }

  function renderSearchResults() {
    const box = el("aiSearchResults");
    if (!box) return;
    box.innerHTML = "";
    const results = Array.isArray(aiState.searchResults) ? aiState.searchResults : [];
    if (results.length === 0) {
      box.innerHTML = `<div class="ai-empty-note">No matches in this session's chats.</div>`;
      return;
    }
    results.forEach((res) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ai-thread-row ai-search-hit";
      btn.innerHTML = `
        <span class="ai-thread-title">${escHtml(res.title || "Chat")}</span>
        <span class="ai-search-snippet">${escHtml(res.snippet || "")}</span>
      `;
      btn.addEventListener("click", () => {
        if (aiState.temporaryChat) setTemporaryChat(false);
        aiState.activeThreadId = res.threadId;
        renderSidebarState();
      });
      box.appendChild(btn);
    });
  }

  function renderThreadList(container, list, emptyMsg) {
    if (!container) return;
    container.innerHTML = "";
    if (!list || list.length === 0) {
      container.innerHTML = `<div class="ai-empty-note">${escHtml(emptyMsg)}</div>`;
      return;
    }
    list.forEach((thr) => {
      const row = document.createElement("div");
      const isAct = !aiState.temporaryChat && aiState.activeThreadId === thr.id;
      row.className = `ai-thread-row${isAct ? " active" : ""}`;

      const selectBtn = document.createElement("button");
      selectBtn.type = "button";
      selectBtn.className = "ai-thread-select";
      selectBtn.textContent = thr.title || "New Chat";
      selectBtn.title = thr.title || "New Chat";
      selectBtn.addEventListener("click", () => {
        if (aiState.temporaryChat) setTemporaryChat(false);
        aiState.activeThreadId = thr.id;
        renderSidebarState();
      });

      const acts = document.createElement("div");
      acts.className = "ai-thread-actions";

      const btnPin = document.createElement("button");
      btnPin.type = "button";
      btnPin.className = "ai-thread-act-btn";
      btnPin.title = thr.pinned ? "Unpin chat" : "Pin chat";
      btnPin.textContent = thr.pinned ? "★" : "☆";
      btnPin.addEventListener("click", async (ev) => {
        ev.stopPropagation();
        await manageThread("pin", thr.id, { pinned: !thr.pinned });
      });

      const btnRen = document.createElement("button");
      btnRen.type = "button";
      btnRen.className = "ai-thread-act-btn";
      btnRen.title = "Rename chat";
      btnRen.textContent = "✎";
      btnRen.addEventListener("click", async (ev) => {
        ev.stopPropagation();
        startInlineThreadRename(row, thr);
      });

      const btnDel = document.createElement("button");
      btnDel.type = "button";
      btnDel.className = "ai-thread-act-btn danger";
      btnDel.title = "Delete chat";
      btnDel.textContent = "×";
      btnDel.addEventListener("click", async (ev) => {
        ev.stopPropagation();
        await manageThread("delete", thr.id);
      });

      acts.append(btnPin, btnRen, btnDel);
      row.append(selectBtn, acts);
      container.appendChild(row);
    });
  }

  function startInlineThreadRename(rowEl, thr) {
    const inp = document.createElement("input");
    inp.type = "text";
    inp.className = "ai-inline-rename";
    inp.value = thr.title || "";
    const commit = async () => {
      const nextTitle = inp.value.trim();
      if (nextTitle && nextTitle !== thr.title) {
        await manageThread("rename", thr.id, { title: nextTitle });
      } else {
        renderSidebarState();
      }
    };
    inp.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        commit();
      } else if (e.key === "Escape") {
        renderSidebarState();
      }
    });
    inp.addEventListener("blur", commit);
    rowEl.innerHTML = "";
    rowEl.appendChild(inp);
    inp.focus();
    inp.select();
  }

  function renderLibraryGrid() {
    const grid = el("aiLibraryGrid");
    if (!grid) return;
    grid.innerHTML = "";
    const items = Array.isArray(aiState.library) ? aiState.library : [];
    if (items.length === 0) {
      grid.innerHTML = `<div class="ai-empty-note">No images in this session's Images\\ folder yet.</div>`;
      return;
    }
    items.forEach((item) => {
      const card = document.createElement("div");
      card.className = "ai-lib-card";
      if (item.isImage) {
        const img = document.createElement("img");
        img.src = item.url;
        img.alt = item.filename || "Session image";
        img.loading = "lazy";
        img.addEventListener("click", () => openLibraryPreview(item));
        card.appendChild(img);
      } else {
        const badge = document.createElement("button");
        badge.type = "button";
        badge.className = "ai-lib-file-btn";
        badge.textContent = item.filename || "File";
        badge.addEventListener("click", () => openLibraryPreview(item));
        card.appendChild(badge);
      }
      const cap = document.createElement("div");
      cap.className = "ai-lib-caption";
      cap.textContent = item.filename || "";
      cap.title = item.relativePath || item.filename || "";
      card.appendChild(cap);
      grid.appendChild(card);
    });
  }

  function getActiveThreadObject() {
    if (aiState.temporaryChat) return aiState.tempThread;
    return aiState.threads.find((t) => t.id === aiState.activeThreadId) || aiState.threads[0] || null;
  }

  function renderActiveMessages() {
    const titleEl = el("aiActiveThreadTitle");
    const box = el("aiMessagesList");
    if (!box) return;
    const thr = getActiveThreadObject();
    if (titleEl) {
      titleEl.textContent = aiState.temporaryChat
        ? "Temporary Chat"
        : thr?.title || "AI Workspace";
    }

    const msgs = thr && Array.isArray(thr.messages) ? thr.messages : [];
    box.innerHTML = "";
    if (msgs.length === 0) {
      const empty = document.createElement("div");
      empty.className = "ai-welcome-empty";
      const sessLabel = aiState.sessionEntry?.isUnsaved
        ? "Untitled (Unsaved)"
        : aiState.sessionEntry?.sessionName || "Active Session";
      empty.innerHTML = `
        <h2 class="ai-welcome-title">What are we building in ${escHtml(sessLabel)}?</h2>
        <p class="ai-welcome-sub">Session-isolated AI workspace. Mention any @Lyrics sheet, @DAW track, @BPM & Key, or @Reference directly below.</p>
      `;
      box.appendChild(empty);
      return;
    }

    msgs.forEach((m) => {
      const item = document.createElement("div");
      item.className = `ai-msg-row ai-msg-${m.role === "user" ? "user" : "assistant"}`;
      const bubble = document.createElement("div");
      bubble.className = "ai-msg-bubble";

      if (m.role === "user" && Array.isArray(m.mentions) && m.mentions.length > 0) {
        const mRow = document.createElement("div");
        mRow.className = "ai-msg-chips";
        m.mentions.forEach((mn) => {
          const sp = document.createElement("span");
          sp.className = "ai-chip-static";
          sp.textContent = `@${mn.label}`;
          mRow.appendChild(sp);
        });
        bubble.appendChild(mRow);
      }

      if (Array.isArray(m.attachments) && m.attachments.length > 0) {
        const aRow = document.createElement("div");
        aRow.className = "ai-msg-chips";
        m.attachments.forEach((att) => {
          if (att.url && (att.isImage || String(att.mimeType || "").startsWith("image/"))) {
            const im = document.createElement("img");
            im.src = att.url;
            im.alt = att.name || att.filename || "image";
            im.className = "ai-msg-thumb";
            im.addEventListener("click", () => openLibraryPreview({
              ...att,
              filename: att.filename || att.name || "image.png",
              isImage: true,
              relativePath: att.relativePath || `Images/${att.filename || att.name}`,
            }));
            aRow.appendChild(im);
          } else {
            const sp = document.createElement("span");
            sp.className = "ai-chip-static";
            sp.textContent = att.filename || att.name || "attachment";
            aRow.appendChild(sp);
          }
        });
        bubble.appendChild(aRow);
      }

      const txt = document.createElement("div");
      txt.className = "ai-msg-text";
      txt.textContent = m.content || "";
      bubble.appendChild(txt);

      if (m.role === "assistant" && m.model) {
        const meta = document.createElement("div");
        meta.className = "ai-msg-meta mono";
        meta.textContent = m.model;
        bubble.appendChild(meta);
      }

      item.appendChild(bubble);
      box.appendChild(item);
    });
    box.scrollTop = box.scrollHeight;
  }

  function renderComposerChips() {
    const row = el("aiComposerChips");
    if (!row) return;
    row.innerHTML = "";
    const hasAny = aiState.mentions.length > 0 || aiState.attachments.length > 0;
    row.classList.toggle("hidden", !hasAny);

    aiState.mentions.forEach((m) => {
      const chip = document.createElement("span");
      chip.className = "ai-composer-chip mention";
      chip.innerHTML = `<span>@${escHtml(m.label)}</span>`;
      const x = document.createElement("button");
      x.type = "button";
      x.textContent = "×";
      x.addEventListener("click", () => {
        aiState.mentions = aiState.mentions.filter((it) => it.key !== m.key);
        renderComposerChips();
      });
      chip.appendChild(x);
      row.appendChild(chip);
    });

    aiState.attachments.forEach((att) => {
      const chip = document.createElement("span");
      chip.className = "ai-composer-chip file";
      chip.innerHTML = `<span>${escHtml(att.name)}</span>`;
      const x = document.createElement("button");
      x.type = "button";
      x.textContent = "×";
      x.addEventListener("click", () => {
        aiState.attachments = aiState.attachments.filter((it) => it.id !== att.id);
        renderComposerChips();
      });
      chip.appendChild(x);
      row.appendChild(chip);
    });
  }

  function openMentionPicker(filterText = "") {
    const picker = el("aiMentionPicker");
    if (!picker) return;
    const assets = getLiveSessionAssets();
    const q = filterText.trim().toLowerCase();
    const filtered = q
      ? assets.filter((a) => a.label.toLowerCase().includes(q) || a.type.toLowerCase().includes(q))
      : assets;

    picker.innerHTML = "";
    if (filtered.length === 0) {
      picker.innerHTML = `<div class="ai-empty-note">No matching assets in this session.</div>`;
    } else {
      filtered.forEach((asset) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "ai-mention-option";
        btn.innerHTML = `
          <span class="ai-mention-type">${escHtml(asset.type)}</span>
          <span class="ai-mention-label">${escHtml(asset.label)}</span>
        `;
        btn.addEventListener("click", () => {
          if (!aiState.mentions.some((m) => m.key === asset.key)) {
            aiState.mentions.push(asset);
            renderComposerChips();
          }
          const inp = el("aiComposerInput");
          if (inp) {
            inp.value = inp.value.replace(/@[^\s@]*$/, `@${asset.label} `);
            inp.focus();
          }
          picker.classList.add("hidden");
        });
        picker.appendChild(btn);
      });
    }
    picker.classList.remove("hidden");
  }

  function setTemporaryChat(on) {
    aiState.temporaryChat = Boolean(on);
    if (aiState.temporaryChat) {
      aiState.tempThread = { id: "temp_thread", title: "Temporary Chat", messages: [] };
    }
    renderSidebarState();
  }

  async function refreshWorkspace() {
    const sid = getActiveSessionId();
    if (!sid) return;
    aiState.sessionId = sid;
    try {
      const data = await apiJson(`/api/ai/sessions/${encodeURIComponent(sid)}/workspace`);
      if (getActiveSessionId() !== sid) return;
      aiState.threads = Array.isArray(data.threads) ? data.threads : [];
      aiState.pinnedList = Array.isArray(data.pinned) ? data.pinned : [];
      aiState.recentList = Array.isArray(data.recents) ? data.recents : [];
      aiState.library = Array.isArray(data.library) ? data.library : [];
      if (!aiState.activeThreadId || !aiState.threads.some((t) => t.id === aiState.activeThreadId)) {
        aiState.activeThreadId = data.activeThreadId || aiState.threads[0]?.id || null;
      }
      renderSidebarState();
    } catch {}
  }

  async function refreshSlotsInfo() {
    try {
      const info = await apiJson("/api/ai/slots");
      aiState.slotsInfo = info;
      renderSlotsModal(info);
    } catch {}
  }

  function renderSlotsModal(info) {
    const list = el("aiModelsSlotsList");
    if (!list || !info?.slots) return;
    list.innerHTML = "";
    const order = ["llm", "stt", "tts", "image", "music"];
    order.forEach((slotKey) => {
      const s = info.slots[slotKey];
      if (!s) return;
      const card = document.createElement("div");
      card.className = "ai-slot-card";
      const statusText =
        s.reserved ? "Reserved Future Slot (Not Installed Yet)" :
        s.status === "ready" ? `Ready (${s.active || "installed"})` :
        "Not Installed / Missing Binary or Model";
      card.innerHTML = `
        <div class="ai-slot-head">
          <strong>${escHtml(s.label)}</strong>
          <span class="ai-slot-badge ${s.status === "ready" ? "ready" : ""}">${escHtml(statusText)}</span>
        </div>
        <div class="ai-slot-path mono">${escHtml(s.folder || "")}</div>
      `;
      if (Array.isArray(s.models) && s.models.length > 0) {
        const row = document.createElement("div");
        row.className = "ai-slot-select-row";
        const sel = document.createElement("select");
        sel.className = "control";
        s.models.forEach((m) => {
          const opt = document.createElement("option");
          opt.value = m.filename;
          const cap = [];
          if (m.context_length) cap.push(`${m.context_length} ctx`);
          if (m.supports_vision) cap.push(`vision:${m.mmproj_filename}`);
          if (m.supports_tool_calls) cap.push("tools");
          opt.textContent = cap.length ? `${m.filename} (${cap.join(", ")})` : m.filename;
          if (m.filename === s.active) opt.selected = true;
          sel.appendChild(opt);
        });
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn btn-primary btn-compact";
        btn.textContent = "Activate";
        btn.addEventListener("click", async () => {
          const chosen = sel.value;
          if (!chosen) return;
          const updated = await apiJson("/api/ai/slots/select", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ slot: slotKey, filename: chosen }),
          });
          aiState.slotsInfo = updated;
          renderSlotsModal(updated);
        });
        row.append(sel, btn);
        card.appendChild(row);
      }
      list.appendChild(card);
    });
  }

  async function manageThread(action, threadId = null, extra = {}) {
    const sid = getActiveSessionId();
    if (!sid) return;
    const data = await apiJson(`/api/ai/sessions/${encodeURIComponent(sid)}/threads`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, threadId, ...extra }),
    });
    aiState.threads = Array.isArray(data.threads) ? data.threads : [];
    aiState.pinnedList = Array.isArray(data.pinned) ? data.pinned : [];
    aiState.recentList = Array.isArray(data.recents) ? data.recents : [];
    aiState.activeThreadId = data.activeThreadId || aiState.threads[0]?.id || null;
    renderSidebarState();
  }

  async function sendChatMessage(overridePrompt = null, options = {}) {
    const inp = el("aiComposerInput");
    const text = (overridePrompt != null ? String(overridePrompt) : (inp?.value || "")).trim();
    if ((!text && aiState.attachments.length === 0) || aiState.sending) return;
    const sid = getActiveSessionId();
    if (!sid) return;

    const proj = window.SongwriterApp?.getLiveProjectSnapshot?.() || null;
    const dawSess = window.SongwriterDaw?.getState?.()?.session || null;

    if (aiState.temporaryChat) {
      aiState.tempThread.messages.push({
        id: `tmp_u_${Date.now()}`,
        role: "user",
        content: text,
        mentions: [...aiState.mentions],
        attachments: [...aiState.attachments],
      });
    } else {
      const thr = getActiveThreadObject();
      if (thr) {
        thr.messages.push({
          id: `opt_u_${Date.now()}`,
          role: "user",
          content: text,
          mentions: [...aiState.mentions],
          attachments: [...aiState.attachments],
        });
      }
    }
    if (overridePrompt == null && inp) inp.value = "";
    const usedMentions = [...aiState.mentions];
    const usedAttachments = [...aiState.attachments];
    aiState.mentions = [];
    aiState.attachments = [];
    renderComposerChips();
    renderActiveMessages();

    aiState.sending = true;
    try {
      // Handle explicit /imagine or Image Generation prompt if requested via button
      if (options.imageMode || /^\/imagine\b/i.test(text)) {
        const cleanPrompt = text.replace(/^\/imagine\s*/i, "").trim() || text;
        const imgRes = await apiJson("/api/ai/image", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sessionId: sid,
            prompt: cleanPrompt,
            temporaryChat: aiState.temporaryChat,
          }),
        });
        let replyText = "";
        const replyAtts = [];
        if (imgRes.ok) {
          replyText = `Generated image saved to session Images\\ folder (${imgRes.image?.filename || "image.png"}).`;
          if (imgRes.image) replyAtts.push({ ...imgRes.image, isImage: true });
          await refreshWorkspace();
        } else {
          const fixes = Array.isArray(imgRes.fixSteps) ? imgRes.fixSteps.join("\n") : "";
          replyText = `Cannot generate image locally yet.\n\nTechnical reason: ${imgRes.technicalReason || "Engine missing"}\n\nExact fix:\n${fixes}`;
        }
        if (aiState.temporaryChat) {
          aiState.tempThread.messages.push({
            id: `tmp_a_${Date.now()}`,
            role: "assistant",
            content: replyText,
            attachments: replyAtts,
            model: imgRes.model || "stable-diffusion.cpp",
          });
        } else {
          await refreshWorkspace();
          const cur = getActiveThreadObject();
          if (cur) {
            cur.messages.push({
              id: `img_a_${Date.now()}`,
              role: "assistant",
              content: replyText,
              attachments: replyAtts,
              model: imgRes.model || "stable-diffusion.cpp",
            });
          }
        }
        renderActiveMessages();
        return replyText;
      }

      const history = (getActiveThreadObject()?.messages || []).slice(0, -1);
      const res = await apiJson("/api/ai/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId: sid,
          threadId: aiState.temporaryChat ? null : aiState.activeThreadId,
          message: text,
          history,
          mentions: usedMentions,
          attachments: usedAttachments,
          project: proj,
          dawSession: dawSess,
          temporaryChat: aiState.temporaryChat,
        }),
      });

      if (aiState.temporaryChat) {
        aiState.tempThread.messages.push({
          id: `tmp_a_${Date.now()}`,
          role: "assistant",
          content: res.assistantText || "",
          model: res.modelUsed || "local-llm",
        });
        renderActiveMessages();
      } else {
        aiState.activeThreadId = res.threadId || aiState.activeThreadId;
        await refreshWorkspace();
      }
      return res.assistantText || "";
    } catch (err) {
      const errTxt = `Error communicating with AI router: ${err.message}`;
      const thr = getActiveThreadObject();
      if (thr) {
        thr.messages.push({ id: `err_${Date.now()}`, role: "assistant", content: errTxt });
      }
      renderActiveMessages();
      return errTxt;
    } finally {
      aiState.sending = false;
    }
  }

  function handleLocalFilesSelected(fileList) {
    Array.from(fileList || []).forEach((file) => {
      const id = `att_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const isText = file.type.startsWith("text/") || /\.(txt|md|json|lrc|csv|srt)$/i.test(file.name);
      if (isText) {
        const rd = new FileReader();
        rd.onload = () => {
          const textContent = String(rd.result || "");
          aiState.attachments.push({
            id,
            name: file.name,
            mimeType: file.type || "text/plain",
            textContent,
            base64: btoa(unescape(encodeURIComponent(textContent))),
            size: file.size,
          });
          renderComposerChips();
        };
        rd.readAsText(file);
      } else {
        const rd = new FileReader();
        rd.onload = () => {
          const dataUrl = String(rd.result || "");
          const base64 = dataUrl.includes(",") ? dataUrl.split(",")[1] : dataUrl;
          aiState.attachments.push({
            id,
            name: file.name,
            mimeType: file.type || "application/octet-stream",
            base64,
            url: dataUrl,
            isImage: file.type.startsWith("image/"),
            size: file.size,
          });
          renderComposerChips();
        };
        rd.readAsDataURL(file);
      }
    });
  }

  function openLibraryPreview(item) {
    aiState.previewLibItem = item;
    const modal = el("aiImagePreviewModal");
    const img = el("aiLibPreviewImg");
    const title = el("aiLibPreviewTitle");
    const dl = el("aiLibDownloadBtn");
    if (title) title.textContent = item.filename || "Session Asset";
    if (img) {
      img.src = item.url || "";
      img.classList.toggle("hidden", !item.isImage);
    }
    if (dl && item.url) {
      dl.href = item.url;
      dl.download = item.filename || "asset";
    }
    modal?.classList.remove("hidden");
  }

  async function usePreviewImageAsReference() {
    const item = aiState.previewLibItem;
    const sid = getActiveSessionId();
    if (!item || !sid) return;
    await apiJson(`/api/ai/sessions/${encodeURIComponent(sid)}/use-as-image-reference`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        relativePath: item.relativePath,
        filename: item.filename,
      }),
    });
    el("aiImagePreviewModal")?.classList.add("hidden");
    if (window.SongwriterApp?.loadProject) {
      await window.SongwriterApp.loadProject(sid);
    }
  }

  function startDictationToggle() {
    const btn = el("btnAiMic");
    if (aiState.recordingMic) {
      stopDictation();
      return;
    }
    aiState.recordingMic = true;
    btn?.classList.add("recording");
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (SR) {
      try {
        const rec = new SR();
        rec.lang = "en-US";
        rec.interimResults = true;
        rec.onresult = (ev) => {
          const transcript = Array.from(ev.results || []).map((r) => r[0]?.transcript || "").join(" ").trim();
          const inp = el("aiComposerInput");
          if (inp && transcript) inp.value = transcript;
        };
        rec.onerror = () => {};
        rec.onend = () => {
          if (aiState.recordingMic) stopDictation();
        };
        aiState.speechRec = rec;
        rec.start();
        return;
      } catch {}
    }

    if (navigator.mediaDevices?.getUserMedia) {
      navigator.mediaDevices.getUserMedia({ audio: true }).then((stream) => {
        const mr = new MediaRecorder(stream);
        aiState.mediaRecorder = mr;
        aiState.micChunks = [];
        mr.ondataavailable = (e) => {
          if (e.data.size > 0) aiState.micChunks.push(e.data);
        };
        mr.onstop = async () => {
          stream.getTracks().forEach((t) => t.stop());
          const blob = new Blob(aiState.micChunks, { type: "audio/webm" });
          const rd = new FileReader();
          rd.onload = async () => {
            const b64 = String(rd.result || "").split(",")[1] || "";
            const stt = await apiJson("/api/ai/stt", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ audioBase64: b64, filename: "dictation.webm" }),
            });
            const inp = el("aiComposerInput");
            if (stt.ok && stt.text && inp) {
              inp.value = `${inp.value} ${stt.text}`.trim();
            } else if (!stt.ok && inp) {
              inp.placeholder = stt.technicalReason || "Whisper STT not installed yet — type or connect Web Speech";
            }
          };
          rd.readAsDataURL(blob);
        };
        mr.start();
      }).catch(() => {
        stopDictation();
      });
    } else {
      stopDictation();
    }
  }

  function stopDictation() {
    aiState.recordingMic = false;
    el("btnAiMic")?.classList.remove("recording");
    if (aiState.speechRec) {
      try { aiState.speechRec.stop(); } catch {}
      aiState.speechRec = null;
    }
    if (aiState.mediaRecorder && aiState.mediaRecorder.state !== "inactive") {
      try { aiState.mediaRecorder.stop(); } catch {}
      aiState.mediaRecorder = null;
    }
  }

  function drawVoiceWaveform() {
    const canvas = el("aiVoiceCanvas");
    if (!canvas || !aiState.voiceActive) return;
    const ctx = canvas.getContext("2d");
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    const bars = 28;
    const barW = Math.floor((w - 40) / bars);
    const t = Date.now() * 0.005;
    let level = aiState.voicePhase === "speaking" ? 0.65 : aiState.voicePhase === "listening" ? 0.45 : 0.2;

    if (aiState.voiceAnalyser) {
      const arr = new Uint8Array(aiState.voiceAnalyser.frequencyBinCount);
      aiState.voiceAnalyser.getByteFrequencyData(arr);
      const avg = arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length);
      level = Math.max(0.18, Math.min(1, avg / 95));
    }

    ctx.fillStyle = "#e4e4e7";
    for (let i = 0; i < bars; i++) {
      const amp = (0.28 + 0.72 * Math.abs(Math.sin(t + i * 0.45))) * level * (h * 0.76);
      const bh = Math.max(6, amp);
      const x = 20 + i * barW + 2;
      const y = (h - bh) / 2;
      ctx.fillRect(x, y, Math.max(3, barW - 4), bh);
    }
    aiState.voiceAnimId = requestAnimationFrame(drawVoiceWaveform);
  }

  async function speakTextOut(text) {
    aiState.voicePhase = "speaking";
    if (el("aiVoiceStatus")) el("aiVoiceStatus").textContent = "Speaking reply...";
    try {
      const tts = await apiJson("/api/ai/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      if (tts.ok && tts.audioBase64) {
        const audio = new Audio(`data:${tts.mimeType || "audio/wav"};base64,${tts.audioBase64}`);
        aiState.voiceAudioEl = audio;
        await new Promise((resolve) => {
          audio.onended = resolve;
          audio.onerror = resolve;
          audio.play().catch(resolve);
        });
        return;
      }
    } catch {}

    if (window.speechSynthesis) {
      await new Promise((resolve) => {
        try {
          window.speechSynthesis.cancel();
          const u = new SpeechSynthesisUtterance(text);
          u.onend = resolve;
          u.onerror = resolve;
          window.speechSynthesis.speak(u);
        } catch {
          resolve();
        }
      });
    }
  }

  async function openVoiceOverlay() {
    aiState.voiceActive = true;
    aiState.voicePhase = "listening";
    el("aiVoiceOverlay")?.classList.remove("hidden");
    if (el("aiVoiceStatus")) el("aiVoiceStatus").textContent = "Listening (speak or type prompt below)...";
    drawVoiceWaveform();

    if (navigator.mediaDevices?.getUserMedia) {
      navigator.mediaDevices.getUserMedia({ audio: true }).then((stream) => {
        aiState.voiceStream = stream;
        const AC = window.AudioContext || window.webkitAudioContext;
        if (AC) {
          const ac = new AC();
          const src = ac.createMediaStreamSource(stream);
          const an = ac.createAnalyser();
          an.fftSize = 64;
          src.connect(an);
          aiState.voiceAudioCtx = ac;
          aiState.voiceAnalyser = an;
        }
      }).catch(() => {});
    }

    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (SR) {
      try {
        const rec = new SR();
        rec.lang = "en-US";
        rec.onresult = async (ev) => {
          const transcript = Array.from(ev.results || []).map((r) => r[0]?.transcript || "").join(" ").trim();
          if (transcript && aiState.voiceActive) {
            await handleVoiceTurn(transcript);
          }
        };
        aiState.speechRec = rec;
        rec.start();
      } catch {}
    }
  }

  async function handleVoiceTurn(spokenText) {
    if (!aiState.voiceActive || !spokenText.trim()) return;
    aiState.voicePhase = "thinking";
    if (el("aiVoiceStatus")) el("aiVoiceStatus").textContent = `Thinking on: "${spokenText.trim()}"`;
    const reply = await sendChatMessage(spokenText.trim());
    if (aiState.voiceActive && reply) {
      await speakTextOut(reply);
      if (aiState.voiceActive) {
        aiState.voicePhase = "listening";
        if (el("aiVoiceStatus")) el("aiVoiceStatus").textContent = "Listening...";
      }
    }
  }

  function closeVoiceOverlay() {
    aiState.voiceActive = false;
    aiState.voicePhase = "idle";
    cancelAnimationFrame(aiState.voiceAnimId);
    if (aiState.speechRec) {
      try { aiState.speechRec.stop(); } catch {}
      aiState.speechRec = null;
    }
    if (aiState.voiceStream) {
      aiState.voiceStream.getTracks().forEach((t) => t.stop());
      aiState.voiceStream = null;
    }
    if (aiState.voiceAudioCtx) {
      try { aiState.voiceAudioCtx.close(); } catch {}
      aiState.voiceAudioCtx = null;
      aiState.voiceAnalyser = null;
    }
    if (aiState.voiceAudioEl) {
      try { aiState.voiceAudioEl.pause(); } catch {}
      aiState.voiceAudioEl = null;
    }
    if (window.speechSynthesis) {
      try { window.speechSynthesis.cancel(); } catch {}
    }
    el("aiVoiceOverlay")?.classList.add("hidden");
  }

  function wireEvents() {
    el("btnAiToggleSidebar")?.addEventListener("click", () => {
      aiState.sidebarCollapsed = !aiState.sidebarCollapsed;
      renderSidebarState();
    });

    el("btnAiNewChat")?.addEventListener("click", async () => {
      if (aiState.temporaryChat) {
        aiState.tempThread = { id: "temp_thread", title: "Temporary Chat", messages: [] };
        renderSidebarState();
      } else {
        await manageThread("new");
      }
    });

    let searchTimer = null;
    el("aiSearchInput")?.addEventListener("input", (e) => {
      aiState.searchQuery = String(e.target.value || "");
      clearTimeout(searchTimer);
      if (!aiState.searchQuery.trim()) {
        aiState.searchResults = null;
        renderSidebarState();
        return;
      }
      searchTimer = setTimeout(async () => {
        const sid = getActiveSessionId();
        if (!sid) return;
        const res = await apiJson(`/api/ai/sessions/${encodeURIComponent(sid)}/search?q=${encodeURIComponent(aiState.searchQuery.trim())}`);
        aiState.searchResults = res.results || [];
        renderSidebarState();
      }, 120);
    });

    el("btnAiTempToggle")?.addEventListener("click", () => {
      setTemporaryChat(!aiState.temporaryChat);
    });

    el("btnAiAttachMenu")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      el("aiPlusPopover")?.classList.toggle("hidden");
    });

    el("btnAiAddFileItem")?.addEventListener("click", () => {
      el("aiPlusPopover")?.classList.add("hidden");
      el("aiFileInput")?.click();
    });

    el("btnAiOpenMentionItem")?.addEventListener("click", () => {
      el("aiPlusPopover")?.classList.add("hidden");
      openMentionPicker("");
    });

    el("btnAiGenImageItem")?.addEventListener("click", () => {
      el("aiPlusPopover")?.classList.add("hidden");
      const inp = el("aiComposerInput");
      if (inp) {
        if (!inp.value.startsWith("/imagine ")) inp.value = `/imagine ${inp.value}`;
        inp.focus();
      }
    });

    el("btnAiMentionBtn")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const picker = el("aiMentionPicker");
      if (picker && !picker.classList.contains("hidden")) {
        picker.classList.add("hidden");
      } else {
        openMentionPicker("");
      }
    });

    el("aiFileInput")?.addEventListener("change", (ev) => {
      handleLocalFilesSelected(ev.target.files);
      ev.target.value = "";
    });

    el("aiComposerInput")?.addEventListener("input", (ev) => {
      const val = String(ev.target.value || "");
      const m = val.match(/@([^\s@]*)$/);
      if (m) {
        openMentionPicker(m[1]);
      } else {
        el("aiMentionPicker")?.classList.add("hidden");
      }
    });

    el("aiComposerInput")?.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" && !ev.shiftKey) {
        ev.preventDefault();
        void sendChatMessage();
      }
    });

    el("btnAiSend")?.addEventListener("click", () => {
      void sendChatMessage();
    });

    el("btnAiMic")?.addEventListener("click", () => {
      startDictationToggle();
    });

    el("btnAiStartVoice")?.addEventListener("click", () => {
      void openVoiceOverlay();
    });

    el("btnAiVoiceStop")?.addEventListener("click", () => {
      closeVoiceOverlay();
    });

    el("btnAiVoiceSendText")?.addEventListener("click", () => {
      const vi = el("aiVoiceTextInput");
      if (vi && vi.value.trim()) {
        const val = vi.value.trim();
        vi.value = "";
        void handleVoiceTurn(val);
      }
    });

    el("btnAiModelsSettings")?.addEventListener("click", async () => {
      await refreshSlotsInfo();
      el("aiModelsModal")?.classList.remove("hidden");
    });

    el("btnCloseAiModelsModal")?.addEventListener("click", () => {
      el("aiModelsModal")?.classList.add("hidden");
    });

    el("btnRefreshAiSlots")?.addEventListener("click", async () => {
      await refreshSlotsInfo();
    });

    el("btnCloseAiImagePreview")?.addEventListener("click", () => {
      el("aiImagePreviewModal")?.classList.add("hidden");
    });

    el("btnAiUseAsImageRef")?.addEventListener("click", () => {
      void usePreviewImageAsReference();
    });

    document.addEventListener("click", (ev) => {
      const pop = el("aiPlusPopover");
      if (pop && !pop.contains(ev.target) && ev.target !== el("btnAiAttachMenu")) {
        pop.classList.add("hidden");
      }
      const mp = el("aiMentionPicker");
      if (mp && !mp.contains(ev.target) && ev.target !== el("btnAiMentionBtn") && ev.target !== el("aiComposerInput")) {
        mp.classList.add("hidden");
      }
    });
  }

  window.SongwriterAiWorkspace = {
    onSessionChanged: (sessionId, entry = null) => {
      aiState.sessionId = sessionId;
      aiState.sessionEntry = entry;
      aiState.activeThreadId = null;
      aiState.searchQuery = "";
      aiState.searchResults = null;
      if (el("aiSearchInput")) el("aiSearchInput").value = "";
      setTemporaryChat(false);
      void refreshWorkspace();
    },
    onTabActivated: () => {
      void refreshWorkspace();
    },
    getLiveSessionAssets,
    openMentionPicker,
  };

  document.addEventListener("DOMContentLoaded", () => {
    wireEvents();
    void refreshWorkspace();
  });
})();
