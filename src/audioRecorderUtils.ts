export const MAX_AUDIO_REFERENCES = 8;
export const MAX_RECORDING_SECONDS = 600; // 10 minutes max per take

export interface EncodedWavResult {
  wavBytes: Uint8Array;
  blob: Blob;
  durationSeconds: number;
  sampleRate: number;
  channels: number;
  peakNormalized: boolean;
  peakLinear: number;
}

export interface CompactAudioPayload {
  audioBase64: string;
  audioMimeType: string;
}

/**
 * Clamp and convert mono/stereo Float32 PCM buffers into uncompressed 24-bit PCM RIFF WAVE.
 * Applies transparent peak-normalization only when peak exceeds 0.985 so digital clipping
 * and distortion never occur.
 */
export function encodeLosslessWav24(
  channelData: Float32Array[],
  sampleRate: number,
  startSample = 0,
  endSample?: number
): EncodedWavResult {
  const numChannels = Math.max(1, Math.min(2, channelData.length));
  const sr = Math.max(8000, Math.round(Number(sampleRate) || 48000));
  const totalLen = channelData[0]?.length || 0;
  const clampedStart = Math.max(0, Math.min(totalLen, Math.floor(startSample)));
  const clampedEnd = Math.max(
    clampedStart,
    Math.min(totalLen, endSample === undefined ? totalLen : Math.floor(endSample))
  );
  const frameCount = Math.max(0, clampedEnd - clampedStart);

  let peakLinear = 0;
  for (let ch = 0; ch < numChannels; ch++) {
    const src = channelData[ch];
    if (!src) continue;
    for (let i = clampedStart; i < clampedEnd; i++) {
      const av = Math.abs(src[i]);
      if (av > peakLinear) peakLinear = av;
    }
  }

  // Only scale down when hot signal exceeds -0.13 dBFS (~0.985) so dynamics stay untouched normally
  // and hot peaks never clip.
  const peakNormalized = peakLinear > 0.985;
  const gain = peakNormalized ? 0.985 / peakLinear : 1.0;

  const bytesPerSample = 3; // 24-bit PCM
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sr * blockAlign;
  const dataBytes = frameCount * blockAlign;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // AudioFormat 1 = uncompressed PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sr, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 24, true); // 24-bit lossless PCM
  writeAscii(36, 'data');
  view.setUint32(40, dataBytes, true);

  let writeOffset = 44;
  const maxInt24 = 8388607; // 2^23 - 1
  const minInt24 = -8388608; // -2^23

  for (let i = clampedStart; i < clampedEnd; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      const raw = channelData[ch]?.[i] ?? 0;
      let scaled = raw * gain;
      if (scaled > 1) scaled = 1;
      else if (scaled < -1) scaled = -1;
      let intVal = Math.round(scaled * maxInt24);
      if (intVal > maxInt24) intVal = maxInt24;
      else if (intVal < minInt24) intVal = minInt24;
      const unsigned = intVal < 0 ? intVal + 0x1000000 : intVal;
      bytes[writeOffset] = unsigned & 0xff;
      bytes[writeOffset + 1] = (unsigned >> 8) & 0xff;
      bytes[writeOffset + 2] = (unsigned >> 16) & 0xff;
      writeOffset += 3;
    }
  }

  return {
    wavBytes: bytes,
    blob: new Blob([bytes], { type: 'audio/wav' }),
    durationSeconds: frameCount / sr,
    sampleRate: sr,
    channels: numChannels,
    peakNormalized,
    peakLinear,
  };
}

/**
 * Compute per-column peak amplitude envelope in [0..1] for Audacity / Pro Tools style waveform rendering.
 */
export function computeWaveformEnvelope(
  channelData: Float32Array[],
  totalSamples: number,
  bucketCount: number
): Float32Array {
  const count = Math.max(1, Math.floor(bucketCount));
  const out = new Float32Array(count);
  if (totalSamples <= 0 || channelData.length === 0) return out;
  const c0 = channelData[0];
  const c1 = channelData.length > 1 ? channelData[1] : null;
  const samplesPerBucket = totalSamples / count;

  for (let b = 0; b < count; b++) {
    const sStart = Math.floor(b * samplesPerBucket);
    const sEnd = Math.min(totalSamples, Math.max(sStart + 1, Math.floor((b + 1) * samplesPerBucket)));
    const stride = Math.max(1, Math.floor((sEnd - sStart) / 64));
    let peak = 0;
    for (let i = sStart; i < sEnd; i += stride) {
      const v0 = c0 ? Math.abs(c0[i]) : 0;
      const v1 = c1 ? Math.abs(c1[i]) : 0;
      const m = v0 > v1 ? v0 : v1;
      if (m > peak) peak = m;
    }
    out[b] = Math.min(1, peak);
  }
  return out;
}

/**
 * Write or overwrite PCM chunks into existing take channels cleanly at insertSample (supporting punch-in & append).
 * Returns new channel buffers resized as needed (capped at maxSamples).
 */
export function spliceAudioChunks(
  existingChannels: Float32Array[],
  incomingChannels: Float32Array[],
  insertSample: number,
  maxSamples: number
): { channels: Float32Array[]; nextInsertSample: number; totalSamples: number } {
  const numCh = Math.max(1, Math.min(2, existingChannels.length || incomingChannels.length || 1));
  const chunkLen = incomingChannels[0]?.length || 0;
  const safeInsert = Math.max(0, Math.min(maxSamples, Math.floor(insertSample)));
  const avail = Math.max(0, maxSamples - safeInsert);
  const copyLen = Math.min(chunkLen, avail);
  const existingLen = existingChannels[0]?.length || 0;
  const newTotal = Math.max(existingLen, safeInsert + copyLen);

  const outChannels: Float32Array[] = [];
  for (let ch = 0; ch < numCh; ch++) {
    const srcExisting = existingChannels[ch] || existingChannels[0];
    const srcIncoming = incomingChannels[ch] || incomingChannels[0];
    const dst = new Float32Array(newTotal);
    if (srcExisting && existingLen > 0) {
      dst.set(srcExisting.subarray(0, existingLen), 0);
    }
    if (srcIncoming && copyLen > 0) {
      dst.set(srcIncoming.subarray(0, copyLen), safeInsert);
    }
    outChannels.push(dst);
  }

  return {
    channels: outChannels,
    nextInsertSample: safeInsert + copyLen,
    totalSamples: newTotal,
  };
}

export function uint8ToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(bytes.length, i + chunkSize));
    binary += String.fromCharCode.apply(null, Array.from(slice));
  }
  return btoa(binary);
}

function encodeMono16BitWav(samples: Float32Array, sampleRate: number): Uint8Array {
  const n = samples.length;
  const buf = new ArrayBuffer(44 + n * 2);
  const dv = new DataView(buf);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) dv.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  dv.setUint32(4, 36 + n * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true);
  dv.setUint16(22, 1, true);
  dv.setUint32(24, sampleRate, true);
  dv.setUint32(28, sampleRate * 2, true);
  dv.setUint16(32, 2, true);
  dv.setUint16(34, 16, true);
  writeStr(36, 'data');
  dv.setUint32(40, n * 2, true);
  let off = 44;
  for (let i = 0; i < n; i++) {
    let s = samples[i];
    if (s > 1) s = 1;
    else if (s < -1) s = -1;
    dv.setInt16(off, s < 0 ? Math.round(s * 32768) : Math.round(s * 32767), true);
    off += 2;
  }
  return new Uint8Array(buf);
}

/**
 * Prepare compact base64 audio bytes strictly for AI multimodal inspection & lyric generation.
 * Never alters or replaces the original lossless File used for playback and export.
 */
export async function buildCompactAiAudioPayload(
  file: File,
  maxBytes = 3_000_000
): Promise<CompactAudioPayload | null> {
  try {
    const extMatch = file.name.match(/\.([a-z0-9]+)$/i);
    const ext = extMatch ? extMatch[1].toLowerCase() : '';
    const extMimeMap: Record<string, string> = {
      wav: 'audio/wav',
      mp3: 'audio/mp3',
      mpeg: 'audio/mpeg',
      m4a: 'audio/mp4',
      mp4: 'audio/mp4',
      aac: 'audio/aac',
      ogg: 'audio/ogg',
      oga: 'audio/ogg',
      opus: 'audio/ogg',
      flac: 'audio/flac',
      webm: 'audio/webm',
      aiff: 'audio/aiff',
      aif: 'audio/aiff',
    };
    const inferredMime =
      file.type && file.type.startsWith('audio/')
        ? file.type.split(';')[0].trim()
        : extMimeMap[ext] || 'audio/wav';

    const directGeminiSupported = new Set([
      'audio/wav',
      'audio/x-wav',
      'audio/wave',
      'audio/mp3',
      'audio/mpeg',
      'audio/aiff',
      'audio/aac',
      'audio/ogg',
      'audio/flac',
      'audio/mp4',
      'audio/webm',
    ]);

    if (file.size > 0 && file.size <= maxBytes && directGeminiSupported.has(inferredMime)) {
      const ab = await file.arrayBuffer();
      return {
        audioBase64: uint8ToBase64(new Uint8Array(ab)),
        audioMimeType: inferredMime === 'audio/x-wav' || inferredMime === 'audio/wave' ? 'audio/wav' : inferredMime,
      };
    }

    // Downsample large lossless recordings cleanly into a 16kHz 16-bit mono WAV window (<= ~1.5 MB)
    const AudioCtx =
      typeof window !== 'undefined'
        ? window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
        : undefined;
    if (!AudioCtx) return null;
    const ctx = new AudioCtx();
    try {
      const decoded = await ctx.decodeAudioData(await file.arrayBuffer());
      const srcSr = decoded.sampleRate || 44100;
      const targetSr = 16000;
      const maxWindowSec = Math.min(decoded.duration || 0, 45);
      const targetLen = Math.max(1024, Math.floor(maxWindowSec * targetSr));
      const monoOut = new Float32Array(targetLen);
      const c0 = decoded.getChannelData(0);
      const c1 = decoded.numberOfChannels > 1 ? decoded.getChannelData(1) : null;
      const ratio = srcSr / targetSr;
      const srcAvail = decoded.length;
      for (let i = 0; i < targetLen; i++) {
        const srcIdx = Math.min(srcAvail - 1, Math.floor(i * ratio));
        monoOut[i] = c1 ? (c0[srcIdx] + c1[srcIdx]) * 0.5 : c0[srcIdx];
      }
      const wavBytes = encodeMono16BitWav(monoOut, targetSr);
      return {
        audioBase64: uint8ToBase64(wavBytes),
        audioMimeType: 'audio/wav',
      };
    } finally {
      ctx.close?.().catch(() => {});
    }
  } catch {
    return null;
  }
}
