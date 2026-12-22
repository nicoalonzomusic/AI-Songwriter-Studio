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
    options?: { bypassCache?: boolean }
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
    options?: { bypassCache?: boolean }
  ) => {
    await stop();
    const token = activeToken;
    const requestedVoiceId = String(settings.voiceId || '').trim();
    const {
      DEFAULT_PARALINGUISTIC_RATE,
      applyParalinguisticRateToText,
      clampParalinguisticRate,
      createParalinguisticRateState,
      normalizeCustomParalinguisticCues,
    } = await import('./paralinguisticCues');
    const paralinguisticRate = clampParalinguisticRate(
      settings.paralinguisticRate,
      DEFAULT_PARALINGUISTIC_RATE
    );
    const customCues = normalizeCustomParalinguisticCues(settings.customParalinguisticCues || []);
    const rateState = createParalinguisticRateState();
    const rawSentences = splitSpeechSentencesClient(text);
    const sentences = rawSentences
      .map((s) => applyParalinguisticRateToText(s, paralinguisticRate, customCues, rateState))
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

      // Chatterbox Nano or custom cloned voice via local Windows Python sidecar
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
            volume: settings.volume,
            cpuThreads: settings.cpuThreads,
            bypassCache: Boolean(options?.bypassCache),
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
