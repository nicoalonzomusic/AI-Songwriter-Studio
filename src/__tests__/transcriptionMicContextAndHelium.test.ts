import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildSessionVocabularyPrompt,
  formatLrcFromSegments,
  formatSessionMemoryForPrompt,
  formatSrtFromSegments,
  rankAudioInputDevices,
  selectPreferredAudioInput,
  updateCloudSessionMemory,
} from '../audioInputAndTranscribe';

// Mock localStorage for Node.js execution
const memStore = new Map<string, string>();
(globalThis as any).window = {
  localStorage: {
    getItem: (k: string) => memStore.get(k) ?? null,
    setItem: (k: string, v: string) => {
      memStore.set(k, String(v));
    },
    removeItem: (k: string) => {
      memStore.delete(k);
    },
  },
};

const root = path.resolve(import.meta.dirname, '..', '..');
const readText = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

// 1. Verify Gemini Helium Thinking is forced to High (zero 'minimal' remaining for helium)
const serverTs = readText('server.ts');
assert.ok(serverTs.includes('ThinkingLevel.HIGH'), 'server.ts must force ThinkingLevel.HIGH for gemini-helium');
assert.ok(serverTs.includes("thinking_level: 'high'"), 'server.ts interactions API must use thinking_level: high');
assert.ok(
  !/thinking_level:\s*'minimal'/.test(serverTs),
  'server.ts must NOT leave thinking_level: minimal for gemini-helium'
);
assert.ok(serverTs.includes('sessionVocab'), 'server.ts /api/ai/stt must support sessionVocab biasing');
assert.ok(serverTs.includes('isolateVocals'), 'server.ts /api/ai/stt must support isolateVocals flag');

// 2. Smart Audio Input Ranking & Hot-Plug Priority (Apollo Twin USB #1)
const ranked = rankAudioInputDevices([
  { deviceId: 'virt', label: 'VB-Audio Cable Output', kind: 'audioinput' },
  { deviceId: 'realtek', label: 'Realtek HD Audio Microphone Array', kind: 'audioinput' },
  { deviceId: 'usb', label: 'Shure MV7 USB Microphone', kind: 'audioinput' },
  { deviceId: 'scarlett', label: 'Focusrite Scarlett 2i2 USB', kind: 'audioinput' },
  { deviceId: 'apollo', label: 'Universal Audio Apollo Twin USB', kind: 'audioinput' },
]);
assert.equal(ranked[0].deviceId, 'apollo');
assert.equal(ranked[0].isApollo, true);
assert.equal(ranked[1].deviceId, 'scarlett');
assert.equal(ranked[2].deviceId, 'usb');
assert.equal(ranked[3].deviceId, 'realtek');
assert.equal(ranked[4].deviceId, 'virt');
assert.ok(ranked[0].channels.includes('Input 1'));
assert.ok(ranked[0].channels.includes('Input 2'));

assert.equal(selectPreferredAudioInput(ranked, 'realtek', true)?.deviceId, 'apollo', 'Auto mode promotes Apollo Twin USB');
assert.equal(selectPreferredAudioInput(ranked, 'realtek', false)?.deviceId, 'realtek', 'Manual mode honors explicit device');

// 3. Session vocabulary biasing & .lrc/.srt formatting
const vocab = buildSessionVocabularyPrompt({
  songTitle: 'Neon Blvd',
  subject: 'midnight drive',
  lyricistNames: ['Nova Vega'],
  lyricsTexts: ['Chrome reflections shimmer on the boulevard'],
});
assert.ok(vocab.includes('Neon Blvd'));
assert.ok(vocab.includes('Nova Vega'));
assert.ok(vocab.includes('reflections'));

const lrc = formatLrcFromSegments([{ start: 12.5, end: 15.0, text: 'Cruising slow' }], 'Neon Blvd');
assert.ok(lrc.includes('[ti:Neon Blvd]'));
assert.ok(lrc.includes('[00:12.50]Cruising slow'));

const srt = formatSrtFromSegments([{ start: 1.25, end: 3.5, text: 'Cruising slow' }]);
assert.ok(srt.includes('00:00:01,250 --> 00:00:03,500'));
assert.ok(srt.includes('Cruising slow'));

// 4. Adaptive session memory strict per-session isolation & Temporary Chat skip
const memA = updateCloudSessionMemory(
  'sess_A',
  'I love this dark moody melodic vibe with reverb on Apollo Twin USB',
  'Saved the dark melodic hook with reverb.',
  false
);
assert.equal(memA.turnCount, 1);
assert.ok(memA.flowAndCadence.some((f) => f.includes('melodic')));
assert.ok(memA.vocalMixGoals.some((m) => m.includes('Apollo Twin USB')));

const memSkipped = updateCloudSessionMemory(
  'sess_A',
  'I hate heartbreak party cheesy lines',
  'Temp reply',
  true
);
assert.equal(memSkipped.turnCount, 1, 'Temporary chat must NOT mutate session memory');
assert.equal(memSkipped.rejectedEdits.length, 0);

const memB = updateCloudSessionMemory('sess_B', 'Clean acoustic guitar ballad', 'Added warm guitar.', false);
const promptA = formatSessionMemoryForPrompt(memA);
const promptB = formatSessionMemoryForPrompt(memB);
assert.ok(promptA.includes('Apollo Twin USB'));
assert.ok(!promptB.includes('Apollo Twin USB'), 'Session B memory must NEVER leak Session A data');
assert.ok(!promptB.includes('melodic'), 'Session B memory must NEVER leak Session A style');

// 5. Static wiring checks across AI Workspace, Lyrics, Studio DAW, SETUP.bat, requirements.txt
const aiWs = readText('src/AiWorkspace.tsx');
assert.ok(aiWs.includes('shouldSpeakNextReplyRef'), 'AI Workspace must force spoken reply in selected voice after mic input');
assert.ok(aiWs.includes('devicechange'), 'AI Workspace must listen for hot-plug audio device changes');
assert.ok(aiWs.includes('transcribeAudioBlob'), 'AI Workspace must auto-transcribe audio uploads');
assert.ok(aiWs.includes('formatSessionMemoryForPrompt'), 'AI Workspace must inject adaptive session memory');
assert.ok(aiWs.includes('openPreferredMicStream'), 'AI Workspace must route mic & Start Voice through Apollo-prioritized selector');

const appTsx = readText('src/App.tsx');
assert.ok(appTsx.includes('handleLyricsDictateToggle'), 'Lyrics dock must support live Dictate');
assert.ok(appTsx.includes('handleLyricsRecordAndTranscribeToggle'), 'Lyrics dock + menu must support live Record & Transcribe');
assert.ok(appTsx.includes('handleLyricsTranscribeFile'), 'Lyrics dock + menu must support Transcribe audio file');
assert.ok(!appTsx.includes("<span>{lyricsTranscribing ? 'Transcribing...' : 'Transcribe'}</span>"), 'Old top toolbar Transcribe button must be removed');
assert.ok(!appTsx.includes("<span>{lyricsDictating ? 'Stop' : 'Dictate'}</span>"), 'Old top toolbar Dictate button must be removed');
assert.ok(appTsx.includes('setLyricsVoiceOpen(true)'), 'Lyrics dock must launch full-duplex Start Voice overlay');
assert.ok(appTsx.includes('runLyricsVoiceTurn'), 'Lyrics Voice Call must connect directly to full-context AI chat');
assert.ok(appTsx.includes('onSendTranscriptToLyrics'), 'App must wire Studio DAW Send to Lyrics Sheet callback');

const voiceOverlayTsx = readText('src/LiveVoiceCallOverlay.tsx');
assert.ok(voiceOverlayTsx.includes('rec.continuous = true'), 'Start Voice must run continuous speech capture like a phone call');
assert.ok(voiceOverlayTsx.includes('speechQueue.speakStreaming'), 'Start Voice must speak via the exact selected AI voice queue');
assert.ok(voiceOverlayTsx.includes('handleInterruptSpeech'), 'Start Voice must support immediate voice barge-in/interrupt');
assert.ok(voiceOverlayTsx.includes('transcribeAudioBlob'), 'Start Voice must include VAD Speech-to-Text fallback when Web Speech is unavailable');

const dawTsx = readText('src/StudioDawWorkspace.tsx');
assert.ok(dawTsx.includes('runTranscribeOnClip'), 'Studio DAW must support clip transcription');
assert.ok(dawTsx.includes('transcribeIsolateVocals'), 'Studio DAW must offer Isolate Vocals First toggle');
assert.ok(dawTsx.includes('Download .LRC'), 'Studio DAW must export .LRC');
assert.ok(dawTsx.includes('Download .SRT'), 'Studio DAW must export .SRT');
assert.ok(dawTsx.includes('Send to Lyrics Sheet'), 'Studio DAW must offer Send to Lyrics Sheet');

const setupBat = readText('windows_app/SETUP.bat');
assert.ok(setupBat.includes('faster-whisper'), 'SETUP.bat must install faster-whisper');
assert.ok(setupBat.includes('models\\stt'), 'SETUP.bat must create models\\stt directory');
assert.ok(setupBat.includes('large-v3-turbo'), 'SETUP.bat must support large-v3-turbo model download');

const reqTxt = readText('windows_app/requirements.txt');
assert.ok(reqTxt.includes('faster-whisper'), 'requirements.txt must include faster-whisper');

// 6. Verify Express /api/ai/chat handles voiceCallMode + voiceId cleanly when Gemini is invoked
import { createApiApp } from '../../server';
async function verifyVoiceCallChatRoute() {
  let capturedSystemInstruction = '';
  const fakeAiClient = {
    interactions: {
      create: async (payload: Record<string, any>) => {
        capturedSystemInstruction = String(payload.system_instruction || '');
        return {
          outputs: [{ type: 'text', text: 'Sounds fire, let us push that chorus higher.' }],
        };
      },
    },
  };
  const api = createApiApp({ getGeminiClientOverride: () => fakeAiClient as any });
  const srv = await new Promise<ReturnType<typeof api.listen>>((resolve) => {
    const s = api.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    const addr = srv.address() as { port: number };
    const resp = await fetch(`http://127.0.0.1:${addr.port}/api/ai/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: 'How does this chorus feel right now?',
        voiceCallMode: true,
        voiceId: 'kokoro_af_nova',
        voicePersonality: 'Warm late-night studio collaborator',
        sessionSnapshotText: 'Song Title: Neon Blvd\nBPM: 126',
      }),
    });
    const data = await resp.json();
    assert.equal(data.ok, true);
    assert.equal(data.assistantText, 'Sounds fire, let us push that chorus higher.');
    assert.ok(capturedSystemInstruction.includes('LIVE PHONE-CALL VOICE MODE ACTIVE'));
    assert.ok(capturedSystemInstruction.includes('kokoro_af_nova'));
    assert.ok(capturedSystemInstruction.includes('Warm late-night studio collaborator'));
    assert.ok(capturedSystemInstruction.includes('Neon Blvd'));
  } finally {
    srv.close();
  }
}

void verifyVoiceCallChatRoute().then(() => {
  console.log('PASS: transcriptionMicContextAndHelium (all assertions & live HTTP voiceCallMode check passed)');
});
