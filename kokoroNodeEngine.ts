import crypto from 'crypto';
import fs from 'fs';
import { createRequire } from 'module';
import path from 'path';
import { KOKORO_VOICES_CATALOG } from './voiceNodeStore';

const require = createRequire(import.meta.url);

export const KOKORO_NODE_MODEL_ID = 'onnx-community/Kokoro-82M-v1.0-ONNX';
export const KOKORO_NODE_MODEL_VERSION = 'Kokoro-82M-v1.0-ONNX';

const VALID_VOICE_IDS = new Set(KOKORO_VOICES_CATALOG.map((v) => v.id));

export interface NodeKokoroSynthesisResult {
  wavBuffer: Buffer;
  mimeType: string;
  metrics: {
    engine: 'kokoro_onnx';
    variant: 'q8' | 'fp32';
    backend: string;
    modelId: string;
    modelVersion: string;
    voiceId: string;
    voiceName: string;
    language: string;
    gender: string;
    embeddingSha256: string;
    wavSha256: string;
    processingMs: number;
    audioDurationSec: number;
    sampleRate: number;
    rms: number;
    peak: number;
    zeroCrossingRateHz: number;
    spectralCentroidProxyHz: number;
    fromCache: boolean;
  };
}

export interface KokoroVoiceAssetVerification {
  voiceId: string;
  name: string;
  accent: string;
  gender: string;
  languageCode: string;
  binPath: string;
  exists: boolean;
  byteLength: number;
  floatCount: number;
  embeddingSha256: string;
  firstVectorNorm: number;
}

function encodeFloat32ToWavBuffer(samples: Float32Array, sampleRate: number, volume = 1.0): Buffer {
  const n = samples.length;
  const gain = Math.max(0.0, Math.min(1.5, Number.isFinite(volume) ? volume : 1.0));
  const dataBytes = n * 2;
  const buf = Buffer.allocUnsafe(44 + dataBytes);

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

  let off = 44;
  for (let i = 0; i < n; i++) {
    let s = samples[i] * gain;
    if (s > 0.94) s = 0.94 + 0.06 * Math.tanh((s - 0.94) / 0.12);
    else if (s < -0.94) s = -0.94 - 0.06 * Math.tanh((-0.94 - s) / 0.12);
    if (s > 1) s = 1;
    else if (s < -1) s = -1;
    buf.writeInt16LE(s < 0 ? Math.round(s * 32768) : Math.round(s * 32767), off);
    off += 2;
  }
  return buf;
}

function analyzePcmSamples(samples: Float32Array, sampleRate: number) {
  const n = samples.length;
  if (n === 0) {
    return { durationSec: 0, rms: 0, peak: 0, zeroCrossingRateHz: 0, spectralCentroidProxyHz: 0 };
  }
  let sumSq = 0;
  let peak = 0;
  let crossings = 0;
  let diffEnergy = 0;
  let prev = samples[0];
  for (let i = 0; i < n; i++) {
    const v = samples[i];
    const av = Math.abs(v);
    if (av > peak) peak = av;
    sumSq += v * v;
    if ((prev >= 0 && v < 0) || (prev < 0 && v >= 0)) crossings += 1;
    if (i > 0) {
      const d = v - prev;
      diffEnergy += d * d;
    }
    prev = v;
  }
  const durationSec = n / Math.max(1, sampleRate);
  const rms = Math.sqrt(sumSq / n);
  const zcrHz = (crossings / 2) / Math.max(0.001, durationSec);
  const centroidProxyHz = Math.sqrt(diffEnergy / Math.max(1e-12, sumSq)) * (sampleRate / (2 * Math.PI));
  return {
    durationSec: Number(durationSec.toFixed(4)),
    rms: Number(rms.toFixed(5)),
    peak: Number(peak.toFixed(5)),
    zeroCrossingRateHz: Number(zcrHz.toFixed(1)),
    spectralCentroidProxyHz: Number(centroidProxyHz.toFixed(1)),
  };
}

class KokoroNodeEngineSingleton {
  private models = new Map<'q8' | 'fp32', any>();
  private loading = new Map<'q8' | 'fp32', Promise<any>>();
  private wavCache = new Map<string, NodeKokoroSynthesisResult>();
  private generationSeq = 0;
  private cancelledBeforeSeq = 0;

  getVoicesDir(): string {
    const entryDir = path.dirname(require.resolve('kokoro-js'));
    return path.resolve(entryDir, '..', 'voices');
  }

  verifyVoiceAsset(voiceId: string): KokoroVoiceAssetVerification {
    const catalog = KOKORO_VOICES_CATALOG.find((v) => v.id === voiceId);
    if (!catalog || !VALID_VOICE_IDS.has(voiceId)) {
      throw new Error(
        `Voice "${voiceId}" is not a valid Kokoro-82M voice ID. The application has not substituted another speaker.`
      );
    }
    const binPath = path.join(this.getVoicesDir(), `${voiceId}.bin`);
    if (!fs.existsSync(binPath)) {
      throw new Error(
        `Voice embedding "${voiceId}.bin" not found at "${binPath}". The application has not substituted another speaker.`
      );
    }
    const raw = fs.readFileSync(binPath);
    const embeddingSha256 = crypto.createHash('sha256').update(raw).digest('hex');
    const f32 = new Float32Array(raw.buffer, raw.byteOffset, Math.floor(raw.byteLength / 4));
    let sq = 0;
    for (let i = 0; i < Math.min(256, f32.length); i++) sq += f32[i] * f32[i];
    return {
      voiceId,
      name: catalog.name,
      accent: catalog.accent,
      gender: catalog.gender,
      languageCode: voiceId.startsWith('b') ? 'en-gb' : 'en-us',
      binPath,
      exists: true,
      byteLength: raw.byteLength,
      floatCount: f32.length,
      embeddingSha256,
      firstVectorNorm: Number(Math.sqrt(sq).toFixed(4)),
    };
  }

  verifyAll11VoiceAssets(): {
    allPresent: boolean;
    allDistinctEmbeddings: boolean;
    voices: KokoroVoiceAssetVerification[];
  } {
    const voices = KOKORO_VOICES_CATALOG.map((v) => this.verifyVoiceAsset(v.id));
    const uniqueHashes = new Set(voices.map((v) => v.embeddingSha256));
    return {
      allPresent: voices.length === 11 && voices.every((v) => v.exists && v.floatCount >= 256),
      allDistinctEmbeddings: uniqueHashes.size === 11,
      voices,
    };
  }

  private async ensureLoaded(variant: 'q8' | 'fp32'): Promise<any> {
    if (this.models.has(variant)) {
      return this.models.get(variant);
    }
    if (this.loading.has(variant)) {
      return this.loading.get(variant);
    }
    const p = (async () => {
      try {
        const { KokoroTTS } = require('kokoro-js');
        const tts = await KokoroTTS.from_pretrained(KOKORO_NODE_MODEL_ID, {
          dtype: variant,
        });
        this.models.set(variant, tts);
        return tts;
      } catch (err) {
        this.loading.delete(variant);
        throw err;
      }
    })();
    this.loading.set(variant, p);
    return p;
  }

  cancelActive() {
    this.cancelledBeforeSeq = this.generationSeq;
    return { cancelled: true };
  }

  clearCache() {
    this.wavCache.clear();
  }

  async synthesize(opts: {
    text: string;
    voiceId: string;
    speed?: number;
    volume?: number;
    variant?: 'q8' | 'fp32';
    paralinguisticRate?: number;
    customParalinguisticCues?: Array<{
      id: string;
      tag: string;
      style: string;
      triggers: string[];
      description?: string;
    }>;
    disabledParalinguisticCues?: string[];
    deletedParalinguisticCues?: string[];
    isPreview?: boolean;
    bypassCache?: boolean;
  }): Promise<NodeKokoroSynthesisResult> {
    const voiceId = String(opts.voiceId || '').trim();
    const asset = this.verifyVoiceAsset(voiceId);

    const rawText = String(opts.text || '').trim();
    if (!rawText) {
      throw new Error('Cannot synthesize empty text.');
    }

    const {
      DEFAULT_PARALINGUISTIC_RATE,
      clampParalinguisticRate,
      normalizeCustomParalinguisticCues,
      parseTextWithParalinguisticCues,
      stripAllParalinguisticTags,
      spliceAudioSegmentsPcm,
    } = await import('./src/paralinguisticCues');

    const paralinguisticRate = opts.isPreview
      ? 0
      : clampParalinguisticRate(opts.paralinguisticRate, DEFAULT_PARALINGUISTIC_RATE);
    const customCues = normalizeCustomParalinguisticCues(opts.customParalinguisticCues || []);
    const excludedCues = [
      ...(Array.isArray(opts.disabledParalinguisticCues) ? opts.disabledParalinguisticCues : []),
      ...(Array.isArray(opts.deletedParalinguisticCues) ? opts.deletedParalinguisticCues : []),
    ];
    const text =
      paralinguisticRate <= 0
        ? stripAllParalinguisticTags(rawText, customCues)
        : rawText;
    const segments =
      paralinguisticRate <= 0
        ? (text ? [{ kind: 'text' as const, text }] : [])
        : parseTextWithParalinguisticCues(text, customCues, excludedCues);

    const variant: 'q8' | 'fp32' = opts.variant === 'fp32' ? 'fp32' : 'q8';
    const speed = Math.max(0.5, Math.min(2.0, Number(opts.speed ?? 1.25) || 1.25));
    const volume = Math.max(0.0, Math.min(1.5, Number(opts.volume ?? 1.0)));

    const cacheKey = JSON.stringify([
      KOKORO_NODE_MODEL_VERSION,
      'v2-clean',
      variant,
      voiceId,
      speed.toFixed(3),
      volume.toFixed(3),
      paralinguisticRate,
      customCues.map((c) => `${c.tag}:${c.style}`).join(','),
      excludedCues.join(','),
      text,
    ]);

    if (!opts.bypassCache && this.wavCache.has(cacheKey)) {
      const hit = this.wavCache.get(cacheKey)!;
      if (hit.metrics.voiceId === voiceId) {
        return {
          ...hit,
          metrics: { ...hit.metrics, fromCache: true },
        };
      }
    }

    const mySeq = ++this.generationSeq;
    const t0 = performance.now();
    const tts = await this.ensureLoaded(variant);
    if (!Object.prototype.hasOwnProperty.call(tts.voices, voiceId)) {
      throw new Error(
        `Voice ${voiceId} is missing in Kokoro-82M model catalog. The application has not substituted another speaker.`
      );
    }

    let sampleRate = 24000;
    const pcmChunks: Float32Array[] = [];
    for (let si = 0; si < segments.length; si++) {
      if (mySeq <= this.cancelledBeforeSeq) {
        throw new Error('Speech synthesis cancelled.');
      }
      const seg = segments[si];
      if (seg.kind === 'cue') {
        if (paralinguisticRate > 0 && (seg.style === 'pause' || seg.style === 'long_pause')) {
          const pauseSec = seg.style === 'long_pause' ? 0.52 : 0.24;
          pcmChunks.push(new Float32Array(Math.floor(sampleRate * pauseSec)));
        }
      } else {
        const spokenOnly = stripAllParalinguisticTags(seg.text, customCues);
        if (!spokenOnly) continue;
        const rawAudio = await tts.generate(spokenOnly, {
          voice: voiceId,
          speed,
        });
        if (rawAudio?.sampling_rate) sampleRate = Number(rawAudio.sampling_rate);
        const chunkSamples: Float32Array = rawAudio?.audio;
        if (chunkSamples && chunkSamples.length >= 16) {
          pcmChunks.push(chunkSamples);
        }
      }
    }

    if (mySeq <= this.cancelledBeforeSeq) {
      throw new Error('Speech synthesis cancelled.');
    }

    const samples = spliceAudioSegmentsPcm(pcmChunks, sampleRate, 38);
    if (!samples || samples.length < 16) {
      throw new Error(
        `Kokoro-82M returned empty audio for voice ${voiceId}. The application has not substituted another speaker.`
      );
    }

    const wavBuffer = encodeFloat32ToWavBuffer(samples, sampleRate, volume);
    const wavSha256 = crypto.createHash('sha256').update(wavBuffer).digest('hex');
    const pcmStats = analyzePcmSamples(samples, sampleRate);
    if (pcmStats.peak <= 1e-6 || pcmStats.rms <= 1e-7) {
      throw new Error(
        `Kokoro-82M produced silent audio for voice ${voiceId}. The application has not substituted another speaker.`
      );
    }

    const voiceMeta = tts.voices[voiceId];
    const result: NodeKokoroSynthesisResult = {
      wavBuffer,
      mimeType: 'audio/wav',
      metrics: {
        engine: 'kokoro_onnx',
        variant,
        backend: `kokoro-js Node ONNX (${variant})`,
        modelId: KOKORO_NODE_MODEL_ID,
        modelVersion: KOKORO_NODE_MODEL_VERSION,
        voiceId,
        voiceName: asset.name,
        language: String(voiceMeta?.language || asset.languageCode),
        gender: String(voiceMeta?.gender || asset.gender),
        embeddingSha256: asset.embeddingSha256,
        wavSha256,
        processingMs: Math.round(performance.now() - t0),
        audioDurationSec: pcmStats.durationSec,
        sampleRate,
        rms: pcmStats.rms,
        peak: pcmStats.peak,
        zeroCrossingRateHz: pcmStats.zeroCrossingRateHz,
        spectralCentroidProxyHz: pcmStats.spectralCentroidProxyHz,
        fromCache: false,
      },
    };

    if (this.wavCache.size > 128) {
      const oldestKey = this.wavCache.keys().next().value;
      if (oldestKey) this.wavCache.delete(oldestKey);
    }
    this.wavCache.set(cacheKey, result);
    return result;
  }
}

export const kokoroNodeEngine = new KokoroNodeEngineSingleton();
