export interface ProToolsShortcutEntry {
  id: string;
  group: string;
  keys: string;
  label: string;
  action: string;
  requiresFocus?: boolean;
  browserReserved?: boolean;
}

export const PRO_TOOLS_SHORTCUTS_CATALOG: ProToolsShortcutEntry[] = [
  { id: 'focus.toggle', group: 'Commands Focus (a..z)', keys: 'Ctrl+Alt+1 / Alt+K', label: 'Toggle Commands Keyboard Focus (a..z)', action: 'toggleCommandsFocus' },
  { id: 'focus.z1', group: 'Commands Focus (a..z)', keys: '1', label: 'Zoom Preset 1 (Full Session Fit)', action: 'zoomPreset:1', requiresFocus: true },
  { id: 'focus.z2', group: 'Commands Focus (a..z)', keys: '2', label: 'Zoom Preset 2 (Section Overview)', action: 'zoomPreset:2', requiresFocus: true },
  { id: 'focus.z3', group: 'Commands Focus (a..z)', keys: '3', label: 'Zoom Preset 3 (Phrase Detail)', action: 'zoomPreset:3', requiresFocus: true },
  { id: 'focus.z4', group: 'Commands Focus (a..z)', keys: '4', label: 'Zoom Preset 4 (Transient Edit)', action: 'zoomPreset:4', requiresFocus: true },
  { id: 'focus.z5', group: 'Commands Focus (a..z)', keys: '5', label: 'Zoom Preset 5 (Raw PCM Sample)', action: 'zoomPreset:5', requiresFocus: true },
  { id: 'focus.qp', group: 'Commands Focus (a..z)', keys: '6', label: 'Toggle QuickPunch Mode', action: 'toggleQuickPunch', requiresFocus: true },
  { id: 'focus.lp', group: 'Commands Focus (a..z)', keys: '7', label: 'Toggle Loop Playback', action: 'toggleLoopPlayback', requiresFocus: true },
  { id: 'focus.lr', group: 'Commands Focus (a..z)', keys: '8', label: 'Toggle Loop Record', action: 'toggleLoopRecord', requiresFocus: true },
  { id: 'focus.co', group: 'Commands Focus (a..z)', keys: '9', label: 'Toggle Count-Off', action: 'toggleCountoff', requiresFocus: true },
  { id: 'focus.byp', group: 'Commands Focus (a..z)', keys: '0', label: 'Toggle All Inserts Bypass', action: 'toggleAllInsertsBypass', requiresFocus: true },
  { id: 'focus.r', group: 'Commands Focus (a..z)', keys: 'R / T', label: 'Zoom Out / Zoom In Horizontally', action: 'zoomIn', requiresFocus: true },
  { id: 'focus.e', group: 'Commands Focus (a..z)', keys: 'E', label: 'Zoom Toggle (Fit vs Restore)', action: 'zoomToggle', requiresFocus: true },
  { id: 'focus.as', group: 'Commands Focus (a..z)', keys: 'A / S', label: 'Trim Clip Start / End to Cursor', action: 'trimStartToCursor', requiresFocus: true },
  { id: 'focus.dfg', group: 'Commands Focus (a..z)', keys: 'D / F / G', label: 'Fade In / Batch Fades / Fade Out', action: 'openFadesDialog', requiresFocus: true },
  { id: 'focus.z', group: 'Commands Focus (a..z)', keys: 'Z / Shift+Z', label: 'Undo / Redo', action: 'undo', requiresFocus: true },
  { id: 'focus.xcvb', group: 'Commands Focus (a..z)', keys: 'X / C / V / B', label: 'Cut / Copy / Paste / Separate (Split)', action: 'splitClip', requiresFocus: true },
  { id: 'focus.n', group: 'Commands Focus (a..z)', keys: 'N', label: 'Toggle Insertion Follows Playback', action: 'toggleInsertionFollowsPlayback', requiresFocus: true },
  { id: 'focus.nudge', group: 'Commands Focus (a..z)', keys: 'M / , / . / /', label: 'Nudge Clip Earlier / Later', action: 'nudge:0.01', requiresFocus: true },

  { id: 'mouse.altWheel', group: 'Global Modifiers & Zoom', keys: 'Alt+Scroll', label: 'Cursor-Centered Zoom Down to 1 PCM Sample', action: 'zoomPreset:5' },
  { id: 'mouse.altShiftWheel', group: 'Global Modifiers & Zoom', keys: 'Alt+Shift+Scroll', label: 'Vertical Amplitude Zoom', action: 'zoomFitAll' },
  { id: 'mouse.shiftWheel', group: 'Global Modifiers & Zoom', keys: 'Shift+Scroll', label: 'Horizontal Timeline Scroll', action: 'zoomFitAll' },
  { id: 'mouse.altClick', group: 'Global Modifiers & Zoom', keys: 'Alt+Click', label: 'Reset Fader/Pan to 0 dB or Apply All', action: 'clearAllClipLeds' },
  { id: 'mouse.altShiftClick', group: 'Global Modifiers & Zoom', keys: 'Alt+Shift+Click', label: 'Apply Action to Selected Tracks', action: 'clearAllClipLeds' },

  { id: 'tr.play', group: 'Transport & Numpad', keys: 'Space / Numpad 0', label: 'Play / Stop Transport', action: 'togglePlay' },
  { id: 'tr.half', group: 'Transport & Numpad', keys: 'Shift+Space', label: 'Half-Speed Playback (0.5x)', action: 'toggleHalfSpeed' },
  { id: 'tr.rwff', group: 'Transport & Numpad', keys: 'Numpad 1 / Numpad 2', label: 'Rewind / Fast Forward Playhead', action: 'rewindOrFf' },
  { id: 'tr.rec', group: 'Transport & Numpad', keys: 'Ctrl+Space / F12 / Numpad 3', label: 'Record Arm Capture / Punch-In', action: 'toggleRecord' },
  { id: 'tr.loop', group: 'Transport & Numpad', keys: 'Ctrl+Shift+L / Numpad 4', label: 'Loop Playback Toggle', action: 'toggleLoopPlayback' },
  { id: 'tr.loopRec', group: 'Transport & Numpad', keys: 'Alt+L / Numpad 5', label: 'Loop Record Toggle', action: 'toggleLoopRecord' },
  { id: 'tr.quickPunch', group: 'Transport & Numpad', keys: 'Ctrl+Shift+P / Numpad 6', label: 'QuickPunch Mode Toggle', action: 'toggleQuickPunch' },
  { id: 'tr.click', group: 'Transport & Numpad', keys: 'Ctrl+K / Numpad 7', label: 'Metronome Click Toggle', action: 'toggleClick' },
  { id: 'tr.countoff', group: 'Transport & Numpad', keys: 'Numpad 8', label: 'Count-Off Pre-Roll Toggle', action: 'toggleCountoff' },
  { id: 'tr.midiMerge', group: 'Transport & Numpad', keys: 'Numpad 9', label: 'MIDI Merge / Overdub Toggle', action: 'toggleMidiMerge' },
  { id: 'tr.nudge', group: 'Transport & Numpad', keys: 'Numpad - / Numpad +', label: 'Nudge Selected Clip Earlier / Later by Grid', action: 'nudgeByGrid' },
  { id: 'tr.mkr', group: 'Transport & Numpad', keys: 'Numpad Enter / Ctrl+Enter', label: 'Drop Memory Location Marker', action: 'dropMarker' },
  { id: 'tr.recall', group: 'Transport & Numpad', keys: '. + [Number] + .', label: 'Recall Memory Location by Number', action: 'openMemoryLocationsDialog' },

  { id: 'mode.all', group: 'Edit Modes & Tools', keys: 'F1-F4 / Alt+1-4 / `', label: 'Shuffle / Slip / Spot / Grid Modes', action: 'cycleEditMode' },
  { id: 'mode.rel', group: 'Edit Modes & Tools', keys: 'Shift+F4', label: 'Relative Grid Mode', action: 'toggleRelativeGrid' },
  { id: 'tool.all', group: 'Edit Modes & Tools', keys: 'F5-F10 / Ctrl+1-7 / Esc', label: 'Zoomer / Trimmer / Selector / Grabber / Scrubber / Pencil / Smart', action: 'escapeOrCycleTool' },
  { id: 'view.grid', group: 'Edit Modes & Tools', keys: 'Ctrl+Alt+G', label: 'Show / Hide Edit Grid Lines', action: 'toggleShowGridLines' },

  { id: 'edit.rtz', group: 'Editing, Fades & Zoom', keys: 'Enter', label: 'Return to Session Start (00:00.000)', action: 'returnToZero' },
  { id: 'edit.split', group: 'Editing, Fades & Zoom', keys: 'Ctrl+E / Ctrl+H / Ctrl+D / Ctrl+M', label: 'Split / Heal / Duplicate / Mute Clip', action: 'splitClip' },
  { id: 'edit.fades', group: 'Editing, Fades & Zoom', keys: 'Ctrl+F', label: 'Batch Fades / Crossfade Dialog', action: 'openFadesDialog' },
  { id: 'edit.strip', group: 'Editing, Fades & Zoom', keys: 'Ctrl+U / Alt+Shift+3', label: 'Strip Silence / Consolidate Clip', action: 'consolidateClip' },
  { id: 'edit.trk', group: 'Editing, Fades & Zoom', keys: 'Shift+R / I / S / M', label: 'Track Record / Input / Solo / Mute', action: 'toggleSelectedTrackMute' },
  { id: 'edit.height', group: 'Editing, Fades & Zoom', keys: 'Ctrl+Alt+[ / Ctrl+Alt+]', label: 'Decrease / Increase Track Height', action: 'adjustTrackHeight' },
  { id: 'edit.fitWin', group: 'Editing, Fades & Zoom', keys: 'Ctrl+Alt+Home', label: 'Fit Tracks to Window Height', action: 'fitTracksToWindow' },
  { id: 'edit.del', group: 'Editing, Fades & Zoom', keys: 'Delete / Backspace', label: 'Delete Selected Clip', action: 'deleteClip' },

  { id: 'ins.byp', group: 'Inserts & Sends', keys: 'Shift+A / E / C / V / D / Q', label: 'Bypass All / EQ / Comp / Reverb / Delay Inserts or Mute Sends', action: 'toggleAllInsertsBypass' },
  { id: 'midi.qwerty', group: 'MIDI & Playlists', keys: 'Shift+K', label: 'Toggle QWERTY Musical Typing Keyboard', action: 'toggleQwertyMidi' },
  { id: 'midi.quantize', group: 'MIDI & Playlists', keys: 'Alt+0', label: 'Quantize MIDI Notes to Grid', action: 'quantizeSelectedMidi' },
  { id: 'pl.promote', group: 'MIDI & Playlists', keys: 'Alt+Up', label: 'Promote Playlist Selection to Main Playlist', action: 'promotePlaylistSelection' },

  { id: 'win.editMix', group: 'Menus, Windows & Dialogs', keys: 'Ctrl+=', label: 'Toggle Edit / Mix Window', action: 'toggleEditMix' },
  { id: 'win.narrow', group: 'Menus, Windows & Dialogs', keys: 'Ctrl+Alt+M', label: 'Toggle Narrow Mix Strips', action: 'toggleNarrowMix' },
  { id: 'win.newTrack', group: 'Menus, Windows & Dialogs', keys: 'Ctrl+Shift+N', label: 'New Tracks Dialog', action: 'openNewTracksDialog' },
  { id: 'win.dupTrack', group: 'Menus, Windows & Dialogs', keys: 'Alt+Shift+D', label: 'Duplicate Selected Track', action: 'duplicateSelectedTrack' },
  { id: 'win.bounce', group: 'Menus, Windows & Dialogs', keys: 'Ctrl+Alt+B', label: 'Bounce to Disk (24/32f WAV & Stems)', action: 'openBounceDialog' },
  { id: 'win.import', group: 'Menus, Windows & Dialogs', keys: 'Alt+Shift+I / Ctrl+Shift+I', label: 'Import Session Data / Import Audio Files', action: 'openImportSessionDialog' },
  { id: 'win.color', group: 'Menus, Windows & Dialogs', keys: 'Alt+Shift+L', label: 'Open Pro Tools 2021 Color Palette', action: 'openColorPaletteDialog' },
  { id: 'win.clearClip', group: 'Menus, Windows & Dialogs', keys: 'Alt+C', label: 'Clear Clip Peak Indicators', action: 'clearAllClipLeds' },
  { id: 'win.shortcuts', group: 'Menus, Windows & Dialogs', keys: 'F11 / ?', label: 'Keyboard Shortcuts Modal', action: 'openShortcutsModal' },
  { id: 'win.resW', group: 'Browser-Reserved Fallbacks', keys: 'Ctrl+W (Browser Reserved)', label: 'Close Active Studio Dialog', action: 'closeActiveDialog', browserReserved: true },
  { id: 'win.resN', group: 'Browser-Reserved Fallbacks', keys: 'Ctrl+N (Browser Reserved)', label: 'Reset Studio Session', action: 'resetSessionConfirm', browserReserved: true },
];

export function matchProToolsShortcut(
  e: KeyboardEvent,
  commandsFocus: boolean
): { action: string; payload?: Record<string, any> } | null {
  const target = e.target as HTMLElement | null;
  const tag = String(target?.tagName || '').toUpperCase();
  const inInput =
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    (tag === 'INPUT' && !['range', 'button', 'checkbox'].includes(String((target as HTMLInputElement).type || '').toLowerCase())) ||
    Boolean(target?.isContentEditable);

  const ctrl = Boolean(e.ctrlKey || e.metaKey);
  const alt = Boolean(e.altKey);
  const shift = Boolean(e.shiftKey);
  const key = String(e.key || '');
  const code = String(e.code || '');
  const low = key.toLowerCase();

  if (ctrl && !alt && !shift && (key === '=' || key === '+' || code === 'Equal')) return { action: 'toggleEditMix' };
  if (ctrl && !alt && !shift && low === 's') return { action: 'saveSession' };
  if (key === 'Escape') return { action: 'escapeOrCycleTool' };
  if (inInput) return null;

  if (ctrl && alt && !shift && key === '1') return { action: 'toggleCommandsFocus' };
  if (ctrl && alt && !shift && low === 'm') return { action: 'toggleNarrowMix' };
  if (ctrl && alt && !shift && low === 'b') return { action: 'openBounceDialog' };
  if (ctrl && alt && !shift && low === 'g') return { action: 'toggleShowGridLines' };
  if (ctrl && alt && !shift && key === '[') return { action: 'adjustTrackHeight', payload: { delta: -24 } };
  if (ctrl && alt && !shift && key === ']') return { action: 'adjustTrackHeight', payload: { delta: 24 } };
  if (ctrl && alt && !shift && code === 'Home') return { action: 'fitTracksToWindow' };
  if (alt && shift && !ctrl && low === 'i') return { action: 'openImportSessionDialog' };
  if (alt && shift && !ctrl && low === 'd') return { action: 'duplicateSelectedTrack' };
  if (alt && shift && !ctrl && low === 'l') return { action: 'openColorPaletteDialog' };
  if (alt && shift && !ctrl && low === 'p') return { action: 'openPlaybackEngineDialog' };
  if (alt && shift && !ctrl && (key === '3' || code === 'Digit3')) return { action: 'consolidateClip' };
  if (ctrl && shift && !alt && low === 'n') return { action: 'openNewTracksDialog' };
  if (ctrl && shift && !alt && low === 'i') return { action: 'importAudioFiles' };
  if (ctrl && shift && !alt && low === 'l') return { action: 'toggleLoopPlayback' };
  if (ctrl && shift && !alt && low === 'p') return { action: 'toggleQuickPunch' };
  if (ctrl && shift && !alt && low === 'z') return { action: 'redo' };

  if (code === 'F1' || (alt && !ctrl && !shift && low === '1')) return { action: 'setEditMode', payload: { mode: 'shuffle' } };
  if (code === 'F2' || (alt && !ctrl && !shift && low === '2')) return { action: 'setEditMode', payload: { mode: 'slip' } };
  if (code === 'F3' || (alt && !ctrl && !shift && low === '3')) return { action: 'setEditMode', payload: { mode: 'spot' } };
  if (shift && !ctrl && !alt && code === 'F4') return { action: 'toggleRelativeGrid' };
  if (code === 'F4' || (alt && !ctrl && !shift && low === '4')) return { action: 'setEditMode', payload: { mode: 'grid' } };
  if (code === 'F5' || (ctrl && !alt && !shift && key === '1')) return { action: 'setTool', payload: { tool: 'zoomer' } };
  if (code === 'F6' || (ctrl && !alt && !shift && key === '2')) return { action: 'setTool', payload: { tool: 'trimmer' } };
  if (code === 'F7' || (ctrl && !alt && !shift && key === '3')) return { action: 'setTool', payload: { tool: 'selector' } };
  if (code === 'F8' || (ctrl && !alt && !shift && key === '4')) return { action: 'setTool', payload: { tool: 'grabber' } };
  if (code === 'F9' || (ctrl && !alt && !shift && key === '5')) return { action: 'setTool', payload: { tool: 'scrubber' } };
  if (code === 'F10' || (ctrl && !alt && !shift && key === '6')) return { action: 'setTool', payload: { tool: 'pencil' } };
  if (ctrl && !alt && !shift && key === '7') return { action: 'setTool', payload: { tool: 'smart' } };
  if (code === 'F11' || (!ctrl && !alt && key === '?')) return { action: 'openShortcutsModal' };
  if (code === 'F12') return { action: 'toggleRecord' };

  // Numpad & Transport Windows
  if (ctrl && !alt && !shift && code === 'Numpad1') return { action: 'toggleTransportWindow' };
  if (ctrl && !alt && !shift && code === 'Numpad2') return { action: 'openSessionSetupDialog' };
  if (ctrl && !alt && !shift && code === 'Numpad3') return { action: 'openSystemUsageDialog' };
  if (ctrl && !alt && !shift && code === 'Numpad5') return { action: 'openMemoryLocationsDialog' };
  if (!ctrl && !alt && !shift) {
    if (code === 'Numpad0') return { action: 'togglePlay' };
    if (code === 'Numpad1') return { action: 'rewind' };
    if (code === 'Numpad2') return { action: 'fastForward' };
    if (code === 'Numpad3') return { action: 'toggleRecord' };
    if (code === 'Numpad4') return { action: 'toggleLoopPlayback' };
    if (code === 'Numpad5') return { action: 'toggleLoopRecord' };
    if (code === 'Numpad6') return { action: 'toggleQuickPunch' };
    if (code === 'Numpad7') return { action: 'toggleClick' };
    if (code === 'Numpad8') return { action: 'toggleCountoff' };
    if (code === 'Numpad9') return { action: 'toggleMidiMerge' };
    if (code === 'NumpadSubtract') return { action: 'nudgeByGrid', payload: { direction: -1 } };
    if (code === 'NumpadAdd') return { action: 'nudgeByGrid', payload: { direction: 1 } };
  }

  if (ctrl && !alt && !shift) {
    if (code === 'Space') return { action: 'toggleRecord' };
    if (low === 'z') return { action: 'undo' };
    if (low === 'y') return { action: 'redo' };
    if (low === 'e') return { action: 'splitClip' };
    if (low === 'h') return { action: 'healClip' };
    if (low === 'f') return { action: 'openFadesDialog' };
    if (low === 'd') return { action: 'duplicateClip' };
    if (low === 'm') return { action: 'toggleClipMute' };
    if (low === 'u') return { action: 'stripSilence' };
    if (low === 'k') return { action: 'toggleClick' };
    if (code === 'Enter') return { action: 'dropMarker' };
    if (key === '[') return { action: 'zoomOut' };
    if (key === ']') return { action: 'zoomIn' };
  }
  if (alt && !ctrl && !shift) {
    if (low === 'k') return { action: 'toggleCommandsFocus' };
    if (low === 'c') return { action: 'clearAllClipLeds' };
    if (low === 'l') return { action: 'toggleLoopRecord' };
    if (key === '0' || code === 'Digit0') return { action: 'quantizeSelectedMidi' };
    if (code === 'ArrowUp') return { action: 'promotePlaylistSelection' };
    if (low === 'r' || low === 'a' || low === 'f') return { action: 'zoomFitAll' };
  }
  if (shift && !ctrl && !alt) {
    if (code === 'Space') return { action: 'toggleHalfSpeed' };
    if (low === 'a') return { action: 'toggleAllInsertsBypass' };
    if (low === 'e') return { action: 'toggleCategoryBypass', payload: { category: 'EQ' } };
    if (low === 'c') return { action: 'toggleCategoryBypass', payload: { category: 'Dynamics' } };
    if (low === 'v') return { action: 'toggleCategoryBypass', payload: { category: 'Reverb' } };
    if (low === 'd') return { action: 'toggleCategoryBypass', payload: { category: 'Delay' } };
    if (low === 'q') return { action: 'toggleTrackSendsMute' };
    if (low === 'k') return { action: 'toggleQwertyMidi' };
    if (low === 'm') return { action: 'toggleSelectedTrackMute' };
    if (low === 's') return { action: 'toggleSelectedTrackSolo' };
    if (low === 'r') return { action: 'toggleSelectedTrackArm' };
    if (low === 'i') return { action: 'toggleSelectedTrackInputMonitor' };
    if (key === '2' || key === '@') return { action: 'openQuickInsertSlot', payload: { slot: 0 } };
    if (key === '3' || key === '#') return { action: 'openQuickInsertSlot', payload: { slot: 1 } };
    if (key === '4' || key === '$') return { action: 'openQuickInsertSlot', payload: { slot: 2 } };
    if (key === '5' || key === '%') return { action: 'openQuickInsertSlot', payload: { slot: 3 } };
    if (low === 'w') return { action: 'toggleSendBankView' };
  }
  if (!ctrl && !alt) {
    if (code === 'Space' && !shift) return { action: 'togglePlay' };
    if (code === 'Numpad0') return { action: 'togglePlay' };
    if (code === 'NumpadEnter') return { action: 'dropMarker' };
    if (code === 'Enter' && !shift) return { action: 'returnToZero' };
    if ((key === 'Delete' || key === 'Backspace') && !shift) return { action: 'deleteClip' };
    if (key === '`' && !shift) return { action: 'cycleEditMode' };
    if (commandsFocus) {
      if (shift && low === 'z') return { action: 'redo' };
      if (!shift) {
        if (/^[1-5]$/.test(key)) return { action: 'zoomPreset', payload: { preset: Number(key) } };
        if (key === '6') return { action: 'toggleQuickPunch' };
        if (key === '7') return { action: 'toggleLoopPlayback' };
        if (key === '8') return { action: 'toggleLoopRecord' };
        if (key === '9') return { action: 'toggleCountoff' };
        if (key === '0') return { action: 'toggleAllInsertsBypass' };
        if (low === 'r') return { action: 'zoomOut' };
        if (low === 't') return { action: 'zoomIn' };
        if (low === 'e') return { action: 'zoomToggle' };
        if (low === 'a') return { action: 'trimStartToCursor' };
        if (low === 's') return { action: 'trimEndToCursor' };
        if (low === 'd') return { action: 'fadeInToCursor' };
        if (low === 'f') return { action: 'openFadesDialog' };
        if (low === 'g') return { action: 'fadeOutFromCursor' };
        if (low === 'q') return { action: 'jumpSelectionStart' };
        if (low === 'w') return { action: 'jumpSelectionEnd' };
        if (low === 'z') return { action: 'undo' };
        if (low === 'x') return { action: 'cutClip' };
        if (low === 'c') return { action: 'copyClip' };
        if (low === 'v') return { action: 'pasteClip' };
        if (low === 'b') return { action: 'splitClip' };
        if (low === 'n') return { action: 'toggleInsertionFollowsPlayback' };
        if (key === ',') return { action: 'nudge', payload: { deltaSec: -0.01 } };
        if (key === '.') return { action: 'nudge', payload: { deltaSec: 0.01 } };
      }
    }
  }
  return null;
}
