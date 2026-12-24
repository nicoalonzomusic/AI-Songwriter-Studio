/* Model-Agnostic, Session-Isolated AI Workspace Controller (Windows App) */
(() => {
  "use strict";

  const DEFAULT_VOICE_SETTINGS = {
    voiceId: "chatterbox_default",
    enginePreference: "auto",
    speed: 1.25,
    expressiveness: 0.8,
    paralinguisticRate: 45,
    customParalinguisticCues: [],
    deletedParalinguisticCues: [],
    volume: 1.0,
    personalityPreset: "natural",
    personalityTitle: "Natural",
    personalityInstructions:
      "Respond naturally, warmly, and clearly like a knowledgeable studio collaborator.",
    customPersonalities: [],
    dictationRefinement: true,
    autoSpeakReplies: true,
    saveVoiceAudioFiles: false,
    cpuThreads: 6,
  };

  const VOICE_PERSONALITY_PRESETS = [
    {
      id: "natural",
      label: "Natural",
      instructions: "Respond naturally, warmly, and clearly like a knowledgeable studio collaborator.",
    },
    {
      id: "concise_studio",
      label: "Concise",
      instructions: "Keep answers crisp, direct, and tightly focused with minimal fluff.",
    },
    {
      id: "encouraging_co_writer",
      label: "Co-Writer",
      instructions: "Keep an encouraging, creative songwriting partner tone focused on hooks and emotion.",
    },
    {
      id: "direct_engineer",
      label: "Engineer",
      instructions: "Speak like an experienced mixing engineer: actionable, technical, and precise.",
    },
    {
      id: "custom",
      label: "Custom",
      instructions: "",
    },
  ];

  const PARALINGUISTIC_TAGS = [
    "[laugh]", "[chuckle]", "[giggle]", "[snicker]", "[sigh]", "[heavy sigh]",
    "[exhale]", "[inhale]", "[gasp]", "[sharp gasp]", "[hmm]", "[uh-huh]",
    "[mhm]", "[clear throat]", "[cough]", "[sniff]", "[snort]", "[yawn]",
    "[groan]", "[scoff]", "[whisper]", "[pause]", "[long pause]", "[shush]",
    "[smack]", "[tsks]", "[hum]", "[pant]", "[sob]", "[whoa]", "[cheer]", "[phew]",
    "[intimate]", "[flirty]", "[tease]", "[breathy]", "[naughty]", "[sweet]",
    "[gentle]", "[happy]", "[optimistic]", "[playful]", "[silly]", "[roasting]",
    "[sarcastic]", "[angry]", "[heroic voice]", "[villain grin]", "[narrator tone]",
    "[news anchor]", "[fantasy bard]",
  ];

  const FALLBACK_KOKORO_VOICES = [
    { id: "af_heart", name: "Heart (US Female)", styleTag: "warm & expressive" },
    { id: "af_bella", name: "Bella (US Female)", styleTag: "clear & bright" },
    { id: "af_nicole", name: "Nicole (US Female)", styleTag: "soft & intimate" },
    { id: "af_sarah", name: "Sarah (US Female)", styleTag: "steady studio narrator" },
    { id: "af_sky", name: "Sky (US Female)", styleTag: "airy & modern" },
    { id: "am_adam", name: "Adam (US Male)", styleTag: "deep conversational" },
    { id: "am_michael", name: "Michael (US Male)", styleTag: "resonant narrator" },
    { id: "am_echo", name: "Echo (US Male)", styleTag: "crisp & articulate" },
    { id: "bf_emma", name: "Emma (UK Female)", styleTag: "refined British" },
    { id: "bf_isabella", name: "Isabella (UK Female)", styleTag: "smooth British" },
    { id: "bm_george", name: "George (UK Male)", styleTag: "classic British" },
  ];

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

    // Grok Behavior Voice + Chatterbox-Turbo (350M) / Kokoro 82M state
    voiceState: null,
    voiceSettings: { ...DEFAULT_VOICE_SETTINGS },
    speakingActive: false,
    speakingMsgId: null,
    speechToken: 0,
    speechAbortCtrl: null,
    speechQueueEl: null,
    settingsTab: "voice",
    createVoiceOpen: false,
    creatingVoice: false,
    recVoiceCtx: null,
    recVoiceStream: null,
    recVoiceProc: null,
    recVoiceChunks: [],
    recVoiceSampleRate: 24000,
    recVoiceTimerId: 0,
    recVoiceStartTs: 0,
    recVoiceActive: false,
    capturedWavBlob: null,
    capturedWavFilename: "reference.wav",
    capturedWavUrl: "",
    capturedSourceType: "recorded",
    renamingVoiceId: null,
    confirmDeleteVoiceId: null,
    replacingVoiceId: null,
    sessionDisabledCues: [],
    showAllCues: false,
    customPersonalityOpen: false,
    customCueOpen: false,
    deletePersonalityId: null,
    deleteCueKey: null,
  };

  let voiceSettingsSaveTimer = null;

  function normCueKey(raw) {
    return String(raw || "").trim().replace(/^\[+|\]+$/g, "").replace(/\s+/g, " ").toLowerCase();
  }

  function wireLongPressAndClick(btnEl, { onClick, onLongPress }) {
    let holdTimer = 0;
    let longPressed = false;
    btnEl.addEventListener("pointerdown", () => {
      longPressed = false;
      clearTimeout(holdTimer);
      holdTimer = setTimeout(() => {
        longPressed = true;
        onLongPress();
      }, 620);
    });
    const cancelTimer = () => clearTimeout(holdTimer);
    btnEl.addEventListener("pointerup", cancelTimer);
    btnEl.addEventListener("pointerleave", cancelTimer);
    btnEl.addEventListener("pointercancel", cancelTimer);
    btnEl.addEventListener("click", (ev) => {
      if (longPressed) {
        longPressed = false;
        ev.preventDefault();
        ev.stopPropagation();
        return;
      }
      onClick(ev);
    });
  }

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

  function resizeComposerInput() {
    const inp = el("aiComposerInput");
    if (!inp) return;
    inp.style.height = "auto";
    inp.style.height = `${Math.max(24, inp.scrollHeight)}px`;
    inp.style.overflowY = "hidden";
  }

  function refineDictatedTextClient(text) {
    let cleaned = String(text || "").trim();
    if (!cleaned) return "";
    cleaned = cleaned
      .replace(/\b(um+|uh+|er+|ah+)\b[\s,]*/gi, " ")
      .replace(/\b(you know|sort of|kind of)\s*,\s*/gi, " ")
      .replace(/\b(v s t 3|vst three|vst3)\b/gi, "VST3")
      .replace(/\b(b p m|bpm)\b/gi, "BPM")
      .replace(/\b(e q|eq)\b/gi, "EQ")
      .replace(/\b(d a w|daw)\b/gi, "DAW")
      .replace(/\s+([,.!?;:])/g, "$1")
      .replace(/\s+/g, " ")
      .trim();
    if (cleaned && /^[a-z]/.test(cleaned)) {
      cleaned = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
    }
    if (cleaned && !/[.!?]$/.test(cleaned)) {
      cleaned += ".";
    }
    return cleaned;
  }

  function splitSpeechSentences(text, maxChars = 240) {
    const cleaned = String(text || "")
      .replace(/```studio-actions[\s\S]*?```/gi, "")
      .replace(/```[\s\S]*?```/g, " code snippet omitted. ")
      .replace(/[*_~>#`]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!cleaned) return [];
    const rawParts = cleaned.split(/(?<=[.!?])\s+|\n+/);
    const out = [];
    for (const part of rawParts) {
      const s = part.trim();
      if (!s) continue;
      if (s.length <= maxChars) {
        out.push(s);
        continue;
      }
      const clauses = s.split(/(?<=[,;:])\s+/);
      let buf = "";
      for (const c of clauses) {
        if (buf && buf.length + c.length + 1 > maxChars) {
          out.push(buf.trim());
          buf = c;
        } else {
          buf = `${buf} ${c}`.trim();
        }
      }
      if (buf) out.push(buf.trim());
    }
    return out;
  }

  function encodeFloat32ChunksToWavBlob(chunks, sampleRate) {
    let totalSamples = 0;
    for (const c of chunks) totalSamples += c.length;
    const dataBytes = totalSamples * 2;
    const buffer = new ArrayBuffer(44 + dataBytes);
    const view = new DataView(buffer);
    const writeStr = (off, str) => {
      for (let i = 0; i < str.length; i += 1) view.setUint8(off + i, str.charCodeAt(i));
    };
    writeStr(0, "RIFF");
    view.setUint32(4, 36 + dataBytes, true);
    writeStr(8, "WAVE");
    writeStr(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, "data");
    view.setUint32(40, dataBytes, true);
    let offset = 44;
    for (const chunk of chunks) {
      for (let i = 0; i < chunk.length; i += 1) {
        const clamped = Math.max(-1, Math.min(1, chunk[i]));
        view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
        offset += 2;
      }
    }
    return new Blob([buffer], { type: "audio/wav" });
  }

  async function blobToBase64(blob) {
    const arr = await blob.arrayBuffer();
    const bytes = new Uint8Array(arr);
    let bin = "";
    const step = 0x8000;
    for (let i = 0; i < bytes.length; i += step) {
      bin += String.fromCharCode(...bytes.subarray(i, i + step));
    }
    return btoa(bin);
  }

  function showVoiceBanner(msg, isError = false) {
    const box = el("aiVoiceFeedbackBanner");
    if (!box) return;
    if (!msg) {
      box.classList.add("hidden");
      box.textContent = "";
      box.classList.remove("error");
      return;
    }
    box.textContent = msg;
    box.classList.toggle("error", Boolean(isError));
    box.classList.remove("hidden");
  }

  function updateSpeakingButtonsUi() {
    const active = Boolean(aiState.speakingActive);
    el("btnAiStopSpeaking")?.classList.toggle("hidden", !active);
    el("btnAiVoiceStopModal")?.classList.toggle("hidden", !active);
    renderActiveMessages();
  }

  async function stopAllSpeech(notifyBackend = true) {
    aiState.speechToken += 1;
    aiState.speakingActive = false;
    aiState.speakingMsgId = null;

    if (aiState.speechAbortCtrl) {
      try { aiState.speechAbortCtrl.abort(); } catch {}
      aiState.speechAbortCtrl = null;
    }
    if (aiState.speechQueueEl) {
      try {
        aiState.speechQueueEl.pause();
        aiState.speechQueueEl.src = "";
      } catch {}
      aiState.speechQueueEl = null;
    }
    if (aiState.voiceAudioEl) {
      try {
        aiState.voiceAudioEl.pause();
        aiState.voiceAudioEl.src = "";
      } catch {}
      aiState.voiceAudioEl = null;
    }
    updateSpeakingButtonsUi();
    if (notifyBackend) {
      try {
        await fetch("/api/voice/stop", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        });
      } catch {}
    }
  }

  async function speakStreaming(text, opts = {}) {
    await stopAllSpeech(true);
    const token = aiState.speechToken;
    const sentences = splitSpeechSentences(text);
    if (sentences.length === 0) return;

    const customList = aiState.voiceState?.customVoices || [];
    const targetVoiceId = opts.voiceId || aiState.voiceSettings.voiceId;
    const matchedCustom = customList.find((v) => v.id === targetVoiceId);
    const effective = {
      ...aiState.voiceSettings,
      voiceId: targetVoiceId,
      speed: matchedCustom ? matchedCustom.speed : aiState.voiceSettings.speed,
      expressiveness: matchedCustom ? matchedCustom.expressiveness : aiState.voiceSettings.expressiveness,
      volume: matchedCustom ? matchedCustom.volume : aiState.voiceSettings.volume,
    };

    aiState.speakingActive = true;
    aiState.speakingMsgId = opts.msgId || null;
    updateSpeakingButtonsUi();

    const synthesizeSentence = async (sentence) => {
      if (token !== aiState.speechToken) return { ok: false };
      const ctrl = new AbortController();
      aiState.speechAbortCtrl = ctrl;
      try {
        const resp = await fetch("/api/voice/synthesize", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: ctrl.signal,
          body: JSON.stringify({
            text: sentence,
            voiceId: effective.voiceId,
            enginePreference: effective.enginePreference,
            speed: effective.speed,
            expressiveness: effective.expressiveness,
            paralinguisticRate: opts.isPreview ? 0 : (effective.paralinguisticRate ?? 45),
            customParalinguisticCues: effective.customParalinguisticCues || [],
            disabledParalinguisticCues: aiState.sessionDisabledCues || [],
            deletedParalinguisticCues: effective.deletedParalinguisticCues || [],
            isPreview: Boolean(opts.isPreview),
            volume: effective.volume,
            cpuThreads: effective.cpuThreads,
            ...(getActiveSessionId() ? { sessionId: getActiveSessionId() } : {}),
          }),
        });
        const data = await resp.json().catch(() => ({}));
        if (data?.ok && data?.audioBase64) {
          return {
            ok: true,
            audioBase64: data.audioBase64,
            mimeType: data.mimeType || "audio/wav",
            engine: data.metrics?.engine || effective.enginePreference,
          };
        }
        return { ok: false, error: data?.error };
      } catch {
        return { ok: false };
      }
    };

    try {
      let nextPromise = synthesizeSentence(sentences[0]);
      for (let i = 0; i < sentences.length; i += 1) {
        if (token !== aiState.speechToken) break;
        const result = await nextPromise;
        if (token !== aiState.speechToken) break;

        if (i + 1 < sentences.length) {
          nextPromise = synthesizeSentence(sentences[i + 1]);
        } else {
          nextPromise = null;
        }

        if (opts.onSentence) {
          opts.onSentence(i, sentences.length, result?.engine || "local");
        }

        if (result?.ok && result.audioBase64) {
          await new Promise((resolve) => {
            if (token !== aiState.speechToken) {
              resolve();
              return;
            }
            const audio = new Audio(`data:${result.mimeType || "audio/wav"};base64,${result.audioBase64}`);
            aiState.speechQueueEl = audio;
            aiState.voiceAudioEl = audio;
            audio.onended = resolve;
            audio.onerror = resolve;
            audio.play().catch(resolve);
          });
        } else {
          const msg =
            result?.error ||
            `Voice ${effective.voiceId} failed to synthesize. The application has not substituted another speaker.`;
          if (opts.onError) opts.onError(msg);
          else showVoiceNotice(msg, true);
          break;
        }
      }
    } finally {
      if (token === aiState.speechToken) {
        aiState.speakingActive = false;
        aiState.speakingMsgId = null;
        aiState.speechQueueEl = null;
        aiState.speechAbortCtrl = null;
        updateSpeakingButtonsUi();
      }
    }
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
    const isTemp = Boolean(aiState.temporaryChat);
    if (tempBtn) {
      const tipText = isTemp ? "Turn off temporary chat" : "Temporary chat";
      tempBtn.classList.toggle("active", isTemp);
      tempBtn.setAttribute("aria-pressed", isTemp ? "true" : "false");
      tempBtn.setAttribute("aria-label", tipText);
      tempBtn.setAttribute("title", tipText);
      tempBtn.setAttribute("data-temp-chat-state", isTemp ? "on" : "off");
      tempBtn.querySelector(".ai-temp-icon-off")?.classList.toggle("hidden", isTemp);
      tempBtn.querySelector(".ai-temp-icon-on")?.classList.toggle("hidden", !isTemp);
    }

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
        ? "AI Workspace"
        : thr?.title || "AI Workspace";
    }

    const msgs = thr && Array.isArray(thr.messages) ? thr.messages : [];
    box.innerHTML = "";
    if (msgs.length === 0) {
      const empty = document.createElement("div");
      empty.className = "ai-welcome-empty";
      if (aiState.temporaryChat) {
        empty.innerHTML = `
          <h2 class="ai-welcome-title">Temporary chat</h2>
          <p class="ai-welcome-sub">This chat won't appear in history, Recents, or Library. Messages exist only in RAM until you turn it off.</p>
        `;
      } else {
        const sessLabel = aiState.sessionEntry?.isUnsaved
          ? "Untitled (Unsaved)"
          : aiState.sessionEntry?.sessionName || "Active Session";
        empty.innerHTML = `
          <h2 class="ai-welcome-title">What are we building in ${escHtml(sessLabel)}?</h2>
          <p class="ai-welcome-sub">Session-isolated AI workspace. Mention any @Lyrics sheet, @DAW track, @BPM & Key, or @Reference directly below.</p>
        `;
      }
      box.appendChild(empty);
      return;
    }

    msgs.forEach((m, idx) => {
      const msgKey = m.id || `msg_${idx}`;
      const isUser = m.role === "user";
      const avatarRole = isUser ? "user" : "ai";
      const item = document.createElement("div");
      item.className = `ai-msg-row ai-msg-${avatarRole === "user" ? "user" : "assistant"}`;

      const avApi = window.SongwriterCompanionAvatars;
      const avBtn = document.createElement("button");
      avBtn.type = "button";
      avBtn.className = "ai-msg-avatar";
      avBtn.setAttribute("data-ai-ws-avatar-role", avatarRole);
      avBtn.title = isUser ? "Profile picture" : "AI profile picture & color";
      if (avApi) {
        avBtn.style.cssText = avApi.getAvatarStyle(avatarRole);
        avBtn.innerHTML = avApi.getAvatarHtml(avatarRole);
      } else {
        avBtn.style.cssText = isUser
          ? "background:rgba(63,63,70,0.9);border:1px solid rgba(161,161,170,0.4);color:#e4e4e7;"
          : "background:#e4e4e7;color:#09090b;";
        avBtn.textContent = isUser ? "U" : "AI";
      }
      avBtn.addEventListener("click", () => {
        window.SongwriterCompanionAvatars?.openEditor(avatarRole);
      });
      item.appendChild(avBtn);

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

      if (m.role === "assistant" && (m.model || m.content)) {
        const footer = document.createElement("div");
        footer.className = "ai-msg-footer";

        if (m.model) {
          const meta = document.createElement("span");
          meta.className = "ai-msg-meta mono";
          meta.textContent = m.model;
          footer.appendChild(meta);
        }

        if (m.content) {
          const isThisSpeaking = aiState.speakingActive && aiState.speakingMsgId === msgKey;
          const spkBtn = document.createElement("button");
          spkBtn.type = "button";
          spkBtn.className = `ai-msg-speak-btn${isThisSpeaking ? " active" : ""}`;
          spkBtn.textContent = isThisSpeaking ? "Stop" : "Speak";
          spkBtn.title = isThisSpeaking ? "Stop speaking" : "Speak reply aloud";
          spkBtn.addEventListener("click", () => {
            if (isThisSpeaking) {
              void stopAllSpeech(true);
            } else {
              void speakStreaming(m.content || "", { msgId: msgKey });
            }
          });
          footer.appendChild(spkBtn);
        }
        bubble.appendChild(footer);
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
            resizeComposerInput();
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
    aiState.tempThread = { id: "temp_thread", title: "Temporary Chat", messages: [] };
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

  async function refreshVoiceState() {
    try {
      const sid = getActiveSessionId();
      const qs = sid ? `?sessionId=${encodeURIComponent(sid)}` : "";
      const data = await apiJson(`/api/voice/state${qs}`);
      aiState.voiceState = data;
      if (data.settings && typeof data.settings === "object") {
        aiState.voiceSettings = { ...DEFAULT_VOICE_SETTINGS, ...data.settings };
      }
      renderVoiceSettingsPanel();
    } catch {}
  }

  function scheduleSaveVoiceSettings(patch) {
    aiState.voiceSettings = { ...aiState.voiceSettings, ...patch };
    renderVoiceSettingsPanel();
    clearTimeout(voiceSettingsSaveTimer);
    voiceSettingsSaveTimer = setTimeout(async () => {
      try {
        const sid = getActiveSessionId();
        const res = await apiJson("/api/voice/settings", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...aiState.voiceSettings, ...(sid ? { sessionId: sid } : {}) }),
        });
        aiState.voiceState = res;
        if (res.settings) {
          aiState.voiceSettings = { ...DEFAULT_VOICE_SETTINGS, ...res.settings };
        }
      } catch {}
    }, 120);
  }

  function switchSettingsTab(tabName) {
    aiState.settingsTab = tabName === "models" ? "models" : "voice";
    const isVoice = aiState.settingsTab === "voice";
    el("btnAiTabVoice")?.classList.toggle("active", isVoice);
    el("btnAiTabModels")?.classList.toggle("active", !isVoice);
    el("btnAiTabVoice")?.setAttribute("aria-selected", isVoice ? "true" : "false");
    el("btnAiTabModels")?.setAttribute("aria-selected", !isVoice ? "true" : "false");
    el("aiVoiceSettingsPanel")?.classList.toggle("hidden", !isVoice);
    el("aiModelsSettingsPanel")?.classList.toggle("hidden", isVoice);
  }

  function renderVoiceSettingsPanel() {
    const state = aiState.voiceState || {};
    const cfg = aiState.voiceSettings;
    const customVoices = Array.isArray(state.customVoices) ? state.customVoices : [];
    const cbVoices = Array.isArray(state.chatterboxVoices) && state.chatterboxVoices.length
      ? state.chatterboxVoices
      : [{ id: "chatterbox_default", name: "Turbo Studio Voice (Chatterbox-Turbo 350M)" }];
    const kokoroVoices = Array.isArray(state.kokoroVoices) && state.kokoroVoices.length
      ? state.kokoroVoices
      : FALLBACK_KOKORO_VOICES;

    const sel = el("selectVoiceProfile");
    if (sel) {
      sel.innerHTML = "";
      if (customVoices.length > 0) {
        const ogC = document.createElement("optgroup");
        ogC.label = `Custom Cloned Voices (${customVoices.length})`;
        customVoices.forEach((cv) => {
          const opt = document.createElement("option");
          opt.value = cv.id;
          const dur = cv.validation?.durationSec ? `${cv.validation.durationSec.toFixed(1)}s` : "?";
          const sc = cv.scope === "session" ? "Session" : "Global";
          opt.textContent = `${cv.name} — Custom [${sc}] (${dur}, ${cv.validation?.qualityTier || "ready"})`;
          if (cv.id === cfg.voiceId) opt.selected = true;
          ogC.appendChild(opt);
        });
        sel.appendChild(ogC);
      }

      const ogCb = document.createElement("optgroup");
      ogCb.label = "Chatterbox-Turbo (350M) Built-in (Primary Local Engine)";
      cbVoices.forEach((bv) => {
        const opt = document.createElement("option");
        opt.value = bv.id;
        opt.textContent = bv.name;
        if (bv.id === cfg.voiceId) opt.selected = true;
        ogCb.appendChild(opt);
      });
      sel.appendChild(ogCb);

      const ogKok = document.createElement("optgroup");
      ogKok.label = `Kokoro 82M Built-in Collection (${kokoroVoices.length} Voices)`;
      kokoroVoices.forEach((kv) => {
        const opt = document.createElement("option");
        opt.value = kv.id;
        opt.textContent = `${kv.name} — ${kv.id}${kv.styleTag ? ` (${kv.styleTag})` : ""}`;
        if (kv.id === cfg.voiceId) opt.selected = true;
        ogKok.appendChild(opt);
      });
      sel.appendChild(ogKok);
    }

    const rSpeed = el("rangeVoiceSpeed");
    if (rSpeed) rSpeed.value = String(cfg.speed ?? 1.25);
    if (el("valVoiceSpeed")) el("valVoiceSpeed").textContent = `${Number(cfg.speed ?? 1.25).toFixed(2)}x`;
    const isKokoro = kokoroVoices.some((v) => v.id === cfg.voiceId) ||
      cfg.enginePreference === "kokoro_q8" ||
      cfg.enginePreference === "kokoro_fp32";
    if (el("voiceSpeedEngineNote")) {
      el("voiceSpeedEngineNote").textContent = isKokoro
        ? "Applied natively via Kokoro ONNX inference speed tensor."
        : "Applied via pitch-preserving time-scale DSP on Chatterbox-Turbo (350M) output.";
    }
    const chipWrap = el("turboPreviewTagChips");
    if (chipWrap) {
      chipWrap.innerHTML = "";
      if (!isKokoro) {
        ["[laugh]", "[sigh]", "[cough]", "[chuckle]", "[gasp]", "[clear throat]", "[groan]", "[sniff]", "[shush]"].forEach((tag) => {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "ai-voice-tag-btn";
          btn.textContent = tag;
          btn.addEventListener("click", () => {
            const inp = el("inputVoicePreviewText");
            if (inp) inp.value = `${inp.value.trim()} ${tag}`.trim();
          });
          chipWrap.appendChild(btn);
        });
      }
    }

    const presetsWrap = el("voicePersonalityPresets");
    if (presetsWrap) {
      presetsWrap.innerHTML = "";
      VOICE_PERSONALITY_PRESETS.filter((p) => p.id !== "custom").forEach((p) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `ai-voice-preset-btn${cfg.personalityPreset === p.id ? " active" : ""}`;
        btn.textContent = p.label;
        btn.addEventListener("click", () => {
          aiState.deletePersonalityId = null;
          aiState.customPersonalityOpen = false;
          scheduleSaveVoiceSettings({
            personalityPreset: p.id,
            personalityTitle: p.label,
            personalityInstructions: p.instructions,
          });
        });
        presetsWrap.appendChild(btn);
      });

      const customPersonalities = Array.isArray(cfg.customPersonalities) ? cfg.customPersonalities : [];
      customPersonalities.forEach((cp) => {
        const wrap = document.createElement("span");
        wrap.className = "ai-voice-badge-wrap";
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `ai-voice-preset-btn${cfg.personalityPreset === cp.id ? " active" : ""}`;
        btn.textContent = cp.title;
        wireLongPressAndClick(btn, {
          onClick: () => {
            aiState.deletePersonalityId = null;
            aiState.customPersonalityOpen = false;
            scheduleSaveVoiceSettings({
              personalityPreset: cp.id,
              personalityTitle: cp.title,
              personalityInstructions: cp.instructions || "",
            });
          },
          onLongPress: () => {
            aiState.deletePersonalityId = cp.id;
            renderVoiceSettingsPanel();
          },
        });
        wrap.appendChild(btn);

        if (aiState.deletePersonalityId === cp.id) {
          const delBtn = document.createElement("button");
          delBtn.type = "button";
          delBtn.className = "ai-voice-del-x";
          delBtn.textContent = "×";
          delBtn.setAttribute("aria-label", `Delete personality ${cp.title}`);
          delBtn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            const nextList = customPersonalities.filter((x) => x.id !== cp.id);
            aiState.deletePersonalityId = null;
            if (cfg.personalityPreset === cp.id) {
              const fb = VOICE_PERSONALITY_PRESETS[0];
              scheduleSaveVoiceSettings({
                customPersonalities: nextList,
                personalityPreset: fb.id,
                personalityTitle: fb.label,
                personalityInstructions: fb.instructions,
              });
            } else {
              scheduleSaveVoiceSettings({ customPersonalities: nextList });
            }
          });
          wrap.appendChild(delBtn);
        }
        presetsWrap.appendChild(wrap);
      });

      const customToggleBtn = document.createElement("button");
      customToggleBtn.type = "button";
      customToggleBtn.className = `ai-voice-preset-btn${aiState.customPersonalityOpen ? " active" : ""}`;
      customToggleBtn.textContent = "+ Custom";
      customToggleBtn.addEventListener("click", () => {
        aiState.deletePersonalityId = null;
        aiState.customPersonalityOpen = !aiState.customPersonalityOpen;
        renderVoiceSettingsPanel();
      });
      presetsWrap.appendChild(customToggleBtn);
    }

    el("voicePersonalityCreator")?.classList.toggle("hidden", !aiState.customPersonalityOpen);
    el("voiceCustomCueCreator")?.classList.toggle("hidden", !aiState.customCueOpen);
    const cueTopBtn = el("btnToggleCustomCueCreator");
    if (cueTopBtn) {
      cueTopBtn.className = `btn btn-compact ${aiState.customCueOpen ? "btn-primary" : "btn-secondary"}`;
    }

    const persInput = el("inputVoicePersonality");
    if (persInput && document.activeElement !== persInput) {
      persInput.value = cfg.personalityInstructions || "";
    }

    const chkRefine = el("chkDictationRefinement");
    if (chkRefine) chkRefine.checked = cfg.dictationRefinement !== false;

    const rExpr = el("rangeVoiceExpressiveness");
    if (rExpr) rExpr.value = String(cfg.expressiveness ?? 0.8);
    if (el("valVoiceExpressiveness")) {
      el("valVoiceExpressiveness").textContent = Number(cfg.expressiveness ?? 0.8).toFixed(2);
    }

    const rVol = el("rangeVoiceVolume");
    if (rVol) rVol.value = String(cfg.volume ?? 1.0);
    if (el("valVoiceVolume")) {
      el("valVoiceVolume").textContent = `${Math.round(Number(cfg.volume ?? 1.0) * 100)}%`;
    }

    const chkAuto = el("chkAutoSpeakReplies");
    if (chkAuto) chkAuto.checked = cfg.autoSpeakReplies !== undefined ? Boolean(cfg.autoSpeakReplies) : true;
    const chkSaveAudio = el("chkSaveVoiceAudioFiles");
    if (chkSaveAudio) chkSaveAudio.checked = Boolean(cfg.saveVoiceAudioFiles);

    const rPara = el("rangeParalinguisticRate");
    const paraRate = Math.max(0, Math.min(100, Math.round(Number(cfg.paralinguisticRate ?? 45))));
    if (rPara) rPara.value = String(paraRate);
    if (el("valParalinguisticRate")) {
      el("valParalinguisticRate").textContent = paraRate === 0 ? "0% (Off)" : `${paraRate}%`;
    }

    const deletedSet = new Set((cfg.deletedParalinguisticCues || []).map(normCueKey));
    const disabledSet = new Set((aiState.sessionDisabledCues || []).map(normCueKey));

    const customList = el("customParalinguisticList");
    if (customList) customList.innerHTML = "";

    const customItems = (Array.isArray(cfg.customParalinguisticCues) ? cfg.customParalinguisticCues : [])
      .filter((cc) => !deletedSet.has(normCueKey(cc.tag)))
      .map((cc) => ({ key: normCueKey(cc.tag), tag: cc.tag, isCustom: true }));
    const builtinItems = PARALINGUISTIC_TAGS
      .filter((t) => !deletedSet.has(normCueKey(t)) && !customItems.some((c) => c.key === normCueKey(t)))
      .map((t) => ({ key: normCueKey(t), tag: t, isCustom: false }));
    const allCueItems = [...customItems, ...builtinItems];
    const visibleCueItems = aiState.showAllCues ? allCueItems : allCueItems.slice(0, 18);
    const hiddenCueCount = Math.max(0, allCueItems.length - visibleCueItems.length);

    const tagsWrap = el("voiceParalinguisticTags");
    if (tagsWrap) {
      tagsWrap.innerHTML = "";
      visibleCueItems.forEach((item) => {
        const isDisabled = disabledSet.has(item.key);
        const wrap = document.createElement("span");
        wrap.className = "ai-voice-badge-wrap";

        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `ai-voice-tag-btn${isDisabled ? " is-disabled" : item.isCustom ? " is-custom-active" : ""}`;
        btn.textContent = item.tag;
        btn.setAttribute("aria-pressed", isDisabled ? "false" : "true");
        wireLongPressAndClick(btn, {
          onClick: () => {
            aiState.deleteCueKey = null;
            if (disabledSet.has(item.key)) {
              aiState.sessionDisabledCues = aiState.sessionDisabledCues.filter((k) => k !== item.key);
            } else {
              aiState.sessionDisabledCues = [...aiState.sessionDisabledCues, item.key];
            }
            renderVoiceSettingsPanel();
          },
          onLongPress: () => {
            aiState.deleteCueKey = item.key;
            renderVoiceSettingsPanel();
          },
        });
        wrap.appendChild(btn);

        if (aiState.deleteCueKey === item.key) {
          const xBtn = document.createElement("button");
          xBtn.type = "button";
          xBtn.className = "ai-voice-del-x";
          xBtn.textContent = "×";
          xBtn.setAttribute("aria-label", `Delete cue ${item.tag}`);
          xBtn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            aiState.deleteCueKey = null;
            if (item.isCustom) {
              const nextCustom = (cfg.customParalinguisticCues || []).filter(
                (c) => normCueKey(c.tag) !== item.key
              );
              scheduleSaveVoiceSettings({ customParalinguisticCues: nextCustom });
            } else {
              const nextDel = Array.from(new Set([...(cfg.deletedParalinguisticCues || []), item.key]));
              scheduleSaveVoiceSettings({ deletedParalinguisticCues: nextDel });
            }
          });
          wrap.appendChild(xBtn);
        }
        tagsWrap.appendChild(wrap);
      });

      if (hiddenCueCount > 0) {
        const moreBtn = document.createElement("button");
        moreBtn.type = "button";
        moreBtn.className = "ai-voice-tag-btn";
        moreBtn.textContent = `+${hiddenCueCount} more auto`;
        moreBtn.addEventListener("click", () => {
          aiState.showAllCues = true;
          renderVoiceSettingsPanel();
        });
        tagsWrap.appendChild(moreBtn);
      } else if (aiState.showAllCues && allCueItems.length > 18) {
        const lessBtn = document.createElement("button");
        lessBtn.type = "button";
        lessBtn.className = "ai-voice-tag-btn";
        lessBtn.textContent = "Show fewer";
        lessBtn.addEventListener("click", () => {
          aiState.showAllCues = false;
          renderVoiceSettingsPanel();
        });
        tagsWrap.appendChild(lessBtn);
      }
    }

    if (el("selectVoiceEnginePref")) el("selectVoiceEnginePref").value = cfg.enginePreference || "auto";
    if (el("selectVoiceCpuThreads")) el("selectVoiceCpuThreads").value = String(cfg.cpuThreads || 6);

    const mStat = state.modelStatus || {};
    const statusEl = el("voiceModelStatusText");
    if (statusEl) {
      const cbInfo = mStat.chatterboxTurbo || mStat.chatterbox_turbo || {};
      const cbTxt = cbInfo.installed || cbInfo.ready
        ? `Chatterbox-Turbo (350M) ready (${cbInfo.activeDevice || "auto VRAM guard"})`
        : "Chatterbox-Turbo (350M) missing/not staged";
      const kokTxt = mStat.kokoroOnnx?.installed || mStat.kokoro_onnx?.ready
        ? "Kokoro 82M ONNX ready"
        : "Kokoro 82M ONNX missing/not staged";
      statusEl.textContent = `Offline Speech ($0 API): ${cbTxt} • ${kokTxt}. Global voices: D:\\SongwriterAI\\voices\\`;
    }

    renderCustomVoicesLibrary(customVoices);
  }

  function renderCustomVoicesLibrary(customVoices) {
    const listEl = el("customVoicesLibraryList");
    if (!listEl) return;
    listEl.innerHTML = "";
    if (!customVoices || customVoices.length === 0) {
      listEl.innerHTML = `<div class="ai-empty-note">No custom cloned voices yet. Click "+ Create Voice" to record or import a WAV (>5s).</div>`;
      return;
    }

    customVoices.forEach((cv) => {
      const isSelected = aiState.voiceSettings.voiceId === cv.id;
      const card = document.createElement("div");
      card.className = `ai-custom-voice-card${isSelected ? " active" : ""}`;

      const top = document.createElement("div");
      top.className = "ai-custom-voice-top";

      const nameWrap = document.createElement("div");
      nameWrap.className = "ai-custom-voice-namewrap";
      if (aiState.renamingVoiceId === cv.id) {
        const inp = document.createElement("input");
        inp.type = "text";
        inp.className = "control";
        inp.value = cv.name;
        const commitRename = async () => {
          const clean = inp.value.trim();
          aiState.renamingVoiceId = null;
          if (clean && clean !== cv.name) {
            try {
              const res = await apiJson(`/api/voice/custom/${encodeURIComponent(cv.id)}`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ name: clean, ...(getActiveSessionId() ? { sessionId: getActiveSessionId() } : {}) }),
              });
              aiState.voiceState = res.state || aiState.voiceState;
              showVoiceBanner(`Renamed voice to "${clean}".`);
            } catch (err) {
              showVoiceBanner(err.message, true);
            }
          }
          renderVoiceSettingsPanel();
        };
        inp.addEventListener("keydown", (e) => {
          if (e.key === "Enter") { e.preventDefault(); void commitRename(); }
          if (e.key === "Escape") { aiState.renamingVoiceId = null; renderVoiceSettingsPanel(); }
        });
        inp.addEventListener("blur", () => void commitRename());
        nameWrap.appendChild(inp);
        setTimeout(() => { inp.focus(); inp.select(); }, 0);
      } else {
        const dur = cv.validation?.durationSec ? `${cv.validation.durationSec.toFixed(1)}s` : "?";
        const sc = cv.scope === "session" ? "Session" : "Global";
        nameWrap.innerHTML = `<strong>${escHtml(cv.name)}</strong> <span class="mono meta-text">[${sc}] ${dur} • ${escHtml(cv.validation?.qualityTier || "ready")}</span>`;
      }

      const acts = document.createElement("div");
      acts.className = "ai-custom-voice-actions";

      const btnUse = document.createElement("button");
      btnUse.type = "button";
      btnUse.className = `btn btn-compact ${isSelected ? "btn-primary" : "btn-secondary"}`;
      btnUse.textContent = isSelected ? "Active" : "Use";
      btnUse.addEventListener("click", () => scheduleSaveVoiceSettings({ voiceId: cv.id }));

      const btnPrev = document.createElement("button");
      btnPrev.type = "button";
      btnPrev.className = "btn btn-secondary btn-compact";
      btnPrev.textContent = "Preview";
      btnPrev.addEventListener("click", () => {
        const text = el("inputVoicePreviewText")?.value?.trim() || "Testing cloned voice quality.";
        void speakStreaming(text, { voiceId: cv.id, isPreview: true });
      });

      const btnRep = document.createElement("button");
      btnRep.type = "button";
      btnRep.className = "btn btn-secondary btn-compact";
      btnRep.textContent = "Replace Audio";
      btnRep.title = "Replace reference audio (WAV/MP3/FLAC/M4A; invalidates cached conds.pt)";
      btnRep.addEventListener("click", () => {
        aiState.replacingVoiceId = cv.id;
        el("inputReplaceVoiceWavFile")?.click();
      });

      const btnRen = document.createElement("button");
      btnRen.type = "button";
      btnRen.className = "btn btn-secondary btn-compact";
      btnRen.textContent = "Rename";
      btnRen.addEventListener("click", () => {
        aiState.renamingVoiceId = cv.id;
        renderVoiceSettingsPanel();
      });

      const btnDel = document.createElement("button");
      btnDel.type = "button";
      btnDel.className = `btn btn-compact ${aiState.confirmDeleteVoiceId === cv.id ? "ai-danger-btn" : "btn-secondary"}`;
      btnDel.textContent = aiState.confirmDeleteVoiceId === cv.id ? "Confirm" : "Delete";
      btnDel.addEventListener("click", async () => {
        if (aiState.confirmDeleteVoiceId !== cv.id) {
          aiState.confirmDeleteVoiceId = cv.id;
          renderVoiceSettingsPanel();
          return;
        }
        aiState.confirmDeleteVoiceId = null;
        try {
          const sid = getActiveSessionId();
          const qs = sid ? `?sessionId=${encodeURIComponent(sid)}` : "";
          const res = await apiJson(`/api/voice/custom/${encodeURIComponent(cv.id)}${qs}`, { method: "DELETE" });
          aiState.voiceState = res.state || aiState.voiceState;
          if (aiState.voiceSettings.voiceId === cv.id) {
            aiState.voiceSettings.voiceId = "chatterbox_default";
          }
          showVoiceBanner(`Deleted custom voice "${cv.name}".`);
          renderVoiceSettingsPanel();
        } catch (err) {
          showVoiceBanner(err.message, true);
        }
      });

      acts.append(btnUse, btnPrev, btnRep, btnRen, btnDel);
      top.append(nameWrap, acts);
      card.appendChild(top);

      // Per-voice Speed / Expressiveness / Volume sliders
      const sliders = document.createElement("div");
      sliders.className = "ai-custom-voice-sliders";

      const mkSlider = (labelText, min, max, step, val, fmt, field) => {
        const lbl = document.createElement("label");
        lbl.className = "ai-cv-slider-item";
        const span = document.createElement("span");
        span.className = "meta-text mono";
        span.textContent = `${labelText}: ${fmt(val)}`;
        const rng = document.createElement("input");
        rng.type = "range";
        rng.min = String(min);
        rng.max = String(max);
        rng.step = String(step);
        rng.value = String(val);
        rng.addEventListener("change", async () => {
          const num = Number(rng.value);
          span.textContent = `${labelText}: ${fmt(num)}`;
          try {
            const res = await apiJson(`/api/voice/custom/${encodeURIComponent(cv.id)}`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ [field]: num }),
            });
            aiState.voiceState = res.state || aiState.voiceState;
          } catch {}
        });
        lbl.append(span, rng);
        return lbl;
      };

      sliders.append(
        mkSlider("Speed", 0.5, 2.0, 0.05, cv.speed ?? 1.0, (n) => `${n.toFixed(2)}x`, "speed"),
        mkSlider("Temp", 0.4, 1.2, 0.05, cv.expressiveness ?? 0.8, (n) => n.toFixed(2), "expressiveness"),
        mkSlider("Vol", 0.0, 1.5, 0.05, cv.volume ?? 1.0, (n) => `${Math.round(n * 100)}%`, "volume"),
      );
      card.appendChild(sliders);
      listEl.appendChild(card);
    });
  }

  function cleanupCreateVoiceRecorder() {
    if (aiState.recVoiceTimerId) {
      clearInterval(aiState.recVoiceTimerId);
      aiState.recVoiceTimerId = 0;
    }
    if (aiState.recVoiceProc) {
      try { aiState.recVoiceProc.disconnect(); } catch {}
      aiState.recVoiceProc = null;
    }
    if (aiState.recVoiceCtx) {
      try { void aiState.recVoiceCtx.close(); } catch {}
      aiState.recVoiceCtx = null;
    }
    if (aiState.recVoiceStream) {
      aiState.recVoiceStream.getTracks().forEach((t) => t.stop());
      aiState.recVoiceStream = null;
    }
    aiState.recVoiceActive = false;
    const btnRec = el("btnNewVoiceRecord");
    if (btnRec) btnRec.textContent = "Record Voice";
    el("newVoiceMeterWrap")?.classList.add("hidden");
  }

  async function toggleCreateVoiceRecording() {
    showVoiceBanner("");
    if (aiState.recVoiceActive) {
      const chunks = [...aiState.recVoiceChunks];
      const sr = aiState.recVoiceSampleRate || 44100;
      cleanupCreateVoiceRecorder();
      if (chunks.length === 0) {
        showVoiceBanner("No microphone audio frames captured.", true);
        return;
      }
      const wavBlob = encodeFloat32ChunksToWavBlob(chunks, sr);
      if (aiState.capturedWavUrl) {
        try { URL.revokeObjectURL(aiState.capturedWavUrl); } catch {}
      }
      aiState.capturedWavBlob = wavBlob;
      aiState.capturedWavFilename = "mic_recording.wav";
      aiState.capturedWavUrl = URL.createObjectURL(wavBlob);
      aiState.capturedSourceType = "recorded";
      const prevEl = el("newVoicePreviewAudio");
      if (prevEl) {
        prevEl.src = aiState.capturedWavUrl;
        prevEl.classList.remove("hidden");
      }
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia) {
      showVoiceBanner("Microphone unavailable here. Use Import WAV / MP3 / FLAC / M4A instead.", true);
      return;
    }
    try {
      const selectedMicId = String(el("selectNewVoiceMic")?.value || "").trim();
      const audioConstraints = {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        ...(selectedMicId ? { deviceId: { ideal: selectedMicId } } : {}),
      };
      const stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) {
        stream.getTracks().forEach((t) => t.stop());
        showVoiceBanner("Web Audio API unavailable for PCM WAV capture. Use Import Audio.", true);
        return;
      }
      const ac = new AC();
      aiState.recVoiceSampleRate = ac.sampleRate || 44100;
      const src = ac.createMediaStreamSource(stream);
      const proc = ac.createScriptProcessor(4096, 1, 1);
      aiState.recVoiceChunks = [];
      proc.onaudioprocess = (ev) => {
        const input = ev.inputBuffer.getChannelData(0);
        const copy = new Float32Array(input.length);
        copy.set(input);
        aiState.recVoiceChunks.push(copy);
        let sumSq = 0;
        for (let i = 0; i < input.length; i += 4) sumSq += input[i] * input[i];
        const rms = Math.sqrt(sumSq / Math.max(1, Math.ceil(input.length / 4)));
        const fill = el("newVoiceMeterFill");
        if (fill) fill.style.width = `${Math.min(100, Math.round(rms * 550))}%`;
      };
      src.connect(proc);
      proc.connect(ac.destination);

      aiState.recVoiceCtx = ac;
      aiState.recVoiceStream = stream;
      aiState.recVoiceProc = proc;
      aiState.recVoiceStartTs = Date.now();
      aiState.recVoiceActive = true;
      const btnRec = el("btnNewVoiceRecord");
      if (btnRec) btnRec.textContent = "Stop Recording";
      el("newVoiceMeterWrap")?.classList.remove("hidden");
      aiState.recVoiceTimerId = setInterval(() => {
        const sec = (Date.now() - aiState.recVoiceStartTs) / 1000;
        if (el("newVoiceRecordTimer")) {
          el("newVoiceRecordTimer").textContent = `${sec.toFixed(1)}s ${sec < 5 ? "(need > 5.0s)" : "(ready)"}`;
        }
      }, 100);
    } catch (err) {
      showVoiceBanner(`Microphone error: ${err.message}`, true);
    }
  }

  async function refreshCreateVoiceMicsAndSessionAudio() {
    const micSel = el("selectNewVoiceMic");
    if (micSel) {
      const devices = [];
      try {
        const info = await apiJson("/api/audio-inputs");
        if (Array.isArray(info?.devices)) {
          info.devices.forEach((d) => devices.push({ id: "", label: d.name || d.label || "Microphone", preferred: /apollo|twin/i.test(String(d.name || d.label || "")) }));
        }
      } catch {}
      try {
        if (navigator.mediaDevices?.enumerateDevices) {
          const brList = await navigator.mediaDevices.enumerateDevices();
          brList.filter((d) => d.kind === "audioinput").forEach((d) => {
            devices.push({ id: d.deviceId, label: d.label || "Browser Audio Input", preferred: /apollo|twin/i.test(d.label || "") });
          });
        }
      } catch {}
      devices.sort((a, b) => Number(b.preferred) - Number(a.preferred));
      micSel.innerHTML = "";
      if (devices.length === 0) {
        const opt = document.createElement("option");
        opt.value = "";
        opt.textContent = "Default Microphone (Apollo Twin USB auto-selected on Windows)";
        micSel.appendChild(opt);
      } else {
        devices.forEach((d) => {
          const opt = document.createElement("option");
          opt.value = d.id;
          opt.textContent = `${d.label}${d.preferred ? " ★ Preferred" : ""}`;
          micSel.appendChild(opt);
        });
      }
    }
    const sessSel = el("selectNewVoiceSessionAudio");
    const sid = getActiveSessionId();
    if (sessSel && sid) {
      try {
        const res = await apiJson(`/api/sessions/${encodeURIComponent(sid)}/audio-candidates`);
        sessSel.innerHTML = `<option value="">Import from Session Audio Files / References...</option>`;
        (res.candidates || []).forEach((c) => {
          const opt = document.createElement("option");
          opt.value = c.url;
          opt.dataset.filename = c.name;
          opt.textContent = `[${c.folder}] ${c.name}`;
          sessSel.appendChild(opt);
        });
      } catch {}
    }
  }

  async function saveNewCustomVoice() {
    showVoiceBanner("");
    const name = String(el("inputNewVoiceName")?.value || "").trim();
    if (!name) {
      showVoiceBanner("Please enter a Voice Name.", true);
      return;
    }
    if (!aiState.capturedWavBlob) {
      showVoiceBanner("Record, import WAV/MP3/FLAC/M4A, or pick Session Audio (> 5.0 seconds).", true);
      return;
    }
    if (!el("chkNewVoicePermission")?.checked) {
      showVoiceBanner("Please confirm you own or have permission to clone this voice.", true);
      return;
    }
    const saveBtn = el("btnSaveCreateVoice");
    if (saveBtn) saveBtn.disabled = true;
    try {
      const audioBase64 = await blobToBase64(aiState.capturedWavBlob);
      const scope = el("selectNewVoiceScope")?.value === "session" ? "session" : "global";
      const sid = getActiveSessionId();
      const res = await apiJson("/api/voice/custom", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          audioBase64,
          wavBase64: audioBase64,
          filename: aiState.capturedWavFilename || "reference.wav",
          scope,
          ...(sid ? { sessionId: sid } : {}),
          preprocess: true,
          permissionConfirmed: true,
          sourceType: aiState.capturedSourceType,
          speed: aiState.voiceSettings.speed,
          expressiveness: aiState.voiceSettings.expressiveness,
          volume: aiState.voiceSettings.volume,
        }),
      });
      if (!res.ok) {
        showVoiceBanner(res.error || "Failed to save custom voice.", true);
        return;
      }
      aiState.voiceState = res.state || aiState.voiceState;
      if (res.voice?.id) {
        scheduleSaveVoiceSettings({ voiceId: res.voice.id });
      }
      el("aiCreateVoicePanel")?.classList.add("hidden");
      aiState.createVoiceOpen = false;
      if (el("inputNewVoiceName")) el("inputNewVoiceName").value = "";
      if (el("chkNewVoicePermission")) el("chkNewVoicePermission").checked = false;
      if (el("newVoiceRecordTimer")) el("newVoiceRecordTimer").textContent = "";
      if (el("newVoicePreviewAudio")) el("newVoicePreviewAudio").classList.add("hidden");
      el("newVoicePreprocessNote")?.classList.add("hidden");
      aiState.capturedWavBlob = null;
      showVoiceBanner(`Created custom voice "${name}" (${scope}) and selected it.`);
      renderVoiceSettingsPanel();
    } catch (err) {
      showVoiceBanner(err.message, true);
    } finally {
      if (saveBtn) saveBtn.disabled = false;
    }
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
    const ws = data.workspace || data;
    aiState.threads = Array.isArray(ws.threads) ? ws.threads : [];
    aiState.pinnedList = Array.isArray(ws.pinned) ? ws.pinned : [];
    aiState.recentList = Array.isArray(ws.recents) ? ws.recents : [];
    aiState.activeThreadId = data.thread?.id || ws.activeThreadId || aiState.threads[0]?.id || null;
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
    if (overridePrompt == null && inp) {
      inp.value = "";
      resizeComposerInput();
    }
    const usedMentions = [...aiState.mentions];
    const usedAttachments = [...aiState.attachments];
    aiState.mentions = [];
    aiState.attachments = [];
    renderComposerChips();
    renderActiveMessages();

    aiState.sending = true;
    try {
      if (options.imageMode || /^\/imagine\b/i.test(text)) {
        const cleanPrompt = text.replace(/^\/imagine\s*/i, "").trim() || text;
        const refImages = usedAttachments
          .filter((a) => (a.isImage || String(a.mimeType || "").toLowerCase().startsWith("image/")) && (a.base64 || a.relativePath))
          .map((a) => ({
            base64: a.base64 || "",
            mimeType: a.mimeType || "image/png",
            name: a.name || "",
            relativePath: a.relativePath || "",
          }));
        const slotSel = el("aiImageModelSlot");
        const presetSel = el("aiImagePreset");
        const toggle4k = el("btnAi4kToggle");
        const quality4k =
          Boolean(toggle4k?.getAttribute("aria-pressed") === "true") ||
          String(presetSel?.value || "").startsWith("4k") ||
          /\b4k\b/i.test(cleanPrompt);
        const modelSlot = slotSel?.value || "flux2-klein-4b";
        const preset = presetSel?.value || (quality4k ? "4k_square" : "high_square");
        const jobId = `imgjob_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
        aiState.activeImageJobId = jobId;

        const progBar = el("aiImageProgressBar");
        const progTxt = el("aiImageProgressText");
        if (progBar) progBar.classList.remove("hidden");
        if (progTxt) progTxt.textContent = "Loading model into RAM...";
        const pollTimer = setInterval(async () => {
          try {
            const p = await apiJson(`/api/ai/image/progress/${encodeURIComponent(jobId)}`);
            if (p?.message && progTxt) progTxt.textContent = p.message;
          } catch {}
        }, 500);

        let imgRes;
        try {
          imgRes = await apiJson("/api/ai/image", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              sessionId: sid,
              prompt: cleanPrompt,
              referenceImages: refImages,
              modelSlot,
              preset,
              quality4k,
              jobId,
              temporaryChat: aiState.temporaryChat,
            }),
          });
        } finally {
          clearInterval(pollTimer);
          aiState.activeImageJobId = null;
          if (progBar) progBar.classList.add("hidden");
        }

        let replyText = "";
        const replyAtts = [];
        if (imgRes.ok) {
          if (imgRes.temporaryChat && imgRes.imageBase64) {
            replyText = `Generated image in Temporary Chat (RAM only — NOT saved to session Images\\). Model: ${imgRes.model || modelSlot}.`;
            replyAtts.push({
              name: imgRes.filename || "temp_image.png",
              mimeType: imgRes.mimeType || "image/png",
              url: `data:${imgRes.mimeType || "image/png"};base64,${imgRes.imageBase64}`,
              isImage: true,
            });
          } else {
            replyText = `Generated image saved to session Images\\ folder (${imgRes.image?.filename || "image.png"}). Model: ${imgRes.model || modelSlot}.`;
            if (imgRes.image) replyAtts.push({ ...imgRes.image, isImage: true });
            await refreshWorkspace();
          }
        } else if (imgRes.cancelled) {
          replyText = "Image generation cancelled.";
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
            model: imgRes.model || modelSlot,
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
              model: imgRes.model || modelSlot,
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
          voiceId: aiState.voiceSettings.voiceId || "",
          voicePersonalityTitle: aiState.voiceSettings.personalityTitle || "Natural",
          voicePersonality: aiState.voiceSettings.personalityInstructions || "",
          paralinguisticRate: aiState.voiceSettings.paralinguisticRate ?? 45,
          customParalinguisticCues: aiState.voiceSettings.customParalinguisticCues || [],
          disabledParalinguisticCues: aiState.sessionDisabledCues || [],
          deletedParalinguisticCues: aiState.voiceSettings.deletedParalinguisticCues || [],
          voiceCallMode: Boolean(sendChatMessage._voiceCallMode),
        }),
      });

      const assistantReply = res.assistantText || "";
      const newMsgId = `a_${Date.now()}`;
      if (aiState.temporaryChat) {
        aiState.tempThread.messages.push({
          id: newMsgId,
          role: "assistant",
          content: assistantReply,
          model: res.modelUsed || "local-llm",
        });
        renderActiveMessages();
      } else {
        aiState.activeThreadId = res.threadId || aiState.activeThreadId;
        await refreshWorkspace();
      }

      if (aiState.voiceSettings.autoSpeakReplies && assistantReply && !aiState.voiceActive) {
        void speakStreaming(assistantReply, { msgId: newMsgId });
      }
      return assistantReply;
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
    const statusEl = el("aiLibPreviewStatus");
    if (statusEl) {
      statusEl.textContent = "";
      statusEl.className = "ai-voice-banner hidden";
    }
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
    void stopAllSpeech(true);
    aiState.recordingMic = true;
    btn?.classList.add("recording");
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (SR) {
      try {
        const rec = new SR();
        rec.lang = "en-US";
        rec.interimResults = true;
        rec.onresult = (ev) => {
          const rawTranscript = Array.from(ev.results || []).map((r) => r[0]?.transcript || "").join(" ").trim();
          const finalText = aiState.voiceSettings.dictationRefinement !== false
            ? refineDictatedTextClient(rawTranscript)
            : rawTranscript;
          const inp = el("aiComposerInput");
          if (inp && finalText) {
            inp.value = finalText;
            resizeComposerInput();
          }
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
              body: JSON.stringify({
                audioBase64: b64,
                filename: "dictation.webm",
                dictationRefinement: aiState.voiceSettings.dictationRefinement !== false,
              }),
            });
            const inp = el("aiComposerInput");
            const outTxt = stt.text || "";
            if (stt.ok && outTxt && inp) {
              const refined = aiState.voiceSettings.dictationRefinement !== false
                ? refineDictatedTextClient(outTxt)
                : outTxt;
              inp.value = `${inp.value} ${refined}`.trim();
              resizeComposerInput();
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

  async function openVoiceOverlay() {
    await stopAllSpeech(true);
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

    const startVoiceRecLoop = () => {
      if (!aiState.voiceActive) return;
      const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!SR) return;
      if (aiState.speechRec) {
        try { aiState.speechRec.stop(); } catch {}
        aiState.speechRec = null;
      }
      try {
        const rec = new SR();
        rec.lang = "en-US";
        rec.continuous = true;
        rec.interimResults = true;
        rec.onresult = async (ev) => {
          if (!aiState.voiceActive) return;
          let interim = "";
          let finalized = "";
          for (let i = ev.resultIndex || 0; i < (ev.results?.length || 0); i++) {
            const r = ev.results[i];
            const txt = String(r?.[0]?.transcript || "").trim();
            if (!txt) continue;
            if (r?.isFinal) finalized += (finalized ? " " : "") + txt;
            else interim += (interim ? " " : "") + txt;
          }
          if (aiState.voicePhase === "speaking" && (interim.length >= 3 || finalized.length >= 2)) {
            await stopAllSpeech(true);
            aiState.voicePhase = "listening";
            if (el("aiVoiceStatus")) el("aiVoiceStatus").textContent = "Listening...";
          }
          const transcriptRaw = finalized.trim();
          const transcript = aiState.voiceSettings.dictationRefinement !== false
            ? refineDictatedTextClient(transcriptRaw)
            : transcriptRaw;
          if (transcript && aiState.voiceActive && aiState.voicePhase !== "thinking") {
            await handleVoiceTurn(transcript);
          }
        };
        rec.onend = () => {
          aiState.speechRec = null;
          if (aiState.voiceActive && aiState.voicePhase !== "thinking") {
            setTimeout(startVoiceRecLoop, 180);
          }
        };
        aiState.speechRec = rec;
        rec.start();
      } catch {}
    };
    startVoiceRecLoop();
  }

  async function handleVoiceTurn(spokenText) {
    if (!aiState.voiceActive || !spokenText.trim()) return;
    await stopAllSpeech(true);
    aiState.voicePhase = "thinking";
    if (el("aiVoiceStatus")) el("aiVoiceStatus").textContent = `Thinking on: "${spokenText.trim()}"`;
    sendChatMessage._voiceCallMode = true;
    let reply = "";
    try {
      reply = await sendChatMessage(spokenText.trim());
    } finally {
      sendChatMessage._voiceCallMode = false;
    }
    if (aiState.voiceActive && reply) {
      aiState.voicePhase = "speaking";
      await speakStreaming(reply, {
        onSentence: (idx, total, eng) => {
          if (el("aiVoiceStatus") && aiState.voiceActive) {
            el("aiVoiceStatus").textContent = `Speaking ${idx + 1}/${total} (${eng})...`;
          }
        },
      });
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
    void stopAllSpeech(true);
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
        await manageThread("create");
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
        resizeComposerInput();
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
      resizeComposerInput();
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

    el("btnAiStopSpeaking")?.addEventListener("click", () => {
      void stopAllSpeech(true);
    });

    el("btnAiVoiceStopModal")?.addEventListener("click", () => {
      void stopAllSpeech(true);
      showVoiceBanner("Playback stopped.");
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

    // Settings popover -> Voice vs AI Models
    el("btnAiModelsSettings")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const pop = el("aiSettingsPopover");
      const open = pop && pop.classList.contains("hidden");
      pop?.classList.toggle("hidden", !open);
      el("btnAiModelsSettings")?.setAttribute("aria-expanded", open ? "true" : "false");
    });

    el("btnAiOpenVoiceSettings")?.addEventListener("click", async () => {
      el("aiSettingsPopover")?.classList.add("hidden");
      switchSettingsTab("voice");
      await refreshVoiceState();
      el("aiModelsModal")?.classList.remove("hidden");
    });

    el("btnAiOpenModelsSettings")?.addEventListener("click", async () => {
      el("aiSettingsPopover")?.classList.add("hidden");
      switchSettingsTab("models");
      await refreshSlotsInfo();
      el("aiModelsModal")?.classList.remove("hidden");
    });

    el("btnAiTabVoice")?.addEventListener("click", async () => {
      switchSettingsTab("voice");
      await refreshVoiceState();
    });

    el("btnAiTabModels")?.addEventListener("click", async () => {
      switchSettingsTab("models");
      await refreshSlotsInfo();
    });

    el("btnCloseAiModelsModal")?.addEventListener("click", () => {
      cleanupCreateVoiceRecorder();
      el("aiModelsModal")?.classList.add("hidden");
    });

    el("btnRefreshAiSlots")?.addEventListener("click", async () => {
      await refreshSlotsInfo();
    });

    // Create Voice (Chatterbox-Turbo 350M) panel controls
    el("btnAiOpenCreateVoice")?.addEventListener("click", () => {
      aiState.createVoiceOpen = !aiState.createVoiceOpen;
      el("aiCreateVoicePanel")?.classList.toggle("hidden", !aiState.createVoiceOpen);
      showVoiceBanner("");
      if (aiState.createVoiceOpen) void refreshCreateVoiceMicsAndSessionAudio();
    });

    el("btnRefreshNewVoiceMics")?.addEventListener("click", () => {
      void refreshCreateVoiceMicsAndSessionAudio();
    });

    el("btnImportSessionAudioVoice")?.addEventListener("click", async () => {
      const sel = el("selectNewVoiceSessionAudio");
      const url = sel?.value;
      if (!url) return;
      const opt = sel.options[sel.selectedIndex];
      const fname = opt?.dataset?.filename || "session_audio.wav";
      try {
        const resp = await fetch(url);
        if (!resp.ok) throw new Error("Failed to load session audio file.");
        const blob = await resp.blob();
        if (aiState.capturedWavUrl) {
          try { URL.revokeObjectURL(aiState.capturedWavUrl); } catch {}
        }
        aiState.capturedWavBlob = blob;
        aiState.capturedWavFilename = fname;
        aiState.capturedWavUrl = URL.createObjectURL(blob);
        aiState.capturedSourceType = "session";
        const prevEl = el("newVoicePreviewAudio");
        if (prevEl) {
          prevEl.src = aiState.capturedWavUrl;
          prevEl.classList.remove("hidden");
        }
        const nameEl = el("inputNewVoiceName");
        if (nameEl && !nameEl.value.trim()) nameEl.value = fname.replace(/\.[^.]+$/, "");
        const noteEl = el("newVoicePreprocessNote");
        if (noteEl) {
          noteEl.textContent = `Loaded session audio "${fname}". Backend auto-converts to mono 24 kHz WAV, trims silence, and normalizes loudness on save.`;
          noteEl.classList.remove("hidden");
        }
      } catch (err) {
        showVoiceBanner(err.message, true);
      }
    });

    const closeCreateVoicePanel = () => {
      cleanupCreateVoiceRecorder();
      aiState.createVoiceOpen = false;
      el("aiCreateVoicePanel")?.classList.add("hidden");
    };

    el("btnAiCloseCreateVoice")?.addEventListener("click", closeCreateVoicePanel);
    el("btnCancelCreateVoice")?.addEventListener("click", closeCreateVoicePanel);

    el("btnNewVoiceRecord")?.addEventListener("click", () => {
      void toggleCreateVoiceRecording();
    });

    el("btnNewVoiceImportBtn")?.addEventListener("click", () => {
      el("inputNewVoiceWavFile")?.click();
    });

    el("inputNewVoiceWavFile")?.addEventListener("change", (ev) => {
      const f = ev.target.files?.[0];
      ev.target.value = "";
      if (!f) return;
      if (aiState.capturedWavUrl) {
        try { URL.revokeObjectURL(aiState.capturedWavUrl); } catch {}
      }
      aiState.capturedWavBlob = f;
      aiState.capturedWavFilename = f.name;
      aiState.capturedWavUrl = URL.createObjectURL(f);
      aiState.capturedSourceType = "imported";
      const prevEl = el("newVoicePreviewAudio");
      if (prevEl) {
        prevEl.src = aiState.capturedWavUrl;
        prevEl.classList.remove("hidden");
      }
      const nameEl = el("inputNewVoiceName");
      if (nameEl && !nameEl.value.trim()) {
        nameEl.value = f.name.replace(/\.[^.]+$/, "");
      }
      const noteEl = el("newVoicePreprocessNote");
      if (noteEl) {
        noteEl.textContent = `Selected "${f.name}". Auto-converts to mono 24 kHz WAV, trims silence, and normalizes loudness on save.`;
        noteEl.classList.remove("hidden");
      }
      showVoiceBanner("");
    });

    el("btnSaveCreateVoice")?.addEventListener("click", () => {
      void saveNewCustomVoice();
    });

    // Voice Behavior controls
    el("selectVoiceProfile")?.addEventListener("change", (ev) => {
      scheduleSaveVoiceSettings({ voiceId: String(ev.target.value || "chatterbox_default") });
    });

    el("btnVoicePreviewSelected")?.addEventListener("click", () => {
      const text = el("inputVoicePreviewText")?.value?.trim() || "Hello! Testing offline speech.";
      void speakStreaming(text, { isPreview: true });
    });

    el("rangeVoiceSpeed")?.addEventListener("input", (ev) => {
      const val = Number(ev.target.value || 1.0);
      if (el("valVoiceSpeed")) el("valVoiceSpeed").textContent = `${val.toFixed(2)}x`;
      scheduleSaveVoiceSettings({ speed: val });
    });

    el("btnSaveCustomPersonality")?.addEventListener("click", () => {
      const title = String(el("inputCustomPersonalityTitle")?.value || "").trim();
      const body = String(el("inputCustomPersonalityBody")?.value || "");
      if (!title) return;
      const newItem = {
        id: `cp_${title.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 32) || "custom"}_${Date.now().toString(36)}`,
        title,
        instructions: body,
        createdAt: new Date().toISOString(),
      };
      const prev = Array.isArray(aiState.voiceSettings.customPersonalities)
        ? aiState.voiceSettings.customPersonalities
        : [];
      aiState.customPersonalityOpen = false;
      if (el("inputCustomPersonalityTitle")) el("inputCustomPersonalityTitle").value = "";
      if (el("inputCustomPersonalityBody")) el("inputCustomPersonalityBody").value = "";
      scheduleSaveVoiceSettings({
        customPersonalities: [...prev, newItem],
        personalityPreset: newItem.id,
        personalityTitle: newItem.title,
        personalityInstructions: newItem.instructions,
      });
    });

    el("btnCancelCustomPersonality")?.addEventListener("click", () => {
      aiState.customPersonalityOpen = false;
      renderVoiceSettingsPanel();
    });

    el("inputVoicePersonality")?.addEventListener("input", (ev) => {
      const txt = String(ev.target.value || "");
      const cpList = Array.isArray(aiState.voiceSettings.customPersonalities)
        ? aiState.voiceSettings.customPersonalities
        : [];
      const activeIdx = cpList.findIndex((p) => p.id === aiState.voiceSettings.personalityPreset);
      if (activeIdx >= 0) {
        const nextList = cpList.map((p, idx) =>
          idx === activeIdx ? { ...p, instructions: txt, updatedAt: new Date().toISOString() } : p
        );
        scheduleSaveVoiceSettings({
          customPersonalities: nextList,
          personalityInstructions: txt,
        });
      } else {
        scheduleSaveVoiceSettings({
          personalityPreset: "custom",
          personalityTitle: aiState.voiceSettings.personalityTitle || "Custom",
          personalityInstructions: txt,
        });
      }
    });

    el("chkDictationRefinement")?.addEventListener("change", (ev) => {
      scheduleSaveVoiceSettings({ dictationRefinement: Boolean(ev.target.checked) });
    });

    el("rangeVoiceExpressiveness")?.addEventListener("input", (ev) => {
      const val = Number(ev.target.value || 0.8);
      if (el("valVoiceExpressiveness")) el("valVoiceExpressiveness").textContent = val.toFixed(2);
      scheduleSaveVoiceSettings({ expressiveness: val });
    });

    el("rangeParalinguisticRate")?.addEventListener("input", (ev) => {
      const val = Math.max(0, Math.min(100, Math.round(Number(ev.target.value || 0))));
      if (el("valParalinguisticRate")) {
        el("valParalinguisticRate").textContent = val === 0 ? "0% (Off)" : `${val}%`;
      }
      scheduleSaveVoiceSettings({ paralinguisticRate: val });
    });

    el("btnToggleCustomCueCreator")?.addEventListener("click", () => {
      aiState.deleteCueKey = null;
      aiState.customCueOpen = !aiState.customCueOpen;
      renderVoiceSettingsPanel();
    });

    el("btnCancelCustomCue")?.addEventListener("click", () => {
      aiState.customCueOpen = false;
      renderVoiceSettingsPanel();
    });

    el("btnAddCustomParalinguistic")?.addEventListener("click", () => {
      const rawTag = normCueKey(el("inputCustomCueTag")?.value || "");
      if (!rawTag) return;
      const style = String(el("selectCustomCueStyle")?.value || "tone_directive");
      const desc = String(el("inputCustomCueDescription")?.value || "").trim();
      const triggers = String(el("inputCustomCueTriggers")?.value || "")
        .split(",")
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean)
        .slice(0, 20);
      const id = `custom_${rawTag.replace(/[^a-z0-9]+/g, "_")}_${Date.now().toString(36)}`;
      const prev = Array.isArray(aiState.voiceSettings.customParalinguisticCues)
        ? aiState.voiceSettings.customParalinguisticCues.filter((c) => normCueKey(c.tag) !== rawTag)
        : [];
      const next = [...prev, { id, tag: `[${rawTag}]`, style, triggers, ...(desc ? { description: desc } : {}) }];
      const nextDel = (aiState.voiceSettings.deletedParalinguisticCues || []).filter((d) => normCueKey(d) !== rawTag);
      aiState.sessionDisabledCues = (aiState.sessionDisabledCues || []).filter((k) => k !== rawTag);
      aiState.customCueOpen = false;
      if (el("inputCustomCueTag")) el("inputCustomCueTag").value = "";
      if (el("inputCustomCueDescription")) el("inputCustomCueDescription").value = "";
      if (el("inputCustomCueTriggers")) el("inputCustomCueTriggers").value = "";
      scheduleSaveVoiceSettings({
        customParalinguisticCues: next,
        deletedParalinguisticCues: nextDel,
      });
    });

    el("rangeVoiceVolume")?.addEventListener("input", (ev) => {
      const val = Number(ev.target.value || 1.0);
      if (el("valVoiceVolume")) el("valVoiceVolume").textContent = `${Math.round(val * 100)}%`;
      scheduleSaveVoiceSettings({ volume: val });
    });

    el("chkAutoSpeakReplies")?.addEventListener("change", (ev) => {
      scheduleSaveVoiceSettings({ autoSpeakReplies: Boolean(ev.target.checked) });
    });

    el("chkSaveVoiceAudioFiles")?.addEventListener("change", (ev) => {
      scheduleSaveVoiceSettings({ saveVoiceAudioFiles: Boolean(ev.target.checked) });
    });

    el("btnRefreshVoiceState")?.addEventListener("click", () => {
      void refreshVoiceState();
    });

    el("inputReplaceVoiceWavFile")?.addEventListener("change", async (ev) => {
      const f = ev.target.files?.[0];
      ev.target.value = "";
      const vid = aiState.replacingVoiceId;
      aiState.replacingVoiceId = null;
      if (!f || !vid) return;
      try {
        const audioBase64 = await blobToBase64(f);
        const sid = getActiveSessionId();
        const res = await apiJson(`/api/voice/custom/${encodeURIComponent(vid)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            audioBase64,
            wavBase64: audioBase64,
            filename: f.name,
            preprocess: true,
            ...(sid ? { sessionId: sid } : {}),
            permissionConfirmed: true,
            sourceType: "imported",
          }),
        });
        aiState.voiceState = res.state || aiState.voiceState;
        showVoiceBanner("Replaced reference audio (auto-preprocessed mono 24 kHz WAV) and invalidated cached conds.pt.");
        renderVoiceSettingsPanel();
      } catch (err) {
        showVoiceBanner(err.message, true);
      }
    });

    el("selectVoiceEnginePref")?.addEventListener("change", (ev) => {
      scheduleSaveVoiceSettings({ enginePreference: String(ev.target.value || "auto") });
    });

    el("selectVoiceCpuThreads")?.addEventListener("change", (ev) => {
      scheduleSaveVoiceSettings({ cpuThreads: Number(ev.target.value || 6) });
    });

    el("btnCloseAiImagePreview")?.addEventListener("click", () => {
      el("aiImagePreviewModal")?.classList.add("hidden");
    });

    el("btnAi4kToggle")?.addEventListener("click", (e) => {
      const btn = e.currentTarget;
      const next = btn.getAttribute("aria-pressed") !== "true";
      btn.setAttribute("aria-pressed", String(next));
      btn.textContent = next ? "4K ON" : "4K OFF";
    });

    el("btnAiImageCancel")?.addEventListener("click", async () => {
      const jid = aiState.activeImageJobId;
      if (!jid) return;
      try {
        await apiJson(`/api/ai/image/cancel/${encodeURIComponent(jid)}`, { method: "POST" });
      } catch {}
    });

    el("btnAiUpscale4k")?.addEventListener("click", async () => {
      const item = aiState.previewLibItem;
      const sid = getActiveSessionId();
      if (!item?.relativePath || !sid) return;
      const btn = el("btnAiUpscale4k");
      const statusEl = el("aiLibPreviewStatus");
      if (statusEl) {
        statusEl.textContent = "Upscaling image to 4K with local RealESRGAN...";
        statusEl.className = "ai-voice-banner";
        statusEl.classList.remove("hidden");
      }
      if (btn) {
        btn.disabled = true;
        btn.textContent = "Upscaling to 4K...";
      }
      try {
        const res = await apiJson("/api/ai/image/upscale", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sessionId: sid,
            relativePath: item.relativePath,
            temporaryChat: aiState.temporaryChat,
          }),
        });
        if (res.ok) {
          if (statusEl) statusEl.classList.add("hidden");
          if (res.temporaryChat && res.imageBase64) {
            const imgEl = el("aiLibPreviewImg");
            const dlEl = el("aiLibDownloadBtn");
            const dataUrl = `data:${res.mimeType || "image/png"};base64,${res.imageBase64}`;
            if (imgEl) imgEl.src = dataUrl;
            if (dlEl) {
              dlEl.href = dataUrl;
              dlEl.download = res.filename || "upscaled_4k.png";
            }
            if (statusEl) {
              statusEl.textContent = "Upscaled to 4K (Temporary Chat — RAM only, not saved to disk).";
              statusEl.className = "ai-voice-banner";
              statusEl.classList.remove("hidden");
            }
          } else {
            await refreshWorkspace();
            el("aiImagePreviewModal")?.classList.add("hidden");
          }
        } else {
          const fixes = Array.isArray(res.fixSteps) && res.fixSteps.length ? "\n" + res.fixSteps.join("\n") : "";
          const msg = `Upscale to 4K failed: ${res.technicalReason || "Missing upscaler"}${fixes}`;
          if (statusEl) {
            statusEl.textContent = msg;
            statusEl.className = "ai-voice-banner is-error";
            statusEl.classList.remove("hidden");
          }
        }
      } catch (err) {
        if (statusEl) {
          statusEl.textContent = `Upscale to 4K failed: ${err?.message || "Local server error"}`;
          statusEl.className = "ai-voice-banner is-error";
          statusEl.classList.remove("hidden");
        }
      } finally {
        if (btn) {
          btn.disabled = false;
          btn.textContent = "Upscale to 4K";
        }
      }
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
      const spop = el("aiSettingsPopover");
      if (spop && !spop.contains(ev.target) && ev.target !== el("btnAiModelsSettings")) {
        spop.classList.add("hidden");
        el("btnAiModelsSettings")?.setAttribute("aria-expanded", "false");
      }
    });
  }

  window.SongwriterAiWorkspace = {
    onSessionChanged: (sessionId, entry = null) => {
      void stopAllSpeech(true);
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
      void refreshVoiceState();
    },
    getLiveSessionAssets,
    openMentionPicker,
    stopAllSpeech,
  };

  window.addEventListener("songwriter:companion-avatars-updated", () => {
    renderActiveMessages();
  });

  document.addEventListener("DOMContentLoaded", () => {
    wireEvents();
    resizeComposerInput();
    void refreshWorkspace();
    void refreshVoiceState();
  });
})();
