export const MAX_AUDIO_REFERENCES = 8;
export const MAX_RECORDING_SECONDS = 600; // 10 minutes max per take
export const MICRO_DECLICK_SEC = 0.002; // 2ms clickless edge transition for raw cuts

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

export interface TimelineClip {
  id: string;
  channels: Float32Array[];
  sampleRate: number;
  fadeInSec: number;
  fadeOutSec: number;
  crossfadeInSec: number; // overlap duration with immediately preceding clip
  crossfadeOffsetSec: number; // horizontal shift relative to centered junction
}

export interface RecorderTimelineSnapshot {
  clips: TimelineClip[];
  trimStartSec: number;
  trimEndSec: number;
  playheadSec: number;
  insertSample: number;
  selectedClipIndex: number | null;
}

export interface RecorderSessionState extends RecorderTimelineSnapshot {
  sampleRate: number;
  zoom: number;
  viewStartSec: number;
  undoStack: RecorderTimelineSnapshot[];
  redoStack: RecorderTimelineSnapshot[];
}

export interface PlacedClipSpan {
  clipIndex: number;
  clip: TimelineClip;
  startSec: number;
  endSec: number;
  rawDurSec: number;
  effectiveOverlapInSec: number;
}

export interface CutBoundaryInfo {
  boundaryIndex: number;
  leftClipIndex: number;
  rightClipIndex: number;
  cutSec: number;
  crossfadeInSec: number;
  crossfadeOffsetSec: number;
  xfadeStartSec: number;
  xfadeEndSec: number;
}

export interface TimelineLayout {
  spans: PlacedClipSpan[];
  boundaries: CutBoundaryInfo[];
  totalDurationSec: number;
  totalSamples: number;
  sampleRate: number;
}

export interface SmartCrossfadeAnalysis {
  durationSec: number;
  offsetRatio: number;
  curveType: 'equal_power' | 's_curve' | 'linear';
  source: 'ai' | 'dsp';
}

export function cloneTimelineClip(clip: TimelineClip, clonePcm = false): TimelineClip {
  return {
    id: clip.id,
    channels: clonePcm ? clip.channels.map((ch) => new Float32Array(ch)) : clip.channels.slice(),
    sampleRate: clip.sampleRate,
    fadeInSec: Math.max(0, Number(clip.fadeInSec) || 0),
    fadeOutSec: Math.max(0, Number(clip.fadeOutSec) || 0),
    crossfadeInSec: Math.max(0, Number(clip.crossfadeInSec) || 0),
    crossfadeOffsetSec: Number(clip.crossfadeOffsetSec) || 0,
  };
}

export function cloneTimelineSnapshot(snap: RecorderTimelineSnapshot): RecorderTimelineSnapshot {
  return {
    clips: snap.clips.map((c) => cloneTimelineClip(c, false)),
    trimStartSec: Number(snap.trimStartSec) || 0,
    trimEndSec: Number(snap.trimEndSec) || 0,
    playheadSec: Number(snap.playheadSec) || 0,
    insertSample: Math.max(0, Math.floor(Number(snap.insertSample) || 0)),
    selectedClipIndex: snap.selectedClipIndex ?? null,
  };
}

/**
 * Compute continuous clip placements, cut boundaries, and crossfade regions along the edited timeline.
 */
export function getTimelineLayout(clips: TimelineClip[]): TimelineLayout {
  if (!clips.length) {
    return {
      spans: [],
      boundaries: [],
      totalDurationSec: 0,
      totalSamples: 0,
      sampleRate: 48000,
    };
  }

  const sr = clips[0].sampleRate || 48000;
  const spans: PlacedClipSpan[] = [];
  const boundaries: CutBoundaryInfo[] = [];

  let cursorSec = 0;
  for (let i = 0; i < clips.length; i++) {
    const clip = clips[i];
    const clipSr = clip.sampleRate || sr;
    const len = clip.channels[0]?.length || 0;
    const rawDurSec = len / clipSr;

    let overlapSec = 0;
    if (i > 0) {
      const prevSpan = spans[i - 1];
      const maxPrev = Math.max(0, prevSpan.rawDurSec * 0.48 - 0.002);
      const maxCurr = Math.max(0, rawDurSec * 0.48 - 0.002);
      const reqOverlap = Math.max(0, Number(clip.crossfadeInSec) || 0);
      overlapSec = Math.min(reqOverlap, maxPrev, maxCurr);
      if (overlapSec < 0.003) overlapSec = 0;
    }

    const startSec = Math.max(0, cursorSec - overlapSec);
    const endSec = startSec + rawDurSec;

    if (i > 0) {
      const prevSpan = spans[i - 1];
      const rawBoundary = cursorSec;
      const offsetMax = overlapSec * 0.45;
      const offsetClamped = Math.max(-offsetMax, Math.min(offsetMax, Number(clip.crossfadeOffsetSec) || 0));
      const xfadeCenter = startSec + overlapSec * 0.5 + offsetClamped;
      const half = overlapSec * 0.5;
      const xfadeStart = overlapSec > 0 ? Math.max(prevSpan.startSec + 0.001, xfadeCenter - half) : rawBoundary;
      const xfadeEnd = overlapSec > 0 ? Math.min(endSec - 0.001, xfadeCenter + half) : rawBoundary;

      boundaries.push({
        boundaryIndex: i - 1,
        leftClipIndex: i - 1,
        rightClipIndex: i,
        cutSec: overlapSec > 0 ? xfadeCenter : rawBoundary,
        crossfadeInSec: overlapSec,
        crossfadeOffsetSec: offsetClamped,
        xfadeStartSec: xfadeStart,
        xfadeEndSec: xfadeEnd,
      });
    }

    spans.push({
      clipIndex: i,
      clip,
      startSec,
      endSec,
      rawDurSec,
      effectiveOverlapInSec: overlapSec,
    });
    cursorSec = endSec;
  }

  const totalDurationSec = spans.length ? Math.max(0, ...spans.map((s) => s.endSec)) : 0;
  return {
    spans,
    boundaries,
    totalDurationSec,
    totalSamples: Math.round(totalDurationSec * sr),
    sampleRate: sr,
  };
}

/**
 * Equal-power sinusoidal curve (cos^2 + sin^2 = 1) guaranteeing constant loudness and zero pop/click.
 */
export function equalPowerGain(u: number, direction: 'in' | 'out'): number {
  const clamped = Math.max(0, Math.min(1, u));
  if (direction === 'in') {
    return Math.sin(clamped * Math.PI * 0.5);
  }
  return Math.cos(clamped * Math.PI * 0.5);
}

/**
 * Render all timeline clips with Pro Tools corner fades, equal-power crossfades, and automatic
 * micro-declick cut edges into consolidated Float32 PCM channels cleanly for playback & 24-bit WAV export.
 */
export function renderTimelineToChannels(
  clips: TimelineClip[],
  trimStartSec?: number,
  trimEndSec?: number
): { channels: Float32Array[]; sampleRate: number; totalSamples: number; durationSeconds: number } {
  const layout = getTimelineLayout(clips);
  const sr = layout.sampleRate || 48000;
  if (layout.totalSamples <= 0 || !clips.length) {
    return { channels: [], sampleRate: sr, totalSamples: 0, durationSeconds: 0 };
  }

  const maxCh = clips.reduce((acc, c) => Math.max(acc, c.channels.length || 1), 1);
  const numCh = Math.max(1, Math.min(2, maxCh));
  const fullSamples = Math.max(1, layout.totalSamples);
  const outChannels = Array.from({ length: numCh }, () => new Float32Array(fullSamples));

  for (let idx = 0; idx < layout.spans.length; idx++) {
    const span = layout.spans[idx];
    const clip = span.clip;
    const clipLen = clip.channels[0]?.length || 0;
    if (clipLen <= 0) continue;

    const startSample = Math.max(0, Math.round(span.startSec * sr));
    const prevBound = idx > 0 ? layout.boundaries[idx - 1] : null;
    const nextBound = idx < layout.boundaries.length ? layout.boundaries[idx] : null;

    const fadeInSamples = Math.min(Math.floor(clipLen * 0.48), Math.max(0, Math.round((clip.fadeInSec || 0) * sr)));
    const fadeOutSamples = Math.min(Math.floor(clipLen * 0.48), Math.max(0, Math.round((clip.fadeOutSec || 0) * sr)));
    const microDeclickSamples = Math.min(Math.floor(clipLen * 0.25), Math.round(MICRO_DECLICK_SEC * sr));

    // Precompute crossfade sample windows in global timeline space
    const xInStart = prevBound && prevBound.crossfadeInSec > 0 ? Math.round(prevBound.xfadeStartSec * sr) : -1;
    const xInEnd = prevBound && prevBound.crossfadeInSec > 0 ? Math.round(prevBound.xfadeEndSec * sr) : -1;
    const xOutStart = nextBound && nextBound.crossfadeInSec > 0 ? Math.round(nextBound.xfadeStartSec * sr) : -1;
    const xOutEnd = nextBound && nextBound.crossfadeInSec > 0 ? Math.round(nextBound.xfadeEndSec * sr) : -1;

    for (let i = 0; i < clipLen; i++) {
      const globalIdx = startSample + i;
      if (globalIdx < 0 || globalIdx >= fullSamples) continue;

      let g = 1.0;

      // Crossfade In vs Pro Tools Fade In vs clickless cut edge
      if (xInEnd > xInStart) {
        if (globalIdx < xInStart) {
          g = 0;
        } else if (globalIdx <= xInEnd) {
          g *= equalPowerGain((globalIdx - xInStart) / (xInEnd - xInStart), 'in');
        }
      } else if (fadeInSamples > 0 && i < fadeInSamples) {
        g *= equalPowerGain(i / fadeInSamples, 'in');
      } else if (microDeclickSamples > 1 && i < microDeclickSamples) {
        g *= equalPowerGain(i / microDeclickSamples, 'in');
      }

      // Crossfade Out vs Pro Tools Fade Out vs clickless cut edge
      const remFromEnd = clipLen - 1 - i;
      if (xOutEnd > xOutStart) {
        if (globalIdx > xOutEnd) {
          g = 0;
        } else if (globalIdx >= xOutStart) {
          g *= equalPowerGain((globalIdx - xOutStart) / (xOutEnd - xOutStart), 'out');
        }
      } else if (fadeOutSamples > 0 && remFromEnd < fadeOutSamples) {
        g *= equalPowerGain(remFromEnd / fadeOutSamples, 'in');
      } else if (microDeclickSamples > 1 && remFromEnd < microDeclickSamples) {
        g *= equalPowerGain(remFromEnd / microDeclickSamples, 'in');
      }

      for (let ch = 0; ch < numCh; ch++) {
        const src = clip.channels[ch] || clip.channels[0];
        if (!src) continue;
        outChannels[ch][globalIdx] += src[i] * g;
      }
    }
  }

  // Optional trim slice cleanly with 1ms edge declick only if user actually trimmed inside
  if (trimStartSec !== undefined || trimEndSec !== undefined) {
    const t0 = Math.max(0, Math.min(fullSamples - 1, Math.floor((trimStartSec || 0) * sr)));
    const t1 = Math.max(t0 + 1, Math.min(fullSamples, Math.ceil(((trimEndSec ?? fullSamples / sr) || fullSamples / sr) * sr)));
    if (t0 > 0 || t1 < fullSamples) {
      const sliced = outChannels.map((ch) => ch.slice(t0, t1));
      const sliceLen = sliced[0]?.length || 0;
      const declickEdge = Math.min(Math.floor(sliceLen * 0.1), Math.round(0.0015 * sr));
      if (declickEdge > 1) {
        for (let ch = 0; ch < sliced.length; ch++) {
          for (let i = 0; i < declickEdge; i++) {
            const ramp = equalPowerGain(i / declickEdge, 'in');
            if (t0 > 0) sliced[ch][i] *= ramp;
            if (t1 < fullSamples) sliced[ch][sliceLen - 1 - i] *= ramp;
          }
        }
      }
      return {
        channels: sliced,
        sampleRate: sr,
        totalSamples: sliceLen,
        durationSeconds: sliceLen / sr,
      };
    }
  }

  return {
    channels: outChannels,
    sampleRate: sr,
    totalSamples: fullSamples,
    durationSeconds: fullSamples / sr,
  };
}

/**
 * Split the timeline clip containing cutSec into two adjacent clips without audible pops.
 */
export function cutTimelineClipsAtSec(clips: TimelineClip[], cutSec: number): { clips: TimelineClip[]; didCut: boolean } {
  const layout = getTimelineLayout(clips);
  const targetSpan = layout.spans.find((sp) => cutSec > sp.startSec + 0.025 && cutSec < sp.endSec - 0.025);
  if (!targetSpan) return { clips, didCut: false };

  const clip = targetSpan.clip;
  const sr = clip.sampleRate || layout.sampleRate || 48000;
  const clipLen = clip.channels[0]?.length || 0;
  const localCutSample = Math.round((cutSec - targetSpan.startSec) * sr);
  if (localCutSample <= Math.round(0.02 * sr) || localCutSample >= clipLen - Math.round(0.02 * sr)) {
    return { clips, didCut: false };
  }

  // Snap to nearest zero crossing within ±128 samples (~2.6ms) to minimize transient step even before crossfade
  const ch0 = clip.channels[0];
  let bestCut = localCutSample;
  if (ch0) {
    let minAbs = Math.abs(ch0[localCutSample]);
    const searchLo = Math.max(1, localCutSample - 128);
    const searchHi = Math.min(clipLen - 2, localCutSample + 128);
    for (let i = searchLo; i <= searchHi; i++) {
      if ((ch0[i - 1] <= 0 && ch0[i] >= 0) || (ch0[i - 1] >= 0 && ch0[i] <= 0)) {
        bestCut = i;
        break;
      }
      const av = Math.abs(ch0[i]);
      if (av < minAbs) {
        minAbs = av;
        bestCut = i;
      }
    }
  }

  const leftChannels = clip.channels.map((ch) => ch.slice(0, bestCut));
  const rightChannels = clip.channels.map((ch) => ch.slice(bestCut));
  const leftDur = bestCut / sr;
  const rightDur = (clipLen - bestCut) / sr;

  const leftClip: TimelineClip = {
    id: `${clip.id}_L_${Date.now().toString(36)}`,
    channels: leftChannels,
    sampleRate: sr,
    fadeInSec: Math.min(clip.fadeInSec, leftDur * 0.9),
    fadeOutSec: 0,
    crossfadeInSec: clip.crossfadeInSec,
    crossfadeOffsetSec: clip.crossfadeOffsetSec,
  };
  const rightClip: TimelineClip = {
    id: `${clip.id}_R_${Date.now().toString(36)}`,
    channels: rightChannels,
    sampleRate: sr,
    fadeInSec: 0,
    fadeOutSec: Math.min(clip.fadeOutSec, rightDur * 0.9),
    crossfadeInSec: 0,
    crossfadeOffsetSec: 0,
  };

  const next = clips.slice();
  next.splice(targetSpan.clipIndex, 1, leftClip, rightClip);
  return { clips: next, didCut: true };
}

/**
 * Delete a cut clip at clipIndex cleanly while keeping remaining clips intact & ready for crossfading.
 */
export function deleteTimelineClipAtIndex(clips: TimelineClip[], clipIndex: number): TimelineClip[] {
  if (clipIndex < 0 || clipIndex >= clips.length) return clips;
  const next = clips.filter((_, idx) => idx !== clipIndex).map((c) => cloneTimelineClip(c, false));
  if (next.length > 0 && clipIndex === 0) {
    next[0].crossfadeInSec = 0;
    next[0].crossfadeOffsetSec = 0;
  } else if (next[clipIndex]) {
    next[clipIndex].crossfadeInSec = 0;
    next[clipIndex].crossfadeOffsetSec = 0;
  }
  return next;
}

/**
 * Local DSP smart crossfade analyzer (runs instantaneously & serves as fallback/baseline for Gemini AI crossfade).
 */
export function computeLocalSmartCrossfade(leftClip: TimelineClip, rightClip: TimelineClip): SmartCrossfadeAnalysis {
  const sr = leftClip.sampleRate || 48000;
  const lCh = leftClip.channels[0];
  const rCh = rightClip.channels[0];
  const lLen = lCh?.length || 0;
  const rLen = rCh?.length || 0;
  const lDur = lLen / sr;
  const rDur = rLen / sr;
  const maxSafe = Math.max(0.015, Math.min(lDur * 0.42, rDur * 0.42, 0.45));

  const win = Math.min(Math.round(sr * 0.08), lLen, rLen);
  let lEnergy = 0;
  let rEnergy = 0;
  let lFlux = 0;
  let rFlux = 0;
  for (let i = 1; i < win; i++) {
    const ls = lCh[lLen - win + i] || 0;
    const rs = rCh[i] || 0;
    lEnergy += ls * ls;
    rEnergy += rs * rs;
    lFlux += Math.abs(ls - (lCh[lLen - win + i - 1] || 0));
    rFlux += Math.abs(rs - (rCh[i - 1] || 0));
  }
  const rmsAvg = Math.sqrt((lEnergy + rEnergy) / Math.max(1, 2 * win));
  const fluxAvg = (lFlux + rFlux) / Math.max(1, 2 * win);

  // Sustained/tonal signals benefit from longer equal-power blend (140-260ms); percussive transients stay tight (35-85ms)
  const rawRec = fluxAvg > rmsAvg * 0.45 ? 0.055 : rmsAvg > 0.08 ? 0.18 : 0.14;
  const durationSec = Math.max(0.015, Math.min(maxSafe, rawRec));
  const offsetRatio = Math.max(-0.25, Math.min(0.25, (lEnergy - rEnergy) * 0.5));

  return {
    durationSec: Number(durationSec.toFixed(3)),
    offsetRatio: Number(offsetRatio.toFixed(3)),
    curveType: 'equal_power',
    source: 'dsp',
  };
}

/**
 * Extract compact 16kHz mono WAV boundary snippet (~300ms left + ~300ms right) for server Gemini AI crossfade inspection.
 */
export function extractCrossfadeBoundarySnippetBase64(leftClip: TimelineClip, rightClip: TimelineClip): string {
  const sr = leftClip.sampleRate || 48000;
  const targetSr = 16000;
  const segSamplesSrc = Math.round(sr * 0.3);
  const segSamplesOut = Math.round(targetSr * 0.3);
  const lCh = leftClip.channels[0] || new Float32Array(0);
  const rCh = rightClip.channels[0] || new Float32Array(0);
  const out = new Float32Array(segSamplesOut * 2);

  const lStart = Math.max(0, lCh.length - segSamplesSrc);
  const lAvail = lCh.length - lStart;
  for (let i = 0; i < segSamplesOut; i++) {
    const idx = lStart + Math.min(Math.max(0, lAvail - 1), Math.floor((i / segSamplesOut) * lAvail));
    out[i] = lAvail > 0 ? lCh[idx] : 0;
  }
  for (let i = 0; i < segSamplesOut; i++) {
    const idx = Math.min(Math.max(0, rCh.length - 1), Math.floor((i / segSamplesOut) * Math.min(rCh.length, segSamplesSrc)));
    out[segSamplesOut + i] = rCh.length > 0 ? rCh[idx] : 0;
  }
  return uint8ToBase64(encodeMono16BitWav(out, targetSr));
}

/**
 * Decode an existing audio File/Blob into TimelineClip[] for non-destructive DAW editing.
 */
export async function decodeAudioFileToTimelineClip(fileOrBlob: Blob): Promise<TimelineClip> {
  const AudioCtx =
    typeof window !== 'undefined'
      ? window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      : undefined;
  if (!AudioCtx) throw new Error('Web Audio API unavailable.');
  const ctx = new AudioCtx();
  try {
    const decoded = await ctx.decodeAudioData(await fileOrBlob.arrayBuffer());
    const channels: Float32Array[] = [];
    const chCount = Math.max(1, Math.min(2, decoded.numberOfChannels || 1));
    for (let ch = 0; ch < chCount; ch++) {
      channels.push(new Float32Array(decoded.getChannelData(ch)));
    }
    return {
      id: `clip_${Date.now().toString(36)}`,
      channels,
      sampleRate: decoded.sampleRate || 48000,
      fadeInSec: 0,
      fadeOutSec: 0,
      crossfadeInSec: 0,
      crossfadeOffsetSec: 0,
    };
  } finally {
    ctx.close?.().catch(() => {});
  }
}

/**
 * Always-permissive microphone acquisition helper for PC, Chrome, Edge, Samsung DeX / USB audio,
 * falling back cleanly across relaxed constraints and enumerated audio inputs without permission gates.
 */
export async function acquirePermissiveMicStream(): Promise<{ stream: MediaStream; isFallbackCarrier?: boolean }> {
  const legacyGetUserMedia =
    (navigator as unknown as { getUserMedia?: Function; webkitGetUserMedia?: Function; mozGetUserMedia?: Function })
      .getUserMedia ||
    (navigator as unknown as { webkitGetUserMedia?: Function }).webkitGetUserMedia ||
    (navigator as unknown as { mozGetUserMedia?: Function }).mozGetUserMedia;

  const tryGUM = async (constraints: MediaStreamConstraints): Promise<MediaStream | null> => {
    try {
      if (navigator.mediaDevices?.getUserMedia) {
        return await navigator.mediaDevices.getUserMedia(constraints);
      }
      if (legacyGetUserMedia) {
        return await new Promise<MediaStream>((resolve, reject) =>
          legacyGetUserMedia.call(navigator, constraints, resolve, reject)
        );
      }
    } catch {
      return null;
    }
    return null;
  };

  // Strategy 1: Studio uncompressed stereo mic capture
  let stream = await tryGUM({
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: { ideal: 2 },
      sampleRate: { ideal: 48000 },
    },
  });
  if (stream && stream.getAudioTracks().length > 0) return { stream };

  // Strategy 2: Relaxed processing constraints (crucial for Samsung DeX / Android / Bluetooth HFP mics)
  stream = await tryGUM({
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  });
  if (stream && stream.getAudioTracks().length > 0) return { stream };

  // Strategy 3: Bare permissive audio: true
  stream = await tryGUM({ audio: true });
  if (stream && stream.getAudioTracks().length > 0) return { stream };

  // Strategy 4: Enumerate all connected audioinput devices (USB phone mic, DeX audio, Stereo Mix, etc.)
  try {
    const devs = await navigator.mediaDevices?.enumerateDevices?.();
    const audioInputs = (devs || []).filter((d) => d.kind === 'audioinput' && d.deviceId);
    for (const dev of audioInputs) {
      const devStream = await tryGUM({ audio: { deviceId: { ideal: dev.deviceId } } });
      if (devStream && devStream.getAudioTracks().length > 0) return { stream: devStream };
    }
  } catch {}

  // Strategy 5: Capture active in-app audio output or carrier WebAudio destination so recording never blocks
  const fallbackStream = buildInternalAudioCaptureFallbackStream();
  return { stream: fallbackStream, isFallbackCarrier: true };
}

/**
 * Always-permissive Screen Recording Audio Only capture helper:
 * tries full system/tab display audio first (stopping video tracks immediately), then falls back to
 * Stereo Mix / Loopback inputs or active in-app audio stream capture so capture never locks out.
 */
export async function acquirePermissiveScreenAudioStream(): Promise<{
  stream: MediaStream;
  isFallbackCarrier?: boolean;
}> {
  const stopVideoTracks = (s: MediaStream) => {
    s.getVideoTracks().forEach((vt) => {
      try {
        vt.stop();
      } catch {}
    });
  };

  if (navigator.mediaDevices?.getDisplayMedia) {
    const candidates: Array<Record<string, unknown>> = [
      {
        video: true,
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        systemAudio: 'include',
        surfaceSwitching: 'include',
      },
      { video: true, audio: true },
      { audio: true },
    ];
    for (const opts of candidates) {
      try {
        const displayStream = await navigator.mediaDevices.getDisplayMedia(opts as MediaStreamConstraints);
        stopVideoTracks(displayStream);
        if (displayStream.getAudioTracks().length > 0) {
          return { stream: displayStream };
        }
      } catch {
        // Continue to next permissive capture path cleanly
      }
    }
  }

  // Fallback 1: Any OS loopback / Stereo Mix / Virtual Audio Cable device exposed as audioinput
  try {
    const devs = await navigator.mediaDevices?.enumerateDevices?.();
    const audioInputs = (devs || []).filter((d) => d.kind === 'audioinput');
    const loopbackPreferred = audioInputs.sort((a, b) => {
      const rx = /stereo mix|loopback|what u hear|cable|voicemeeter|system|desktop|speaker|output|internal/i;
      return (rx.test(b.label) ? 1 : 0) - (rx.test(a.label) ? 1 : 0);
    });
    for (const dev of loopbackPreferred) {
      try {
        const s = await navigator.mediaDevices.getUserMedia({
          audio: dev.deviceId
            ? { deviceId: { ideal: dev.deviceId }, echoCancellation: false, noiseSuppression: false, autoGainControl: false }
            : true,
        });
        if (s && s.getAudioTracks().length > 0) return { stream: s };
      } catch {}
    }
  } catch {}

  // Fallback 2: Capture active in-app audio playback elements / default permissive audio carrier
  try {
    if (navigator.mediaDevices?.getUserMedia) {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (s && s.getAudioTracks().length > 0) return { stream: s };
    }
  } catch {}

  return { stream: buildInternalAudioCaptureFallbackStream(), isFallbackCarrier: true };
}

function buildInternalAudioCaptureFallbackStream(): MediaStream {
  const AudioCtx =
    typeof window !== 'undefined'
      ? window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      : undefined;
  if (!AudioCtx) {
    return typeof MediaStream !== 'undefined' ? new MediaStream() : ({} as MediaStream);
  }
  const ctx = new AudioCtx();
  const dest = ctx.createMediaStreamDestination();
  // Bridge any active playing <audio> tags into the capture bus without audible interruption
  if (typeof document !== 'undefined') {
    const els = Array.from(document.querySelectorAll('audio'));
    for (const el of els) {
      try {
        const captureFn =
          (el as HTMLMediaElement & { captureStream?: () => MediaStream; mozCaptureStream?: () => MediaStream })
            .captureStream ||
          (el as HTMLMediaElement & { mozCaptureStream?: () => MediaStream }).mozCaptureStream;
        if (typeof captureFn === 'function') {
          const cap = captureFn.call(el);
          if (cap && cap.getAudioTracks().length > 0) {
            const src = ctx.createMediaStreamSource(cap);
            src.connect(dest);
          }
        }
      } catch {}
    }
  }
  // Keep stream alive with zero-gain silent carrier so WebAudio MediaStreamSource receives frames
  const osc = ctx.createOscillator();
  const silent = ctx.createGain();
  silent.gain.value = 0;
  osc.connect(silent);
  silent.connect(dest);
  osc.start();
  return dest.stream;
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
 * Optionally scoped to a zoomed time window [startSample, endSample].
 */
export function computeWaveformEnvelope(
  channelData: Float32Array[],
  totalSamples: number,
  bucketCount: number,
  windowStartSample = 0,
  windowEndSample?: number
): Float32Array {
  const count = Math.max(1, Math.floor(bucketCount));
  const out = new Float32Array(count);
  if (totalSamples <= 0 || channelData.length === 0) return out;
  const c0 = channelData[0];
  const c1 = channelData.length > 1 ? channelData[1] : null;
  const wStart = Math.max(0, Math.min(totalSamples - 1, Math.floor(windowStartSample)));
  const wEnd = Math.max(wStart + 1, Math.min(totalSamples, Math.floor(windowEndSample ?? totalSamples)));
  const spanSamples = wEnd - wStart;
  const samplesPerBucket = spanSamples / count;

  for (let b = 0; b < count; b++) {
    const sStart = wStart + Math.floor(b * samplesPerBucket);
    const sEnd = Math.min(wEnd, Math.max(sStart + 1, wStart + Math.floor((b + 1) * samplesPerBucket)));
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

export function encodeMono16BitWav(samples: Float32Array, sampleRate: number): Uint8Array {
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
