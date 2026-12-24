import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_AI_SESSION_MODEL_SETTINGS,
  detectAiTaskKindFromPrompt,
  normalizeAiSessionModelSettings,
  resolveOptimalAiModelForTask,
} from '../aiWorkspaceTypes';

process.env.SONGWRITER_NO_AUTOSTART = '1';

async function run() {
  const root = process.cwd();
  const appSrc = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8');
  const waveSrc = fs.readFileSync(path.join(root, 'src/MainInstrumentalPlayerModals.tsx'), 'utf8');
  const lyricsBarSrc = fs.readFileSync(path.join(root, 'src/LyricsTopMenuBar.tsx'), 'utf8');
  const aiWsSrc = fs.readFileSync(path.join(root, 'src/AiWorkspace.tsx'), 'utf8');
  const serverMod = await import('../../server');
  const winDashSrc = fs.readFileSync(path.join(root, 'windows_app/app/static/session_dashboard.js'), 'utf8');

  // 1. Loop On + Highlighted Selection Playback Fix
  assert.ok(appSrc.includes('const ensureAndResumeGaplessCtx = () =>'), 'Should define synchronous ensureAndResumeGaplessCtx');
  assert.ok(appSrc.includes("if (g.ctx.state !== 'running') return false;"), 'startGaplessMainLoop must refuse suspended AudioContext');
  assert.ok(appSrc.includes('const htmlPlayPromise = a.play();'), 'toggleMainAudioPlay must start HTML audio synchronously inside user gesture');
  assert.ok(appSrc.includes('const cloned = typeof arr.slice === \'function\' ? arr.slice(0) : arr;'), 'Should clone ArrayBuffer before decodeAudioData');
  assert.ok(
    appSrc.includes('srcNode.loopEnd = Math.min(dur, Math.max(loopStart + 0.001, loopEnd));'),
    'Must preserve sample-accurate loopEnd clamping'
  );
  assert.ok(appSrc.includes("if (g.ctx.state !== 'running') {"), 'tick() must fall back to HTML audio if context suspends mid-loop');
  console.log('✓ 1. Loop On + highlighted selection playback safeguards verified');

  // 2. Clean Continuous Waveform Rendering Everywhere
  assert.ok(
    waveSrc.includes('const useSmoothDawRender = true;'),
    'Compact Main Instrumental & Audio Reference waveforms must use continuous smooth envelope rendering'
  );
  console.log('✓ 2. Clean continuous waveform rendering verified');

  // 3. Rhyme Helper Defaults & Right-Click Context Menu
  assert.ok(
    appSrc.includes('const [rhymeHelperEnabled, setRhymeHelperEnabled] = useState<boolean>(true);'),
    'Cloud app must default Rhyme Helper ON'
  );
  assert.ok(
    winDashSrc.includes('rhymeHelper: readBoolPref(RHYME_STORAGE_KEY, true)'),
    'Windows app must default Rhyme Helper ON'
  );
  assert.ok(
    lyricsBarSrc.includes('Show syllables for entered text') &&
      lyricsBarSrc.includes('Show syllables for generated rhymes') &&
      lyricsBarSrc.includes('onContextMenu='),
    'LyricsTopMenuBar must have right-click context menu for entered/generated syllable counts'
  );
  assert.ok(
    lyricsBarSrc.includes('return false;') && lyricsBarSrc.includes('showGeneratedSyllables && ('),
    'Generated rhyme syllable counts must be hidden by default'
  );
  assert.ok(
    winDashSrc.includes('rhymeShowEnteredSyllables: readBoolPref(RHYME_SHOW_ENTERED_SYL_KEY, true)') &&
      winDashSrc.includes('rhymeShowGeneratedSyllables: readBoolPref(RHYME_SHOW_GEN_SYL_KEY, false)') &&
      winDashSrc.includes('rhymeSylContextMenu'),
    'Windows app must sync entered=ON, generated=OFF defaults and right-click menu'
  );
  console.log('✓ 3. Rhyme Helper defaults & right-click syllable menu verified');

  // 4. AI Workspace Grok.com Layout (keeping dark zinc palette)
  assert.ok(!aiWsSrc.includes('AI Workspace — ${sessionSnapshot.sessionName'), 'Must NOT display Untitled (Unsaved) in AI Workspace title');
  assert.ok(!aiWsSrc.includes('Upgrade to Premium'), 'Must NOT include billing Upgrade to Premium button');
  assert.ok(aiWsSrc.includes("What's on the agenda today?"), 'Must include centered Grok greeting');
  assert.ok(
    aiWsSrc.includes('cursor-col-resize') &&
      aiWsSrc.includes('clientX < 120') &&
      aiWsSrc.includes('sidebar-resize-handle') &&
      aiWsSrc.includes('sidebar-resize-indicator'),
    'Must support draggable left sidebar resize & hide with matching hover indicator'
  );
  assert.ok(
    aiWsSrc.includes('Create a bot') &&
      aiWsSrc.includes('Projects') &&
      aiWsSrc.includes('Library') &&
      aiWsSrc.includes('No conversations yet'),
    'Must include Studio Bot, Projects, Library, and Chats sections'
  );
  assert.ok(
    aiWsSrc.includes('Create an image') &&
      aiWsSrc.includes('Edit Studio DAW') &&
      aiWsSrc.includes('Write or edit'),
    'Must include 3 quick-action rows underneath centered composer'
  );
  console.log('✓ 4. AI Workspace Grok layout & draggable sidebar verified');

  // 5. Auto Per-Task Model Routing & Per-Session Isolation
  assert.equal(resolveOptimalAiModelForTask('fast', DEFAULT_AI_SESSION_MODEL_SETTINGS), 'gemini-helium');
  assert.equal(resolveOptimalAiModelForTask('rhymes', DEFAULT_AI_SESSION_MODEL_SETTINGS), 'gemini-helium');
  assert.equal(resolveOptimalAiModelForTask('lyrics', DEFAULT_AI_SESSION_MODEL_SETTINGS), 'gemini-4-hydrogen');
  assert.equal(resolveOptimalAiModelForTask('daw_automation', DEFAULT_AI_SESSION_MODEL_SETTINGS), 'gemini-4-hydrogen');
  assert.equal(resolveOptimalAiModelForTask('audio_analysis', DEFAULT_AI_SESSION_MODEL_SETTINGS), 'gemini-4-hydrogen');
  assert.equal(resolveOptimalAiModelForTask('image', DEFAULT_AI_SESSION_MODEL_SETTINGS), 'gemini-nano-banana-3');

  const manual = normalizeAiSessionModelSettings({ lyrics: 'gemini-helium', mode: 'auto' });
  assert.equal(resolveOptimalAiModelForTask('lyrics', manual), 'gemini-helium', 'Manual override must win for that session');
  assert.equal(resolveOptimalAiModelForTask('daw_automation', manual), 'gemini-4-hydrogen', 'Other slots stay Auto');

  assert.equal(detectAiTaskKindFromPrompt('Add EQ3 7-Band on Lead Vocal track'), 'daw_automation');
  assert.equal(detectAiTaskKindFromPrompt('Write a catchy chorus for Sheet 1'), 'lyrics');
  assert.equal(detectAiTaskKindFromPrompt('Find rhymes for midnight'), 'rhymes');
  assert.equal(detectAiTaskKindFromPrompt('Create an image of a neon studio'), 'image');
  assert.equal(detectAiTaskKindFromPrompt('Listen to this vocal take', { hasAudio: true }), 'audio_analysis');
  assert.equal(serverMod.resolveServerAiModelForTask('rhymes', { mode: 'auto' }), 'gemini-helium');
  assert.equal(serverMod.resolveServerAiModelForTask('daw_automation', { mode: 'auto' }), 'gemini-4-hydrogen');
  console.log('✓ 5. Auto optimal per-task model routing verified');

  // 6. Studio Actions Parser & Live Execution Wiring
  const parsed = serverMod.parseStudioActionsFromAssistantText(
    'Done! I created the track and inserted EQ.\n```studio-actions\n[{"type":"daw_create_track","name":"Lead Vocal","trackType":"audio"},{"type":"daw_add_plugin","trackName":"Lead Vocal","pluginName":"EQ3 7-Band"},{"type":"bad_unknown_type","foo":1}]\n```'
  );
  assert.equal(parsed.cleanText, 'Done! I created the track and inserted EQ.');
  assert.equal(parsed.studioActions.length, 2, 'Should keep only allowed studio action types');
  assert.equal(parsed.studioActions[0].type, 'daw_create_track');
  assert.equal(parsed.studioActions[1].pluginName, 'EQ3 7-Band');

  assert.ok(appSrc.includes('onExecuteStudioActions={async'), 'App.tsx must wire live studio action execution');
  assert.ok(appSrc.includes('onResolveMentionMedia={async'), 'App.tsx must wire multimodal @mention media forwarding');
  assert.ok(appSrc.includes('aiBots: aiWorkspaceBotsRef.current'), 'App.tsx must persist AI bots per session');
  assert.ok(appSrc.includes('aiModelSettings: aiWorkspaceModelSettingsRef.current'), 'App.tsx must persist AI model settings per session');
  console.log('✓ 6. Studio Bot action parsing & live App.tsx wiring verified');

  // 7. Rhyme Helper Enter-only Start, Grok Auto-Expanding Textarea & Exact Placeholder / Reset Label
  assert.ok(
    !lyricsBarSrc.includes('lastWordFromLyrics') && !lyricsBarSrc.includes('setTimeout(() => {\n      void fetchAiRhymes'),
    'LyricsTopMenuBar Rhyme Helper must NOT auto-fetch from lyrics or typing debounce'
  );
  assert.ok(
    lyricsBarSrc.includes('const enteredRhymeText = rhymeInput.trim();') &&
      lyricsBarSrc.includes("if (e.key === 'Enter' && enteredRhymeText)"),
    'LyricsTopMenuBar Rhyme Helper must start ONLY when text is entered and Enter is pressed'
  );
  assert.ok(
    winDashSrc.includes('e.key === "Enter" && e.target.value.trim()') &&
      !winDashSrc.includes('sessState.rhymeTimer = setTimeout'),
    'Windows Rhyme Helper must require Enter to start and must not auto-fetch on debounce'
  );
  assert.ok(
    aiWsSrc.includes("Ask, create images, or make anything...") &&
      aiWsSrc.includes('create images, or make anything...') &&
      !aiWsSrc.includes('build anything...'),
    'AI Workspace textarea placeholder must say "Ask, create images, or make anything..."'
  );
  assert.ok(
    aiWsSrc.includes('>Reset to Default<') || aiWsSrc.includes('\n                  Reset to Default\n'),
    'Settings AI Models reset button must read "Reset to Default"'
  );
  assert.ok(
    !aiWsSrc.includes('Reset All to Auto'),
    'Settings AI Models must NOT say "Reset All to Auto"'
  );
  assert.ok(
    aiWsSrc.includes('resizeComposerTextarea') &&
      aiWsSrc.includes("el.style.height = 'auto';") &&
      aiWsSrc.includes('el.scrollHeight') &&
      aiWsSrc.includes("overflowY: 'hidden'") &&
      !aiWsSrc.includes('max-h-36'),
    'AI Workspace composer textarea must auto-expand with scrollHeight and no max-h-36 truncation'
  );
  assert.ok(
    aiWsSrc.includes("centered ? 'max-w-[680px]' : 'max-w-3xl mx-auto px-6 pb-5 pt-2 shrink-0'"),
    'Composer outer relative wrapper must not clip @mention / + / mode popups'
  );
  assert.ok(
    aiWsSrc.includes('<div className="flex items-center gap-2">') &&
      !aiWsSrc.includes('<div className="flex items-end gap-2">'),
    'Composer control row must use flex items-center so buttons stay vertically centered at all textarea heights'
  );
  assert.match(
    aiWsSrc,
    /className="h-8 self-center inline-flex items-center justify-center gap-1 px-2\.5 rounded-full hover:bg-zinc-800 text-xs font-semibold leading-none text-zinc-200 shrink-0 cursor-pointer"[\s\S]*<span>\{modeLabel\[effectiveSettings\.mode\]\}<\/span>/,
    'Mode selector button (button:nth-of-type(2)) must match 32px (h-8) control height and stay vertically centered at all times'
  );
  assert.ok(!aiWsSrc.includes('title="Select session AI routing mode"'), 'Mode selector button must have no tooltip');
  assert.ok(!aiWsSrc.includes('title="Configure voice, speed, personality, and custom voices"'), 'Settings Voice option must have no tooltip');
  assert.ok(!aiWsSrc.includes('title="Configure per-task AI model routing"'), 'Settings AI Models option must have no tooltip');
  console.log('✓ 7. Enter-only Rhyme Helper, Grok expanding textarea, placeholder, Reset to Default & centered button verified');

  console.log('\nALL loopCleanWaveRhymeAndAiWorkspace CHECKS PASSED');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
