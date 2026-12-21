import assert from 'node:assert/strict';
import http from 'node:http';
import { createApiApp } from '../../server';
import { kokoroNodeEngine } from '../../kokoroNodeEngine';
import { KOKORO_BUILTIN_VOICES } from '../aiWorkspaceTypes';
import { kokoroBrowserEngine } from '../kokoroBrowserEngine';

function shortName(fullName: string): string {
  return fullName.split('(')[0].trim();
}

async function run() {
  // 1. Verify all 11 Kokoro .bin voice embeddings exist and have distinct SHA-256 hashes
  const assetCheck = kokoroNodeEngine.verifyAll11VoiceAssets();
  assert.equal(assetCheck.voices.length, 11, 'Expected exactly 11 Kokoro voices');
  assert.equal(assetCheck.allPresent, true, 'All 11 Kokoro .bin embedding assets must be present');
  assert.equal(assetCheck.allDistinctEmbeddings, true, 'All 11 Kokoro .bin embedding hashes must be unique');
  console.log('✓ 1. All 11 Kokoro-82M .bin voice embeddings verified distinct');

  // 2. Cache key isolation verification
  const kBella = kokoroBrowserEngine.buildCacheKey({
    text: 'Same test sentence.',
    voiceId: 'af_bella',
    speed: 1.0,
    volume: 1.0,
    dtype: 'q8',
  });
  const kMichael = kokoroBrowserEngine.buildCacheKey({
    text: 'Same test sentence.',
    voiceId: 'am_michael',
    speed: 1.0,
    volume: 1.0,
    dtype: 'q8',
  });
  const kFast = kokoroBrowserEngine.buildCacheKey({
    text: 'Same test sentence.',
    voiceId: 'af_bella',
    speed: 1.25,
    volume: 1.0,
    dtype: 'q8',
  });
  assert.notEqual(kBella, kMichael, 'Cache keys for different voiceIds must never collide');
  assert.notEqual(kBella, kFast, 'Cache keys for different speeds must never collide');
  console.log('✓ 2. Strict per-voice & per-setting cache keying verified');

  // 3. Synthesize the EXACT SAME text sentence across all 11 voices via real Kokoro-82M ONNX
  const identicalPrompt = 'Testing real Kokoro neural speech synthesis across individual speakers.';
  const identicalResults: Array<{
    voiceId: string;
    name: string;
    wavSha256: string;
    durationSec: number;
    rms: number;
    centroidHz: number;
    zcrHz: number;
    processingMs: number;
  }> = [];

  for (const v of KOKORO_BUILTIN_VOICES) {
    const res = await kokoroNodeEngine.synthesize({
      text: identicalPrompt,
      voiceId: v.id,
      speed: 1.0,
      volume: 1.0,
      variant: 'q8',
      bypassCache: true,
    });
    assert.equal(res.metrics.voiceId, v.id, `Expected voiceId ${v.id}`);
    assert.ok(res.wavBuffer.subarray(0, 4).toString('ascii') === 'RIFF', 'Valid RIFF WAV header');
    assert.ok(res.metrics.audioDurationSec > 1.0, `Expected non-empty audio for ${v.id}`);
    assert.ok(res.metrics.rms > 0.005, `Expected audible RMS for ${v.id}`);
    identicalResults.push({
      voiceId: v.id,
      name: shortName(v.name),
      wavSha256: res.metrics.wavSha256,
      durationSec: res.metrics.audioDurationSec,
      rms: res.metrics.rms,
      centroidHz: res.metrics.spectralCentroidProxyHz,
      zcrHz: res.metrics.zeroCrossingRateHz,
      processingMs: res.metrics.processingMs,
    });
  }

  const identicalHashes = new Set(identicalResults.map((r) => r.wavSha256));
  assert.equal(
    identicalHashes.size,
    11,
    `Expected 11 unique WAV SHA-256 hashes for identical prompt, got ${identicalHashes.size}`
  );
  console.log('✓ 3. Identical prompt across all 11 voices produced 11 unique neural WAV outputs:');
  console.table(identicalResults);

  // 4. Required Acceptance Test (Section 9) via live Express HTTP /api/voice/synthesize
  const app = createApiApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  try {
    const addr = server.address() as { port: number };
    const base = `http://127.0.0.1:${addr.port}`;

    // Verify /api/voice/kokoro-verify endpoint
    const vResp = await fetch(`${base}/api/voice/kokoro-verify`);
    assert.equal(vResp.status, 200);
    const vJson = (await vResp.json()) as any;
    assert.equal(vJson.ok, true);
    assert.equal(vJson.allPresent, true);
    assert.equal(vJson.allDistinctEmbeddings, true);

    const acceptanceHashes = new Set<string>();
    const acceptanceReport: any[] = [];
    for (const v of KOKORO_BUILTIN_VOICES) {
      const name = shortName(v.name);
      const sentence = `Hello! My name is ${name}. I am speaking to you using my own individual voice. It is wonderful to meet you today.`;
      const resp = await fetch(`${base}/api/voice/synthesize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: sentence,
          voiceId: v.id,
          enginePreference: 'kokoro_q8',
          speed: 1.0,
          volume: 1.0,
          bypassCache: true,
        }),
      });
      assert.equal(resp.status, 200, `HTTP synthesize failed for ${v.id}`);
      const json = (await resp.json()) as any;
      assert.equal(json.ok, true);
      assert.equal(json.metrics.voiceId, v.id);
      assert.ok(json.audioBase64 && json.audioBase64.length > 5000);
      acceptanceHashes.add(json.metrics.wavSha256);
      acceptanceReport.push({
        voice: name,
        voiceId: v.id,
        language: json.metrics.language,
        gender: json.metrics.gender,
        durationSec: json.metrics.audioDurationSec,
        wavSha256: json.metrics.wavSha256.slice(0, 16),
      });
    }
    assert.equal(acceptanceHashes.size, 11, 'Expected 11 unique WAV outputs across acceptance test');
    console.log('✓ 4. Section 9 HTTP acceptance test passed for all 11 voices:');
    console.table(acceptanceReport);

    // 5. Verify failure detection & ZERO silent voice substitution
    const badResp = await fetch(`${base}/api/voice/synthesize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Test error handling.', voiceId: 'nonexistent_voice_id' }),
    });
    assert.equal(badResp.status, 400);
    const badJson = (await badResp.json()) as any;
    assert.equal(badJson.ok, false);
    assert.ok(badJson.error.includes('has not substituted another speaker'));

    const cbResp = await fetch(`${base}/api/voice/synthesize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Test error handling.', voiceId: 'chatterbox_default' }),
    });
    assert.equal(cbResp.status, 400);
    const cbJson = (await cbResp.json()) as any;
    assert.equal(cbJson.ok, false);
    assert.ok(cbJson.error.includes('has not substituted another speaker'));
    console.log('✓ 5. Strict failure detection & zero speaker substitution verified');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  console.log('PASS: kokoro11VoicesVerification');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
