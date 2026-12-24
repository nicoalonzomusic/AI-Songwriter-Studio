/* Pro Tools 2021 Side-by-Side Workspace Snap Companion (Windows Desktop App).
 *
 * Parity with Cloud Preview React ProToolsCompanionPanel:
 * - Toggle open/close via #btnLaunchProTools (uploaded PNG logo only, no text)
 * - Top-level z-index (9995) so never cut off by Rhyme Zone, menu bar, or Studio DAW
 * - Drag from ANYWHERE on non-interactive surfaces + 4-edge/4-corner free resizing
 * - "-" minimize to exact draggable Magic Wand button, "X" close
 * - Exact tooltips: "Settings", "Minimize", "Close", "Dictate", "Start Voice"
 * - Green PT 2021 status bar lives inside Settings -> Pro Tools 2021 (never on main view)
 * - Clean AI Workspace composer bar: no ">", placeholder "Ask AI anything or click Start Voice...",
 *   "+" opens menu including @ mention, inline @ autocomplete, Dictate mic left of white Start Voice circle
 * - Clean chat stream: no default fake message, no "User:" prefix, persistent custom User & AI circle avatars
 *   (default white AI circle matching Start Voice + Advanced HSV Color Wheel with live preview, Enter, Cancel, X)
 * - Sanitizes any leaked paralinguistic cue talk, bracketed cues, or unrequested "Draft:" prefix
 */
(function initProToolsCompanion() {
  "use strict";

  const PRO_TOOLS_LOGO = "/assets/magic_wand_icon.svg";
  const AVATAR_STORE_KEY = "songwriter_companion_avatars_v1";
  const TOPBAR_ORDER_KEY = "songwriter_topbar_nav_order";
  const TOPBAR_MIGRATED_KEY = "songwriter_topbar_nav_order_v3_migrated";
  const DEFAULT_TOPBAR_ORDER = ["setup", "preview", "studio", "ai", "protools"];
  const COMPANION_HEADER_ORDER_KEY = "songwriter_companion_header_order";
  const DEFAULT_COMPANION_ORDER = ["protools", "ai"];
  const AUTO_SPEAK_KEY = "songwriter_auto_speak_replies";

  const DEFAULT_STATE = {
    panelOpen: false,
    minimized: false,
    windowMode: "side_by_side",
    geometry: { x: 760, y: 64, width: 470, height: 610 },
    magicWandPos: { x: 1180, y: 540 },
    loopbackSource: "wasapi_loopback",
  };

  const DEFAULT_AVATARS = {
    user: { dataUrl: null, crop: { zoom: 1, panX: 0, panY: 0 } },
    ai: { dataUrl: null, crop: { zoom: 1, panX: 0, panY: 0 }, color: null, iconColor: null },
  };

  const MAGIC_WAND_SVG = (notchFill) =>
    '<svg width="24" height="24" viewBox="0 0 48 48" fill="none" aria-hidden="true">' +
    '<rect x="13" y="21.5" width="21" height="5" rx="2.2" transform="rotate(-45 24 24)" fill="#ffffff" />' +
    `<rect x="27.8" y="22.35" width="4.2" height="3.3" rx="0.9" transform="rotate(-45 24 24)" fill="${notchFill || "#242429"}" />` +
    '<path d="M16.5 11.5 Q17.2 15.8 21.5 16.5 Q17.2 17.2 16.5 21.5 Q15.8 17.2 11.5 16.5 Q15.8 15.8 16.5 11.5 Z" fill="#ffffff" />' +
    '<path d="M33.5 9.5 Q34.2 13.8 38.5 14.5 Q34.2 15.2 33.5 19.5 Q32.8 15.2 28.5 14.5 Q32.8 13.8 33.5 9.5 Z" fill="#ffffff" />' +
    '<path d="M33 25.5 Q33.7 29.8 38 30.5 Q33.7 31.2 33 35.5 Q32.3 31.2 28 30.5 Q32.3 29.8 33 25.5 Z" fill="#ffffff" />' +
    "</svg>";

  const WAVEFORM_SVG = (stroke) =>
    `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="${stroke}" stroke-width="2.2" stroke-linecap="round" aria-hidden="true">` +
    '<line x1="4" y1="10" x2="4" y2="14"/><line x1="8" y1="7" x2="8" y2="17"/><line x1="12" y1="4" x2="12" y2="20"/>' +
    '<line x1="16" y1="7" x2="16" y2="17"/><line x1="20" y1="10" x2="20" y2="14"/></svg>';

  const USER_SVG =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#e4e4e7" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<circle cx="12" cy="8" r="4"/><path d="M5 20a7 7 0 0 1 14 0"/></svg>';

  const MIC_SVG =
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/>' +
    '<path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/></svg>';

  function sanitizeReply(text, userMsg) {
    if (!text) return "";
    const keepCues = /\b(paralinguistic|vocal cues?|sound cues?|bracket(?:ed)? cues?|show.*cues|list.*cues)\b/i.test(String(userMsg || ""));
    const keepDraft = /\b(draft|rough draft|first draft|write a draft|create a draft)\b/i.test(String(userMsg || ""));
    let out = String(text).replace(/\r\n/g, "\n").trim();
    if (!keepCues) {
      out = out.replace(/<(think|thinking|reasoning|scratchpad)>[\s\S]*?<\/\1>/gi, "");
      const metaRe = /(stick to active built-in cues|check cue count|right on target for\s*\d+%|mention nothing false about local engines|let['’]?s use\s+\[|just respond naturally\.?\s*ready!?)/i;
      const parts = out.split(/\n?\s*(?:\*{0,2}(?:Draft|Final(?:\s+(?:Reply|Response))?|Response|Reply)\*{0,2}\s*:|Ready!)\s*/i);
      if (parts.length > 1 && metaRe.test(parts[0] || "")) {
        out = parts.slice(1).join("\n").trim();
      }
      out = out
        .split("\n")
        .filter((l) => !metaRe.test(l) && !/^ready!$/i.test(l.trim()))
        .join("\n")
        .trim();
      out = out.replace(/\[(?:chuckle|laugh|sigh|gasp|hmm|inhale|exhale|pause|clear throat|cough|sniff|warm|friendly|gentle|happy|playful|sweet|soft|excited|sarcastic|tease|flirty|intimate|breathy|optimistic|silly)[^\]\r\n]{0,80}\]/gi, "");
      out = out.replace(/\*(?:chuckles?|laughs?|sighs?|gasps?|smiles?|winks?|nods?|whispers?)\*/gi, "");
    }
    if (!keepDraft) {
      out = out.replace(/^\s*(?:\*{0,2}(?:Draft|Final\s*(?:Reply|Response)|Response|Reply|Assistant)\*{0,2}\s*:\s*)+/i, "");
    }
    return out.replace(/[ \t]{2,}/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  }

  const AVATAR_IDB_NAME = "songwriter_companion_avatar_media_v1";
  const AVATAR_IDB_STORE = "avatars";
  const AVATAR_BC_NAME = "songwriter_companion_avatars_sync_v1";
  const avatarBlobCache = new Map();

  function openAvatarIdb() {
    return new Promise((resolve) => {
      try {
        if (typeof indexedDB === "undefined") { resolve(null); return; }
        const req = indexedDB.open(AVATAR_IDB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(AVATAR_IDB_STORE)) {
            db.createObjectStore(AVATAR_IDB_STORE);
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch { resolve(null); }
    });
  }

  async function saveAvatarBlobToIdb(mediaKey, blob) {
    const db = await openAvatarIdb();
    if (!db) return;
    await new Promise((resolve) => {
      try {
        const tx = db.transaction(AVATAR_IDB_STORE, "readwrite");
        tx.objectStore(AVATAR_IDB_STORE).put(blob, mediaKey);
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => { db.close(); resolve(); };
      } catch { db.close(); resolve(); }
    });
  }

  async function loadAvatarBlobUrlFromIdb(mediaKey) {
    if (!mediaKey) return null;
    if (avatarBlobCache.has(mediaKey)) return avatarBlobCache.get(mediaKey);
    const db = await openAvatarIdb();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(AVATAR_IDB_STORE, "readonly");
        const req = tx.objectStore(AVATAR_IDB_STORE).get(mediaKey);
        req.onsuccess = () => {
          db.close();
          const b = req.result;
          if (b instanceof Blob && b.size > 0) {
            const url = URL.createObjectURL(b);
            avatarBlobCache.set(mediaKey, url);
            resolve(url);
          } else {
            resolve(null);
          }
        };
        req.onerror = () => { db.close(); resolve(null); };
      } catch { db.close(); resolve(null); }
    });
  }

  async function deleteAvatarBlobFromIdb(mediaKey) {
    if (!mediaKey) return;
    const oldUrl = avatarBlobCache.get(mediaKey);
    if (oldUrl) {
      avatarBlobCache.delete(mediaKey);
      setTimeout(() => { try { URL.revokeObjectURL(oldUrl); } catch {} }, 400);
    }
    const db = await openAvatarIdb();
    if (!db) return;
    await new Promise((resolve) => {
      try {
        const tx = db.transaction(AVATAR_IDB_STORE, "readwrite");
        tx.objectStore(AVATAR_IDB_STORE).delete(mediaKey);
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => { db.close(); resolve(); };
      } catch { db.close(); resolve(); }
    });
  }

  async function hydrateAvatarsFromIdb(targetAvatars) {
    const cfg = targetAvatars || state.avatars;
    const [uUrl, aUrl] = await Promise.all([
      cfg.user?.mediaKey && !cfg.user?.previewUrl ? loadAvatarBlobUrlFromIdb(cfg.user.mediaKey) : Promise.resolve(null),
      cfg.ai?.mediaKey && !cfg.ai?.previewUrl ? loadAvatarBlobUrlFromIdb(cfg.ai.mediaKey) : Promise.resolve(null),
    ]);
    let changed = false;
    if (uUrl && cfg.user) { cfg.user.previewUrl = uUrl; changed = true; }
    if (aUrl && cfg.ai) { cfg.ai.previewUrl = aUrl; changed = true; }
    if (changed) {
      try { window.dispatchEvent(new CustomEvent("songwriter:companion-avatars-updated", { detail: cfg })); } catch {}
      render();
    }
  }

  function loadAvatars() {
    try {
      const raw = localStorage.getItem(AVATAR_STORE_KEY);
      if (!raw) return JSON.parse(JSON.stringify(DEFAULT_AVATARS));
      const p = JSON.parse(raw);
      const uMk = typeof p?.user?.mediaKey === "string" && p.user.mediaKey ? p.user.mediaKey : undefined;
      const aMk = typeof p?.ai?.mediaKey === "string" && p.ai.mediaKey ? p.ai.mediaKey : undefined;
      return {
        user: {
          dataUrl: p?.user?.dataUrl || null,
          mediaKey: uMk,
          previewUrl: uMk ? avatarBlobCache.get(uMk) || null : null,
          crop: normalizeCrop(p?.user?.crop),
        },
        ai: {
          dataUrl: p?.ai?.dataUrl || null,
          mediaKey: aMk,
          previewUrl: aMk ? avatarBlobCache.get(aMk) || null : null,
          crop: normalizeCrop(p?.ai?.crop),
          color: p?.ai?.color || null,
          iconColor: p?.ai?.iconColor || null,
        },
      };
    } catch {
      return JSON.parse(JSON.stringify(DEFAULT_AVATARS));
    }
  }

  function saveAvatars(av) {
    try {
      const strip = (a) => ({
        dataUrl: a?.dataUrl || null,
        ...(a?.mediaKey ? { mediaKey: a.mediaKey } : {}),
        crop: normalizeCrop(a?.crop),
        ...(a?.color !== undefined ? { color: a.color } : {}),
        ...(a?.iconColor !== undefined ? { iconColor: a.iconColor } : {}),
      });
      const persist = { user: strip(av.user), ai: strip(av.ai) };
      try {
        localStorage.setItem(AVATAR_STORE_KEY, JSON.stringify(persist));
      } catch {
        const compact = {
          user: { ...persist.user, dataUrl: persist.user.mediaKey ? null : persist.user.dataUrl },
          ai: { ...persist.ai, dataUrl: persist.ai.mediaKey ? null : persist.ai.dataUrl },
        };
        localStorage.setItem(AVATAR_STORE_KEY, JSON.stringify(compact));
      }
    } catch {}
    try {
      window.dispatchEvent(new CustomEvent("songwriter:companion-avatars-updated", { detail: av }));
    } catch {}
    try {
      if (typeof BroadcastChannel !== "undefined") {
        const bc = new BroadcastChannel(AVATAR_BC_NAME);
        bc.postMessage({ ts: Date.now() });
        bc.close();
      }
    } catch {}
  }

  function loadTopbarOrder() {
    try {
      if (localStorage.getItem(TOPBAR_MIGRATED_KEY) !== "1") {
        localStorage.setItem(TOPBAR_MIGRATED_KEY, "1");
        localStorage.setItem(TOPBAR_ORDER_KEY, JSON.stringify(DEFAULT_TOPBAR_ORDER));
        return DEFAULT_TOPBAR_ORDER.slice();
      }
      const saved = JSON.parse(localStorage.getItem(TOPBAR_ORDER_KEY) || "null");
      if (Array.isArray(saved)) {
        const valid = saved.filter((x) => DEFAULT_TOPBAR_ORDER.includes(x));
        const unique = Array.from(new Set([...valid, ...DEFAULT_TOPBAR_ORDER]));
        if (unique.length === DEFAULT_TOPBAR_ORDER.length) return unique;
      }
    } catch {}
    return DEFAULT_TOPBAR_ORDER.slice();
  }

  function saveTopbarOrder(next) {
    try {
      localStorage.setItem(TOPBAR_ORDER_KEY, JSON.stringify(next));
    } catch {}
    applyMainHeaderOrder(next);
  }

  function applyMainHeaderOrder(order) {
    const nav = document.querySelector(".topbar .nav-tabs");
    if (!nav) return;
    const diagBtn = nav.querySelector('[data-tab="diagnostics"]');
    order.forEach((id) => {
      const btn = nav.querySelector(`[data-topbar-reorder-id="${id}"]`);
      if (btn) nav.insertBefore(btn, diagBtn || null);
    });
  }

  function readAvatarFileToDataUrl(file, cb) {
    const rd = new FileReader();
    rd.onload = () => {
      const rawUrl = String(rd.result || "");
      if (!rawUrl || (file.type === "image/gif" || file.type === "image/svg+xml") && rawUrl.length < 180000) {
        cb(rawUrl);
        return;
      }
      const img = new Image();
      img.onload = () => {
        const maxSide = 256;
        const scale = Math.min(1, maxSide / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
        const w = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
        const h = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
        const cv = document.createElement("canvas");
        cv.width = w; cv.height = h;
        const ctx = cv.getContext("2d");
        if (!ctx) { cb(rawUrl); return; }
        ctx.drawImage(img, 0, 0, w, h);
        const outType = file.type === "image/png" || file.type === "image/webp" ? "image/webp" : "image/jpeg";
        try {
          cb(cv.toDataURL(outType, 0.82));
        } catch {
          cb(rawUrl);
        }
      };
      img.onerror = () => cb(rawUrl);
      img.src = rawUrl;
    };
    rd.readAsDataURL(file);
  }

  function isLightColor(hex) {
    if (!hex || !/^#[0-9a-f]{6}$/i.test(hex)) return true;
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255 >= 0.58;
  }

  function resolveAiIconStroke(bgHex, iconColor) {
    if (iconColor && /^#[0-9a-f]{6}$/i.test(iconColor)) return iconColor;
    return isLightColor(bgHex) ? "#09090b" : "#ffffff";
  }

  function loadCompanionOrder() {
    try {
      const saved = JSON.parse(localStorage.getItem(COMPANION_HEADER_ORDER_KEY) || "null");
      if (Array.isArray(saved)) {
        const valid = saved.filter((x) => DEFAULT_COMPANION_ORDER.includes(x));
        const unique = Array.from(new Set([...valid, ...DEFAULT_COMPANION_ORDER]));
        if (unique.length === 2) return unique;
      }
    } catch {}
    return DEFAULT_COMPANION_ORDER.slice();
  }

  function saveCompanionOrder(next) {
    try {
      localStorage.setItem(COMPANION_HEADER_ORDER_KEY, JSON.stringify(next));
    } catch {}
  }

  function loadAutoSpeakDefault() {
    try {
      const raw = localStorage.getItem(AUTO_SPEAK_KEY);
      if (raw === "false") return false;
      if (raw === "true") return true;
    } catch {}
    return true;
  }

  function isLyricsTabActive() {
    try {
      const qs = new URLSearchParams(window.location.search);
      if (qs.get("companion") === "protools") return false;
      const tabStudio = document.getElementById("tab-studio");
      if (!tabStudio) return false;
      return !tabStudio.classList.contains("hidden") && window.getComputedStyle(tabStudio).display !== "none";
    } catch {
      return false;
    }
  }

  function normalizeCrop(c) {
    const zoom = Math.max(1, Math.min(5, Number(c?.zoom) || 1));
    const maxPan = Math.max(0, (zoom - 1) * 50);
    const panX = Math.max(-maxPan, Math.min(maxPan, Number(c?.panX) || 0));
    const panY = Math.max(-maxPan, Math.min(maxPan, Number(c?.panY) || 0));
    return { zoom, panX, panY };
  }

  const state = {
    ...DEFAULT_STATE,
    geometry: { ...DEFAULT_STATE.geometry },
    magicWandPos: { ...DEFAULT_STATE.magicWandPos },
    temporaryChat: false,
    messages: [],
    tempMessages: [],
    status: null,
    settingsOpen: false,
    settingsTab: "protools",
    plusOpen: false,
    mentionOpen: false,
    autoSpeakReplies: loadAutoSpeakDefault(),
    avatars: loadAvatars(),
    topbarOrder: loadTopbarOrder(),
    companionOrder: loadCompanionOrder(),
    saveTimer: null,
  };

  function getActiveSessionId() {
    try {
      const qs = new URLSearchParams(window.location.search);
      const fromUrl = qs.get("sessionId");
      if (fromUrl) return fromUrl;
    } catch {}
    return window.__ACTIVE_SESSION_ID__ || "default";
  }

  function schedulePersist() {
    if (state.temporaryChat) return;
    if (state.saveTimer) clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(() => {
      fetch("/api/protools/companion-state", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId: getActiveSessionId(),
          state: {
            panelOpen: state.panelOpen,
            minimized: state.minimized,
            windowMode: state.windowMode,
            geometry: state.geometry,
            magicWandPos: state.magicWandPos,
            loopbackSource: state.loopbackSource,
          },
        }),
      }).catch(() => {});
    }, 180);
  }

  function ensureDom() {
    let root = document.getElementById("ptCompanionRoot");
    if (root) return root;
    root = document.createElement("div");
    root.id = "ptCompanionRoot";
    root.style.position = "fixed";
    root.style.zIndex = "10040";
    root.style.pointerEvents = "none";
    root.style.inset = "0";
    document.body.appendChild(root);
    return root;
  }

  function getAvatarSrc(av) {
    return av?.previewUrl || av?.dataUrl || "";
  }

  function avatarHtml(role) {
    const av = state.avatars[role] || {};
    const src = getAvatarSrc(av);
    if (src) {
      const c = normalizeCrop(av.crop);
      const tf = c.zoom > 1.001 ? `transform:translate(${c.panX}%,${c.panY}%) scale(${c.zoom});transform-origin:center center;` : "";
      return `<img src="${src}" alt="${role}" style="width:100%;height:100%;object-fit:cover;display:block;pointer-events:none;${tf}" />`;
    }
    if (role === "user") return USER_SVG;
    const hex = av.color || "#e4e4e7";
    return WAVEFORM_SVG(resolveAiIconStroke(hex, av.iconColor));
  }

  function avatarStyle(role) {
    const av = state.avatars[role] || {};
    if (getAvatarSrc(av)) return "background:#09090b;border:1px solid rgba(161,161,170,0.5);";
    if (role === "user") return "background:rgba(63,63,70,0.9);border:1px solid rgba(161,161,170,0.4);";
    return `background:${av.color || "#e4e4e7"};box-shadow:0 2px 10px rgba(0,0,0,0.45);border:none;`;
  }

  function hsvToRgb(h, s, v) {
    const c = v * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = v - c;
    let r = 0, g = 0, b = 0;
    if (h < 60) [r, g, b] = [c, x, 0];
    else if (h < 120) [r, g, b] = [x, c, 0];
    else if (h < 180) [r, g, b] = [0, c, x];
    else if (h < 240) [r, g, b] = [0, x, c];
    else if (h < 300) [r, g, b] = [x, 0, c];
    else [r, g, b] = [c, 0, x];
    return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
  }

  function rgbToHex(r, g, b) {
    return "#" + [r, g, b].map((n) => Math.max(0, Math.min(255, n)).toString(16).padStart(2, "0")).join("");
  }

  function openAvatarEditor(role) {
    const existing = document.getElementById("ptAvatarModal");
    if (existing) existing.remove();
    const prevAv = JSON.parse(JSON.stringify(state.avatars[role] || DEFAULT_AVATARS[role]));
    let previewBg = prevAv.color || "#e4e4e7";
    let previewIcon = prevAv.iconColor || null;
    let wheelTarget = "bg"; // "bg" | "icon"
    let showWheel = false;
    let vLevel = 1;
    let dragMovedJustNow = false;

    const modal = document.createElement("div");
    modal.id = "ptAvatarModal";
    modal.style.cssText =
      "position:fixed;inset:0;z-index:10080;background:#000000;display:flex;flex-direction:column;" +
      "align-items:center;justify-content:space-between;padding:28px;color:#f4f4f5;pointer-events:auto;";

    function closeOrCancelFromOutside() {
      if (dragMovedJustNow) return;
      if (showWheel) {
        state.avatars.ai = prevAv;
        previewBg = prevAv.color || "#e4e4e7";
        previewIcon = prevAv.iconColor || null;
        showWheel = false;
        drawModal();
      } else {
        saveAvatars(state.avatars);
        modal.remove();
        cleanupKey();
        render();
      }
    }
    modal.addEventListener("click", (ev) => {
      if (ev.target === modal) closeOrCancelFromOutside();
    });

    const fileInput = document.createElement("input");
    fileInput.type = "file";
    fileInput.accept = "image/*,.*";
    fileInput.style.display = "none";
    fileInput.addEventListener("change", () => {
      const f = fileInput.files && fileInput.files[0];
      if (!f) return;
      const oldMk = state.avatars[role]?.mediaKey;
      const mediaKey = `companion_${role}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
      const instantUrl = URL.createObjectURL(f);
      avatarBlobCache.set(mediaKey, instantUrl);
      state.avatars[role] = {
        dataUrl: null,
        mediaKey,
        previewUrl: instantUrl,
        crop: { zoom: 1, panX: 0, panY: 0 },
        color: state.avatars[role]?.color || null,
        iconColor: state.avatars[role]?.iconColor || null,
      };
      saveAvatars(state.avatars);
      void saveAvatarBlobToIdb(mediaKey, f);
      if (oldMk && oldMk !== mediaKey) void deleteAvatarBlobFromIdb(oldMk);
      drawModal();
      render();
      readAvatarFileToDataUrl(f, (dataUrl) => {
        if (!dataUrl || state.avatars[role]?.mediaKey !== mediaKey) return;
        state.avatars[role] = {
          ...state.avatars[role],
          dataUrl,
        };
        saveAvatars(state.avatars);
      });
      fileInput.value = "";
    });
    modal.appendChild(fileInput);

    function drawModal() {
      modal.innerHTML = "";
      modal.appendChild(fileInput);
      const avNow = state.avatars[role] || {};
      const srcNow = getAvatarSrc(avNow);
      const crop = normalizeCrop(avNow.crop);

      const top = document.createElement("div");
      top.style.cssText = "width:100%;max-width:min(64vh,84vw);display:flex;align-items:center;justify-content:space-between;gap:12px;";
      top.addEventListener("click", (ev) => ev.stopPropagation());
      const titleEl = document.createElement("strong");
      titleEl.style.cssText = "font-size:14px;color:#fafafa;";
      titleEl.textContent = role === "ai" ? "AI Profile Picture" : "Profile Picture";
      top.appendChild(titleEl);

      const topRight = document.createElement("div");
      topRight.style.cssText = "display:flex;align-items:center;gap:8px;";
      let zLbl = null;
      let resetBtn = null;
      if (srcNow && !showWheel) {
        zLbl = document.createElement("span");
        zLbl.style.cssText = "font-size:11px;font-weight:500;color:#d4d4d8;font-variant-numeric:tabular-nums;";
        zLbl.textContent = `${crop.zoom.toFixed(2)}x`;
        topRight.appendChild(zLbl);

        resetBtn = document.createElement("button");
        resetBtn.type = "button";
        resetBtn.textContent = "Reset";
        resetBtn.setAttribute("data-avatar-action", "reset");
        resetBtn.style.cssText = `height:28px;padding:0 12px;border-radius:999px;border:1px solid #3f3f46;background:#1f1f24;color:#e4e4e7;font-size:11px;font-weight:600;cursor:pointer;display:${crop.zoom > 1.001 ? "inline-flex" : "none"};align-items:center;justify-content:center;`;
        resetBtn.onclick = () => {
          state.avatars[role] = { ...state.avatars[role], crop: { zoom: 1, panX: 0, panY: 0 } };
          saveAvatars(state.avatars);
          drawModal();
          render();
        };
        topRight.appendChild(resetBtn);
      }
      const xBtn = document.createElement("button");
      xBtn.type = "button";
      xBtn.setAttribute("aria-label", "Close profile picture viewer");
      xBtn.textContent = "×";
      xBtn.style.cssText = "width:28px;height:28px;border-radius:999px;background:transparent;border:none;color:#e4e4e7;font-size:20px;line-height:1;cursor:pointer;display:flex;align-items:center;justify-content:center;";
      xBtn.onclick = () => {
        if (showWheel) {
          state.avatars.ai = prevAv;
          previewBg = prevAv.color || "#e4e4e7";
          previewIcon = prevAv.iconColor || null;
          showWheel = false;
          drawModal();
        } else {
          saveAvatars(state.avatars);
          modal.remove();
          cleanupKey();
          render();
        }
      };
      topRight.appendChild(xBtn);
      top.appendChild(topRight);
      modal.appendChild(top);

      const center = document.createElement("div");
      center.style.cssText = "display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:28px;flex:1;width:100%;";
      center.addEventListener("click", (ev) => {
        if (ev.target === center) closeOrCancelFromOutside();
      });
      const circle = document.createElement("div");
      const bg = role === "ai" && (showWheel || !srcNow) ? (showWheel ? previewBg : avNow.color || "#e4e4e7") : "#09090b";
      const iconStroke = resolveAiIconStroke(bg, showWheel ? previewIcon : avNow.iconColor);
      const circleDim = showWheel ? "min(36vh,46vw)" : "min(50vh,60vw)";
      circle.className = "avatar-circle-stage";
      circle.setAttribute("data-testid", "ai-avatar-circle-bg-target");
      circle.style.cssText = `width:${circleDim};height:${circleDim};border-radius:999px;border:2px solid ${showWheel && role === "ai" && wheelTarget === "bg" ? "#a1a1aa" : "rgba(113,113,122,0.7)"};overflow:hidden;display:flex;align-items:center;justify-content:center;cursor:${srcNow && !showWheel ? (crop.zoom > 1 ? "grab" : "zoom-in") : "pointer"};background:${bg};box-shadow:0 0 0 1px rgba(255,255,255,0.12),0 20px 60px rgba(0,0,0,0.75);touch-action:none;flex-shrink:0;`;
      if (srcNow && !showWheel) {
        const imgEl = document.createElement("img");
        imgEl.src = srcNow;
        imgEl.draggable = false;
        imgEl.style.cssText = `width:100%;height:100%;object-fit:cover;display:block;pointer-events:none;user-select:none;transform:${crop.zoom > 1.001 ? `translate(${crop.panX}%,${crop.panY}%) scale(${crop.zoom})` : "none"};transform-origin:center center;`;
        circle.appendChild(imgEl);
        const applyInPlaceCrop = (nc) => {
          state.avatars[role] = { ...state.avatars[role], crop: nc };
          imgEl.style.transform = nc.zoom > 1.001 ? `translate(${nc.panX}%,${nc.panY}%) scale(${nc.zoom})` : "none";
          circle.style.cursor = nc.zoom > 1.001 ? "grab" : "zoom-in";
          if (zLbl) zLbl.textContent = `${nc.zoom.toFixed(2)}x`;
          if (resetBtn) resetBtn.style.display = nc.zoom > 1.001 ? "inline-flex" : "none";
        };
        let wheelSaveTimer = null;
        circle.addEventListener("wheel", (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          const cur = normalizeCrop(state.avatars[role]?.crop);
          const step = Math.min(0.35, Math.max(0.08, Math.abs(ev.deltaY) * 0.0015));
          const cand = ev.deltaY < 0 ? cur.zoom * (1 + step) : cur.zoom / (1 + step);
          const nextZoom = ev.deltaY > 0 && cand <= 1.03 ? 1 : cand;
          const nextCrop = normalizeCrop({ zoom: nextZoom, panX: cur.panX, panY: cur.panY });
          applyInPlaceCrop(nextCrop);
          clearTimeout(wheelSaveTimer);
          wheelSaveTimer = setTimeout(() => {
            saveAvatars(state.avatars);
            render();
          }, 90);
        }, { passive: false });
        circle.onmousedown = (ev) => {
          if (ev.button !== 0) return;
          ev.stopPropagation();
          const startX = ev.clientX, startY = ev.clientY;
          const startCrop = normalizeCrop(state.avatars[role]?.crop);
          if (startCrop.zoom <= 1) return;
          let moved = false;
          circle.style.cursor = "grabbing";
          const rect = circle.getBoundingClientRect();
          const onPanMove = (mev) => {
            const dx = mev.clientX - startX;
            const dy = mev.clientY - startY;
            if (Math.hypot(dx, dy) > 3) {
              moved = true;
              dragMovedJustNow = true;
            }
            const dxPct = (dx / Math.max(1, rect.width)) * 100;
            const dyPct = (dy / Math.max(1, rect.height)) * 100;
            const nc = normalizeCrop({ zoom: startCrop.zoom, panX: startCrop.panX + dxPct, panY: startCrop.panY + dyPct });
            applyInPlaceCrop(nc);
            circle.style.cursor = "grabbing";
          };
          const onPanUp = () => {
            window.removeEventListener("mousemove", onPanMove);
            window.removeEventListener("mouseup", onPanUp);
            circle.style.cursor = normalizeCrop(state.avatars[role]?.crop).zoom > 1 ? "grab" : "zoom-in";
            if (moved) {
              setTimeout(() => { dragMovedJustNow = false; }, 80);
            }
            saveAvatars(state.avatars);
            render();
          };
          window.addEventListener("mousemove", onPanMove);
          window.addEventListener("mouseup", onPanUp);
        };
      } else if (role === "user") {
        circle.innerHTML = USER_SVG.replace('width="14" height="14"', 'width="72" height="72"');
      } else {
        const iconWrap = document.createElement("button");
        iconWrap.type = "button";
        iconWrap.className = "no-btn-box-hover";
        iconWrap.setAttribute("data-testid", "ai-avatar-center-icon-target");
        iconWrap.style.cssText = `padding:16px;border-radius:999px;outline:none;background:${showWheel && wheelTarget === "icon" ? "rgba(0,0,0,0.12)" : "transparent"};border:2px solid ${showWheel && wheelTarget === "icon" ? "rgba(113,113,122,0.7)" : "transparent"};cursor:pointer;display:flex;align-items:center;justify-content:center;`;
        iconWrap.innerHTML = WAVEFORM_SVG(iconStroke).replace('width="14" height="14"', 'width="72" height="72"');
        iconWrap.onclick = (ev) => {
          ev.stopPropagation();
          if (showWheel) {
            wheelTarget = "icon";
            drawModal();
          } else {
            fileInput.click();
          }
        };
        circle.appendChild(iconWrap);
      }
      circle.onclick = (ev) => {
        ev.stopPropagation();
        if (role === "ai" && showWheel) {
          wheelTarget = "bg";
          drawModal();
        } else if (!srcNow && !showWheel) {
          fileInput.click();
        }
      };
      center.appendChild(circle);

      if (role === "ai" && showWheel) {
        const wBox = document.createElement("div");
        wBox.style.cssText = "position:relative;background:#181a22;border:1px solid #3f3f46;border-radius:16px;padding:18px;display:flex;flex-direction:column;align-items:center;gap:12px;";
        const wx = document.createElement("button");
        wx.type = "button"; wx.title = "Close"; wx.textContent = "×";
        wx.style.cssText = "position:absolute;top:8px;right:10px;background:transparent;border:none;color:#d4d4d8;font-size:18px;cursor:pointer;";
        wx.onclick = () => {
          state.avatars.ai = prevAv;
          previewBg = prevAv.color || "#e4e4e7";
          previewIcon = prevAv.iconColor || null;
          showWheel = false;
          drawModal();
        };
        wBox.appendChild(wx);

        const targetRow = document.createElement("div");
        targetRow.style.cssText = "display:flex;gap:6px;width:100%;padding-right:22px;";
        const mkTargetBtn = (id, label) => {
          const b = document.createElement("button");
          b.type = "button";
          b.textContent = label;
          const active = wheelTarget === id;
          b.style.cssText = `flex:1;padding:5px 8px;border-radius:99px;font-size:11px;font-weight:600;cursor:pointer;border:1px solid ${active ? "#ffffff" : "#52525b"};background:${active ? "#ffffff" : "#22242e"};color:${active ? "#09090b" : "#d4d4d8"};`;
          b.onclick = () => { wheelTarget = id; drawModal(); };
          return b;
        };
        targetRow.append(mkTargetBtn("bg", "Circle Background"), mkTargetBtn("icon", "Center Icon"));
        wBox.appendChild(targetRow);

        const cv = document.createElement("canvas");
        cv.width = 200; cv.height = 200;
        cv.style.cssText = "width:200px;height:200px;border-radius:999px;cursor:crosshair;";
        function paintWheel() {
          const ctx = cv.getContext("2d");
          const img = ctx.createImageData(200, 200);
          for (let y = 0; y < 200; y++) {
            for (let x = 0; x < 200; x++) {
              const dx = x - 100, dy = y - 100, d = Math.sqrt(dx * dx + dy * dy), i = (y * 200 + x) * 4;
              if (d <= 100) {
                let h = (Math.atan2(dy, dx) * 180) / Math.PI;
                if (h < 0) h += 360;
                const [r, g, b] = hsvToRgb(h, d / 100, vLevel);
                img.data[i] = r; img.data[i + 1] = g; img.data[i + 2] = b; img.data[i + 3] = 255;
              }
            }
          }
          ctx.putImageData(img, 0, 0);
        }
        paintWheel();

        let dragging = false;
        function applyPreview() {
          circle.style.background = previewBg;
          const wrap = circle.querySelector('[data-testid="ai-avatar-center-icon-target"]');
          if (wrap) {
            wrap.innerHTML = WAVEFORM_SVG(resolveAiIconStroke(previewBg, previewIcon)).replace('width="14" height="14"', 'width="68" height="68"');
          }
        }
        function pick(ev) {
          const rect = cv.getBoundingClientRect();
          const dx = ev.clientX - (rect.left + rect.width / 2);
          const dy = ev.clientY - (rect.top + rect.height / 2);
          const s = Math.min(1, Math.sqrt(dx * dx + dy * dy) / (rect.width / 2));
          let h = (Math.atan2(dy, dx) * 180) / Math.PI;
          if (h < 0) h += 360;
          const [r, g, b] = hsvToRgb(h, s, vLevel);
          const picked = rgbToHex(r, g, b);
          if (wheelTarget === "icon") previewIcon = picked;
          else previewBg = picked;
          applyPreview();
        }
        cv.onmousedown = (ev) => { dragging = true; pick(ev); };
        const onWinMove = (ev) => { if (dragging) pick(ev); };
        const onWinUp = () => { dragging = false; };
        window.addEventListener("mousemove", onWinMove);
        window.addEventListener("mouseup", onWinUp);
        wBox.appendChild(cv);

        const rng = document.createElement("input");
        rng.type = "range"; rng.min = "0"; rng.max = "100"; rng.value = "100";
        rng.style.width = "100%";
        rng.oninput = () => { vLevel = Number(rng.value) / 100; paintWheel(); };
        wBox.appendChild(rng);

        const btns = document.createElement("div");
        btns.style.cssText = "display:flex;gap:8px;width:100%;";
        const cBtn = document.createElement("button");
        cBtn.type = "button"; cBtn.textContent = "Cancel";
        cBtn.style.cssText = "flex:1;height:34px;border-radius:99px;border:1px solid #52525b;background:#22242e;color:#f4f4f5;cursor:pointer;";
        cBtn.onclick = () => {
          state.avatars.ai = prevAv;
          previewBg = prevAv.color || "#e4e4e7";
          previewIcon = prevAv.iconColor || null;
          showWheel = false;
          drawModal();
        };
        const eBtn = document.createElement("button");
        eBtn.type = "button"; eBtn.textContent = "Enter";
        eBtn.style.cssText = "flex:1;height:34px;border-radius:99px;border:none;background:#ffffff;color:#09090b;font-weight:700;cursor:pointer;";
        eBtn.onclick = () => {
          state.avatars.ai = { dataUrl: null, crop: { zoom: 1, panX: 0, panY: 0 }, color: previewBg, iconColor: previewIcon };
          saveAvatars(state.avatars);
          showWheel = false;
          drawModal();
          render();
        };
        btns.append(cBtn, eBtn);
        wBox.appendChild(btns);
        center.appendChild(wBox);
      }
      const wBoxCheck = center.lastChild;
      if (role === "ai" && showWheel && wBoxCheck && wBoxCheck !== circle) {
        wBoxCheck.addEventListener("click", (ev) => ev.stopPropagation());
      }
      modal.appendChild(center);

      const foot = document.createElement("div");
      foot.style.cssText = `width:100%;max-width:${role === "ai" ? "440px" : "360px"};display:flex;gap:10px;justify-content:center;`;
      foot.addEventListener("click", (ev) => ev.stopPropagation());
      const hasImgNow = Boolean(srcNow);
      const upBtn = document.createElement("button");
      upBtn.type = "button";
      upBtn.textContent = hasImgNow ? "Change Image" : "Upload Image";
      upBtn.style.cssText = hasImgNow
        ? "flex:1;height:40px;padding:0 18px;border-radius:999px;border:1px solid #3f3f46;background:#222228;color:#e4e4e7;font-size:12px;font-weight:600;cursor:pointer;"
        : "flex:1;height:40px;padding:0 18px;border-radius:999px;border:none;background:#f4f3ef;color:#09090b;font-size:12px;font-weight:700;cursor:pointer;";
      upBtn.onclick = (ev) => { ev.stopPropagation(); fileInput.click(); };
      foot.appendChild(upBtn);
      if (role === "ai" && !showWheel) {
        const cwBtn = document.createElement("button");
        cwBtn.type = "button";
        cwBtn.textContent = "Color Wheel";
        cwBtn.style.cssText = "flex:1;height:40px;padding:0 18px;border-radius:999px;border:1px solid #3f3f46;background:#222228;color:#f4f4f5;font-size:12px;font-weight:600;cursor:pointer;";
        cwBtn.onclick = (ev) => { ev.stopPropagation(); showWheel = true; drawModal(); };
        foot.appendChild(cwBtn);
      }
      if (hasImgNow) {
        const rmBtn = document.createElement("button");
        rmBtn.type = "button";
        rmBtn.textContent = "Remove";
        rmBtn.style.cssText = "flex:1;height:40px;padding:0 18px;border-radius:999px;border:1px solid #3f3f46;background:#222228;color:#e4e4e7;font-size:12px;font-weight:600;cursor:pointer;";
        rmBtn.onclick = (ev) => {
          ev.stopPropagation();
          const rmKey = state.avatars[role]?.mediaKey;
          if (rmKey) void deleteAvatarBlobFromIdb(rmKey);
          state.avatars[role] = { dataUrl: null, previewUrl: null, crop: { zoom: 1, panX: 0, panY: 0 }, color: state.avatars[role].color || null, iconColor: state.avatars[role].iconColor || null };
          saveAvatars(state.avatars);
          drawModal();
          render();
        };
        foot.appendChild(rmBtn);
      }
      modal.appendChild(foot);
    }

    function onKey(ev) {
      if (ev.key === "Escape") {
        if (showWheel) {
          state.avatars.ai = prevAv;
          showWheel = false;
          drawModal();
        } else {
          saveAvatars(state.avatars);
          modal.remove();
          cleanupKey();
        }
      } else if (ev.key === "Enter") {
        if (role === "ai" && showWheel) {
          state.avatars.ai = { dataUrl: null, previewUrl: null, crop: { zoom: 1, panX: 0, panY: 0 }, color: previewBg, iconColor: previewIcon };
          saveAvatars(state.avatars);
          showWheel = false;
          drawModal();
          render();
        } else if (getAvatarSrc(state.avatars[role])) {
          ev.preventDefault();
          saveAvatars(state.avatars);
          modal.remove();
          cleanupKey();
          render();
        }
      }
    }
    function cleanupKey() { window.removeEventListener("keydown", onKey); }
    window.addEventListener("keydown", onKey);

    drawModal();
    document.body.appendChild(modal);
  }

  function render() {
    const root = ensureDom();
    root.innerHTML = "";
    if (!state.panelOpen) return;

    if (state.minimized) {
      const inLyrics = isLyricsTabActive();
      const fabBg = inLyrics ? "#161820" : "#242429";
      const fabBorder = inLyrics ? "#2f3240" : "#383842";
      const fab = document.createElement("button");
      fab.id = "ptMagicWandFab";
      fab.type = "button";
      fab.className = "magic-wand-fab";
      fab.setAttribute("aria-label", "Restore Pro Tools Side-by-Side Workspace Snap");
      fab.title = "Click to restore Pro Tools Side-by-Side panel (or drag to move)";
      fab.style.left = `${state.magicWandPos.x}px`;
      fab.style.top = `${state.magicWandPos.y}px`;
      fab.style.zIndex = "10040";
      fab.style.pointerEvents = "auto";
      fab.style.background = fabBg;
      fab.style.borderColor = fabBorder;
      fab.innerHTML = MAGIC_WAND_SVG(fabBg);

      let drag = null;
      fab.addEventListener("mousedown", (ev) => {
        ev.preventDefault();
        drag = { sx: ev.clientX, sy: ev.clientY, ox: state.magicWandPos.x, oy: state.magicWandPos.y, moved: false };
      });
      window.addEventListener("mousemove", (ev) => {
        if (!drag) return;
        const dx = ev.clientX - drag.sx;
        const dy = ev.clientY - drag.sy;
        if (Math.abs(dx) > 3 || Math.abs(dy) > 3) drag.moved = true;
        state.magicWandPos.x = Math.max(8, Math.min(window.innerWidth - 52, Math.round(drag.ox + dx)));
        state.magicWandPos.y = Math.max(8, Math.min(window.innerHeight - 52, Math.round(drag.oy + dy)));
        fab.style.left = `${state.magicWandPos.x}px`;
        fab.style.top = `${state.magicWandPos.y}px`;
      });
      window.addEventListener("mouseup", () => {
        if (!drag) return;
        const wasMoved = drag.moved;
        drag = null;
        if (wasMoved) { fab.dataset.suppressClick = "1"; schedulePersist(); }
      });
      fab.addEventListener("click", () => {
        if (fab.dataset.suppressClick === "1") { fab.dataset.suppressClick = ""; return; }
        state.minimized = false;
        schedulePersist();
        if (window.songwriterDesktop?.protools?.setCompanionBounds) {
          window.songwriterDesktop.protools.setCompanionBounds(state.geometry);
        }
        render();
      });
      root.appendChild(fab);
      return;
    }

    const panel = document.createElement("div");
    panel.id = "ptSideBySidePanel";
    panel.style.cssText =
      `position:fixed;pointer-events:auto;left:${state.geometry.x}px;top:${state.geometry.y}px;` +
      `width:${state.geometry.width}px;height:${state.geometry.height}px;display:flex;flex-direction:column;` +
      "border-radius:16px;background:rgba(22,24,32,0.96);border:1px solid #2f3240;z-index:10040;" +
      "box-shadow:0 24px 64px rgba(0,0,0,0.72);color:#f4f4f5;font-family:inherit;overflow:visible;cursor:grab;";

    const trackCount = state.status?.sessionInfo?.trackCount || 0;
    const pluginCount = state.status?.aaxPluginCount || 0;
    const sessLabel = state.status?.sessionInfo?.sessionName || "Active Session";
    const msgs = state.temporaryChat ? state.tempMessages : state.messages;

    const msgHtml = msgs.length
      ? msgs.map((m) =>
          m.role === "user"
            ? `<div style="display:flex;align-items:flex-start;gap:10px;margin:10px 0;">` +
              `  <button type="button" data-avatar-role="user" title="Profile picture" style="width:24px;height:24px;border-radius:999px;padding:0;overflow:hidden;display:flex;align-items:center;justify-content:center;flex-shrink:0;cursor:pointer;${avatarStyle("user")}">${avatarHtml("user")}</button>` +
              `  <div data-no-drag="1" style="font-size:13px;color:#e4e4e7;white-space:pre-wrap;cursor:text;">${String(m.content || "").replace(/</g, "&lt;")}</div>` +
              `</div>`
            : `<div style="display:flex;align-items:flex-start;gap:10px;margin:10px 0;">` +
              `  <button type="button" data-avatar-role="ai" title="AI profile picture & color" style="width:24px;height:24px;border-radius:999px;padding:0;overflow:hidden;display:flex;align-items:center;justify-content:center;flex-shrink:0;cursor:pointer;${avatarStyle("ai")}">${avatarHtml("ai")}</button>` +
              `  <div data-no-drag="1" style="font-size:13px;color:#e4e4e7;white-space:pre-wrap;cursor:text;">${String(sanitizeReply(m.content, "") || m.content || "").replace(/</g, "&lt;")}</div>` +
              `</div>`
        ).join("")
      : `<div style="height:100%;display:flex;align-items:center;justify-content:center;color:#71717a;font-size:12px;">Start a conversation or click Start Voice.</div>`;

    const settingsBodyHtml =
      `<div data-no-drag="1" style="flex:1;overflow-y:auto;padding:12px 14px;cursor:default;">` +
      `  <div style="display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #272a36;padding-bottom:8px;margin-bottom:10px;">` +
      `    <span style="font-size:12px;font-weight:700;">Pro Tools 2021</span>` +
      `    <button id="ptBtnSettingsDone" type="button" style="background:transparent;border:none;color:#a1a1aa;cursor:pointer;font-size:12px;">Done</button>` +
      `  </div>` +
      `  <div style="display:flex;align-items:center;gap:8px;padding:8px 10px;border-radius:8px;background:rgba(22,40,34,0.92);border:1px solid rgba(16,185,129,0.4);color:#a7f3d0;font-size:12px;margin-bottom:10px;">` +
      `    <span style="width:8px;height:8px;border-radius:99px;background:#34d399;"></span>` +
      `    <span>PT 2021 Connected - ${sessLabel} (${trackCount} tracks, ${pluginCount} AAX plugins)</span>` +
      `  </div>` +
      `  <button id="ptBtnOpenVoiceSettings" type="button" style="width:100%;padding:8px 12px;border-radius:8px;background:#272933;border:1px solid #3f3f46;color:#f4f4f5;font-size:12px;cursor:pointer;">Customize &amp; create voice</button>` +
      `</div>`;

    const compHeaderOrderHtml = state.companionOrder.map((id) => {
      if (id === "protools") {
        return `<button type="button" class="pt-comp-hdr-btn" data-comp-reorder-id="protools" title="Pro Tools" aria-label="Pro Tools" style="display:inline-flex;align-items:center;justify-content:center;padding:2px 4px;background:transparent;border:none;border-radius:6px;cursor:grab;flex-shrink:0;">` +
          `<img src="${PRO_TOOLS_LOGO}" width="24" height="24" style="object-fit:contain;opacity:0.85;display:block;" alt="Pro Tools" draggable="false" />` +
          `</button>`;
      }
      return `<button type="button" class="pt-comp-hdr-btn" data-comp-reorder-id="ai" style="background:transparent;border:none;color:#e4e4e7;font-size:11px;font-weight:500;padding:4px 9px;border-radius:6px;cursor:grab;white-space:nowrap;flex-shrink:0;">AI Workspace</button>`;
    }).join("");

    panel.innerHTML =
      `<div id="ptCompHead" style="display:flex;align-items:center;justify-content:space-between;padding:8px 10px;border-bottom:1px solid #272a36;background:rgba(24,26,36,0.95);border-radius:16px 16px 0 0;">` +
      `  <div id="ptCompOrderList" style="display:flex;align-items:center;gap:6px;flex-shrink:0;overflow:visible;padding:2px 4px;">${compHeaderOrderHtml}</div>` +
      `  <div style="display:flex;align-items:center;gap:4px;">` +
      `    <button id="ptBtnTemp" class="pt-comp-hdr-btn" type="button" title="Temporary chat" aria-pressed="${state.temporaryChat}" style="background:${state.temporaryChat ? "rgba(245,158,11,0.22)" : "transparent"};border:1px solid ${state.temporaryChat ? "rgba(245,158,11,0.5)" : "transparent"};color:${state.temporaryChat ? "#fde68a" : "#a1a1aa"};cursor:pointer;padding:3px 6px;border-radius:6px;font-size:11px;">Temp</button>` +
      `    <button id="ptBtnSettings" class="pt-comp-hdr-btn" type="button" title="Settings" aria-label="Settings" style="background:transparent;border:none;color:#a1a1aa;cursor:pointer;padding:4px 6px;border-radius:6px;">&#9881;</button>` +
      `    <button id="ptBtnMin" class="pt-comp-hdr-btn" type="button" title="Minimize" aria-label="Minimize" style="background:transparent;border:none;color:#a1a1aa;cursor:pointer;padding:4px 7px;border-radius:6px;font-size:14px;">&minus;</button>` +
      `    <button id="ptBtnClose" class="pt-comp-hdr-btn" type="button" title="Close" aria-label="Close" style="background:transparent;border:none;color:#a1a1aa;cursor:pointer;padding:4px 7px;border-radius:6px;font-size:14px;">&times;</button>` +
      `  </div>` +
      `</div>` +
      (state.temporaryChat
        ? `<div style="margin:6px 12px 0;padding:5px 8px;border-radius:6px;background:rgba(120,53,15,0.4);border:1px solid rgba(245,158,11,0.45);color:#fde68a;font-size:10px;">Temporary Chat Active — nothing saved to disk.</div>`
        : "") +
      (state.settingsOpen
        ? settingsBodyHtml
        : `<div id="ptMessages" style="flex:1;overflow-y:auto;padding:10px 14px;font-size:13px;line-height:1.5;">${msgHtml}</div>`) +
      `<div style="padding:8px 12px 12px;position:relative;">` +
      (state.plusOpen
        ? `<div data-no-drag="1" style="position:absolute;left:12px;bottom:100%;margin-bottom:4px;width:210px;background:#1a1d28;border:1px solid #3f3f46;border-radius:12px;padding:6px;z-index:40;">` +
          `  <button id="ptPlusMention" type="button" style="width:100%;text-align:left;padding:6px 8px;border:none;border-radius:6px;background:transparent;color:#f4f4f5;font-size:12px;cursor:pointer;">@ Mention asset</button>` +
          `</div>`
        : "") +
      (state.mentionOpen
        ? `<div data-no-drag="1" style="position:absolute;left:12px;bottom:100%;margin-bottom:4px;width:220px;background:#1a1d28;border:1px solid #3f3f46;border-radius:12px;padding:6px;z-index:40;">` +
          ["@Pro Tools 2021", "@Studio DAW", "@Live DSP", "@Image 1"].map((lbl) =>
            `<button type="button" data-pt-mention="${lbl}" style="width:100%;text-align:left;padding:6px 8px;border:none;border-radius:6px;background:transparent;color:#e4e4e7;font-size:12px;cursor:pointer;">${lbl}</button>`
          ).join("") +
          `</div>`
        : "") +
      `  <div data-no-drag="1" style="border-radius:24px;background:#141417;border:1px solid rgba(82,82,91,0.9);padding:6px 10px;display:flex;align-items:center;gap:8px;cursor:default;">` +
      `    <button id="ptBtnPlus" type="button" aria-label="Add files or actions" style="width:32px;height:32px;border-radius:999px;background:#202024;color:#e4e4e7;border:none;cursor:pointer;font-size:16px;flex-shrink:0;">+</button>` +
      `    <textarea id="ptCompInput" rows="1" placeholder="Ask AI anything or click Start Voice..." style="flex:1;min-width:0;resize:none;background:transparent;border:none;color:#f4f4f5;outline:none;font-size:12px;line-height:18px;padding:6px 0;"></textarea>` +
      `    <button id="ptBtnDictate" type="button" title="Dictate" aria-label="Dictate" style="width:32px;height:32px;border-radius:999px;background:transparent;color:#d4d4d8;border:none;cursor:pointer;display:flex;align-items:center;justify-content:center;flex-shrink:0;">${MIC_SVG}</button>` +
      `    <button id="ptBtnStartVoice" type="button" title="Start Voice" aria-label="Start Voice" style="width:32px;height:32px;border-radius:999px;background:#e4e4e7;color:#09090b;border:none;cursor:pointer;display:flex;align-items:center;justify-content:center;flex-shrink:0;">${WAVEFORM_SVG("#09090b")}</button>` +
      `  </div>` +
      `</div>`;

    // 4-edge + 4-corner resize handles
    const edges = [
      ["n", "top:-4px;left:12px;right:12px;height:8px;cursor:ns-resize;"],
      ["s", "bottom:-4px;left:12px;right:12px;height:8px;cursor:ns-resize;"],
      ["w", "left:-4px;top:12px;bottom:12px;width:8px;cursor:ew-resize;"],
      ["e", "right:-4px;top:12px;bottom:12px;width:8px;cursor:ew-resize;"],
      ["nw", "top:-4px;left:-4px;width:12px;height:12px;cursor:nwse-resize;"],
      ["ne", "top:-4px;right:-4px;width:12px;height:12px;cursor:nesw-resize;"],
      ["sw", "bottom:-4px;left:-4px;width:12px;height:12px;cursor:nesw-resize;"],
      ["se", "bottom:-4px;right:-4px;width:12px;height:12px;cursor:nwse-resize;"],
    ];
    let activeDrag = null;
    edges.forEach(([edge, css]) => {
      const h = document.createElement("div");
      h.style.cssText = `position:absolute;z-index:20;${css}`;
      h.addEventListener("mousedown", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        activeDrag = { edge, sx: ev.clientX, sy: ev.clientY, orig: { ...state.geometry } };
      });
      panel.appendChild(h);
    });

    // Drag from ANYWHERE on non-interactive surfaces!
    panel.addEventListener("mousedown", (ev) => {
      if (ev.button !== 0) return;
      if (ev.target.closest("button, input, textarea, select, option, a, [data-no-drag='1']")) return;
      ev.preventDefault();
      activeDrag = { edge: "move", sx: ev.clientX, sy: ev.clientY, orig: { ...state.geometry } };
    });

    window.addEventListener("mousemove", (ev) => {
      if (!activeDrag) return;
      const dx = ev.clientX - activeDrag.sx;
      const dy = ev.clientY - activeDrag.sy;
      let { x, y, width, height } = activeDrag.orig;
      if (activeDrag.edge === "move") {
        x = Math.max(-width + 80, Math.min(window.innerWidth - 80, x + dx));
        y = Math.max(0, Math.min(window.innerHeight - 48, y + dy));
      } else {
        if (activeDrag.edge.includes("e")) width = Math.max(340, width + dx);
        if (activeDrag.edge.includes("s")) height = Math.max(420, height + dy);
        if (activeDrag.edge.includes("w")) { const nw = Math.max(340, width - dx); x += width - nw; width = nw; }
        if (activeDrag.edge.includes("n")) { const nh = Math.max(420, height - dy); y = Math.max(0, y + (height - nh)); height = nh; }
      }
      state.geometry = { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
      panel.style.left = `${state.geometry.x}px`;
      panel.style.top = `${state.geometry.y}px`;
      panel.style.width = `${state.geometry.width}px`;
      panel.style.height = `${state.geometry.height}px`;
    });
    window.addEventListener("mouseup", () => {
      if (!activeDrag) return;
      activeDrag = null;
      schedulePersist();
    });

    panel.querySelectorAll("[data-comp-reorder-id]").forEach((btn) => {
      btn.addEventListener("pointerdown", (ev) => {
        if (ev.button !== 0) return;
        ev.stopPropagation();
        const draggedId = btn.getAttribute("data-comp-reorder-id");
        const startX = ev.clientX;
        let moved = false;
        const onMove = (mev) => {
          if (!moved && Math.abs(mev.clientX - startX) >= 5) moved = true;
          if (!moved) return;
          const prev = state.companionOrder.slice();
          const curIdx = prev.indexOf(draggedId);
          if (curIdx < 0) return;
          let targetIdx = curIdx;
          for (let i = 0; i < prev.length; i++) {
            const oid = prev[i];
            if (oid === draggedId) continue;
            const el = panel.querySelector(`[data-comp-reorder-id="${oid}"]`);
            if (!el) continue;
            const r = el.getBoundingClientRect();
            const mid = r.left + r.width / 2;
            if (i < curIdx && mev.clientX < mid) { targetIdx = i; break; }
            if (i > curIdx && mev.clientX > mid) { targetIdx = i; }
          }
          if (targetIdx === curIdx) return;
          prev.splice(curIdx, 1);
          prev.splice(targetIdx, 0, draggedId);
          state.companionOrder = prev;
          saveCompanionOrder(prev);
          const listEl = panel.querySelector("#ptCompOrderList");
          if (listEl) {
            prev.forEach((oid) => {
              const el = listEl.querySelector(`[data-comp-reorder-id="${oid}"]`);
              if (el) listEl.appendChild(el);
            });
          }
        };
        const onUp = () => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          if (moved) {
            btn.dataset.suppressClick = "1";
            setTimeout(() => { btn.dataset.suppressClick = ""; }, 120);
          }
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
      });
      btn.addEventListener("click", (ev) => {
        if (btn.dataset.suppressClick === "1") { ev.preventDefault(); btn.dataset.suppressClick = ""; return; }
        const id = btn.getAttribute("data-comp-reorder-id");
        if (id === "ai") document.querySelector('.topbar [data-tab="ai"]')?.click();
      });
    });

    panel.querySelectorAll("[data-avatar-role]").forEach((btn) => {
      btn.addEventListener("click", () => openAvatarEditor(btn.getAttribute("data-avatar-role")));
    });
    panel.querySelector("#ptBtnTemp")?.addEventListener("click", () => {
      state.temporaryChat = !state.temporaryChat;
      state.tempMessages = [];
      render();
    });
    panel.querySelector("#ptBtnSettings")?.addEventListener("click", () => {
      state.settingsOpen = !state.settingsOpen;
      render();
    });
    panel.querySelector("#ptBtnSettingsDone")?.addEventListener("click", () => {
      state.settingsOpen = false;
      render();
    });
    panel.querySelector("#ptBtnOpenVoiceSettings")?.addEventListener("click", () => {
      document.getElementById("aiModelsModal")?.classList.remove("hidden");
    });
    panel.querySelector("#ptBtnMin")?.addEventListener("click", () => {
      state.minimized = true;
      schedulePersist();
      if (window.songwriterDesktop?.protools?.minimizeCompanion) {
        window.songwriterDesktop.protools.minimizeCompanion(state.magicWandPos);
      }
      render();
    });
    panel.querySelector("#ptBtnClose")?.addEventListener("click", () => {
      state.panelOpen = false;
      state.minimized = false;
      schedulePersist();
      if (window.songwriterDesktop?.protools?.closeCompanion) {
        window.songwriterDesktop.protools.closeCompanion();
      }
      render();
    });
    panel.querySelector("#ptBtnPlus")?.addEventListener("click", () => {
      state.mentionOpen = false;
      state.plusOpen = !state.plusOpen;
      render();
    });
    panel.querySelector("#ptPlusMention")?.addEventListener("click", () => {
      state.plusOpen = false;
      state.mentionOpen = true;
      render();
    });
    panel.querySelectorAll("[data-pt-mention]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tag = btn.getAttribute("data-pt-mention") || "";
        state.mentionOpen = false;
        render();
        const inp = document.getElementById("ptCompInput");
        if (inp) { inp.value = (inp.value ? inp.value + " " : "") + tag + " "; inp.focus(); }
      });
    });

    panel.querySelector("#ptCompInput")?.addEventListener("input", (ev) => {
      const v = String(ev.target.value || "");
      const shouldOpen = /@([^\s@]*)$/.test(v);
      if (shouldOpen !== state.mentionOpen) {
        state.mentionOpen = shouldOpen;
        render();
        const nextInp = document.getElementById("ptCompInput");
        if (nextInp) { nextInp.value = v; nextInp.focus(); }
      }
    });

    panel.querySelector("#ptCompInput")?.addEventListener("keydown", async (ev) => {
      if (ev.key !== "Enter" || ev.shiftKey) return;
      ev.preventDefault();
      const inp = ev.target;
      const msg = String(inp.value || "").trim();
      if (!msg) return;
      inp.value = "";
      const list = state.temporaryChat ? state.tempMessages : state.messages;
      list.push({ role: "user", content: msg });
      render();
      const res = await fetch("/api/ai/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId: getActiveSessionId(),
          message: msg,
          temporaryChat: state.temporaryChat,
        }),
      }).then((r) => r.json()).catch((err) => ({ error: err.message }));
      const raw = res.assistantText || res.reply || res.text || res.error || "No AI response.";
      list.push({ role: "assistant", content: sanitizeReply(raw, msg) || raw });
      render();
      const box = document.getElementById("ptMessages");
      if (box) box.scrollTop = box.scrollHeight;
    });

    root.appendChild(panel);
  }

  async function toggleLaunchAndClose() {
    if (state.panelOpen) {
      state.panelOpen = false;
      state.minimized = false;
      schedulePersist();
      if (window.songwriterDesktop?.protools?.closeCompanion) {
        window.songwriterDesktop.protools.closeCompanion();
      }
      render();
      return;
    }
    const sid = getActiveSessionId();
    try {
      if (window.songwriterDesktop?.protools?.launchProTools) {
        await window.songwriterDesktop.protools.launchProTools({ sessionId: sid });
      } else {
        await fetch("/api/protools/launch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId: sid }),
        });
      }
    } catch {}
    try {
      const st = await fetch(`/api/protools/status?sessionId=${encodeURIComponent(sid)}`).then((r) => r.json());
      state.status = st;
    } catch {}
    state.panelOpen = true;
    state.minimized = false;
    schedulePersist();
    render();
  }

  function wireMainHeaderDrag() {
    applyMainHeaderOrder(state.topbarOrder);
    const nav = document.querySelector(".topbar .nav-tabs");
    if (!nav) return;
    nav.querySelectorAll("[data-topbar-reorder-id]").forEach((btn) => {
      btn.addEventListener("pointerdown", (ev) => {
        if (ev.button !== 0) return;
        const draggedId = btn.getAttribute("data-topbar-reorder-id");
        const startX = ev.clientX;
        let moved = false;
        const onMove = (mev) => {
          if (!moved && Math.abs(mev.clientX - startX) >= 5) moved = true;
          if (!moved) return;
          const prev = state.topbarOrder.slice();
          const curIdx = prev.indexOf(draggedId);
          if (curIdx < 0) return;
          let targetIdx = curIdx;
          for (let i = 0; i < prev.length; i++) {
            const oid = prev[i];
            if (oid === draggedId) continue;
            const el = nav.querySelector(`[data-topbar-reorder-id="${oid}"]`);
            if (!el) continue;
            const r = el.getBoundingClientRect();
            const mid = r.left + r.width / 2;
            if (i < curIdx && mev.clientX < mid) { targetIdx = i; break; }
            if (i > curIdx && mev.clientX > mid) { targetIdx = i; }
          }
          if (targetIdx === curIdx) return;
          prev.splice(curIdx, 1);
          prev.splice(targetIdx, 0, draggedId);
          state.topbarOrder = prev;
          saveTopbarOrder(prev);
        };
        const onUp = () => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          if (moved) {
            btn.dataset.suppressClick = "1";
            setTimeout(() => { btn.dataset.suppressClick = ""; }, 120);
          }
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
      });
      btn.addEventListener("click", (ev) => {
        if (btn.dataset.suppressClick === "1") {
          ev.preventDefault();
          ev.stopImmediatePropagation();
          btn.dataset.suppressClick = "";
        }
      }, true);
    });
  }

  async function syncAutoSpeakSetting() {
    try {
      const r = await fetch(`/api/voice/state?sessionId=${encodeURIComponent(getActiveSessionId())}`);
      if (!r.ok) return;
      const data = await r.json();
      if (typeof data?.settings?.autoSpeakReplies === "boolean") {
        state.autoSpeakReplies = data.settings.autoSpeakReplies;
        try { localStorage.setItem(AUTO_SPEAK_KEY, String(state.autoSpeakReplies)); } catch {}
      }
    } catch {}
  }

  window.SongwriterCompanionAvatars = {
    getAll: () => state.avatars,
    getAvatarHtml: (role) => avatarHtml(role),
    getAvatarStyle: (role) => avatarStyle(role),
    openEditor: (role) => openAvatarEditor(role),
  };

  function reloadAndHydrateAvatars() {
    state.avatars = loadAvatars();
    void hydrateAvatarsFromIdb(state.avatars);
    render();
  }

  window.addEventListener("storage", (ev) => {
    if (!ev.key || ev.key === AVATAR_STORE_KEY) reloadAndHydrateAvatars();
  });
  try {
    if (typeof BroadcastChannel !== "undefined") {
      const bc = new BroadcastChannel(AVATAR_BC_NAME);
      bc.onmessage = () => reloadAndHydrateAvatars();
    }
  } catch {}

  document.addEventListener("DOMContentLoaded", () => {
    wireMainHeaderDrag();
    void syncAutoSpeakSetting();
    void hydrateAvatarsFromIdb(state.avatars);
    document.querySelectorAll('.topbar [data-tab]').forEach((tabBtn) => {
      tabBtn.addEventListener("click", () => {
        setTimeout(() => {
          if (state.panelOpen && state.minimized) render();
        }, 0);
      });
    });
    document.getElementById("btnLaunchProTools")?.addEventListener("click", () => {
      void toggleLaunchAndClose();
    });
    const qs = new URLSearchParams(window.location.search);
    if (qs.get("companion") === "protools") {
      state.panelOpen = true;
      render();
    }
  });
})();
