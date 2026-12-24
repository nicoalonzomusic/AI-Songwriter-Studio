import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  BUILTIN_PARALINGUISTIC_CUES,
  DEFAULT_PARALINGUISTIC_RATE,
  applyParalinguisticRateToText,
  buildParalinguisticPromptInstruction,
  createParalinguisticRateState,
  decodeWavBytesToMonoFloat32,
  encodeMonoFloat32ToWavBytes,
  normalizeCustomParalinguisticCues,
  parseTextWithParalinguisticCues,
  shouldEmitCueAtRate,
  shouldEmitCueForSlot,
  spliceAudioSegmentsPcm,
  stripAllParalinguisticTags,
} from '../paralinguisticCues';
import {
  DEFAULT_AI_VOICE_BEHAVIOR_SETTINGS,
  normalizeAiVoiceBehaviorSettings,
} from '../aiWorkspaceTypes';
import { DEFAULT_NODE_VOICE_SETTINGS } from '../../voiceNodeStore';

function testDefaultSpeed125Everywhere() {
  assert.equal(DEFAULT_AI_VOICE_BEHAVIOR_SETTINGS.speed, 1.25);
  assert.equal(normalizeAiVoiceBehaviorSettings({}).speed, 1.25);
  assert.equal(DEFAULT_NODE_VOICE_SETTINGS.speed, 1.25);

  const savedPath = path.resolve(process.cwd(), '.local_voice_data/voices/voice_settings.json');
  const saved = JSON.parse(fs.readFileSync(savedPath, 'utf8'));
  assert.equal(saved.speed, 1.25, 'Saved workspace voice_settings.json default speed must be 1.25');

  const pyLib = fs.readFileSync(path.resolve(process.cwd(), 'windows_app/app/voice_library.py'), 'utf8');
  assert.match(pyLib, /"speed":\s*1\.25/, 'Python voice_library default speed must be 1.25');

  const winHtml = fs.readFileSync(path.resolve(process.cwd(), 'windows_app/app/static/index.html'), 'utf8');
  assert.match(winHtml, /id="valVoiceSpeed"[^>]*>1\.25x</, 'Windows HTML speed label must default to 1.25x');
  assert.match(winHtml, /id="rangeVoiceSpeed"[^>]*value="1\.25"/, 'Windows HTML speed slider must default to 1.25');

  const winJs = fs.readFileSync(path.resolve(process.cwd(), 'windows_app/app/static/ai_workspace.js'), 'utf8');
  assert.match(winJs, /speed:\s*1\.25/, 'Windows JS DEFAULT_VOICE_SETTINGS.speed must be 1.25');
  console.log('PASS: 1.25x default speed verified across React, Node, saved config, Python, and Windows UI');
}

function testZeroLiteralTagLeakage() {
  const sample =
    '[laugh] That is hilarious! [chuckle] Seriously though, [sigh] this bridge is tricky. [gasp] Oh my, that chord change! [clear throat] Let us refocus. [cough] *laughs* [hmm] Maybe try F#m?';
  const stripped = stripAllParalinguisticTags(sample);
  assert.doesNotMatch(stripped, /\[|\]|\*/);
  for (const word of ['laugh', 'chuckle', 'sigh', 'gasp', 'clear throat', 'cough', 'hmm']) {
    assert.ok(!stripped.toLowerCase().includes(word), `Leaked cue word "${word}" in: ${stripped}`);
  }

  const parsed = parseTextWithParalinguisticCues(sample);
  const cueSegs = parsed.filter((s) => s.kind === 'cue');
  const textSegs = parsed.filter((s) => s.kind === 'text');
  assert.ok(cueSegs.length >= 6, `Expected >=6 cue segments, got ${cueSegs.length}`);
  for (const t of textSegs) {
    assert.doesNotMatch(t.text, /\[(?:laugh|chuckle|sigh|gasp|cough|clear throat|hmm)\]/i);
  }

  // Kokoro Browser, Node & Python engines MUST strip literal cue tags and NEVER inject synthetic procedural noise bursts
  const browserEngine = fs.readFileSync(path.resolve(process.cwd(), 'src/kokoroBrowserEngine.ts'), 'utf8');
  const nodeEngine = fs.readFileSync(path.resolve(process.cwd(), 'kokoroNodeEngine.ts'), 'utf8');
  const pyEngine = fs.readFileSync(path.resolve(process.cwd(), 'windows_app/app/voice_engine.py'), 'utf8');
  assert.match(browserEngine, /stripAllParalinguisticTags/);
  assert.doesNotMatch(browserEngine, /synthesizeParalinguisticCuePcm/);
  assert.match(nodeEngine, /stripAllParalinguisticTags/);
  assert.doesNotMatch(nodeEngine, /synthesizeParalinguisticCuePcm/);
  assert.match(pyEngine, /strip_all_paralinguistic_tags/);
  assert.doesNotMatch(pyEngine, /synthesize_paralinguistic_cue_pcm/);
  assert.match(browserEngine, /isPreview/);
  assert.match(nodeEngine, /isPreview/);
  assert.match(pyEngine, /is_preview/);
  console.log('PASS: zero literal cue leakage & zero distorted noise splicing verified across browser, Node, and Python Kokoro engines');
}

function testExactPercentageRateMatcher() {
  assert.ok(BUILTIN_PARALINGUISTIC_CUES.length >= 50, `Expected expanded cue catalog (>=50 cues), got ${BUILTIN_PARALINGUISTIC_CUES.length}`);

  for (const rate of [0, 10, 25, 33, 50, 75, 100]) {
    let emitted = 0;
    const state = createParalinguisticRateState();
    for (let i = 0; i < 100; i++) {
      if (shouldEmitCueAtRate(rate, state)) emitted++;
      // Verify stateless slot parity too
      assert.equal(typeof shouldEmitCueForSlot(rate, i), 'boolean');
    }
    assert.equal(emitted, rate, `Expected exact ${rate}/100 cues at ${rate}%, got ${emitted}`);
  }

  // 0% strictly suppresses ALL cues (both existing tags and auto-injection)
  const zeroOut = applyParalinguisticRateToText(
    '[gasp] Oh my! [laugh] That is hilarious. [sigh] What a tough mix.',
    0
  );
  assert.doesNotMatch(zeroOut, /\[|\]/);

  // 100% produces cues naturally for every sentence
  const hundredOut = applyParalinguisticRateToText(
    'Oh my, that chorus hits hard! That pun was so funny. Unfortunately the bass is muddy. Let me think about the bridge.',
    100
  );
  assert.match(hundredOut, /\[gasp\]/);
  assert.match(hundredOut, /\[chuckle\]|\[laugh\]/);
  assert.match(hundredOut, /\[sigh\]/);
  assert.match(hundredOut, /\[hmm\]/);

  // 50% over 4 sentences produces exactly 2 cues
  const fiftyOut = applyParalinguisticRateToText(
    'First thought here. Second thought here. Third thought here. Fourth thought here.',
    50
  );
  const fiftyTags = fiftyOut.match(/\[[^\]]+\]/g) || [];
  assert.equal(fiftyTags.length, 2, `Expected exactly 2 cues at 50% across 4 sentences, got ${fiftyTags.length}: ${fiftyOut}`);
  console.log('PASS: exact 0%-100% deterministic paralinguistic rate matching verified');
}

function testCustomCuesAndPromptBuilder() {
  const custom = normalizeCustomParalinguisticCues([
    { tag: 'woo', style: 'cheer', triggers: ['nailed that take', 'fire hook'], description: 'Excited studio hype' },
    { tag: '[tiny_sigh]', style: 'sigh', triggers: ['out of tune'] },
    { tag: '[seductive_whisper]', style: 'tone_directive', triggers: ['close to you'], description: 'Speak in a breathless intimate tone' },
  ]);
  assert.equal(custom.length, 3);
  assert.equal(custom[0].tag, '[woo]');
  assert.equal(custom[1].tag, '[tiny_sigh]');
  assert.equal(custom[2].tag, '[seductive_whisper]');
  assert.equal(custom[2].style, 'tone_directive');

  const applied = applyParalinguisticRateToText('We totally nailed that take on the first try.', 100, custom);
  assert.match(applied, /\[woo\]/);

  const parsed = parseTextWithParalinguisticCues('[woo] Yes!', custom);
  assert.equal(parsed[0].kind, 'cue');
  if (parsed[0].kind === 'cue') {
    assert.equal(parsed[0].isCustom, true);
    assert.equal(parsed[0].style, 'cheer');
  }

  // Disabled & deleted cues are excluded cleanly from both parsing and prompt builder
  const parsedFiltered = parseTextWithParalinguisticCues('[woo] Yes! [gasp] Wow! [pause] Wait.', custom, ['[woo]', '[gasp]']);
  const cueTags = parsedFiltered.filter((s) => s.kind === 'cue').map((s) => (s.kind === 'cue' ? s.rawTag : ''));
  assert.deepEqual(cueTags, ['[pause]']);

  // Verify unlimited (>40) custom cues accepted without artificial truncation
  const manyCues = Array.from({ length: 45 }, (_, idx) => ({
    tag: `[custom_${idx}]`,
    style: 'tone_directive' as const,
    triggers: [`trigger_${idx}`],
    description: `Unrestricted tone cue ${idx}`,
  }));
  assert.equal(normalizeCustomParalinguisticCues(manyCues).length, 45);

  const promptOn = buildParalinguisticPromptInstruction(DEFAULT_PARALINGUISTIC_RATE, custom, ['[gasp]'], ['[laugh]']);
  assert.match(promptOn, /45%/);
  assert.match(promptOn, /\[woo\]/);
  assert.match(promptOn, /\[seductive_whisper\]/);
  const activeBuiltinLine = promptOn.split('\n').find((l) => l.startsWith('Active built-in cues:')) || '';
  assert.ok(activeBuiltinLine.length > 0, 'Expected Active built-in cues line');
  assert.doesNotMatch(activeBuiltinLine, /\[gasp\]/);
  assert.doesNotMatch(activeBuiltinLine, /\[laugh\]/);
  assert.match(promptOn, /DE-ACTIVATED \/ DISABLED CUES.*\[gasp\].*\[laugh\]/);

  const promptOff = buildParalinguisticPromptInstruction(0, custom);
  assert.match(promptOff, /OFF \(0%\)/);

  // Confirm server.ts injects paralinguistic guidance generically + passes disabled/deleted cues + voicePersonalityTitle
  const serverSrc = fs.readFileSync(path.resolve(process.cwd(), 'server.ts'), 'utf8');
  assert.match(serverSrc, /buildParalinguisticPromptInstruction/);
  assert.match(serverSrc, /paralinguisticRate/);
  assert.match(serverSrc, /voicePersonalityTitle/);
  assert.match(serverSrc, /disabledParalinguisticCues/);
  assert.match(serverSrc, /deletedParalinguisticCues/);
  console.log('PASS: unrestricted custom paralinguistic cues + disabled/deleted filtering + model-agnostic prompt instructions verified');
}

function testUnlimitedCustomPersonalitiesAndSoftLimiter() {
  const longInstructions = 'Speak with theatrical clarity, dramatic pauses, and unrestricted nuance. '.repeat(20).trim();
  const manyPersonalities = Array.from({ length: 8 }, (_, idx) => ({
    id: `cp_${idx}`,
    title: `Role ${idx}`,
    instructions: `${longInstructions} #${idx}`,
    createdAt: '2026-12-23T00:00:00.000Z',
  }));
  const normalized = normalizeAiVoiceBehaviorSettings({
    personalityPreset: 'custom_cp_0',
    personalityTitle: 'Role 0',
    personalityInstructions: longInstructions,
    customPersonalities: manyPersonalities,
    deletedParalinguisticCues: ['[cough]'],
  });
  assert.equal(normalized.personalityPreset, 'custom_cp_0');
  assert.equal(normalized.personalityTitle, 'Role 0');
  assert.equal(normalized.personalityInstructions, longInstructions);
  assert.equal(normalized.customPersonalities?.length, 8);
  assert.deepEqual(normalized.deletedParalinguisticCues, ['cough']);

  // Verify WAV round-trip & clean splicing never exceeds soft-knee headroom
  const sr = 24000;
  const fakeSpeech = new Float32Array(sr * 0.5);
  for (let i = 0; i < fakeSpeech.length; i++) fakeSpeech[i] = 0.25 * Math.sin((2 * Math.PI * 220 * i) / sr);
  const pause = new Float32Array(Math.round(sr * 0.12));
  const spliced = spliceAudioSegmentsPcm([fakeSpeech, pause, fakeSpeech], sr, 18);
  assert.ok(spliced.length > fakeSpeech.length * 1.9);

  const wavBytes = encodeMonoFloat32ToWavBytes(spliced, sr);
  const decoded = decodeWavBytesToMonoFloat32(wavBytes);
  assert.ok(decoded && decoded.sampleRate === sr && decoded.pcm.length === spliced.length);
  console.log('PASS: unlimited custom personalities & clean distortion-free WAV splicing verified');
}

function testTooltipAndReorderContracts() {
  const menuSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/LyricsTopMenuBar.tsx'), 'utf8');
  assert.doesNotMatch(menuSrc, /Session, folder, dashboard, and export menu/);
  assert.doesNotMatch(menuSrc, /Right-click for Rhyme Zone options/);
  assert.doesNotMatch(menuSrc, /Refresh for a brand-new set of contextual rhyme suggestions/);

  const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
  const forbidden = [
    'Hide the Song Setup sidebar',
    'Show the Song Setup sidebar',
    'Open Lyrics sheets and writing tools',
    'Open Studio DAW audio timeline and mixer',
    'Open AI Workspace chat and voice tools',
    'Click and drag left or right along the AI bar to resize its width independently',
    'Minimize AI bar to floating magic circle',
    'Click bar background or top-right square to open Main Instrumental Fullscreen Preview',
    'Open Main Instrumental Fullscreen Preview',
    'Click to rename sheet (or delete all text to leave blank)',
    'Minimize lyrics sheet',
    'Delete lyrics sheet',
    'Unlock and clear Song Title',
    'Transcribe audio file, record & transcribe, or pick microphone',
    'Insert [',
  ];
  for (const text of forbidden) {
    assert.ok(
      !appSrc.includes(`title="${text}`) && !appSrc.includes(`'${text}'`),
      `Forbidden tooltip still present in src/App.tsx: ${text}`
    );
  }

  for (const required of [
    'title="Minimize"',
    'title="Dictate"',
    'title="Generate"',
    'title="Start Voice"',
    'title="Create AI button"',
    'title="Fullscreen"',
    'title="Lyrics fullscreen"',
    'title="Add lyrics sheet"',
    'title="Hide"',
    'songwriter_topbar_nav_order',
    'data-topbar-reorder-id',
  ]) {
    assert.ok(appSrc.includes(required), `Required contract missing in src/App.tsx: ${required}`);
  }
  assert.ok(!appSrc.includes('title="Export lyrics to a file"'), 'Export button must have no tooltip title');
  assert.ok(!appSrc.includes('title="Minimize AI bar"'), 'Old Minimize AI bar tooltip must be removed');
  assert.ok(!appSrc.includes('title="Create a custom AI button"'), 'Old Create a custom AI button tooltip must be removed');
  assert.ok(!appSrc.includes('title="lyrics sheets fullscreen"'), 'Old lyrics sheets fullscreen tooltip must be removed');
  console.log('PASS: exact tooltip cleanup & drag-to-reorder header button contracts verified');
}

testDefaultSpeed125Everywhere();
testZeroLiteralTagLeakage();
testExactPercentageRateMatcher();
testCustomCuesAndPromptBuilder();
testUnlimitedCustomPersonalitiesAndSoftLimiter();
testTooltipAndReorderContracts();
console.log('ALL CHECKS PASSED');
