import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  Flag,
  FolderOpen,
  Grid,
  Minus,
  Pause,
  Play,
  Plus,
  Power,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import {
  BPM_GRID_DIVISIONS,
  BpmGridDivision,
  DetailedWaveformData,
  computeBpmGridLines,
  snapTimeToBpmGrid,
} from './audioAnalysis';
import {
  AudioPluginDescriptor,
  AudioPluginSlotParams,
  AudioPluginSlotState,
  BUILTIN_PRO_TOOLS_PLUGINS,
  BuiltPluginGraph,
  INSERT_SLOT_LABELS,
  buildWebAudioInsertChain,
  defaultParamsForEngine,
} from './audioPlugins';

export interface MainInstrumentalMarker {
  id: string;
  timeSec: number;
  title: string;
  promptText: string;
}

export interface MainInstrumentalRangeSelection {
  startSec: number;
  endSec: number;
}

export const MIN_MAIN_SELECTION_SEC = 0.02;

export function normalizeMainSelection(
  selection: MainInstrumentalRangeSelection | null | undefined,
  durationSec: number
): MainInstrumentalRangeSelection | null {
  if (!selection) return null;
  const rawStart = Number(selection.startSec);
  const rawEnd = Number(selection.endSec);
  if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) return null;
  const maxDur = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0;
  let s = Math.min(rawStart, rawEnd);
  let e = Math.max(rawStart, rawEnd);
  if (maxDur > 0) {
    s = Math.max(0, Math.min(maxDur, s));
    e = Math.max(0, Math.min(maxDur, e));
  } else {
    s = Math.max(0, s);
    e = Math.max(0, e);
  }
  if (e - s < MIN_MAIN_SELECTION_SEC) return null;
  return { startSec: s, endSec: e };
}

export function computeWaveformRangeSelection(
  anchorTimeSec: number,
  currentTimeSec: number,
  durationSec: number,
  opts?: {
    gridSnap?: boolean;
    bpm?: number | null;
    gridDivision?: BpmGridDivision;
    gridOriginSec?: number;
  }
): MainInstrumentalRangeSelection | null {
  const maxDur = Math.max(0, Number(durationSec) || 0);
  if (maxDur <= 0) return null;
  const snap = Boolean(opts?.gridSnap && opts?.bpm && opts.bpm > 0);
  const a = snap
    ? snapTimeToBpmGrid(anchorTimeSec, maxDur, opts!.bpm!, opts?.gridDivision || '1/4', opts?.gridOriginSec || 0)
    : Math.max(0, Math.min(maxDur, Number(anchorTimeSec) || 0));
  const b = snap
    ? snapTimeToBpmGrid(currentTimeSec, maxDur, opts!.bpm!, opts?.gridDivision || '1/4', opts?.gridOriginSec || 0)
    : Math.max(0, Math.min(maxDur, Number(currentTimeSec) || 0));
  const startSec = Math.min(a, b);
  const endSec = Math.max(a, b);
  if (endSec - startSec < MIN_MAIN_SELECTION_SEC) return null;
  return { startSec, endSec };
}

export function computePlaybackStartTime(
  currentTimeSec: number,
  durationSec: number,
  selection: MainInstrumentalRangeSelection | null | undefined,
  loopActive: boolean
): number {
  const safeDur = Math.max(0, Number(durationSec) || 0);
  const cur = Number.isFinite(currentTimeSec) ? Math.max(0, currentTimeSec) : 0;
  const sel = normalizeMainSelection(selection, safeDur);
  if (sel) {
    if (cur >= sel.startSec - 0.001 && cur < sel.endSec - 0.02) {
      return Math.max(sel.startSec, Math.min(sel.endSec, cur));
    }
    return sel.startSec;
  }
  if (safeDur > 0 && cur >= safeDur - 0.02) {
    return 0;
  }
  return loopActive && safeDur > 0 ? cur % safeDur : Math.min(safeDur || cur, cur);
}

export function computeGaplessLivePosition(
  startOffset: number,
  elapsedSec: number,
  loopStart: number,
  loopEnd: number
): number {
  const lo = Math.max(0, Number(loopStart) || 0);
  const hi = Math.max(lo + 0.001, Number(loopEnd) || lo + 0.001);
  const len = hi - lo;
  const rel = ((Number(startOffset) || lo) - lo + Math.max(0, Number(elapsedSec) || 0)) % len;
  return lo + (rel < 0 ? rel + len : rel);
}

export interface MainSelectionSeekGuard {
  targetSec: number;
  endSec: number;
  expiresAtMs: number;
}

export function createSelectionSeekGuard(
  targetSec: number,
  selection: MainInstrumentalRangeSelection | null | undefined,
  durationSec: number,
  nowMs = Date.now(),
  graceMs = 1500
): MainSelectionSeekGuard | null {
  const sel = normalizeMainSelection(selection, durationSec);
  if (!sel) return null;
  const safeTarget = Math.max(0, Number(targetSec) || 0);
  const selSpan = Math.max(MIN_MAIN_SELECTION_SEC, sel.endSec - sel.startSec);
  const endMargin = Math.min(0.02, Math.max(0.004, selSpan * 0.2));
  if (safeTarget >= sel.endSec - endMargin) return null;
  return {
    targetSec: safeTarget,
    endSec: sel.endSec,
    expiresAtMs: nowMs + Math.max(100, graceMs),
  };
}

export function evaluateSelectionPlaybackBoundary(opts: {
  currentTimeSec: number;
  durationSec: number;
  selection: MainInstrumentalRangeSelection | null | undefined;
  loopActive: boolean;
  seeking?: boolean;
  seekGuard: MainSelectionSeekGuard | null;
  nowMs?: number;
}): {
  action: 'none' | 'loop_to_start' | 'stop_at_end';
  targetSec: number;
  nextSeekGuard: MainSelectionSeekGuard | null;
} {
  const cur = Number.isFinite(opts.currentTimeSec) ? Math.max(0, opts.currentTimeSec) : 0;
  const sel = normalizeMainSelection(opts.selection, opts.durationSec);
  if (!sel) {
    return { action: 'none', targetSec: cur, nextSeekGuard: null };
  }
  const nowMs = opts.nowMs ?? Date.now();
  const selSpan = Math.max(MIN_MAIN_SELECTION_SEC, sel.endSec - sel.startSec);
  const landedMargin = Math.min(0.05, Math.max(0.005, selSpan * 0.25));

  if (opts.seeking) {
    return { action: 'none', targetSec: cur, nextSeekGuard: opts.seekGuard };
  }

  let activeGuard = opts.seekGuard;
  if (activeGuard) {
    if (cur >= activeGuard.targetSec - 0.15 && cur < sel.endSec - landedMargin) {
      // Async seek has landed safely inside the selection before the end boundary.
      activeGuard = null;
    } else if (nowMs < activeGuard.expiresAtMs && cur >= sel.endSec - landedMargin) {
      // Browser is still reporting a stale pre-seek currentTime at the end of the selection.
      return { action: 'none', targetSec: activeGuard.targetSec, nextSeekGuard: activeGuard };
    } else if (nowMs >= activeGuard.expiresAtMs) {
      activeGuard = null;
    }
  }

  if (cur >= sel.endSec - 0.004) {
    if (opts.loopActive) {
      return {
        action: 'loop_to_start',
        targetSec: sel.startSec,
        nextSeekGuard: createSelectionSeekGuard(sel.startSec, sel, opts.durationSec, nowMs),
      };
    }
    return {
      action: 'stop_at_end',
      targetSec: sel.endSec,
      nextSeekGuard: null,
    };
  }

  return { action: 'none', targetSec: cur, nextSeekGuard: activeGuard };
}

export function isTextTypingElement(target: EventTarget | null | undefined): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as {
    tagName?: string;
    type?: string;
    isContentEditable?: boolean;
    getAttribute?: (name: string) => string | null;
    closest?: (selector: string) => unknown;
  };
  const tag = String(el.tagName || '').toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const inputType = String(el.type || el.getAttribute?.('type') || 'text').toLowerCase();
    if (
      inputType === 'range' ||
      inputType === 'checkbox' ||
      inputType === 'radio' ||
      inputType === 'button' ||
      inputType === 'submit' ||
      inputType === 'reset' ||
      inputType === 'file' ||
      inputType === 'color' ||
      inputType === 'image'
    ) {
      return false;
    }
    return true;
  }
  if (el.isContentEditable) return true;
  const ceAttr = el.getAttribute?.('contenteditable');
  if (ceAttr === '' || ceAttr === 'true') return true;
  if (typeof el.closest === 'function') {
    if (el.closest('[contenteditable="true"], [contenteditable=""], [role="textbox"]')) {
      return true;
    }
  }
  return false;
}

export function shouldToggleMainPlaybackOnSpace(params: {
  key: string;
  code?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  repeat?: boolean;
  inLyricsSection: boolean;
  hasMainAudio: boolean;
  mainInstFullscreenOpen: boolean;
  blockedByModal: boolean;
  target: EventTarget | null | undefined;
  activeElement: EventTarget | null | undefined;
  isElementInsideMainInstModal?: (el: EventTarget | null | undefined) => boolean;
}): boolean {
  const isSpace = params.code === 'Space' || params.key === ' ' || params.key === 'Spacebar';
  if (!isSpace) return false;
  if (params.ctrlKey || params.metaKey || params.altKey || params.repeat) return false;
  if (!params.inLyricsSection || !params.hasMainAudio) return false;
  if (params.blockedByModal) return false;

  if (params.mainInstFullscreenOpen) {
    const check = params.isElementInsideMainInstModal;
    const targetTyping = isTextTypingElement(params.target) && (!check || check(params.target));
    const activeTyping = isTextTypingElement(params.activeElement) && (!check || check(params.activeElement));
    return !(targetTyping || activeTyping);
  }

  if (isTextTypingElement(params.target) || isTextTypingElement(params.activeElement)) {
    return false;
  }
  return true;
}

export function formatInstrumentalClock(sec: number, showMs = false): string {
  const safe = Number.isFinite(sec) && sec > 0 ? sec : 0;
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  const secs = Math.floor(rem);
  const base = `${mins}:${secs.toString().padStart(2, '0')}`;
  if (!showMs) return base;
  const ms = Math.floor((rem - secs) * 1000);
  return `${base}.${ms.toString().padStart(3, '0')}`;
}

export function computeProToolsMaxZoom(durationSec: number, sampleRate = 44100): number {
  const safeDur = Math.max(0.01, Number(durationSec) || 0);
  const sr = Math.max(8000, Number(sampleRate) || 44100);
  // Allow zooming all the way down to ~36 individual audio samples across the viewport
  const bySamples = Math.round((safeDur * sr) / 36);
  return Math.max(4096, Math.min(262144, bySamples));
}

export function formatZoomBadge(z: number): string {
  if (!Number.isFinite(z) || z <= 1.01) return '1x';
  if (z >= 1000) return `${(z / 1000).toFixed(1)}kx`;
  if (z >= 100) return `${Math.round(z)}x`;
  return `${z.toFixed(1)}x`;
}

export function computeMonoMaxAmplitude(chL: Float32Array, chR?: Float32Array | null): number {
  const total = chL.length;
  if (total === 0) return 0;
  const stride = Math.max(1, Math.floor(total / 20000));
  let rawMax = 0;
  for (let i = 0; i < total; i += stride) {
    const mono = chR && i < chR.length ? 0.5 * (chL[i] + chR[i]) : chL[i];
    const a = Math.abs(mono);
    if (a > rawMax) rawMax = a;
  }
  return rawMax;
}

export interface BeatStarsMonoBarsOptions {
  chL: Float32Array;
  chR?: Float32Array | null;
  startSample: number;
  endSample: number;
  barCount: number;
  normGain: number;
}

export function computeContinuousMonoEnvelope(opts: {
  chL: Float32Array;
  chR?: Float32Array | null;
  startSampleF: number;
  endSampleF: number;
  pixelCols: number;
  normGain: number;
}): { minArr: Float32Array; maxArr: Float32Array } {
  const { chL, chR, startSampleF, endSampleF, pixelCols, normGain } = opts;
  const cols = Math.max(2, Math.round(pixelCols));
  const minArr = new Float32Array(cols);
  const maxArr = new Float32Array(cols);
  const total = chL.length;
  if (!total || normGain <= 0 || endSampleF <= startSampleF) return { minArr, maxArr };
  const spanF = endSampleF - startSampleF;
  const maxSamplesPerCol = 64;
  for (let c = 0; c < cols; c++) {
    const s0F = startSampleF + (c / cols) * spanF;
    const s1F = startSampleF + ((c + 1) / cols) * spanF;
    const s0 = Math.max(0, Math.min(total - 1, Math.floor(s0F)));
    const s1 = Math.max(s0 + 1, Math.min(total, Math.ceil(s1F)));
    const innerStride = Math.max(1, Math.floor((s1 - s0) / maxSamplesPerCol));
    let mn = 1;
    let mx = -1;
    for (let s = s0; s < s1; s += innerStride) {
      const mono = chR && s < chR.length ? 0.5 * (chL[s] + chR[s]) : chL[s];
      const scaled = Math.max(-1, Math.min(1, mono * normGain));
      if (scaled < mn) mn = scaled;
      if (scaled > mx) mx = scaled;
    }
    if (mn > mx) {
      mn = 0;
      mx = 0;
    }
    minArr[c] = mn;
    maxArr[c] = mx;
  }
  return { minArr, maxArr };
}

export function computeBeatStarsMonoBarHeights(opts: BeatStarsMonoBarsOptions): Float32Array {
  const { chL, chR, startSample, endSample, barCount, normGain } = opts;
  const count = Math.max(1, barCount);
  const out = new Float32Array(count);
  if (!chL.length || normGain <= 0 || endSample <= startSample) return out;
  const span = endSample - startSample;
  const maxSamplesPerBar = 96;
  for (let b = 0; b < count; b++) {
    const s0 = startSample + Math.floor((b / count) * span);
    const s1 = Math.min(endSample, Math.max(s0 + 1, startSample + Math.floor(((b + 1) / count) * span)));
    const innerStride = Math.max(1, Math.floor((s1 - s0) / maxSamplesPerBar));
    let pk = 0;
    let sq = 0;
    let cnt = 0;
    for (let s = s0; s < s1; s += innerStride) {
      const mono = chR && s < chR.length ? 0.5 * (chL[s] + chR[s]) : chL[s];
      const v = Math.abs(mono) * normGain;
      if (v > pk) pk = v;
      sq += v * v;
      cnt++;
    }
    const rms = Math.sqrt(sq / Math.max(1, cnt));
    const clampedPeak = Math.min(1, pk);
    const clampedRms = Math.min(1, rms * 1.65);
    out[b] = Math.min(1, Math.pow(clampedPeak, 0.88) * 0.62 + clampedRms * 0.38);
  }
  return out;
}

const MagicWandIcon: React.FC<{ className?: string }> = ({ className = 'w-3.5 h-3.5' }) => (
  <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
    {/* Sparkle stars at tip */}
    <path
      d="M19 3L19.65 4.85L21.5 5.5L19.65 6.15L19 8L18.35 6.15L16.5 5.5L18.35 4.85L19 3Z"
      fill="currentColor"
    />
    <path
      d="M14 2L14.35 3.15L15.5 3.5L14.35 3.85L14 5L13.65 3.85L12.5 3.5L13.65 3.15L14 2Z"
      fill="currentColor"
    />
    <path
      d="M20.5 9.5L20.85 10.65L22 11L20.85 11.35L20.5 12.5L20.15 11.35L19 11L20.15 10.65L20.5 9.5Z"
      fill="currentColor"
    />
    {/* Classic Magic Wand Shaft + Tip */}
    <path
      d="M3.3 18.7L15.2 6.8C15.6 6.4 16.2 6.4 16.6 6.8L17.2 7.4C17.6 7.8 17.6 8.4 17.2 8.8L5.3 20.7C4.9 21.1 4.3 21.1 3.9 20.7L3.3 20.1C2.9 19.7 2.9 19.1 3.3 18.7Z"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinejoin="round"
      fill="currentColor"
      fillOpacity="0.22"
    />
    <path d="M12.7 9.3L14.7 11.3" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
  </svg>
);

const ProToolsMarkerSvg: React.FC<{ compact?: boolean; active?: boolean }> = ({ compact = false, active = false }) => {
  const fill = active ? '#ffffff' : '#a1a1aa';
  const stroke = active ? '#ffffff' : '#d4d4d8';
  return compact ? (
    <svg
      width="8"
      height="11"
      viewBox="0 0 8 11"
      fill="none"
      aria-hidden="true"
      className="block shrink-0"
    >
      <path d="M0.5 0.5H5.2L7.3 3.2L5.2 6H1.5V10.5H0.5V0.5Z" fill={fill} stroke={stroke} strokeWidth="0.6" />
    </svg>
  ) : (
    <svg
      width="11"
      height="17"
      viewBox="0 0 11 17"
      fill="none"
      aria-hidden="true"
      className="block shrink-0"
    >
      <path d="M0.6 0.6H7.2L10.2 4.5L7.2 8.4H2.1V16.4H0.6V0.6Z" fill={fill} stroke={stroke} strokeWidth="0.8" />
    </svg>
  );
};

interface BeatStarsWaveformBarProps {
  peaks: number[];
  waveformData?: DetailedWaveformData | null;
  duration: number;
  currentTime: number;
  getLivePlaybackTime?: () => number;
  isPlaying?: boolean;
  disabled: boolean;
  markers: MainInstrumentalMarker[];
  compact?: boolean;
  hideMarkers?: boolean;
  compactHeightPx?: number;
  allowCompactWheelZoom?: boolean;
  bpm?: number | null;
  gridActive?: boolean;
  gridDivision?: BpmGridDivision;
  gridOriginSec?: number;
  zoom?: number;
  viewStartSec?: number;
  maxZoom?: number;
  onZoomChange?: (nextZoom: number, nextViewStartSec: number) => void;
  onSeek: (timeSec: number) => void;
  selection?: MainInstrumentalRangeSelection | null;
  enableRangeSelection?: boolean;
  onSelectionChange?: (nextSelection: MainInstrumentalRangeSelection | null) => void;
  onSelectionCommit?: (nextSelection: MainInstrumentalRangeSelection | null, clickTimeSec?: number) => void;
  onUpdateMarkerTime: (markerId: string, nextTimeSec: number) => void;
  onOpenMarkerModal: (markerId: string) => void;
  onUpdateMarkerTitle?: (markerId: string, nextTitle: string) => void;
}

export const BeatStarsWaveformBar: React.FC<BeatStarsWaveformBarProps> = ({
  peaks,
  waveformData = null,
  duration,
  currentTime,
  getLivePlaybackTime,
  isPlaying = false,
  disabled,
  markers,
  compact = true,
  hideMarkers = false,
  compactHeightPx = 22,
  allowCompactWheelZoom = false,
  bpm = null,
  gridActive = false,
  gridDivision = '1/4',
  gridOriginSec = 0,
  zoom = 1,
  viewStartSec = 0,
  maxZoom: maxZoomProp,
  onZoomChange,
  onSeek,
  selection = null,
  enableRangeSelection = false,
  onSelectionChange,
  onSelectionCommit,
  onUpdateMarkerTime,
  onOpenMarkerModal,
  onUpdateMarkerTitle,
}) => {
  const trackWrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const gridCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const unplayedCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const playedCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [canvasSize, setCanvasSize] = useState<{ width: number; height: number }>({
    width: compact ? 320 : 920,
    height: compact ? compactHeightPx : 170,
  });
  const [inlineEditingId, setInlineEditingId] = useState<string | null>(null);
  const [inlineTitleDraft, setInlineTitleDraft] = useState<string>('');
  const [draggingMarkerId, setDraggingMarkerId] = useState<string | null>(null);
  const clickRenameTimerRef = useRef<number | null>(null);
  const dragStateRef = useRef<{
    type: 'none' | 'seek' | 'select' | 'marker';
    markerId?: string;
    startX: number;
    anchorRawTime?: number;
    lastClientX?: number;
    moved: boolean;
    lastSelection?: MainInstrumentalRangeSelection | null;
  }>({ type: 'none', startX: 0, moved: false });

  const sortedMarkers = useMemo(
    () => [...markers].sort((a, b) => a.timeSec - b.timeSec),
    [markers]
  );

  const safeDur = Math.max(0.001, Number(duration) || 0);
  const computedMaxZoom = maxZoomProp ?? computeProToolsMaxZoom(safeDur, waveformData?.sampleRate || 44100);
  const effBpm = bpm && bpm > 0 ? bpm : null;
  const zoomEnabled = !compact || allowCompactWheelZoom;
  const effZoom = zoomEnabled && Number.isFinite(zoom) && zoom > 1 ? Math.min(computedMaxZoom, zoom) : 1;
  const viewSpanSec = safeDur / effZoom;
  const clampedViewStart =
    effZoom > 1 ? Math.max(0, Math.min(Math.max(0, safeDur - viewSpanSec), Number(viewStartSec) || 0)) : 0;
  const viewEndSec = clampedViewStart + viewSpanSec;

  const zoomStateRef = useRef({
    effZoom,
    computedMaxZoom,
    clampedViewStart,
    viewSpanSec,
    safeDur,
    duration,
    disabled,
    zoomEnabled,
    onZoomChange,
  });
  zoomStateRef.current = {
    effZoom,
    computedMaxZoom,
    clampedViewStart,
    viewSpanSec,
    safeDur,
    duration,
    disabled,
    zoomEnabled,
    onZoomChange,
  };

  useEffect(() => {
    return () => {
      if (clickRenameTimerRef.current !== null) {
        window.clearTimeout(clickRenameTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const el = trackWrapRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      const w = Math.max(80, Math.round(rect.width));
      const h = compact ? Math.max(14, Math.round(compactHeightPx)) : Math.max(120, Math.round(rect.height));
      setCanvasSize((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
    };
    measure();
    if (typeof ResizeObserver !== 'undefined') {
      let rafId: number | null = null;
      const ro = new ResizeObserver(() => {
        if (rafId !== null) cancelAnimationFrame(rafId);
        rafId = requestAnimationFrame(() => {
          rafId = null;
          measure();
        });
      });
      ro.observe(el);
      return () => {
        if (rafId !== null) cancelAnimationFrame(rafId);
        ro.disconnect();
      };
    }
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [compact, compactHeightPx]);

  // Non-passive mouse scroll wheel zoom anchored to cursor down to sample-level detail (fullscreen & bottom Main Instrumental bar)
  useEffect(() => {
    const el = trackWrapRef.current;
    if (!el || (!compact ? false : !allowCompactWheelZoom)) return;
    const handleWheel = (e: WheelEvent) => {
      const st = zoomStateRef.current;
      if (!st.zoomEnabled || st.disabled || st.duration <= 0 || !st.onZoomChange) return;
      e.preventDefault();
      e.stopPropagation();

      const rect = el.getBoundingClientRect();
      const w = Math.max(1, rect.width);

      // Horizontal pan with Shift+Wheel or trackpad horizontal scroll
      if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        if (st.effZoom <= 1) return;
        const panDelta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        const shiftSec = (panDelta / w) * st.viewSpanSec;
        const maxStart = Math.max(0, st.safeDur - st.viewSpanSec);
        const nextStart = Math.max(0, Math.min(maxStart, st.clampedViewStart + shiftSec));
        st.onZoomChange(st.effZoom, nextStart);
        return;
      }

      if (Math.abs(e.deltaY) < 0.01) return;
      const cursorRatio = Math.max(0, Math.min(1, (e.clientX - rect.left) / w));
      const cursorTime = st.clampedViewStart + cursorRatio * st.viewSpanSec;

      const factor = Math.exp(-e.deltaY * 0.0028);
      let nextZoom = Math.max(1, Math.min(st.computedMaxZoom, st.effZoom * factor));
      if (nextZoom < 1.04) nextZoom = 1;
      const nextSpan = st.safeDur / nextZoom;
      const maxStart = Math.max(0, st.safeDur - nextSpan);
      const nextStart = nextZoom <= 1 ? 0 : Math.max(0, Math.min(maxStart, cursorTime - cursorRatio * nextSpan));
      st.onZoomChange(Number(nextZoom.toFixed(4)), nextStart);
    };

    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, [compact, allowCompactWheelZoom]);

  const timeFromClientX = (clientX: number, allowGridSnap: boolean): number => {
    const el = trackWrapRef.current;
    if (!el || duration <= 0) return 0;
    const rect = el.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    const rawTime = Math.max(0, Math.min(duration, clampedViewStart + ratio * viewSpanSec));
    if (allowGridSnap && gridActive && effBpm) {
      return snapTimeToBpmGrid(rawTime, duration, effBpm, gridDivision, gridOriginSec);
    }
    return rawTime;
  };

  useEffect(() => {
    const onMove = (ev: MouseEvent | TouchEvent) => {
      const st = dragStateRef.current;
      if (st.type === 'none') return;
      if ('touches' in ev && ev.cancelable) {
        ev.preventDefault();
      }
      const clientX = 'touches' in ev && ev.touches.length ? ev.touches[0].clientX : (ev as MouseEvent).clientX;
      st.lastClientX = clientX;
      const dist = Math.abs(clientX - st.startX);
      if (dist > 2 && st.type === 'marker') {
        st.moved = true;
      } else if (dist > 4 && st.type === 'select') {
        st.moved = true;
      } else if (dist > 2 && st.type === 'seek') {
        st.moved = true;
      }

      if (st.type === 'select' && !disabled && duration > 0) {
        if (!st.moved) return;
        const rawCur = timeFromClientX(clientX, false);
        const rawAnchor = st.anchorRawTime ?? rawCur;
        const shouldSnap = !compact && gridActive && Boolean(effBpm);
        const nextSel = computeWaveformRangeSelection(rawAnchor, rawCur, duration, {
          gridSnap: shouldSnap,
          bpm: effBpm,
          gridDivision,
          gridOriginSec,
        });
        st.lastSelection = nextSel;
        if (onSelectionChange) {
          onSelectionChange(nextSel);
        }
      } else if (st.type === 'seek' && !disabled && duration > 0) {
        const nextT = timeFromClientX(clientX, false);
        onSeek(nextT);
      } else if (st.type === 'marker' && st.markerId && duration > 0 && st.moved) {
        const nextT = timeFromClientX(clientX, true);
        onUpdateMarkerTime(st.markerId, nextT);
      }
    };

    const onUp = (ev?: MouseEvent | TouchEvent) => {
      const st = dragStateRef.current;
      if (st.type === 'marker') {
        setDraggingMarkerId(null);
      } else if (st.type === 'select' && !disabled && duration > 0) {
        const upClientX =
          ev && 'changedTouches' in ev && ev.changedTouches?.length
            ? ev.changedTouches[0].clientX
            : ev && 'clientX' in ev
            ? (ev as MouseEvent).clientX
            : st.lastClientX ?? st.startX;
        const clickTime = timeFromClientX(st.moved ? upClientX : st.startX, false);
        if (st.moved) {
          const rawAnchor = st.anchorRawTime ?? clickTime;
          const rawCur = timeFromClientX(upClientX, false);
          const shouldSnap = !compact && gridActive && Boolean(effBpm);
          const finalSel = computeWaveformRangeSelection(rawAnchor, rawCur, duration, {
            gridSnap: shouldSnap,
            bpm: effBpm,
            gridDivision,
            gridOriginSec,
          });
          if (onSelectionCommit) {
            onSelectionCommit(finalSel, finalSel ? finalSel.startSec : clickTime);
          } else {
            onSelectionChange?.(finalSel);
            onSeek(finalSel ? finalSel.startSec : clickTime);
          }
        } else {
          if (onSelectionCommit) {
            onSelectionCommit(null, clickTime);
          } else {
            onSelectionChange?.(null);
            onSeek(clickTime);
          }
        }
      }
      dragStateRef.current = { type: 'none', startX: 0, moved: false };
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('touchmove', onMove, { passive: false });
    window.addEventListener('touchend', onUp);
    window.addEventListener('touchcancel', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('touchmove', onMove);
      window.removeEventListener('touchend', onUp);
      window.removeEventListener('touchcancel', onUp);
    };
  });

  // Pass 1: Render high-DPR static Grid layer + Mono BeatStars Unplayed (#54545c) & Played (#ffffff) canvases
  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (!gridCanvasRef.current) gridCanvasRef.current = document.createElement('canvas');
    if (!unplayedCanvasRef.current) unplayedCanvasRef.current = document.createElement('canvas');
    if (!playedCanvasRef.current) playedCanvasRef.current = document.createElement('canvas');

    const gridOff = gridCanvasRef.current;
    const unplayedOff = unplayedCanvasRef.current;
    const playedOff = playedCanvasRef.current;

    const dpr = typeof window !== 'undefined' ? Math.min(4, window.devicePixelRatio || 1) : 1;
    const w = canvasSize.width;
    const h = canvasSize.height;
    const targetW = Math.round(w * dpr);
    const targetH = Math.round(h * dpr);

    for (const c of [gridOff, unplayedOff, playedOff]) {
      if (c.width !== targetW || c.height !== targetH) {
        c.width = targetW;
        c.height = targetH;
      }
    }

    const gCtx = gridOff.getContext('2d');
    const uCtx = unplayedOff.getContext('2d');
    const pCtx = playedOff.getContext('2d');
    if (!gCtx || !uCtx || !pCtx) return;

    gCtx.save();
    gCtx.scale(dpr, dpr);
    gCtx.clearRect(0, 0, w, h);

    // Draw Pro Tools 2021 Bars/Beats grid in fullscreen when Grid ON (strictly behind waveform bars)
    if (!compact && gridActive && effBpm && duration > 0) {
      const gridLines = computeBpmGridLines(
        duration,
        effBpm,
        gridDivision,
        720,
        clampedViewStart,
        viewEndSec,
        gridOriginSec
      );
      let lastBarLabelX = -100;
      let lastBeatLabelX = -100;
      for (const gl of gridLines) {
        const x = ((gl.timeSec - clampedViewStart) / viewSpanSec) * w;
        if (x < -1 || x > w + 1) continue;
        gCtx.beginPath();
        gCtx.moveTo(x, 0);
        gCtx.lineTo(x, h);
        if (gl.isBar) {
          gCtx.strokeStyle = effZoom > 1.5 ? 'rgba(255, 255, 255, 0.90)' : 'rgba(255, 255, 255, 0.78)';
          gCtx.lineWidth = effZoom > 2 ? 1.5 : 1;
        } else if (gl.isBeat) {
          gCtx.strokeStyle = effZoom > 1.5 ? 'rgba(255, 255, 255, 0.60)' : 'rgba(255, 255, 255, 0.44)';
          gCtx.lineWidth = 1;
        } else {
          gCtx.strokeStyle = effZoom > 2 ? 'rgba(255, 255, 255, 0.34)' : 'rgba(255, 255, 255, 0.22)';
          gCtx.lineWidth = 0.8;
        }
        gCtx.stroke();

        if (w > 220) {
          if (gl.isBar && x - lastBarLabelX >= 26) {
            gCtx.fillStyle = 'rgba(255, 255, 255, 0.92)';
            gCtx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
            gCtx.fillText(String(gl.barNumber), x + 3, 10);
            lastBarLabelX = x;
            lastBeatLabelX = x;
          } else if (gl.isBeat && x - lastBeatLabelX >= 34 && x - lastBarLabelX >= 28) {
            gCtx.fillStyle = 'rgba(255, 255, 255, 0.72)';
            gCtx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace';
            gCtx.fillText(`${gl.barNumber}|${gl.beatNumber}`, x + 3, 10);
            lastBeatLabelX = x;
          }
        }
      }
    }
    gCtx.restore();

    uCtx.save();
    uCtx.scale(dpr, dpr);
    uCtx.clearRect(0, 0, w, h);

    pCtx.save();
    pCtx.scale(dpr, dpr);
    pCtx.clearRect(0, 0, w, h);

    if (disabled || (!peaks.length && !waveformData?.channels.length)) {
      const cy = Math.floor(h / 2);
      uCtx.fillStyle = '#27272c';
      uCtx.fillRect(0, cy - 1, w, 2);
      pCtx.fillStyle = '#27272c';
      pCtx.fillRect(0, cy - 1, w, 2);
      uCtx.restore();
      pCtx.restore();
      return;
    }

    const hasSampleData = Boolean(
      waveformData && waveformData.channels.length > 0 && waveformData.channels[0].length > 0 && waveformData.durationSec > 0
    );
    const hasStereoChannels = Boolean(waveformData?.isStereo && (waveformData?.channels.length ?? 0) >= 2);
    const snapX = (val: number) => Math.round(val * dpr) / dpr;
    const snapSize = (val: number, minVal = 1 / dpr) => Math.max(minVal, Math.round(val * dpr) / dpr);

    // MONO-ONLY BeatStars waveform rendering outside Studio DAW (even when source audio is stereo)
    const drawBeatStarsMonoBars = (heights: Float32Array, stepPx: number, barWidth: number, cy: number, maxAmpH: number, minH: number) => {
      const bw = snapSize(barWidth);
      const count = heights.length;
      const paintSet = (ctx: CanvasRenderingContext2D, color: string) => {
        ctx.fillStyle = color;
        for (let b = 0; b < count; b++) {
          const amp = heights[b];
          const barH = snapSize(Math.max(minH, amp * maxAmpH), minH);
          const x = snapX(b * stepPx);
          const y = cy - barH / 2;
          ctx.fillRect(x, y, bw, barH);
        }
      };
      paintSet(uCtx, '#54545c');
      paintSet(pCtx, '#ffffff');
    };

    const renderContinuousEnvelope = (
      minArr: Float32Array,
      maxArr: Float32Array,
      cy: number,
      halfH: number,
      drawAxis = true
    ) => {
      const cols = minArr.length;
      const paintSet = (
        ctx: CanvasRenderingContext2D,
        fillColor: string,
        strokeColor: string,
        axisColor: string
      ) => {
        if (drawAxis) {
          ctx.beginPath();
          ctx.moveTo(0, cy);
          ctx.lineTo(w, cy);
          ctx.strokeStyle = axisColor;
          ctx.lineWidth = 0.8;
          ctx.stroke();
        }
        ctx.beginPath();
        for (let c = 0; c < cols; c++) {
          const x = (c / Math.max(1, cols - 1)) * w;
          const yTop = cy - Math.max(-1, Math.min(1, maxArr[c])) * halfH;
          if (c === 0) ctx.moveTo(x, yTop);
          else ctx.lineTo(x, yTop);
        }
        for (let c = cols - 1; c >= 0; c--) {
          const x = (c / Math.max(1, cols - 1)) * w;
          const yBot = cy - Math.max(-1, Math.min(1, minArr[c])) * halfH;
          ctx.lineTo(x, yBot);
        }
        ctx.closePath();
        ctx.fillStyle = fillColor;
        ctx.fill();

        // Smooth continuous outer contour stroke along top & bottom envelopes
        ctx.beginPath();
        for (let c = 0; c < cols; c++) {
          const x = (c / Math.max(1, cols - 1)) * w;
          const yTop = cy - Math.max(-1, Math.min(1, maxArr[c])) * halfH;
          if (c === 0) ctx.moveTo(x, yTop);
          else ctx.lineTo(x, yTop);
        }
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = 1.05;
        ctx.stroke();

        ctx.beginPath();
        for (let c = 0; c < cols; c++) {
          const x = (c / Math.max(1, cols - 1)) * w;
          const yBot = cy - Math.max(-1, Math.min(1, minArr[c])) * halfH;
          if (c === 0) ctx.moveTo(x, yBot);
          else ctx.lineTo(x, yBot);
        }
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = 1.05;
        ctx.stroke();
      };
      paintSet(uCtx, '#54545c', '#6e6e7a', 'rgba(255,255,255,0.09)');
      paintSet(pCtx, 'rgba(244,244,245,0.90)', '#ffffff', 'rgba(255,255,255,0.22)');
    };

    const useSmoothDawRender = true;

    if (hasSampleData && waveformData) {
      const chL = waveformData.channels[0];
      const chR = hasStereoChannels ? waveformData.channels[1] : null;
      const totalSamples = chL.length;
      const startSampleF = Math.max(0, Math.min(totalSamples - 1, (clampedViewStart / safeDur) * totalSamples));
      const endSampleF = Math.min(totalSamples, Math.max(startSampleF + 1, (viewEndSec / safeDur) * totalSamples));
      const startSample = Math.floor(startSampleF);
      const endSample = Math.min(totalSamples, Math.ceil(endSampleF));
      const visibleSamples = Math.max(1, endSampleF - startSampleF);

      const rawMax = computeMonoMaxAmplitude(chL, chR);
      const normGain = rawMax < 1e-5 ? 0 : 1 / Math.max(0.02, rawMax);

      if (!useSmoothDawRender) {
        const barWidth = 2;
        const barGap = 1.25;
        const stepPx = barWidth + barGap;
        const barCount = Math.max(8, Math.floor((w + barGap) / stepPx));
        const heights = computeBeatStarsMonoBarHeights({
          chL,
          chR,
          startSample,
          endSample,
          barCount,
          normGain,
        });
        drawBeatStarsMonoBars(heights, stepPx, barWidth, h / 2, Math.max(4, h - 2), 2);
      } else {
        const topPad = compact ? 1 : gridActive ? 14 : 6;
        const bottomPad = compact ? 1 : 6;
        const usableH = Math.max(compact ? 10 : 40, h - topPad - bottomPad);
        const cy = topPad + usableH / 2;
        const halfH = Math.max(4, usableH / 2 - (compact ? 1 : 4));
        const samplesPerPx = visibleSamples / Math.max(1, w);

        if (samplesPerPx < 4.5) {
          // Extreme zoom sample-level continuous curve + individual mono PCM points
          const monoAt = (idx: number) => {
            const clamped = Math.max(0, Math.min(totalSamples - 1, idx));
            return chR && clamped < chR.length ? 0.5 * (chL[clamped] + chR[clamped]) : chL[clamped];
          };

          const drawZoomCurve = (ctx: CanvasRenderingContext2D, strokeColor: string, fillColor: string, dotColor: string) => {
            ctx.save();
            ctx.beginPath();
            ctx.rect(0, topPad, w, usableH);
            ctx.clip();

            ctx.beginPath();
            ctx.moveTo(0, cy);
            ctx.lineTo(w, cy);
            ctx.strokeStyle = 'rgba(255,255,255,0.12)';
            ctx.lineWidth = 0.8;
            ctx.stroke();

            ctx.beginPath();
            ctx.moveTo(0, cy);
            for (let px = 0; px <= w; px += 1) {
              const sFloat = startSampleF + (px / w) * visibleSamples;
              const s0 = Math.max(0, Math.min(totalSamples - 1, Math.floor(sFloat)));
              const s1 = Math.max(0, Math.min(totalSamples - 1, s0 + 1));
              const frac = sFloat - s0;
              const val = monoAt(s0) * (1 - frac) + monoAt(s1) * frac;
              const y = cy - Math.max(-1, Math.min(1, val * normGain)) * halfH;
              ctx.lineTo(px, y);
            }
            ctx.lineTo(w, cy);
            ctx.closePath();
            ctx.fillStyle = fillColor;
            ctx.fill();

            ctx.beginPath();
            for (let px = 0; px <= w; px += 1) {
              const sFloat = startSampleF + (px / w) * visibleSamples;
              const s0 = Math.max(0, Math.min(totalSamples - 1, Math.floor(sFloat)));
              const s1 = Math.max(0, Math.min(totalSamples - 1, s0 + 1));
              const frac = sFloat - s0;
              const val = monoAt(s0) * (1 - frac) + monoAt(s1) * frac;
              const y = cy - Math.max(-1, Math.min(1, val * normGain)) * halfH;
              if (px === 0) ctx.moveTo(px, y);
              else ctx.lineTo(px, y);
            }
            ctx.strokeStyle = strokeColor;
            ctx.lineWidth = 1.6;
            ctx.stroke();

            if (samplesPerPx <= 0.42) {
              const sFirst = Math.max(0, Math.floor(startSampleF));
              const sLast = Math.min(totalSamples - 1, Math.ceil(endSampleF));
              const dotR = samplesPerPx <= 0.14 ? 2.4 : 1.7;
              ctx.fillStyle = dotColor;
              for (let idx = sFirst; idx <= sLast; idx++) {
                const x = ((idx - startSampleF) / visibleSamples) * w;
                const y = cy - Math.max(-1, Math.min(1, monoAt(idx) * normGain)) * halfH;
                ctx.beginPath();
                ctx.arc(x, y, dotR, 0, Math.PI * 2);
                ctx.fill();
              }
            }
            ctx.restore();
          };

          drawZoomCurve(uCtx, '#828290', 'rgba(84, 84, 92, 0.30)', '#a1a1aa');
          drawZoomCurve(pCtx, '#ffffff', 'rgba(255, 255, 255, 0.24)', '#ffffff');
        } else {
          // Smooth high-detail continuous Pro Tools DAW waveform envelope (zero vertical comb gaps at any zoom!)
          const pixelCols = Math.max(16, Math.round(w * (dpr >= 2 ? 1.5 : 1)));
          const { minArr, maxArr } = computeContinuousMonoEnvelope({
            chL,
            chR,
            startSampleF,
            endSampleF,
            pixelCols,
            normGain,
          });
          renderContinuousEnvelope(minArr, maxArr, cy, halfH, !compact);
        }
      }
    } else {
      // Fallback peak summary (smooth continuous envelope in fullscreen/zoomed mode, BeatStars bars in 1x compact row)
      const fallbackPeaks: number[] =
        waveformData && waveformData.peaksR && waveformData.peaksR.length === waveformData.peaksL.length
          ? Array.from(waveformData.peaksL, (v, idx) => 0.5 * (v + (waveformData.peaksR?.[idx] ?? v)))
          : waveformData && waveformData.peaksL.length > 0
          ? Array.from(waveformData.peaksL)
          : peaks;

      const topPad = compact ? 1 : gridActive ? 14 : 6;
      const bottomPad = compact ? 1 : 6;
      const usableH = Math.max(compact ? 6 : 20, h - topPad - bottomPad);
      const cy = topPad + usableH / 2;
      const startBarRatio = Math.max(0, Math.min(1, clampedViewStart / safeDur));
      const endBarRatio = Math.max(startBarRatio + 1e-6, Math.min(1, viewEndSec / safeDur));

      if (!useSmoothDawRender) {
        const barGap = 1.25;
        const barWidth = 2;
        const stepPx = barWidth + barGap;
        const barCount = Math.max(8, Math.floor((w + barGap) / stepPx));
        const maxAmpH = usableH;
        const heights = new Float32Array(barCount);
        for (let i = 0; i < barCount; i++) {
          const f0 = startBarRatio + (i / barCount) * (endBarRatio - startBarRatio);
          const f1 = startBarRatio + ((i + 1) / barCount) * (endBarRatio - startBarRatio);
          const startIdx = Math.floor(f0 * fallbackPeaks.length);
          const endIdx = Math.max(startIdx + 1, Math.floor(f1 * fallbackPeaks.length));
          let peakVal = 0;
          for (let j = startIdx; j < endIdx && j < fallbackPeaks.length; j++) {
            if (fallbackPeaks[j] > peakVal) peakVal = fallbackPeaks[j];
          }
          heights[i] = Math.max(0, Math.min(1, peakVal));
        }
        drawBeatStarsMonoBars(heights, stepPx, barWidth, cy, maxAmpH, 2);
      } else {
        const cols = Math.max(32, Math.round(w));
        const minArr = new Float32Array(cols);
        const maxArr = new Float32Array(cols);
        for (let i = 0; i < cols; i++) {
          const f0 = startBarRatio + (i / cols) * (endBarRatio - startBarRatio);
          const f1 = startBarRatio + ((i + 1) / cols) * (endBarRatio - startBarRatio);
          const startIdx = Math.floor(f0 * fallbackPeaks.length);
          const endIdx = Math.max(startIdx + 1, Math.floor(f1 * fallbackPeaks.length));
          let peakVal = 0;
          for (let j = startIdx; j < endIdx && j < fallbackPeaks.length; j++) {
            if (fallbackPeaks[j] > peakVal) peakVal = fallbackPeaks[j];
          }
          const clamped = Math.max(0, Math.min(1, peakVal));
          maxArr[i] = clamped;
          minArr[i] = -clamped;
        }
        renderContinuousEnvelope(minArr, maxArr, cy, Math.max(4, usableH / 2 - 2), !compact);
      }
    }

    uCtx.restore();
    pCtx.restore();
  }, [
    peaks,
    waveformData,
    duration,
    safeDur,
    disabled,
    canvasSize,
    compact,
    gridActive,
    effBpm,
    gridDivision,
    gridOriginSec,
    clampedViewStart,
    viewEndSec,
    viewSpanSec,
    effZoom,
    allowCompactWheelZoom,
  ]);

  // Pass 2: Lightweight zero-latency 60fps overlay loop reading hardware live playback clock directly
  const overlayStateRef = useRef({
    currentTime,
    getLivePlaybackTime,
    isPlaying,
    duration,
    clampedViewStart,
    viewEndSec,
    viewSpanSec,
    sortedMarkers,
    hideMarkers,
    draggingMarkerId,
    compact,
    gridActive,
    effBpm,
    canvasSize,
    selection,
  });
  overlayStateRef.current = {
    currentTime,
    getLivePlaybackTime,
    isPlaying,
    duration,
    clampedViewStart,
    viewEndSec,
    viewSpanSec,
    sortedMarkers,
    hideMarkers,
    draggingMarkerId,
    compact,
    gridActive,
    effBpm,
    canvasSize,
    selection,
  };

  useEffect(() => {
    const drawOverlay = () => {
      const canvas = canvasRef.current;
      const gridOff = gridCanvasRef.current;
      const unplayedOff = unplayedCanvasRef.current;
      const playedOff = playedCanvasRef.current;
      if (!canvas) return;
      const st = overlayStateRef.current;
      const dpr = typeof window !== 'undefined' ? Math.min(4, window.devicePixelRatio || 1) : 1;
      const w = st.canvasSize.width;
      const h = st.canvasSize.height;
      const targetW = Math.round(w * dpr);
      const targetH = Math.round(h * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const liveTime = st.getLivePlaybackTime ? st.getLivePlaybackTime() : st.currentTime;
      const progressX =
        st.duration > 0 ? ((liveTime - st.clampedViewStart) / st.viewSpanSec) * w : -10;
      const clampedPx = Math.max(0, Math.min(targetW, progressX * dpr));

      ctx.save();
      ctx.clearRect(0, 0, targetW, targetH);

      // 1. Draw background Grid layer (fullscreen when Grid ON)
      if (!st.compact && st.gridActive && st.effBpm && gridOff && gridOff.width > 0 && gridOff.height > 0) {
        ctx.drawImage(gridOff, 0, 0, targetW, targetH);
      }

      // 2. Draw BeatStars pure white played bars left of playhead & dark-medium grey unplayed bars right of playhead
      if (clampedPx > 0 && playedOff && playedOff.width > 0 && playedOff.height > 0) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, clampedPx, targetH);
        ctx.clip();
        ctx.drawImage(playedOff, 0, 0, targetW, targetH);
        ctx.restore();
      }
      if (clampedPx < targetW && unplayedOff && unplayedOff.width > 0 && unplayedOff.height > 0) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(clampedPx, 0, targetW - clampedPx, targetH);
        ctx.clip();
        ctx.drawImage(unplayedOff, 0, 0, targetW, targetH);
        ctx.restore();
      }

      ctx.scale(dpr, dpr);

      // Draw dragged range highlight selection (dim outside + subtle white band + crisp boundary lines)
      const normSel = normalizeMainSelection(st.selection, st.duration);
      if (normSel && st.duration > 0) {
        const sx1 = ((normSel.startSec - st.clampedViewStart) / st.viewSpanSec) * w;
        const sx2 = ((normSel.endSec - st.clampedViewStart) / st.viewSpanSec) * w;
        const visX1 = Math.max(0, Math.min(w, sx1));
        const visX2 = Math.max(0, Math.min(w, sx2));

        // Dim unselected areas outside highlight
        ctx.fillStyle = 'rgba(0, 0, 0, 0.42)';
        if (visX1 > 0) {
          ctx.fillRect(0, 0, visX1, h);
        }
        if (visX2 < w) {
          ctx.fillRect(visX2, 0, w - visX2, h);
        }

        // Translucent white highlight band over selected range
        if (visX2 > visX1) {
          ctx.fillStyle = st.compact ? 'rgba(255, 255, 255, 0.17)' : 'rgba(255, 255, 255, 0.14)';
          ctx.fillRect(visX1, 0, visX2 - visX1, h);
        }

        // Crisp left & right boundary edge lines + small fullscreen top/bottom bracket caps
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
        ctx.lineWidth = st.compact ? 1.5 : 2;
        if (sx1 >= -1 && sx1 <= w + 1) {
          ctx.beginPath();
          ctx.moveTo(sx1, 0);
          ctx.lineTo(sx1, h);
          ctx.stroke();
          if (!st.compact) {
            ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
            ctx.fillRect(sx1, 0, 6, 3);
            ctx.fillRect(sx1, h - 3, 6, 3);
          }
        }
        if (sx2 >= -1 && sx2 <= w + 1) {
          ctx.beginPath();
          ctx.moveTo(sx2, 0);
          ctx.lineTo(sx2, h);
          ctx.stroke();
          if (!st.compact) {
            ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
            ctx.fillRect(sx2 - 6, 0, 6, 3);
            ctx.fillRect(sx2 - 6, h - 3, 6, 3);
          }
        }
      }

      // Vertical marker guide poles anchored directly at the marker bottom-left timestamp — turns pure White #ffffff while dragging
      if (!st.hideMarkers) {
        for (const m of st.sortedMarkers) {
          if (m.timeSec < st.clampedViewStart - 1e-4 || m.timeSec > st.viewEndSec + 1e-4) continue;
          const mx = Math.max(0, Math.min(w - 1, ((m.timeSec - st.clampedViewStart) / st.viewSpanSec) * w));
          const isDraggingThis = st.draggingMarkerId === m.id;
          ctx.beginPath();
          ctx.moveTo(mx, 0);
          ctx.lineTo(mx, h);
          ctx.strokeStyle = isDraggingThis ? '#ffffff' : 'rgba(161, 161, 170, 0.78)';
          ctx.lineWidth = isDraggingThis ? (st.compact ? 1.6 : 2) : st.compact ? 1 : 1.35;
          ctx.stroke();
        }
      }

      // Zero-latency crisp bright white playhead needle
      if (st.duration > 0 && progressX >= -1 && progressX <= w + 1) {
        ctx.beginPath();
        ctx.moveTo(progressX, 0);
        ctx.lineTo(progressX, h);
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = st.compact ? 1.5 : 2;
        ctx.stroke();
      }

      ctx.restore();
    };

    drawOverlay();
    if (!isPlaying) return;

    let rafId = 0;
    const loop = () => {
      drawOverlay();
      rafId = requestAnimationFrame(loop);
    };
    rafId = requestAnimationFrame(loop);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [
    isPlaying,
    currentTime,
    peaks,
    waveformData,
    duration,
    canvasSize,
    compact,
    hideMarkers,
    gridActive,
    effBpm,
    gridDivision,
    gridOriginSec,
    clampedViewStart,
    viewEndSec,
    viewSpanSec,
    sortedMarkers,
    draggingMarkerId,
    selection,
  ]);

  const commitInlineTitle = (markerId: string) => {
    if (onUpdateMarkerTitle) {
      onUpdateMarkerTitle(markerId, inlineTitleDraft.trim());
    }
    setInlineEditingId(null);
  };

  return (
    <div
      className={`flex-1 min-w-0 min-h-0 flex flex-col select-none ${compact ? 'justify-center' : 'justify-between'}`}
      onClick={(e) => e.stopPropagation()}
    >
      {/* Pro Tools 2021 Markers Strip right above the audio waveform */}
      {!hideMarkers && (
        <div
          className={`relative w-full overflow-visible shrink-0 ${
            compact ? 'h-[13px]' : 'h-[26px] border-b border-zinc-800/80 bg-[#121216]/90 rounded-t'
          }`}
        >
          {sortedMarkers.map((m) => {
            if (duration > 0 && (m.timeSec < clampedViewStart - 0.001 || m.timeSec > viewEndSec + 0.001)) {
              return null;
            }
            const leftPct =
              duration > 0
                ? Math.max(0, Math.min(100, ((m.timeSec - clampedViewStart) / viewSpanSec) * 100))
                : 0;
            const isEditingThis = inlineEditingId === m.id;
            const isDraggingThis = draggingMarkerId === m.id;
            return (
              <div
                key={m.id}
                style={{ left: `${leftPct}%`, bottom: 0 }}
                className="absolute flex items-end z-20"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex items-center">
                  {/* Thin Pro Tools light-gray marker SVG anchored at its bottom-left corner directly on timestamp */}
                  <button
                    type="button"
                    aria-label={
                      m.title
                        ? `Marker ${m.title} at ${formatInstrumentalClock(m.timeSec)}`
                        : `Marker at ${formatInstrumentalClock(m.timeSec)}`
                    }
                    onMouseDown={(e) => {
                      if (e.button !== 0 || disabled) return;
                      e.stopPropagation();
                      setDraggingMarkerId(m.id);
                      dragStateRef.current = {
                        type: 'marker',
                        markerId: m.id,
                        startX: e.clientX,
                        moved: false,
                      };
                    }}
                    onTouchStart={(e) => {
                      if (!e.touches.length || disabled) return;
                      e.stopPropagation();
                      setDraggingMarkerId(m.id);
                      dragStateRef.current = {
                        type: 'marker',
                        markerId: m.id,
                        startX: e.touches[0].clientX,
                        moved: false,
                      };
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      const moved = dragStateRef.current.moved;
                      if (moved) return;
                      if (clickRenameTimerRef.current !== null) {
                        window.clearTimeout(clickRenameTimerRef.current);
                      }
                      clickRenameTimerRef.current = window.setTimeout(() => {
                        clickRenameTimerRef.current = null;
                        setInlineEditingId(m.id);
                        setInlineTitleDraft(m.title);
                      }, 210);
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      if (clickRenameTimerRef.current !== null) {
                        window.clearTimeout(clickRenameTimerRef.current);
                        clickRenameTimerRef.current = null;
                      }
                      setDraggingMarkerId(null);
                      setInlineEditingId(null);
                      onOpenMarkerModal(m.id);
                    }}
                    title={`${m.title ? `${m.title} · ` : ''}${formatInstrumentalClock(
                      m.timeSec,
                      !compact
                    )} — Click to rename, drag left/right to move, double-click for Marker details`}
                    className="no-btn-box-hover p-0 m-0 flex items-end justify-start shrink-0 cursor-ew-resize"
                  >
                    <ProToolsMarkerSvg compact={compact} active={isDraggingThis} />
                  </button>

                  {/* Marker Title Text to the RIGHT of the marker: strictly plain borderless text (NO box/rectangle ever) */}
                  {isEditingThis ? (
                    <input
                      type="text"
                      autoFocus
                      value={inlineTitleDraft}
                      onChange={(e) => setInlineTitleDraft(e.target.value)}
                      onBlur={() => commitInlineTitle(m.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          commitInlineTitle(m.id);
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          setInlineEditingId(null);
                        }
                      }}
                      onClick={(e) => e.stopPropagation()}
                      placeholder="Marker title"
                      className={`ml-1.5 bg-transparent border-0 border-b border-zinc-400/70 rounded-none text-zinc-100 placeholder-zinc-500 focus:outline-none ${
                        compact ? 'w-20 px-0 py-0 text-[9px] h-[13px]' : 'w-28 px-0 py-0 text-[11px] font-semibold'
                      }`}
                    />
                  ) : m.title.trim() ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setInlineEditingId(m.id);
                        setInlineTitleDraft(m.title);
                      }}
                      title="Click title to edit inline"
                      className={`no-btn-box-hover ml-1.5 p-0 m-0 ${
                        compact ? 'text-[9px] leading-none' : 'text-[11px] leading-tight'
                      } font-semibold text-zinc-200 whitespace-nowrap max-w-[120px] truncate cursor-text`}
                    >
                      {m.title}
                    </button>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* BeatStars + Pro Tools 2021 real PCM audio waveform canvas */}
      <div
        ref={trackWrapRef}
        role="slider"
        aria-label="Main instrumental waveform scrubber"
        aria-valuemin={0}
        aria-valuemax={Math.round(duration || 100)}
        aria-valuenow={Math.round(currentTime)}
        style={compact ? { height: `${compactHeightPx}px` } : undefined}
        onDoubleClick={(e) => {
          if (compact && allowCompactWheelZoom && effZoom > 1.02 && onZoomChange) {
            e.stopPropagation();
            onZoomChange(1, 0);
          }
        }}
        onMouseDown={(e) => {
          if (e.button !== 0 || disabled || duration <= 0) return;
          e.stopPropagation();
          if (enableRangeSelection) {
            dragStateRef.current = {
              type: 'select',
              startX: e.clientX,
              lastClientX: e.clientX,
              anchorRawTime: timeFromClientX(e.clientX, false),
              moved: false,
              lastSelection: selection,
            };
          } else {
            dragStateRef.current = { type: 'seek', startX: e.clientX, moved: false };
            onSeek(timeFromClientX(e.clientX, false));
          }
        }}
        onTouchStart={(e) => {
          if (!e.touches.length || disabled || duration <= 0) return;
          e.stopPropagation();
          const cx = e.touches[0].clientX;
          if (enableRangeSelection) {
            dragStateRef.current = {
              type: 'select',
              startX: cx,
              lastClientX: cx,
              anchorRawTime: timeFromClientX(cx, false),
              moved: false,
              lastSelection: selection,
            };
          } else {
            dragStateRef.current = { type: 'seek', startX: cx, moved: false };
            onSeek(timeFromClientX(cx, false));
          }
        }}
        className={`relative w-full touch-none ${
          compact ? 'rounded' : 'flex-1 min-h-[140px] bg-[#0f0f13] border border-zinc-800 rounded-b overflow-hidden'
        } ${disabled ? 'opacity-60 cursor-not-allowed' : enableRangeSelection ? 'cursor-crosshair' : 'cursor-pointer'}`}
      >
        <canvas ref={canvasRef} className="w-full h-full block" />
        {compact && allowCompactWheelZoom && effZoom > 1.02 && onZoomChange && (
          <button
            type="button"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onZoomChange(1, 0);
            }}
            title="Click or double-click waveform to reset zoom to 1x"
            className="absolute right-1 top-0.5 px-1 rounded bg-zinc-900/85 border border-zinc-700 text-[8px] font-mono text-zinc-200 hover:bg-zinc-800 cursor-pointer"
          >
            {formatZoomBadge(effZoom)} ×
          </button>
        )}
      </div>
    </div>
  );
};

interface MarkerEditorModalProps {
  open: boolean;
  marker: MainInstrumentalMarker | null;
  onSave: (title: string, promptText: string) => void;
  onDelete: (markerId: string) => void;
  onCancel: () => void;
}

export const MarkerEditorModal: React.FC<MarkerEditorModalProps> = ({
  open,
  marker,
  onSave,
  onDelete,
  onCancel,
}) => {
  const [titleDraft, setTitleDraft] = useState<string>('');
  const [promptDraft, setPromptDraft] = useState<string>('');

  useEffect(() => {
    if (open && marker) {
      setTitleDraft(marker.title || '');
      setPromptDraft(marker.promptText || '');
    }
  }, [open, marker]);

  if (!open || !marker) return null;

  return (
    <div
      onClick={onCancel}
      className="fixed inset-0 z-[125] bg-black/75 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Marker Details"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="relative w-full max-w-[460px] bg-[#17171a] border border-[#2e2e34] rounded-2xl px-6 pt-5 pb-6 shadow-2xl flex flex-col gap-3.5"
      >
        <button
          type="button"
          aria-label="Close Marker dialog"
          onClick={onCancel}
          className="absolute top-3.5 right-3.5 w-7 h-7 rounded-full border border-zinc-700 text-zinc-200 hover:bg-zinc-800 hover:border-zinc-500 flex items-center justify-center cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>

        <div className="flex items-center gap-2 pr-8">
          <span
            style={{ backgroundColor: '#6e6e70', color: '#101012' }}
            className="w-6 h-6 rounded flex items-center justify-center shrink-0"
          >
            <Flag className="w-3.5 h-3.5 fill-current" />
          </span>
          <div>
            <h2 className="text-[15px] font-bold text-zinc-50 leading-tight">Section Marker</h2>
            <div className="text-[11px] font-mono tabular-nums text-zinc-400">
              Timestamp: {formatInstrumentalClock(marker.timeSec, true)}
            </div>
          </div>
        </div>

        {/* Top Title Rectangle matching Song Setup 'Song title' style */}
        <input
          type="text"
          value={titleDraft}
          onChange={(e) => setTitleDraft(e.target.value)}
          placeholder="Marker title"
          aria-label="Marker title"
          maxLength={64}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              onSave(titleDraft.trim(), promptDraft);
            }
          }}
          className="w-full bg-[#0e0e10] border border-zinc-700 focus:border-zinc-500 rounded px-2.5 py-1.5 text-xs text-zinc-100 placeholder-zinc-500 focus:outline-none"
        />

        {/* Single text square styled like Main Instrumental paper-with-pencil box */}
        <textarea
          rows={8}
          value={promptDraft}
          onChange={(e) => setPromptDraft(e.target.value)}
          placeholder="Write any AI directions, lyrics, Lyricists, Image # or Audio Reference # instructions for this section (optional)..."
          aria-label="Marker AI instructions"
          className="w-full bg-[#232328] border border-[#323238] focus:border-zinc-500 rounded-xl px-4 py-3 text-[13px] leading-relaxed text-zinc-100 placeholder-zinc-400 resize-y min-h-[195px] focus:outline-none"
        />

        <div className="flex items-center justify-between gap-2 pt-1">
          <button
            type="button"
            onClick={() => onDelete(marker.id)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full border border-zinc-700 bg-zinc-900 hover:bg-red-950/70 hover:border-red-700 text-xs font-semibold text-zinc-300 hover:text-red-200 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Delete</span>
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="px-4 py-2 rounded-full border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 text-xs font-semibold text-zinc-200 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => onSave(titleDraft.trim(), promptDraft)}
              style={{ backgroundColor: '#6e6e70', color: '#101012', border: '1px solid #6e6e70' }}
              className="px-6 py-2 rounded-full text-xs font-bold hover:brightness-110 cursor-pointer"
            >
              OK
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

interface MainInstrumentalFullscreenModalProps {
  open: boolean;
  audioName: string;
  audioUrl: string | null;
  isPlaying: boolean;
  currentTime: number;
  getLivePlaybackTime?: () => number;
  duration: number;
  volume: number;
  loopActive: boolean;
  peaks: number[];
  waveformData?: DetailedWaveformData | null;
  effectiveBpm: number | null;
  effectiveKey: string;
  producerName?: string;
  markers: MainInstrumentalMarker[];
  gridActive: boolean;
  gridDivision: BpmGridDivision;
  gridOriginSec?: number;
  isSyncingGrid?: boolean;
  onClose: () => void;
  onTogglePlay: () => void;
  onSeek: (timeSec: number) => void;
  selection?: MainInstrumentalRangeSelection | null;
  onSelectionChange?: (nextSelection: MainInstrumentalRangeSelection | null) => void;
  onSelectionCommit?: (nextSelection: MainInstrumentalRangeSelection | null, clickTimeSec?: number) => void;
  modalContainerRef?: React.RefObject<HTMLDivElement | null>;
  onChangeVolume: (nextVol: number) => void;
  onToggleLoop: () => void;
  onAddMarkerAtPlayhead: () => void;
  onSnapGridToPlayhead: () => void;
  onCommitBpm?: (nextBpm: string) => void;
  onCommitKey?: (nextKey: string) => void;
  onUpdateMarkerTime: (markerId: string, nextTimeSec: number) => void;
  onUpdateMarkerTitle: (markerId: string, nextTitle: string) => void;
  onOpenMarkerModal: (markerId: string) => void;
  onToggleGrid: () => void;
  onChangeGridDivision: (div: BpmGridDivision) => void;
}

export const MainInstrumentalFullscreenModal: React.FC<MainInstrumentalFullscreenModalProps> = ({
  open,
  audioName,
  audioUrl,
  isPlaying,
  currentTime,
  getLivePlaybackTime,
  duration,
  volume,
  loopActive,
  peaks,
  waveformData = null,
  effectiveBpm,
  effectiveKey,
  producerName,
  markers,
  gridActive,
  gridDivision,
  gridOriginSec = 0,
  isSyncingGrid = false,
  onClose,
  onTogglePlay,
  onSeek,
  selection = null,
  onSelectionChange,
  onSelectionCommit,
  modalContainerRef,
  onChangeVolume,
  onToggleLoop,
  onAddMarkerAtPlayhead,
  onSnapGridToPlayhead,
  onCommitBpm,
  onCommitKey,
  onUpdateMarkerTime,
  onUpdateMarkerTitle,
  onOpenMarkerModal,
  onToggleGrid,
  onChangeGridDivision,
}) => {
  const [zoom, setZoom] = useState<number>(1);
  const [viewStartSec, setViewStartSec] = useState<number>(0);
  const [editingBpm, setEditingBpm] = useState(false);
  const [bpmDraft, setBpmDraft] = useState('');
  const [editingKey, setEditingKey] = useState(false);
  const [keyDraft, setKeyDraft] = useState('');
  const internalModalRef = useRef<HTMLDivElement | null>(null);

  const setModalRef = (node: HTMLDivElement | null) => {
    internalModalRef.current = node;
    if (modalContainerRef && 'current' in modalContainerRef) {
      (modalContainerRef as React.MutableRefObject<HTMLDivElement | null>).current = node;
    }
  };

  useEffect(() => {
    setZoom(1);
    setViewStartSec(0);
    setEditingBpm(false);
    setEditingKey(false);
    // Ensure Spacebar controls fullscreen playback immediately even if a Lyrics sheet textarea was previously focused
    if (open && typeof document !== 'undefined') {
      const active = document.activeElement as HTMLElement | null;
      if (active && isTextTypingElement(active) && !internalModalRef.current?.contains(active)) {
        try {
          active.blur();
        } catch {}
      }
    }
  }, [audioUrl, open]);

  if (!open) return null;
  const gridBpm = effectiveBpm && effectiveBpm > 0 ? effectiveBpm : 120;
  const safeDur = Math.max(0.001, Number(duration) || 0);
  const maxZoom = computeProToolsMaxZoom(safeDur, waveformData?.sampleRate || 44100);
  const effZoom = Math.max(1, Math.min(maxZoom, zoom));
  const viewSpanSec = safeDur / effZoom;
  const clampedStart = effZoom > 1 ? Math.max(0, Math.min(safeDur - viewSpanSec, viewStartSec)) : 0;
  const viewEnd = clampedStart + viewSpanSec;
  const showMs = effZoom > 1.02 && viewSpanSec < 12;

  const applyButtonZoom = (multiplier: number) => {
    if (!audioUrl || duration <= 0) return;
    let nextZoom = Math.max(1, Math.min(maxZoom, effZoom * multiplier));
    if (nextZoom < 1.05) nextZoom = 1;
    const livePos = getLivePlaybackTime ? getLivePlaybackTime() : currentTime;
    const anchor = livePos >= clampedStart && livePos <= viewEnd ? livePos : clampedStart + viewSpanSec * 0.5;
    const nextSpan = safeDur / nextZoom;
    const nextStart =
      nextZoom <= 1 ? 0 : Math.max(0, Math.min(safeDur - nextSpan, anchor - nextSpan * 0.5));
    setZoom(Number(nextZoom.toFixed(4)));
    setViewStartSec(nextStart);
  };

  return (
    <div
      ref={setModalRef}
      className="fixed inset-0 z-[105] bg-[#0a0a0d]/97 backdrop-blur-sm flex flex-col justify-between p-3 sm:p-6 overflow-y-auto select-none"
      role="dialog"
      aria-modal="true"
      aria-label="Main Instrumental Fullscreen Waveform Editor"
    >
      {/* Top Bar: Track Info (Editable BPM & Key) + Pro Tools 2021 Grid Controls + Magic Wand + Add Marker + Close */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-zinc-800">
        <div className="flex flex-col gap-0.5 min-w-0">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <h2 className="text-base sm:text-lg font-bold text-zinc-50 truncate">{audioName}</h2>

            {/* Clickable BPM Badge inside Fullscreen Preview */}
            {editingBpm ? (
              <input
                type="text"
                autoFocus
                aria-label="Edit BPM in fullscreen preview"
                value={bpmDraft}
                onChange={(e) => setBpmDraft(e.target.value)}
                onBlur={() => {
                  setEditingBpm(false);
                  if (onCommitBpm) onCommitBpm(bpmDraft);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    setEditingBpm(false);
                    if (onCommitBpm) onCommitBpm(bpmDraft);
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    setEditingBpm(false);
                  }
                }}
                placeholder="BPM"
                className="w-20 px-2 py-0.5 rounded bg-[#0e0e10] border border-zinc-400 font-mono text-[11px] font-semibold text-zinc-100 focus:outline-none"
              />
            ) : (
              <button
                type="button"
                onClick={() => {
                  setBpmDraft(effectiveBpm ? String(effectiveBpm) : '');
                  setEditingBpm(true);
                }}
                title="Click to edit & lock BPM (syncs waveform Grid & AI)"
                className="px-2 py-0.5 rounded bg-zinc-800 border border-zinc-700 hover:border-zinc-400 font-mono text-[11px] font-semibold text-zinc-200 shrink-0 cursor-pointer"
              >
                {effectiveBpm ? `${effectiveBpm} BPM` : 'Set BPM'}
              </button>
            )}

            {/* Clickable Key Badge inside Fullscreen Preview */}
            {editingKey ? (
              <input
                type="text"
                autoFocus
                aria-label="Edit Key in fullscreen preview"
                value={keyDraft}
                onChange={(e) => setKeyDraft(e.target.value)}
                onBlur={() => {
                  setEditingKey(false);
                  if (onCommitKey) onCommitKey(keyDraft);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    setEditingKey(false);
                    if (onCommitKey) onCommitKey(keyDraft);
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    setEditingKey(false);
                  }
                }}
                placeholder="Key"
                className="w-20 px-2 py-0.5 rounded bg-[#0e0e10] border border-zinc-400 font-mono text-[11px] font-semibold text-zinc-100 focus:outline-none"
              />
            ) : (
              <button
                type="button"
                onClick={() => {
                  setKeyDraft(effectiveKey || '');
                  setEditingKey(true);
                }}
                title="Click to edit & lock Musical Key (syncs AI)"
                className="px-2 py-0.5 rounded bg-zinc-800 border border-zinc-700 hover:border-zinc-400 font-mono text-[11px] font-semibold text-zinc-200 shrink-0 cursor-pointer"
              >
                {effectiveKey || 'Set Key'}
              </button>
            )}

            {waveformData && (
              <span className="px-2 py-0.5 rounded bg-zinc-900 border border-zinc-800 font-mono text-[10px] font-semibold text-zinc-400 shrink-0 uppercase">
                {waveformData.isStereo ? 'Stereo' : 'Mono'}
              </span>
            )}
            {producerName && (
              <span className="px-2 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-[11px] text-zinc-400 shrink-0">
                prod. {producerName}
              </span>
            )}
          </div>
          <p className="text-[11px] text-zinc-400">
            Scroll mouse wheel to zoom to samples · Click waveform + Magic Wand to snap Grid to white line · Click marker/title to rename · Double-click marker for details.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {/* Mouse / Button Zoom Controls (Pro Tools 2021 sample-level depth) */}
          <div className="flex items-center gap-1 bg-[#141418] border border-zinc-800 rounded-lg p-1">
            <button
              type="button"
              disabled={!audioUrl || effZoom <= 1}
              onClick={() => applyButtonZoom(0.5)}
              title="Zoom Out Waveform"
              aria-label="Zoom Out Waveform"
              className="p-1 rounded text-zinc-300 hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              disabled={!audioUrl || effZoom <= 1}
              onClick={() => {
                setZoom(1);
                setViewStartSec(0);
              }}
              title="Reset Zoom to 1x"
              className="px-1.5 py-0.5 rounded font-mono text-[11px] text-zinc-300 hover:bg-zinc-800 disabled:opacity-60 cursor-pointer"
            >
              {formatZoomBadge(effZoom)}
            </button>
            <button
              type="button"
              disabled={!audioUrl || effZoom >= maxZoom}
              onClick={() => applyButtonZoom(2)}
              title="Zoom In Waveform"
              aria-label="Zoom In Waveform"
              className="p-1 rounded text-zinc-300 hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Pro Tools 2021 Bars/Beats Grid Toggle & Resolution Selector */}
          <div className="flex items-center gap-1 bg-[#141418] border border-zinc-800 rounded-lg p-1">
            <button
              type="button"
              aria-pressed={gridActive}
              onClick={onToggleGrid}
              title={`Toggle Pro Tools Bars/Beats Grid (${gridBpm} BPM)`}
              style={gridActive ? { backgroundColor: '#6e6e70', color: '#101012' } : undefined}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-xs font-bold cursor-pointer ${
                gridActive ? 'border border-zinc-500' : 'text-zinc-300 hover:bg-zinc-800 border border-transparent'
              }`}
            >
              <Grid className="w-3.5 h-3.5" />
              <span>Grid {gridActive ? 'On' : 'Off'}</span>
            </button>
            <div className="h-4 w-px bg-zinc-800 mx-0.5" />
            {BPM_GRID_DIVISIONS.map((div) => {
              const selected = gridDivision === div;
              return (
                <button
                  key={div}
                  type="button"
                  onClick={() => onChangeGridDivision(div)}
                  title={`Snap markers to ${div} (${gridBpm} BPM)`}
                  className={`px-1.5 py-1 rounded font-mono text-[11px] font-semibold cursor-pointer ${
                    selected
                      ? 'bg-zinc-200 text-zinc-950'
                      : 'text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800'
                  }`}
                >
                  {div}
                </button>
              );
            })}
          </div>

          {/* NEW Magic Wand Button directly to the LEFT of Add Marker: locks Grid Bar/Beat phase onto the exact white line */}
          <button
            type="button"
            disabled={!audioUrl}
            onClick={onSnapGridToPlayhead}
            aria-label="Magic Wand Snap Grid to White Line"
            title="Magic Wand: Lock Beat Grid directly onto the White Playhead Line"
            className="inline-flex items-center justify-center w-8 h-8 rounded border border-zinc-600 bg-zinc-800 text-zinc-100 hover:bg-zinc-700 hover:border-zinc-400 disabled:opacity-40 cursor-pointer"
          >
            <MagicWandIcon className="w-4 h-4" />
          </button>

          <button
            type="button"
            disabled={!audioUrl}
            onClick={onAddMarkerAtPlayhead}
            style={{ backgroundColor: '#6e6e70', color: '#101012' }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-zinc-500 text-xs font-bold hover:brightness-110 disabled:opacity-40 cursor-pointer"
          >
            <Flag className="w-3.5 h-3.5 fill-current" />
            <span>Add Marker</span>
          </button>

          <button
            type="button"
            aria-label="Exit Full Screen Instrumental"
            title="Exit Full Screen Instrumental"
            onClick={onClose}
            className="w-9 h-9 rounded-full border border-zinc-700 bg-zinc-900 text-zinc-100 hover:bg-zinc-100 hover:text-zinc-950 flex items-center justify-center cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </div>

      {/* Center High-Detail BeatStars Mono Waveform + Markers Lane + Bars/Beats Grid */}
      <div className="flex-1 min-h-[180px] flex flex-col justify-center py-3 sm:py-4">
        <div className="w-full flex-1 min-h-[170px] sm:min-h-[260px] max-h-[450px] bg-[#111115] border border-zinc-800 rounded-xl p-3 sm:p-4 flex flex-col">
          <div className="flex-1 min-h-0 flex flex-col">
            <BeatStarsWaveformBar
              peaks={peaks}
              waveformData={waveformData}
              duration={duration}
              currentTime={currentTime}
              getLivePlaybackTime={getLivePlaybackTime}
              isPlaying={isPlaying}
              disabled={!audioUrl}
              markers={markers}
              compact={false}
              bpm={gridBpm}
              gridActive={gridActive}
              gridDivision={gridDivision}
              gridOriginSec={gridOriginSec}
              zoom={effZoom}
              maxZoom={maxZoom}
              viewStartSec={clampedStart}
              onZoomChange={(nextZoom, nextStart) => {
                setZoom(nextZoom);
                setViewStartSec(nextStart);
              }}
              onSeek={onSeek}
              selection={selection}
              enableRangeSelection={true}
              onSelectionChange={onSelectionChange}
              onSelectionCommit={onSelectionCommit}
              onUpdateMarkerTime={onUpdateMarkerTime}
              onOpenMarkerModal={onOpenMarkerModal}
              onUpdateMarkerTitle={onUpdateMarkerTitle}
            />
          </div>

          {/* Dedicated separated bottom footer inside waveform card so Pan bar NEVER overlaps waveform */}
          <div className="mt-4 pt-3 border-t border-zinc-800/80 shrink-0 flex flex-col gap-2">
            {effZoom > 1.02 && duration > 0 && (
              <div className="flex items-center gap-2.5">
                <span className="text-[10px] font-mono text-zinc-400 shrink-0 uppercase tracking-wider">Pan</span>
                <input
                  type="range"
                  aria-label="Horizontal waveform pan"
                  min={0}
                  max={Math.max(0, duration - viewSpanSec)}
                  step={Math.max(1e-6, viewSpanSec / 800)}
                  value={clampedStart}
                  onChange={(e) => setViewStartSec(Number(e.target.value))}
                  className="flex-1 h-1.5 accent-zinc-300 cursor-pointer"
                />
              </div>
            )}

            <div className="flex items-center justify-between text-xs font-mono tabular-nums text-zinc-400">
              <span>{effZoom > 1.02 ? formatInstrumentalClock(clampedStart, showMs) : formatInstrumentalClock(currentTime)}</span>
              <span className="text-[11px] font-sans text-zinc-500">
                {(() => {
                  const sel = normalizeMainSelection(selection, duration);
                  const gridLabel = gridActive
                    ? `${isSyncingGrid ? 'Locking beat grid...' : 'Grid locked'} at ${gridDivision} · ${gridBpm} BPM${
                        gridOriginSec > 0 ? ` · Grid anchor ${gridOriginSec.toFixed(4)}s` : ''
                      }`
                    : 'Free timeline positioning (Grid Off)';
                  if (sel) {
                    const selLabel = `Selection ${formatInstrumentalClock(sel.startSec, showMs)}–${formatInstrumentalClock(
                      sel.endSec,
                      showMs
                    )}${loopActive ? ' (Looping selection)' : ' (Click waveform to clear)'}`;
                    return `${selLabel} · ${gridLabel}`;
                  }
                  return `${gridLabel} · Drag waveform to highlight`;
                })()}
              </span>
              <span>{effZoom > 1.02 ? formatInstrumentalClock(viewEnd, showMs) : formatInstrumentalClock(duration)}</span>
            </div>
          </div>
        </div>
      </div>

      {/* Bottom Pro Tools Style Transport Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-zinc-800">
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={!audioUrl}
            onClick={() => onSeek(0)}
            title="Return to Start (0:00)"
            className="p-2 rounded border border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
          >
            <RotateCcw className="w-4 h-4" />
          </button>
          <button
            type="button"
            disabled={!audioUrl}
            onClick={onTogglePlay}
            style={{ backgroundColor: '#6e6e70', color: '#101012', border: '1px solid #6e6e70' }}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded text-xs font-bold disabled:opacity-40 cursor-pointer"
          >
            {isPlaying ? <Pause className="w-4 h-4 fill-current" /> : <Play className="w-4 h-4 fill-current" />}
            <span>{isPlaying ? 'Pause' : 'Play'}</span>
          </button>
          <span className="font-mono tabular-nums text-xs text-zinc-300 ml-2">
            {formatInstrumentalClock(currentTime)} / {formatInstrumentalClock(duration)}
          </span>
        </div>

        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 text-xs text-zinc-300">
            <Volume2 className="w-4 h-4 text-zinc-400" />
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={volume}
              onChange={(e) => onChangeVolume(Number(e.target.value))}
              className="w-24 accent-zinc-200 cursor-pointer"
            />
          </label>
          <button
            type="button"
            disabled={!audioUrl}
            aria-pressed={loopActive}
            onClick={onToggleLoop}
            style={loopActive ? { backgroundColor: '#6e6e70', color: '#101012', border: '1px solid #6e6e70' } : undefined}
            className={`px-3 py-1.5 rounded border text-xs font-semibold disabled:opacity-40 cursor-pointer ${
              loopActive ? 'font-bold' : 'bg-zinc-800 border-zinc-700 text-zinc-200'
            }`}
          >
            {loopActive ? 'Loop On' : 'Loop Off'}
          </button>
        </div>
      </div>
    </div>
  );
};

interface AudioReferenceFullscreenModalProps {
  open: boolean;
  audioName: string;
  audioUrl: string | null;
  initialDuration: number;
  peaks: number[];
  waveformData?: DetailedWaveformData | null;
  estimatedBpm?: number | null;
  estimatedKey?: string;
  pluginSlots: AudioPluginSlotState[];
  installedPlugins: AudioPluginDescriptor[];
  browserPlugins: AudioPluginDescriptor[];
  onChangePluginSlots: (nextSlots: AudioPluginSlotState[]) => void;
  onImportPluginFolderFiles: (files: FileList) => void;
  onRefreshInstalledPlugins?: () => void;
  onClose: () => void;
}

export const AudioReferenceFullscreenModal: React.FC<AudioReferenceFullscreenModalProps> = ({
  open,
  audioName,
  audioUrl,
  initialDuration,
  peaks,
  waveformData = null,
  estimatedBpm = null,
  estimatedKey = '',
  pluginSlots,
  installedPlugins,
  browserPlugins,
  onChangePluginSlots,
  onImportPluginFolderFiles,
  onRefreshInstalledPlugins,
  onClose,
}) => {
  const [zoom, setZoom] = useState<number>(1);
  const [viewStartSec, setViewStartSec] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [duration, setDuration] = useState<number>(initialDuration || waveformData?.durationSec || 0);
  const [volume, setVolume] = useState<number>(0.92);
  const [loopActive, setLoopActive] = useState<boolean>(false);
  const [pickerSlotIdx, setPickerSlotIdx] = useState<number | null>(null);
  const [editingSlotIdx, setEditingSlotIdx] = useState<number | null>(null);
  const [pluginSearch, setPluginSearch] = useState<string>('');

  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const sourceNodeRef = useRef<MediaElementAudioSourceNode | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);
  const limiterNodeRef = useRef<DynamicsCompressorNode | null>(null);
  const pluginGraphRef = useRef<BuiltPluginGraph | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const loopRef = useRef(loopActive);
  loopRef.current = loopActive;

  // Deduplicate available plugins across browser folder, OS scan, and Pro Tools Stock Inserts
  const combinedCatalog = useMemo(() => {
    const map = new Map<string, AudioPluginDescriptor>();
    for (const p of browserPlugins) map.set(`${p.format}:${p.name.toLowerCase()}`, p);
    for (const p of installedPlugins) {
      const k = `${p.format}:${p.name.toLowerCase()}`;
      if (!map.has(k)) map.set(k, p);
    }
    for (const p of BUILTIN_PRO_TOOLS_PLUGINS) {
      map.set(`${p.format}:${p.name.toLowerCase()}`, p);
    }
    return Array.from(map.values());
  }, [browserPlugins, installedPlugins]);

  const filteredComputerPlugins = useMemo(() => {
    const q = pluginSearch.trim().toLowerCase();
    return combinedCatalog
      .filter((p) => p.source !== 'builtin')
      .filter((p) => !q || p.name.toLowerCase().includes(q) || p.category.toLowerCase().includes(q) || p.vendor.toLowerCase().includes(q));
  }, [combinedCatalog, pluginSearch]);

  const filteredStockPlugins = useMemo(() => {
    const q = pluginSearch.trim().toLowerCase();
    return combinedCatalog
      .filter((p) => p.source === 'builtin')
      .filter((p) => !q || p.name.toLowerCase().includes(q) || p.category.toLowerCase().includes(q));
  }, [combinedCatalog, pluginSearch]);

  useEffect(() => {
    if (!open) {
      setZoom(1);
      setViewStartSec(0);
      setIsPlaying(false);
      setCurrentTime(0);
      setPickerSlotIdx(null);
      setEditingSlotIdx(null);
      setPluginSearch('');
      if (audioElRef.current) {
        try {
          audioElRef.current.pause();
          audioElRef.current.currentTime = 0;
        } catch {}
      }
      return;
    }
    setDuration(initialDuration || waveformData?.durationSec || 0);
  }, [open, audioUrl, initialDuration, waveformData?.durationSec]);

  // Construct / hot-rebuild real-time Web Audio DSP chain when pluginSlots change
  const rebuildInsertChain = (slotsToApply: AudioPluginSlotState[]) => {
    const ctx = audioCtxRef.current;
    const gainNode = gainNodeRef.current;
    const limiterNode = limiterNodeRef.current;
    if (!ctx || !gainNode || !limiterNode) return;
    try {
      gainNode.disconnect();
    } catch {}
    if (pluginGraphRef.current) {
      pluginGraphRef.current.cleanup();
      pluginGraphRef.current = null;
    }
    const graph = buildWebAudioInsertChain(ctx, slotsToApply, limiterNode);
    gainNode.connect(graph.input);
    pluginGraphRef.current = graph;
  };

  useEffect(() => {
    if (!open) return;
    if (audioCtxRef.current && gainNodeRef.current && limiterNodeRef.current) {
      rebuildInsertChain(pluginSlots);
    }
  }, [open, pluginSlots]);

  useEffect(() => {
    if (gainNodeRef.current) {
      gainNodeRef.current.gain.value = volume;
    }
    if (audioElRef.current) {
      audioElRef.current.volume = 1;
    }
  }, [volume]);

  useEffect(() => {
    return () => {
      if (pluginGraphRef.current) {
        pluginGraphRef.current.cleanup();
        pluginGraphRef.current = null;
      }
      if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
        audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
      sourceNodeRef.current = null;
      gainNodeRef.current = null;
      limiterNodeRef.current = null;
    };
  }, []);

  if (!open) return null;

  const safeDur = Math.max(0.001, Number(duration || waveformData?.durationSec) || 0);
  const maxZoom = computeProToolsMaxZoom(safeDur, waveformData?.sampleRate || 44100);
  const effZoom = Math.max(1, Math.min(maxZoom, zoom));
  const viewSpanSec = safeDur / effZoom;
  const clampedStart = effZoom > 1 ? Math.max(0, Math.min(safeDur - viewSpanSec, viewStartSec)) : 0;
  const viewEnd = clampedStart + viewSpanSec;
  const showMs = effZoom > 1.02 && viewSpanSec < 12;

  const ensureAudioGraph = async () => {
    const el = audioElRef.current;
    if (!el) return;
    const AudioCtx =
      typeof window !== 'undefined'
        ? window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
        : undefined;
    if (!AudioCtx) return;

    if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
      audioCtxRef.current = new AudioCtx({ latencyHint: 'interactive' });
      sourceNodeRef.current = null;
      gainNodeRef.current = null;
      limiterNodeRef.current = null;
      pluginGraphRef.current = null;
    }
    const ctx = audioCtxRef.current;
    if (ctx.state === 'suspended') {
      await ctx.resume().catch(() => {});
    }
    if (!sourceNodeRef.current) {
      sourceNodeRef.current = ctx.createMediaElementSource(el);
      const gainNode = ctx.createGain();
      gainNode.gain.value = volume;
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -0.2;
      limiter.knee.value = 0.0;
      limiter.ratio.value = 20.0;
      limiter.attack.value = 0.001;
      limiter.release.value = 0.05;
      sourceNodeRef.current.connect(gainNode);
      limiter.connect(ctx.destination);
      gainNodeRef.current = gainNode;
      limiterNodeRef.current = limiter;
      rebuildInsertChain(pluginSlots);
    }
  };

  const handleTogglePlay = async () => {
    const el = audioElRef.current;
    if (!el || !audioUrl) return;
    if (isPlaying) {
      el.pause();
      setIsPlaying(false);
      return;
    }
    await ensureAudioGraph();
    try {
      await el.play();
      setIsPlaying(true);
    } catch {
      setIsPlaying(false);
    }
  };

  const handleSeek = (tSec: number) => {
    const next = Math.max(0, Math.min(duration || safeDur, tSec));
    setCurrentTime(next);
    if (audioElRef.current) {
      try {
        audioElRef.current.currentTime = next;
      } catch {}
    }
  };

  const applyButtonZoom = (multiplier: number) => {
    if (!audioUrl || safeDur <= 0) return;
    let nextZoom = Math.max(1, Math.min(maxZoom, effZoom * multiplier));
    if (nextZoom < 1.05) nextZoom = 1;
    const anchor =
      currentTime >= clampedStart && currentTime <= viewEnd ? currentTime : clampedStart + viewSpanSec * 0.5;
    const nextSpan = safeDur / nextZoom;
    const nextStart = nextZoom <= 1 ? 0 : Math.max(0, Math.min(safeDur - nextSpan, anchor - nextSpan * 0.5));
    setZoom(Number(nextZoom.toFixed(4)));
    setViewStartSec(nextStart);
  };

  const assignPluginToSlot = (slotIdx: number, descriptor: AudioPluginDescriptor) => {
    const next = pluginSlots.map((s) =>
      s.slotIndex === slotIdx
        ? {
            ...s,
            plugin: descriptor,
            bypassed: false,
            params: defaultParamsForEngine(descriptor.engine),
          }
        : s
    );
    onChangePluginSlots(next);
    setPickerSlotIdx(null);
    setEditingSlotIdx(slotIdx);
  };

  const clearSlotPlugin = (slotIdx: number) => {
    const next = pluginSlots.map((s) =>
      s.slotIndex === slotIdx
        ? {
            ...s,
            plugin: null,
            bypassed: false,
          }
        : s
    );
    onChangePluginSlots(next);
    if (editingSlotIdx === slotIdx) setEditingSlotIdx(null);
    setPickerSlotIdx(null);
  };

  const toggleSlotBypass = (slotIdx: number) => {
    const next = pluginSlots.map((s) =>
      s.slotIndex === slotIdx ? { ...s, bypassed: !s.bypassed } : s
    );
    onChangePluginSlots(next);
  };

  const updateSlotParam = <K extends keyof AudioPluginSlotParams>(
    slotIdx: number,
    key: K,
    value: AudioPluginSlotParams[K]
  ) => {
    const next = pluginSlots.map((s) =>
      s.slotIndex === slotIdx
        ? { ...s, params: { ...s.params, [key]: value } }
        : s
    );
    onChangePluginSlots(next);
  };

  const editingSlot =
    editingSlotIdx !== null ? pluginSlots.find((s) => s.slotIndex === editingSlotIdx && s.plugin) || null : null;

  return (
    <div
      className="fixed inset-0 z-[108] bg-[#0a0a0d]/97 backdrop-blur-sm flex flex-col justify-between p-3 sm:p-6 overflow-y-auto select-none"
      role="dialog"
      aria-modal="true"
      aria-label="Audio Reference Fullscreen Preview"
    >
      {/* Hidden audio playback element wired to Web Audio Plugin Inserts Rack */}
      <audio
        ref={audioElRef}
        src={audioUrl || undefined}
        loop={loopActive}
        preload="auto"
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d) && d > 0) setDuration(d);
        }}
        onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
        onEnded={() => {
          if (!loopRef.current) setIsPlaying(false);
        }}
      />

      {/* Hidden Directory Picker so users can load ANY local PC VST3/AAX/VST2/CLAP/AU plugins folder */}
      <input
        ref={folderInputRef}
        type="file"
        multiple
        webkitdirectory=""
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            onImportPluginFolderFiles(e.target.files);
          }
          e.target.value = '';
        }}
      />

      {/* Top Bar matching Main Instrumental Fullscreen Preview (NO Grid, NO extra fullscreen button beside X) */}
      <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-zinc-800">
        <div className="flex flex-col gap-0.5 min-w-0">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <h2 className="text-base sm:text-lg font-bold text-zinc-50 truncate">{audioName}</h2>
            {estimatedBpm && (
              <span className="px-2 py-0.5 rounded bg-zinc-800 border border-zinc-700 font-mono text-[11px] font-semibold text-zinc-200 shrink-0">
                {estimatedBpm} BPM
              </span>
            )}
            {estimatedKey && (
              <span className="px-2 py-0.5 rounded bg-zinc-800 border border-zinc-700 font-mono text-[11px] font-semibold text-zinc-200 shrink-0">
                {estimatedKey}
              </span>
            )}
            {waveformData && (
              <span className="px-2 py-0.5 rounded bg-zinc-900 border border-zinc-800 font-mono text-[10px] font-semibold text-zinc-400 shrink-0 uppercase">
                {waveformData.isStereo ? 'Stereo' : 'Mono'}
              </span>
            )}
          </div>
          <p className="text-[11px] text-zinc-400">
            Scroll mouse wheel to zoom to sample detail · Drag playhead anywhere to audition · Load VST3/AAX/Stock Plugins in Inserts A–E below Zoom controls.
          </p>
        </div>

        {/* Right Controls Column: Row 1 = Zoom In/Out + X close ONLY; Row 2 (directly beneath Zoom) = Pro Tools Plugin Inserts A-E */}
        <div className="flex flex-col items-end gap-1.5 shrink-0">
          <div className="flex items-center gap-2">
            {/* Zoom Out / Badge / Zoom In */}
            <div className="flex items-center gap-1 bg-[#141418] border border-zinc-800 rounded-lg p-1">
              <button
                type="button"
                disabled={!audioUrl || effZoom <= 1}
                onClick={() => applyButtonZoom(0.5)}
                title="Zoom Out Waveform"
                aria-label="Zoom Out Waveform"
                className="p-1 rounded text-zinc-300 hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                disabled={!audioUrl || effZoom <= 1}
                onClick={() => {
                  setZoom(1);
                  setViewStartSec(0);
                }}
                title="Reset Zoom to 1x"
                className="px-1.5 py-0.5 rounded font-mono text-[11px] text-zinc-300 hover:bg-zinc-800 disabled:opacity-60 cursor-pointer"
              >
                {formatZoomBadge(effZoom)}
              </button>
              <button
                type="button"
                disabled={!audioUrl || effZoom >= maxZoom}
                onClick={() => applyButtonZoom(2)}
                title="Zoom In Waveform"
                aria-label="Zoom In Waveform"
                className="p-1 rounded text-zinc-300 hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Close X ONLY — never deletes Audio Reference file */}
            <button
              type="button"
              aria-label="Exit Fullscreen Audio Reference"
              title="Exit Fullscreen Preview"
              onClick={() => {
                if (audioElRef.current) {
                  try {
                    audioElRef.current.pause();
                  } catch {}
                }
                setIsPlaying(false);
                onClose();
              }}
              className="w-9 h-9 rounded-full border border-zinc-700 bg-zinc-900 text-zinc-100 hover:bg-zinc-100 hover:text-zinc-950 flex items-center justify-center cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Pro Tools 2021 Plugin Inserts Rack Bar directly underneath Zoom In & Zoom Out */}
          <div
            data-testid="audio-ref-plugin-inserts-bar"
            className="relative flex flex-wrap items-center gap-1 bg-[#141418] border border-zinc-800 rounded-lg px-2 py-1 shadow-md"
          >
            <span className="text-[9px] font-mono font-bold uppercase tracking-wider text-zinc-400 mr-1">
              Inserts A–E
            </span>
            {INSERT_SLOT_LABELS.map((label, idx) => {
              const slot = pluginSlots[idx] || {
                slotIndex: idx,
                slotLabel: label,
                plugin: null,
                bypassed: false,
                params: defaultParamsForEngine('eq3'),
              };
              const hasPlugin = Boolean(slot.plugin);
              const isPickerOpen = pickerSlotIdx === idx;
              return (
                <div key={label} className="relative flex items-center">
                  {hasPlugin && slot.plugin ? (
                    <div
                      className={`inline-flex items-center rounded border text-[10px] font-medium overflow-hidden ${
                        slot.bypassed
                          ? 'bg-[#18181d] border-zinc-700 text-zinc-500'
                          : 'bg-[#232329] border-zinc-500 text-zinc-100'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => toggleSlotBypass(idx)}
                        title={slot.bypassed ? `Activate ${slot.plugin.name}` : `Bypass ${slot.plugin.name}`}
                        aria-label={`Toggle bypass on Insert ${label}`}
                        className="px-1.5 py-0.5 hover:bg-zinc-700/70 flex items-center cursor-pointer border-r border-zinc-700/70"
                      >
                        <Power className={`w-2.5 h-2.5 ${slot.bypassed ? 'text-zinc-500' : 'text-emerald-400'}`} />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setPickerSlotIdx(null);
                          setEditingSlotIdx(editingSlotIdx === idx ? null : idx);
                        }}
                        title={`Open ${slot.plugin.name} (${slot.plugin.format})`}
                        className="px-1.5 py-0.5 max-w-[96px] truncate hover:bg-zinc-700/60 cursor-pointer"
                      >
                        {slot.plugin.name}
                      </button>
                      <button
                        type="button"
                        onClick={() => setPickerSlotIdx(isPickerOpen ? null : idx)}
                        title={`Change plugin in Insert ${label}`}
                        aria-label={`Choose plugin for Insert ${label}`}
                        className="px-1 py-0.5 hover:bg-zinc-700/70 cursor-pointer border-l border-zinc-700/70"
                      >
                        <ChevronDown className="w-2.5 h-2.5" />
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setEditingSlotIdx(null);
                        setPickerSlotIdx(isPickerOpen ? null : idx);
                      }}
                      title={`Insert plugin into Slot ${label}`}
                      aria-label={`Insert plugin into Slot ${label}`}
                      className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border border-zinc-700/90 bg-[#1a1a20] hover:bg-zinc-800 hover:border-zinc-500 text-[10px] font-mono text-zinc-400 hover:text-zinc-100 cursor-pointer"
                    >
                      <span>{label}</span>
                      <ChevronDown className="w-2.5 h-2.5 opacity-75" />
                    </button>
                  )}

                  {/* Slot Plugin Chooser Popover */}
                  {isPickerOpen && (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="absolute right-0 top-full mt-1.5 z-[130] w-72 bg-[#16161b] border border-zinc-700 rounded-lg shadow-2xl p-2 flex flex-col gap-1.5"
                    >
                      <div className="flex items-center justify-between gap-2 pb-1 border-b border-zinc-800">
                        <span className="text-[10px] font-mono font-bold uppercase tracking-wider text-zinc-300">
                          Insert {label} Plug-in Selector
                        </span>
                        <button
                          type="button"
                          onClick={() => setPickerSlotIdx(null)}
                          className="text-zinc-400 hover:text-zinc-100 p-0.5 cursor-pointer"
                          aria-label="Close plugin selector"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>

                      <input
                        type="text"
                        value={pluginSearch}
                        onChange={(e) => setPluginSearch(e.target.value)}
                        placeholder="Filter VST3 / AAX / Stock plug-ins..."
                        className="w-full bg-[#0c0c0f] border border-zinc-700 rounded px-2 py-1 text-[11px] text-zinc-100 placeholder-zinc-500 focus:outline-none focus:border-zinc-500"
                      />

                      <div className="max-h-56 overflow-y-auto space-y-1.5 pr-0.5">
                        {hasPlugin && (
                          <button
                            type="button"
                            onClick={() => clearSlotPlugin(idx)}
                            className="w-full text-left px-2 py-1 rounded bg-red-950/40 hover:bg-red-900/60 border border-red-900/50 text-[11px] text-red-200 cursor-pointer"
                          >
                            No Insert (Remove from Slot {label})
                          </button>
                        )}

                        <div>
                          <div className="text-[9px] font-mono uppercase tracking-wider text-zinc-500 px-1 mb-0.5">
                            Installed on Computer ({filteredComputerPlugins.length})
                          </div>
                          {filteredComputerPlugins.length > 0 ? (
                            <div className="space-y-0.5">
                              {filteredComputerPlugins.map((pl) => (
                                <button
                                  key={pl.id}
                                  type="button"
                                  onClick={() => assignPluginToSlot(idx, pl)}
                                  className="w-full text-left px-2 py-1 rounded hover:bg-zinc-800 text-[11px] text-zinc-200 flex items-center justify-between gap-2 cursor-pointer"
                                >
                                  <span className="truncate">{pl.name}</span>
                                  <span className="text-[9px] font-mono px-1 rounded bg-zinc-900 border border-zinc-700 text-zinc-400 shrink-0">
                                    {pl.format}
                                  </span>
                                </button>
                              ))}
                            </div>
                          ) : (
                            <div className="px-2 py-1 text-[10px] text-zinc-500">
                              Click &quot;Load PC Folder&quot; to select VST3 / AAX / VST2 plugins from your computer.
                            </div>
                          )}
                        </div>

                        <div>
                          <div className="text-[9px] font-mono uppercase tracking-wider text-zinc-500 px-1 mb-0.5">
                            Pro Tools Stock Plug-ins
                          </div>
                          <div className="space-y-0.5">
                            {filteredStockPlugins.map((pl) => (
                              <button
                                key={pl.id}
                                type="button"
                                onClick={() => assignPluginToSlot(idx, pl)}
                                className="w-full text-left px-2 py-1 rounded hover:bg-zinc-800 text-[11px] text-zinc-200 flex items-center justify-between gap-2 cursor-pointer"
                              >
                                <span className="truncate">{pl.name}</span>
                                <span className="text-[9px] font-mono text-zinc-400 shrink-0">{pl.category}</span>
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>

                      <div className="pt-1 border-t border-zinc-800 flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => folderInputRef.current?.click()}
                          className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-[10px] font-semibold text-zinc-200 cursor-pointer"
                        >
                          <FolderOpen className="w-3 h-3" />
                          <span>Load PC Plugins Folder</span>
                        </button>
                        {onRefreshInstalledPlugins && (
                          <button
                            type="button"
                            onClick={onRefreshInstalledPlugins}
                            title="Rescan system VST3/AAX paths"
                            className="px-2 py-1 rounded bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-[10px] text-zinc-300 cursor-pointer"
                          >
                            Scan
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}

            <button
              type="button"
              onClick={() => folderInputRef.current?.click()}
              title="Browse your computer VST3 / AAX / VST2 / AU plugins folder"
              className="ml-1 inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-zinc-700 bg-[#1a1a20] hover:bg-zinc-800 hover:border-zinc-500 text-[10px] font-medium text-zinc-300 cursor-pointer"
            >
              <FolderOpen className="w-3 h-3 text-zinc-400" />
              <span>PC Folder</span>
            </button>
          </div>
        </div>
      </div>

      {/* Floating Pro Tools Plug-in Parameter Rack Window when clicking a loaded insert slot */}
      {editingSlot && editingSlot.plugin && (
        <div className="mx-auto mt-2 w-full max-w-2xl bg-[#16161c] border border-zinc-700 rounded-xl px-4 py-3 shadow-2xl">
          <div className="flex items-center justify-between gap-2 pb-2 mb-2 border-b border-zinc-800">
            <div className="flex items-center gap-2">
              <SlidersHorizontal className="w-3.5 h-3.5 text-zinc-300" />
              <span className="text-xs font-bold text-zinc-100">
                Insert {editingSlot.slotLabel}: {editingSlot.plugin.name}
              </span>
              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-zinc-800 border border-zinc-700 text-zinc-300">
                {editingSlot.plugin.vendor} · {editingSlot.plugin.format}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => toggleSlotBypass(editingSlot.slotIndex)}
                className={`px-2 py-0.5 rounded border text-[10px] font-bold cursor-pointer ${
                  editingSlot.bypassed
                    ? 'bg-zinc-800 border-zinc-700 text-zinc-400'
                    : 'bg-emerald-950/60 border-emerald-700/70 text-emerald-300'
                }`}
              >
                {editingSlot.bypassed ? 'Bypassed' : 'Active'}
              </button>
              <button
                type="button"
                onClick={() => clearSlotPlugin(editingSlot.slotIndex)}
                className="px-2 py-0.5 rounded border border-red-900/60 bg-red-950/40 hover:bg-red-900/60 text-[10px] text-red-200 cursor-pointer"
              >
                Remove
              </button>
              <button
                type="button"
                onClick={() => setEditingSlotIdx(null)}
                aria-label="Close plugin parameters"
                className="p-1 rounded text-zinc-400 hover:text-zinc-100 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-[11px]">
            <label className="flex flex-col gap-1 text-zinc-300">
              <span className="flex justify-between font-mono text-[10px]">
                <span>Wet/Dry Mix</span>
                <span>{Math.round(editingSlot.params.mix)}%</span>
              </span>
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={editingSlot.params.mix}
                onChange={(e) => updateSlotParam(editingSlot.slotIndex, 'mix', Number(e.target.value))}
                className="accent-zinc-200 cursor-pointer"
              />
            </label>

            <label className="flex flex-col gap-1 text-zinc-300">
              <span className="flex justify-between font-mono text-[10px]">
                <span>Output Gain</span>
                <span>{editingSlot.params.outputGainDb > 0 ? '+' : ''}{editingSlot.params.outputGainDb.toFixed(1)} dB</span>
              </span>
              <input
                type="range"
                min={-12}
                max={12}
                step={0.5}
                value={editingSlot.params.outputGainDb}
                onChange={(e) => updateSlotParam(editingSlot.slotIndex, 'outputGainDb', Number(e.target.value))}
                className="accent-zinc-200 cursor-pointer"
              />
            </label>

            {editingSlot.plugin.engine === 'eq3' && (
              <>
                <label className="flex flex-col gap-1 text-zinc-300">
                  <span className="flex justify-between font-mono text-[10px]">
                    <span>Low Shelf</span>
                    <span>{editingSlot.params.eqLowDb.toFixed(1)} dB</span>
                  </span>
                  <input
                    type="range"
                    min={-12}
                    max={12}
                    step={0.5}
                    value={editingSlot.params.eqLowDb}
                    onChange={(e) => updateSlotParam(editingSlot.slotIndex, 'eqLowDb', Number(e.target.value))}
                    className="accent-zinc-200 cursor-pointer"
                  />
                </label>
                <label className="flex flex-col gap-1 text-zinc-300">
                  <span className="flex justify-between font-mono text-[10px]">
                    <span>High Shelf</span>
                    <span>{editingSlot.params.eqHighDb.toFixed(1)} dB</span>
                  </span>
                  <input
                    type="range"
                    min={-12}
                    max={12}
                    step={0.5}
                    value={editingSlot.params.eqHighDb}
                    onChange={(e) => updateSlotParam(editingSlot.slotIndex, 'eqHighDb', Number(e.target.value))}
                    className="accent-zinc-200 cursor-pointer"
                  />
                </label>
              </>
            )}

            {(editingSlot.plugin.engine === 'dyn3' || editingSlot.plugin.engine === 'maxim') && (
              <>
                <label className="flex flex-col gap-1 text-zinc-300">
                  <span className="flex justify-between font-mono text-[10px]">
                    <span>Threshold</span>
                    <span>{editingSlot.params.compThreshDb} dB</span>
                  </span>
                  <input
                    type="range"
                    min={-40}
                    max={0}
                    step={1}
                    value={editingSlot.params.compThreshDb}
                    onChange={(e) => updateSlotParam(editingSlot.slotIndex, 'compThreshDb', Number(e.target.value))}
                    className="accent-zinc-200 cursor-pointer"
                  />
                </label>
                <label className="flex flex-col gap-1 text-zinc-300">
                  <span className="flex justify-between font-mono text-[10px]">
                    <span>Ratio</span>
                    <span>{editingSlot.params.compRatio}:1</span>
                  </span>
                  <input
                    type="range"
                    min={1}
                    max={20}
                    step={1}
                    value={editingSlot.params.compRatio}
                    onChange={(e) => updateSlotParam(editingSlot.slotIndex, 'compRatio', Number(e.target.value))}
                    className="accent-zinc-200 cursor-pointer"
                  />
                </label>
              </>
            )}

            {editingSlot.plugin.engine === 'dverb' && (
              <label className="flex flex-col gap-1 text-zinc-300">
                <span className="flex justify-between font-mono text-[10px]">
                  <span>Reverb Decay</span>
                  <span>{editingSlot.params.reverbDecay.toFixed(1)}s</span>
                </span>
                <input
                  type="range"
                  min={0.3}
                  max={4.5}
                  step={0.1}
                  value={editingSlot.params.reverbDecay}
                  onChange={(e) => updateSlotParam(editingSlot.slotIndex, 'reverbDecay', Number(e.target.value))}
                  className="accent-zinc-200 cursor-pointer"
                />
              </label>
            )}

            {editingSlot.plugin.engine === 'moddelay' && (
              <>
                <label className="flex flex-col gap-1 text-zinc-300">
                  <span className="flex justify-between font-mono text-[10px]">
                    <span>Delay Time</span>
                    <span>{Math.round(editingSlot.params.delayTimeMs)} ms</span>
                  </span>
                  <input
                    type="range"
                    min={20}
                    max={650}
                    step={5}
                    value={editingSlot.params.delayTimeMs}
                    onChange={(e) => updateSlotParam(editingSlot.slotIndex, 'delayTimeMs', Number(e.target.value))}
                    className="accent-zinc-200 cursor-pointer"
                  />
                </label>
                <label className="flex flex-col gap-1 text-zinc-300">
                  <span className="flex justify-between font-mono text-[10px]">
                    <span>Feedback</span>
                    <span>{Math.round(editingSlot.params.delayFeedback)}%</span>
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={75}
                    step={1}
                    value={editingSlot.params.delayFeedback}
                    onChange={(e) => updateSlotParam(editingSlot.slotIndex, 'delayFeedback', Number(e.target.value))}
                    className="accent-zinc-200 cursor-pointer"
                  />
                </label>
              </>
            )}

            {editingSlot.plugin.engine === 'saturation' && (
              <label className="flex flex-col gap-1 text-zinc-300">
                <span className="flex justify-between font-mono text-[10px]">
                  <span>Drive / Warmth</span>
                  <span>{Math.round(editingSlot.params.drive)}%</span>
                </span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  value={editingSlot.params.drive}
                  onChange={(e) => updateSlotParam(editingSlot.slotIndex, 'drive', Number(e.target.value))}
                  className="accent-zinc-200 cursor-pointer"
                />
              </label>
            )}

            {editingSlot.plugin.engine === 'pitchtune' && (
              <label className="flex flex-col gap-1 text-zinc-300">
                <span className="flex justify-between font-mono text-[10px]">
                  <span>Double / Formant</span>
                  <span>{editingSlot.params.tuneCents > 0 ? '+' : ''}{editingSlot.params.tuneCents} ct</span>
                </span>
                <input
                  type="range"
                  min={-100}
                  max={100}
                  step={1}
                  value={editingSlot.params.tuneCents}
                  onChange={(e) => updateSlotParam(editingSlot.slotIndex, 'tuneCents', Number(e.target.value))}
                  className="accent-zinc-200 cursor-pointer"
                />
              </label>
            )}
          </div>
        </div>
      )}

      {/* Center High-Detail BeatStars Mono Waveform (NO Grid lines or Marker icons) */}
      <div className="flex-1 min-h-[180px] flex flex-col justify-center py-3 sm:py-4">
        <div className="w-full flex-1 min-h-[170px] sm:min-h-[260px] max-h-[450px] bg-[#111115] border border-zinc-800 rounded-xl p-3 sm:p-4 flex flex-col">
          <div className="flex-1 min-h-0 flex flex-col">
            <BeatStarsWaveformBar
              peaks={peaks}
              waveformData={waveformData}
              duration={safeDur}
              currentTime={currentTime}
              getLivePlaybackTime={() => audioElRef.current?.currentTime ?? currentTime}
              isPlaying={isPlaying}
              disabled={!audioUrl}
              markers={[]}
              compact={false}
              hideMarkers={true}
              bpm={estimatedBpm || null}
              gridActive={false}
              zoom={effZoom}
              maxZoom={maxZoom}
              viewStartSec={clampedStart}
              onZoomChange={(nextZoom, nextStart) => {
                setZoom(nextZoom);
                setViewStartSec(nextStart);
              }}
              onSeek={handleSeek}
              onUpdateMarkerTime={() => {}}
              onOpenMarkerModal={() => {}}
            />
          </div>

          <div className="mt-4 pt-3 border-t border-zinc-800/80 shrink-0 flex flex-col gap-2">
            {effZoom > 1.02 && safeDur > 0 && (
              <div className="flex items-center gap-2.5">
                <span className="text-[10px] font-mono text-zinc-400 shrink-0 uppercase tracking-wider">Pan</span>
                <input
                  type="range"
                  aria-label="Horizontal waveform pan"
                  min={0}
                  max={Math.max(0, safeDur - viewSpanSec)}
                  step={Math.max(1e-6, viewSpanSec / 800)}
                  value={clampedStart}
                  onChange={(e) => setViewStartSec(Number(e.target.value))}
                  className="flex-1 h-1.5 accent-zinc-300 cursor-pointer"
                />
              </div>
            )}

            <div className="flex items-center justify-between text-xs font-mono tabular-nums text-zinc-400">
              <span>{effZoom > 1.02 ? formatInstrumentalClock(clampedStart, showMs) : formatInstrumentalClock(currentTime)}</span>
              <span className="text-[11px] font-sans text-zinc-500">
                Audio Reference Fullscreen Preview · Real-time Web Audio Inserts Active
              </span>
              <span>{effZoom > 1.02 ? formatInstrumentalClock(viewEnd, showMs) : formatInstrumentalClock(safeDur)}</span>
            </div>
          </div>
        </div>
      </div>

      {/* Bottom Pro Tools Style Transport Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-zinc-800">
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={!audioUrl}
            onClick={() => handleSeek(0)}
            title="Return to Start (0:00)"
            className="p-2 rounded border border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
          >
            <RotateCcw className="w-4 h-4" />
          </button>
          <button
            type="button"
            disabled={!audioUrl}
            onClick={handleTogglePlay}
            style={{ backgroundColor: '#6e6e70', color: '#101012', border: '1px solid #6e6e70' }}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded text-xs font-bold disabled:opacity-40 cursor-pointer"
          >
            {isPlaying ? <Pause className="w-4 h-4 fill-current" /> : <Play className="w-4 h-4 fill-current" />}
            <span>{isPlaying ? 'Pause' : 'Play'}</span>
          </button>
          <span className="font-mono tabular-nums text-xs text-zinc-300 ml-2">
            {formatInstrumentalClock(currentTime)} / {formatInstrumentalClock(safeDur)}
          </span>
        </div>

        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 text-xs text-zinc-300">
            <Volume2 className="w-4 h-4 text-zinc-400" />
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={volume}
              onChange={(e) => setVolume(Number(e.target.value))}
              className="w-24 accent-zinc-200 cursor-pointer"
            />
          </label>
          <button
            type="button"
            disabled={!audioUrl}
            aria-pressed={loopActive}
            onClick={() => setLoopActive((v) => !v)}
            style={loopActive ? { backgroundColor: '#6e6e70', color: '#101012', border: '1px solid #6e6e70' } : undefined}
            className={`px-3 py-1.5 rounded border text-xs font-semibold disabled:opacity-40 cursor-pointer ${
              loopActive ? 'font-bold' : 'bg-zinc-800 border-zinc-700 text-zinc-200'
            }`}
          >
            {loopActive ? 'Loop On' : 'Loop Off'}
          </button>
        </div>
      </div>
    </div>
  );
};



