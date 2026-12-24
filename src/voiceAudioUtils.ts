import type { AiVoiceBehaviorSettings } from './aiWorkspaceTypes';

export function encodeFloat32ChunksToWavBlob(chunks: Float32Array[], sampleRate: number): Blob {
  let totalSamples = 0;
  for (const c of chunks) totalSamples += c.length;
  const dataBytes = totalSamples * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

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

  let offset = 44;
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i++) {
      const clamped = Math.max(-1, Math.min(1, chunk[i]));
      view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
      offset += 2;
    }
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const arr = await blob.arrayBuffer();
  const bytes = new Uint8Array(arr);
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export interface PreprocessedReferenceAudio {
  blob: Blob;
  durationSec: number;
  originalDurationSec: number;
  sampleRate: number;
  trimmedStartSec: number;
  trimmedEndSec: number;
  rmsDbfs: number;
  peak: number;
}

/**
 * Decodes WAV / MP3 / FLAC / M4A via WebAudio, downmixes to mono 24 kHz,
 * trims leading/trailing silence (-42 dBFS with 80ms pad), applies 10ms fade
 * edges, normalizes RMS loudness (-23 dBFS, 0.92 peak ceiling), and validates > 5.0s.
 */
export async function preprocessAudioFileToWavBlob(
  input: Blob | ArrayBuffer,
  options?: { targetSampleRate?: number; minDurationSec?: number }
): Promise<PreprocessedReferenceAudio> {
  const targetSr = options?.targetSampleRate ?? 24000;
  const minDur = options?.minDurationSec ?? 5.0;
  const arrayBuf = input instanceof Blob ? await input.arrayBuffer() : input.slice(0);
  const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
  if (!AudioCtx) {
    throw new Error('WebAudio API is unavailable in this browser.');
  }
  const decodeCtx = new AudioCtx();
  let decoded: AudioBuffer;
  try {
    decoded = await decodeCtx.decodeAudioData(arrayBuf.slice(0));
  } finally {
    decodeCtx.close().catch(() => {});
  }

  const origDur = decoded.duration;
  const srcChannels = Math.max(1, decoded.numberOfChannels);
  const offlineLen = Math.max(1, Math.ceil(decoded.duration * targetSr));
  const OfflineCtx = window.OfflineAudioContext || (window as any).webkitOfflineAudioContext;
  let mono: Float32Array;
  if (OfflineCtx) {
    const offCtx = new OfflineCtx(1, offlineLen, targetSr);
    const src = offCtx.createBufferSource();
    src.buffer = decoded;
    src.connect(offCtx.destination);
    src.start(0);
    const rendered = await offCtx.startRendering();
    mono = new Float32Array(rendered.getChannelData(0));
  } else {
    mono = new Float32Array(decoded.length);
    for (let ch = 0; ch < srcChannels; ch++) {
      const chData = decoded.getChannelData(ch);
      for (let i = 0; i < chData.length; i++) mono[i] += chData[i] / srcChannels;
    }
  }

  // Trim leading / trailing silence (-42 dBFS ~ 0.00794) with 80ms pad
  const threshold = Math.pow(10, -42 / 20);
  const padSamples = Math.floor(targetSr * 0.08);
  let start = 0;
  while (start < mono.length && Math.abs(mono[start]) < threshold) start++;
  let end = mono.length - 1;
  while (end > start && Math.abs(mono[end]) < threshold) end--;
  if (start >= end) {
    throw new Error('Reference audio appears completely silent after decoding.');
  }
  const trimStart = Math.max(0, start - padSamples);
  const trimEnd = Math.min(mono.length, end + 1 + padSamples);
  const trimmed = mono.slice(trimStart, trimEnd);

  const durationSec = trimmed.length / targetSr;
  if (durationSec <= minDur) {
    throw new Error(
      `After trimming silence, reference audio is ${durationSec.toFixed(2)}s. Chatterbox-Turbo (350M) requires > ${minDur.toFixed(1)}s (10-30s recommended).`
    );
  }

  // Loudness normalize to -23 dBFS RMS with 0.92 peak ceiling
  let sumSq = 0;
  let peak = 0;
  for (let i = 0; i < trimmed.length; i++) {
    const v = trimmed[i];
    sumSq += v * v;
    const av = Math.abs(v);
    if (av > peak) peak = av;
  }
  const rms = Math.sqrt(sumSq / Math.max(1, trimmed.length));
  const targetRms = Math.pow(10, -23 / 20);
  if (rms > 1e-6) {
    let gain = targetRms / rms;
    if (peak * gain > 0.92) gain = 0.92 / Math.max(peak, 1e-6);
    gain = Math.min(gain, 12.0);
    for (let i = 0; i < trimmed.length; i++) trimmed[i] *= gain;
  }

  // 10ms linear fade edges to eliminate clicks/pops
  const fadeSamples = Math.min(Math.floor(targetSr * 0.01), Math.floor(trimmed.length / 4));
  for (let i = 0; i < fadeSamples; i++) {
    const w = i / Math.max(1, fadeSamples);
    trimmed[i] *= w;
    trimmed[trimmed.length - 1 - i] *= w;
  }

  let finalSumSq = 0;
  let finalPeak = 0;
  for (let i = 0; i < trimmed.length; i++) {
    finalSumSq += trimmed[i] * trimmed[i];
    const av = Math.abs(trimmed[i]);
    if (av > finalPeak) finalPeak = av;
  }
  const finalRms = Math.sqrt(finalSumSq / Math.max(1, trimmed.length));
  const finalDbfs = 20 * Math.log10(Math.max(finalRms, 1e-7));

  return {
    blob: encodeFloat32ChunksToWavBlob([trimmed], targetSr),
    durationSec: Number(durationSec.toFixed(2)),
    originalDurationSec: Number(origDur.toFixed(2)),
    sampleRate: targetSr,
    trimmedStartSec: Number((trimStart / targetSr).toFixed(2)),
    trimmedEndSec: Number(((mono.length - trimEnd) / targetSr).toFixed(2)),
    rmsDbfs: Number(finalDbfs.toFixed(1)),
    peak: Number(finalPeak.toFixed(3)),
  };
}

export function refineDictatedTextClient(text: string): string {
  let cleaned = String(text || '').trim();
  if (!cleaned) return '';
  cleaned = cleaned
    .replace(/\b(um+|uh+|er+|ah+)\b[\s,]*/gi, ' ')
    .replace(/\b(you know|sort of|kind of)\s*,\s*/gi, ' ')
    .replace(/\b(v s t 3|vst three|vst3)\b/gi, 'VST3')
    .replace(/\b(b p m|bpm)\b/gi, 'BPM')
    .replace(/\b(e q|eq)\b/gi, 'EQ')
    .replace(/\b(d a w|daw)\b/gi, 'DAW')
    .replace(/\s+([,.!?;:])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned && /^[a-z]/.test(cleaned)) {
    cleaned = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  }
  if (cleaned && !/[.!?]$/.test(cleaned)) {
    cleaned += '.';
  }
  return cleaned;
}

export function splitSpeechSentencesClient(text: string, maxChars = 240): string[] {
  const cleaned = String(text || '')
    .replace(/```studio-actions[\s\S]*?```/gi, '')
    .replace(/```[\s\S]*?```/g, ' code snippet omitted. ')
    .replace(/[*_~>#`]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return [];
  const rawParts = cleaned.split(/(?<=[.!?])\s+|\n+/);
  const out: string[] = [];
  for (const part of rawParts) {
    const s = part.trim();
    if (!s) continue;
    if (s.length <= maxChars) {
      out.push(s);
      continue;
    }
    const clauses = s.split(/(?<=[,;:])\s+/);
    let buf = '';
    for (const c of clauses) {
      if (buf && buf.length + c.length + 1 > maxChars) {
        out.push(buf.trim());
        buf = c;
      } else {
        buf = `${buf} ${c}`.trim();
      }
    }
    if (buf) out.push(buf.trim());
  }
  return out;
}

export interface SpeechProgressInfo {
  phase: 'synthesizing' | 'speaking' | 'error' | 'done';
  sentenceIndex: number;
  total: number;
  voiceId?: string;
  engine?: string;
  wavSha256?: string;
  error?: string;
}

export interface SpeechQueueController {
  speakStreaming: (
    text: string,
    settings: AiVoiceBehaviorSettings,
    onProgress?: (info: SpeechProgressInfo) => void,
    options?: {
      bypassCache?: boolean;
      isPreview?: boolean;
      disabledParalinguisticCues?: string[];
      sessionId?: string | null;
    }
  ) => Promise<void>;
  stop: () => Promise<void>;
  isSpeaking: () => boolean;
}

export function createVoiceSpeechQueueController(): SpeechQueueController {
  let activeToken = 0;
  let speakingNow = false;
  let currentAudio: HTMLAudioElement | null = null;
  let currentObjectUrl: string | null = null;
  let currentAbort: AbortController | null = null;

  const cleanupAudioElement = () => {
    if (currentAudio) {
      try {
        currentAudio.onended = null;
        currentAudio.onerror = null;
        currentAudio.pause();
        currentAudio.src = '';
      } catch {}
      currentAudio = null;
    }
    if (currentObjectUrl) {
      try {
        URL.revokeObjectURL(currentObjectUrl);
      } catch {}
      currentObjectUrl = null;
    }
  };

  const stop = async () => {
    activeToken += 1;
    speakingNow = false;
    if (currentAbort) {
      try {
        currentAbort.abort();
      } catch {}
      currentAbort = null;
    }
    cleanupAudioElement();
    try {
      await fetch('/api/voice/stop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
    } catch {}
  };

  const speakStreaming = async (
    text: string,
    settings: AiVoiceBehaviorSettings,
    onProgress?: (info: SpeechProgressInfo) => void,
    options?: {
      bypassCache?: boolean;
      isPreview?: boolean;
      disabledParalinguisticCues?: string[];
      sessionId?: string | null;
    }
  ) => {
    await stop();
    const token = activeToken;
    const requestedVoiceId = String(settings.voiceId || '').trim();
    const isPreview = Boolean(options?.isPreview);
    const { isOfficialKokoroVoiceId } = await import('./kokoroBrowserEngine');
    const isChatterboxVoice = !isOfficialKokoroVoiceId(requestedVoiceId);
    const {
      DEFAULT_PARALINGUISTIC_RATE,
      clampParalinguisticRate,
      normalizeCustomParalinguisticCues,
      parseTextWithParalinguisticCues,
      stripAllParalinguisticTags,
    } = await import('./paralinguisticCues');
    const paralinguisticRate = isPreview
      ? 0
      : clampParalinguisticRate(settings.paralinguisticRate, DEFAULT_PARALINGUISTIC_RATE);
    const customCues = normalizeCustomParalinguisticCues(settings.customParalinguisticCues || []);
    const disabledCues = Array.isArray(options?.disabledParalinguisticCues)
      ? options!.disabledParalinguisticCues
      : [];
    const deletedCues = Array.isArray(settings.deletedParalinguisticCues)
      ? settings.deletedParalinguisticCues
      : [];
    const excludedCues = [...disabledCues, ...deletedCues];
    const rawSentences = splitSpeechSentencesClient(text);
    const sentences = rawSentences
      .map((s) => {
        // Keep native bracketed paralinguistic cues intact for Chatterbox-Turbo (350M) in both preview and live replies
        if (isChatterboxVoice) {
          return s.replace(/\s{2,}/g, ' ').trim();
        }
        if (isPreview || paralinguisticRate <= 0) {
          return stripAllParalinguisticTags(s, customCues);
        }
        // Only preserve explicitly emitted cues (excluding session-disabled/deleted ones); never force random static cues into plain speech
        const segs = parseTextWithParalinguisticCues(s, customCues, excludedCues);
        return segs
          .map((seg) => (seg.kind === 'text' ? seg.text : seg.rawTag))
          .join(' ')
          .replace(/\s+([,.;:!?])/g, '$1')
          .replace(/\s{2,}/g, ' ')
          .trim();
      })
      .filter(Boolean);
    if (sentences.length === 0) {
      onProgress?.({ phase: 'done', sentenceIndex: 0, total: 0, voiceId: requestedVoiceId });
      return;
    }
    speakingNow = true;

    type SynthItem =
      | { ok: true; blob: Blob; engine: string; voiceId: string; wavSha256?: string }
      | { ok: false; error: string };

    const synthSentence = async (sentence: string): Promise<SynthItem> => {
      if (token !== activeToken) {
        return { ok: false, error: 'Cancelled before synthesis.' };
      }

      const { isOfficialKokoroVoiceId, kokoroBrowserEngine } = await import('./kokoroBrowserEngine');

      if (isOfficialKokoroVoiceId(requestedVoiceId)) {
        try {
          const dtype = settings.enginePreference === 'kokoro_fp32' ? 'fp32' : 'q8';
          const res = await kokoroBrowserEngine.synthesize({
            text: sentence,
            voiceId: requestedVoiceId,
            speed: settings.speed,
            volume: settings.volume,
            dtype,
            paralinguisticRate,
            customParalinguisticCues: customCues,
            disabledParalinguisticCues: disabledCues,
            deletedParalinguisticCues: deletedCues,
            bypassCache: Boolean(options?.bypassCache),
          });
          if (token !== activeToken) {
            return { ok: false, error: 'Cancelled after synthesis.' };
          }
          if (res.voiceId !== requestedVoiceId) {
            throw new Error(
              `Voice mismatch safety abort: expected "${requestedVoiceId}" but got "${res.voiceId}".`
            );
          }
          return {
            ok: true,
            blob: res.blob,
            engine: res.backend,
            voiceId: res.voiceId,
            wavSha256: res.analysis.wavSha256,
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          return { ok: false, error: msg };
        }
      }

      // Chatterbox-Turbo (350M) or custom cloned voice via local Windows Python sidecar
      const ctrl = new AbortController();
      currentAbort = ctrl;
      try {
        const resp = await fetch('/api/voice/synthesize', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: ctrl.signal,
          body: JSON.stringify({
            text: sentence,
            voiceId: requestedVoiceId,
            enginePreference: settings.enginePreference,
            speed: settings.speed,
            expressiveness: settings.expressiveness,
            paralinguisticRate,
            customParalinguisticCues: customCues,
            disabledParalinguisticCues: disabledCues,
            deletedParalinguisticCues: deletedCues,
            isPreview,
            volume: settings.volume,
            cpuThreads: settings.cpuThreads,
            bypassCache: Boolean(options?.bypassCache),
            ...(options?.sessionId ? { sessionId: options.sessionId } : {}),
          }),
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || !data?.ok || !data?.audioBase64) {
          return {
            ok: false,
            error:
              data?.error ||
              `Voice ${requestedVoiceId} failed to synthesize (HTTP ${resp.status}). The application has not substituted another speaker.`,
          };
        }
        const binStr = atob(data.audioBase64);
        const bytes = new Uint8Array(binStr.length);
        for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
        return {
          ok: true,
          blob: new Blob([bytes.buffer], { type: data.mimeType || 'audio/wav' }),
          engine: data.metrics?.engine || settings.enginePreference,
          voiceId: data.metrics?.voiceId || requestedVoiceId,
          wavSha256: data.metrics?.wavSha256,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          ok: false,
          error: `Voice ${requestedVoiceId} failed to synthesize: ${msg}. The application has not substituted another speaker.`,
        };
      }
    };

    try {
      let nextPromise: Promise<SynthItem> | null = synthSentence(sentences[0]);

      for (let i = 0; i < sentences.length; i++) {
        if (token !== activeToken) break;
        onProgress?.({
          phase: 'synthesizing',
          sentenceIndex: i,
          total: sentences.length,
          voiceId: requestedVoiceId,
        });
        const result = await nextPromise;
        if (token !== activeToken) break;

        if (!result || !result.ok) {
          const errMsg =
            (result && 'error' in result ? result.error : '') ||
            `Voice ${requestedVoiceId} failed to synthesize. The application has not substituted another speaker.`;
          onProgress?.({
            phase: 'error',
            sentenceIndex: i,
            total: sentences.length,
            voiceId: requestedVoiceId,
            error: errMsg,
          });
          throw new Error(errMsg);
        }

        if (i + 1 < sentences.length) {
          nextPromise = synthSentence(sentences[i + 1]);
        } else {
          nextPromise = null;
        }

        onProgress?.({
          phase: 'speaking',
          sentenceIndex: i,
          total: sentences.length,
          voiceId: result.voiceId,
          engine: result.engine,
          wavSha256: result.wavSha256,
        });

        await new Promise<void>((resolve, reject) => {
          if (token !== activeToken) {
            resolve();
            return;
          }
          cleanupAudioElement();
          const url = URL.createObjectURL(result.blob);
          const audio = new Audio(url);
          audio.volume = Math.max(0.0, Math.min(1.0, Number(settings.volume ?? 1.0)));
          currentObjectUrl = url;
          currentAudio = audio;
          audio.onended = () => {
            cleanupAudioElement();
            resolve();
          };
          audio.onerror = () => {
            cleanupAudioElement();
            reject(new Error(`Audio playback failed for voice ${requestedVoiceId}.`));
          };
          audio.play().catch((err) => {
            cleanupAudioElement();
            reject(
              new Error(
                `Browser blocked or failed audio playback for ${requestedVoiceId}: ${
                  err instanceof Error ? err.message : String(err)
                }`
              )
            );
          });
        });
      }
    } finally {
      if (token === activeToken) {
        speakingNow = false;
        cleanupAudioElement();
        currentAbort = null;
        onProgress?.({
          phase: 'done',
          sentenceIndex: sentences.length,
          total: sentences.length,
          voiceId: requestedVoiceId,
        });
      }
    }
  };

  return {
    speakStreaming,
    stop,
    isSpeaking: () => speakingNow,
  };
}
