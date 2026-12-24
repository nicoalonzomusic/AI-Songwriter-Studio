import { KOKORO_BUILTIN_VOICES } from './aiWorkspaceTypes';

export const KOKORO_OFFICIAL_MODEL_ID = 'onnx-community/Kokoro-82M-v1.0-ONNX';
export const KOKORO_MODEL_VERSION = 'Kokoro-82M-v1.0-ONNX';

export type KokoroDtype = 'q8' | 'fp32';
export type KokoroDevice = 'wasm' | 'webgpu';

export interface KokoroLoadProgress {
  status: string;
  file?: string;
  progress?: number;
  loaded?: number;
  total?: number;
}

export interface KokoroAudioAnalysis {
  wavSha256: string;
  durationSec: number;
  sampleRate: number;
  sampleCount: number;
  rms: number;
  peak: number;
  zeroCrossingRateHz: number;
  spectralCentroidProxyHz: number;
}

export interface KokoroSynthesizedResult {
  voiceId: string;
  text: string;
  speed: number;
  volume: number;
  dtype: KokoroDtype;
  modelVersion: string;
  backend: string;
  blob: Blob;
  audioBuffer: ArrayBuffer;
  generationMs: number;
  analysis: KokoroAudioAnalysis;
  voiceMeta: {
    name: string;
    language: string;
    gender: string;
  };
  fromCache: boolean;
}

const VALID_KOKORO_IDS = new Set(KOKORO_BUILTIN_VOICES.map((v) => v.id));

export function isOfficialKokoroVoiceId(voiceId: string): boolean {
  return VALID_KOKORO_IDS.has(String(voiceId || '').trim());
}

export function encodePcmFloat32ToWavBuffer(samples: Float32Array, sampleRate: number, volume = 1.0): ArrayBuffer {
  const n = samples.length;
  const gain = Math.max(0.0, Math.min(1.5, Number.isFinite(volume) ? volume : 1.0));
  const dataBytes = n * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buf);

  const writeStr = (off: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataBytes, true);

  let off = 44;
  for (let i = 0; i < n; i++) {
    let val = samples[i] * gain;
    if (val > 0.94) val = 0.94 + 0.06 * Math.tanh((val - 0.94) / 0.12);
    else if (val < -0.94) val = -0.94 - 0.06 * Math.tanh((-0.94 - val) / 0.12);
    const clamped = Math.max(-1, Math.min(1, val));
    view.setInt16(off, clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767), true);
    off += 2;
  }
  return buf;
}

export async function sha256HexFromBuffer(buf: ArrayBuffer | Uint8Array): Promise<string> {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (typeof crypto !== 'undefined' && crypto.subtle?.digest) {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  // Fallback deterministic FNV-1a 64-bit hex if WebCrypto subtle is unavailable (e.g. insecure test context)
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h1 ^= bytes[i];
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= bytes[bytes.length - 1 - i];
    h2 = Math.imul(h2, 0x01000193);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

export function analyzePcmFloat32(samples: Float32Array, sampleRate: number): Omit<KokoroAudioAnalysis, 'wavSha256'> {
  const n = samples.length;
  if (n === 0) {
    return {
      durationSec: 0,
      sampleRate,
      sampleCount: 0,
      rms: 0,
      peak: 0,
      zeroCrossingRateHz: 0,
      spectralCentroidProxyHz: 0,
    };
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
    if ((prev >= 0 && v < 0) || (prev < 0 && v >= 0)) {
      crossings += 1;
    }
    if (i > 0) {
      const d = v - prev;
      diffEnergy += d * d;
    }
    prev = v;
  }
  const durationSec = n / Math.max(1, sampleRate);
  const rms = Math.sqrt(sumSq / n);
  const zcrHz = (crossings / 2) / Math.max(0.001, durationSec);
  // First-difference energy ratio correlates cleanly with spectral brightness / formant height
  const centroidProxyHz = Math.sqrt(diffEnergy / Math.max(1e-12, sumSq)) * (sampleRate / (2 * Math.PI));
  return {
    durationSec: Number(durationSec.toFixed(3)),
    sampleRate,
    sampleCount: n,
    rms: Number(rms.toFixed(5)),
    peak: Number(peak.toFixed(5)),
    zeroCrossingRateHz: Number(zcrHz.toFixed(1)),
    spectralCentroidProxyHz: Number(centroidProxyHz.toFixed(1)),
  };
}

export async function inspectWavArrayBuffer(wavBuffer: ArrayBuffer): Promise<KokoroAudioAnalysis> {
  const view = new DataView(wavBuffer);
  let sampleRate = 24000;
  let dataOffset = 44;
  let dataBytes = Math.max(0, wavBuffer.byteLength - 44);
  if (wavBuffer.byteLength >= 44) {
    sampleRate = view.getUint32(24, true) || 24000;
    let off = 12;
    while (off + 8 <= wavBuffer.byteLength) {
      const id =
        String.fromCharCode(view.getUint8(off)) +
        String.fromCharCode(view.getUint8(off + 1)) +
        String.fromCharCode(view.getUint8(off + 2)) +
        String.fromCharCode(view.getUint8(off + 3));
      const sz = view.getUint32(off + 4, true);
      if (id === 'data') {
        dataOffset = off + 8;
        dataBytes = Math.min(sz, wavBuffer.byteLength - dataOffset);
        break;
      }
      off += 8 + sz + (sz % 2);
    }
  }
  const n = Math.floor(dataBytes / 2);
  const pcm = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    pcm[i] = view.getInt16(dataOffset + i * 2, true) / 32768;
  }
  const stats = analyzePcmFloat32(pcm, sampleRate);
  const wavSha256 = await sha256HexFromBuffer(wavBuffer);
  return { ...stats, wavSha256 };
}

class KokoroBrowserEngineSingleton {
  private instances = new Map<string, any>();
  private loadingPromises = new Map<string, Promise<any>>();
  private cache = new Map<string, KokoroSynthesizedResult>();
  private lastStatus: {
    state: 'idle' | 'loading' | 'ready' | 'error';
    dtype: KokoroDtype;
    device: KokoroDevice;
    progressPercent: number;
    statusText: string;
    error: string | null;
  } = {
    state: 'idle',
    dtype: 'q8',
    device: 'wasm',
    progressPercent: 0,
    statusText: 'Idle (loads on first Kokoro synthesis in AI Studio Live Preview)',
    error: null,
  };

  private statusListeners = new Set<(st: typeof this.lastStatus) => void>();

  subscribeStatus(fn: (st: typeof this.lastStatus) => void): () => void {
    this.statusListeners.add(fn);
    fn({ ...this.lastStatus });
    return () => this.statusListeners.delete(fn);
  }

  getStatus() {
    return { ...this.lastStatus };
  }

  private emitStatus(patch: Partial<typeof this.lastStatus>) {
    this.lastStatus = { ...this.lastStatus, ...patch };
    for (const fn of this.statusListeners) {
      try {
        fn({ ...this.lastStatus });
      } catch {}
    }
  }

  buildCacheKey(params: {
    text: string;
    voiceId: string;
    speed: number;
    volume: number;
    dtype: KokoroDtype;
    modelVersion?: string;
  }): string {
    return JSON.stringify([
      params.modelVersion || KOKORO_MODEL_VERSION,
      params.dtype,
      params.voiceId,
      Number(params.speed).toFixed(3),
      Number(params.volume).toFixed(3),
      params.text,
    ]);
  }

  clearAudioCache() {
    this.cache.clear();
  }

  private async ensureModelLoaded(
    dtype: KokoroDtype,
    device: KokoroDevice = 'wasm',
    onProgress?: (p: KokoroLoadProgress) => void
  ): Promise<any> {
    const key = `${dtype}:${device}`;
    if (this.instances.has(key)) {
      return this.instances.get(key);
    }
    if (this.loadingPromises.has(key)) {
      return this.loadingPromises.get(key);
    }

    const p = (async () => {
      this.emitStatus({
        state: 'loading',
        dtype,
        device,
        progressPercent: 5,
        statusText: `Loading Kokoro-82M (${dtype.toUpperCase()}, ${device.toUpperCase()}) from ${KOKORO_OFFICIAL_MODEL_ID}...`,
        error: null,
      });

      try {
        const mod = await import('kokoro-js');
        const { KokoroTTS, env } = mod;
        // Serve ONNX Runtime Web WASM from same-origin Express /kokoro-wasm/ when running inside iframe preview
        if (typeof window !== 'undefined' && env) {
          env.wasmPaths = `${window.location.origin}/kokoro-wasm/`;
        }

        const fileProgress = new Map<string, number>();
        const tts = await KokoroTTS.from_pretrained(KOKORO_OFFICIAL_MODEL_ID, {
          dtype,
          device,
          progress_callback: (info: any) => {
            if (onProgress) onProgress(info);
            if (info?.file && typeof info?.progress === 'number') {
              fileProgress.set(String(info.file), info.progress);
              const vals = Array.from(fileProgress.values());
              const avg = vals.reduce((a, b) => a + b, 0) / Math.max(1, vals.length);
              this.emitStatus({
                state: 'loading',
                progressPercent: Math.max(5, Math.min(99, Math.round(avg))),
                statusText: `Downloading Kokoro-82M (${info.file}): ${Math.round(info.progress)}%`,
              });
            }
          },
        });

        this.instances.set(key, tts);
        this.emitStatus({
          state: 'ready',
          dtype,
          device,
          progressPercent: 100,
          statusText: `Kokoro-82M (${dtype.toUpperCase()}, ${device.toUpperCase()}) ready — 11 neural voices loaded`,
          error: null,
        });
        return tts;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.loadingPromises.delete(key);
        this.emitStatus({
          state: 'error',
          error: msg,
          statusText: `Browser Kokoro WASM failed: ${msg}`,
        });
        throw err;
      }
    })();

    this.loadingPromises.set(key, p);
    return p;
  }

  async synthesize(opts: {
    text: string;
    voiceId: string;
    speed?: number;
    volume?: number;
    dtype?: KokoroDtype;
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
    onProgress?: (p: KokoroLoadProgress) => void;
  }): Promise<KokoroSynthesizedResult> {
    const voiceId = String(opts.voiceId || '').trim();
    if (!isOfficialKokoroVoiceId(voiceId)) {
      throw new Error(
        `Voice "${voiceId}" is not a valid Kokoro-82M voice ID. The application has not substituted another speaker.`
      );
    }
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
    } = await import('./paralinguisticCues');

    const isPreview = Boolean(opts.isPreview);
    const paralinguisticRate = isPreview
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
    const speed = Math.max(0.5, Math.min(2.0, Number(opts.speed ?? 1.25) || 1.25));
    const volume = Math.max(0.0, Math.min(1.5, Number(opts.volume ?? 1.0)));
    const dtype: KokoroDtype = opts.dtype === 'fp32' ? 'fp32' : 'q8';

    const cacheKey = this.buildCacheKey({
      text: `${stripAllParalinguisticTags(text, customCues)}|v2-clean|pr=${paralinguisticRate}|ex=${excludedCues.join(',')}|cc=${customCues.map((c) => `${c.tag}:${c.style}`).join(',')}`,
      voiceId,
      speed,
      volume,
      dtype,
      modelVersion: KOKORO_MODEL_VERSION,
    });

    if (!opts.bypassCache && this.cache.has(cacheKey)) {
      const hit = this.cache.get(cacheKey)!;
      // Defensive check: verify cached voiceId strictly matches requested voiceId
      if (hit.voiceId === voiceId) {
        return { ...hit, fromCache: true };
      }
    }

    const t0 = performance.now();
    // Try Browser kokoro-js WASM first; if iframe/WASM fails, call Node kokoro-js neural backend (/api/voice/synthesize) — NEVER speechSynthesis!
    let browserFailure: string | null = null;
    if (typeof window !== 'undefined') {
      try {
        const tts = await this.ensureModelLoaded(dtype, 'wasm', opts.onProgress);
        const voicesMap = tts?.voices || {};
        if (!Object.prototype.hasOwnProperty.call(voicesMap, voiceId)) {
          throw new Error(
            `Voice ${voiceId} failed to load from Kokoro voice catalog. The application has not substituted another speaker.`
          );
        }

        let sampleRate = 24000;
        const pcmChunks: Float32Array[] = [];
        for (let si = 0; si < segments.length; si++) {
          const seg = segments[si];
          if (seg.kind === 'cue') {
            // Never splice synthetic static/noise bursts into neural voice output; preserve clean silent pause beats only.
            if (paralinguisticRate > 0 && (seg.style === 'pause' || seg.style === 'long_pause')) {
              const pauseSec = seg.style === 'long_pause' ? 0.52 : 0.24;
              pcmChunks.push(new Float32Array(Math.floor(sampleRate * pauseSec)));
            }
          } else {
            const spokenOnly = stripAllParalinguisticTags(seg.text, customCues);
            if (!spokenOnly) continue;
            const rawAudio = await tts.generate(spokenOnly, {
              voice: voiceId as keyof typeof tts.voices,
              speed,
            });
            const chunkSamples: Float32Array = rawAudio?.audio;
            if (rawAudio?.sampling_rate) {
              sampleRate = Number(rawAudio.sampling_rate);
            }
            if (chunkSamples && chunkSamples.length >= 16) {
              pcmChunks.push(chunkSamples);
            }
          }
        }

        const samples = spliceAudioSegmentsPcm(pcmChunks, sampleRate, 38);
        if (!samples || samples.length < 16) {
          throw new Error(`Kokoro-82M returned empty PCM audio for voice ${voiceId}.`);
        }

        const wavBuffer = encodePcmFloat32ToWavBuffer(samples, sampleRate, volume);
        const blob = new Blob([wavBuffer], { type: 'audio/wav' });
        const analysis = await inspectWavArrayBuffer(wavBuffer);
        if (analysis.peak <= 1e-6 || analysis.rms <= 1e-7) {
          throw new Error(`Kokoro-82M produced silent PCM audio for voice ${voiceId}.`);
        }

        const meta = voicesMap[voiceId] || { name: voiceId, language: 'en-us', gender: 'Unknown' };
        const result: KokoroSynthesizedResult = {
          voiceId,
          text,
          speed,
          volume,
          dtype,
          modelVersion: KOKORO_MODEL_VERSION,
          backend: `kokoro-js Browser WASM (${dtype})`,
          blob,
          audioBuffer: wavBuffer,
          generationMs: Math.round(performance.now() - t0),
          analysis,
          voiceMeta: {
            name: String(meta.name || voiceId),
            language: String(meta.language || 'en-us'),
            gender: String(meta.gender || 'Unknown'),
          },
          fromCache: false,
        };
        this.cache.set(cacheKey, result);
        return result;
      } catch (err) {
        browserFailure = err instanceof Error ? err.message : String(err);
      }
    }

    // Secondary neural path: Server-side Node kokoro-js (exact same Kokoro-82M ONNX model + .bin voice embeddings)
    try {
      const resp = await fetch('/api/voice/synthesize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text,
          voiceId,
          enginePreference: dtype === 'fp32' ? 'kokoro_fp32' : 'kokoro_q8',
          speed,
          volume,
          isPreview,
          paralinguisticRate,
          customParalinguisticCues: customCues,
          disabledParalinguisticCues: excludedCues,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data?.ok || !data?.audioBase64) {
        const detail = data?.error || `HTTP ${resp.status}`;
        throw new Error(
          `Voice ${voiceId} failed to load${browserFailure ? ` (Browser WASM: ${browserFailure}; Server ONNX: ${detail})` : `: ${detail}`}. The application has not substituted another speaker.`
        );
      }

      if (data?.metrics?.voiceId && data.metrics.voiceId !== voiceId) {
        throw new Error(
          `Voice mismatch safety abort: requested "${voiceId}" but server returned "${data.metrics.voiceId}".`
        );
      }

      const binStr = atob(data.audioBase64);
      const bytes = new Uint8Array(binStr.length);
      for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
      const wavBuffer = bytes.buffer;
      const blob = new Blob([wavBuffer], { type: data.mimeType || 'audio/wav' });
      const analysis = await inspectWavArrayBuffer(wavBuffer);
      if (analysis.peak <= 1e-6 || analysis.rms <= 1e-7) {
        throw new Error(`Kokoro-82M produced silent audio for voice ${voiceId}.`);
      }

      const catalogMeta = KOKORO_BUILTIN_VOICES.find((v) => v.id === voiceId);
      const result: KokoroSynthesizedResult = {
        voiceId,
        text,
        speed,
        volume,
        dtype,
        modelVersion: KOKORO_MODEL_VERSION,
        backend: String(data?.metrics?.backend || `kokoro-js Server ONNX (${dtype})`),
        blob,
        audioBuffer: wavBuffer,
        generationMs: Math.round(performance.now() - t0),
        analysis,
        voiceMeta: {
          name: catalogMeta?.name || voiceId,
          language: voiceId.startsWith('b') ? 'en-gb' : 'en-us',
          gender: catalogMeta?.gender || 'Unknown',
        },
        fromCache: false,
      };
      this.cache.set(cacheKey, result);
      return result;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(
        msg.includes('has not substituted another speaker')
          ? msg
          : `Voice ${voiceId} failed to load: ${msg}. The application has not substituted another speaker.`
      );
    }
  }
}

export const kokoroBrowserEngine = new KokoroBrowserEngineSingleton();
