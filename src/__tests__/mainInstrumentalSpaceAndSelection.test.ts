import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  MIN_MAIN_SELECTION_SEC,
  computeGaplessLivePosition,
  computePlaybackStartTime,
  computeWaveformRangeSelection,
  isTextTypingElement,
  normalizeMainSelection,
  shouldToggleMainPlaybackOnSpace,
} from '../MainInstrumentalPlayerModals';
import { getGridStepSec } from '../audioAnalysis';

function makeEl(
  tagName: string,
  opts?: { type?: string; isContentEditable?: boolean; contenteditable?: string | null; role?: string }
) {
  return {
    tagName,
    type: opts?.type,
    isContentEditable: Boolean(opts?.isContentEditable),
    getAttribute: (name: string) => {
      if (name === 'type') return opts?.type ?? null;
      if (name === 'contenteditable') return opts?.contenteditable ?? null;
      if (name === 'role') return opts?.role ?? null;
      return null;
    },
    closest: (sel: string) => {
      if (opts?.role === 'textbox' && sel.includes('role="textbox"')) return {};
      if ((opts?.contenteditable === '' || opts?.contenteditable === 'true') && sel.includes('contenteditable')) {
        return {};
      }
      return null;
    },
  } as unknown as EventTarget;
}

// 1. Typing element classification
assert.equal(isTextTypingElement(makeEl('TEXTAREA')), true, 'Lyrics sheet textarea must be treated as typing');
assert.equal(isTextTypingElement(makeEl('SELECT')), true, 'Select must be treated as typing');
assert.equal(isTextTypingElement(makeEl('INPUT', { type: 'text' })), true, 'Text input must be treated as typing');
assert.equal(isTextTypingElement(makeEl('INPUT', { type: 'search' })), true, 'Search input must be treated as typing');
assert.equal(isTextTypingElement(makeEl('INPUT', { type: 'number' })), true, 'Number input must be treated as typing');
assert.equal(isTextTypingElement(makeEl('INPUT', { type: 'range' })), false, 'Volume range slider must NOT block spacebar play/pause');
assert.equal(isTextTypingElement(makeEl('INPUT', { type: 'checkbox' })), false, 'Checkbox must NOT block spacebar play/pause');
assert.equal(isTextTypingElement(makeEl('BUTTON')), false, 'Button focus must NOT block spacebar play/pause');
assert.equal(isTextTypingElement(makeEl('DIV')), false, 'Div focus must NOT block spacebar play/pause');
assert.equal(isTextTypingElement(makeEl('DIV', { isContentEditable: true })), true, 'contentEditable must block spacebar');
assert.equal(isTextTypingElement(makeEl('DIV', { contenteditable: 'true' })), true, 'contenteditable="true" must block spacebar');
assert.equal(isTextTypingElement(makeEl('DIV', { role: 'textbox' })), true, 'role="textbox" must block spacebar');
assert.equal(isTextTypingElement(null), false);

// 2. Smart Spacebar toggle rules
const baseSpace = {
  key: ' ',
  code: 'Space',
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  repeat: false,
  inLyricsSection: true,
  hasMainAudio: true,
  mainInstFullscreenOpen: false,
  blockedByModal: false,
  target: makeEl('DIV'),
  activeElement: makeEl('BODY'),
};

assert.equal(shouldToggleMainPlaybackOnSpace(baseSpace), true, 'Spacebar on background in Lyrics with audio loaded must play/pause');
assert.equal(
  shouldToggleMainPlaybackOnSpace({ ...baseSpace, target: makeEl('BUTTON'), activeElement: makeEl('BUTTON') }),
  true,
  'Spacebar after clicking Play/Loop/Grid button must toggle playback instead of double-clicking button'
);
assert.equal(
  shouldToggleMainPlaybackOnSpace({ ...baseSpace, target: makeEl('INPUT', { type: 'range' }), activeElement: makeEl('INPUT', { type: 'range' }) }),
  true,
  'Spacebar after adjusting Volume slider must toggle playback'
);
assert.equal(
  shouldToggleMainPlaybackOnSpace({ ...baseSpace, target: makeEl('TEXTAREA'), activeElement: makeEl('TEXTAREA') }),
  false,
  'Spacebar while typing in ANY Lyrics sheet textarea must insert a space'
);
assert.equal(
  shouldToggleMainPlaybackOnSpace({ ...baseSpace, target: makeEl('DIV'), activeElement: makeEl('TEXTAREA') }),
  false,
  'Spacebar when activeElement is a Lyrics sheet textarea must insert a space'
);
assert.equal(
  shouldToggleMainPlaybackOnSpace({ ...baseSpace, target: makeEl('INPUT', { type: 'text' }), activeElement: makeEl('INPUT', { type: 'text' }) }),
  false,
  'Spacebar while typing in Song title / BPM / Key / sheet title input must insert a space'
);
assert.equal(
  shouldToggleMainPlaybackOnSpace({ ...baseSpace, hasMainAudio: false }),
  false,
  'Spacebar with no Main Instrumental uploaded must not trigger'
);
assert.equal(
  shouldToggleMainPlaybackOnSpace({ ...baseSpace, inLyricsSection: false }),
  false,
  'Spacebar outside Lyrics section must not trigger Main Instrumental toggle'
);
assert.equal(
  shouldToggleMainPlaybackOnSpace({ ...baseSpace, blockedByModal: true }),
  false,
  'Spacebar while blocking modal is open must not trigger'
);
assert.equal(shouldToggleMainPlaybackOnSpace({ ...baseSpace, repeat: true }), false, 'Held Spacebar repeat must be ignored');
assert.equal(shouldToggleMainPlaybackOnSpace({ ...baseSpace, ctrlKey: true }), false, 'Ctrl+Space must be ignored');
assert.equal(shouldToggleMainPlaybackOnSpace({ ...baseSpace, metaKey: true }), false, 'Cmd+Space must be ignored');
assert.equal(shouldToggleMainPlaybackOnSpace({ ...baseSpace, altKey: true }), false, 'Alt+Space must be ignored');
assert.equal(shouldToggleMainPlaybackOnSpace({ ...baseSpace, key: 'a', code: 'KeyA' }), false, 'Non-space key must be ignored');

// Main Instrumental Fullscreen Preview special case: background Lyrics textarea focus must NOT block playback!
const bgSheetTextarea = makeEl('TEXTAREA');
const insideBpmInput = makeEl('INPUT', { type: 'text' });
assert.equal(
  shouldToggleMainPlaybackOnSpace({
    ...baseSpace,
    mainInstFullscreenOpen: true,
    target: bgSheetTextarea,
    activeElement: bgSheetTextarea,
    isElementInsideMainInstModal: (node) => node === insideBpmInput,
  }),
  true,
  'In Main Instrumental fullscreen preview, background Lyrics textarea must NOT block Spacebar playback'
);
assert.equal(
  shouldToggleMainPlaybackOnSpace({
    ...baseSpace,
    mainInstFullscreenOpen: true,
    target: insideBpmInput,
    activeElement: insideBpmInput,
    isElementInsideMainInstModal: (node) => node === insideBpmInput,
  }),
  false,
  'In Main Instrumental fullscreen preview, typing inside fullscreen BPM/Key/Marker input must still insert a space'
);

// 3. Range selection normalization & free drag (both left-to-right and right-to-left)
assert.equal(normalizeMainSelection(null, 120), null);
assert.deepEqual(normalizeMainSelection({ startSec: 25, endSec: 10 }, 120), { startSec: 10, endSec: 25 });
assert.deepEqual(normalizeMainSelection({ startSec: -5, endSec: 200 }, 120), { startSec: 0, endSec: 120 });
assert.equal(normalizeMainSelection({ startSec: 10, endSec: 10 + MIN_MAIN_SELECTION_SEC * 0.5 }, 120), null);
assert.equal(normalizeMainSelection({ startSec: NaN, endSec: 10 }, 120), null);

assert.deepEqual(
  computeWaveformRangeSelection(12.34, 24.56, 180, { gridSnap: false, bpm: 120, gridDivision: '1/4' }),
  { startSec: 12.34, endSec: 24.56 }
);
assert.deepEqual(
  computeWaveformRangeSelection(24.56, 12.34, 180, { gridSnap: false, bpm: 120, gridDivision: '1/4' }),
  { startSec: 12.34, endSec: 24.56 },
  'Right-to-left drag must normalize start < end'
);

// 4. Grid snapping on drag-highlight when Grid is ON in fullscreen preview
// At 120 BPM, 1/4 = 0.5s, 1/2 = 1.0s, 1/1 (bar) = 2.0s, 1/8 = 0.25s, 1/16 = 0.125s
assert.equal(getGridStepSec(120, '1/4'), 0.5);
const snappedQuarter = computeWaveformRangeSelection(1.18, 4.31, 60, {
  gridSnap: true,
  bpm: 120,
  gridDivision: '1/4',
  gridOriginSec: 0,
});
assert.deepEqual(snappedQuarter, { startSec: 1, endSec: 4.5 }, '1/4 grid snap must lock both edges to nearest beat');

const snappedHalf = computeWaveformRangeSelection(1.2, 7.6, 60, {
  gridSnap: true,
  bpm: 120,
  gridDivision: '1/2',
  gridOriginSec: 0.15,
});
assert.deepEqual(
  snappedHalf,
  { startSec: 1.15, endSec: 7.15 },
  '1/2 grid snap must respect custom gridOriginSec phase anchor'
);

const snappedEighth = computeWaveformRangeSelection(2.33, 5.19, 60, {
  gridSnap: true,
  bpm: 120,
  gridDivision: '1/8',
  gridOriginSec: 0,
});
assert.deepEqual(snappedEighth, { startSec: 2.25, endSec: 5.25 }, '1/8 grid snap must lock to 0.25s steps at 120 BPM');

const snappedSixteenth = computeWaveformRangeSelection(2.04, 2.31, 60, {
  gridSnap: true,
  bpm: 120,
  gridDivision: '1/16',
  gridOriginSec: 0,
});
assert.deepEqual(snappedSixteenth, { startSec: 2.0, endSec: 2.25 }, '1/16 grid snap must lock to 0.125s steps at 120 BPM');

const sameGridLine = computeWaveformRangeSelection(1.05, 1.15, 60, {
  gridSnap: true,
  bpm: 120,
  gridDivision: '1/4',
  gridOriginSec: 0,
});
assert.equal(sameGridLine, null, 'Drag snapping both edges onto the same grid line must not create a 0-length selection');

// 5. Playback start/resume & gapless loop position math
assert.equal(computePlaybackStartTime(0, 180, null, false), 0);
assert.equal(computePlaybackStartTime(17.4, 180, null, false), 17.4, 'Must resume where last paused');
assert.equal(computePlaybackStartTime(179.99, 180, null, false), 0, 'At track end must restart from 0');
assert.equal(computePlaybackStartTime(0, 180, { startSec: 10, endSec: 20 }, false), 10, 'Play from before selection jumps to selection start');
assert.equal(computePlaybackStartTime(35, 180, { startSec: 10, endSec: 20 }, false), 10, 'Play from after selection jumps to selection start');
assert.equal(computePlaybackStartTime(14.5, 180, { startSec: 10, endSec: 20 }, false), 14.5, 'Pause inside selection resumes inside selection');
assert.equal(computePlaybackStartTime(19.99, 180, { startSec: 10, endSec: 20 }, true), 10, 'At selection end restarts at selection start');

// Gapless loop strictly wraps inside [loopStart, loopEnd]
assert.ok(Math.abs(computeGaplessLivePosition(10, 0, 10, 20) - 10) < 1e-6);
assert.ok(Math.abs(computeGaplessLivePosition(10, 3.5, 10, 20) - 13.5) < 1e-6);
assert.ok(Math.abs(computeGaplessLivePosition(10, 10, 10, 20) - 10) < 1e-6);
assert.ok(Math.abs(computeGaplessLivePosition(10, 27.25, 10, 20) - 17.25) < 1e-6);
assert.ok(Math.abs(computeGaplessLivePosition(14, 8, 10, 20) - 12) < 1e-6);
// Full-track loop when selection cleared
assert.ok(Math.abs(computeGaplessLivePosition(35, 100, 0, 120) - 15) < 1e-6);

// 6. Verify wiring in App.tsx, MainInstrumentalPlayerModals.tsx, and windows_app/app/static/app.js
const root = path.resolve(process.cwd());
const appTsx = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf-8');
const modalsTsx = fs.readFileSync(path.join(root, 'src/MainInstrumentalPlayerModals.tsx'), 'utf-8');
const winAppJs = fs.readFileSync(path.join(root, 'windows_app/app/static/app.js'), 'utf-8');

assert.ok(appTsx.includes('shouldToggleMainPlaybackOnSpace('), 'App.tsx must wire smart Spacebar handler');
assert.ok(appTsx.includes('toggleMainAudioPlayRef.current()'), 'App.tsx Spacebar must use non-stale ref');
assert.ok(appTsx.includes('enableRangeSelection={true}'), 'App.tsx must enable drag-highlight on Main Instrumental waveforms');
assert.ok(appTsx.includes('handleMainSelectionCommit'), 'App.tsx must commit/clear waveform range selection');
assert.ok(appTsx.includes('srcNode.loopStart = loopStart'), 'Gapless loop must use selected loopStart');
assert.ok(appTsx.includes('srcNode.loopEnd = Math.min(dur, Math.max(loopStart + 0.001, loopEnd))'), 'Gapless loop must use selected loopEnd');
assert.ok(modalsTsx.includes('const shouldSnap = !compact && gridActive && Boolean(effBpm)'), 'Fullscreen waveform drag-highlight must snap when Grid is ON');
assert.ok(winAppJs.includes('toggleMainInstrumentalPlayRef();'), 'Windows app must also toggle Main Instrumental on Spacebar outside typing');
assert.ok(modalsTsx.includes('z-[10015]'), 'MainInstrumentalFullscreenModal must stack above the z-[9999] top menu and Rhyme Zone bars');
assert.ok(modalsTsx.includes('z-[10025]'), 'MarkerEditorModal must stack above MainInstrumentalFullscreenModal');
assert.ok(modalsTsx.includes('title="BPM"'), 'Set BPM button in Main Instrumental fullscreen preview must have tooltip "BPM"');
assert.ok(modalsTsx.includes('title="Key"'), 'Set Key button in Main Instrumental fullscreen preview must have tooltip "Key"');

console.log('Main Instrumental Spacebar + Range Selection + Grid Snap tests: ALL PASSED');
