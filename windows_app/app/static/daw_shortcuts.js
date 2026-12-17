/* Pro Tools 2021.6 / 2021.7 Windows Key Command Engine & Searchable Catalog
 * Self-contained & dependency-free so both Windows Desktop (daw.js) and unit/DOM tests can inspect it cleanly.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.ProToolsShortcuts = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : window, function () {
  "use strict";

  const PRO_TOOLS_SHORTCUTS_CATALOG = [
    // Group 1: Commands Keyboard Focus (a..z)
    { id: "focus.toggle", group: "Commands Focus (a..z)", keys: "Ctrl+Alt+1 / Alt+K", label: "Toggle Commands Keyboard Focus (a..z)", action: "toggleCommandsFocus", browserReserved: false },
    { id: "focus.zoomPreset1", group: "Commands Focus (a..z)", keys: "1", label: "Zoom Preset 1 (Full Session Fit)", action: "zoomPreset:1", requiresFocus: true },
    { id: "focus.zoomPreset2", group: "Commands Focus (a..z)", keys: "2", label: "Zoom Preset 2 (Section Overview)", action: "zoomPreset:2", requiresFocus: true },
    { id: "focus.zoomPreset3", group: "Commands Focus (a..z)", keys: "3", label: "Zoom Preset 3 (Phrase Detail)", action: "zoomPreset:3", requiresFocus: true },
    { id: "focus.zoomPreset4", group: "Commands Focus (a..z)", keys: "4", label: "Zoom Preset 4 (Transient Edit)", action: "zoomPreset:4", requiresFocus: true },
    { id: "focus.zoomPreset5", group: "Commands Focus (a..z)", keys: "5", label: "Zoom Preset 5 (Single-Sample PCM)", action: "zoomPreset:5", requiresFocus: true },
    { id: "focus.mode6", group: "Commands Focus (a..z)", keys: "6", label: "Toggle QuickPunch Mode", action: "toggleQuickPunch", requiresFocus: true },
    { id: "focus.mode7", group: "Commands Focus (a..z)", keys: "7", label: "Toggle Loop Playback", action: "toggleLoopPlayback", requiresFocus: true },
    { id: "focus.mode8", group: "Commands Focus (a..z)", keys: "8", label: "Toggle Loop Record", action: "toggleLoopRecord", requiresFocus: true },
    { id: "focus.mode9", group: "Commands Focus (a..z)", keys: "9", label: "Toggle Count-Off", action: "toggleCountoff", requiresFocus: true },
    { id: "focus.bypass0", group: "Commands Focus (a..z)", keys: "0", label: "Toggle All Inserts Bypass", action: "toggleAllInsertsBypass", requiresFocus: true },
    { id: "focus.trackView", group: "Commands Focus (a..z)", keys: "-", label: "Cycle Track View (Waveform / Volume / Pan)", action: "cycleTrackView", requiresFocus: true },
    { id: "focus.q", group: "Commands Focus (a..z)", keys: "Q", label: "Jump Playhead to Selection Start", action: "jumpSelectionStart", requiresFocus: true },
    { id: "focus.w", group: "Commands Focus (a..z)", keys: "W", label: "Jump Playhead to Selection End", action: "jumpSelectionEnd", requiresFocus: true },
    { id: "focus.e", group: "Commands Focus (a..z)", keys: "E", label: "Zoom Toggle (Fit Selection vs Restore)", action: "zoomToggle", requiresFocus: true },
    { id: "focus.r", group: "Commands Focus (a..z)", keys: "R", label: "Zoom Out Horizontally", action: "zoomOut", requiresFocus: true },
    { id: "focus.t", group: "Commands Focus (a..z)", keys: "T", label: "Zoom In Horizontally", action: "zoomIn", requiresFocus: true },
    { id: "focus.a", group: "Commands Focus (a..z)", keys: "A", label: "Trim Clip Start to Cursor", action: "trimStartToCursor", requiresFocus: true },
    { id: "focus.s", group: "Commands Focus (a..z)", keys: "S", label: "Trim Clip End to Cursor", action: "trimEndToCursor", requiresFocus: true },
    { id: "focus.d", group: "Commands Focus (a..z)", keys: "D", label: "Create Fade In to Cursor", action: "fadeInToCursor", requiresFocus: true },
    { id: "focus.f", group: "Commands Focus (a..z)", keys: "F", label: "Open Batch Fades / Crossfade", action: "openFadesDialog", requiresFocus: true },
    { id: "focus.g", group: "Commands Focus (a..z)", keys: "G", label: "Create Fade Out from Cursor", action: "fadeOutFromCursor", requiresFocus: true },
    { id: "focus.p", group: "Commands Focus (a..z)", keys: "P", label: "Move Track Selection Up", action: "selectPrevTrack", requiresFocus: true },
    { id: "focus.semi", group: "Commands Focus (a..z)", keys: ";", label: "Move Track Selection Down", action: "selectNextTrack", requiresFocus: true },
    { id: "focus.l", group: "Commands Focus (a..z)", keys: "L", label: "Jump Cursor / Selection Previous Clip", action: "jumpPrevClip", requiresFocus: true },
    { id: "focus.quote", group: "Commands Focus (a..z)", keys: "'", label: "Jump Cursor / Selection Next Clip", action: "jumpNextClip", requiresFocus: true },
    { id: "focus.z", group: "Commands Focus (a..z)", keys: "Z", label: "Undo Last Edit", action: "undo", requiresFocus: true },
    { id: "focus.shiftZ", group: "Commands Focus (a..z)", keys: "Shift+Z", label: "Redo Last Edit", action: "redo", requiresFocus: true },
    { id: "focus.x", group: "Commands Focus (a..z)", keys: "X", label: "Cut Selected Clip / Range", action: "cutClip", requiresFocus: true },
    { id: "focus.c", group: "Commands Focus (a..z)", keys: "C", label: "Copy Selected Clip / Range", action: "copyClip", requiresFocus: true },
    { id: "focus.v", group: "Commands Focus (a..z)", keys: "V", label: "Paste Clip at Cursor", action: "pasteClip", requiresFocus: true },
    { id: "focus.b", group: "Commands Focus (a..z)", keys: "B", label: "Separate / Split Clip at Cursor", action: "splitClip", requiresFocus: true },
    { id: "focus.n", group: "Commands Focus (a..z)", keys: "N", label: "Toggle Insertion Follows Playback", action: "toggleInsertionFollowsPlayback", requiresFocus: true },
    { id: "focus.m", group: "Commands Focus (a..z)", keys: "M", label: "Nudge Selected Clip Earlier (Coarse)", action: "nudge:-0.1", requiresFocus: true },
    { id: "focus.comma", group: "Commands Focus (a..z)", keys: ",", label: "Nudge Selected Clip Earlier (Fine)", action: "nudge:-0.01", requiresFocus: true },
    { id: "focus.dot", group: "Commands Focus (a..z)", keys: ".", label: "Nudge Selected Clip Later (Fine)", action: "nudge:0.01", requiresFocus: true },
    { id: "focus.slash", group: "Commands Focus (a..z)", keys: "/", label: "Nudge Selected Clip Later (Coarse)", action: "nudge:0.1", requiresFocus: true },

    // Group 2: Global Mouse Modifiers & Zoom
    { id: "mouse.altWheel", group: "Global Modifiers & Zoom", keys: "Alt+Scroll", label: "Cursor-Centered Horizontal Zoom (Down to Single PCM Sample)", action: "info.altWheel" },
    { id: "mouse.altShiftWheel", group: "Global Modifiers & Zoom", keys: "Alt+Shift+Scroll", label: "Vertical Waveform Amplitude Zoom", action: "info.altShiftWheel" },
    { id: "mouse.shiftWheel", group: "Global Modifiers & Zoom", keys: "Shift+Scroll", label: "Horizontal Timeline Scroll", action: "info.shiftWheel" },
    { id: "mouse.altClick", group: "Global Modifiers & Zoom", keys: "Alt+Click", label: "Reset Fader / Pan to 0 dB or Apply to All Tracks", action: "info.altClick" },
    { id: "mouse.altShiftClick", group: "Global Modifiers & Zoom", keys: "Alt+Shift+Click", label: "Do to Selected Tracks (Mute/Solo/Record/Color/Inserts)", action: "info.altShiftClick" },
    { id: "mouse.ctrlClick", group: "Global Modifiers & Zoom", keys: "Ctrl+Click", label: "Solo-Safe / Rec-Safe / Fine Fader Trim / Bypass", action: "info.ctrlClick" },

    // Group 3: Transport & Numeric Keypad
    { id: "tr.playStop", group: "Transport & Numpad", keys: "Space / Numpad 0", label: "Play / Stop Transport", action: "togglePlay" },
    { id: "tr.halfSpeed", group: "Transport & Numpad", keys: "Shift+Space", label: "Half-Speed Playback (0.5x)", action: "toggleHalfSpeed" },
    { id: "tr.loopPlay", group: "Transport & Numpad", keys: "Ctrl+Shift+L / Numpad 4", label: "Toggle Loop Playback", action: "toggleLoopPlayback" },
    { id: "tr.record", group: "Transport & Numpad", keys: "Ctrl+Space / F12 / Numpad 3", label: "Record Arm Capture / Punch-In", action: "toggleRecord" },
    { id: "tr.cancelRec", group: "Transport & Numpad", keys: "Ctrl+.", label: "Stop / Discard Active Recording Take", action: "abortRecord" },
    { id: "tr.loopRec", group: "Transport & Numpad", keys: "Alt+L / Numpad 5", label: "Toggle Loop Record", action: "toggleLoopRecord" },
    { id: "tr.quickPunch", group: "Transport & Numpad", keys: "Ctrl+Shift+P / Numpad 6", label: "Toggle QuickPunch", action: "toggleQuickPunch" },
    { id: "tr.click", group: "Transport & Numpad", keys: "Ctrl+K / Numpad 7", label: "Toggle Metronome Click Track", action: "toggleClick" },
    { id: "tr.countoff", group: "Transport & Numpad", keys: "Numpad 8", label: "Toggle Pre-Roll / Count-Off", action: "toggleCountoff" },
    { id: "tr.rw", group: "Transport & Numpad", keys: "Numpad 1 / Numpad 2", label: "Rewind / Fast Forward Playhead", action: "rewindOrFf" },
    { id: "tr.markerDrop", group: "Transport & Numpad", keys: "Numpad Enter / Ctrl+Enter", label: "Drop Memory Location Marker at Cursor", action: "dropMarker" },
    { id: "tr.markerRecall", group: "Transport & Numpad", keys: ". + [Number] + .", label: "Recall Memory Location by Number", action: "focusMarkerRecall" },

    // Group 4: Edit Modes & Tools
    { id: "mode.shuffle", group: "Edit Modes & Tools", keys: "F1 / Alt+1", label: "Shuffle Edit Mode", action: "setEditMode:shuffle" },
    { id: "mode.slip", group: "Edit Modes & Tools", keys: "F2 / Alt+2", label: "Slip Edit Mode", action: "setEditMode:slip" },
    { id: "mode.spot", group: "Edit Modes & Tools", keys: "F3 / Alt+3", label: "Spot Edit Mode", action: "setEditMode:spot" },
    { id: "mode.grid", group: "Edit Modes & Tools", keys: "F4 / Alt+4", label: "Grid Edit Mode (Absolute)", action: "setEditMode:grid" },
    { id: "mode.gridRel", group: "Edit Modes & Tools", keys: "Shift+F4", label: "Toggle Relative Grid Mode", action: "toggleRelativeGrid" },
    { id: "mode.cycle", group: "Edit Modes & Tools", keys: "` (Backtick)", label: "Cycle Edit Modes", action: "cycleEditMode" },
    { id: "tool.zoomer", group: "Edit Modes & Tools", keys: "F5 / Ctrl+1", label: "Zoomer Tool", action: "setTool:zoomer" },
    { id: "tool.trimmer", group: "Edit Modes & Tools", keys: "F6 / Ctrl+2", label: "Trimmer Tool", action: "setTool:trimmer" },
    { id: "tool.selector", group: "Edit Modes & Tools", keys: "F7 / Ctrl+3", label: "Selector Tool", action: "setTool:selector" },
    { id: "tool.grabber", group: "Edit Modes & Tools", keys: "F8 / Ctrl+4", label: "Grabber Tool", action: "setTool:grabber" },
    { id: "tool.scrubber", group: "Edit Modes & Tools", keys: "F9 / Ctrl+5", label: "Scrubber Tool", action: "setTool:scrubber" },
    { id: "tool.pencil", group: "Edit Modes & Tools", keys: "F10 / Ctrl+6", label: "Pencil Tool", action: "setTool:pencil" },
    { id: "tool.smart", group: "Edit Modes & Tools", keys: "Ctrl+7", label: "Smart Tool (Trimmer + Selector + Grabber)", action: "setTool:smart" },
    { id: "tool.cycle", group: "Edit Modes & Tools", keys: "Esc", label: "Cycle Edit Tools / Dismiss Modal", action: "escapeOrCycleTool" },

    // Group 5: Editing, Fades & Zoom
    { id: "edit.rtz", group: "Editing, Fades & Zoom", keys: "Enter", label: "Return Playhead to Session Start (00:00.000)", action: "returnToZero" },
    { id: "edit.tabTransients", group: "Editing, Fades & Zoom", keys: "Ctrl+Alt+Tab", label: "Toggle Tab to Transients", action: "toggleTabToTransients" },
    { id: "edit.separate", group: "Editing, Fades & Zoom", keys: "Ctrl+E", label: "Separate / Split Clip at Cursor", action: "splitClip" },
    { id: "edit.heal", group: "Editing, Fades & Zoom", keys: "Ctrl+H", label: "Heal Separation", action: "healClip" },
    { id: "edit.muteClip", group: "Editing, Fades & Zoom", keys: "Ctrl+M", label: "Mute / Unmute Selected Clip", action: "toggleClipMute" },
    { id: "edit.dupClip", group: "Editing, Fades & Zoom", keys: "Ctrl+D", label: "Duplicate Selected Clip", action: "duplicateClip" },
    { id: "edit.fades", group: "Editing, Fades & Zoom", keys: "Ctrl+F", label: "Batch Fades / Crossfade Dialog", action: "openFadesDialog" },
    { id: "edit.stripSilence", group: "Editing, Fades & Zoom", keys: "Ctrl+U", label: "Strip Silence from Clip Edges", action: "stripSilence" },
    { id: "edit.undo", group: "Editing, Fades & Zoom", keys: "Ctrl+Z", label: "Undo", action: "undo" },
    { id: "edit.redo", group: "Editing, Fades & Zoom", keys: "Ctrl+Shift+Z / Ctrl+Y", label: "Redo", action: "redo" },
    { id: "edit.consolidate", group: "Editing, Fades & Zoom", keys: "Alt+Shift+3", label: "Consolidate Selected Clip", action: "consolidateClip" },
    { id: "edit.vertReset", group: "Editing, Fades & Zoom", keys: "Alt+R / Alt+A / Alt+F", label: "Reset / Fit Waveform & Session Zoom", action: "zoomFitAll" },
    { id: "edit.trackRec", group: "Editing, Fades & Zoom", keys: "Shift+R / Shift+I / Shift+S / Shift+M", label: "Toggle Selected Track Rec / Input / Solo / Mute", action: "trackButtonsInfo" },
    { id: "edit.del", group: "Editing, Fades & Zoom", keys: "Delete / Backspace", label: "Delete Selected Clip", action: "deleteClip" },
    { id: "edit.zoomBracket", group: "Editing, Fades & Zoom", keys: "Ctrl+[ / Ctrl+]", label: "Zoom Out / In Horizontally", action: "zoomBracketInfo" },
    { id: "edit.trackHeight", group: "Editing, Fades & Zoom", keys: "Ctrl+Alt+[ / Ctrl+Alt+]", label: "Decrease / Increase Selected Track Height", action: "trackHeightInfo" },

    // Group 6: Inserts & Sends
    { id: "ins.bypassAll", group: "Inserts & Sends", keys: "Shift+A", label: "Bypass / Unbypass All Track Inserts", action: "toggleAllInsertsBypass" },
    { id: "ins.bypassEq", group: "Inserts & Sends", keys: "Shift+E", label: "Bypass / Unbypass EQ Inserts", action: "toggleCategoryBypass:EQ" },
    { id: "ins.bypassComp", group: "Inserts & Sends", keys: "Shift+C", label: "Bypass / Unbypass Dynamics/Comp Inserts", action: "toggleCategoryBypass:Dynamics" },
    { id: "ins.bypassVerb", group: "Inserts & Sends", keys: "Shift+V", label: "Bypass / Unbypass Reverb Inserts", action: "toggleCategoryBypass:Reverb" },
    { id: "ins.bypassDelay", group: "Inserts & Sends", keys: "Shift+D", label: "Bypass / Unbypass Delay Inserts", action: "toggleCategoryBypass:Delay" },
    { id: "ins.muteSends", group: "Inserts & Sends", keys: "Shift+Q", label: "Mute / Unmute All Sends on Selected Track", action: "toggleTrackSendsMute" },
    { id: "ins.openSlot", group: "Inserts & Sends", keys: "Shift+2 / 3 / 4 / 5 / W", label: "Quick Open Insert Slot A..E or Send Bank", action: "openQuickInsertSlot" },

    // Group 7: Menus, Windows & Browser-Reserved Fallbacks
    { id: "win.save", group: "Menus, Windows & Dialogs", keys: "Ctrl+S", label: "Save Studio Session", action: "saveSession" },
    { id: "win.open", group: "Menus, Windows & Dialogs", keys: "Ctrl+O", label: "Reload / Open Session", action: "reloadSession" },
    { id: "win.group", group: "Menus, Windows & Dialogs", keys: "Ctrl+G / Ctrl+Shift+G", label: "Create / Toggle Track Group", action: "openGroupDialog" },
    { id: "win.bounce", group: "Menus, Windows & Dialogs", keys: "Ctrl+Alt+B / Ctrl+Alt+Shift+B", label: "Bounce to Disk (24/32f WAV & Stems)", action: "openBounceDialog" },
    { id: "win.importPtx", group: "Menus, Windows & Dialogs", keys: "Alt+Shift+I", label: "Import Session Data (.ptx / .txt / Native)", action: "openImportSessionDialog" },
    { id: "win.dupTrack", group: "Menus, Windows & Dialogs", keys: "Alt+Shift+D", label: "Duplicate Selected Track", action: "duplicateTrack" },
    { id: "win.clearClip", group: "Menus, Windows & Dialogs", keys: "Alt+C / Alt+Shift+C", label: "Clear All Peak / Clip Hold Indicators", action: "clearAllClipLeds" },
    { id: "win.playbackEng", group: "Menus, Windows & Dialogs", keys: "Alt+Shift+P", label: "Open Playback Engine (Audio Devices & Buffer)", action: "openPlaybackEngineDialog" },
    { id: "win.importAudio", group: "Menus, Windows & Dialogs", keys: "Ctrl+Shift+I", label: "Import Audio Files to Tracks", action: "importAudioFiles" },
    { id: "win.newTracks", group: "Menus, Windows & Dialogs", keys: "Ctrl+Shift+N / Double-Click Track Area", label: "New Tracks Dialog", action: "openNewTracksDialog" },
    { id: "win.editMix", group: "Menus, Windows & Dialogs", keys: "Ctrl+=", label: "Toggle Edit / Mix Window", action: "toggleEditMix" },
    { id: "win.narrowMix", group: "Menus, Windows & Dialogs", keys: "Ctrl+Alt+M", label: "Toggle Narrow Mix Channel Strips", action: "toggleNarrowMix" },
    { id: "win.transport", group: "Menus, Windows & Dialogs", keys: "Ctrl+Numpad 1", label: "Toggle Floating Transport Strip", action: "toggleTransportWindow" },
    { id: "win.sessionSetup", group: "Menus, Windows & Dialogs", keys: "Ctrl+Numpad 2", label: "Open Session Setup (Rate / Bit Depth / BPM)", action: "openSessionSetupDialog" },
    { id: "win.sysUsage", group: "Menus, Windows & Dialogs", keys: "Ctrl+Numpad 3", label: "Open System Usage (CPU / RAM / Track Count)", action: "openSystemUsageDialog" },
    { id: "win.memLoc", group: "Menus, Windows & Dialogs", keys: "Ctrl+Numpad 5", label: "Open Memory Locations Window", action: "openMemoryLocationsDialog" },
    { id: "win.shortcutsHelp", group: "Menus, Windows & Dialogs", keys: "F11 / ?", label: "Open Searchable Keyboard Shortcuts Modal", action: "openShortcutsModal" },
    { id: "win.browserCloseWin", group: "Browser-Reserved Fallbacks", keys: "Ctrl+W (Browser Close Tab)", label: "Close Active Studio Dialog / Drawer", action: "closeActiveDialog", browserReserved: true },
    { id: "win.browserNewSess", group: "Browser-Reserved Fallbacks", keys: "Ctrl+N (Browser New Window)", label: "Reset / New Empty DAW Session", action: "resetSessionConfirm", browserReserved: true },
  ];

  function createDawShortcutManager(options) {
    const opts = options || {};
    let commandsFocus = opts.commandsFocus !== undefined ? Boolean(opts.commandsFocus) : true;
    let enabled = opts.enabled !== undefined ? Boolean(opts.enabled) : true;
    let memoryEntryActive = false;
    let memoryDigits = "";
    let memoryTimer = null;

    function isTextInputTarget(el) {
      if (!el) return false;
      const tag = String(el.tagName || "").toUpperCase();
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
        const type = String(el.type || "").toLowerCase();
        if (tag === "INPUT" && (type === "range" || type === "button" || type === "checkbox")) return false;
        return true;
      }
      return Boolean(el.isContentEditable);
    }

    function dispatch(actionName, extra) {
      if (typeof opts.onAction === "function") {
        return opts.onAction(actionName, extra || {});
      }
      return false;
    }

    function handleKeyDown(e) {
      if (!enabled) return false;
      if (typeof opts.isActive === "function" && !opts.isActive()) return false;

      const ctrl = Boolean(e.ctrlKey || e.metaKey);
      const alt = Boolean(e.altKey);
      const shift = Boolean(e.shiftKey);
      const key = String(e.key || "");
      const code = String(e.code || "");
      const low = key.toLowerCase();
      const inInput = isTextInputTarget(e.target);

      // Always allow Save, Edit/Mix toggle, and Escape cleanly
      if (ctrl && !alt && !shift && low === "s") {
        e.preventDefault();
        return dispatch("saveSession");
      }
      if (ctrl && !alt && !shift && (key === "=" || key === "+" || code === "Equal")) {
        e.preventDefault();
        return dispatch("toggleEditMix");
      }
      if (key === "Escape") {
        e.preventDefault();
        if (inInput && e.target && typeof e.target.blur === "function") {
          e.target.blur();
          return true;
        }
        return dispatch("escapeOrCycleTool");
      }

      if (inInput) return false;

      // Memory Location quick recall sequence: . + digits + .
      if (memoryEntryActive) {
        if (/^[0-9]$/.test(key)) {
          e.preventDefault();
          memoryDigits += key;
          clearTimeout(memoryTimer);
          memoryTimer = setTimeout(() => {
            memoryEntryActive = false;
            memoryDigits = "";
          }, 2500);
          return true;
        }
        if (key === "." || key === "Enter" || code === "NumpadDecimal" || code === "NumpadEnter") {
          e.preventDefault();
          clearTimeout(memoryTimer);
          const num = parseInt(memoryDigits, 10);
          memoryEntryActive = false;
          memoryDigits = "";
          if (!Number.isNaN(num) && num > 0) {
            return dispatch("recallMarker", { number: num });
          }
          return dispatch("dropMarker");
        }
        memoryEntryActive = false;
        memoryDigits = "";
      }
      if (!ctrl && !alt && !shift && code === "NumpadDecimal") {
        e.preventDefault();
        memoryEntryActive = true;
        memoryDigits = "";
        clearTimeout(memoryTimer);
        memoryTimer = setTimeout(() => {
          memoryEntryActive = false;
          memoryDigits = "";
        }, 2500);
        return true;
      }

      // Function keys F1-F12
      if (code === "F1" || (alt && !ctrl && !shift && low === "1")) { e.preventDefault(); return dispatch("setEditMode:shuffle"); }
      if (code === "F2" || (alt && !ctrl && !shift && low === "2")) { e.preventDefault(); return dispatch("setEditMode:slip"); }
      if (code === "F3" || (alt && !ctrl && !shift && low === "3")) { e.preventDefault(); return dispatch("setEditMode:spot"); }
      if (shift && !ctrl && !alt && code === "F4") { e.preventDefault(); return dispatch("toggleRelativeGrid"); }
      if (code === "F4" || (alt && !ctrl && !shift && low === "4")) { e.preventDefault(); return dispatch("setEditMode:grid"); }
      if (code === "F5" || (ctrl && !alt && !shift && key === "1")) { e.preventDefault(); return dispatch("setTool:zoomer"); }
      if (code === "F6" || (ctrl && !alt && !shift && key === "2")) { e.preventDefault(); return dispatch("setTool:trimmer"); }
      if (code === "F7" || (ctrl && !alt && !shift && key === "3")) { e.preventDefault(); return dispatch("setTool:selector"); }
      if (code === "F8" || (ctrl && !alt && !shift && key === "4")) { e.preventDefault(); return dispatch("setTool:grabber"); }
      if (code === "F9" || (ctrl && !alt && !shift && key === "5")) { e.preventDefault(); return dispatch("setTool:scrubber"); }
      if (code === "F10" || (ctrl && !alt && !shift && key === "6")) { e.preventDefault(); return dispatch("setTool:pencil"); }
      if (ctrl && !alt && !shift && key === "7") { e.preventDefault(); return dispatch("setTool:smart"); }
      if (code === "F11" || (!ctrl && !alt && key === "?")) { e.preventDefault(); return dispatch("openShortcutsModal"); }
      if (code === "F12") { e.preventDefault(); return dispatch("toggleRecord"); }

      // Numeric Keypad + Ctrl+Numpad Windows
      if (ctrl && !alt && !shift && code === "Numpad1") { e.preventDefault(); return dispatch("toggleTransportWindow"); }
      if (ctrl && !alt && !shift && code === "Numpad2") { e.preventDefault(); return dispatch("openSessionSetupDialog"); }
      if (ctrl && !alt && !shift && code === "Numpad3") { e.preventDefault(); return dispatch("openSystemUsageDialog"); }
      if (ctrl && !alt && !shift && code === "Numpad5") { e.preventDefault(); return dispatch("openMemoryLocationsDialog"); }
      if (!ctrl && !alt && !shift && code === "Numpad0") { e.preventDefault(); return dispatch("togglePlay"); }
      if (!ctrl && !alt && !shift && code === "Numpad1") { e.preventDefault(); return dispatch("rewind"); }
      if (!ctrl && !alt && !shift && code === "Numpad2") { e.preventDefault(); return dispatch("fastForward"); }
      if (!ctrl && !alt && !shift && code === "Numpad3") { e.preventDefault(); return dispatch("toggleRecord"); }
      if (!ctrl && !alt && !shift && code === "Numpad4") { e.preventDefault(); return dispatch("toggleLoopPlayback"); }
      if (!ctrl && !alt && !shift && code === "Numpad5") { e.preventDefault(); return dispatch("toggleLoopRecord"); }
      if (!ctrl && !alt && !shift && code === "Numpad6") { e.preventDefault(); return dispatch("toggleQuickPunch"); }
      if (!ctrl && !alt && !shift && code === "Numpad7") { e.preventDefault(); return dispatch("toggleClick"); }
      if (!ctrl && !alt && !shift && code === "Numpad8") { e.preventDefault(); return dispatch("toggleCountoff"); }
      if (!ctrl && !alt && !shift && code === "NumpadEnter") { e.preventDefault(); return dispatch("dropMarker"); }

      // Multi-modifier combinations
      if (ctrl && alt && shift && low === "b") { e.preventDefault(); return dispatch("openBounceStemsDialog"); }
      if (ctrl && alt && !shift && key === "1") {
        e.preventDefault();
        commandsFocus = !commandsFocus;
        return dispatch("setCommandsFocus", { enabled: commandsFocus });
      }
      if (ctrl && alt && !shift && low === "b") { e.preventDefault(); return dispatch("openBounceDialog"); }
      if (ctrl && alt && !shift && low === "m") { e.preventDefault(); return dispatch("toggleNarrowMix"); }
      if (ctrl && alt && !shift && low === "g") { e.preventDefault(); return dispatch("toggleGridLines"); }
      if (ctrl && alt && !shift && code === "Tab") { e.preventDefault(); return dispatch("toggleTabToTransients"); }
      if (ctrl && alt && !shift && key === "[") { e.preventDefault(); return dispatch("adjustTrackHeight", { delta: -24 }); }
      if (ctrl && alt && !shift && key === "]") { e.preventDefault(); return dispatch("adjustTrackHeight", { delta: 24 }); }

      if (alt && shift && !ctrl && low === "i") { e.preventDefault(); return dispatch("openImportSessionDialog"); }
      if (alt && shift && !ctrl && low === "d") { e.preventDefault(); return dispatch("duplicateTrack"); }
      if (alt && shift && !ctrl && low === "c") { e.preventDefault(); return dispatch("clearAllClipLeds"); }
      if (alt && shift && !ctrl && low === "p") { e.preventDefault(); return dispatch("openPlaybackEngineDialog"); }
      if (alt && shift && !ctrl && (key === "3" || code === "Digit3")) { e.preventDefault(); return dispatch("consolidateClip"); }

      if (ctrl && shift && !alt && low === "l") { e.preventDefault(); return dispatch("toggleLoopPlayback"); }
      if (ctrl && shift && !alt && low === "p") { e.preventDefault(); return dispatch("toggleQuickPunch"); }
      if (ctrl && shift && !alt && low === "i") { e.preventDefault(); return dispatch("importAudioFiles"); }
      if (ctrl && shift && !alt && low === "n") { e.preventDefault(); return dispatch("openNewTracksDialog"); }
      if (ctrl && shift && !alt && low === "g") { e.preventDefault(); return dispatch("openGroupDialog"); }
      if (ctrl && shift && !alt && low === "z") { e.preventDefault(); return dispatch("redo"); }

      // Ctrl-only shortcuts
      if (ctrl && !alt && !shift) {
        if (code === "Space") { e.preventDefault(); return dispatch("toggleRecord"); }
        if (key === ".") { e.preventDefault(); return dispatch("abortRecord"); }
        if (code === "Enter") { e.preventDefault(); return dispatch("dropMarker"); }
        if (low === "o") { e.preventDefault(); return dispatch("reloadSession"); }
        if (low === "g") { e.preventDefault(); return dispatch("openGroupDialog"); }
        if (low === "e") { e.preventDefault(); return dispatch("splitClip"); }
        if (low === "h") { e.preventDefault(); return dispatch("healClip"); }
        if (low === "m") { e.preventDefault(); return dispatch("toggleClipMute"); }
        if (low === "d") { e.preventDefault(); return dispatch("duplicateClip"); }
        if (low === "f") { e.preventDefault(); return dispatch("openFadesDialog"); }
        if (low === "u") { e.preventDefault(); return dispatch("stripSilence"); }
        if (low === "z") { e.preventDefault(); return dispatch("undo"); }
        if (low === "y") { e.preventDefault(); return dispatch("redo"); }
        if (low === "k") { e.preventDefault(); return dispatch("toggleClick"); }
        if (key === "[") { e.preventDefault(); return dispatch("zoomOut"); }
        if (key === "]") { e.preventDefault(); return dispatch("zoomIn"); }
      }

      // Alt-only shortcuts
      if (alt && !ctrl && !shift) {
        if (low === "l") { e.preventDefault(); return dispatch("toggleLoopRecord"); }
        if (low === "r" || low === "a" || low === "f") { e.preventDefault(); return dispatch("zoomFitAll"); }
        if (low === "k") {
          e.preventDefault();
          commandsFocus = !commandsFocus;
          return dispatch("setCommandsFocus", { enabled: commandsFocus });
        }
        if (low === "c") { e.preventDefault(); return dispatch("clearAllClipLeds"); }
      }

      // Shift-only shortcuts (Track states + Inserts/Sends)
      if (shift && !ctrl && !alt) {
        if (code === "Space") { e.preventDefault(); return dispatch("toggleHalfSpeed"); }
        if (low === "r") { e.preventDefault(); return dispatch("toggleSelectedTrackArm"); }
        if (low === "i") { e.preventDefault(); return dispatch("toggleSelectedTrackInputMonitor"); }
        if (low === "s") { e.preventDefault(); return dispatch("toggleSelectedTrackSolo"); }
        if (low === "m") { e.preventDefault(); return dispatch("toggleSelectedTrackMute"); }
        if (low === "a") { e.preventDefault(); return dispatch("toggleAllInsertsBypass"); }
        if (low === "e") { e.preventDefault(); return dispatch("toggleCategoryBypass", { category: "EQ" }); }
        if (low === "c") { e.preventDefault(); return dispatch("toggleCategoryBypass", { category: "Dynamics" }); }
        if (low === "v") { e.preventDefault(); return dispatch("toggleCategoryBypass", { category: "Reverb" }); }
        if (low === "d") { e.preventDefault(); return dispatch("toggleCategoryBypass", { category: "Delay" }); }
        if (low === "q") { e.preventDefault(); return dispatch("toggleTrackSendsMute"); }
        if (key === "2" || key === "@") { e.preventDefault(); return dispatch("openQuickInsertSlot", { slot: 0 }); }
        if (key === "3" || key === "#") { e.preventDefault(); return dispatch("openQuickInsertSlot", { slot: 1 }); }
        if (key === "4" || key === "$") { e.preventDefault(); return dispatch("openQuickInsertSlot", { slot: 2 }); }
        if (key === "5" || key === "%") { e.preventDefault(); return dispatch("openQuickInsertSlot", { slot: 3 }); }
        if (low === "w") { e.preventDefault(); return dispatch("toggleSendBankView"); }
      }

      // Plain non-modifier keys
      if (!ctrl && !alt) {
        if (code === "Space" && !shift) { e.preventDefault(); return dispatch("togglePlay"); }
        if (key === "Enter" && !shift && code === "Enter") { e.preventDefault(); return dispatch("returnToZero"); }
        if ((key === "Delete" || key === "Backspace") && !shift) { e.preventDefault(); return dispatch("deleteClip"); }
        if (key === "`" && !shift) { e.preventDefault(); return dispatch("cycleEditMode"); }

        // Commands Keyboard Focus single-key operations
        if (commandsFocus) {
          if (shift && low === "z") { e.preventDefault(); return dispatch("redo"); }
          if (!shift) {
            if (/^[1-5]$/.test(key)) { e.preventDefault(); return dispatch("zoomPreset", { preset: Number(key) }); }
            if (key === "6") { e.preventDefault(); return dispatch("toggleQuickPunch"); }
            if (key === "7") { e.preventDefault(); return dispatch("toggleLoopPlayback"); }
            if (key === "8") { e.preventDefault(); return dispatch("toggleLoopRecord"); }
            if (key === "9") { e.preventDefault(); return dispatch("toggleCountoff"); }
            if (key === "0") { e.preventDefault(); return dispatch("toggleAllInsertsBypass"); }
            if (key === "-") { e.preventDefault(); return dispatch("cycleTrackView"); }
            if (low === "q") { e.preventDefault(); return dispatch("jumpSelectionStart"); }
            if (low === "w") { e.preventDefault(); return dispatch("jumpSelectionEnd"); }
            if (low === "e") { e.preventDefault(); return dispatch("zoomToggle"); }
            if (low === "r") { e.preventDefault(); return dispatch("zoomOut"); }
            if (low === "t") { e.preventDefault(); return dispatch("zoomIn"); }
            if (low === "a") { e.preventDefault(); return dispatch("trimStartToCursor"); }
            if (low === "s") { e.preventDefault(); return dispatch("trimEndToCursor"); }
            if (low === "d") { e.preventDefault(); return dispatch("fadeInToCursor"); }
            if (low === "f") { e.preventDefault(); return dispatch("openFadesDialog"); }
            if (low === "g") { e.preventDefault(); return dispatch("fadeOutFromCursor"); }
            if (low === "p") { e.preventDefault(); return dispatch("selectPrevTrack"); }
            if (key === ";") { e.preventDefault(); return dispatch("selectNextTrack"); }
            if (low === "l") { e.preventDefault(); return dispatch("jumpPrevClip"); }
            if (key === "'") { e.preventDefault(); return dispatch("jumpNextClip"); }
            if (low === "z") { e.preventDefault(); return dispatch("undo"); }
            if (low === "x") { e.preventDefault(); return dispatch("cutClip"); }
            if (low === "c") { e.preventDefault(); return dispatch("copyClip"); }
            if (low === "v") { e.preventDefault(); return dispatch("pasteClip"); }
            if (low === "b") { e.preventDefault(); return dispatch("splitClip"); }
            if (low === "n") { e.preventDefault(); return dispatch("toggleInsertionFollowsPlayback"); }
            if (low === "m") { e.preventDefault(); return dispatch("nudge", { deltaSec: -0.1 }); }
            if (key === ",") { e.preventDefault(); return dispatch("nudge", { deltaSec: -0.01 }); }
            if (key === ".") { e.preventDefault(); return dispatch("nudge", { deltaSec: 0.01 }); }
            if (key === "/") { e.preventDefault(); return dispatch("nudge", { deltaSec: 0.1 }); }
          }
        }
      }

      return false;
    }

    return {
      handleKeyDown,
      isCommandsFocusEnabled: function () { return commandsFocus; },
      setCommandsFocus: function (val) { commandsFocus = Boolean(val); },
      setEnabled: function (val) { enabled = Boolean(val); },
      getCatalog: function () { return PRO_TOOLS_SHORTCUTS_CATALOG.slice(); },
    };
  }

  return {
    PRO_TOOLS_SHORTCUTS_CATALOG: PRO_TOOLS_SHORTCUTS_CATALOG,
    createDawShortcutManager: createDawShortcutManager,
  };
});
