import assert from 'node:assert/strict';
import {
  AISONG_SCHEMA_VERSION,
  SESSION_SUBFOLDERS,
  analyzeLyricsSyllables,
  assertRelativePathsOnly,
  buildCloudLyricsPdfBytes,
  checkCloudDriveStatus,
  copyVirtualSessionFolder,
  createBlankCloudSession,
  createFolderCloudSession,
  deleteAiDataInCloudSession,
  flushCloudSession,
  importAisongManifestText,
  listRecentCloudSessions,
  migrateOrSaveAsCloudSession,
  openCloudSessionById,
  resetCloudSessionEngineMemoryForTests,
  setSimulatedDriveConnected,
  suggestRhymesForWord,
  type SessionSavePayload,
} from '../sessionFolderSimulator';

function makePayload(overrides: Partial<SessionSavePayload> = {}): SessionSavePayload {
  return {
    songSetup: {
      title: 'Draft Song',
      subject: 'Late night studio',
      perspective: 'First person (I)',
      emotionalDirection: 'Reflective drive',
      emotionalIntensity: 'Medium',
      syllableTarget: 8,
      acceptedReferences: '',
      manualBpm: '122',
      manualKey: 'F minor',
      detectedBpm: null,
      detectedKey: '',
      bpmSource: 'manual',
      keySource: 'manual',
    },
    sheets: [
      {
        id: 'sheet-1',
        sheetNumber: 1,
        title: 'Verse 1',
        lyricsText: 'Neon highway glowing bright\nShadow chasing midnight light',
        lockedLines: [],
        width: null,
      },
      {
        id: 'sheet-2',
        sheetNumber: 2,
        title: null,
        lyricsText: '',
        lockedLines: [],
        width: null,
      },
    ],
    activeSheetId: 'sheet-1',
    sharedSheetHeight: null,
    fullscreenSheetWidths: {},
    fullscreenSheetHeight: null,
    ignoredSpellingWords: [],
    mainInstrumental: {
      name: 'No instrumental loaded',
      blob: null,
      mimeType: '',
      notes: '',
      vibe: '',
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
      activeMode: 'generate_verse',
      defaultAiButtons: [],
      customButtons: [],
      lyricists: [],
      activeLyricistIds: [],
      savedLibraryRefs: [],
      aiNotes: [],
    },
    dawSession: {
      bpm: 122,
      musicalKey: 'F minor',
      tracks: [
        {
          id: 'trk-1',
          name: 'Vocals',
          volume: 0.85,
          clips: [],
        },
      ],
    },
    ...overrides,
  };
}

async function runTests(): Promise<void> {
  // 1. Blank session -> migrate/Save As -> 9 subfolders + v3 manifest + relative paths only
  resetCloudSessionEngineMemoryForTests();
  const blank = createBlankCloudSession({ bitDepth: 24, sampleRate: 48000 });
  assert.equal(blank.mode, 'blank');
  assert.equal(blank.sessionName, 'Untitled (Unsaved)');

  const fakeInst = new Blob(['RIFF....WAVE'], { type: 'audio/wav' });
  const blankPayload = makePayload({
    mainInstrumental: {
      name: 'dark_knight_beat.wav',
      blob: fakeInst,
      mimeType: 'audio/wav',
      notes: 'Main 808 bed',
      vibe: 'Dark cinematic trap',
      userLockedVibe: false,
      detectedLyrics: '',
      gridOriginSec: 0,
      bpmGridActive: false,
      bpmGridDivision: '1/4',
      markers: [{ id: 'm1', timeSec: 4.5, label: 'Hook Drop' }],
      metadata: null,
    },
    dawSession: {
      bpm: 122,
      tracks: [
        {
          id: 'trk-inst',
          name: 'Instrumental',
          clips: [
            {
              id: 'clip-1',
              name: 'dark_knight_beat.wav',
              audioUrl: 'blob:http://localhost:3000/fake-blob-id',
            },
          ],
        },
      ],
    },
  });

  const savedBlank = await migrateOrSaveAsCloudSession({
    sourceRecord: blank,
    targetName: 'Dark Knight',
    targetSaveRoot: 'E:\\',
    bitDepth: 32,
    sampleRate: 96000,
    payload: blankPayload,
  });

  assert.equal(savedBlank.mode, 'saved');
  assert.equal(savedBlank.folderPath, 'E:\\Dark Knight');
  assert.equal(savedBlank.manifest.schema_version, AISONG_SCHEMA_VERSION);
  assert.equal(savedBlank.bitDepth, 32);
  assert.equal(savedBlank.sampleRate, 96000);
  for (const sf of SESSION_SUBFOLDERS) {
    assert.ok(Array.isArray(savedBlank.manifest.subfolders[sf]), `Expected subfolder ${sf}`);
  }
  assert.equal(savedBlank.manifest.mainInstrumental.relativePath, 'Main Instrumental/dark_knight_beat.wav');
  const relCheck = assertRelativePathsOnly(savedBlank.manifest);
  assert.equal(relCheck.ok, true, `Path violations: ${relCheck.violations.join(', ')}`);

  // 2. Portability: copy session folder to new drive & import/open manifest cleanly
  const copied = await copyVirtualSessionFolder(savedBlank.sessionId, 'D:\\Ported', 'Dark Knight Copy');
  assert.equal(copied.folderPath, 'D:\\Ported\\Dark Knight Copy');
  assert.equal(copied.manifest.mainInstrumental.relativePath, 'Main Instrumental/dark_knight_beat.wav');

  const manifestJson = JSON.stringify(copied.manifest);
  const reimported = await importAisongManifestText(manifestJson, 'F:\\Studio');
  assert.equal(reimported.folderPath, 'F:\\Studio\\Dark Knight Copy');
  assert.equal(reimported.manifest.lyrics.sheets[0].lyricsText, blankPayload.sheets[0].lyricsText);
  assert.equal(assertRelativePathsOnly(reimported.manifest).ok, true);

  // 3. 12 consecutive saves -> rolling backups capped at 10 + exact restore
  let rolling = savedBlank;
  for (let i = 1; i <= 12; i++) {
    const p = makePayload({
      songSetup: { ...blankPayload.songSetup, subject: `Revision ${i}` },
      sheets: [
        { id: 'sheet-1', sheetNumber: 1, title: 'Verse 1', lyricsText: `Version ${i} bar`, lockedLines: [], width: null },
      ],
      dawSession: { bpm: 110 + i, tracks: [] },
    });
    rolling = await flushCloudSession(rolling, p, { createBackup: true });
  }
  assert.equal(rolling.backups.length, 10);
  assert.equal(rolling.manifest.subfolders['Session Backups'].length, 10);
  const restoredRolling = await openCloudSessionById(rolling.sessionId);
  assert.equal(restoredRolling.manifest.songSetup.subject, 'Revision 12');
  assert.equal(restoredRolling.manifest.lyrics.sheets[0].lyricsText, 'Version 12 bar');
  assert.equal((restoredRolling.manifest.dawSession as { bpm: number }).bpm, 122);

  // 4. Multi-session isolation: Session A vs Session B zero bleed
  resetCloudSessionEngineMemoryForTests();
  const recA = await createFolderCloudSession({
    sessionName: 'Session A',
    saveRoot: 'E:\\',
    seedPayload: makePayload({
      songSetup: { ...makePayload().songSetup, title: 'Session A', subject: 'Ocean Blue', manualBpm: '90', manualKey: 'C major' },
      ignoredSpellingWords: ['oceanword'],
      aiData: { activeMode: 'rhyme', defaultAiButtons: [], customButtons: [{ id: 'cb-a', label: 'A Button' }], lyricists: [], activeLyricistIds: [], aiNotes: ['A Note'] },
      dawSession: { bpm: 90, tracks: [{ id: 'a1', name: 'Lead A', volume: 0.9, clips: [] }] },
    }),
  });
  const recB = await createFolderCloudSession({
    sessionName: 'Session B',
    saveRoot: 'E:\\',
    seedPayload: makePayload({
      songSetup: { ...makePayload().songSetup, title: 'Session B', subject: 'Desert Gold', manualBpm: '140', manualKey: 'A minor' },
      ignoredSpellingWords: ['desertword'],
      aiData: { activeMode: 'hook', defaultAiButtons: [], customButtons: [{ id: 'cb-b', label: 'B Button' }], lyricists: [], activeLyricistIds: [], aiNotes: ['B Note'] },
      dawSession: { bpm: 140, tracks: [{ id: 'b1', name: 'Lead B', volume: 0.4, clips: [] }] },
    }),
  });

  const openA = await openCloudSessionById(recA.sessionId);
  const openB = await openCloudSessionById(recB.sessionId);
  assert.equal(openA.manifest.songSetup.subject, 'Ocean Blue');
  assert.deepEqual(openA.manifest.lyrics.ignoredSpellingWords, ['oceanword']);
  assert.equal((openA.manifest.dawSession as { bpm: number }).bpm, 90);
  assert.deepEqual(openA.aiData.aiNotes, ['A Note']);

  assert.equal(openB.manifest.songSetup.subject, 'Desert Gold');
  assert.deepEqual(openB.manifest.lyrics.ignoredSpellingWords, ['desertword']);
  assert.equal((openB.manifest.dawSession as { bpm: number }).bpm, 140);
  assert.deepEqual(openB.aiData.aiNotes, ['B Note']);

  // 5. Delete AI Data/ -> reopen recreates empty AI Data/ without affecting Song Setup, Lyrics, or DAW
  await deleteAiDataInCloudSession(recA.sessionId);
  const reopenedAfterAiDelete = await openCloudSessionById(recA.sessionId);
  assert.equal(reopenedAfterAiDelete.manifest.subfolders['AI Data'].length, 1);
  assert.equal(reopenedAfterAiDelete.manifest.subfolders['AI Data'][0].relativePath, 'AI Data/ai_data.json');
  assert.deepEqual(reopenedAfterAiDelete.aiData.customButtons, []);
  assert.equal(reopenedAfterAiDelete.manifest.songSetup.subject, 'Ocean Blue');
  assert.equal(reopenedAfterAiDelete.manifest.lyrics.sheets[0].lyricsText, makePayload().sheets[0].lyricsText);
  assert.equal((reopenedAfterAiDelete.manifest.dawSession as { bpm: number }).bpm, 90);

  // 6. Disconnected drive simulation -> status reported without removing entry, reconnect restores Ready
  setSimulatedDriveConnected('E:', false);
  const recentDisconnected = listRecentCloudSessions();
  const entryA = recentDisconnected.find((r) => r.sessionId === recA.sessionId);
  assert.ok(entryA);
  assert.equal(entryA.status, 'Drive not connected (E:)');
  assert.equal(checkCloudDriveStatus('E:\\Session A').connected, false);
  await assert.rejects(() => openCloudSessionById(recA.sessionId), /Drive not connected \(E:\)/);

  setSimulatedDriveConnected('E:', true);
  const recentReconnected = listRecentCloudSessions();
  const entryAReady = recentReconnected.find((r) => r.sessionId === recA.sessionId);
  assert.equal(entryAReady?.status, 'Ready');
  const openAAgain = await openCloudSessionById(recA.sessionId);
  assert.equal(openAAgain.sessionId, recA.sessionId);

  // 7. Pure-TS PDF 1.4 export, syllable analyzer, and rhyme helper
  const pdfBytes = buildCloudLyricsPdfBytes({
    songTitle: 'Dark Knight',
    bpm: '122',
    musicalKey: 'F minor',
    sheets: [{ sheetNumber: 1, title: 'Verse 1', lyricsText: 'Neon highway glowing bright' }],
  });
  const pdfText = new TextDecoder().decode(pdfBytes);
  assert.ok(pdfText.startsWith('%PDF-1.4'));
  assert.ok(pdfText.trimEnd().endsWith('%%EOF'));

  const syllables = analyzeLyricsSyllables('[Verse 1]\nNeon highway glowing bright');
  assert.equal(syllables[0].isTag, true);
  assert.equal(syllables[0].syllables, 0);
  assert.ok(syllables[1].syllables >= 6);

  const rhymes = suggestRhymesForWord('night');
  assert.ok(rhymes.includes('light') && rhymes.includes('bright'));

  console.log('ALL CLOUD SESSION SIMULATOR TESTS PASSED (7/7)');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
