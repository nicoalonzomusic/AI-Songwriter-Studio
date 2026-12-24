import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createApiApp } from '../../server';
import {
  DEFAULT_AI_VOICE_BEHAVIOR_SETTINGS,
  DEFAULT_PROTOOLS_COMPANION_STATE,
  buildAiMentionCandidates,
  normalizeAiVoiceBehaviorSettings,
  resolveInlineAtMentions,
} from '../aiWorkspaceTypes';
import {
  buildParalinguisticPromptInstruction,
  sanitizeVisibleAssistantReply,
} from '../paralinguisticCues';
import { LocalNodeVoiceStore } from '../../voiceNodeStore';
import {
  DEFAULT_COMPANION_AVATARS,
  getCompanionAvatarDisplayUrl,
  getCompanionAvatarTransform,
  normalizeCompanionCrop,
} from '../CompanionAvatarModal';

async function run() {
  // 1. Default voice behavior & strict audio-storage privacy rule
  assert.equal(DEFAULT_AI_VOICE_BEHAVIOR_SETTINGS.autoSpeakReplies, true);
  assert.equal(DEFAULT_AI_VOICE_BEHAVIOR_SETTINGS.saveVoiceAudioFiles, false);

  const normalizedOff = normalizeAiVoiceBehaviorSettings({ autoSpeakReplies: false });
  assert.equal(normalizedOff.autoSpeakReplies, false);
  assert.equal(normalizedOff.saveVoiceAudioFiles, false);

  // 2. Hidden paralinguistic cue talk & Draft: sanitization (Grok-style natural replies)
  const leaked =
    "[warm/friendly — wait, stick to active built-in cues!] Let's use `[chuckle]`, `[happy]`, `[gentle]`, `[playful]`, etc. Let's check cue count: 4 sentences, 2 cues = 50% (right on target for 45%). Also mention nothing false about local engines, just respond naturally. Ready!\n\nDraft: Yeah, I'm right here! [chuckle] What are we working on tonight? *smiles*";
  const cleaned = sanitizeVisibleAssistantReply(leaked, 'are you there?');
  assert.equal(cleaned, "Yeah, I'm right here! What are we working on tonight?");

  // Standalone leading Draft: stripped when not asked for a draft
  assert.equal(
    sanitizeVisibleAssistantReply('Draft: Sure thing, let us tweak the vocal EQ.', 'how should I mix this?'),
    'Sure thing, let us tweak the vocal EQ.'
  );
  // Preserved when user actually asked for a draft
  assert.equal(
    sanitizeVisibleAssistantReply('Draft: Verse 1 starts softly.', 'write a draft for my chorus'),
    'Draft: Verse 1 starts softly.'
  );
  // Preserves song section headers like [Verse 1] and [Chorus]
  assert.equal(
    sanitizeVisibleAssistantReply('[Verse 1]\nNeon lights on the avenue\n[Chorus]\nStay with me tonight', 'write lyrics'),
    '[Verse 1]\nNeon lights on the avenue\n[Chorus]\nStay with me tonight'
  );
  // Prompt guidance is silent and does not list built-in cues to echo
  const guidance = buildParalinguisticPromptInstruction(45);
  assert.ok(guidance.includes('SILENT BACKGROUND GUIDANCE'));
  assert.ok(!guidance.includes('Active built-in cues:'));

  // 3. Smart @mention resolution across Image 1/2/3, Audio titles, Studio DAW, and BPM & Key
  const candidates = buildAiMentionCandidates({
    sessionId: 's1',
    sessionName: 'Test Song',
    isSaved: true,
    title: 'Midnight',
    bpm: '120',
    musicalKey: 'Am',
    subject: 'Night drive',
    perspective: 'First person',
    emotionalDirection: 'Moody',
    emotionalIntensity: 'High',
    syllableTarget: 8,
    mainInstrumental: { name: 'Midnight_Beat.wav', vibe: 'Dark trap' },
    sheets: [{ id: 'sh1', sheetNumber: 1, title: 'Main Lyrics', lyricsText: 'Driving slow' }],
    audioReferences: [
      { id: 'ar1', name: 'Summer_Hook_Ref.wav', vibeSummary: 'Bright pop', estimatedBpm: 118, estimatedKey: 'C' },
    ],
    imageReferences: [
      { id: 'im1', name: 'neon_cover.png', description: 'Purple neon rain', vibeSummary: 'Moody neon' },
      { id: 'im2', name: 'alley_shot.jpg', description: 'Wet asphalt', vibeSummary: 'Dark urban' },
    ],
    dawSession: {
      sampleRate: 48000,
      bitDepth: 24,
      tracks: [{ id: 't1', name: 'Lead Vocal', type: 'audio', channelFormat: 'mono', volumeDb: -2, pan: 0 }],
    },
  });
  const m1 = resolveInlineAtMentions('Match the mood of @image 1 and @Summer_Hook_Ref.wav on @Studio DAW', candidates);
  assert.ok(m1.some((m) => m.label.includes('Image 1')), 'Resolves @image 1');
  assert.ok(m1.some((m) => m.label.includes('Summer_Hook_Ref.wav')), 'Resolves @audio title');
  assert.ok(m1.some((m) => m.label.includes('Studio DAW')), 'Resolves @Studio DAW');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-companion-test-'));
  try {
    const store = new LocalNodeVoiceStore(path.join(tmpDir, 'voices'));
    const defaults = store.getSettings();
    assert.equal(defaults.autoSpeakReplies, true);
    assert.equal(defaults.saveVoiceAudioFiles, false);

    // 4. Cloud Preview Express /api/protools/* endpoints (serves uploaded PNG logo!)
    const app = createApiApp();
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    try {
      const addr = server.address();
      assert.ok(addr && typeof addr === 'object');
      const base = `http://127.0.0.1:${addr.port}`;

      const iconRes = await fetch(`${base}/api/protools/icon`);
      assert.equal(iconRes.status, 200);
      const ctype = iconRes.headers.get('content-type') || '';
      assert.ok(
        ctype.includes('image/jpeg') || ctype.includes('image/png') || ctype.includes('image/svg'),
        `Unexpected icon content-type: ${ctype}`
      );

      const stRes = await fetch(`${base}/api/protools/status?sessionId=test_pt_sess`);
      assert.equal(stRes.status, 200);
      const stJson = (await stRes.json()) as any;
      assert.equal(stJson.iconUrl, '/api/protools/icon');
      assert.ok(stJson.aaxPluginCount > 0);
      assert.ok(String(stJson.cloudPreviewNote || '').includes('windows_app/'));

      const launchRes = await fetch(`${base}/api/protools/launch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: 'test_pt_sess' }),
      });
      assert.equal(launchRes.status, 200);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 5. Static UI & parity checks
  const appSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'App.tsx'), 'utf8');
  assert.ok(
    appSrc.includes("const DEFAULT_TOPBAR_ORDER: TopbarOrderId[] = ['setup', 'preview', 'studio', 'ai', 'protools'];"),
    'Default topbar order is Setup, Lyrics, Studio, AI, Magic Wand logo'
  );
  assert.ok(appSrc.includes('songwriter_topbar_nav_order_v3_migrated'), 'Header migration v3 present');
  assert.ok(appSrc.includes('data-topbar-reorder-id="protools"'), 'Header Magic Wand logo is draggable');
  assert.ok(appSrc.includes('header-protools-launch-btn'), 'Header launch button present');
  assert.ok(appSrc.includes('/assets/magic_wand_icon.svg'), 'Header uses exact masked Magic Wand SVG logo');
  assert.ok(!appSrc.includes('<span>Pro Tools</span>'), 'Header launch button has NO text');
  assert.ok(appSrc.includes('proToolsCompanion: proToolsCompanionRef.current'), 'proToolsCompanion persisted in session aiData');
  assert.ok(appSrc.includes('<ProToolsCompanionPanel'), 'App.tsx mounts ProToolsCompanionPanel');
  assert.ok(appSrc.includes("isInLyricsView={activeTab === 'preview'}"), 'App.tsx passes isInLyricsView to companion panel');
  assert.ok(!appSrc.includes('topbarOrder={topbarTabOrder}'), 'Main header order is decoupled from companion panel');

  const voiceSettingsSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'AiVoiceSettingsModal.tsx'), 'utf8');
  assert.ok(!voiceSettingsSrc.includes('TEST ALL 11 VOICES'), 'TEST ALL 11 VOICES button removed');
  assert.ok(!voiceSettingsSrc.includes('Voice Diagnostics (Kokoro-82M Neural Identity Verification)'), 'Test All 11 Voices diagnostics rectangle removed');

  const aiWsSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'AiWorkspace.tsx'), 'utf8');
  assert.ok(aiWsSrc.includes('title="Settings"'), 'AiWorkspace Settings tooltip is exactly "Settings"');
  assert.ok(aiWsSrc.includes('Customize &amp; create voice'), 'AiWorkspace Voice subtitle is "Customize & create voice"');
  assert.ok(aiWsSrc.includes('useCompanionAvatars'), 'AiWorkspace shares live synced useCompanionAvatars hook');
  assert.ok(aiWsSrc.includes('CompanionAvatarCircle'), 'AiWorkspace renders circle User & AI avatars to the left of messages');
  assert.ok(aiWsSrc.includes('CompanionAvatarModal'), 'AiWorkspace mounts CompanionAvatarModal so avatars are editable in both locations');
  assert.ok(
    aiWsSrc.includes("data-testid={`ai-ws-msg-row-${isUser ? 'user' : 'assistant'}`}"),
    'AiWorkspace user & assistant rows display left-side circle avatars'
  );
  assert.ok(aiWsSrc.includes("onClick={() => setAvatarModalRole(isUser ? 'user' : 'ai')}"), 'Clicking User or AI avatar in AiWorkspace opens editor');

  // Verify CompanionAvatarModal pure crop/display behavior
  assert.deepEqual(normalizeCompanionCrop({ zoom: 0.4, panX: 99, panY: -99 }), { zoom: 1, panX: 0, panY: 0 });
  assert.deepEqual(normalizeCompanionCrop({ zoom: 3, panX: 40, panY: -250 }), { zoom: 3, panX: 40, panY: -100 });
  assert.equal(getCompanionAvatarTransform({ zoom: 1, panX: 0, panY: 0 }), undefined);
  assert.equal(
    getCompanionAvatarTransform({ zoom: 2.5, panX: 12.5, panY: -10 }),
    'translate(12.5000%, -10.0000%) scale(2.5)'
  );
  assert.equal(DEFAULT_COMPANION_AVATARS.ai.color, null);
  assert.equal(
    getCompanionAvatarDisplayUrl({
      dataUrl: 'data:image/png;base64,abc',
      previewUrl: 'blob:http://localhost:3000/123',
      crop: { zoom: 1, panX: 0, panY: 0 },
    }),
    'blob:http://localhost:3000/123'
  );

  const panelSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'ProToolsCompanionPanel.tsx'), 'utf8');
  assert.ok(panelSrc.includes('createPortal'), 'Companion panel rendered via top-level portal so never clipped');
  assert.ok(panelSrc.includes('z-[10040]'), 'Companion panel sits strictly above Rhyme Zone, menu bars, and all fullscreen previews');
  assert.ok(!panelSrc.includes('z-[9995]'), 'No stale z-[9995] left in companion panel');
  assert.ok(panelSrc.includes('handlePanelBackgroundMouseDown'), 'Companion panel draggable from anywhere');
  assert.ok(panelSrc.includes('/assets/magic_wand_icon.svg'), 'Companion panel uses exact masked Magic Wand SVG logo');
  assert.ok(panelSrc.includes('w-6 h-6'), 'Companion panel Magic Wand icon is enlarged to 24x24 inside button');
  assert.ok(panelSrc.includes('useCompanionAvatars'), 'Companion panel shares live synced useCompanionAvatars hook with AI Workspace');
  assert.ok(panelSrc.includes('data-companion-reorder-id="protools"'), 'Companion panel header includes draggable Magic Wand logo');
  assert.ok(panelSrc.includes('songwriter_companion_header_order'), 'Companion panel uses independent header order key');
  assert.ok(!panelSrc.includes('songwriter_topbar_nav_order'), 'Companion panel never mutates main topbar nav order');
  assert.ok(!panelSrc.includes('border-b border-sky-400'), 'AI Workspace button in companion header has no light blue highlight');
  const compHeaderStart = panelSrc.indexOf('{/* Top Header Bar */}');
  const compHeaderEnd = panelSrc.indexOf('{/* Right Controls:');
  assert.ok(compHeaderStart > 0 && compHeaderEnd > compHeaderStart);
  const compHeaderBlock = panelSrc.slice(compHeaderStart, compHeaderEnd);
  assert.ok(compHeaderBlock.includes('overflow-visible'), 'Companion header container does not clip AI Workspace button hover highlight');
  assert.ok(!compHeaderBlock.includes('overflow-x-auto'), 'Removed overflow-x-auto clipping on AI Workspace button right edge');
  assert.ok(compHeaderBlock.includes('AI Workspace'), 'Companion header button is labeled "AI Workspace"');
  assert.ok(!compHeaderBlock.includes("'Setup'"), 'Setup removed from companion header');
  assert.ok(!compHeaderBlock.includes("'Lyrics'"), 'Lyrics removed from companion header');
  assert.ok(!compHeaderBlock.includes("'Studio'"), 'Studio removed from companion header');
  assert.ok(panelSrc.includes("bg-[#161820] border border-[#2f3240]"), 'Minimized Magic Wand uses navy blue/gray color in Lyrics section');
  assert.ok(panelSrc.includes("isInLyricsView ? '#161820' : '#242429'"), 'Magic Wand notch matches circle fill cleanly');
  assert.ok(panelSrc.includes('Ask AI anything or click Start Voice...'), 'Exact composer placeholder text');
  assert.ok(!panelSrc.includes('Can you help me mix the Lead Vocal?'), 'No default seeded user message');
  assert.ok(!panelSrc.includes('>User:</span>'), 'No "User:" prefix in chat');
  assert.ok(panelSrc.includes('title="Settings"'), 'Exact Settings tooltip');
  assert.ok(panelSrc.includes('title="Minimize"'), 'Exact Minimize tooltip');
  assert.ok(panelSrc.includes('title="Close"'), 'Exact Close tooltip');
  assert.ok(panelSrc.includes('title="Dictate"'), 'Exact Dictate tooltip');
  assert.ok(panelSrc.includes('title="Start Voice"'), 'Exact Start Voice tooltip');
  assert.ok(panelSrc.includes('data.assistantText'), 'Reads assistantText from /api/ai/chat');
  assert.ok(panelSrc.includes('CompanionAvatarModal'), 'Mounts persistent custom avatar & Color Wheel modal');
  assert.ok(panelSrc.includes('pt-plus-mention-btn'), '+ menu opens @ mention picker');
  // Verify PT 2021 Connected pill sits INSIDE the Settings -> Pro Tools 2021 tab (after settingsTab === 'voice')
  const voiceTabIdx = panelSrc.indexOf("settingsTab === 'voice' ?");
  const connectedPillIdx = panelSrc.indexOf('PT 2021 Connected');
  const cloudNoteIdx = panelSrc.indexOf('Simulated PT 2021 telemetry');
  assert.ok(voiceTabIdx > 0 && connectedPillIdx > voiceTabIdx, 'Green PT 2021 Connected bar moved inside Settings -> Pro Tools 2021');
  assert.ok(cloudNoteIdx > voiceTabIdx, 'Cloud Preview notice moved inside Settings -> Pro Tools 2021');

  for (const edge of ['n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se']) {
    assert.ok(panelSrc.includes(`startEdgeDrag('${edge}'`), `4-edge resize includes handle '${edge}'`);
  }
  const minIdx = panelSrc.indexOf('pt-minimize-btn');
  const closeIdx = panelSrc.indexOf('pt-close-btn');
  assert.ok(minIdx > 0 && closeIdx > minIdx, 'Minimize (-) sits directly to the left of Close (X)');
  assert.ok(DEFAULT_PROTOOLS_COMPANION_STATE.geometry.width >= 340);

  // Verify Magic Wand SVG viewBox tightened + main app header Magic Wand enlarged
  const magicSvgSrc = fs.readFileSync(path.join(process.cwd(), 'public', 'assets', 'magic_wand_icon.svg'), 'utf8');
  assert.ok(magicSvgSrc.includes('viewBox="10 8 30 29"'), 'Magic Wand SVG viewBox tightened for crisp larger sizing');
  assert.ok(appSrc.includes('w-6 h-6 object-contain block shrink-0'), 'Main topbar Magic Wand icon enlarged to 24x24');

  const avModalSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'CompanionAvatarModal.tsx'), 'utf8');
  assert.ok(avModalSrc.includes('#e4e4e7'), 'Default AI avatar color is white matching Start Voice button');
  assert.ok(avModalSrc.includes('Advanced Color Wheel'), 'Advanced HSV Color Wheel present');
  assert.ok(avModalSrc.includes('ai-color-wheel-enter'), 'Color Wheel Enter button present');
  assert.ok(avModalSrc.includes('ai-color-wheel-cancel'), 'Color Wheel Cancel button present');
  assert.ok(avModalSrc.includes('ai-color-wheel-close'), 'Color Wheel X close button present');
  assert.ok(avModalSrc.includes('iconColor'), 'Avatar supports separate center iconColor');
  assert.ok(avModalSrc.includes('ai-avatar-center-icon-target'), 'Color Wheel center icon target clickable');
  assert.ok(avModalSrc.includes('ai-avatar-circle-bg-target'), 'Color Wheel circle background target clickable');
  assert.ok(!avModalSrc.includes('sky-400'), 'No light blue sky-400 border or ring in Color Wheel');
  assert.ok(avModalSrc.includes('border-zinc-500/70 bg-black/10'), 'Center icon separator border is dark gray matching circle border');
  assert.ok(avModalSrc.includes('no-btn-box-hover'), 'Center icon button prevents global hover shadow override');
  assert.ok(avModalSrc.includes('URL.createObjectURL(file)'), 'Avatar upload uses instant blob object URL like Lyricist');
  assert.ok(avModalSrc.includes('accept="image/*,.*"'), 'Avatar file picker accepts all image formats matching Lyricist');
  assert.ok(avModalSrc.includes('{ passive: false }'), 'Mouse wheel zoom uses non-passive wheel listener matching Lyricist');
  assert.ok(avModalSrc.includes('dragMovedJustNowRef'), 'Backdrop ignores accidental release immediately after pan drag');
  assert.ok(avModalSrc.includes('useCompanionAvatars'), 'Exports shared useCompanionAvatars hook');
  assert.ok(avModalSrc.includes('BroadcastChannel'), 'Broadcasts avatar updates across tabs & standalone windows');
  assert.ok(avModalSrc.includes('songwriter_companion_avatar_media_v1'), 'Avatar upload persists full blob in IndexedDB');
  assert.ok(avModalSrc.includes('handleLockAndClose'), 'Enter key and clicking outside lock in crop and close');
  assert.ok(avModalSrc.includes('data-avatar-action="reset"'), 'Reset button matches Lyricist');
  assert.ok(avModalSrc.includes('draftRef'), 'Crop persists on window mouseup even when released outside circle');
  assert.ok(avModalSrc.includes('avatar-circle-stage'), 'Matches Lyricist circle crop stage class');
  assert.ok(avModalSrc.includes('z-[10080]'), 'Avatar modal sits above companion panel');

  const winHtml = fs.readFileSync(path.join(process.cwd(), 'windows_app', 'app', 'static', 'index.html'), 'utf8');
  assert.ok(winHtml.includes('/assets/magic_wand_icon.svg'), 'Windows index.html uses exact Magic Wand SVG logo');
  assert.ok(winHtml.includes('width="24" height="24"'), 'Windows topbar Magic Wand icon enlarged to 24x24');
  assert.ok(winHtml.includes('data-topbar-reorder-id="protools"'), 'Windows Magic Wand logo is draggable');
  assert.ok(winHtml.includes('title="Settings"'), 'Windows Settings tooltip is "Settings"');
  assert.ok(winHtml.includes('Customize &amp; create voice'), 'Windows Voice subtitle is "Customize & create voice"');

  const winCompJs = fs.readFileSync(path.join(process.cwd(), 'windows_app', 'app', 'static', 'protools_companion.js'), 'utf8');
  assert.ok(winCompJs.includes('/assets/magic_wand_icon.svg'), 'Windows companion uses exact Magic Wand SVG logo');
  assert.ok(winCompJs.includes('width="24" height="24"'), 'Windows companion Magic Wand icon enlarged to 24x24');
  assert.ok(winCompJs.includes('>AI Workspace</button>'), 'Windows companion header button labeled "AI Workspace"');
  assert.ok(winCompJs.includes('pt-comp-hdr-btn'), 'Windows companion header buttons have full 4-sided hover class');
  assert.ok(winCompJs.includes('songwriter_companion_avatar_media_v1'), 'Windows companion persists uploaded avatar blobs in IndexedDB');
  assert.ok(winCompJs.includes('SongwriterCompanionAvatars'), 'Windows companion exposes shared avatar API for AI Workspace');
  assert.ok(winCompJs.includes('{ passive: false }'), 'Windows companion avatar modal uses smooth in-place non-passive wheel zoom');
  assert.ok(winCompJs.includes('const DEFAULT_TOPBAR_ORDER = ["setup", "preview", "studio", "ai", "protools"];'), 'Windows default order is Setup, Lyrics, Studio, AI, Magic Wand');
  assert.ok(winCompJs.includes('overflow:visible;padding:2px 4px;'), 'Windows companion header does not clip AI Workspace button hover highlight');
  assert.ok(winCompJs.includes('10040'), 'Windows companion panel z-index is 10040');
  assert.ok(winCompJs.includes('10080'), 'Windows avatar modal z-index is 10080');
  assert.ok(winCompJs.includes('songwriter_companion_header_order'), 'Windows companion uses independent header order key');
  assert.ok(!winCompJs.includes('1px solid #38bdf8'), 'Windows companion AI Workspace button has no light blue highlight');
  assert.ok(!winCompJs.includes('#38bdf8'), 'Windows companion Color Wheel center icon border has no light blue');
  assert.ok(winCompJs.includes('#161820'), 'Windows minimized Magic Wand uses navy blue/gray color in Lyrics view');
  assert.ok(winCompJs.includes('readAvatarFileToDataUrl'), 'Windows companion compresses uploaded avatars');
  assert.ok(winCompJs.includes('URL.createObjectURL(f)'), 'Windows companion displays uploaded avatars immediately');
  assert.ok(winCompJs.includes('data-avatar-action", "reset"'), 'Windows companion Reset button matches Lyricist');
  assert.ok(winCompJs.includes('ai-avatar-center-icon-target'), 'Windows Color Wheel supports separate center icon target');
  assert.ok(winCompJs.includes('autoSpeakReplies'), 'Windows companion tracks persistent autoSpeakReplies');

  const winAiJs = fs.readFileSync(path.join(process.cwd(), 'windows_app', 'app', 'static', 'ai_workspace.js'), 'utf8');
  assert.ok(winAiJs.includes('ai-msg-avatar'), 'Windows AI Workspace renders circular User & AI avatars to the left of messages');
  assert.ok(winAiJs.includes('SongwriterCompanionAvatars'), 'Windows AI Workspace opens and renders shared companion avatars');
  assert.ok(winAiJs.includes('songwriter:companion-avatars-updated'), 'Windows AI Workspace live-syncs when avatars change');

  const winCss = fs.readFileSync(path.join(process.cwd(), 'windows_app', 'app', 'static', 'styles.css'), 'utf8');
  assert.ok(winCss.includes('.pt-comp-hdr-btn:hover'), 'Windows CSS defines full hover box for companion header buttons');
  assert.ok(winCss.includes('.ai-msg-avatar'), 'Windows CSS styles circular message avatars');

  const winServerPy = fs.readFileSync(path.join(process.cwd(), 'windows_app', 'app', 'server.py'), 'utf8');
  assert.ok(winServerPy.includes('"/assets/magic_wand_icon.svg"'), 'Windows server allowlists magic_wand_icon.svg');

  console.log('PASS: proToolsCompanionAndDsp');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
