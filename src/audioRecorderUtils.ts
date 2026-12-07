export const MAX_AUDIO_REFERENCES = 12;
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
  gain?: number; // linear clip gain multiplier (default 1.0)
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
    gain: clip.gain !== undefined && Number.isFinite(clip.gain) ? Math.max(0, Math.min(4, clip.gain)) : 1,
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

      const clipGain = clip.gain !== undefined && Number.isFinite(clip.gain) ? Math.max(0, Math.min(4, clip.gain)) : 1;
      for (let ch = 0; ch < numCh; ch++) {
        const src = clip.channels[ch] || clip.channels[0];
        if (!src) continue;
        outChannels[ch][globalIdx] += src[i] * g * clipGain;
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
 * Extract an exact TimelineClip containing the audio rendered between [startSec, endSec].
 * Used by Pro Tools Copy (C / Ctrl+C), Cut (X / Ctrl+X), and Duplicate (Ctrl+D).
 */
export function extractTimelineRangeClip(
  clips: TimelineClip[],
  startSec: number,
  endSec: number
): TimelineClip | null {
  const s0 = Math.max(0, Math.min(startSec, endSec));
  const s1 = Math.max(startSec, endSec);
  if (s1 - s0 < 0.005 || clips.length === 0) return null;
  const rendered = renderTimelineToChannels(clips, s0, s1);
  if (!rendered.channels.length || rendered.totalSamples <= 0) return null;
  return {
    id: `clip_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    channels: rendered.channels.map((ch) => new Float32Array(ch)),
    sampleRate: rendered.sampleRate || 48000,
    fadeInSec: 0,
    fadeOutSec: 0,
    crossfadeInSec: 0,
    crossfadeOffsetSec: 0,
    gain: 1,
  };
}

/**
 * Delete/Clear a timeline range [startSec, endSec] cleanly, keeping surrounding audio intact.
 * Used by Selection Delete/Backspace, Cut (X), Trim Start to Cursor (A), Trim End to Cursor (S).
 */
export function deleteTimelineRange(
  clips: TimelineClip[],
  startSec: number,
  endSec: number
): { clips: TimelineClip[]; didEdit: boolean } {
  const layout = getTimelineLayout(clips);
  const total = layout.totalDurationSec;
  const s0 = Math.max(0, Math.min(total, Math.min(startSec, endSec)));
  const s1 = Math.max(0, Math.min(total, Math.max(startSec, endSec)));
  if (s1 - s0 < 0.005 || clips.length === 0 || total <= 0) {
    return { clips, didEdit: false };
  }

  const next: TimelineClip[] = [];
  for (const span of layout.spans) {
    const c = span.clip;
    const sr = c.sampleRate || layout.sampleRate || 48000;
    const cLen = c.channels[0]?.length || 0;
    if (cLen <= 0) continue;

    // Completely unaffected clip
    if (span.endSec <= s0 + 0.001 || span.startSec >= s1 - 0.001) {
      next.push(cloneTimelineClip(c, false));
      continue;
    }

    // Completely removed clip
    if (span.startSec >= s0 - 0.001 && span.endSec <= s1 + 0.001) {
      continue;
    }

    const cutStartSample = Math.max(0, Math.min(cLen, Math.round((s0 - span.startSec) * sr)));
    const cutEndSample = Math.max(cutStartSample, Math.min(cLen, Math.round((s1 - span.startSec) * sr)));

    if (cutStartSample > Math.round(0.005 * sr)) {
      const leftChannels = c.channels.map((ch) => ch.slice(0, cutStartSample));
      next.push({
        id: `${c.id}_pL_${Date.now().toString(36)}`,
        channels: leftChannels,
        sampleRate: sr,
        fadeInSec: Math.min(c.fadeInSec, (cutStartSample / sr) * 0.9),
        fadeOutSec: cutEndSample < cLen ? 0 : Math.min(c.fadeOutSec, (cutStartSample / sr) * 0.9),
        crossfadeInSec: next.length === 0 ? 0 : c.crossfadeInSec,
        crossfadeOffsetSec: next.length === 0 ? 0 : c.crossfadeOffsetSec,
        gain: c.gain ?? 1,
      });
    }
    if (cLen - cutEndSample > Math.round(0.005 * sr)) {
      const rightChannels = c.channels.map((ch) => ch.slice(cutEndSample));
      const rDur = (cLen - cutEndSample) / sr;
      next.push({
        id: `${c.id}_pR_${Date.now().toString(36)}`,
        channels: rightChannels,
        sampleRate: sr,
        fadeInSec: cutStartSample > 0 ? 0 : Math.min(c.fadeInSec, rDur * 0.9),
        fadeOutSec: Math.min(c.fadeOutSec, rDur * 0.9),
        crossfadeInSec: 0,
        crossfadeOffsetSec: 0,
        gain: c.gain ?? 1,
      });
    }
  }

  if (next.length > 0) {
    next[0].crossfadeInSec = 0;
    next[0].crossfadeOffsetSec = 0;
  }
  return { clips: next, didEdit: true };
}

/**
 * Destructively trim the entire timeline to the selection [startSec, endSec] (Pro Tools Ctrl+T).
 */
export function trimTimelineClipsToSelection(
  clips: TimelineClip[],
  startSec: number,
  endSec: number
): { clips: TimelineClip[]; didEdit: boolean } {
  const extracted = extractTimelineRangeClip(clips, startSec, endSec);
  if (!extracted) return { clips, didEdit: false };
  return { clips: [extracted], didEdit: true };
}

/**
 * Insert a clip cleanly at insertSec (splitting any spanned clip at insertSec).
 * Used by Paste (V / Ctrl+V) and Duplicate (Ctrl+D).
 */
export function insertClipAtSec(
  clips: TimelineClip[],
  clipToInsert: TimelineClip,
  insertSec: number
): { clips: TimelineClip[]; insertedClipIndex: number; endSec: number } {
  const pasted = cloneTimelineClip(clipToInsert, true);
  pasted.id = `clip_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  pasted.crossfadeInSec = 0;
  pasted.crossfadeOffsetSec = 0;

  if (clips.length === 0) {
    const dur = (pasted.channels[0]?.length || 0) / (pasted.sampleRate || 48000);
    return { clips: [pasted], insertedClipIndex: 0, endSec: dur };
  }

  const layout = getTimelineLayout(clips);
  const clamped = Math.max(0, Math.min(layout.totalDurationSec, insertSec));
  let working = clips.map((c) => cloneTimelineClip(c, false));

  if (clamped <= 0.025) {
    working.unshift(pasted);
    if (working[1]) {
      working[1].crossfadeInSec = 0;
      working[1].crossfadeOffsetSec = 0;
    }
    const nextLayout = getTimelineLayout(working);
    return { clips: working, insertedClipIndex: 0, endSec: nextLayout.spans[0]?.endSec || 0 };
  }

  if (clamped >= layout.totalDurationSec - 0.025) {
    working.push(pasted);
    const nextLayout = getTimelineLayout(working);
    const idx = working.length - 1;
    return { clips: working, insertedClipIndex: idx, endSec: nextLayout.spans[idx]?.endSec || nextLayout.totalDurationSec };
  }

  const cutRes = cutTimelineClipsAtSec(working, clamped);
  working = cutRes.clips;
  const postCutLayout = getTimelineLayout(working);
  let insertIdx = working.length;
  for (let i = 0; i < postCutLayout.spans.length; i++) {
    if (Math.abs(postCutLayout.spans[i].startSec - clamped) < 0.04 || postCutLayout.spans[i].startSec >= clamped) {
      insertIdx = i;
      break;
    }
  }
  working.splice(insertIdx, 0, pasted);
  if (working[0]) {
    working[0].crossfadeInSec = 0;
    working[0].crossfadeOffsetSec = 0;
  }
  const finalLayout = getTimelineLayout(working);
  return {
    clips: working,
    insertedClipIndex: insertIdx,
    endSec: finalLayout.spans[insertIdx]?.endSec || finalLayout.totalDurationSec,
  };
}

/**
 * Mute / Silence a timeline range [startSec, endSec] smoothly with 2ms fade edges.
 */
export function silenceTimelineRange(
  clips: TimelineClip[],
  startSec: number,
  endSec: number
): { clips: TimelineClip[]; didEdit: boolean } {
  const layout = getTimelineLayout(clips);
  const s0 = Math.max(0, Math.min(layout.totalDurationSec, Math.min(startSec, endSec)));
  const s1 = Math.max(0, Math.min(layout.totalDurationSec, Math.max(startSec, endSec)));
  if (s1 - s0 < 0.005 || clips.length === 0) return { clips, didEdit: false };

  const next = clips.map((c, idx) => {
    const span = layout.spans[idx];
    if (!span || span.endSec <= s0 || span.startSec >= s1) return cloneTimelineClip(c, false);
    const copy = cloneTimelineClip(c, true);
    const sr = copy.sampleRate || 48000;
    const len = copy.channels[0]?.length || 0;
    const a0 = Math.max(0, Math.round((s0 - span.startSec) * sr));
    const a1 = Math.min(len, Math.round((s1 - span.startSec) * sr));
    const ramp = Math.min(Math.round(sr * 0.002), Math.floor((a1 - a0) / 4));
    for (const ch of copy.channels) {
      for (let i = a0; i < a1; i++) {
        if (ramp > 1 && i - a0 < ramp) {
          ch[i] *= 1 - (i - a0) / ramp;
        } else if (ramp > 1 && a1 - 1 - i < ramp) {
          ch[i] *= 1 - (a1 - 1 - i) / ramp;
        } else {
          ch[i] = 0;
        }
      }
    }
    return copy;
  });
  return { clips: next, didEdit: true };
}

/**
 * Reverse PCM audio within [startSec, endSec] or full clip at clipIndex.
 */
export function reverseTimelineRangeOrClip(
  clips: TimelineClip[],
  startSec: number | null,
  endSec: number | null,
  clipIndex: number | null
): { clips: TimelineClip[]; didEdit: boolean } {
  const layout = getTimelineLayout(clips);
  if (!clips.length) return { clips, didEdit: false };

  const hasRange = startSec !== null && endSec !== null && Math.abs(endSec - startSec) >= 0.01;
  if (hasRange) {
    const s0 = Math.max(0, Math.min(startSec!, endSec!));
    const s1 = Math.min(layout.totalDurationSec, Math.max(startSec!, endSec!));
    const next = clips.map((c, idx) => {
      const span = layout.spans[idx];
      if (!span || span.endSec <= s0 || span.startSec >= s1) return cloneTimelineClip(c, false);
      const copy = cloneTimelineClip(c, true);
      const sr = copy.sampleRate || 48000;
      const len = copy.channels[0]?.length || 0;
      const a0 = Math.max(0, Math.round((s0 - span.startSec) * sr));
      const a1 = Math.min(len - 1, Math.round((s1 - span.startSec) * sr));
      for (const ch of copy.channels) {
        let l = a0;
        let r = a1;
        while (l < r) {
          const tmp = ch[l];
          ch[l] = ch[r];
          ch[r] = tmp;
          l++;
          r--;
        }
      }
      return copy;
    });
    return { clips: next, didEdit: true };
  }

  const targetIdx = clipIndex !== null && clips[clipIndex] ? clipIndex : 0;
  const next = clips.map((c, idx) => {
    if (idx !== targetIdx) return cloneTimelineClip(c, false);
    const copy = cloneTimelineClip(c, true);
    for (const ch of copy.channels) ch.reverse();
    const prevFadeIn = copy.fadeInSec;
    copy.fadeInSec = copy.fadeOutSec;
    copy.fadeOutSec = prevFadeIn;
    return copy;
  });
  return { clips: next, didEdit: true };
}

/**
 * Normalize peak amplitude of selected range or clip to targetPeak (~0.95 / -0.4 dBFS).
 */
export function normalizeTimelineRangeOrClip(
  clips: TimelineClip[],
  startSec: number | null,
  endSec: number | null,
  clipIndex: number | null,
  targetPeak = 0.95
): { clips: TimelineClip[]; didEdit: boolean } {
  const layout = getTimelineLayout(clips);
  if (!clips.length) return { clips, didEdit: false };
  const hasRange = startSec !== null && endSec !== null && Math.abs(endSec - startSec) >= 0.01;
  const s0 = hasRange ? Math.max(0, Math.min(startSec!, endSec!)) : 0;
  const s1 = hasRange ? Math.min(layout.totalDurationSec, Math.max(startSec!, endSec!)) : layout.totalDurationSec;
  const targetIdx = !hasRange && clipIndex !== null && clips[clipIndex] ? clipIndex : null;

  let peak = 0;
  clips.forEach((c, idx) => {
    const span = layout.spans[idx];
    if (!span) return;
    if (targetIdx !== null && idx !== targetIdx) return;
    if (hasRange && (span.endSec <= s0 || span.startSec >= s1)) return;
    const sr = c.sampleRate || 48000;
    const len = c.channels[0]?.length || 0;
    const a0 = hasRange ? Math.max(0, Math.round((s0 - span.startSec) * sr)) : 0;
    const a1 = hasRange ? Math.min(len, Math.round((s1 - span.startSec) * sr)) : len;
    const g = c.gain ?? 1;
    for (const ch of c.channels) {
      for (let i = a0; i < a1; i++) {
        const av = Math.abs(ch[i] * g);
        if (av > peak) peak = av;
      }
    }
  });

  if (peak <= 1e-6) return { clips, didEdit: false };
  const scale = targetPeak / peak;

  const next = clips.map((c, idx) => {
    const span = layout.spans[idx];
    if (!span) return cloneTimelineClip(c, false);
    if (targetIdx !== null && idx !== targetIdx) return cloneTimelineClip(c, false);
    if (hasRange && (span.endSec <= s0 || span.startSec >= s1)) return cloneTimelineClip(c, false);
    const copy = cloneTimelineClip(c, true);
    const sr = copy.sampleRate || 48000;
    const len = copy.channels[0]?.length || 0;
    const a0 = hasRange ? Math.max(0, Math.round((s0 - span.startSec) * sr)) : 0;
    const a1 = hasRange ? Math.min(len, Math.round((s1 - span.startSec) * sr)) : len;
    for (const ch of copy.channels) {
      for (let i = a0; i < a1; i++) {
        ch[i] = Math.max(-1, Math.min(1, ch[i] * scale));
      }
    }
    return copy;
  });
  return { clips: next, didEdit: true };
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

export interface CaptureEnvironmentProfile {
  mode: 'samsung-dex-phone' | 'android-phone' | 'windows-pc-desktop' | 'web-desktop';
  isPhoneOrDeX: boolean;
  isWindowsPc: boolean;
  isSamsungDeX: boolean;
  label: string;
}

export interface DetectedAudioInputInfo {
  deviceId: string;
  label: string;
  isProInterface: boolean;
  isPhoneMic: boolean;
  isLoopback: boolean;
}

const PRO_INTERFACE_RX =
  /apollo|universal audio|uad|twin|usb audio|focusrite|scarlett|steinberg|motu|rme|audient|ssl|presonus|behringer|m-audio|preamp|interface|line in/i;
const PHONE_MIC_RX = /built-in|internal|phone|android|galaxy|samsung|camcorder|handset|earpiece|speakerphone|mic array/i;
const LOOPBACK_RX =
  /stereo mix|loopback|what u hear|cable|voicemeeter|system|desktop|speaker|output|internal audio|remote submix|monitor/i;
const DESKTOP_DRIVER_RX =
  /realtek|apollo|universal audio|uad|focusrite|wasapi|high definition audio|stereo mix|voicemeeter|nvidia|amd high/i;

export function detectCaptureEnvironment(
  inputLabels: string[] = [],
  navOverride?: { userAgent?: string; platform?: string; maxTouchPoints?: number; screenWidth?: number }
): CaptureEnvironmentProfile {
  if (typeof navigator === 'undefined' && !navOverride) {
    return {
      mode: 'web-desktop',
      isPhoneOrDeX: false,
      isWindowsPc: false,
      isSamsungDeX: false,
      label: 'Desktop Browser',
    };
  }
  const ua = navOverride?.userAgent ?? navigator?.userAgent ?? '';
  const platform = navOverride?.platform ?? navigator?.platform ?? '';
  const maxTouch =
    navOverride?.maxTouchPoints ?? (typeof navigator?.maxTouchPoints === 'number' ? navigator.maxTouchPoints : 0);
  const joinedLabels = inputLabels.join(' ');
  const hasDesktopDriverLabel = DESKTOP_DRIVER_RX.test(joinedLabels);
  const hasPhoneDriverLabel = /android|camcorder|earpiece|speakerphone|remote submix|samsung/i.test(joinedLabels);

  const isExplicitAndroid = /Android|SamsungBrowser/i.test(ua);
  const isArmAndroidPlatform =
    /\barm\b|armv\d|aarch64|android/i.test(platform) && !/Windows|Win32|Win64|MacIntel|MacPPC|iPhone|iPad/i.test(platform);
  // Brave Beta in Samsung DeX Desktop-Site mode can spoof X11; Linux x86_64 UA (even with maxTouchPoints=0 on USB/HDMI monitor),
  // but keeps ARM platform or phone audio drivers or touch capability and lacks Windows drivers.
  const isSpoofedDeX =
    !/Windows NT|Win64|Win32|Mac OS X|Macintosh/i.test(ua) &&
    !hasDesktopDriverLabel &&
    (isArmAndroidPlatform ||
      hasPhoneDriverLabel ||
      (maxTouch > 0 && /X11|Linux/i.test(ua)));
  const isPhoneOrDeX = isExplicitAndroid || isSpoofedDeX;

  const scrW =
    navOverride?.screenWidth ??
    (typeof window !== 'undefined' ? Math.max(window.screen?.width || 0, window.innerWidth || 0) : 0);
  const isSamsungDeX = isPhoneOrDeX && (/DeX/i.test(ua) || isArmAndroidPlatform || scrW >= 960);

  if (isPhoneOrDeX) {
    return {
      mode: isSamsungDeX ? 'samsung-dex-phone' : 'android-phone',
      isPhoneOrDeX: true,
      isWindowsPc: false,
      isSamsungDeX,
      label: isSamsungDeX ? 'Samsung DeX (Galaxy Phone)' : 'Android Phone',
    };
  }

  const isWindowsPc = /Windows NT|Win64|Win32/i.test(ua) || /Win/i.test(platform) || hasDesktopDriverLabel;
  return {
    mode: isWindowsPc ? 'windows-pc-desktop' : 'web-desktop',
    isPhoneOrDeX: false,
    isWindowsPc,
    isSamsungDeX: false,
    label: isWindowsPc ? 'Windows PC' : 'Desktop Browser',
  };
}

export async function listAudioInputDevices(): Promise<{
  devices: DetectedAudioInputInfo[];
  env: CaptureEnvironmentProfile;
}> {
  let rawInputs: MediaDeviceInfo[] = [];
  try {
    const devs = await navigator.mediaDevices?.enumerateDevices?.();
    rawInputs = (devs || []).filter((d) => d.kind === 'audioinput');
  } catch {}
  const labels = rawInputs.map((d) => d.label || '');
  const env = detectCaptureEnvironment(labels);
  const devices: DetectedAudioInputInfo[] = rawInputs.map((d, idx) => {
    const label = d.label || `Audio Input ${idx + 1}`;
    return {
      deviceId: d.deviceId,
      label,
      isProInterface: PRO_INTERFACE_RX.test(label),
      isPhoneMic: PHONE_MIC_RX.test(label),
      isLoopback: LOOPBACK_RX.test(label),
    };
  });
  return { devices, env };
}

/**
 * Always-permissive microphone acquisition helper for Windows 11 PC (Apollo Twin USB +48V / D:\SongwriterAI)
 * and Samsung Galaxy S9 in Samsung DeX / Brave Beta (Phone Microphone), falling back cleanly with zero locks.
 */
export async function acquirePermissiveMicStream(preferredDeviceId?: string): Promise<{
  stream: MediaStream;
  isFallbackCarrier?: boolean;
  sourceLabel?: string;
  env?: CaptureEnvironmentProfile;
}> {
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

  const hasLiveAudio = (s: MediaStream | null): s is MediaStream =>
    Boolean(s && s.getAudioTracks().some((t) => t.readyState === 'live'));

  const stopStream = (s: MediaStream | null) => {
    if (!s) return;
    s.getTracks().forEach((t) => {
      try {
        t.stop();
      } catch {}
    });
  };

  let { devices, env } = await listAudioInputDevices();

  // Check if mic permission is already granted before attempting a pre-unlock probe
  let micPermState: PermissionState | 'unknown' = 'unknown';
  try {
    if (navigator.permissions?.query) {
      const p = await navigator.permissions.query({ name: 'microphone' as PermissionName });
      micPermState = p.state;
    }
  } catch {}

  // If browser hasn't unlocked audioinput labels yet (common on first click), unlock once cleanly
  // so Apollo Twin USB on Windows PC or Phone Mic on Galaxy S9 DeX is discovered immediately.
  const labelsWereLocked =
    devices.length === 0 || devices.every((d) => !d.label || /^Audio Input \d+$/i.test(d.label));
  let preUnlockedStream: MediaStream | null = null;
  if (labelsWereLocked && !preferredDeviceId && micPermState !== 'granted') {
    preUnlockedStream = await tryGUM({ audio: true });
    if (hasLiveAudio(preUnlockedStream)) {
      const refreshed = await listAudioInputDevices();
      devices = refreshed.devices;
      env = refreshed.env;
    }
  }

  // If user selected a specific input device explicitly, try that exact hardware first
  if (preferredDeviceId) {
    stopStream(preUnlockedStream);
    const exactStream =
      (await tryGUM({
        audio: {
          deviceId: { ideal: preferredDeviceId },
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      })) || (await tryGUM({ audio: { deviceId: { ideal: preferredDeviceId } } }));
    if (hasLiveAudio(exactStream)) {
      return {
        stream: exactStream,
        sourceLabel: exactStream.getAudioTracks()[0]?.label || 'Selected Input',
        env,
      };
    }
  }

  // Phone / Samsung DeX (Galaxy S9 + Brave Beta): use phone mic directly with Android HAL-compatible constraints
  if (env.isPhoneOrDeX) {
    const phoneInput =
      devices.find((d) => !d.isLoopback && d.isPhoneMic && d.deviceId) ||
      devices.find((d) => !d.isLoopback && d.deviceId);
    const phoneCandidates: MediaStreamConstraints[] = [
      ...(phoneInput
        ? [
            {
              audio: {
                deviceId: { ideal: phoneInput.deviceId },
                echoCancellation: false,
                noiseSuppression: false,
                autoGainControl: false,
              },
            },
            { audio: { deviceId: { ideal: phoneInput.deviceId } } },
          ]
        : []),
      {
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      },
      { audio: true },
    ];
    for (const c of phoneCandidates) {
      const s = await tryGUM(c);
      if (hasLiveAudio(s)) {
        stopStream(preUnlockedStream);
        const trackLabel = s.getAudioTracks()[0]?.label || phoneInput?.label || 'Phone Microphone';
        return {
          stream: s,
          sourceLabel: env.isSamsungDeX ? `Phone Mic (Samsung DeX): ${trackLabel}` : `Phone Mic: ${trackLabel}`,
          env,
        };
      }
    }
    if (hasLiveAudio(preUnlockedStream)) {
      const trackLabel = preUnlockedStream.getAudioTracks()[0]?.label || 'Phone Microphone';
      return {
        stream: preUnlockedStream,
        sourceLabel: env.isSamsungDeX ? `Phone Mic (Samsung DeX): ${trackLabel}` : `Phone Mic: ${trackLabel}`,
        env,
      };
    }
  }

  // Windows PC (Apollo Twin USB +48V / D:\SongwriterAI) or Desktop browser:
  // Prefer Pro USB Audio Interface (Apollo Twin USB, UAD, Focusrite, etc.) over built-in/webcam mics when available
  const proUsb = devices.find((d) => d.isProInterface && !d.isLoopback && d.deviceId);
  if (proUsb) {
    const proCandidates: MediaStreamConstraints[] = [
      {
        audio: {
          deviceId: { ideal: proUsb.deviceId },
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          channelCount: { ideal: 2 },
        },
      },
      {
        audio: {
          deviceId: { ideal: proUsb.deviceId },
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      },
      { audio: { deviceId: { ideal: proUsb.deviceId } } },
    ];
    for (const c of proCandidates) {
      const s = await tryGUM(c);
      if (hasLiveAudio(s)) {
        stopStream(preUnlockedStream);
        return {
          stream: s,
          sourceLabel: s.getAudioTracks()[0]?.label || proUsb.label || 'Audio Interface',
          env,
        };
      }
    }
  }

  // Studio uncompressed stereo mic capture (Windows/USB default interface without hard-locking sample rate)
  let stream = await tryGUM({
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: { ideal: 2 },
    },
  });
  if (hasLiveAudio(stream)) {
    stopStream(preUnlockedStream);
    return { stream, sourceLabel: stream.getAudioTracks()[0]?.label || 'Studio Mic (Stereo)', env };
  }

  // Mono raw uncompressed capture
  stream = await tryGUM({
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: 1,
    },
  });
  if (hasLiveAudio(stream)) {
    stopStream(preUnlockedStream);
    return { stream, sourceLabel: stream.getAudioTracks()[0]?.label || 'Studio Mic (Mono)', env };
  }

  // Bare permissive audio: true (or reuse preUnlockedStream)
  stream = hasLiveAudio(preUnlockedStream) ? preUnlockedStream : await tryGUM({ audio: true });
  if (hasLiveAudio(stream)) {
    const refreshed = await listAudioInputDevices();
    env = refreshed.env;
    if (env.isWindowsPc) {
      const unlockedPro = refreshed.devices.find((d) => d.isProInterface && !d.isLoopback && d.deviceId);
      const curLabel = stream.getAudioTracks()[0]?.label || '';
      if (unlockedPro && !PRO_INTERFACE_RX.test(curLabel)) {
        const better = await tryGUM({
          audio: {
            deviceId: { ideal: unlockedPro.deviceId },
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          },
        });
        if (hasLiveAudio(better)) {
          stopStream(stream);
          return {
            stream: better,
            sourceLabel: better.getAudioTracks()[0]?.label || unlockedPro.label,
            env,
          };
        }
      }
    }
    return { stream, sourceLabel: stream.getAudioTracks()[0]?.label || 'Device Microphone', env };
  }

  // Enumerate all connected audioinput devices
  for (const dev of devices) {
    if (!dev.deviceId) continue;
    const devStream = await tryGUM({ audio: { deviceId: { ideal: dev.deviceId } } });
    if (hasLiveAudio(devStream)) {
      return {
        stream: devStream,
        sourceLabel: dev.label || devStream.getAudioTracks()[0]?.label || 'External Audio Input',
        env,
      };
    }
  }

  // Strategy 5: Internal WebAudio bus fallback (never locks UI when hardware mic is absent in sandbox)
  const fallbackStream = await buildInternalAudioCaptureFallbackStream(null, false);
  return {
    stream: fallbackStream.stream,
    isFallbackCarrier: true,
    sourceLabel: env.isPhoneOrDeX
      ? 'Phone Mic Bus Active (grant browser mic access once if muted)'
      : 'PC Audio Input Bus Active (no hardware mic signal detected)',
    env,
  };
}

/**
 * Attach any MediaStream video tracks to an invisible muted consumer so Chromium/Android MediaProjection
 * keeps pumping paired system/screen audio without ever tearing down the track, while pausing desktop CPU work.
 */
export function keepScreenVideoAliveHeadless(stream: MediaStream, isPhoneOrDeX: boolean): () => void {
  const videoTracks = stream.getVideoTracks();
  if (!videoTracks.length) return () => {};
  let videoEl: HTMLVideoElement | null = null;
  if (typeof document !== 'undefined') {
    try {
      videoEl = document.createElement('video');
      videoEl.muted = true;
      videoEl.playsInline = true;
      videoEl.autoplay = true;
      videoEl.setAttribute('aria-hidden', 'true');
      videoEl.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;bottom:0;right:0;z-index:-1;';
      videoEl.srcObject = new MediaStream(videoTracks);
      document.body.appendChild(videoEl);
      videoEl.play().catch(() => {});
    } catch {}
  }
  if (!isPhoneOrDeX) {
    videoTracks.forEach((vt) => {
      try {
        vt.enabled = false;
      } catch {}
    });
  }
  return () => {
    if (videoEl) {
      try {
        videoEl.pause();
        videoEl.srcObject = null;
        videoEl.remove();
      } catch {}
      videoEl = null;
    }
  };
}

/**
 * Always-permissive Screen Recording Audio Only capture helper:
 * - On Windows PC (D:\SongwriterAI / desktop): captures ONLY PC screen/tab/system audio + Stereo Mix / WASAPI Loopback.
 * - On Samsung Galaxy S9 + Samsung DeX / Brave Beta: invokes getDisplayMedia IMMEDIATELY on the synchronous user gesture
 *   before any await (preserving transient user activation) and keeps the paired video track alive cleanly via headless sink.
 * - NEVER falls back to the phone/PC microphone (that belongs strictly to Mic Record mode).
 */
export async function acquirePermissiveScreenAudioStream(targetCtx?: AudioContext | null): Promise<{
  stream: MediaStream;
  isFallbackCarrier?: boolean;
  sourceLabel?: string;
  env?: CaptureEnvironmentProfile;
  releaseVideoSink?: () => void;
}> {
  // IMPORTANT: Inspect environment SYNCHRONOUSLY before any `await` so Brave Beta / Android DeX / Chromium
  // never loses transient user-activation before navigator.mediaDevices.getDisplayMedia(...) is called!
  let env = detectCaptureEnvironment([]);
  let policyOrPermissionDenied = false;
  let deniedDetail = '';
  let noAudioTrackFromPicker = false;

  if (navigator.mediaDevices?.getDisplayMedia) {
    const desktopCandidates: Array<Record<string, unknown>> = [
      {
        video: true,
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          suppressLocalAudioPlayback: false,
          channelCount: { ideal: 2 },
          sampleRate: { ideal: 48000 },
        },
        systemAudio: 'include',
        surfaceSwitching: 'include',
      },
      { video: true, audio: true },
    ];
    // Phone/DeX: avoid exotic video frameRate / sampleSize constraints on the picker call itself so Android/Brave
    // never burns transient user activation on OverconstrainedError/TypeError before opening MediaProjection.
    const phoneDeXCandidates: Array<Record<string, unknown>> = [
      {
        video: true,
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
        systemAudio: 'include',
      },
      { video: true, audio: true },
    ];

    const candidates = env.isPhoneOrDeX ? phoneDeXCandidates : desktopCandidates;
    for (const opts of candidates) {
      try {
        const displayStream = await navigator.mediaDevices.getDisplayMedia(opts as MediaStreamConstraints);
        const audioTracks = displayStream.getAudioTracks().filter((t) => t.readyState === 'live');
        if (audioTracks.length > 0) {
          // Force browser to disable hidden AGC/AEC/NR DSP on live digital screen audio tracks
          for (const at of audioTracks) {
            if (typeof at.applyConstraints === 'function') {
              await at
                .applyConstraints({
                  echoCancellation: false,
                  noiseSuppression: false,
                  autoGainControl: false,
                  channelCount: { ideal: 2 },
                  sampleRate: { ideal: 48000 },
                  sampleSize: { ideal: 24 },
                } as MediaTrackConstraints)
                .catch(() => {});
            }
          }
          const releaseVideoSink = keepScreenVideoAliveHeadless(displayStream, env.isPhoneOrDeX);
          return {
            stream: displayStream,
            sourceLabel: env.isSamsungDeX
              ? `DeX / Screen Audio: ${audioTracks[0]?.label || 'System Audio'}`
              : env.isWindowsPc
              ? `PC Screen Audio: ${audioTracks[0]?.label || 'System Audio'}`
              : audioTracks[0]?.label || 'Screen / System Audio',
            env,
            releaseVideoSink,
          };
        }
        // User accepted the screen/tab picker, but OS/browser delivered 0 audio tracks:
        // do NOT re-pop a second/third screen picker right away.
        noAudioTrackFromPicker = true;
        displayStream.getTracks().forEach((t) => {
          try {
            t.stop();
          } catch {}
        });
        break;
      } catch (err) {
        const errName = err instanceof Error ? err.name : '';
        const errMsg = err instanceof Error ? err.message : String(err || '');
        if (errName === 'TypeError' || errName === 'OverconstrainedError') {
          // Safe constraint mismatch only — retry minimal { video: true, audio: true }
          continue;
        }
        if (errName === 'NotAllowedError' || errName === 'SecurityError' || errName === 'AbortError' || errName === 'NotFoundError') {
          policyOrPermissionDenied = true;
          deniedDetail = errMsg;
        }
        break;
      }
    }
  }

  // Only enumerate existing loopback devices AFTER getDisplayMedia attempt — never trigger unsolicited mic prompts!
  let micPerm: PermissionState | 'unknown' = 'unknown';
  try {
    if (navigator.permissions?.query) {
      const p = await navigator.permissions.query({ name: 'microphone' as PermissionName });
      micPerm = p.state;
    }
  } catch {}

  const listed = await listAudioInputDevices();
  const devices = listed.devices;
  env = listed.env;

  // Fallback 1: Dedicated OS Loopback / Stereo Mix / Virtual Audio Cable / Remote Submix ONLY (strictly exclude mics).
  // On Android/DeX without prior mic grant, skip getUserMedia so we never trigger an unrequested microphone prompt.
  const canProbeLoopback = !env.isPhoneOrDeX || micPerm === 'granted';
  const loopbackOnly = canProbeLoopback ? devices.filter((d) => d.isLoopback && !d.isPhoneMic) : [];
  for (const dev of loopbackOnly) {
    try {
      const s = await navigator.mediaDevices.getUserMedia({
        audio: dev.deviceId
          ? {
              deviceId: { ideal: dev.deviceId },
              echoCancellation: false,
              noiseSuppression: false,
              autoGainControl: false,
              channelCount: { ideal: 2 },
              sampleRate: { ideal: 48000 },
              sampleSize: { ideal: 24 },
            }
          : true,
      });
      if (s && s.getAudioTracks().some((t) => t.readyState === 'live')) {
        return {
          stream: s,
          sourceLabel: env.isWindowsPc ? `PC Loopback: ${dev.label}` : dev.label || 'System Loopback',
          env,
        };
      }
    } catch {}
  }

  // Fallback 2: Internal WebAudio / HTML5 <audio> direct digital capture bus ONLY — allowAcousticFallbackPickup is strictly FALSE
  // so Screen Record Audio NEVER records the phone or PC hardware microphone!
  const fallback = await buildInternalAudioCaptureFallbackStream(targetCtx || null, false);
  let honestMessage = env.isSamsungDeX
    ? 'Select a screen/tab and check "Share audio" in the DeX screen picker (mic excluded)'
    : 'Select a screen/tab and check "Also share system/tab audio" (mic excluded)';
  if (!fallback.hasAudioSource) {
    if (noAudioTrackFromPicker) {
      honestMessage = env.isPhoneOrDeX
        ? 'Screen picker returned no audio track (on Android/DeX check "Share audio", play audio inside a Brave/Chrome tab, or use Windows Studio 127.0.0.1 — cross-app audio like Firefox may be blocked by Android)'
        : 'Screen picker returned no audio track — check "Share audio" / "Also share tab audio" in the picker (mic excluded)';
    } else if (policyOrPermissionDenied) {
      const isPolicy = /policy|disallow|feature|iframe|permission denied by system/i.test(deniedDetail);
      honestMessage = isPolicy
        ? 'Screen audio capture blocked by embedder/system Permissions-Policy — open standalone tab or Windows Studio 127.0.0.1 (mic excluded)'
        : env.isPhoneOrDeX
        ? 'Screen audio capture cancelled or unavailable in DeX picker — check "Share audio" in a Brave/Chrome tab or use Windows Studio 127.0.0.1'
        : 'Screen audio capture cancelled or blocked — re-click Record and check "Share audio" (mic excluded)';
    }
  }
  return {
    stream: fallback.stream,
    isFallbackCarrier: !fallback.hasAudioSource,
    releaseVideoSink: fallback.cleanup,
    sourceLabel: fallback.hasAudioSource ? fallback.description : honestMessage,
    env,
  };
}

async function buildInternalAudioCaptureFallbackStream(
  sharedCtx: AudioContext | null,
  allowAcousticFallbackPickup: boolean
): Promise<{ stream: MediaStream; hasAudioSource: boolean; description: string; cleanup: () => void }> {
  const AudioCtx =
    typeof window !== 'undefined'
      ? window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      : undefined;
  if (!AudioCtx) {
    return {
      stream: typeof MediaStream !== 'undefined' ? new MediaStream() : ({} as MediaStream),
      hasAudioSource: false,
      description: '',
      cleanup: () => {},
    };
  }
  const ownsCtx = !sharedCtx;
  const ctx = sharedCtx || new AudioCtx();
  ctx.resume?.().catch(() => {});
  const dest = ctx.createMediaStreamDestination();
  const cleanupFns: Array<() => void> = [];
  let activeInAppAudioCount = 0;

  if (typeof window !== 'undefined') {
    const winAny = window as unknown as {
      __songwriterCaptureMix?: (targetCtx: AudioContext) => MediaStream | null;
    };
    if (typeof winAny.__songwriterCaptureMix === 'function') {
      try {
        const tapStream = winAny.__songwriterCaptureMix(ctx);
        if (tapStream && tapStream.getAudioTracks().length > 0) {
          const tapSrc = ctx.createMediaStreamSource(tapStream);
          tapSrc.connect(dest);
          activeInAppAudioCount++;
          cleanupFns.push(() => {
            try {
              tapSrc.disconnect();
            } catch {}
          });
        }
      } catch {}
    }
  }

  if (typeof document !== 'undefined') {
    const els = Array.from(document.querySelectorAll('audio, video')) as HTMLMediaElement[];
    for (const el of els) {
      if (el.muted && el.style.opacity === '0') continue;
      if (!el.paused && !el.ended) {
        activeInAppAudioCount++;
      }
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
            cleanupFns.push(() => {
              try {
                src.disconnect();
              } catch {}
            });
          }
        }
      } catch {}
    }
  }

  let usedMicPickup = false;
  if (allowAcousticFallbackPickup && activeInAppAudioCount === 0 && navigator.mediaDevices?.getUserMedia) {
    try {
      const micStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      if (micStream && micStream.getAudioTracks().some((t) => t.readyState === 'live')) {
        const micSrc = ctx.createMediaStreamSource(micStream);
        micSrc.connect(dest);
        usedMicPickup = true;
        cleanupFns.push(() => {
          try {
            micSrc.disconnect();
          } catch {}
          micStream.getTracks().forEach((t) => {
            try {
              t.stop();
            } catch {}
          });
        });
      }
    } catch {}
  }

  const osc = ctx.createOscillator();
  const silent = ctx.createGain();
  silent.gain.value = 0;
  osc.connect(silent);
  silent.connect(dest);
  osc.start();

  const cleanup = () => {
    try {
      osc.stop();
      osc.disconnect();
      silent.disconnect();
    } catch {}
    cleanupFns.forEach((fn) => {
      try {
        fn();
      } catch {}
    });
    if (ownsCtx && ctx && typeof ctx.close === 'function') {
      ctx.close().catch(() => {});
    }
  };

  return {
    stream: dest.stream,
    hasAudioSource: activeInAppAudioCount > 0 || usedMicPickup,
    description: usedMicPickup
      ? 'Screen Audio (Live Speaker Pickup)'
      : activeInAppAudioCount > 0
      ? 'In-App Audio Bus Active (Direct Digital Capture)'
      : '',
    cleanup,
  };
}

export interface CaptureDcFilterState {
  prevIn: number[];
  prevOut: number[];
}

export function createCaptureDcFilterState(): CaptureDcFilterState {
  return { prevIn: [0, 0], prevOut: [0, 0] };
}

/**
 * Apply transparent 1st-order DC-blocking filter + smooth soft-knee peak ceiling (prevents pops, clicks & digital clipping)
 * and optional cosine fade-in at the very first samples of a take.
 */
export function sanitizeCaptureChunkInPlace(
  channels: Float32Array[],
  dcState: CaptureDcFilterState,
  sampleRate = 48000,
  applyFadeIn = false,
  digitalPassthrough = false
): void {
  if (digitalPassthrough) {
    // Screen / system digital capture: preserve exact source fidelity (zero high-pass coloration, zero -1dB compression)
    // Only guard against NaN / hard overflow > 0.996 and apply a micro 1.5ms fade-in on frame 0 to prevent click
    const fadeSamples = applyFadeIn ? Math.min(channels[0]?.length || 0, Math.round(sampleRate * 0.0015)) : 0;
    const knee = 0.996;
    const headroom = 0.003;
    for (let ch = 0; ch < channels.length; ch++) {
      const arr = channels[ch];
      if (!arr) continue;
      for (let i = 0; i < arr.length; i++) {
        let out = arr[i];
        if (!Number.isFinite(out)) out = 0;
        const abs = out < 0 ? -out : out;
        if (abs > knee) {
          const compressed = knee + headroom * Math.tanh((abs - knee) / headroom);
          out = out < 0 ? -compressed : compressed;
        }
        if (fadeSamples > 1 && i < fadeSamples) {
          out *= 0.5 * (1 - Math.cos((Math.PI * i) / (fadeSamples - 1)));
        }
        arr[i] = out;
      }
    }
    return;
  }

  const dcCoeff = 0.996;
  const knee = 0.9;
  const ceiling = 0.985;
  const headroom = ceiling - knee;
  const fadeSamples = applyFadeIn ? Math.min(channels[0]?.length || 0, Math.round(sampleRate * 0.006)) : 0;

  for (let ch = 0; ch < channels.length; ch++) {
    const arr = channels[ch];
    if (!arr) continue;
    let xPrev = dcState.prevIn[ch] ?? 0;
    let yPrev = dcState.prevOut[ch] ?? 0;
    for (let i = 0; i < arr.length; i++) {
      let x = arr[i];
      if (!Number.isFinite(x)) x = 0;
      const yDc = x - xPrev + dcCoeff * yPrev;
      xPrev = x;
      yPrev = yDc;

      // Soft-knee saturation above 0.90 so peaks asymptotically approach 0.985 without flat digital clipping
      let out = yDc;
      const abs = out < 0 ? -out : out;
      if (abs > knee) {
        const excess = abs - knee;
        const compressed = knee + headroom * Math.tanh(excess / headroom);
        out = out < 0 ? -compressed : compressed;
      }
      if (fadeSamples > 1 && i < fadeSamples) {
        out *= 0.5 * (1 - Math.cos((Math.PI * i) / (fadeSamples - 1)));
      }
      arr[i] = out;
    }
    dcState.prevIn[ch] = xPrev;
    dcState.prevOut[ch] = yPrev;
  }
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
 * Coalesce a list of incoming PCM chunks into target channels in a single linear pass at insertStartSample.
 */
export function coalesceRecordedChunks(
  baseChannels: Float32Array[],
  chunkQueue: Float32Array[][],
  insertStartSample: number,
  maxSamples: number
): { channels: Float32Array[]; nextInsertSample: number; totalSamples: number } {
  let queueLen = 0;
  let maxCh = baseChannels.length || 1;
  for (let i = 0; i < chunkQueue.length; i++) {
    const chunk = chunkQueue[i];
    if (!chunk || !chunk[0]) continue;
    queueLen += chunk[0].length;
    if (chunk.length > maxCh) maxCh = chunk.length;
  }
  const numCh = Math.max(1, Math.min(2, maxCh));
  const safeInsert = Math.max(0, Math.min(maxSamples, Math.floor(insertStartSample)));
  const avail = Math.max(0, maxSamples - safeInsert);
  const copyTotal = Math.min(queueLen, avail);
  const existingLen = baseChannels[0]?.length || 0;
  const newTotal = Math.max(existingLen, safeInsert + copyTotal);

  const outChannels: Float32Array[] = [];
  for (let ch = 0; ch < numCh; ch++) {
    const srcExisting = baseChannels[ch] || baseChannels[0];
    const dst = new Float32Array(newTotal);
    if (srcExisting && existingLen > 0) {
      dst.set(srcExisting.subarray(0, existingLen), 0);
    }
    let writePos = safeInsert;
    let remaining = copyTotal;
    for (let i = 0; i < chunkQueue.length && remaining > 0; i++) {
      const chunk = chunkQueue[i];
      const src = chunk[ch] || chunk[0];
      if (!src || src.length === 0) continue;
      const n = Math.min(src.length, remaining);
      dst.set(src.subarray(0, n), writePos);
      writePos += n;
      remaining -= n;
    }
    outChannels.push(dst);
  }
  return {
    channels: outChannels,
    nextInsertSample: safeInsert + copyTotal,
    totalSamples: newTotal,
  };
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
  const chunkSize = 0x4000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(bytes.length, i + chunkSize));
    parts.push(String.fromCharCode.apply(null, slice as unknown as number[]));
  }
  return btoa(parts.join(''));
}

let sharedDecodeAudioCtx: AudioContext | null = null;

function getSharedDecodeAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtx =
    window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  if (!sharedDecodeAudioCtx || sharedDecodeAudioCtx.state === 'closed') {
    sharedDecodeAudioCtx = new AudioCtx();
  }
  return sharedDecodeAudioCtx;
}

/**
 * Decode an audio File/Blob ONCE using a shared singleton AudioContext (eliminates duplicate multi-decode latency).
 */
export async function decodeAudioFileOnce(file: Blob): Promise<AudioBuffer | null> {
  const ctx = getSharedDecodeAudioContext();
  if (!ctx) return null;
  try {
    const buf = await file.arrayBuffer();
    return await ctx.decodeAudioData(buf);
  } catch {
    return null;
  }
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
  writeStr(20 === 20 ? 20 : 20, '');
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

const DIRECT_GEMINI_SUPPORTED_AUDIO_MIMES = new Set([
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

function inferDirectAudioMimeType(file: File): string {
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
  return file.type && file.type.startsWith('audio/')
    ? file.type.split(';')[0].trim()
    : extMimeMap[ext] || 'audio/wav';
}

export async function buildCompactAiAudioPayloadFromBuffer(
  file: File,
  decoded: AudioBuffer | null,
  maxBytes = 3_000_000
): Promise<CompactAudioPayload | null> {
  try {
    const inferredMime = inferDirectAudioMimeType(file);
    if (file.size > 0 && file.size <= maxBytes && DIRECT_GEMINI_SUPPORTED_AUDIO_MIMES.has(inferredMime)) {
      const ab = await file.arrayBuffer();
      return {
        audioBase64: uint8ToBase64(new Uint8Array(ab)),
        audioMimeType: inferredMime === 'audio/x-wav' || inferredMime === 'audio/wave' ? 'audio/wav' : inferredMime,
      };
    }
    if (!decoded) return null;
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
  } catch {
    return null;
  }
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
    const inferredMime = inferDirectAudioMimeType(file);
    if (file.size > 0 && file.size <= maxBytes && DIRECT_GEMINI_SUPPORTED_AUDIO_MIMES.has(inferredMime)) {
      const ab = await file.arrayBuffer();
      return {
        audioBase64: uint8ToBase64(new Uint8Array(ab)),
        audioMimeType: inferredMime === 'audio/x-wav' || inferredMime === 'audio/wave' ? 'audio/wav' : inferredMime,
      };
    }
    const decoded = await decodeAudioFileOnce(file);
    return await buildCompactAiAudioPayloadFromBuffer(file, decoded, maxBytes);
  } catch {
    return null;
  }
}
