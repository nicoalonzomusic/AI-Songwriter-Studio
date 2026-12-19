import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildAiMentionCandidates,
  buildAiSessionSnapshotText,
  searchAiThreadsInSession,
  type AiChatThread,
} from '../aiWorkspaceTypes';
import {
  createFolderCloudSession,
  deleteAiDataInCloudSession,
  flushCloudSession,
  openCloudSessionById,
  persistCloudSessionBlob,
  resetCloudSessionEngineMemoryForTests,
  type SessionSavePayload,
} from '../sessionFolderSimulator';
import { createApiApp } from '../../server';

function makePayload(title: string, threads: AiChatThread[] = [], libraryItems: Array<Record<string, unknown>> = []): SessionSavePayload {
  return {
    songSetup: {
      title,
      subject: 'Midnight Signal',
      perspective: 'First person (I)',
      emotionalDirection: 'Reflective',
      emotionalIntensity: 'High',
      syllableTarget: 8,
      acceptedReferences: '',
      manualBpm: '126',
      manualKey: 'Am',
      detectedBpm: null,
      detectedKey: '',
      bpmSource: 'manual',
      keySource: 'manual',
    },
    sheets: [
      { id: 'sheet-1', sheetNumber: 1, title: 'Hook', lyricsText: 'Hold the frequency tonight', lockedLines: [], width: null },
    ],
    activeSheetId: 'sheet-1',
    sharedSheetHeight: null,
    fullscreenSheetWidths: {},
    fullscreenSheetHeight: null,
    ignoredSpellingWords: [],
    mainInstrumental: {
      name: 'MainBeat_126.wav',
      blob: null,
      mimeType: 'audio/wav',
      notes: '',
      vibe: 'Analog synthwave',
      userLockedVibe: false,
      detectedLyrics: '',
      gridOriginSec: 0,
      bpmGridActive: false,
      bpmGridDivision: '1/4',
      markers: [],
      metadata: null,
    },
    audioReferences: [],
    imageReferences: [],
    aiData: {
      activeMode: 'continue',
      defaultAiButtons: [],
      customButtons: [],
      lyricists: [],
      activeLyricistIds: [],
      aiThreads: threads as unknown as Array<Record<string, unknown>>,
      activeAiThreadId: threads[0]?.id || null,
      aiLibraryItems: libraryItems,
    },
    dawSession: {
      sampleRate: 48000,
      bitDepth: 24,
      tracks: [
        { id: 'trk-1', name: 'Lead Vocal', type: 'audio', channelFormat: 'mono', inserts: [{ pluginName: 'CLA-2A' }], clips: [] },
        { id: 'aux-1', name: 'Reverb Bus', type: 'aux', channelFormat: 'stereo', inserts: [{ pluginName: 'D-Verb' }], clips: [] },
      ],
    },
  };
}

async function runTests() {
  const rootDir = path.resolve(process.cwd());
  const appTsx = fs.readFileSync(path.join(rootDir, 'src', 'App.tsx'), 'utf8');
  const aiWorkspaceTsx = fs.readFileSync(path.join(rootDir, 'src', 'AiWorkspace.tsx'), 'utf8');

  // Check 1 & 7: Exact header button placement directly right of Studio & white Start Voice circle button matching Vol bar
  assert.match(appTsx, /\[\s*'studio'\s*,\s*'Studio'\s*\]\s*,\s*\[\s*'ai'\s*,\s*'AI'\s*\]/);
  assert.match(appTsx, /accent-zinc-200/, 'Expected bottom Vol bar to use zinc-200 (#e4e4e7)');
  assert.match(
    aiWorkspaceTsx,
    /aria-label="Start Voice"[\s\S]*?bg-\[#e4e4e7\]/,
    'Start Voice circle button must match exact #e4e4e7 Vol bar white color'
  );
  assert.match(
    aiWorkspaceTsx,
    /aria-label="Microphone dictation"[\s\S]{1,700}aria-label="Start Voice"/,
    'Start Voice button must sit directly to the right of Microphone button'
  );
  assert.ok(aiWorkspaceTsx.includes('ACE-Step 1.5'), 'Reserved Music Generation slot must be present');

  // Check 2, 3, 4: Strict per-session AI Data\ and Images\ isolation across sessions
  resetCloudSessionEngineMemoryForTests();
  const threadAlpha: AiChatThread = {
    id: 'thr-alpha',
    title: 'Alpha Hook Session',
    pinned: true,
    createdAt: '2026-12-17T00:00:00Z',
    updatedAt: '2026-12-17T00:00:00Z',
    messages: [{ id: 'm1', role: 'user', content: 'Focus on the analog bassline', createdAt: '2026-12-17T00:00:00Z' }],
  };
  const sessA = await createFolderCloudSession({ sessionName: 'Session A', saveRoot: 'E:\\' });
  await persistCloudSessionBlob(sessA.sessionId, 'Images/cover_a.png', new Blob(['png'], { type: 'image/png' }));
  const flushedA = await flushCloudSession(
    sessA,
    makePayload('Session A', [threadAlpha], [
      { id: 'lib-1', filename: 'cover_a.png', relativePath: 'Images/cover_a.png', subfolder: 'Images', mimeType: 'image/png', sizeBytes: 3, createdAt: '2026-12-17T00:00:00Z', isImage: true },
    ])
  );
  assert.equal(flushedA.manifest.subfolders['AI Data'][0].relativePath, 'AI Data/ai_data.json');
  assert.equal(flushedA.manifest.subfolders['Images'][0].relativePath, 'Images/cover_a.png');

  const sessB = await createFolderCloudSession({ sessionName: 'Session B', saveRoot: 'E:\\' });
  const openedB = await openCloudSessionById(sessB.sessionId);
  assert.equal((openedB.aiData.aiThreads || []).length, 0);
  assert.equal(openedB.manifest.subfolders['Images'].length, 0);

  // Full-text search inside Session A finds thread; deleting AI Data clears only AI Data
  const hitsA = searchAiThreadsInSession(flushedA.aiData.aiThreads as unknown as AiChatThread[], 'analog');
  assert.equal(hitsA.length, 1);
  const afterDelA = await deleteAiDataInCloudSession(sessA.sessionId);
  assert.equal((afterDelA.aiData.aiThreads || []).length, 0);
  assert.equal(afterDelA.manifest.songSetup.title, 'Session A');

  // Check 5: @ Mention extraction & snapshot builder
  const snapInput = {
    sessionId: sessA.sessionId,
    sessionName: 'Session A',
    isSaved: true,
    title: 'Session A',
    bpm: '126',
    musicalKey: 'Am',
    subject: 'Midnight',
    perspective: 'First person (I)',
    emotionalDirection: 'Urgent',
    emotionalIntensity: 'High',
    syllableTarget: 8,
    sheets: [{ id: 'sheet-1', sheetNumber: 1, title: 'Hook', lyricsText: 'Hold the frequency tonight' }],
    mainInstrumental: { name: 'MainBeat_126.wav', vibe: 'Synthwave' },
    audioReferences: [],
    imageReferences: [],
    dawSession: {
      sampleRate: 48000,
      bitDepth: 24,
      tracks: [
        { id: 'trk-1', name: 'Lead Vocal', type: 'audio', channelFormat: 'mono', inserts: [{ pluginName: 'CLA-2A' }], clips: [] },
        { id: 'aux-1', name: 'Reverb Bus', type: 'aux', channelFormat: 'stereo', inserts: [{ pluginName: 'D-Verb' }], clips: [] },
      ],
    },
  };
  const candidates = buildAiMentionCandidates(snapInput);
  assert.ok(candidates.some((c) => c.type === 'Lyrics Sheet' && c.label.includes('Hook')));
  assert.ok(candidates.some((c) => c.type === 'DAW Track' && c.label === 'Lead Vocal'));
  assert.ok(candidates.some((c) => c.type === 'Bus / Aux' && c.label === 'Reverb Bus'));
  assert.ok(candidates.some((c) => c.type === 'BPM & Key' && c.label.includes('126 BPM')));
  const snapText = buildAiSessionSnapshotText(snapInput);
  assert.ok(snapText.includes('Hold the frequency tonight'));
  assert.ok(snapText.includes('Lead Vocal'));

  // Check 6: Cloud /api/ai/image returns transparent diagnostic + step-by-step fix
  const api = createApiApp({ getGeminiClientOverride: () => null });
  const srv = await new Promise<ReturnType<typeof api.listen>>((resolve) => {
    const server = api.listen(0, '127.0.0.1', () => resolve(server));
  });
  try {
    const addr = srv.address() as { port: number };
    const rImg = await fetch(`http://127.0.0.1:${addr.port}/api/ai/image`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'cover art' }),
    });
    const imgJson = await rImg.json();
    assert.equal(imgJson.ok, false);
    assert.ok(imgJson.technicalReason.includes('stable-diffusion.cpp'));
    assert.ok(Array.isArray(imgJson.fixSteps) && imgJson.fixSteps.length >= 2);
  } finally {
    srv.close();
  }

  console.log('Cloud AI Workspace tests: ALL PASSED');
}

void runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
