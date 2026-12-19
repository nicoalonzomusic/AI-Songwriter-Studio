import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  computePlaybackStartTime,
  createSelectionSeekGuard,
  evaluateSelectionPlaybackBoundary,
  normalizeMainSelection,
  type MainInstrumentalRangeSelection,
  type MainSelectionSeekGuard,
} from '../MainInstrumentalPlayerModals';

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// ---------------------------------------------------------------------------
// 1. Default Font Size = Large + Extra Large option (Cloud + Windows)
// ---------------------------------------------------------------------------
{
  const appTsx = read('src/App.tsx');
  assert.match(
    appTsx,
    /useState<LyricsFontSizeMode>\('large'\)/,
    'Cloud Preview Lyric Sheet default fontSizeMode must be large'
  );
  assert.match(
    appTsx,
    /fontSizeMode === 'xlarge'\s*\?\s*'text-\[22px\] leading-\[1\.9\]'/,
    'Cloud Preview must render xlarge noticeably larger than large (17px)'
  );
  assert.match(
    appTsx,
    /'text-\[17px\] leading-\[1\.85\]'/,
    'Cloud Preview large size should remain 17px'
  );

  const menuBarTsx = read('src/LyricsTopMenuBar.tsx');
  assert.match(
    menuBarTsx,
    /export type LyricsFontSizeMode = 'compact' \| 'standard' \| 'large' \| 'xlarge';/,
    'LyricsFontSizeMode must include xlarge'
  );
  assert.match(
    menuBarTsx,
    /Editor Text: Extra Large/,
    'Options menu must include Editor Text: Extra Large'
  );

  const winDash = read('windows_app/app/static/session_dashboard.js');
  assert.match(
    winDash,
    /fontSize:\s*readStrPref\(FONT_SIZE_STORAGE_KEY,\s*"large"\)/,
    'Windows app default font size must be large'
  );
  assert.match(
    winDash,
    /\["compact",\s*"standard",\s*"large",\s*"xlarge"\]/,
    'Windows app applyFontSizeClass must support xlarge'
  );
  assert.match(
    winDash,
    /Editor Size: Extra Large/,
    'Windows app Options menu must include Editor Size: Extra Large'
  );

  const winHtml = read('windows_app/app/static/index.html');
  assert.match(
    winHtml,
    /<option value="large" selected>Large/,
    'Windows app Preferences font size dropdown must select Large by default'
  );
  assert.match(
    winHtml,
    /<option value="xlarge">Extra Large/,
    'Windows app Preferences font size dropdown must include Extra Large'
  );

  const winCss = read('windows_app/app/static/styles.css');
  assert.match(
    winCss,
    /body\.lyrics-font-xlarge \.lyrics-textarea\s*\{\s*font-size:\s*23px\s*!important;/,
    'Windows app Extra Large CSS must be realistically larger than Large (18px)'
  );
}

// ---------------------------------------------------------------------------
// 2. Async-Seek Stuck Playback Regression Simulation (Loop Off & Loop On)
// ---------------------------------------------------------------------------
interface SimAudioState {
  currentTime: number;
  paused: boolean;
  ended: boolean;
  seeking: boolean;
  duration: number;
  isPlayingUi: boolean;
  loopActive: boolean;
  selection: MainInstrumentalRangeSelection | null;
  seekGuard: MainSelectionSeekGuard | null;
  loopSeekCalls: number;
  pauseCalls: number;
}

function simPressPlayOrSpace(s: SimAudioState, nowMs: number) {
  if (!s.paused && !s.ended) {
    s.paused = true;
    s.isPlayingUi = false;
    s.seekGuard = null;
    return;
  }
  const startAt = computePlaybackStartTime(s.currentTime, s.duration, s.selection, s.loopActive);
  s.seekGuard = createSelectionSeekGuard(startAt, s.selection, s.duration, nowMs);
  s.paused = false;
  s.ended = false;
  s.isPlayingUi = true;
  // Simulate async browser seek: s.currentTime stays STALE at old position until seek completes!
}

function simFrame(s: SimAudioState, nowMs: number) {
  if (s.paused) return;
  const evalRes = evaluateSelectionPlaybackBoundary({
    currentTimeSec: s.currentTime,
    durationSec: s.duration,
    selection: s.selection,
    loopActive: s.loopActive,
    seeking: s.seeking,
    seekGuard: s.seekGuard,
    nowMs,
  });
  s.seekGuard = evalRes.nextSeekGuard;
  if (evalRes.action === 'loop_to_start') {
    s.loopSeekCalls += 1;
    // Note: intentionally leave s.currentTime stale at endSec for next frames to test async seek guard!
  } else if (evalRes.action === 'stop_at_end') {
    s.pauseCalls += 1;
    s.paused = true;
    s.isPlayingUi = false;
    s.currentTime = evalRes.targetSec;
  }
}

// 2A. Loop Off: play [10, 20] -> finishes at 20 -> restart 5 times with 3 frames stale seek latency
{
  const s: SimAudioState = {
    currentTime: 10,
    paused: true,
    ended: false,
    seeking: false,
    duration: 120,
    isPlayingUi: false,
    loopActive: false,
    selection: { startSec: 10, endSec: 20 },
    seekGuard: null,
    loopSeekCalls: 0,
    pauseCalls: 0,
  };
  let t = 1000;
  for (let cycle = 1; cycle <= 5; cycle++) {
    simPressPlayOrSpace(s, t);
    assert.equal(s.paused, false, `Cycle ${cycle}: pressing Play/Space must start playback`);
    assert.equal(s.isPlayingUi, true, `Cycle ${cycle}: UI must report playing`);

    // 3 stale frames where browser STILL reports currentTime = 20 (before async seek lands!)
    for (let f = 0; f < 3; f++) {
      t += 16;
      simFrame(s, t);
      assert.equal(
        s.paused,
        false,
        `Cycle ${cycle} frame ${f}: stale pre-seek currentTime=${s.currentTime} must NOT instantly re-pause!`
      );
    }

    // Async seek lands inside selection
    s.currentTime = 10.03;
    t += 16;
    simFrame(s, t);
    assert.equal(s.seekGuard, null, `Cycle ${cycle}: seek guard must clear once seek lands inside selection`);
    assert.equal(s.paused, false, `Cycle ${cycle}: must stay playing inside selection`);

    // Reaches end of selection
    s.currentTime = 20.0;
    t += 10000;
    simFrame(s, t);
    assert.equal(s.paused, true, `Cycle ${cycle}: Loop Off must stop cleanly at selection end`);
    assert.equal(s.isPlayingUi, false, `Cycle ${cycle}: UI must stop at selection end`);
    assert.equal(s.currentTime, 20.0, `Cycle ${cycle}: playhead parks at selection end`);
  }
  assert.equal(s.pauseCalls, 5, 'Should have stopped cleanly exactly once per cycle');
}

// 2B. Loop Off: selection dragged ALL THE WAY to track end [10, 120] where audio.ended = true
{
  const s: SimAudioState = {
    currentTime: 120,
    paused: true,
    ended: true,
    seeking: false,
    duration: 120,
    isPlayingUi: false,
    loopActive: false,
    selection: { startSec: 10, endSec: 120 },
    seekGuard: null,
    loopSeekCalls: 0,
    pauseCalls: 0,
  };
  let t = 2000;
  simPressPlayOrSpace(s, t);
  assert.equal(s.paused, false);
  assert.equal(s.ended, false);
  // Stale currentTime = 120 for 2 frames while seeking to 10
  simFrame(s, (t += 16));
  simFrame(s, (t += 16));
  assert.equal(s.paused, false, 'Must NOT lock up when selection ends at track duration');
  s.currentTime = 10.05;
  simFrame(s, (t += 16));
  assert.equal(s.seekGuard, null);
  assert.equal(s.paused, false);
}

// 2C. Loop On (HTML audio fallback): selection [10, 20] loops without hammering seeks during async seek
{
  const s: SimAudioState = {
    currentTime: 20.0,
    paused: false,
    ended: false,
    seeking: false,
    duration: 120,
    isPlayingUi: true,
    loopActive: true,
    selection: { startSec: 10, endSec: 20 },
    seekGuard: null,
    loopSeekCalls: 0,
    pauseCalls: 0,
  };
  let t = 5000;
  for (let loopIdx = 1; loopIdx <= 5; loopIdx++) {
    s.currentTime = 20.0;
    simFrame(s, (t += 16));
    assert.equal(s.loopSeekCalls, loopIdx, `Loop ${loopIdx}: must issue exactly ONE seek back to startSec`);
    assert.equal(s.paused, false, `Loop ${loopIdx}: Loop On must never pause`);

    // 3 stale frames while browser finishes seeking back to 10
    for (let f = 0; f < 3; f++) {
      simFrame(s, (t += 16));
      assert.equal(
        s.loopSeekCalls,
        loopIdx,
        `Loop ${loopIdx} frame ${f}: must NOT spam seek while stale pre-seek currentTime=${s.currentTime}`
      );
    }

    // Browser lands at 10.02
    s.currentTime = 10.02;
    simFrame(s, (t += 16));
    assert.equal(s.seekGuard, null, `Loop ${loopIdx}: guard clears once loop seek lands`);
  }
}

// 2D. Tiny 40ms selection [10.00, 10.04] never deadlocks
{
  const tinySel = normalizeMainSelection({ startSec: 10.0, endSec: 10.04 }, 120);
  assert.ok(tinySel);
  const guard = createSelectionSeekGuard(10.0, tinySel, 120, 1000);
  assert.ok(guard, 'Tiny valid selection must create seek guard');
  const stale = evaluateSelectionPlaybackBoundary({
    currentTimeSec: 10.04,
    durationSec: 120,
    selection: tinySel,
    loopActive: false,
    seekGuard: guard,
    nowMs: 1016,
  });
  assert.equal(stale.action, 'none', 'Tiny selection stale end timestamp must be suppressed while seeking');
  const landed = evaluateSelectionPlaybackBoundary({
    currentTimeSec: 10.01,
    durationSec: 120,
    selection: tinySel,
    loopActive: false,
    seekGuard: stale.nextSeekGuard,
    nowMs: 1032,
  });
  assert.equal(landed.nextSeekGuard, null, 'Tiny selection guard must clear once seek lands at 10.01');
  const ended = evaluateSelectionPlaybackBoundary({
    currentTimeSec: 10.04,
    durationSec: 120,
    selection: tinySel,
    loopActive: false,
    seekGuard: landed.nextSeekGuard,
    nowMs: 1064,
  });
  assert.equal(ended.action, 'stop_at_end', 'Tiny selection must stop cleanly once end is reached again');
}

// 2E. Switch Loop Off -> ends at 20 -> switch Loop On -> press Play/Space -> restarts at 10 -> clear selection -> plays full track
{
  const s: SimAudioState = {
    currentTime: 20.0,
    paused: true,
    ended: false,
    seeking: false,
    duration: 120,
    isPlayingUi: false,
    loopActive: true, // switched ON after Loop Off finished
    selection: { startSec: 10, endSec: 20 },
    seekGuard: null,
    loopSeekCalls: 0,
    pauseCalls: 0,
  };
  let t = 9000;
  simPressPlayOrSpace(s, t);
  assert.equal(s.paused, false);
  simFrame(s, (t += 16)); // stale 20.0
  assert.equal(s.loopSeekCalls, 0, 'Must not immediately re-seek while initial start seek settles');
  s.currentTime = 10.04;
  simFrame(s, (t += 16));
  assert.equal(s.seekGuard, null);
  // Clear selection
  s.selection = null;
  s.currentTime = 50;
  simFrame(s, (t += 16));
  assert.equal(s.paused, false);
  assert.equal(s.seekGuard, null);
}

// ---------------------------------------------------------------------------
// 3. Static Wiring Verification: Rhyme Helper + Full Session Context + Playback Guard
// ---------------------------------------------------------------------------
{
  const serverTs = read('server.ts');
  assert.match(serverTs, /app\.post\('\/api\/preview\/rhyme-helper'/, 'server.ts must expose /api/preview/rhyme-helper');
  assert.match(serverTs, /const rhymeModel = 'gemini-helium';/, 'Rhyme Helper must use gemini-helium');
  assert.match(serverTs, /interactions\.create\(/, 'Rhyme Helper must use Gemini Interactions API');
  assert.match(serverTs, /fullSessionTieInNote/, 'Default AI actions including right-click Generate next line must reinforce full session context');
  assert.match(serverTs, /DO NOT REPEAT ANY OF THESE PREVIOUSLY SHOWN SUGGESTIONS/, 'Rhyme Helper must pass excludeList for fresh refresh batches');

  const menuBarTsx = read('src/LyricsTopMenuBar.tsx');
  assert.match(menuBarTsx, /\/api\/preview\/rhyme-helper/, 'LyricsTopMenuBar must call AI rhyme-helper endpoint');
  assert.match(menuBarTsx, /invisible whitespace-pre pointer-events-none/, 'Rhyme Helper input must auto-expand with hidden mirror span');
  assert.match(menuBarTsx, /aria-label="Refresh rhyme suggestions"/, 'Rhyme Helper must render far-right refresh button once text is entered');
  assert.match(
    menuBarTsx,
    /enteredRhymeText = rhymeInput\.trim\(\);[\s\S]*enteredRhymeText\.length > 0 && \(\s*<button/,
    'Refresh button must appear once text is entered in the input rectangle'
  );

  const appTsx = read('src/App.tsx');
  assert.match(appTsx, /rhymeSessionContext=\{\{/, 'App.tsx must pass full rhymeSessionContext to LyricsTopMenuBar');
  assert.match(appTsx, /evaluateSelectionPlaybackBoundary\(/, 'App.tsx must use evaluateSelectionPlaybackBoundary in playback sync');
  assert.match(appTsx, /handleToggleMainLoop/, 'App.tsx must use shared handleToggleMainLoop for both footer and fullscreen Loop toggles');

  const winServer = read('windows_app/app/server.py');
  assert.match(winServer, /if path == "\/api\/ai\/rhymes":/, 'Windows app server must expose /api/ai/rhymes');
}

console.log('ALL RHYME HELPER, FONT SIZE & PLAYBACK FIX TESTS PASSED!');
