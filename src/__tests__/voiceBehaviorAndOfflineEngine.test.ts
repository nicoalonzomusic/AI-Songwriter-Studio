import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createApiApp } from '../../server';
import {
  CHATTERBOX_BUILTIN_VOICES,
  KOKORO_BUILTIN_VOICES,
  normalizeAiVoiceBehaviorSettings,
} from '../aiWorkspaceTypes';
import {
  refineDictatedTextClient,
  splitSpeechSentencesClient,
} from '../voiceAudioUtils';
import {
  LocalNodeVoiceStore,
  refineDictatedTextNode,
  splitTextIntoSentencesNode,
  validateWavBuffer,
} from '../../voiceNodeStore';

function buildTestWavBuffer(durationSec = 6.2, sampleRate = 24000, amp = 0.25): Buffer {
  const nframes = Math.round(durationSec * sampleRate);
  const dataBytes = nframes * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < nframes; i++) {
    const s = Math.sin((2 * Math.PI * 220 * i) / sampleRate) * amp;
    buf.writeInt16LE(Math.round(s * 32767), 44 + i * 2);
  }
  return buf;
}

async function run() {
  // 1. Catalog & settings normalization checks
  assert.equal(KOKORO_BUILTIN_VOICES.length, 11);
  const expectedKokoroIds = [
    'af_heart',
    'af_bella',
    'af_nicole',
    'af_sarah',
    'af_sky',
    'am_adam',
    'am_michael',
    'am_echo',
    'bf_emma',
    'bf_isabella',
    'bm_george',
  ];
  for (const id of expectedKokoroIds) {
    assert.ok(KOKORO_BUILTIN_VOICES.some((v) => v.id === id), `Missing Kokoro voice ${id}`);
  }

  assert.equal(CHATTERBOX_BUILTIN_VOICES.length, 1);
  assert.equal(CHATTERBOX_BUILTIN_VOICES[0].engine, 'chatterbox_turbo');
  assert.ok(CHATTERBOX_BUILTIN_VOICES[0].name.includes('Chatterbox-Turbo'));

  const clamped = normalizeAiVoiceBehaviorSettings({
    speed: 99,
    expressiveness: -5,
    volume: 4,
    cpuThreads: 8,
    enginePreference: 'chatterbox_legacy' as any,
  });
  assert.equal(clamped.speed, 2.0);
  assert.equal(clamped.expressiveness, 0.4);
  assert.equal(clamped.volume, 1.5);
  assert.equal(clamped.cpuThreads, 8);
  assert.equal(clamped.enginePreference, 'chatterbox_turbo');

  // 2. Client & Node dictation refinement and sentence splitting
  assert.equal(
    refineDictatedTextClient('um adjust the v s t 3 eq at 120 b p m in the d a w uh'),
    'Adjust the VST3 EQ at 120 BPM in the DAW.'
  );
  assert.equal(
    refineDictatedTextNode('um set d a w to 95 b p m uh'),
    'Set DAW to 95 BPM.'
  );
  assert.deepEqual(
    splitSpeechSentencesClient('First line ready. Second line plays! Third done?'),
    ['First line ready.', 'Second line plays!', 'Third done?']
  );
  assert.deepEqual(
    splitTextIntoSentencesNode('One. Two. Three.'),
    ['One.', 'Two.', 'Three.']
  );

  // 3. Node WAV validator & LocalNodeVoiceStore isolated persistence
  assert.throws(() => validateWavBuffer(buildTestWavBuffer(2.5, 24000, 0.25)), /> 5\.0s/);
  assert.throws(() => validateWavBuffer(buildTestWavBuffer(6.2, 24000, 0.0)), /silent/);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-node-test-'));
  try {
    const store = new LocalNodeVoiceStore(path.join(tmpDir, 'voices'));
    const created = store.createCustomVoice({
      name: 'Node Studio Clone',
      wavBuffer: buildTestWavBuffer(6.5, 24000, 0.25),
      permissionConfirmed: true,
      sourceType: 'recorded',
      scope: 'global',
    });
    assert.ok(created && created.id.startsWith('custom_'));
    assert.equal(created.engine, 'chatterbox_turbo');
    assert.equal(created.scope, 'global');
    assert.equal(store.listCustomVoices().length, 1);

    const sessionVoice = store.createCustomVoice({
      name: 'Session Only Clone',
      wavBuffer: buildTestWavBuffer(6.5, 24000, 0.25),
      permissionConfirmed: true,
      sourceType: 'imported',
      scope: 'session',
      sessionId: 'sess_test_123',
    });
    assert.equal(sessionVoice.scope, 'session');
    assert.equal(sessionVoice.sessionId, 'sess_test_123');
    assert.equal(store.listCustomVoices().length, 1);
    assert.equal(store.listCustomVoices('sess_test_123').length, 2);
    assert.equal(store.listCustomVoices('other_session').length, 1);

    const renamed = store.updateCustomVoice(created.id, { name: 'Updated Node Clone', speed: 1.15 });
    assert.equal(renamed?.name, 'Updated Node Clone');
    assert.equal(renamed?.speed, 1.15);

    store.deleteCustomVoice(sessionVoice.id, 'sess_test_123');
    assert.equal(store.listCustomVoices('sess_test_123').length, 1);

    store.deleteCustomVoice(created.id);
    assert.equal(store.listCustomVoices().length, 0);

    // 4. Express HTTP endpoint integration tests (/api/voice/*)
    process.env.SONGWRITER_VOICE_DATA_DIR = path.join(tmpDir, 'http_voices');
    const app = createApiApp();
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    try {
      const addr = server.address();
      assert.ok(addr && typeof addr === 'object');
      const base = `http://127.0.0.1:${addr.port}`;

      const stateResp = await fetch(`${base}/api/voice/state`);
      assert.equal(stateResp.status, 200);
      const stateJson = (await stateResp.json()) as any;
      assert.equal(stateJson.kokoroVoices.length, 11);
      assert.equal(stateJson.chatterboxVoices.length, 1);
      assert.equal(stateJson.chatterboxVoices[0].engine, 'chatterbox_turbo');
      assert.ok(stateJson.modelStatus?.chatterboxTurbo);
      assert.ok(String(stateJson.modelStatus?.cloudPreviewNote || '').includes('Chatterbox-Turbo'));

      const postSet = await fetch(`${base}/api/voice/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ speed: 1.3, dictationRefinement: false, personalityPreset: 'producer' }),
      });
      const updSet = (await postSet.json()) as any;
      assert.equal(updSet.settings.speed, 1.3);
      assert.equal(updSet.settings.dictationRefinement, false);

      const wavB64 = buildTestWavBuffer(6.2, 24000, 0.25).toString('base64');
      const postCustom = await fetch(`${base}/api/voice/custom`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Cloud API Voice', wavBase64: wavB64, permissionConfirmed: true }),
      });
      assert.equal(postCustom.status, 201);
      const createdApi = (await postCustom.json()) as any;
      assert.equal(createdApi.ok, true);
      const vid = createdApi.voice.id;

      const wavFetch = await fetch(`${base}/api/voice/custom/${encodeURIComponent(vid)}/reference.wav`);
      assert.equal(wavFetch.status, 200);
      const wavArr = new Uint8Array(await wavFetch.arrayBuffer());
      assert.equal(String.fromCharCode(...wavArr.slice(0, 4)), 'RIFF');

      const refResp = await fetch(`${base}/api/voice/dictation-refine`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'um check the b p m please', enabled: true }),
      });
      const refJson = (await refResp.json()) as any;
      assert.equal(refJson.refinedText, 'Check the BPM please.');

      const stopResp = await fetch(`${base}/api/voice/stop`, { method: 'POST' });
      const stopJson = (await stopResp.json()) as any;
      assert.equal(stopJson.cancelled, true);

      const delResp = await fetch(`${base}/api/voice/custom/${encodeURIComponent(vid)}`, { method: 'DELETE' });
      const delJson = (await delResp.json()) as any;
      assert.equal(delJson.deleted, true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 5. Static source verification for Grok Behavior UI & controls
  const modalSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'AiVoiceSettingsModal.tsx'), 'utf8');
  assert.ok(modalSrc.includes('Voice'), 'AiVoiceSettingsModal includes Voice control');
  assert.ok(modalSrc.includes('Speed'), 'AiVoiceSettingsModal includes Speed slider');
  assert.ok(modalSrc.includes('Personality'), 'AiVoiceSettingsModal includes Personality presets');
  assert.ok(modalSrc.includes('Dictation Refinement'), 'AiVoiceSettingsModal includes Dictation Refinement toggle');
  assert.ok(modalSrc.includes('Create Voice (Chatterbox-Turbo 350M)'), 'AiVoiceSettingsModal includes Create Voice (Chatterbox-Turbo 350M)');
  assert.ok(modalSrc.includes('Stop Speaking'), 'AiVoiceSettingsModal includes Stop Speaking button');
  assert.ok(!/chatterbox[\s_-]?nano/i.test(modalSrc), 'AiVoiceSettingsModal has zero legacy Chatterbox Nano references');

  const wsSrc = fs.readFileSync(path.join(process.cwd(), 'src', 'AiWorkspace.tsx'), 'utf8');
  assert.ok(wsSrc.includes('voicePersonality'), 'AiWorkspace forwards voicePersonality to /api/ai/chat');
  assert.ok(wsSrc.includes('AiVoiceBehaviorSection'), 'AiWorkspace mounts AiVoiceBehaviorSection');
  assert.ok(!/chatterbox[\s_-]?nano/i.test(wsSrc), 'AiWorkspace has zero legacy Chatterbox Nano references');

  console.log('PASS: voiceBehaviorAndOfflineEngine');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
