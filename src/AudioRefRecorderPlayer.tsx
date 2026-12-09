import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ClipboardCopy,
  ClipboardPaste,
  Copy,
  Hand,
  Magnet,
  Maximize2,
  Pencil,
  Redo2,
  RotateCcw,
  Scissors,
  Sparkles,
  Square,
  Trash2,
  Volume2,
  VolumeX,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  CaptureDcFilterState,
  CutBoundaryInfo,
  DetectedAudioInputInfo,
  MAX_RECORDING_SECONDS,
  PlacedClipSpan,
  RecorderSessionState,
  RecorderTimelineSnapshot,
  TimelineClip,
  acquirePermissiveMicStream,
  acquirePermissiveScreenAudioStream,
  cloneTimelineClip,
  cloneTimelineSnapshot,
  coalesceRecordedChunks,
  computeLocalSmartCrossfade,
  computeWaveformEnvelope,
  createCaptureDcFilterState,
  cutTimelineClipsAtSec,
  deleteTimelineClipAtIndex,
  deleteTimelineRange,
  encodeLosslessWav24,
  equalPowerGain,
  extractCrossfadeBoundarySnippetBase64,
  extractTimelineRangeClip,
  getTimelineLayout,
  insertClipAtSec,
  listAudioInputDevices,
  normalizeTimelineRangeOrClip,
  renderTimelineToChannels,
  reverseTimelineRangeOrClip,
  sanitizeCaptureChunkInPlace,
  silenceTimelineRange,
  spliceAudioChunks,
  trimTimelineClipsToSelection,
} from './audioRecorderUtils';

export interface AudioRefRecorderPlayerProps {
  nextIndexNumber: number;
  volume: number;
  initialSession?: RecorderSessionState | null;
  initialClip?: TimelineClip | null;
  initialFileName?: string | null;
  onCancel: () => void;
  onDone: (file: File, sessionState: RecorderSessionState) => void;
}

type RecorderPhase = 'idle' | 'recording' | 'paused';
type CaptureSourceMode = 'mic' | 'screen';
export type PtEditMode = 'shuffle' | 'slip' | 'spot' | 'grid';
export type PtEditTool = 'zoomer' | 'trim' | 'selector' | 'grabber' | 'smart' | 'scrubber' | 'pencil';

type DragHandleState =
  | { kind: 'trimStart'; baseline: RecorderTimelineSnapshot }
  | { kind: 'trimEnd'; baseline: RecorderTimelineSnapshot }
  | { kind: 'fadeIn'; clipIndex: number; spanStartSec: number; rawDurSec: number; baseline: RecorderTimelineSnapshot }
  | { kind: 'fadeOut'; clipIndex: number; spanEndSec: number; rawDurSec: number; baseline: RecorderTimelineSnapshot }
  | { kind: 'xfadeCenter'; rightClipIndex: number; startXSec: number; origOffsetSec: number; maxOffsetSec: number; baseline: RecorderTimelineSnapshot }
  | { kind: 'xfadeLeft'; rightClipIndex: number; fixedEndSec: number; maxDurSec: number; baseline: RecorderTimelineSnapshot }
  | { kind: 'xfadeRight'; rightClipIndex: number; fixedStartSec: number; maxDurSec: number; baseline: RecorderTimelineSnapshot }
  | { kind: 'selectRange'; anchorSec: number }
  | { kind: 'clipTrimStart'; clipIndex: number; origStartSec: number; baseline: RecorderTimelineSnapshot }
  | { kind: 'clipTrimEnd'; clipIndex: number; origEndSec: number; baseline: RecorderTimelineSnapshot }
  | { kind: 'grabberDrag'; clipIndex: number; startX: number; baseline: RecorderTimelineSnapshot }
  | { kind: 'scrub'; lastAuditionAt: number }
  | { kind: 'pencilGain'; clipIndex: number; startY: number; origGain: number; baseline: RecorderTimelineSnapshot }
  | { kind: 'zoomMarquee'; startSec: number; currentSec: number };

interface ContextMenuState {
  x: number;
  y: number;
  clickSec: number;
  clipIndex: number | null;
  boundaryIndex: number | null;
  canCut: boolean;
  canCrossfade: boolean;
  canDelete: boolean;
}

const makeSvgCursor = (svg: string, hotX = 12, hotY = 12): string =>
  `url("data:image/svg+xml;utf8,${encodeURIComponent(svg.replace(/\s+/g, ' ').trim())}") ${hotX} ${hotY}, crosshair`;

export const PT_CURSORS = {
  zoomIn: makeSvgCursor(
    `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><circle cx="10" cy="10" r="6.5" fill="rgba(14,14,16,0.75)" stroke="#f4f3ef" stroke-width="1.8"/><line x1="15" y1="15" x2="21.5" y2="21.5" stroke="#f4f3ef" stroke-width="2.4" stroke-linecap="round"/><line x1="7" y1="10" x2="13" y2="10" stroke="#93c5fd" stroke-width="1.8"/><line x1="10" y1="7" x2="10" y2="13" stroke="#93c5fd" stroke-width="1.8"/></svg>`,
    10,
    10
  ),
  zoomOut: makeSvgCursor(
    `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><circle cx="10" cy="10" r="6.5" fill="rgba(14,14,16,0.75)" stroke="#f4f3ef" stroke-width="1.8"/><line x1="15" y1="15" x2="21.5" y2="21.5" stroke="#f4f3ef" stroke-width="2.4" stroke-linecap="round"/><line x1="7" y1="10" x2="13" y2="10" stroke="#fbbf24" stroke-width="1.8"/></svg>`,
    10,
    10
  ),
  trimLeft: makeSvgCursor(
    `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M10 4 H5 V20 H10" fill="none" stroke="#f4f3ef" stroke-width="2.2" stroke-linecap="square"/><path d="M12 12 H20 M16 8 L20 12 L16 16" fill="none" stroke="#93c5fd" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    6,
    12
  ),
  trimRight: makeSvgCursor(
    `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M14 4 H19 V20 H14" fill="none" stroke="#f4f3ef" stroke-width="2.2" stroke-linecap="square"/><path d="M12 12 H4 M8 8 L4 12 L8 16" fill="none" stroke="#93c5fd" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    18,
    12
  ),
  trimGeneric: makeSvgCursor(
    `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M8 4 H4 V20 H8 M16 4 H20 V20 H16" fill="none" stroke="#f4f3ef" stroke-width="2"/><line x1="8" y1="12" x2="16" y2="12" stroke="#93c5fd" stroke-width="1.8"/></svg>`,
    12,
    12
  ),
  selector: makeSvgCursor(
    `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><line x1="12" y1="3" x2="12" y2="21" stroke="#f4f3ef" stroke-width="1.8"/><line x1="8" y1="3" x2="16" y2="3" stroke="#f4f3ef" stroke-width="1.8"/><line x1="8" y1="21" x2="16" y2="21" stroke="#f4f3ef" stroke-width="1.8"/></svg>`,
    12,
    12
  ),
  grabberOpen: makeSvgCursor(
    `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M7 11V5.5a1.2 1.2 0 0 1 2.4 0V10 M9.4 10V4.5a1.2 1.2 0 0 1 2.4 0V10 M11.8 10V5.2a1.2 1.2 0 0 1 2.4 0V10.5 M14.2 10.5V7a1.2 1.2 0 0 1 2.4 0V14.5c0 3.2-2.2 5.5-5.3 5.5h-1.1c-2.2 0-3.7-1.1-4.8-3l-1.9-3.2a1.2 1.2 0 0 1 2-1.3L7 14.2V11Z" fill="rgba(244,243,239,0.9)" stroke="#09090b" stroke-width="1.3" stroke-linejoin="round"/></svg>`,
    12,
    12
  ),
  grabberClosed: makeSvgCursor(
    `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M7 10.5a1.3 1.3 0 0 1 2.5 0v.5a1.3 1.3 0 0 1 2.5 0v.2a1.3 1.3 0 0 1 2.5.2v.4a1.3 1.3 0 0 1 2.4.5V15c0 3.1-2.2 5-5.2 5H10c-2.3 0-3.8-1.4-4.6-3.4l-1.1-2.8a1.2 1.2 0 0 1 2.1-1.1l.6 1V10.5Z" fill="#f4f3ef" stroke="#09090b" stroke-width="1.4" stroke-linejoin="round"/></svg>`,
    12,
    12
  ),
  scrubber: makeSvgCursor(
    `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><polygon points="6,9 10,9 15,5 15,19 10,15 6,15" fill="#f4f3ef" stroke="#09090b" stroke-width="1.1"/><path d="M17.5 9.5 Q20 12 17.5 14.5" fill="none" stroke="#93c5fd" stroke-width="1.8" stroke-linecap="round"/><path d="M2 12 H5 M19 12 H22" stroke="#f4f3ef" stroke-width="1.8" stroke-linecap="round"/></svg>`,
    12,
    12
  ),
  pencil: makeSvgCursor(
    `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M4 20 L8.5 19 L19.5 8 L16 4.5 L5 15.5 Z" fill="#fbbf24" stroke="#09090b" stroke-width="1.3" stroke-linejoin="round"/><line x1="14" y1="6.5" x2="17.5" y2="10" stroke="#09090b" stroke-width="1.3"/></svg>`,
    4,
    20
  ),
  fade: makeSvgCursor(
    `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2" fill="rgba(14,14,16,0.85)" stroke="#fbbf24" stroke-width="1.6"/><path d="M5 18 Q9 7 19 6" fill="none" stroke="#f4f3ef" stroke-width="2" stroke-linecap="round"/></svg>`,
    12,
    12
  ),
  crossfade: makeSvgCursor(
    `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2" fill="rgba(14,14,16,0.85)" stroke="#fbbf24" stroke-width="1.6"/><line x1="5" y1="6" x2="19" y2="18" stroke="#fbbf24" stroke-width="1.8"/><line x1="5" y1="18" x2="19" y2="6" stroke="#93c5fd" stroke-width="1.8"/></svg>`,
    12,
    12
  ),
};

function fmtRecTime(sec: number): string {
  const s = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  const wholeSec = Math.floor(rem);
  const tenths = Math.floor((rem - wholeSec) * 10);
  return `${String(mins).padStart(2, '0')}:${String(wholeSec).padStart(2, '0')}.${tenths}`;
}

function fmtPtCounter(sec: number): string {
  const s = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  const wholeSec = Math.floor(rem);
  const ms = Math.floor((rem - wholeSec) * 1000);
  return `${String(mins).padStart(2, '0')}:${String(wholeSec).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

function snapSecToGrid(sec: number, gridStepSec: number, mode: PtEditMode): number {
  if (mode !== 'grid' || gridStepSec <= 0) return sec;
  return Math.round(sec / gridStepSec) * gridStepSec;
}

export function ScreenAudioCaptureIcon({ active }: { active: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M4.5 9.2V4.5H9.2" stroke="currentColor" strokeWidth="2.3" strokeLinecap="square" strokeLinejoin="miter" />
      <path d="M14.8 4.5H19.5V9.2" stroke="currentColor" strokeWidth="2.3" strokeLinecap="square" strokeLinejoin="miter" />
      <path d="M19.5 14.8V19.5H14.8" stroke="currentColor" strokeWidth="2.3" strokeLinecap="square" strokeLinejoin="miter" />
      <path d="M9.2 19.5H4.5V14.8" stroke="currentColor" strokeWidth="2.3" strokeLinecap="square" strokeLinejoin="miter" />
      <circle
        cx="12"
        cy="12"
        r="4.2"
        fill={active ? '#ef4444' : '#52525b'}
        style={active ? { filter: 'drop-shadow(0 0 4px rgba(239,68,68,0.85))' } : undefined}
      />
    </svg>
  );
}

export const AudioRefRecorderPlayer: React.FC<AudioRefRecorderPlayerProps> = ({
  nextIndexNumber,
  volume,
  initialSession,
  initialClip,
  initialFileName,
  onCancel,
  onDone,
}) => {
  const [phase, setPhase] = useState<RecorderPhase>('idle');
  const [isPlaying, setIsPlaying] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [screenAudioArmed, setScreenAudioArmed] = useState(false);
  const [activeCaptureMode, setActiveCaptureMode] = useState<CaptureSourceMode>('mic');
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [durationSec, setDurationSec] = useState(0);
  const [playheadSec, setPlayheadSec] = useState(0);
  const [trimStartSec, setTrimStartSec] = useState(0);
  const [trimEndSec, setTrimEndSec] = useState(0);
  const [selStartSec, setSelStartSec] = useState<number | null>(null);
  const [selEndSec, setSelEndSec] = useState<number | null>(null);
  const [zoom, setZoom] = useState(1);
  const [verticalGainZoom, setVerticalGainZoom] = useState(1);
  const [viewStartSec, setViewStartSec] = useState(0);
  const [selectedClipIndex, setSelectedClipIndex] = useState<number | null>(null);
  const [undoCount, setUndoCount] = useState(0);
  const [redoCount, setRedoCount] = useState(0);
  const [aiCrossfading, setAiCrossfading] = useState(false);
  const [isEncoding, setIsEncoding] = useState(false);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [ptEditMode, setPtEditMode] = useState<PtEditMode>('slip');
  const [ptTool, setPtTool] = useState<PtEditTool>('smart');
  const [commandsFocus, setCommandsFocus] = useState<boolean>(true);
  const [gridStepSec, setGridStepSec] = useState<number>(0.25);
  const [trackMuted, setTrackMuted] = useState<boolean>(false);
  const [trackSoloed, setTrackSoloed] = useState<boolean>(false);
  const [hasClipboardClip, setHasClipboardClip] = useState<boolean>(false);
  const [altKeyHeld, setAltKeyHeld] = useState<boolean>(false);
  const [meterLevel, setMeterLevel] = useState<number>(0);
  const [hoverCursor, setHoverCursor] = useState<string>(PT_CURSORS.selector);
  const [timelineTick, setTimelineTick] = useState(0);
  const [availableInputs, setAvailableInputs] = useState<DetectedAudioInputInfo[]>([]);
  const [selectedInputDeviceId, setSelectedInputDeviceId] = useState<string>('');
  const [detectedEnvLabel, setDetectedEnvLabel] = useState<string>('');

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rulerCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const waveformBoxRef = useRef<HTMLDivElement | null>(null);
  const phaseRef = useRef<RecorderPhase>('idle');
  const isPlayingRef = useRef<boolean>(false);
  const isFullscreenRef = useRef<boolean>(false);
  const screenArmedRef = useRef<boolean>(false);
  const activeModeRef = useRef<CaptureSourceMode>('mic');
  const ptEditModeRef = useRef<PtEditMode>('slip');
  const ptToolRef = useRef<PtEditTool>('smart');
  const commandsFocusRef = useRef<boolean>(true);
  const gridStepSecRef = useRef<number>(0.25);
  const trackMutedRef = useRef<boolean>(false);
  const verticalGainZoomRef = useRef<number>(1);
  const clipboardClipRef = useRef<TimelineClip | null>(null);
  const marqueeRectRef = useRef<{ startSec: number; currentSec: number } | null>(null);

  phaseRef.current = phase;
  isPlayingRef.current = isPlaying;
  isFullscreenRef.current = isFullscreen;
  screenArmedRef.current = screenAudioArmed;
  activeModeRef.current = activeCaptureMode;
  ptEditModeRef.current = ptEditMode;
  ptToolRef.current = ptTool;
  commandsFocusRef.current = commandsFocus;
  gridStepSecRef.current = gridStepSec;
  trackMutedRef.current = trackMuted;
  verticalGainZoomRef.current = verticalGainZoom;

  // Timeline state refs
  const sampleRateRef = useRef<number>(48000);
  const clipsRef = useRef<TimelineClip[]>([]);
  const insertSampleRef = useRef<number>(0);
  const lastTakeStartSampleRef = useRef<number>(0);
  const trimStartSecRef = useRef<number>(0);
  const trimEndSecRef = useRef<number>(0);
  const selStartSecRef = useRef<number | null>(null);
  const selEndSecRef = useRef<number | null>(null);
  const playheadSecRef = useRef<number>(0);
  const zoomRef = useRef<number>(1);
  const viewStartSecRef = useRef<number>(0);
  const selectedClipIndexRef = useRef<number | null>(null);

  const activeTakeChannelsRef = useRef<Float32Array[]>([]);
  const activeTakeSamplesRef = useRef<number>(0);

  // Undo / Redo stacks
  const undoStackRef = useRef<RecorderTimelineSnapshot[]>([]);
  const redoStackRef = useRef<RecorderTimelineSnapshot[]>([]);
  const dragStateRef = useRef<DragHandleState | null>(null);
  const dragMovedRef = useRef<boolean>(false);

  // Live capture & playback graph refs
  const recCtxRef = useRef<AudioContext | null>(null);
  const recSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const recWorkletNodeRef = useRef<AudioWorkletNode | null>(null);
  const recWorkletBlobUrlRef = useRef<string | null>(null);
  const recProcessorRef = useRef<ScriptProcessorNode | null>(null);
  const recAnalyserRef = useRef<AnalyserNode | null>(null);
  const recSilenceGainRef = useRef<GainNode | null>(null);
  const recMediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recEncodedChunksRef = useRef<Blob[]>([]);
  const liveTakeBaseChannelsRef = useRef<Float32Array[]>([]);
  const liveTakeChunksRef = useRef<Float32Array[][]>([]);
  const liveTakeSamplesCapturedRef = useRef<number>(0);
  const recDcStateRef = useRef<CaptureDcFilterState>(createCaptureDcFilterState());
  const recZeroFrameCountRef = useRef<number>(0);
  const recActiveFrameCountRef = useRef<number>(0);
  const recPeakSampleRef = useRef<number>(0);
  const recStartedAtMsRef = useRef<number>(0);
  const stopPromiseRef = useRef<Promise<void> | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const releaseScreenVideoSinkRef = useRef<(() => void) | null>(null);
  const selectedInputDeviceIdRef = useRef<string>('');
  selectedInputDeviceIdRef.current = selectedInputDeviceId;

  const playCtxRef = useRef<AudioContext | null>(null);
  const playSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const playGainRef = useRef<GainNode | null>(null);
  const playLimiterRef = useRef<DynamicsCompressorNode | null>(null);
  const playAnalyserRef = useRef<AnalyserNode | null>(null);
  const playStartOffsetSecRef = useRef<number>(0);
  const playStartedAtCtxTimeRef = useRef<number>(0);
  const playStopBoundSecRef = useRef<number>(0);
  const scrubSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const rafRef = useRef<number | null>(null);

  const resolveTargetClipIndex = useCallback((): number | null => {
    if (!clipsRef.current.length) return null;
    if (selectedClipIndexRef.current !== null && clipsRef.current[selectedClipIndexRef.current]) {
      return selectedClipIndexRef.current;
    }
    const layout = getTimelineLayout(clipsRef.current);
    const p = playheadSecRef.current;
    const hit = layout.spans.find((s) => p >= s.startSec && p <= s.endSec);
    if (hit) return hit.clipIndex;
    return clipsRef.current.length === 1 ? 0 : 0;
  }, []);

  const captureCurrentSnapshot = useCallback((): RecorderTimelineSnapshot => {
    return cloneTimelineSnapshot({
      clips: clipsRef.current,
      trimStartSec: trimStartSecRef.current,
      trimEndSec: trimEndSecRef.current,
      playheadSec: playheadSecRef.current,
      insertSample: insertSampleRef.current,
      selectedClipIndex: selectedClipIndexRef.current,
    });
  }, []);

  const syncHistoryCounts = useCallback(() => {
    setUndoCount(undoStackRef.current.length);
    setRedoCount(redoStackRef.current.length);
  }, []);

  const pushUndoSnapshot = useCallback(
    (snap?: RecorderTimelineSnapshot) => {
      const targetSnap = snap ? cloneTimelineSnapshot(snap) : captureCurrentSnapshot();
      undoStackRef.current = [...undoStackRef.current.slice(-49), targetSnap];
      redoStackRef.current = [];
      syncHistoryCounts();
    },
    [captureCurrentSnapshot, syncHistoryCounts]
  );

  const setSelectionRange = useCallback((s0: number | null, s1: number | null) => {
    if (s0 === null || s1 === null || Math.abs(s1 - s0) < 0.005) {
      selStartSecRef.current = null;
      selEndSecRef.current = null;
      setSelStartSec(null);
      setSelEndSec(null);
    } else {
      const a = Math.min(s0, s1);
      const b = Math.max(s0, s1);
      selStartSecRef.current = a;
      selEndSecRef.current = b;
      setSelStartSec(a);
      setSelEndSec(b);
    }
  }, []);

  const syncLayoutToUi = useCallback(
    (opts?: { resetTrimToEnd?: boolean; clampPlayhead?: boolean }) => {
      const layout = getTimelineLayout(clipsRef.current);
      const dur = layout.totalDurationSec;
      sampleRateRef.current = layout.sampleRate || sampleRateRef.current || 48000;
      setDurationSec(dur);
      if (opts?.resetTrimToEnd || trimEndSecRef.current <= 0 || trimEndSecRef.current > dur) {
        trimEndSecRef.current = dur;
        setTrimEndSec(dur);
      }
      if (trimStartSecRef.current >= trimEndSecRef.current && dur > 0.05) {
        trimStartSecRef.current = 0;
        setTrimStartSec(0);
      }
      if (opts?.clampPlayhead && playheadSecRef.current > dur) {
        playheadSecRef.current = dur;
        setPlayheadSec(dur);
      }
      if (selStartSecRef.current !== null && selEndSecRef.current !== null) {
        const s0 = Math.max(0, Math.min(dur, selStartSecRef.current));
        const s1 = Math.max(0, Math.min(dur, selEndSecRef.current));
        if (s1 - s0 < 0.005) {
          selStartSecRef.current = null;
          selEndSecRef.current = null;
          setSelStartSec(null);
          setSelEndSec(null);
        } else {
          selStartSecRef.current = s0;
          selEndSecRef.current = s1;
          setSelStartSec(s0);
          setSelEndSec(s1);
        }
      }
      const viewSpan = dur > 0 ? dur / Math.max(1, zoomRef.current) : 0;
      const maxViewStart = Math.max(0, dur - viewSpan);
      if (viewStartSecRef.current > maxViewStart) {
        viewStartSecRef.current = maxViewStart;
        setViewStartSec(maxViewStart);
      }
      setTimelineTick((t) => t + 1);
    },
    []
  );

  const applySnapshot = useCallback(
    (snap: RecorderTimelineSnapshot) => {
      clipsRef.current = snap.clips.map((c) => cloneTimelineClip(c, false));
      const layout = getTimelineLayout(clipsRef.current);
      const dur = layout.totalDurationSec;
      const sr = layout.sampleRate || sampleRateRef.current || 48000;
      sampleRateRef.current = sr;
      trimStartSecRef.current = Math.max(0, Math.min(dur, snap.trimStartSec));
      trimEndSecRef.current = Math.max(trimStartSecRef.current, Math.min(dur, snap.trimEndSec || dur));
      playheadSecRef.current = Math.max(0, Math.min(dur, snap.playheadSec));
      insertSampleRef.current = Math.max(0, Math.min(layout.totalSamples, snap.insertSample));
      selectedClipIndexRef.current =
        snap.selectedClipIndex !== null && snap.selectedClipIndex < clipsRef.current.length
          ? snap.selectedClipIndex
          : null;

      setSelectionRange(null, null);
      setDurationSec(dur);
      setTrimStartSec(trimStartSecRef.current);
      setTrimEndSec(trimEndSecRef.current);
      setPlayheadSec(playheadSecRef.current);
      setSelectedClipIndex(selectedClipIndexRef.current);
      phaseRef.current = dur > 0.02 ? 'paused' : 'idle';
      setPhase(phaseRef.current);
      const viewSpan = dur > 0 ? dur / Math.max(1, zoomRef.current) : 0;
      const maxStart = Math.max(0, dur - viewSpan);
      if (viewStartSecRef.current > maxStart) {
        viewStartSecRef.current = maxStart;
        setViewStartSec(maxStart);
      }
      setTimelineTick((t) => t + 1);
    },
    [setSelectionRange]
  );

  const stopPlayback = useCallback((seekToSec?: number) => {
    if (scrubSourceRef.current) {
      try {
        scrubSourceRef.current.stop();
        scrubSourceRef.current.disconnect();
      } catch {}
      scrubSourceRef.current = null;
    }
    const oldSrc = playSourceRef.current;
    playSourceRef.current = null;
    if (oldSrc) {
      try {
        oldSrc.onended = null;
      } catch {}
      const ctx = playCtxRef.current;
      const gNode = playGainRef.current;
      if (ctx && gNode && ctx.state === 'running') {
        try {
          const now = ctx.currentTime;
          gNode.gain.cancelScheduledValues(now);
          gNode.gain.setValueAtTime(gNode.gain.value, now);
          gNode.gain.linearRampToValueAtTime(0.0001, now + 0.01);
          window.setTimeout(() => {
            try {
              oldSrc.stop();
            } catch {}
            try {
              oldSrc.disconnect();
            } catch {}
          }, 14);
        } catch {
          try {
            oldSrc.stop();
            oldSrc.disconnect();
          } catch {}
        }
      } else {
        try {
          oldSrc.stop();
          oldSrc.disconnect();
        } catch {}
      }
    }
    isPlayingRef.current = false;
    setIsPlaying(false);
    setMeterLevel(0);
    if (typeof seekToSec === 'number' && Number.isFinite(seekToSec)) {
      const dur = getTimelineLayout(clipsRef.current).totalDurationSec;
      const clamped = Math.max(0, Math.min(dur, seekToSec));
      playheadSecRef.current = clamped;
      setPlayheadSec(clamped);
    }
  }, []);

  const disconnectCaptureNodes = useCallback(() => {
    if (recWorkletNodeRef.current) {
      try {
        recWorkletNodeRef.current.port.onmessage = null;
        recWorkletNodeRef.current.disconnect();
      } catch {}
      recWorkletNodeRef.current = null;
    }
    if (recWorkletBlobUrlRef.current) {
      try {
        URL.revokeObjectURL(recWorkletBlobUrlRef.current);
      } catch {}
      recWorkletBlobUrlRef.current = null;
    }
    if (recProcessorRef.current) {
      try {
        recProcessorRef.current.onaudioprocess = null;
        recProcessorRef.current.disconnect();
      } catch {}
      recProcessorRef.current = null;
    }
    if (recAnalyserRef.current) {
      try {
        recAnalyserRef.current.disconnect();
      } catch {}
      recAnalyserRef.current = null;
    }
    if (recSourceRef.current) {
      try {
        recSourceRef.current.disconnect();
      } catch {}
      recSourceRef.current = null;
    }
    if (recSilenceGainRef.current) {
      try {
        recSilenceGainRef.current.disconnect();
      } catch {}
      recSilenceGainRef.current = null;
    }
  }, []);

  const releaseMediaStreams = useCallback(() => {
    if (releaseScreenVideoSinkRef.current) {
      try {
        releaseScreenVideoSinkRef.current();
      } catch {}
      releaseScreenVideoSinkRef.current = null;
    }
    if (recMediaRecorderRef.current && recMediaRecorderRef.current.state !== 'inactive') {
      try {
        recMediaRecorderRef.current.stop();
      } catch {}
    }
    recMediaRecorderRef.current = null;
    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {}
      });
      micStreamRef.current = null;
    }
    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {}
      });
      screenStreamRef.current = null;
    }
  }, []);

  const fullCleanup = useCallback(() => {
    if (rafRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    stopPlayback();
    disconnectCaptureNodes();
    releaseMediaStreams();
    if (recCtxRef.current) {
      recCtxRef.current.close?.().catch(() => {});
      recCtxRef.current = null;
    }
    if (playCtxRef.current) {
      playCtxRef.current.close?.().catch(() => {});
      playCtxRef.current = null;
    }
  }, [disconnectCaptureNodes, releaseMediaStreams, stopPlayback]);

  // Discover capture environment & audio devices subtly without prompting permissions
  useEffect(() => {
    let active = true;
    listAudioInputDevices()
      .then(({ devices, env }) => {
        if (!active) return;
        setAvailableInputs(devices);
        setDetectedEnvLabel(env.label);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  // Restore saved session or uploaded clip on mount
  useEffect(() => {
    if (initialSession && initialSession.clips.length > 0) {
      sampleRateRef.current = initialSession.sampleRate || 48000;
      clipsRef.current = initialSession.clips.map((c) => cloneTimelineClip(c, false));
      undoStackRef.current = (initialSession.undoStack || []).map((s) => cloneTimelineSnapshot(s));
      redoStackRef.current = (initialSession.redoStack || []).map((s) => cloneTimelineSnapshot(s));
      zoomRef.current = Math.max(1, initialSession.zoom || 1);
      viewStartSecRef.current = Math.max(0, initialSession.viewStartSec || 0);
      setZoom(zoomRef.current);
      setViewStartSec(viewStartSecRef.current);
      applySnapshot(initialSession);
      syncHistoryCounts();
    } else if (initialClip && (initialClip.channels[0]?.length || 0) > 0) {
      const clipCopy = cloneTimelineClip(initialClip, false);
      const dur = (clipCopy.channels[0]?.length || 0) / (clipCopy.sampleRate || 48000);
      sampleRateRef.current = clipCopy.sampleRate || 48000;
      clipsRef.current = [clipCopy];
      undoStackRef.current = [];
      redoStackRef.current = [];
      trimStartSecRef.current = 0;
      trimEndSecRef.current = dur;
      playheadSecRef.current = 0;
      insertSampleRef.current = clipCopy.channels[0]?.length || 0;
      selectedClipIndexRef.current = 0;
      setSelectedClipIndex(0);
      zoomRef.current = 1;
      viewStartSecRef.current = 0;
      setZoom(1);
      setViewStartSec(0);
      setDurationSec(dur);
      setTrimStartSec(0);
      setTrimEndSec(dur);
      setPlayheadSec(0);
      phaseRef.current = 'paused';
      setPhase('paused');
      syncHistoryCounts();
      setTimelineTick((t) => t + 1);
    }
    return () => {
      fullCleanup();
    };
  }, [applySnapshot, fullCleanup, initialClip, initialSession, syncHistoryCounts]);

  useEffect(() => {
    if (playGainRef.current) {
      playGainRef.current.gain.value = trackMuted ? 0 : Number.isFinite(volume) ? volume : 1;
    }
  }, [volume, trackMuted]);

  const handleUndo = useCallback(() => {
    if (phaseRef.current === 'recording' || undoStackRef.current.length === 0) return;
    stopPlayback();
    setContextMenu(null);
    const curr = captureCurrentSnapshot();
    const prev = undoStackRef.current[undoStackRef.current.length - 1];
    undoStackRef.current = undoStackRef.current.slice(0, -1);
    redoStackRef.current = [...redoStackRef.current.slice(-49), curr];
    applySnapshot(prev);
    syncHistoryCounts();
  }, [applySnapshot, captureCurrentSnapshot, stopPlayback, syncHistoryCounts]);

  const handleRedo = useCallback(() => {
    if (phaseRef.current === 'recording' || redoStackRef.current.length === 0) return;
    stopPlayback();
    setContextMenu(null);
    const curr = captureCurrentSnapshot();
    const next = redoStackRef.current[redoStackRef.current.length - 1];
    redoStackRef.current = redoStackRef.current.slice(0, -1);
    undoStackRef.current = [...undoStackRef.current.slice(-49), curr];
    applySnapshot(next);
    syncHistoryCounts();
  }, [applySnapshot, captureCurrentSnapshot, stopPlayback, syncHistoryCounts]);

  const drawRulerAndWaveform = useCallback(() => {
    const layout = getTimelineLayout(clipsRef.current);
    const dur = layout.totalDurationSec;
    const sr = layout.sampleRate || sampleRateRef.current || 48000;
    const curZoom = Math.max(1, zoomRef.current);
    const viewSpan = dur > 0 ? dur / curZoom : 10;
    const vStart = dur > 0 ? Math.max(0, Math.min(dur - viewSpan, viewStartSecRef.current)) : 0;
    const vEnd = vStart + viewSpan;

    // 1) Pro Tools 2021 Dark Time Ruler (visible in Fullscreen)
    const rCanvas = rulerCanvasRef.current;
    if (rCanvas) {
      const dpr = Math.min(4, window.devicePixelRatio || 1);
      const rW = Math.max(160, rCanvas.clientWidth || 600);
      const rH = Math.max(20, rCanvas.clientHeight || 26);
      if (rCanvas.width !== Math.round(rW * dpr) || rCanvas.height !== Math.round(rH * dpr)) {
        rCanvas.width = Math.round(rW * dpr);
        rCanvas.height = Math.round(rH * dpr);
      }
      const rCtx = rCanvas.getContext('2d');
      if (rCtx) {
        rCtx.save();
        rCtx.scale(dpr, dpr);
        rCtx.fillStyle = '#141417';
        rCtx.fillRect(0, 0, rW, rH);
        rCtx.strokeStyle = '#27272a';
        rCtx.beginPath();
        rCtx.moveTo(0, rH - 0.5);
        rCtx.lineTo(rW, rH - 0.5);
        rCtx.stroke();

        const targetTicks = Math.max(4, Math.floor(rW / 90));
        const rawStep = viewSpan / targetTicks;
        const niceSteps = [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60];
        const step = niceSteps.find((s) => s >= rawStep) || 60;
        const firstTick = Math.ceil(vStart / step) * step;

        rCtx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
        rCtx.textBaseline = 'top';
        for (let t = firstTick; t <= vEnd + 0.0001; t += step) {
          const x = ((t - vStart) / Math.max(1e-6, viewSpan)) * rW;
          rCtx.strokeStyle = 'rgba(244,243,239,0.28)';
          rCtx.beginPath();
          rCtx.moveTo(x, rH - 10);
          rCtx.lineTo(x, rH);
          rCtx.stroke();
          rCtx.fillStyle = '#a1a1aa';
          rCtx.fillText(fmtRecTime(t), Math.min(rW - 40, Math.max(2, x + 3)), 3);

          // Sub-ticks
          for (let sub = 1; sub < 4; sub++) {
            const st = t + (step * sub) / 4;
            if (st > vEnd) break;
            const sx = ((st - vStart) / Math.max(1e-6, viewSpan)) * rW;
            rCtx.strokeStyle = 'rgba(255,255,255,0.12)';
            rCtx.beginPath();
            rCtx.moveTo(sx, rH - 5);
            rCtx.lineTo(sx, rH);
            rCtx.stroke();
          }
        }

        if (dur > 0) {
          const pX = ((playheadSecRef.current - vStart) / Math.max(1e-6, viewSpan)) * rW;
          if (pX >= 0 && pX <= rW) {
            rCtx.fillStyle = phaseRef.current === 'recording' ? '#ef4444' : '#f4f3ef';
            rCtx.beginPath();
            rCtx.moveTo(pX - 5, 0);
            rCtx.lineTo(pX + 5, 0);
            rCtx.lineTo(pX, 8);
            rCtx.closePath();
            rCtx.fill();
          }
        }
        rCtx.restore();
      }
    }

    // 2) Main Pro Tools Dark Waveform Canvas
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(4, window.devicePixelRatio || 1);
    const cssW = Math.max(160, canvas.clientWidth || 240);
    const cssH = Math.max(48, canvas.clientHeight || 72);
    if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.fillStyle = '#09090b';
    ctx.fillRect(0, 0, cssW, cssH);

    // Subtle Pro Tools track gridlines & zero-crossing centerline
    ctx.strokeStyle = 'rgba(255,255,255,0.06)';
    ctx.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      const y = (cssH * i) / 4;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(cssW, y);
      ctx.stroke();
    }

    // Pro Tools Grid-mode vertical snap lines
    if (ptEditModeRef.current === 'grid' && dur > 0 && gridStepSecRef.current > 0) {
      const gStep = gridStepSecRef.current;
      const gFirst = Math.ceil(vStart / gStep) * gStep;
      const pxStep = (gStep / Math.max(1e-6, viewSpan)) * cssW;
      if (pxStep >= 6) {
        ctx.strokeStyle = 'rgba(96, 165, 250, 0.14)';
        for (let gt = gFirst; gt <= vEnd; gt += gStep) {
          const gx = ((gt - vStart) / Math.max(1e-6, viewSpan)) * cssW;
          ctx.beginPath();
          ctx.moveTo(gx, 0);
          ctx.lineTo(gx, cssH);
          ctx.stroke();
        }
      }
    }

    const midY = cssH / 2;
    ctx.strokeStyle = 'rgba(255,255,255,0.16)';
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(cssW, midY);
    ctx.stroke();

    if (dur > 0 && layout.spans.length > 0) {
      const secToX = (s: number) => ((s - vStart) / Math.max(1e-6, viewSpan)) * cssW;
      const vZoom = Math.max(0.4, Math.min(4, verticalGainZoomRef.current));

      // Render each clip inside the zoomed window
      for (const span of layout.spans) {
        if (span.endSec < vStart || span.startSec > vEnd) continue;
        const cX0 = Math.max(0, secToX(span.startSec));
        const cX1 = Math.min(cssW, secToX(span.endSec));
        const cW = Math.max(1, cX1 - cX0);
        const isSelClip = selectedClipIndexRef.current === span.clipIndex;
        const clipGain = span.clip.gain !== undefined && Number.isFinite(span.clip.gain) ? span.clip.gain : 1;

        // Clip region plate + Pro Tools style header bar in fullscreen
        ctx.fillStyle = isSelClip ? 'rgba(59, 130, 246, 0.15)' : 'rgba(255, 255, 255, 0.03)';
        ctx.fillRect(cX0, 0, cW, cssH);

        if (isFullscreenRef.current && cW >= 36) {
          ctx.fillStyle = isSelClip ? 'rgba(96, 165, 250, 0.25)' : 'rgba(39, 39, 42, 0.85)';
          ctx.fillRect(cX0, 0, cW, 14);
          ctx.fillStyle = isSelClip ? '#e4e4e7' : '#a1a1aa';
          ctx.font = '10px ui-sans-serif, system-ui, sans-serif';
          ctx.textBaseline = 'top';
          const clipLabel = `Clip ${span.clipIndex + 1}${Math.abs(clipGain - 1) > 0.02 ? ` (${(20 * Math.log10(Math.max(0.01, clipGain))).toFixed(1)}dB)` : ''}`;
          ctx.fillText(clipLabel, cX0 + 8, 2, Math.max(10, cW - 16));
        }

        // Clip border lines
        ctx.strokeStyle = isSelClip ? 'rgba(147, 197, 253, 0.65)' : 'rgba(113, 113, 122, 0.35)';
        ctx.lineWidth = 1;
        ctx.strokeRect(cX0 + 0.5, 0.5, Math.max(1, cW - 1), cssH - 1);

        // Continuous smooth Pro Tools DAW clip waveform (no vertical comb gaps)
        const visStartSec = Math.max(span.startSec, vStart);
        const visEndSec = Math.min(span.endSec, vEnd);
        const localStartSample = Math.max(0, Math.floor((visStartSec - span.startSec) * sr));
        const clipLen = span.clip.channels[0]?.length || 0;
        const localEndSample = Math.min(clipLen, Math.ceil((visEndSec - span.startSec) * sr));
        const visX0 = secToX(visStartSec);
        const visX1 = secToX(visEndSec);
        const spanW = Math.max(2, visX1 - visX0);
        const cols = Math.max(4, Math.min(2400, Math.round(spanW)));

        if (clipLen > 0 && localEndSample > localStartSample) {
          const ch0 = span.clip.channels[0];
          const ch1 = span.clip.channels[1] || null;
          const wfTopPad = isFullscreenRef.current ? 16 : 6;
          const halfH = Math.max(4, (cssH - wfTopPad * 2) * 0.5);
          const samplesPerPx = (localEndSample - localStartSample) / Math.max(1, spanW);
          const inKeepMid = visStartSec >= trimStartSecRef.current - 0.001 && visEndSec <= trimEndSecRef.current + 0.001;
          const strokeCol = !inKeepMid ? '#52525b' : isSelClip ? '#dbeafe' : '#93c5fd';
          const fillCol = !inKeepMid ? 'rgba(63,63,70,0.45)' : isSelClip ? 'rgba(191,219,254,0.42)' : 'rgba(147,197,253,0.36)';

          if (samplesPerPx < 4.5) {
            ctx.beginPath();
            for (let b = 0; b <= cols; b++) {
              const px = visX0 + (b / cols) * spanW;
              const sF = localStartSample + (b / cols) * (localEndSample - localStartSample);
              const s0 = Math.max(0, Math.min(clipLen - 1, Math.floor(sF)));
              const s1 = Math.max(0, Math.min(clipLen - 1, s0 + 1));
              const frac = sF - s0;
              const v0 = ch1 ? 0.5 * (ch0[s0] + ch1[s0]) : ch0[s0];
              const v1 = ch1 ? 0.5 * (ch0[s1] + ch1[s1]) : ch0[s1];
              const localSec = (sF / sr);
              let amp = (v0 * (1 - frac) + v1 * frac) * clipGain * vZoom;
              if (span.clip.fadeInSec > 0 && localSec < span.clip.fadeInSec) {
                amp *= equalPowerGain(localSec / span.clip.fadeInSec, 'in');
              }
              const rem = span.rawDurSec - localSec;
              if (span.clip.fadeOutSec > 0 && rem < span.clip.fadeOutSec) {
                amp *= equalPowerGain(Math.max(0, rem) / span.clip.fadeOutSec, 'in');
              }
              const y = midY - Math.max(-1, Math.min(1, amp)) * halfH;
              if (b === 0) ctx.moveTo(px, y);
              else ctx.lineTo(px, y);
            }
            ctx.strokeStyle = strokeCol;
            ctx.lineWidth = 1.5;
            ctx.stroke();
          } else {
            const topPts: Array<[number, number, boolean]> = [];
            const botPts: Array<[number, number]> = [];
            for (let b = 0; b <= cols; b++) {
              const px = visX0 + (b / cols) * spanW;
              const s0 = Math.max(0, Math.min(clipLen - 1, Math.floor(localStartSample + (b / cols) * (localEndSample - localStartSample))));
              const s1 = Math.max(s0 + 1, Math.min(clipLen, Math.ceil(localStartSample + ((b + 1) / cols) * (localEndSample - localStartSample))));
              const stride = Math.max(1, Math.floor((s1 - s0) / 32));
              let mn = 1;
              let mx = -1;
              for (let s = s0; s < s1; s += stride) {
                const raw = ch1 ? 0.5 * (ch0[s] + ch1[s]) : ch0[s];
                if (raw < mn) mn = raw;
                if (raw > mx) mx = raw;
              }
              if (mn > mx) {
                mn = 0;
                mx = 0;
              }
              const tSec = visStartSec + (b / cols) * (visEndSec - visStartSec);
              const localSec = tSec - span.startSec;
              let gainEnv = clipGain * vZoom;
              if (span.clip.fadeInSec > 0 && localSec < span.clip.fadeInSec) {
                gainEnv *= equalPowerGain(localSec / span.clip.fadeInSec, 'in');
              }
              const rem = span.rawDurSec - localSec;
              if (span.clip.fadeOutSec > 0 && rem < span.clip.fadeOutSec) {
                gainEnv *= equalPowerGain(Math.max(0, rem) / span.clip.fadeOutSec, 'in');
              }
              const yTop = midY - Math.max(-1, Math.min(1, mx * gainEnv)) * halfH;
              const yBot = midY - Math.max(-1, Math.min(1, mn * gainEnv)) * halfH;
              const inKeep = tSec >= trimStartSecRef.current - 0.001 && tSec <= trimEndSecRef.current + 0.001;
              topPts.push([px, yTop, inKeep]);
              botPts.push([px, yBot]);
            }
            ctx.beginPath();
            for (let b = 0; b < topPts.length; b++) {
              if (b === 0) ctx.moveTo(topPts[b][0], topPts[b][1]);
              else ctx.lineTo(topPts[b][0], topPts[b][1]);
            }
            for (let b = botPts.length - 1; b >= 0; b--) {
              ctx.lineTo(botPts[b][0], botPts[b][1]);
            }
            ctx.closePath();
            ctx.fillStyle = fillCol;
            ctx.fill();

            ctx.beginPath();
            for (let b = 0; b < topPts.length; b++) {
              if (b === 0) ctx.moveTo(topPts[b][0], topPts[b][1]);
              else ctx.lineTo(topPts[b][0], topPts[b][1]);
            }
            ctx.strokeStyle = strokeCol;
            ctx.lineWidth = 1;
            ctx.stroke();

            ctx.beginPath();
            for (let b = 0; b < botPts.length; b++) {
              if (b === 0) ctx.moveTo(botPts[b][0], botPts[b][1]);
              else ctx.lineTo(botPts[b][0], botPts[b][1]);
            }
            ctx.stroke();
          }
        }

        // Pro Tools diagonal Fade-In shading & corner curve
        if (span.clip.fadeInSec > 0.002) {
          const fStart = secToX(span.startSec);
          const fEnd = secToX(Math.min(span.endSec, span.startSec + span.clip.fadeInSec));
          if (fEnd > 0 && fStart < cssW) {
            ctx.fillStyle = 'rgba(0,0,0,0.42)';
            ctx.beginPath();
            ctx.moveTo(fStart, 0);
            ctx.lineTo(fEnd, 0);
            ctx.lineTo(fStart, cssH);
            ctx.closePath();
            ctx.fill();

            ctx.strokeStyle = '#fbbf24';
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.moveTo(fStart, cssH);
            ctx.quadraticCurveTo(fStart + (fEnd - fStart) * 0.35, cssH * 0.28, fEnd, 1);
            ctx.stroke();
          }
        }

        // Pro Tools diagonal Fade-Out shading & corner curve
        if (span.clip.fadeOutSec > 0.002) {
          const fStart = secToX(Math.max(span.startSec, span.endSec - span.clip.fadeOutSec));
          const fEnd = secToX(span.endSec);
          if (fEnd > 0 && fStart < cssW) {
            ctx.fillStyle = 'rgba(0,0,0,0.42)';
            ctx.beginPath();
            ctx.moveTo(fStart, 0);
            ctx.lineTo(fEnd, 0);
            ctx.lineTo(fEnd, cssH);
            ctx.closePath();
            ctx.fill();

            ctx.strokeStyle = '#fbbf24';
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.moveTo(fStart, 1);
            ctx.quadraticCurveTo(fStart + (fEnd - fStart) * 0.65, cssH * 0.28, fEnd, cssH);
            ctx.stroke();
          }
        }

        // Pro Tools top-left & top-right corner Fade handle squares
        if (phaseRef.current !== 'recording' && cW >= 18) {
          const tlX = secToX(span.startSec + span.clip.fadeInSec);
          const trX = secToX(span.endSec - span.clip.fadeOutSec);
          ctx.fillStyle = '#e4e4e7';
          if (tlX >= -6 && tlX <= cssW + 6) ctx.fillRect(Math.max(0, tlX - 3), 0, 6, 6);
          if (trX >= -6 && trX <= cssW + 6) ctx.fillRect(Math.min(cssW - 6, trX - 3), 0, 6, 6);
        }
      }

      // Cut boundaries & Crossfade X overlays
      for (const b of layout.boundaries) {
        if (b.crossfadeInSec > 0) {
          const x0 = secToX(b.xfadeStartSec);
          const x1 = secToX(b.xfadeEndSec);
          const xC = secToX(b.cutSec);
          if (x1 >= -2 && x0 <= cssW + 2) {
            ctx.fillStyle = 'rgba(251, 191, 36, 0.14)';
            ctx.fillRect(x0, 0, Math.max(2, x1 - x0), cssH);

            ctx.strokeStyle = '#fbbf24';
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            ctx.moveTo(x0, 2);
            ctx.quadraticCurveTo((x0 + x1) * 0.5, cssH * 0.35, x1, cssH - 2);
            ctx.stroke();

            ctx.strokeStyle = '#60a5fa';
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            ctx.moveTo(x0, cssH - 2);
            ctx.quadraticCurveTo((x0 + x1) * 0.5, cssH * 0.35, x1, 2);
            ctx.stroke();

            ctx.fillStyle = '#fbbf24';
            ctx.fillRect(x0 - 2.5, cssH - 7, 5, 7);
            ctx.fillRect(x1 - 2.5, cssH - 7, 5, 7);
            ctx.fillRect(xC - 3, midY - 3, 6, 6);
          }
        } else {
          const cutX = secToX(b.cutSec);
          if (cutX >= -2 && cutX <= cssW + 2) {
            ctx.strokeStyle = '#f59e0b';
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            ctx.moveTo(cutX, 0);
            ctx.lineTo(cutX, cssH);
            ctx.stroke();
          }
        }
      }

      // Pro Tools Blue Range Selection Overlay
      if (selStartSecRef.current !== null && selEndSecRef.current !== null && selEndSecRef.current - selStartSecRef.current > 0.004) {
        const sX0 = Math.max(0, secToX(selStartSecRef.current));
        const sX1 = Math.min(cssW, secToX(selEndSecRef.current));
        if (sX1 > sX0) {
          ctx.fillStyle = 'rgba(96, 165, 250, 0.24)';
          ctx.fillRect(sX0, 0, sX1 - sX0, cssH);
          ctx.strokeStyle = '#93c5fd';
          ctx.lineWidth = 1.25;
          ctx.beginPath();
          ctx.moveTo(sX0, 0);
          ctx.lineTo(sX0, cssH);
          ctx.moveTo(sX1, 0);
          ctx.lineTo(sX1, cssH);
          ctx.stroke();
        }
      }

      // Zoomer marquee box
      if (marqueeRectRef.current) {
        const m0 = Math.min(marqueeRectRef.current.startSec, marqueeRectRef.current.currentSec);
        const m1 = Math.max(marqueeRectRef.current.startSec, marqueeRectRef.current.currentSec);
        const mx0 = Math.max(0, secToX(m0));
        const mx1 = Math.min(cssW, secToX(m1));
        if (mx1 - mx0 > 2) {
          ctx.fillStyle = 'rgba(244, 243, 239, 0.14)';
          ctx.fillRect(mx0, 2, mx1 - mx0, cssH - 4);
          ctx.strokeStyle = '#f4f3ef';
          ctx.lineWidth = 1;
          ctx.strokeRect(mx0, 2, mx1 - mx0, cssH - 4);
        }
      }

      // Dim trimmed-out regions outside [trimStartSec, trimEndSec]
      const tStartX = secToX(trimStartSecRef.current);
      const tEndX = secToX(trimEndSecRef.current || dur);
      if (tStartX > 0.5) {
        ctx.fillStyle = 'rgba(0,0,0,0.56)';
        ctx.fillRect(0, 0, Math.min(cssW, tStartX), cssH);
      }
      if (tEndX < cssW - 0.5) {
        const rx = Math.max(0, tEndX);
        ctx.fillStyle = 'rgba(0,0,0,0.56)';
        ctx.fillRect(rx, 0, cssW - rx, cssH);
      }

      // Playhead cursor
      const playX = secToX(playheadSecRef.current);
      if (playX >= -2 && playX <= cssW + 2) {
        ctx.strokeStyle = phaseRef.current === 'recording' ? '#ef4444' : '#f4f3ef';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(Math.max(0, Math.min(cssW - 1, playX)), 0);
        ctx.lineTo(Math.max(0, Math.min(cssW - 1, playX)), cssH);
        ctx.stroke();
      }

      // Record punch-in dashed marker
      if (phaseRef.current === 'paused') {
        const insSec = insertSampleRef.current / sr;
        const insX = secToX(insSec);
        if (Math.abs(insX - playX) > 2 && insX >= -2 && insX <= cssW + 2) {
          ctx.strokeStyle = 'rgba(239,68,68,0.85)';
          ctx.setLineDash([3, 2]);
          ctx.lineWidth = 1.25;
          ctx.beginPath();
          ctx.moveTo(insX, 0);
          ctx.lineTo(insX, cssH);
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }
    }

    ctx.restore();
  }, []);

  useEffect(() => {
    drawRulerAndWaveform();
  }, [
    durationSec,
    playheadSec,
    trimStartSec,
    trimEndSec,
    selStartSec,
    selEndSec,
    zoom,
    verticalGainZoom,
    viewStartSec,
    selectedClipIndex,
    phase,
    isPlaying,
    isFullscreen,
    ptEditMode,
    gridStepSec,
    undoCount,
    redoCount,
    timelineTick,
    drawRulerAndWaveform,
  ]);

  const flushLiveCaptureQueueToClips = useCallback(
    (applyTailDeclick = false) => {
      const sr = sampleRateRef.current || 48000;
      const maxSamples = sr * MAX_RECORDING_SECONDS;
      const queue = liveTakeChunksRef.current;
      if (!queue.length && !applyTailDeclick) return;

      if (queue.length > 0) {
        const coalesced = coalesceRecordedChunks(
          liveTakeBaseChannelsRef.current,
          queue,
          lastTakeStartSampleRef.current + (liveTakeSamplesCapturedRef.current - queue.reduce((a, q) => a + (q[0]?.length || 0), 0)),
          maxSamples
        );
        liveTakeBaseChannelsRef.current = coalesced.channels;
        liveTakeChunksRef.current = [];
        activeTakeChannelsRef.current = coalesced.channels;
        activeTakeSamplesRef.current = coalesced.totalSamples;
        insertSampleRef.current = coalesced.nextInsertSample;
      }

      const chans = activeTakeChannelsRef.current;
      if (applyTailDeclick && chans.length > 0 && chans[0]?.length > 0) {
        const tailEnd = Math.min(chans[0].length, insertSampleRef.current);
        const fadeLen = Math.min(Math.round(sr * 0.006), Math.max(0, tailEnd - lastTakeStartSampleRef.current));
        if (fadeLen > 2) {
          for (let ch = 0; ch < chans.length; ch++) {
            const arr = chans[ch];
            if (!arr) continue;
            for (let i = 0; i < fadeLen; i++) {
              const idx = tailEnd - fadeLen + i;
              if (idx >= 0 && idx < arr.length) {
                arr[idx] *= 0.5 * (1 + Math.cos((Math.PI * i) / (fadeLen - 1)));
              }
            }
          }
        }
      }

      if (chans.length > 0 && activeTakeSamplesRef.current > 0) {
        const existingId = clipsRef.current[0]?.id || `clip_${Date.now().toString(36)}`;
        clipsRef.current = [
          {
            id: existingId,
            channels: chans,
            sampleRate: sr,
            fadeInSec: 0,
            fadeOutSec: 0,
            crossfadeInSec: 0,
            crossfadeOffsetSec: 0,
            gain: 1,
          },
        ];
      }
    },
    []
  );

  const stopRecordingTemporarily = useCallback(async () => {
    if (stopPromiseRef.current) {
      await stopPromiseRef.current;
      return;
    }
    if (phaseRef.current !== 'recording') return;

    const runStop = async () => {
      if (rafRef.current !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      disconnectCaptureNodes();
      flushLiveCaptureQueueToClips(true);

      // Stop backup MediaRecorder cleanly & recover PCM if WebAudio node received silence on Android/DeX HAL or screen stream
      const mr = recMediaRecorderRef.current;
      const hadSilentWebAudio =
        (recPeakSampleRef.current < 5e-4 || recActiveFrameCountRef.current <= 2) &&
        recEncodedChunksRef.current.length > 0;
      if (mr && mr.state !== 'inactive') {
        try {
          if (typeof mr.requestData === 'function') {
            try {
              mr.requestData();
            } catch {}
          }
          if (hadSilentWebAudio) {
            const capturedInsertStart = lastTakeStartSampleRef.current;
            const mrMimeType = mr.mimeType || 'audio/webm';
            await new Promise<void>((resolve) => {
              let settled = false;
              const finish = () => {
                if (!settled) {
                  settled = true;
                  resolve();
                }
              };
              const safetyTimer = setTimeout(finish, 2500);
              mr.onstop = async () => {
                try {
                  const blob = new Blob(recEncodedChunksRef.current, { type: mrMimeType });
                  recEncodedChunksRef.current = [];
                  if (blob.size > 128 && recCtxRef.current && recCtxRef.current.state !== 'closed') {
                    const decoded = await recCtxRef.current.decodeAudioData(await blob.arrayBuffer());
                    const chCount = Math.max(1, Math.min(2, decoded.numberOfChannels || 1));
                    const chans: Float32Array[] = [];
                    let peakDec = 0;
                    for (let ch = 0; ch < chCount; ch++) {
                      const cd = new Float32Array(decoded.getChannelData(ch));
                      for (let k = 0; k < cd.length; k += 16) {
                        const a = Math.abs(cd[k]);
                        if (a > peakDec) peakDec = a;
                      }
                      chans.push(cd);
                    }
                    if (peakDec > 1e-5) {
                      const srDec = decoded.sampleRate || sampleRateRef.current || 48000;
                      sampleRateRef.current = srDec;
                      const dc = createCaptureDcFilterState();
                      sanitizeCaptureChunkInPlace(chans, dc, srDec, true, activeModeRef.current === 'screen');
                      const baseSnap = undoStackRef.current[undoStackRef.current.length - 1];
                      const baseRendered = baseSnap?.clips?.length ? renderTimelineToChannels(baseSnap.clips) : null;
                      const spliced = spliceAudioChunks(
                        baseRendered ? baseRendered.channels : [],
                        chans,
                        capturedInsertStart,
                        srDec * MAX_RECORDING_SECONDS
                      );
                      clipsRef.current = [
                        {
                          id: `clip_${Date.now().toString(36)}`,
                          channels: spliced.channels,
                          sampleRate: srDec,
                          fadeInSec: 0,
                          fadeOutSec: 0,
                          crossfadeInSec: 0,
                          crossfadeOffsetSec: 0,
                          gain: 1,
                        },
                      ];
                      insertSampleRef.current = spliced.nextInsertSample;
                      syncLayoutToUi({ resetTrimToEnd: true, clampPlayhead: true });
                      drawRulerAndWaveform();
                    }
                  }
                } catch {}
                clearTimeout(safetyTimer);
                finish();
              };
              try {
                mr.stop();
              } catch {
                clearTimeout(safetyTimer);
                finish();
              }
            });
          } else {
            mr.stop();
          }
        } catch {}
      }
      recMediaRecorderRef.current = null;

      if (micStreamRef.current) {
        micStreamRef.current.getTracks().forEach((t) => {
          try {
            t.stop();
          } catch {}
        });
        micStreamRef.current = null;
      }
      phaseRef.current = clipsRef.current.length > 0 ? 'paused' : 'idle';
      setPhase(phaseRef.current);
      setMeterLevel(0);

      const sr = sampleRateRef.current || 48000;
      const layout = getTimelineLayout(clipsRef.current);
      const totalDur = layout.totalDurationSec;
      const resumePlaySec = Math.max(0, Math.min(totalDur, lastTakeStartSampleRef.current / sr));
      setDurationSec(totalDur);
      playheadSecRef.current = resumePlaySec;
      setPlayheadSec(resumePlaySec);
      if (trimEndSecRef.current <= 0 || trimEndSecRef.current > totalDur) {
        trimEndSecRef.current = totalDur;
        setTrimEndSec(totalDur);
      }
      if (selectedClipIndexRef.current === null && clipsRef.current.length > 0) {
        selectedClipIndexRef.current = 0;
        setSelectedClipIndex(0);
      }
      setTimelineTick((t) => t + 1);
      drawRulerAndWaveform();
    };

    const p = runStop().finally(() => {
      stopPromiseRef.current = null;
    });
    stopPromiseRef.current = p;
    await p;
  }, [disconnectCaptureNodes, drawRulerAndWaveform, flushLiveCaptureQueueToClips, syncLayoutToUi]);

  const startRecording = useCallback(async () => {
    if (phaseRef.current === 'recording') return;
    setStatusNote(null);
    setContextMenu(null);
    stopPlayback();

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) {
      setStatusNote('Web Audio engine unavailable in this browser.');
      return;
    }

    const useScreen = screenArmedRef.current;

    // Acquire Screen/System Audio IMMEDIATELY before any async work or AudioContext resume await
    // so Android Samsung DeX / Brave Beta / Chromium preserves transient user activation!
    let preAcquiredScreenCap: Awaited<ReturnType<typeof acquirePermissiveScreenAudioStream>> | null = null;
    if (useScreen) {
      const existingTracks = screenStreamRef.current?.getAudioTracks() || [];
      const liveExisting = existingTracks.some((t) => t.readyState === 'live');
      if (!liveExisting) {
        preAcquiredScreenCap = await acquirePermissiveScreenAudioStream(recCtxRef.current);
      }
    }

    // Unlock/create interactive capture AudioContext cleanly matching screen source sample rate when empty
    const screenTrackSr = preAcquiredScreenCap?.stream?.getAudioTracks?.()?.[0]?.getSettings?.()?.sampleRate;
    const desiredSr =
      useScreen && clipsRef.current.length === 0 && typeof screenTrackSr === 'number' && screenTrackSr >= 22050
        ? screenTrackSr
        : undefined;
    if (
      recCtxRef.current &&
      recCtxRef.current.state !== 'closed' &&
      desiredSr &&
      clipsRef.current.length === 0 &&
      recCtxRef.current.sampleRate !== desiredSr
    ) {
      try {
        await recCtxRef.current.close().catch(() => {});
      } catch {}
      recCtxRef.current = null;
    }
    if (!recCtxRef.current || recCtxRef.current.state === 'closed') {
      try {
        recCtxRef.current = new AudioCtx(
          desiredSr ? { latencyHint: 'interactive', sampleRate: desiredSr } : { latencyHint: 'interactive' }
        );
      } catch {
        try {
          recCtxRef.current = new AudioCtx({ latencyHint: 'interactive' });
        } catch {
          recCtxRef.current = new AudioCtx();
        }
      }
    }
    if (recCtxRef.current.state === 'suspended') {
      await recCtxRef.current.resume().catch(() => {});
    }

    const srPre = sampleRateRef.current || recCtxRef.current.sampleRate || 48000;
    const maxSamplesPre = srPre * MAX_RECORDING_SECONDS;
    if (insertSampleRef.current >= maxSamplesPre) {
      setStatusNote('Maximum 10:00 recording length reached.');
      return;
    }

    try {
      let stream: MediaStream;
      if (useScreen) {
        if (preAcquiredScreenCap) {
          stream = preAcquiredScreenCap.stream;
          if (preAcquiredScreenCap.releaseVideoSink) {
            releaseScreenVideoSinkRef.current?.();
            releaseScreenVideoSinkRef.current = preAcquiredScreenCap.releaseVideoSink;
          }
          if (preAcquiredScreenCap.env?.label) setDetectedEnvLabel(preAcquiredScreenCap.env.label);
          if (preAcquiredScreenCap.sourceLabel) {
            setStatusNote(preAcquiredScreenCap.sourceLabel);
          }
          if (preAcquiredScreenCap.isFallbackCarrier) {
            // Do NOT pretend silent bus is recording if no screen/tab/app audio was shared on DeX
            preAcquiredScreenCap.releaseVideoSink?.();
            releaseScreenVideoSinkRef.current = null;
            stream.getTracks().forEach((t) => {
              try {
                t.stop();
              } catch {}
            });
            phaseRef.current = clipsRef.current.length > 0 ? 'paused' : 'idle';
            setPhase(phaseRef.current);
            return;
          }
          stream.getAudioTracks().forEach((at) => {
            at.onended = () => {
              if (phaseRef.current === 'recording' && activeModeRef.current === 'screen') {
                void stopRecordingTemporarily();
              }
            };
          });
          screenStreamRef.current = stream;
        } else if (screenStreamRef.current) {
          stream = screenStreamRef.current;
        } else {
          return;
        }
        setActiveCaptureMode('screen');
        activeModeRef.current = 'screen';
      } else {
        const cap = await acquirePermissiveMicStream(selectedInputDeviceIdRef.current || undefined);
        stream = cap.stream;
        if (cap.env?.label) setDetectedEnvLabel(cap.env.label);
        if (cap.sourceLabel) {
          setStatusNote(cap.sourceLabel);
        }
        micStreamRef.current = stream;
        setActiveCaptureMode('mic');
        activeModeRef.current = 'mic';
        listAudioInputDevices()
          .then(({ devices, env }) => {
            setAvailableInputs(devices);
            setDetectedEnvLabel(env.label);
          })
          .catch(() => {});
      }

      const ctx = recCtxRef.current;
      if (ctx && ctx.state === 'suspended') {
        await ctx.resume().catch(() => {});
      }

      if (clipsRef.current.length > 0) {
        pushUndoSnapshot();
        const rendered = renderTimelineToChannels(clipsRef.current);
        activeTakeChannelsRef.current = rendered.channels.map((ch) => new Float32Array(ch));
        liveTakeBaseChannelsRef.current = activeTakeChannelsRef.current;
        activeTakeSamplesRef.current = rendered.totalSamples;
        sampleRateRef.current = rendered.sampleRate || ctx.sampleRate || 48000;
      } else {
        sampleRateRef.current = ctx.sampleRate || 48000;
        activeTakeChannelsRef.current = [];
        liveTakeBaseChannelsRef.current = [];
        activeTakeSamplesRef.current = 0;
      }

      liveTakeChunksRef.current = [];
      liveTakeSamplesCapturedRef.current = 0;
      recDcStateRef.current = createCaptureDcFilterState();

      const activeSr = sampleRateRef.current || 48000;
      const activeMaxSamples = activeSr * MAX_RECORDING_SECONDS;
      const audioTracks = stream.getAudioTracks();
      const hasVideo = stream.getVideoTracks().length > 0;
      const audioOnlyStream = hasVideo && audioTracks.length > 0 ? new MediaStream(audioTracks) : stream;
      const reportedCh = audioTracks[0]?.getSettings?.().channelCount;
      // Preserve stereo for Screen/System audio even when Chromium omits channelCount in getSettings()
      const trackChannels = useScreen
        ? Math.min(2, Math.max(2, reportedCh || 2))
        : Math.min(2, Math.max(1, reportedCh || 1));

      disconnectCaptureNodes();
      const source = ctx.createMediaStreamSource(audioOnlyStream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      const zeroGain = ctx.createGain();
      zeroGain.gain.value = 0;

      // Start high-bitrate parallel MediaRecorder backup if supported (Android/DeX HAL fallback safety)
      recEncodedChunksRef.current = [];
      recZeroFrameCountRef.current = 0;
      recActiveFrameCountRef.current = 0;
      recPeakSampleRef.current = 0;
      recStartedAtMsRef.current = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (typeof MediaRecorder !== 'undefined' && audioOnlyStream.getAudioTracks().length > 0) {
        try {
          const mrMime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((m) =>
            MediaRecorder.isTypeSupported(m)
          );
          const mrOpts: MediaRecorderOptions = mrMime
            ? { mimeType: mrMime, audioBitsPerSecond: 510000 }
            : { audioBitsPerSecond: 510000 };
          const mr = new MediaRecorder(audioOnlyStream, mrOpts);
          mr.ondataavailable = (ev) => {
            if (ev.data && ev.data.size > 0) recEncodedChunksRef.current.push(ev.data);
          };
          mr.start(250);
          recMediaRecorderRef.current = mr;
        } catch {}
      }

      lastTakeStartSampleRef.current = insertSampleRef.current;
      const prevDurAtStart = activeTakeSamplesRef.current / activeSr;
      const prevDurWasAtEnd =
        activeTakeSamplesRef.current === 0 || Math.abs(trimEndSecRef.current - prevDurAtStart) < 0.08;

      let latestPeak = 0;
      let isFirstChunk = true;

      const enqueueCapturedBlock = (incoming: Float32Array[]) => {
        if (phaseRef.current !== 'recording') return;
        const blockLen = incoming[0]?.length || 0;
        if (blockLen <= 0) return;

        // Screen/system digital capture passes through untouched; mic takes get 1st-order DC block + soft-knee peak guard
        sanitizeCaptureChunkInPlace(
          incoming,
          recDcStateRef.current,
          activeSr,
          isFirstChunk,
          activeModeRef.current === 'screen'
        );
        isFirstChunk = false;

        let p = 0;
        for (let ch = 0; ch < incoming.length; ch++) {
          const arr = incoming[ch];
          for (let i = 0; i < arr.length; i += 4) {
            const av = Math.abs(arr[i]);
            if (av > p) p = av;
          }
        }
        if (p > recPeakSampleRef.current) recPeakSampleRef.current = p;
        if (p > 1e-4) recActiveFrameCountRef.current++;
        if (p < 1e-6) recZeroFrameCountRef.current++;
        latestPeak = Math.min(1, p);

        liveTakeChunksRef.current.push(incoming);
        liveTakeSamplesCapturedRef.current += blockLen;

        const nextInsert = lastTakeStartSampleRef.current + liveTakeSamplesCapturedRef.current;
        insertSampleRef.current = Math.min(activeMaxSamples, nextInsert);
        playheadSecRef.current = insertSampleRef.current / activeSr;
        if (prevDurWasAtEnd) {
          trimEndSecRef.current = Math.max(trimEndSecRef.current, insertSampleRef.current / activeSr);
        }

        if (nextInsert >= activeMaxSamples) {
          void stopRecordingTemporarily();
        }
      };

      // Prefer off-main-thread AudioWorkletNode for zero-dropout glitch-free capture; fallback to ScriptProcessorNode(4096)
      let usedWorklet = false;
      if (typeof AudioWorkletNode !== 'undefined' && ctx.audioWorklet && typeof Blob !== 'undefined') {
        try {
          const workletCode = `
            class SwCaptureProcessor extends AudioWorkletProcessor {
              constructor() {
                super();
                this._bufL = new Float32Array(2048);
                this._bufR = new Float32Array(2048);
                this._hasR = false;
                this._idx = 0;
              }
              process(inputs) {
                const inp = inputs[0];
                if (!inp || !inp.length || !inp[0]) return true;
                const ch0 = inp[0];
                const ch1 = inp.length > 1 ? inp[1] : null;
                if (ch1) this._hasR = true;
                const n = ch0.length;
                for (let i = 0; i < n; i++) {
                  this._bufL[this._idx] = ch0[i];
                  if (ch1) this._bufR[this._idx] = ch1[i];
                  this._idx++;
                  if (this._idx >= 2048) {
                    const outL = this._bufL.slice();
                    if (this._hasR) {
                      const outR = this._bufR.slice();
                      this.port.postMessage([outL, outR], [outL.buffer, outR.buffer]);
                    } else {
                      this.port.postMessage([outL], [outL.buffer]);
                    }
                    this._idx = 0;
                    this._hasR = false;
                  }
                }
                return true;
              }
            }
            registerProcessor('sw-capture-processor', SwCaptureProcessor);
          `;
          const blob = new Blob([workletCode], { type: 'application/javascript' });
          const url = URL.createObjectURL(blob);
          recWorkletBlobUrlRef.current = url;
          await ctx.audioWorklet.addModule(url);
          const wNode = new AudioWorkletNode(ctx, 'sw-capture-processor', {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            channelCount: trackChannels,
            channelCountMode: 'max',
          });
          wNode.port.onmessage = (ev: MessageEvent) => {
            const chans = ev.data as Float32Array[];
            if (Array.isArray(chans) && chans.length > 0) {
              enqueueCapturedBlock(chans);
            }
          };
          source.connect(analyser);
          source.connect(wNode);
          wNode.connect(zeroGain);
          zeroGain.connect(ctx.destination);
          recWorkletNodeRef.current = wNode;
          usedWorklet = true;
        } catch {
          if (recWorkletBlobUrlRef.current) {
            try {
              URL.revokeObjectURL(recWorkletBlobUrlRef.current);
            } catch {}
            recWorkletBlobUrlRef.current = null;
          }
        }
      }

      if (!usedWorklet) {
        let processor: ScriptProcessorNode;
        try {
          processor = ctx.createScriptProcessor(4096, trackChannels, trackChannels);
        } catch {
          processor = ctx.createScriptProcessor(4096, 1, 1);
        }
        processor.onaudioprocess = (ev: AudioProcessingEvent) => {
          if (phaseRef.current !== 'recording') return;
          const inBuf = ev.inputBuffer;
          const chCount = Math.max(1, Math.min(2, inBuf.numberOfChannels || 1));
          const incoming: Float32Array[] = [];
          for (let ch = 0; ch < chCount; ch++) {
            incoming.push(new Float32Array(inBuf.getChannelData(ch)));
          }
          enqueueCapturedBlock(incoming);
        };
        source.connect(analyser);
        source.connect(processor);
        processor.connect(zeroGain);
        zeroGain.connect(ctx.destination);
        recProcessorRef.current = processor;
      }

      recSourceRef.current = source;
      recAnalyserRef.current = analyser;
      recSilenceGainRef.current = zeroGain;
      const analyserTime = new Uint8Array(analyser.fftSize);

      phaseRef.current = 'recording';
      setPhase('recording');

      let lastFlushMs = 0;
      const uiTick = () => {
        if (phaseRef.current !== 'recording') return;
        const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
        if (nowMs - lastFlushMs >= 140 && liveTakeChunksRef.current.length > 0) {
          flushLiveCaptureQueueToClips(false);
          lastFlushMs = nowMs;
        }
        const srCur = sampleRateRef.current || 48000;
        const sampleDur = Math.max(activeTakeSamplesRef.current, insertSampleRef.current) / srCur;
        const wallDur = Math.max(0, (nowMs - recStartedAtMsRef.current) / 1000);
        const curDur =
          sampleDur > 0.02 ? sampleDur : recEncodedChunksRef.current.length > 0 ? wallDur : sampleDur;

        let meterVal = latestPeak;
        if (recAnalyserRef.current) {
          recAnalyserRef.current.getByteTimeDomainData(analyserTime);
          let apk = 0;
          for (let i = 0; i < analyserTime.length; i += 4) {
            const dev = Math.abs(analyserTime[i] - 128) / 128;
            if (dev > apk) apk = dev;
          }
          if (apk > meterVal) meterVal = Math.min(1, apk * 1.35);
        }

        setDurationSec(curDur);
        setPlayheadSec(insertSampleRef.current / srCur || curDur);
        setMeterLevel(meterVal);
        if (prevDurWasAtEnd) {
          setTrimEndSec(curDur);
        }
        drawRulerAndWaveform();
        rafRef.current = requestAnimationFrame(uiTick);
      };
      rafRef.current = requestAnimationFrame(uiTick);
    } catch (err) {
      setStatusNote(err instanceof Error ? err.message : 'Ready to record.');
      phaseRef.current = clipsRef.current.length > 0 ? 'paused' : 'idle';
      setPhase(phaseRef.current);
    }
  }, [disconnectCaptureNodes, drawRulerAndWaveform, flushLiveCaptureQueueToClips, pushUndoSnapshot, stopPlayback, stopRecordingTemporarily]);

  const startPlayback = useCallback(async () => {
    if (phaseRef.current === 'recording') return;
    if (!clipsRef.current.length) return;

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      stopPlayback();
      const rendered = renderTimelineToChannels(clipsRef.current);
      if (rendered.totalSamples <= 0 || rendered.channels.length === 0) return;

      if (!playCtxRef.current || playCtxRef.current.state === 'closed') {
        playCtxRef.current = new AudioCtx();
      }
      const ctx = playCtxRef.current;
      if (ctx.state === 'suspended') await ctx.resume().catch(() => {});

      const sr = rendered.sampleRate || 48000;
      const totalSamples = rendered.totalSamples;
      const numCh = Math.max(1, Math.min(2, rendered.channels.length));
      const audioBuf = ctx.createBuffer(numCh, totalSamples, sr);
      for (let ch = 0; ch < numCh; ch++) {
        audioBuf.getChannelData(ch).set(rendered.channels[ch].subarray(0, totalSamples));
      }

      if (!playGainRef.current || !playLimiterRef.current) {
        playGainRef.current = ctx.createGain();
        playAnalyserRef.current = ctx.createAnalyser();
        playAnalyserRef.current.fftSize = 256;
        // Transparent true-peak safety guard (-0.2 dBFS hard knee) so source dynamics play back unaltered
        const limiter = ctx.createDynamicsCompressor();
        limiter.threshold.value = -0.2;
        limiter.knee.value = 0.0;
        limiter.ratio.value = 20.0;
        limiter.attack.value = 0.001;
        limiter.release.value = 0.05;
        playLimiterRef.current = limiter;
        playGainRef.current.connect(playAnalyserRef.current);
        playAnalyserRef.current.connect(limiter);
        limiter.connect(ctx.destination);
      }

      const targetVol = trackMutedRef.current ? 0 : Number.isFinite(volume) ? volume : 1;
      const nowCtx = ctx.currentTime;
      playGainRef.current.gain.cancelScheduledValues(nowCtx);
      playGainRef.current.gain.setValueAtTime(0.0001, nowCtx);
      playGainRef.current.gain.linearRampToValueAtTime(Math.max(0.0001, targetVol), nowCtx + 0.006);

      const dur = rendered.durationSeconds;
      const hasSelRange =
        selStartSecRef.current !== null &&
        selEndSecRef.current !== null &&
        selEndSecRef.current - selStartSecRef.current > 0.03;

      const tStart = hasSelRange
        ? Math.max(0, Math.min(dur, selStartSecRef.current!))
        : Math.max(0, Math.min(dur, trimStartSecRef.current));
      const tEnd = hasSelRange
        ? Math.max(tStart + 0.02, Math.min(dur, selEndSecRef.current!))
        : Math.max(tStart + 0.02, Math.min(dur, trimEndSecRef.current || dur));

      let startAt = playheadSecRef.current;
      if (hasSelRange) {
        if (!Number.isFinite(startAt) || startAt < tStart || startAt >= tEnd - 0.02) startAt = tStart;
      } else if (!Number.isFinite(startAt) || startAt < tStart || startAt >= tEnd - 0.02) {
        startAt = tStart;
      }

      const srcNode = ctx.createBufferSource();
      srcNode.buffer = audioBuf;
      srcNode.connect(playGainRef.current);
      const playDuration = Math.max(0.01, tEnd - startAt);

      playStartOffsetSecRef.current = startAt;
      playStartedAtCtxTimeRef.current = nowCtx;
      playStopBoundSecRef.current = tEnd;
      playSourceRef.current = srcNode;
      isPlayingRef.current = true;
      setIsPlaying(true);

      const timeDomain = playAnalyserRef.current ? new Uint8Array(playAnalyserRef.current.fftSize) : null;

      srcNode.onended = () => {
        if (playSourceRef.current !== srcNode) return;
        playSourceRef.current = null;
        isPlayingRef.current = false;
        setIsPlaying(false);
        setMeterLevel(0);
        const resetSec = hasSelRange ? tStart : Math.max(tStart, lastTakeStartSampleRef.current / sr);
        playheadSecRef.current = resetSec <= tEnd - 0.05 ? resetSec : tStart;
        setPlayheadSec(playheadSecRef.current);
      };

      srcNode.start(nowCtx, startAt, playDuration);

      const tickPlay = () => {
        if (!isPlayingRef.current || !playCtxRef.current) return;
        const elapsed = Math.max(0, playCtxRef.current.currentTime - playStartedAtCtxTimeRef.current);
        const pos = Math.min(playStopBoundSecRef.current, playStartOffsetSecRef.current + elapsed);
        playheadSecRef.current = pos;
        setPlayheadSec(pos);
        if (playAnalyserRef.current && timeDomain) {
          playAnalyserRef.current.getByteTimeDomainData(timeDomain);
          let pk = 0;
          for (let i = 0; i < timeDomain.length; i += 4) {
            const dev = Math.abs(timeDomain[i] - 128) / 128;
            if (dev > pk) pk = dev;
          }
          setMeterLevel(Math.min(1, pk * 1.4));
        }
        drawRulerAndWaveform();
        if (pos < playStopBoundSecRef.current) {
          rafRef.current = requestAnimationFrame(tickPlay);
        }
      };
      rafRef.current = requestAnimationFrame(tickPlay);
    } catch (err) {
      setStatusNote(err instanceof Error ? err.message : String(err));
      setIsPlaying(false);
    }
  }, [drawRulerAndWaveform, stopPlayback, volume]);

  const togglePlayback = useCallback(() => {
    if (isPlayingRef.current) {
      stopPlayback();
    } else {
      startPlayback();
    }
  }, [startPlayback, stopPlayback]);

  // Audition short grain under Scrubber tool
  const auditionScrubAt = useCallback(
    async (sec: number) => {
      if (phaseRef.current === 'recording' || !clipsRef.current.length || trackMutedRef.current) return;
      const rendered = renderTimelineToChannels(clipsRef.current);
      if (rendered.totalSamples <= 0 || !rendered.channels.length) return;
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      if (!playCtxRef.current || playCtxRef.current.state === 'closed') {
        playCtxRef.current = new AudioCtx();
      }
      const ctx = playCtxRef.current;
      if (ctx.state === 'suspended') await ctx.resume().catch(() => {});
      const sr = rendered.sampleRate || 48000;
      const startSample = Math.max(0, Math.min(rendered.totalSamples - 1, Math.floor(sec * sr)));
      const grainSamples = Math.min(rendered.totalSamples - startSample, Math.max(256, Math.round(sr * 0.065)));
      if (grainSamples <= 16) return;

      if (scrubSourceRef.current) {
        try {
          scrubSourceRef.current.stop();
          scrubSourceRef.current.disconnect();
        } catch {}
      }
      const numCh = Math.max(1, Math.min(2, rendered.channels.length));
      const buf = ctx.createBuffer(numCh, grainSamples, sr);
      for (let ch = 0; ch < numCh; ch++) {
        const dest = buf.getChannelData(ch);
        const src = rendered.channels[ch];
        for (let i = 0; i < grainSamples; i++) {
          const env = i < 96 ? i / 96 : i > grainSamples - 96 ? (grainSamples - i) / 96 : 1;
          dest[i] = src[startSample + i] * env;
        }
      }
      const gainNode = ctx.createGain();
      gainNode.gain.value = Number.isFinite(volume) ? volume * 0.85 : 0.85;
      gainNode.connect(ctx.destination);
      const node = ctx.createBufferSource();
      node.buffer = buf;
      node.connect(gainNode);
      scrubSourceRef.current = node;
      node.start(0);
    },
    [volume]
  );

  const handleDone = useCallback(async () => {
    if (isEncoding) return;
    if (phaseRef.current === 'recording') {
      await stopRecordingTemporarily();
    }
    stopPlayback();
    setContextMenu(null);

    if (!clipsRef.current.length) {
      setStatusNote('Record or edit audio first before saving.');
      return;
    }

    setIsEncoding(true);
    try {
      const rendered = renderTimelineToChannels(
        clipsRef.current,
        trimStartSecRef.current,
        trimEndSecRef.current
      );
      if (rendered.totalSamples <= 0 || !rendered.channels.length) {
        setIsEncoding(false);
        setStatusNote('No kept audio remaining to save.');
        return;
      }
      const encoded = encodeLosslessWav24(rendered.channels, rendered.sampleRate);
      const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, '');
      const baseStem = initialFileName
        ? initialFileName.replace(/\.[^.]+$/, '')
        : `Recording_${nextIndexNumber}_${stamp}`;
      const fileName = `${baseStem}.wav`;
      const wavFile = new File([encoded.blob], fileName, { type: 'audio/wav' });

      const sessionState: RecorderSessionState = {
        ...captureCurrentSnapshot(),
        sampleRate: sampleRateRef.current || 48000,
        zoom: zoomRef.current,
        viewStartSec: viewStartSecRef.current,
        undoStack: undoStackRef.current.map((s) => cloneTimelineSnapshot(s)),
        redoStack: redoStackRef.current.map((s) => cloneTimelineSnapshot(s)),
      };
      fullCleanup();
      onDone(wavFile, sessionState);
    } catch (err) {
      setIsEncoding(false);
      setStatusNote(err instanceof Error ? err.message : String(err));
    }
  }, [
    captureCurrentSnapshot,
    fullCleanup,
    initialFileName,
    isEncoding,
    nextIndexNumber,
    onDone,
    stopPlayback,
    stopRecordingTemporarily,
  ]);

  const handleCancel = useCallback(() => {
    fullCleanup();
    onCancel();
  }, [fullCleanup, onCancel]);

  // --- Pro Tools 2021 Editing Operations ---

  const executeCutAt = useCallback(
    (cutSec: number) => {
      if (phaseRef.current === 'recording') return;
      stopPlayback();
      const prevSnap = captureCurrentSnapshot();
      const res = cutTimelineClipsAtSec(clipsRef.current, cutSec);
      if (!res.didCut) return;
      pushUndoSnapshot(prevSnap);
      clipsRef.current = res.clips;
      syncLayoutToUi();
      setContextMenu(null);
      drawRulerAndWaveform();
    },
    [captureCurrentSnapshot, drawRulerAndWaveform, pushUndoSnapshot, stopPlayback, syncLayoutToUi]
  );

  const executeSeparateSelectionOrCursor = useCallback(() => {
    if (phaseRef.current === 'recording' || !clipsRef.current.length) return;
    stopPlayback();
    if (selStartSecRef.current !== null && selEndSecRef.current !== null && selEndSecRef.current - selStartSecRef.current > 0.03) {
      const prevSnap = captureCurrentSnapshot();
      const r1 = cutTimelineClipsAtSec(clipsRef.current, selStartSecRef.current);
      const r2 = cutTimelineClipsAtSec(r1.clips, selEndSecRef.current);
      if (r1.didCut || r2.didCut) {
        pushUndoSnapshot(prevSnap);
        clipsRef.current = r2.clips;
        syncLayoutToUi();
        drawRulerAndWaveform();
      } else {
        setStatusNote('Selection boundaries are already at clip edges.');
      }
    } else {
      const prevSnap = captureCurrentSnapshot();
      const res = cutTimelineClipsAtSec(clipsRef.current, playheadSecRef.current);
      if (res.didCut) {
        pushUndoSnapshot(prevSnap);
        clipsRef.current = res.clips;
        syncLayoutToUi();
        setContextMenu(null);
        drawRulerAndWaveform();
      } else {
        setStatusNote('Place playhead inside a clip (away from edges) or highlight a range to Separate.');
      }
    }
  }, [captureCurrentSnapshot, drawRulerAndWaveform, pushUndoSnapshot, stopPlayback, syncLayoutToUi]);

  const executeDeleteClip = useCallback(
    (clipIdx: number) => {
      if (phaseRef.current === 'recording') return;
      if (clipIdx < 0 || clipIdx >= clipsRef.current.length) return;
      stopPlayback();
      const prevSnap = captureCurrentSnapshot();
      const nextClips = deleteTimelineClipAtIndex(clipsRef.current, clipIdx);
      pushUndoSnapshot(prevSnap);
      clipsRef.current = nextClips;
      selectedClipIndexRef.current = nextClips.length > 0 ? Math.min(clipIdx, nextClips.length - 1) : null;
      setSelectedClipIndex(selectedClipIndexRef.current);
      setSelectionRange(null, null);
      const nextLayout = getTimelineLayout(nextClips);
      const dur = nextLayout.totalDurationSec;
      trimStartSecRef.current = Math.min(trimStartSecRef.current, dur);
      trimEndSecRef.current = dur;
      playheadSecRef.current = Math.min(playheadSecRef.current, dur);
      insertSampleRef.current = Math.min(insertSampleRef.current, nextLayout.totalSamples);
      setTrimStartSec(trimStartSecRef.current);
      setTrimEndSec(dur);
      setPlayheadSec(playheadSecRef.current);
      setDurationSec(dur);
      phaseRef.current = nextClips.length === 0 ? 'idle' : 'paused';
      setPhase(phaseRef.current);
      setContextMenu(null);
      syncLayoutToUi({ resetTrimToEnd: true, clampPlayhead: true });
      drawRulerAndWaveform();
    },
    [captureCurrentSnapshot, drawRulerAndWaveform, pushUndoSnapshot, setSelectionRange, stopPlayback, syncLayoutToUi]
  );

  const executeClearSelectionOrClip = useCallback(() => {
    if (phaseRef.current === 'recording' || !clipsRef.current.length) return;
    stopPlayback();
    if (selStartSecRef.current !== null && selEndSecRef.current !== null && selEndSecRef.current - selStartSecRef.current >= 0.01) {
      const s0 = selStartSecRef.current;
      const s1 = selEndSecRef.current;
      const prevSnap = captureCurrentSnapshot();
      const res = deleteTimelineRange(clipsRef.current, s0, s1);
      if (res.didEdit) {
        pushUndoSnapshot(prevSnap);
        clipsRef.current = res.clips;
        setSelectionRange(null, null);
        playheadSecRef.current = Math.min(s0, getTimelineLayout(res.clips).totalDurationSec);
        setPlayheadSec(playheadSecRef.current);
        insertSampleRef.current = Math.round(playheadSecRef.current * (sampleRateRef.current || 48000));
        phaseRef.current = res.clips.length === 0 ? 'idle' : 'paused';
        setPhase(phaseRef.current);
        syncLayoutToUi({ resetTrimToEnd: true, clampPlayhead: true });
        drawRulerAndWaveform();
      }
      return;
    }
    const targetIdx = resolveTargetClipIndex();
    if (targetIdx !== null) {
      executeDeleteClip(targetIdx);
    }
  }, [captureCurrentSnapshot, drawRulerAndWaveform, executeDeleteClip, pushUndoSnapshot, resolveTargetClipIndex, setSelectionRange, stopPlayback, syncLayoutToUi]);

  const executeCopySelection = useCallback(() => {
    if (phaseRef.current === 'recording' || !clipsRef.current.length) return false;
    if (selStartSecRef.current !== null && selEndSecRef.current !== null && selEndSecRef.current - selStartSecRef.current >= 0.01) {
      const clip = extractTimelineRangeClip(clipsRef.current, selStartSecRef.current, selEndSecRef.current);
      if (clip) {
        clipboardClipRef.current = clip;
        setHasClipboardClip(true);
        setStatusNote(`Copied ${(selEndSecRef.current - selStartSecRef.current).toFixed(2)}s selection.`);
        return true;
      }
    } else {
      const targetIdx = resolveTargetClipIndex();
      if (targetIdx !== null && clipsRef.current[targetIdx]) {
        clipboardClipRef.current = cloneTimelineClip(clipsRef.current[targetIdx], true);
        setHasClipboardClip(true);
        setStatusNote(`Copied Clip ${targetIdx + 1}.`);
        return true;
      }
    }
    return false;
  }, [resolveTargetClipIndex]);

  const executeCutSelectionToClipboard = useCallback(() => {
    if (executeCopySelection()) {
      executeClearSelectionOrClip();
    }
  }, [executeClearSelectionOrClip, executeCopySelection]);

  const executePasteAtCursor = useCallback(() => {
    if (phaseRef.current === 'recording' || !clipboardClipRef.current) return;
    stopPlayback();
    const prevSnap = captureCurrentSnapshot();
    const insertAt = selStartSecRef.current !== null ? selStartSecRef.current : playheadSecRef.current;
    const res = insertClipAtSec(clipsRef.current, clipboardClipRef.current, insertAt);
    pushUndoSnapshot(prevSnap);
    clipsRef.current = res.clips;
    selectedClipIndexRef.current = res.insertedClipIndex;
    setSelectedClipIndex(res.insertedClipIndex);
    setSelectionRange(null, null);
    playheadSecRef.current = res.endSec;
    setPlayheadSec(res.endSec);
    insertSampleRef.current = Math.round(res.endSec * (sampleRateRef.current || 48000));
    phaseRef.current = 'paused';
    setPhase('paused');
    syncLayoutToUi({ resetTrimToEnd: true, clampPlayhead: true });
    drawRulerAndWaveform();
  }, [captureCurrentSnapshot, drawRulerAndWaveform, pushUndoSnapshot, setSelectionRange, stopPlayback, syncLayoutToUi]);

  const executeDuplicate = useCallback(() => {
    if (phaseRef.current === 'recording' || !clipsRef.current.length) return;
    let srcClip: TimelineClip | null = null;
    let afterSec = playheadSecRef.current;
    if (selStartSecRef.current !== null && selEndSecRef.current !== null && selEndSecRef.current - selStartSecRef.current >= 0.01) {
      srcClip = extractTimelineRangeClip(clipsRef.current, selStartSecRef.current, selEndSecRef.current);
      afterSec = selEndSecRef.current;
    } else {
      const targetIdx = resolveTargetClipIndex();
      if (targetIdx !== null && clipsRef.current[targetIdx]) {
        srcClip = cloneTimelineClip(clipsRef.current[targetIdx], true);
        const layout = getTimelineLayout(clipsRef.current);
        afterSec = layout.spans[targetIdx]?.endSec ?? layout.totalDurationSec;
      }
    }
    if (!srcClip) return;
    stopPlayback();
    const prevSnap = captureCurrentSnapshot();
    const res = insertClipAtSec(clipsRef.current, srcClip, afterSec);
    pushUndoSnapshot(prevSnap);
    clipsRef.current = res.clips;
    selectedClipIndexRef.current = res.insertedClipIndex;
    setSelectedClipIndex(res.insertedClipIndex);
    playheadSecRef.current = res.endSec;
    setPlayheadSec(res.endSec);
    syncLayoutToUi({ resetTrimToEnd: true, clampPlayhead: true });
    drawRulerAndWaveform();
  }, [captureCurrentSnapshot, drawRulerAndWaveform, pushUndoSnapshot, resolveTargetClipIndex, stopPlayback, syncLayoutToUi]);

  const executeTrimToSelection = useCallback(() => {
    if (phaseRef.current === 'recording' || !clipsRef.current.length) return;
    const totalDur = getTimelineLayout(clipsRef.current).totalDurationSec;
    const hasBlueSel =
      selStartSecRef.current !== null && selEndSecRef.current !== null && selEndSecRef.current - selStartSecRef.current >= 0.02;
    const hasHandleTrim = trimStartSecRef.current > 0.01 || (trimEndSecRef.current > 0 && trimEndSecRef.current < totalDur - 0.01);
    const s0 = hasBlueSel ? selStartSecRef.current! : hasHandleTrim ? trimStartSecRef.current : null;
    const s1 = hasBlueSel ? selEndSecRef.current! : hasHandleTrim ? trimEndSecRef.current : null;
    if (s0 === null || s1 === null || s1 - s0 < 0.02) {
      setStatusNote('Highlight a range with Selector (F7) or drag Trim edges first to Trim.');
      return;
    }
    stopPlayback();
    const prevSnap = captureCurrentSnapshot();
    const res = trimTimelineClipsToSelection(clipsRef.current, s0, s1);
    if (!res.didEdit) return;
    pushUndoSnapshot(prevSnap);
    clipsRef.current = res.clips;
    selectedClipIndexRef.current = 0;
    setSelectedClipIndex(0);
    setSelectionRange(null, null);
    trimStartSecRef.current = 0;
    const newDur = getTimelineLayout(res.clips).totalDurationSec;
    trimEndSecRef.current = newDur;
    setTrimStartSec(0);
    setTrimEndSec(newDur);
    playheadSecRef.current = 0;
    setPlayheadSec(0);
    syncLayoutToUi({ resetTrimToEnd: true, clampPlayhead: true });
    drawRulerAndWaveform();
  }, [captureCurrentSnapshot, drawRulerAndWaveform, pushUndoSnapshot, setSelectionRange, stopPlayback, syncLayoutToUi]);

  // Pro Tools 'A' = Trim Clip Start to Playhead, 'S' = Trim Clip End to Playhead
  const executeTrimStartToCursor = useCallback(() => {
    if (phaseRef.current === 'recording' || !clipsRef.current.length) return;
    const p = playheadSecRef.current;
    const layout = getTimelineLayout(clipsRef.current);
    const span = layout.spans.find((s) => p > s.startSec + 0.01 && p < s.endSec - 0.01);
    if (!span) {
      setStatusNote('Click inside the waveform to set cursor position before Trim Start (A).');
      return;
    }
    stopPlayback();
    const prevSnap = captureCurrentSnapshot();
    const res = deleteTimelineRange(clipsRef.current, span.startSec, p);
    if (!res.didEdit) return;
    pushUndoSnapshot(prevSnap);
    clipsRef.current = res.clips;
    playheadSecRef.current = span.startSec;
    setPlayheadSec(span.startSec);
    syncLayoutToUi({ resetTrimToEnd: true, clampPlayhead: true });
    drawRulerAndWaveform();
  }, [captureCurrentSnapshot, drawRulerAndWaveform, pushUndoSnapshot, stopPlayback, syncLayoutToUi]);

  const executeTrimEndToCursor = useCallback(() => {
    if (phaseRef.current === 'recording' || !clipsRef.current.length) return;
    const p = playheadSecRef.current;
    const layout = getTimelineLayout(clipsRef.current);
    const span = layout.spans.find((s) => p > s.startSec + 0.01 && p < s.endSec - 0.01);
    if (!span) {
      setStatusNote('Click inside the waveform to set cursor position before Trim End (S).');
      return;
    }
    stopPlayback();
    const prevSnap = captureCurrentSnapshot();
    const res = deleteTimelineRange(clipsRef.current, p, span.endSec);
    if (!res.didEdit) return;
    pushUndoSnapshot(prevSnap);
    clipsRef.current = res.clips;
    syncLayoutToUi({ resetTrimToEnd: true, clampPlayhead: true });
    drawRulerAndWaveform();
  }, [captureCurrentSnapshot, drawRulerAndWaveform, pushUndoSnapshot, stopPlayback, syncLayoutToUi]);

  // Pro Tools 'D' = Fade In to Cursor/Selection, 'G' = Fade Out from Cursor/Selection
  const executeFadeInToCursor = useCallback(() => {
    if (phaseRef.current === 'recording' || !clipsRef.current.length) return;
    const layout = getTimelineLayout(clipsRef.current);
    const p = selEndSecRef.current !== null && selStartSecRef.current !== null ? selEndSecRef.current : playheadSecRef.current;
    const targetIdx = resolveTargetClipIndex();
    const span =
      layout.spans.find((s) => p > s.startSec + 0.005 && p < s.endSec - 0.005) ||
      (targetIdx !== null ? layout.spans[targetIdx] : layout.spans[0]);
    if (!span) return;
    const rawFade = p > span.startSec + 0.005 && p < span.endSec ? p - span.startSec : Math.min(0.25, span.rawDurSec * 0.25);
    const prevSnap = captureCurrentSnapshot();
    const fadeLen = Math.min(span.rawDurSec - span.clip.fadeOutSec - 0.01, Math.max(0.01, rawFade));
    pushUndoSnapshot(prevSnap);
    clipsRef.current = clipsRef.current.map((c, idx) =>
      idx === span.clipIndex ? { ...c, fadeInSec: Number(fadeLen.toFixed(4)) } : c
    );
    setTimelineTick((t) => t + 1);
    drawRulerAndWaveform();
  }, [captureCurrentSnapshot, drawRulerAndWaveform, pushUndoSnapshot, resolveTargetClipIndex]);

  const executeFadeOutFromCursor = useCallback(() => {
    if (phaseRef.current === 'recording' || !clipsRef.current.length) return;
    const layout = getTimelineLayout(clipsRef.current);
    const p = selStartSecRef.current !== null && selEndSecRef.current !== null ? selStartSecRef.current : playheadSecRef.current;
    const targetIdx = resolveTargetClipIndex();
    const span =
      layout.spans.find((s) => p > s.startSec + 0.005 && p < s.endSec - 0.005) ||
      (targetIdx !== null ? layout.spans[targetIdx] : layout.spans[0]);
    if (!span) return;
    const rawFade = p > span.startSec && p < span.endSec - 0.005 ? span.endSec - p : Math.min(0.25, span.rawDurSec * 0.25);
    const prevSnap = captureCurrentSnapshot();
    const fadeLen = Math.min(span.rawDurSec - span.clip.fadeInSec - 0.01, Math.max(0.01, rawFade));
    pushUndoSnapshot(prevSnap);
    clipsRef.current = clipsRef.current.map((c, idx) =>
      idx === span.clipIndex ? { ...c, fadeOutSec: Number(fadeLen.toFixed(4)) } : c
    );
    setTimelineTick((t) => t + 1);
    drawRulerAndWaveform();
  }, [captureCurrentSnapshot, drawRulerAndWaveform, pushUndoSnapshot, resolveTargetClipIndex]);

  const executeSilenceSelection = useCallback(() => {
    if (phaseRef.current === 'recording' || !clipsRef.current.length) return;
    const layout = getTimelineLayout(clipsRef.current);
    const targetIdx = resolveTargetClipIndex();
    const s0 = selStartSecRef.current ?? (targetIdx !== null ? layout.spans[targetIdx]?.startSec : null);
    const s1 = selEndSecRef.current ?? (targetIdx !== null ? layout.spans[targetIdx]?.endSec : null);
    if (s0 === null || s1 === null || s1 - s0 < 0.005) return;
    stopPlayback();
    const prevSnap = captureCurrentSnapshot();
    const res = silenceTimelineRange(clipsRef.current, s0, s1);
    if (!res.didEdit) return;
    pushUndoSnapshot(prevSnap);
    clipsRef.current = res.clips;
    setTimelineTick((t) => t + 1);
    drawRulerAndWaveform();
  }, [captureCurrentSnapshot, drawRulerAndWaveform, pushUndoSnapshot, resolveTargetClipIndex, stopPlayback]);

  const executeReverseSelectionOrClip = useCallback(() => {
    if (phaseRef.current === 'recording' || !clipsRef.current.length) return;
    stopPlayback();
    const prevSnap = captureCurrentSnapshot();
    const targetIdx = resolveTargetClipIndex();
    const res = reverseTimelineRangeOrClip(
      clipsRef.current,
      selStartSecRef.current,
      selEndSecRef.current,
      targetIdx
    );
    if (!res.didEdit) return;
    pushUndoSnapshot(prevSnap);
    clipsRef.current = res.clips;
    setTimelineTick((t) => t + 1);
    drawRulerAndWaveform();
  }, [captureCurrentSnapshot, drawRulerAndWaveform, pushUndoSnapshot, resolveTargetClipIndex, stopPlayback]);

  const executeNormalizeSelectionOrClip = useCallback(() => {
    if (phaseRef.current === 'recording' || !clipsRef.current.length) return;
    stopPlayback();
    const prevSnap = captureCurrentSnapshot();
    const targetIdx = resolveTargetClipIndex();
    const res = normalizeTimelineRangeOrClip(
      clipsRef.current,
      selStartSecRef.current,
      selEndSecRef.current,
      targetIdx
    );
    if (!res.didEdit) return;
    pushUndoSnapshot(prevSnap);
    clipsRef.current = res.clips;
    setTimelineTick((t) => t + 1);
    drawRulerAndWaveform();
  }, [captureCurrentSnapshot, drawRulerAndWaveform, pushUndoSnapshot, resolveTargetClipIndex, stopPlayback]);

  const executeClipGainDelta = useCallback(
    (deltaDb: number) => {
      if (phaseRef.current === 'recording' || !clipsRef.current.length) return;
      const idx = resolveTargetClipIndex() ?? 0;
      const target = clipsRef.current[idx];
      if (!target) return;
      const prevSnap = captureCurrentSnapshot();
      const curGain = target.gain !== undefined && Number.isFinite(target.gain) ? target.gain : 1;
      const factor = Math.pow(10, deltaDb / 20);
      const nextGain = Math.max(0.05, Math.min(4, Number((curGain * factor).toFixed(4))));
      pushUndoSnapshot(prevSnap);
      clipsRef.current = clipsRef.current.map((c, i) => (i === idx ? { ...c, gain: nextGain } : c));
      drawRulerAndWaveform();
      setTimelineTick((t) => t + 1);
    },
    [captureCurrentSnapshot, drawRulerAndWaveform, pushUndoSnapshot, resolveTargetClipIndex]
  );

  // Execute AI Quick Auto-Edit Crossfade on cut boundary
  const executeAiCrossfade = useCallback(
    async (boundaryIndex: number) => {
      if (phaseRef.current === 'recording') return;
      const leftClip = clipsRef.current[boundaryIndex];
      const rightClip = clipsRef.current[boundaryIndex + 1];
      if (!leftClip || !rightClip) return;

      stopPlayback();
      setContextMenu(null);
      setAiCrossfading(true);
      const prevSnap = captureCurrentSnapshot();

      const sr = leftClip.sampleRate || 48000;
      const lDur = (leftClip.channels[0]?.length || 0) / sr;
      const rDur = (rightClip.channels[0]?.length || 0) / sr;
      const maxSafeSec = Math.max(0.015, Math.min(lDur * 0.45, rDur * 0.45, 0.6));
      const localRec = computeLocalSmartCrossfade(leftClip, rightClip);

      let chosenDur = localRec.durationSec;
      let chosenOffsetRatio = localRec.offsetRatio;

      try {
        const snippetB64 = extractCrossfadeBoundarySnippetBase64(leftClip, rightClip);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 3000);
        const resp = await fetch('/api/preview/crossfade-analyze', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            audioBase64: snippetB64,
            maxSafeSec,
            localDurationSec: localRec.durationSec,
            localOffsetRatio: localRec.offsetRatio,
          }),
        }).finally(() => clearTimeout(timer));

        if (resp.ok) {
          const data = await resp.json();
          if (Number.isFinite(Number(data?.durationSec))) {
            chosenDur = Math.max(0.015, Math.min(maxSafeSec, Number(data.durationSec)));
          }
          if (Number.isFinite(Number(data?.offsetRatio))) {
            chosenOffsetRatio = Math.max(-0.4, Math.min(0.4, Number(data.offsetRatio)));
          }
        }
      } catch {
        // DSP smart crossfade parameters already computed cleanly
      } finally {
        setAiCrossfading(false);
      }

      pushUndoSnapshot(prevSnap);
      clipsRef.current = clipsRef.current.map((c, idx) =>
        idx === boundaryIndex + 1
          ? {
              ...c,
              crossfadeInSec: Number(chosenDur.toFixed(4)),
              crossfadeOffsetSec: Number((chosenDur * chosenOffsetRatio).toFixed(4)),
            }
          : c
      );
      syncLayoutToUi({ resetTrimToEnd: true, clampPlayhead: true });
      drawRulerAndWaveform();
    },
    [captureCurrentSnapshot, drawRulerAndWaveform, pushUndoSnapshot, stopPlayback, syncLayoutToUi]
  );

  // Pro Tools 'F' = Crossfade nearest/selected boundary or fade selection
  const executeSmartCrossfadeCommand = useCallback(() => {
    if (phaseRef.current === 'recording' || clipsRef.current.length < 2) return;
    const layout = getTimelineLayout(clipsRef.current);
    if (!layout.boundaries.length) return;
    const p = playheadSecRef.current;
    let nearest = layout.boundaries[0];
    let bestDist = Infinity;
    for (const b of layout.boundaries) {
      const d = Math.abs(b.cutSec - p);
      if (d < bestDist) {
        bestDist = d;
        nearest = b;
      }
    }
    executeAiCrossfade(nearest.boundaryIndex);
  }, [executeAiCrossfade]);

  const applyZoomFactor = useCallback(
    (factor: number, anchorSec?: number) => {
      const dur = getTimelineLayout(clipsRef.current).totalDurationSec;
      if (dur <= 0.02) return;
      const oldZoom = Math.max(1, zoomRef.current);
      const oldSpan = dur / oldZoom;
      const pivot = anchorSec ?? playheadSecRef.current;
      const ratio = Math.max(0, Math.min(1, (pivot - viewStartSecRef.current) / Math.max(1e-6, oldSpan)));
      const nextZoom = Math.max(1, Math.min(64, Number((oldZoom * factor).toFixed(3))));
      const nextSpan = dur / nextZoom;
      const nextStart = nextZoom <= 1.01 ? 0 : Math.max(0, Math.min(dur - nextSpan, pivot - ratio * nextSpan));
      zoomRef.current = nextZoom <= 1.01 ? 1 : nextZoom;
      viewStartSecRef.current = nextStart;
      setZoom(zoomRef.current);
      setViewStartSec(nextStart);
      drawRulerAndWaveform();
    },
    [drawRulerAndWaveform]
  );

  // Track Alt key for Zoomer (-) cursor flip
  useEffect(() => {
    const onAltKey = (ev: KeyboardEvent) => setAltKeyHeld(Boolean(ev.altKey));
    window.addEventListener('keydown', onAltKey);
    window.addEventListener('keyup', onAltKey);
    return () => {
      window.removeEventListener('keydown', onAltKey);
      window.removeEventListener('keyup', onAltKey);
    };
  }, []);

  // Keyboard shortcuts: exact Pro Tools 2021 key commands + Enter = Done in Fullscreen
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toUpperCase() || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
        return;
      }

      const keyLower = e.key.toLowerCase();
      const mod = e.ctrlKey || e.metaKey;

      // Fullscreen strict Escape isolation: NEVER allow Escape to close/exit fullscreen preview!
      if (e.key === 'Escape') {
        if (contextMenu) {
          setContextMenu(null);
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        if (isFullscreenRef.current) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        return;
      }

      // Fullscreen Enter / NumpadEnter === clicking Done (commits & saves all edits)
      if ((e.key === 'Enter' || e.code === 'NumpadEnter') && isFullscreenRef.current) {
        e.preventDefault();
        e.stopPropagation();
        handleDone();
        return;
      }

      // Pro Tools Function Keys: Edit Modes (F1-F4) & Tools (F5-F10) + F12 Record
      if (e.key === 'F1') {
        e.preventDefault();
        setPtEditMode('shuffle');
        return;
      }
      if (e.key === 'F2') {
        e.preventDefault();
        setPtEditMode('slip');
        return;
      }
      if (e.key === 'F3') {
        e.preventDefault();
        setPtEditMode('spot');
        return;
      }
      if (e.key === 'F4') {
        e.preventDefault();
        setPtEditMode('grid');
        return;
      }
      if (e.key === 'F5') {
        e.preventDefault();
        setPtTool('zoomer');
        return;
      }
      if (e.key === 'F6') {
        e.preventDefault();
        setPtTool((cur) => (cur === 'trim' ? 'smart' : 'trim'));
        return;
      }
      if (e.key === 'F7') {
        e.preventDefault();
        setPtTool((cur) => (cur === 'selector' ? 'smart' : 'selector'));
        return;
      }
      if (e.key === 'F8') {
        e.preventDefault();
        setPtTool('grabber');
        return;
      }
      if (e.key === 'F9') {
        e.preventDefault();
        setPtTool('scrubber');
        return;
      }
      if (e.key === 'F10') {
        e.preventDefault();
        setPtTool('pencil');
        return;
      }
      if (e.key === 'F12' || e.code === 'Numpad3') {
        e.preventDefault();
        if (phaseRef.current !== 'recording') startRecording();
        else stopRecordingTemporarily();
        return;
      }

      // Ctrl/Cmd + modifier shortcuts (Undo/Redo, Cut/Copy/Paste, Separate, Duplicate, Trim, Zoom)
      if (mod && keyLower === 'z') {
        e.preventDefault();
        e.stopPropagation();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if (mod && keyLower === 'y') {
        e.preventDefault();
        e.stopPropagation();
        handleRedo();
        return;
      }
      if (mod && keyLower === 'e') {
        e.preventDefault();
        executeSeparateSelectionOrCursor();
        return;
      }
      if (mod && keyLower === 'c') {
        e.preventDefault();
        executeCopySelection();
        return;
      }
      if (mod && keyLower === 'x') {
        e.preventDefault();
        executeCutSelectionToClipboard();
        return;
      }
      if (mod && keyLower === 'v') {
        e.preventDefault();
        executePasteAtCursor();
        return;
      }
      if (mod && keyLower === 'd') {
        e.preventDefault();
        executeDuplicate();
        return;
      }
      if (mod && keyLower === 't') {
        e.preventDefault();
        executeTrimToSelection();
        return;
      }
      if (mod && keyLower === 'f') {
        e.preventDefault();
        executeSmartCrossfadeCommand();
        return;
      }
      if (mod && (e.key === '=' || e.key === '+')) {
        e.preventDefault();
        applyZoomFactor(1.4);
        return;
      }
      if (mod && e.key === '-') {
        e.preventDefault();
        applyZoomFactor(0.7);
        return;
      }

      // Delete / Backspace
      if ((e.key === 'Delete' || e.key === 'Backspace') && phaseRef.current !== 'recording') {
        if (selStartSecRef.current !== null || selectedClipIndexRef.current !== null) {
          e.preventDefault();
          e.stopPropagation();
          executeClearSelectionOrClip();
        }
        return;
      }

      // Home / Return -> Rewind to start
      if (e.key === 'Home') {
        e.preventDefault();
        playheadSecRef.current = 0;
        insertSampleRef.current = 0;
        setPlayheadSec(0);
        drawRulerAndWaveform();
        return;
      }

      // Spacebar / Ctrl+Spacebar
      if (e.code === 'Space' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        if (mod) {
          if (phaseRef.current !== 'recording') startRecording();
          return;
        }
        if (phaseRef.current === 'idle') {
          startRecording();
        } else if (phaseRef.current === 'recording') {
          stopRecordingTemporarily();
        } else if (phaseRef.current === 'paused') {
          togglePlayback();
        }
        return;
      }

      // Pro Tools Single-Key Commands Focus [a..z]
      if (!mod && !e.altKey && commandsFocusRef.current) {
        if (keyLower === 'b') {
          e.preventDefault();
          executeSeparateSelectionOrCursor();
        } else if (keyLower === 'a') {
          e.preventDefault();
          executeTrimStartToCursor();
        } else if (keyLower === 's') {
          e.preventDefault();
          executeTrimEndToCursor();
        } else if (keyLower === 'd') {
          e.preventDefault();
          executeFadeInToCursor();
        } else if (keyLower === 'g') {
          e.preventDefault();
          executeFadeOutFromCursor();
        } else if (keyLower === 'f') {
          e.preventDefault();
          executeSmartCrossfadeCommand();
        } else if (keyLower === 'x') {
          e.preventDefault();
          executeCutSelectionToClipboard();
        } else if (keyLower === 'c') {
          e.preventDefault();
          executeCopySelection();
        } else if (keyLower === 'v') {
          e.preventDefault();
          executePasteAtCursor();
        } else if (keyLower === 'z') {
          e.preventDefault();
          handleUndo();
        } else if (keyLower === 'r') {
          e.preventDefault();
          applyZoomFactor(0.7);
        } else if (keyLower === 't') {
          e.preventDefault();
          applyZoomFactor(1.4);
        } else if (keyLower === 'e') {
          e.preventDefault();
          zoomRef.current = 1;
          viewStartSecRef.current = 0;
          setZoom(1);
          setViewStartSec(0);
          drawRulerAndWaveform();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [
    applyZoomFactor,
    contextMenu,
    drawRulerAndWaveform,
    executeClearSelectionOrClip,
    executeCopySelection,
    executeCutSelectionToClipboard,
    executeDuplicate,
    executeFadeInToCursor,
    executeFadeOutFromCursor,
    executePasteAtCursor,
    executeSeparateSelectionOrCursor,
    executeSmartCrossfadeCommand,
    executeTrimEndToCursor,
    executeTrimStartToCursor,
    executeTrimToSelection,
    handleDone,
    handleRedo,
    handleUndo,
    startRecording,
    stopRecordingTemporarily,
    togglePlayback,
  ]);

  // Dismiss right-click menu on outside click / Escape
  useEffect(() => {
    if (!contextMenu) return;
    const dismiss = () => setContextMenu(null);
    window.addEventListener('click', dismiss);
    return () => window.removeEventListener('click', dismiss);
  }, [contextMenu]);

  // Non-passive wheel listener for smooth cursor-centered zoom & pan
  useEffect(() => {
    const box = waveformBoxRef.current;
    if (!box) return;
    const onWheel = (e: WheelEvent) => {
      const layout = getTimelineLayout(clipsRef.current);
      const total = layout.totalDurationSec;
      if (total <= 0.02) return;
      e.preventDefault();
      e.stopPropagation();

      const rect = box.getBoundingClientRect();
      const pointerRatio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));

      if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        const viewSpan = total / Math.max(1, zoomRef.current);
        const maxStart = Math.max(0, total - viewSpan);
        const delta = ((e.deltaX || e.deltaY) / 300) * viewSpan;
        const nextStart = Math.max(0, Math.min(maxStart, viewStartSecRef.current + delta));
        viewStartSecRef.current = nextStart;
        setViewStartSec(nextStart);
        drawRulerAndWaveform();
        return;
      }

      const oldZoom = Math.max(1, zoomRef.current);
      const oldSpan = total / oldZoom;
      const oldStart = Math.max(0, Math.min(total - oldSpan, viewStartSecRef.current));
      const anchorSec = oldStart + pointerRatio * oldSpan;

      const factor = e.deltaY < 0 ? 1.25 : 0.8;
      const nextZoom = Math.max(1, Math.min(64, Number((oldZoom * factor).toFixed(3))));
      const nextSpan = total / nextZoom;
      const rawStart = anchorSec - pointerRatio * nextSpan;
      const nextStart = nextZoom <= 1.01 ? 0 : Math.max(0, Math.min(total - nextSpan, rawStart));

      zoomRef.current = nextZoom <= 1.01 ? 1 : nextZoom;
      viewStartSecRef.current = nextStart;
      setZoom(zoomRef.current);
      setViewStartSec(nextStart);
      drawRulerAndWaveform();
    };
    box.addEventListener('wheel', onWheel, { passive: false });
    return () => box.removeEventListener('wheel', onWheel);
  }, [drawRulerAndWaveform]);

  const xToTimeSec = useCallback((clientX: number): number => {
    const box = waveformBoxRef.current;
    const total = getTimelineLayout(clipsRef.current).totalDurationSec;
    if (!box || total <= 0) return 0;
    const rect = box.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    const viewSpan = total / Math.max(1, zoomRef.current);
    const vStart = Math.max(0, Math.min(total - viewSpan, viewStartSecRef.current));
    const rawSec = Math.max(0, Math.min(total, vStart + ratio * viewSpan));
    return Math.max(0, Math.min(total, snapSecToGrid(rawSec, gridStepSecRef.current, ptEditModeRef.current)));
  }, []);

  // Resolve exact Pro Tools 2021 hover zone & mouse cursor (active in BOTH compact & fullscreen)
  const resolveHoverCursor = useCallback(
    (clientX: number, clientY: number): string => {
      if (dragStateRef.current?.kind === 'grabberDrag') return PT_CURSORS.grabberClosed;
      const tool = ptToolRef.current;
      if (tool === 'zoomer') return altKeyHeld ? PT_CURSORS.zoomOut : PT_CURSORS.zoomIn;
      if (tool === 'scrubber') return PT_CURSORS.scrubber;
      if (tool === 'pencil') return PT_CURSORS.pencil;

      const box = waveformBoxRef.current;
      const layout = getTimelineLayout(clipsRef.current);
      if (!box || layout.totalDurationSec <= 0 || phaseRef.current === 'recording') {
        if (tool === 'grabber') return PT_CURSORS.grabberOpen;
        if (tool === 'trim') return PT_CURSORS.trimGeneric;
        return PT_CURSORS.selector;
      }

      const rect = box.getBoundingClientRect();
      const localX = clientX - rect.left;
      const localY = clientY - rect.top;
      const dur = layout.totalDurationSec;
      const viewSpan = dur / Math.max(1, zoomRef.current);
      const vStart = Math.max(0, Math.min(dur - viewSpan, viewStartSecRef.current));
      const secToPx = (s: number) => ((s - vStart) / Math.max(1e-6, viewSpan)) * rect.width;

      // 1) Top fade corner handles
      if (localY <= 22) {
        for (const span of layout.spans) {
          const tlPx = secToPx(span.startSec + span.clip.fadeInSec);
          const trPx = secToPx(span.endSec - span.clip.fadeOutSec);
          if (Math.abs(localX - tlPx) <= 10 || Math.abs(localX - trPx) <= 10) {
            return PT_CURSORS.fade;
          }
        }
      }

      // 2) Crossfade boundary handles
      for (const b of layout.boundaries) {
        const xCPx = secToPx(b.cutSec);
        if (b.crossfadeInSec > 0) {
          const x0Px = secToPx(b.xfadeStartSec);
          const x1Px = secToPx(b.xfadeEndSec);
          if (localY >= rect.height - 22 && (Math.abs(localX - x0Px) <= 10 || Math.abs(localX - x1Px) <= 10)) {
            return PT_CURSORS.crossfade;
          }
          if (Math.abs(localX - xCPx) <= 9) {
            return PT_CURSORS.crossfade;
          }
        } else if (localY >= rect.height - 20 && Math.abs(localX - xCPx) <= 8) {
          return PT_CURSORS.crossfade;
        }
      }

      // 3) Trim brackets at outer timeline edges or clip edges
      const hoverSec = xToTimeSec(clientX);
      const hoverSpan = layout.spans.find((s) => hoverSec >= s.startSec && hoverSec <= s.endSec);
      if (tool === 'trim') {
        if (hoverSpan) {
          const distL = Math.abs(localX - secToPx(hoverSpan.startSec));
          const distR = Math.abs(localX - secToPx(hoverSpan.endSec));
          return distL <= distR ? PT_CURSORS.trimLeft : PT_CURSORS.trimRight;
        }
        return PT_CURSORS.trimGeneric;
      }

      if (tool === 'selector') return PT_CURSORS.selector;
      if (tool === 'grabber') return PT_CURSORS.grabberOpen;

      // 4) Smart Tool (Pro Tools upper=Selector, lower=Grabber, edges=Trim)
      if (hoverSpan) {
        const distL = Math.abs(localX - secToPx(hoverSpan.startSec));
        const distR = Math.abs(localX - secToPx(hoverSpan.endSec));
        if (distL <= 11) return PT_CURSORS.trimLeft;
        if (distR <= 11) return PT_CURSORS.trimRight;
      }
      if (localY >= rect.height * 0.56) {
        return PT_CURSORS.grabberOpen;
      }
      return PT_CURSORS.selector;
    },
    [altKeyHeld, xToTimeSec]
  );

  // Pointer dragging for Trim, Corner Fades, Crossfades, Selector, Grabber, Scrubber, Pencil, Zoomer
  useEffect(() => {
    const onPointerMove = (ev: PointerEvent) => {
      const drag = dragStateRef.current;
      if (!drag) return;
      const layout = getTimelineLayout(clipsRef.current);
      const total = layout.totalDurationSec;
      if (total <= 0) return;
      const sec = xToTimeSec(ev.clientX);

      if (drag.kind === 'trimStart') {
        dragMovedRef.current = true;
        const nextStart = Math.max(0, Math.min((trimEndSecRef.current || total) - 0.05, sec));
        trimStartSecRef.current = nextStart;
        setTrimStartSec(nextStart);
        if (playheadSecRef.current < nextStart) {
          playheadSecRef.current = nextStart;
          setPlayheadSec(nextStart);
        }
        drawRulerAndWaveform();
      } else if (drag.kind === 'trimEnd') {
        dragMovedRef.current = true;
        const nextEnd = Math.max(trimStartSecRef.current + 0.05, Math.min(total, sec));
        trimEndSecRef.current = nextEnd;
        setTrimEndSec(nextEnd);
        if (playheadSecRef.current > nextEnd) {
          playheadSecRef.current = nextEnd;
          setPlayheadSec(nextEnd);
        }
        drawRulerAndWaveform();
      } else if (drag.kind === 'fadeIn') {
        dragMovedRef.current = true;
        const target = clipsRef.current[drag.clipIndex];
        if (!target) return;
        const maxFade = Math.max(0, drag.rawDurSec - target.fadeOutSec - 0.01);
        const nextFadeIn = Math.max(0, Math.min(maxFade, sec - drag.spanStartSec));
        clipsRef.current = clipsRef.current.map((c, idx) =>
          idx === drag.clipIndex ? { ...c, fadeInSec: Number(nextFadeIn.toFixed(4)) } : c
        );
        drawRulerAndWaveform();
      } else if (drag.kind === 'fadeOut') {
        dragMovedRef.current = true;
        const target = clipsRef.current[drag.clipIndex];
        if (!target) return;
        const maxFade = Math.max(0, drag.rawDurSec - target.fadeInSec - 0.01);
        const nextFadeOut = Math.max(0, Math.min(maxFade, drag.spanEndSec - sec));
        clipsRef.current = clipsRef.current.map((c, idx) =>
          idx === drag.clipIndex ? { ...c, fadeOutSec: Number(nextFadeOut.toFixed(4)) } : c
        );
        drawRulerAndWaveform();
      } else if (drag.kind === 'xfadeCenter') {
        dragMovedRef.current = true;
        const delta = sec - drag.startXSec;
        const nextOffset = Math.max(-drag.maxOffsetSec, Math.min(drag.maxOffsetSec, drag.origOffsetSec + delta));
        clipsRef.current = clipsRef.current.map((c, idx) =>
          idx === drag.rightClipIndex ? { ...c, crossfadeOffsetSec: Number(nextOffset.toFixed(4)) } : c
        );
        drawRulerAndWaveform();
      } else if (drag.kind === 'xfadeLeft') {
        dragMovedRef.current = true;
        const nextDur = Math.max(0.01, Math.min(drag.maxDurSec, drag.fixedEndSec - sec));
        clipsRef.current = clipsRef.current.map((c, idx) =>
          idx === drag.rightClipIndex ? { ...c, crossfadeInSec: Number(nextDur.toFixed(4)) } : c
        );
        syncLayoutToUi({ resetTrimToEnd: true, clampPlayhead: true });
        drawRulerAndWaveform();
      } else if (drag.kind === 'xfadeRight') {
        dragMovedRef.current = true;
        const nextDur = Math.max(0.01, Math.min(drag.maxDurSec, sec - drag.fixedStartSec));
        clipsRef.current = clipsRef.current.map((c, idx) =>
          idx === drag.rightClipIndex ? { ...c, crossfadeInSec: Number(nextDur.toFixed(4)) } : c
        );
        syncLayoutToUi({ resetTrimToEnd: true, clampPlayhead: true });
        drawRulerAndWaveform();
      } else if (drag.kind === 'selectRange') {
        if (Math.abs(sec - drag.anchorSec) >= 0.008) {
          dragMovedRef.current = true;
          setSelectionRange(drag.anchorSec, sec);
          playheadSecRef.current = Math.min(drag.anchorSec, sec);
          setPlayheadSec(playheadSecRef.current);
          drawRulerAndWaveform();
        }
      } else if (drag.kind === 'zoomMarquee') {
        dragMovedRef.current = true;
        drag.currentSec = sec;
        marqueeRectRef.current = { startSec: drag.startSec, currentSec: sec };
        drawRulerAndWaveform();
      } else if (drag.kind === 'scrub') {
        dragMovedRef.current = true;
        playheadSecRef.current = sec;
        setPlayheadSec(sec);
        drawRulerAndWaveform();
        const now = performance.now();
        if (now - drag.lastAuditionAt > 55) {
          drag.lastAuditionAt = now;
          auditionScrubAt(sec);
        }
      } else if (drag.kind === 'pencilGain') {
        dragMovedRef.current = true;
        const dy = drag.startY - ev.clientY;
        const nextGain = Math.max(0.05, Math.min(3.5, Number((drag.origGain * Math.pow(2, dy / 90)).toFixed(3))));
        clipsRef.current = clipsRef.current.map((c, idx) =>
          idx === drag.clipIndex ? { ...c, gain: nextGain } : c
        );
        drawRulerAndWaveform();
        setTimelineTick((t) => t + 1);
      } else if (drag.kind === 'grabberDrag') {
        if (Math.abs(ev.clientX - drag.startX) > 18 && clipsRef.current.length > 1) {
          const hitSpan = layout.spans.find((s) => sec >= s.startSec && sec <= s.endSec);
          if (hitSpan && hitSpan.clipIndex !== drag.clipIndex) {
            dragMovedRef.current = true;
            const next = clipsRef.current.map((c) => cloneTimelineClip(c, false));
            const [movedClip] = next.splice(drag.clipIndex, 1);
            next.splice(hitSpan.clipIndex, 0, movedClip);
            next.forEach((c) => {
              c.crossfadeInSec = 0;
              c.crossfadeOffsetSec = 0;
            });
            clipsRef.current = next;
            drag.clipIndex = hitSpan.clipIndex;
            selectedClipIndexRef.current = hitSpan.clipIndex;
            setSelectedClipIndex(hitSpan.clipIndex);
            syncLayoutToUi({ resetTrimToEnd: true, clampPlayhead: true });
            drawRulerAndWaveform();
          }
        }
      }
    };

    const onPointerUp = (ev: PointerEvent) => {
      const drag = dragStateRef.current;
      dragStateRef.current = null;
      marqueeRectRef.current = null;
      if (!drag) return;

      if (drag.kind === 'zoomMarquee') {
        const dur = getTimelineLayout(clipsRef.current).totalDurationSec;
        const a = Math.min(drag.startSec, drag.currentSec);
        const b = Math.max(drag.startSec, drag.currentSec);
        if (dur > 0.05 && b - a > 0.08) {
          const nextZoom = Math.max(1, Math.min(64, Number((dur / (b - a)).toFixed(3))));
          zoomRef.current = nextZoom;
          viewStartSecRef.current = a;
          setZoom(nextZoom);
          setViewStartSec(a);
          drawRulerAndWaveform();
        } else {
          applyZoomFactor(ev.altKey ? 0.7 : 1.5, drag.startSec);
        }
        dragMovedRef.current = false;
        return;
      }

      if (
        dragMovedRef.current &&
        (drag.kind === 'trimStart' ||
          drag.kind === 'trimEnd' ||
          drag.kind === 'fadeIn' ||
          drag.kind === 'fadeOut' ||
          drag.kind === 'xfadeCenter' ||
          drag.kind === 'xfadeLeft' ||
          drag.kind === 'xfadeRight' ||
          drag.kind === 'pencilGain' ||
          drag.kind === 'grabberDrag')
      ) {
        pushUndoSnapshot(drag.baseline);
      }
      dragMovedRef.current = false;
      drawRulerAndWaveform();
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
    };
  }, [applyZoomFactor, auditionScrubAt, drawRulerAndWaveform, pushUndoSnapshot, setSelectionRange, syncLayoutToUi, xToTimeSec]);

  // Hit-test Pro Tools tools + Corner Fades + Crossfade handles on pointerdown
  const handleWaveformPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || phaseRef.current === 'recording') return;
    const box = waveformBoxRef.current;
    const layout = getTimelineLayout(clipsRef.current);
    if (!box || layout.totalDurationSec <= 0) return;

    const rect = box.getBoundingClientRect();
    const localY = e.clientY - rect.top;
    const localX = e.clientX - rect.left;
    const dur = layout.totalDurationSec;
    const viewSpan = dur / Math.max(1, zoomRef.current);
    const vStart = Math.max(0, Math.min(dur - viewSpan, viewStartSecRef.current));
    const secToPx = (s: number) => ((s - vStart) / Math.max(1e-6, viewSpan)) * rect.width;
    const clickSec = xToTimeSec(e.clientX);
    const tool = ptToolRef.current;

    if (tool === 'zoomer') {
      e.stopPropagation();
      dragMovedRef.current = false;
      dragStateRef.current = { kind: 'zoomMarquee', startSec: clickSec, currentSec: clickSec };
      return;
    }

    if (tool === 'scrubber') {
      e.stopPropagation();
      dragMovedRef.current = true;
      playheadSecRef.current = clickSec;
      setPlayheadSec(clickSec);
      auditionScrubAt(clickSec);
      drawRulerAndWaveform();
      dragStateRef.current = { kind: 'scrub', lastAuditionAt: performance.now() };
      return;
    }

    const hitSpan = layout.spans.find((s) => clickSec >= s.startSec && clickSec <= s.endSec) || null;
    if (tool === 'pencil' && hitSpan) {
      e.stopPropagation();
      selectedClipIndexRef.current = hitSpan.clipIndex;
      setSelectedClipIndex(hitSpan.clipIndex);
      dragMovedRef.current = false;
      dragStateRef.current = {
        kind: 'pencilGain',
        clipIndex: hitSpan.clipIndex,
        startY: e.clientY,
        origGain: hitSpan.clip.gain !== undefined ? hitSpan.clip.gain : 1,
        baseline: captureCurrentSnapshot(),
      };
      return;
    }

    // 1) Pro Tools corner fade-in / fade-out drag handles
    if (localY <= 22) {
      for (const span of layout.spans) {
        const tlPx = secToPx(span.startSec + span.clip.fadeInSec);
        const trPx = secToPx(span.endSec - span.clip.fadeOutSec);
        if (Math.abs(localX - tlPx) <= 10) {
          e.stopPropagation();
          dragMovedRef.current = false;
          dragStateRef.current = {
            kind: 'fadeIn',
            clipIndex: span.clipIndex,
            spanStartSec: span.startSec,
            rawDurSec: span.rawDurSec,
            baseline: captureCurrentSnapshot(),
          };
          return;
        }
        if (Math.abs(localX - trPx) <= 10) {
          e.stopPropagation();
          dragMovedRef.current = false;
          dragStateRef.current = {
            kind: 'fadeOut',
            clipIndex: span.clipIndex,
            spanEndSec: span.endSec,
            rawDurSec: span.rawDurSec,
            baseline: captureCurrentSnapshot(),
          };
          return;
        }
      }
    }

    // 2) Crossfade left / right / center drag handles
    for (const b of layout.boundaries) {
      if (b.crossfadeInSec <= 0) continue;
      const x0Px = secToPx(b.xfadeStartSec);
      const x1Px = secToPx(b.xfadeEndSec);
      const xCPx = secToPx(b.cutSec);
      const leftSpan = layout.spans[b.leftClipIndex];
      const rightSpan = layout.spans[b.rightClipIndex];
      const maxDur = Math.max(0.02, Math.min(leftSpan.rawDurSec * 0.48, rightSpan.rawDurSec * 0.48));

      if (localY >= rect.height - 20 && Math.abs(localX - x0Px) <= 10) {
        e.stopPropagation();
        dragMovedRef.current = false;
        dragStateRef.current = {
          kind: 'xfadeLeft',
          rightClipIndex: b.rightClipIndex,
          fixedEndSec: b.xfadeEndSec,
          maxDurSec: maxDur,
          baseline: captureCurrentSnapshot(),
        };
        return;
      }
      if (localY >= rect.height - 20 && Math.abs(localX - x1Px) <= 10) {
        e.stopPropagation();
        dragMovedRef.current = false;
        dragStateRef.current = {
          kind: 'xfadeRight',
          rightClipIndex: b.rightClipIndex,
          fixedStartSec: b.xfadeStartSec,
          maxDurSec: maxDur,
          baseline: captureCurrentSnapshot(),
        };
        return;
      }
      if (Math.abs(localX - xCPx) <= 9) {
        e.stopPropagation();
        dragMovedRef.current = false;
        dragStateRef.current = {
          kind: 'xfadeCenter',
          rightClipIndex: b.rightClipIndex,
          startXSec: clickSec,
          origOffsetSec: b.crossfadeOffsetSec,
          maxOffsetSec: b.crossfadeInSec * 0.45,
          baseline: captureCurrentSnapshot(),
        };
        return;
      }
    }

    // 3) Trim tool or Smart Tool outer edges -> Trim bounds
    if (tool === 'trim' || (tool === 'smart' && hitSpan && (Math.abs(localX - secToPx(hitSpan.startSec)) <= 11 || Math.abs(localX - secToPx(hitSpan.endSec)) <= 11))) {
      const distStart = Math.abs(clickSec - trimStartSecRef.current);
      const distEnd = Math.abs(clickSec - (trimEndSecRef.current || dur));
      dragMovedRef.current = false;
      dragStateRef.current = {
        kind: distStart <= distEnd ? 'trimStart' : 'trimEnd',
        baseline: captureCurrentSnapshot(),
      };
      return;
    }

    // 4) Grabber tool or Smart Tool bottom half -> Select / Reorder clip
    if ((tool === 'grabber' || (tool === 'smart' && localY >= rect.height * 0.56)) && hitSpan) {
      selectedClipIndexRef.current = hitSpan.clipIndex;
      setSelectedClipIndex(hitSpan.clipIndex);
      setSelectionRange(null, null);
      dragMovedRef.current = false;
      dragStateRef.current = {
        kind: 'grabberDrag',
        clipIndex: hitSpan.clipIndex,
        startX: e.clientX,
        baseline: captureCurrentSnapshot(),
      };
      setHoverCursor(PT_CURSORS.grabberClosed);
      drawRulerAndWaveform();
      return;
    }

    // 5) Selector tool or Smart Tool top half -> Range selection
    if (tool === 'selector' || tool === 'smart') {
      dragMovedRef.current = false;
      setSelectionRange(null, null);
      dragStateRef.current = { kind: 'selectRange', anchorSec: clickSec };
    }
  };

  const handleWaveformClick = (e: React.MouseEvent<HTMLDivElement>) => {
    setContextMenu(null);
    if (dragStateRef.current || dragMovedRef.current || phaseRef.current === 'recording') {
      dragMovedRef.current = false;
      return;
    }
    if (ptToolRef.current === 'zoomer' || ptToolRef.current === 'scrubber') return;

    const layout = getTimelineLayout(clipsRef.current);
    const total = layout.totalDurationSec;
    if (total <= 0) return;

    const clickedSec = xToTimeSec(e.clientX);
    const sr = layout.sampleRate || 48000;
    const samplePos = Math.max(0, Math.min(layout.totalSamples, Math.round(clickedSec * sr)));

    const hitSpan = layout.spans.find((s) => clickedSec >= s.startSec && clickedSec <= s.endSec);
    selectedClipIndexRef.current = hitSpan ? hitSpan.clipIndex : null;
    setSelectedClipIndex(selectedClipIndexRef.current);

    insertSampleRef.current = samplePos;
    lastTakeStartSampleRef.current = samplePos;
    playheadSecRef.current = clickedSec;
    setPlayheadSec(clickedSec);

    if (isPlayingRef.current) {
      startPlayback();
    } else {
      drawRulerAndWaveform();
    }
  };

  const handleWaveformContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (phaseRef.current === 'recording') return;
    const box = waveformBoxRef.current;
    const layout = getTimelineLayout(clipsRef.current);
    const total = layout.totalDurationSec;
    if (!box || total <= 0.04 || layout.spans.length === 0) return;

    const rect = box.getBoundingClientRect();
    const clickSec = xToTimeSec(e.clientX);
    const viewSpan = total / Math.max(1, zoomRef.current);
    const vStart = Math.max(0, Math.min(total - viewSpan, viewStartSecRef.current));
    const clickPx = e.clientX - rect.left;
    const secToPx = (s: number) => ((s - vStart) / Math.max(1e-6, viewSpan)) * rect.width;

    let hitBoundary: CutBoundaryInfo | null = null;
    let bestDist = Infinity;
    for (const b of layout.boundaries) {
      const dist = Math.min(
        Math.abs(clickPx - secToPx(b.cutSec)),
        Math.abs(clickPx - secToPx(b.xfadeStartSec)),
        Math.abs(clickPx - secToPx(b.xfadeEndSec))
      );
      if (dist <= 16 && dist < bestDist) {
        bestDist = dist;
        hitBoundary = b;
      }
    }

    const hitSpan: PlacedClipSpan | undefined =
      layout.spans.find((s) => clickSec >= s.startSec && clickSec <= s.endSec) || layout.spans[0];
    if (hitSpan) {
      selectedClipIndexRef.current = hitSpan.clipIndex;
      setSelectedClipIndex(hitSpan.clipIndex);
    }

    const canCut = Boolean(hitSpan && clickSec > hitSpan.startSec + 0.025 && clickSec < hitSpan.endSec - 0.025);
    const canCrossfade = hitBoundary !== null;
    const canDelete = Boolean(hitSpan);

    setContextMenu({
      x: Math.min(window.innerWidth - 180, Math.max(8, e.clientX)),
      y: Math.min(window.innerHeight - 220, Math.max(8, e.clientY)),
      clickSec,
      clipIndex: hitSpan ? hitSpan.clipIndex : null,
      boundaryIndex: hitBoundary ? hitBoundary.boundaryIndex : null,
      canCut,
      canCrossfade,
      canDelete,
    });
  };

  const handleScreenAudioToggleClick = () => {
    if (phaseRef.current === 'recording' && activeModeRef.current === 'screen') {
      stopRecordingTemporarily();
      return;
    }
    const next = !screenArmedRef.current;
    screenArmedRef.current = next;
    setScreenAudioArmed(next);
    if (!next && screenStreamRef.current && phaseRef.current !== 'recording') {
      screenStreamRef.current.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {}
      });
      screenStreamRef.current = null;
    }
  };

  const hasAudio = durationSec > 0.02;
  const viewSpan = hasAudio ? durationSec / Math.max(1, zoom) : 0;
  const clampedViewStart = hasAudio ? Math.max(0, Math.min(durationSec - viewSpan, viewStartSec)) : 0;
  const trimLeftPct = hasAudio
    ? Math.max(-5, Math.min(105, ((trimStartSec - clampedViewStart) / Math.max(1e-6, viewSpan)) * 100))
    : 0;
  const trimRightPct = hasAudio
    ? Math.max(-5, Math.min(105, (((trimEndSec || durationSec) - clampedViewStart) / Math.max(1e-6, viewSpan)) * 100))
    : 100;
  const trimmedDuration = Math.max(0, (trimEndSec || durationSec) - trimStartSec);
  const selLenSec = selStartSec !== null && selEndSec !== null ? Math.max(0, selEndSec - selStartSec) : 0;
  const activeClipGainDb = (() => {
    const idx = selectedClipIndex ?? 0;
    const g = clipsRef.current[idx]?.gain;
    const val = g !== undefined && Number.isFinite(g) ? g : 1;
    return 20 * Math.log10(Math.max(0.01, val));
  })();

  const effectiveCursor = phase === 'recording' ? 'default' : hoverCursor;

  const toolButtons: Array<{ id: PtEditTool; label: string; keyHint: string; icon: React.ReactNode }> = [
    { id: 'zoomer', label: 'Zoomer', keyHint: 'F5', icon: <ZoomIn className="w-3 h-3" /> },
    { id: 'trim', label: 'Trim', keyHint: 'F6', icon: <span className="font-mono text-[11px] font-bold leading-none">[ ]</span> },
    { id: 'selector', label: 'Selector', keyHint: 'F7', icon: <span className="font-serif text-[12px] font-bold leading-none">I</span> },
    { id: 'grabber', label: 'Grabber', keyHint: 'F8', icon: <Hand className="w-3 h-3" /> },
    { id: 'smart', label: 'Smart', keyHint: 'F6+F7', icon: <span className="font-mono text-[10px] font-bold leading-none">[I]</span> },
    { id: 'scrubber', label: 'Scrubber', keyHint: 'F9', icon: <Volume2 className="w-3 h-3" /> },
    { id: 'pencil', label: 'Pencil', keyHint: 'F10', icon: <Pencil className="w-3 h-3" /> },
  ];

  const editModes: Array<{ id: PtEditMode; label: string; keyHint: string }> = [
    { id: 'shuffle', label: 'Shuffle', keyHint: 'F1' },
    { id: 'slip', label: 'Slip', keyHint: 'F2' },
    { id: 'spot', label: 'Spot', keyHint: 'F3' },
    { id: 'grid', label: 'Grid', keyHint: 'F4' },
  ];

  const containerClass = isFullscreen
    ? 'fixed inset-0 z-[120] bg-[#0e0e10] flex flex-col p-3 gap-2 select-none overflow-hidden'
    : 'bg-[#0e0e10] border border-zinc-700 rounded p-2 space-y-1.5 relative';

  return (
    <div
      data-testid="audio-ref-recorder-player"
      data-fullscreen={isFullscreen ? 'true' : 'false'}
      onClick={(e) => {
        if (isFullscreen) e.stopPropagation();
      }}
      className={containerClass}
    >
      {/* Top Pro Tools 2021 Dark Header / Edit Window Bar */}
      <div
        className={`flex items-center justify-between gap-1.5 min-w-0 ${
          isFullscreen ? 'bg-[#141417] border border-zinc-800 rounded-md px-2.5 py-1.5 shrink-0 flex-wrap' : ''
        }`}
      >
        <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
          <span
            className={`w-2 h-2 rounded-full shrink-0 ${
              phase === 'recording'
                ? 'bg-red-500 animate-pulse'
                : hasAudio
                ? 'bg-blue-400'
                : 'bg-zinc-600'
            }`}
          />
          {isFullscreen ? (
            <span className="text-[11px] font-semibold tracking-wide text-zinc-100 mr-1">
              {initialFileName ? `Edit: ${initialFileName}` : 'Pro Audio Edit Window'}
            </span>
          ) : (
            <span className="font-mono tabular-nums text-[10px] text-zinc-200 truncate">
              {fmtRecTime(phase === 'recording' ? durationSec : playheadSec)} / {fmtRecTime(durationSec)}
            </span>
          )}

          {/* Compact mini tool strip in non-fullscreen OR full Edit Mode + Tool cluster in fullscreen */}
          {isFullscreen ? (
            <>
              <div className="flex items-center bg-[#0e0e10] border border-zinc-800 rounded p-0.5 gap-0.5" role="group" aria-label="Edit Modes">
                {editModes.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setPtEditMode(m.id)}
                    title={`${m.label} Mode (${m.keyHint})`}
                    className={`px-2 py-0.5 text-[10px] font-semibold rounded cursor-pointer ${
                      ptEditMode === m.id
                        ? 'bg-[#f4f3ef] text-[#0e0e10]'
                        : 'text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>

              {ptEditMode === 'grid' && (
                <select
                  aria-label="Grid snap increment"
                  value={gridStepSec}
                  onChange={(e) => setGridStepSec(Number(e.target.value) || 0.25)}
                  className="bg-[#0e0e10] border border-zinc-700 rounded px-1.5 py-0.5 text-[10px] font-mono text-zinc-200 cursor-pointer"
                >
                  <option value={0.05}>Grid 50ms</option>
                  <option value={0.1}>Grid 100ms</option>
                  <option value={0.25}>Grid 250ms</option>
                  <option value={0.5}>Grid 500ms</option>
                  <option value={1}>Grid 1.0s</option>
                </select>
              )}

              <div className="flex items-center bg-[#0e0e10] border border-zinc-800 rounded p-0.5 gap-0.5" role="group" aria-label="Pro Tools Edit Tools">
                {toolButtons.map((tb) => (
                  <button
                    key={tb.id}
                    type="button"
                    onClick={() => setPtTool(tb.id)}
                    aria-pressed={ptTool === tb.id}
                    title={`${tb.label} (${tb.keyHint})`}
                    className={`h-6 px-1.5 rounded inline-flex items-center justify-center gap-1 cursor-pointer text-[10px] font-medium ${
                      ptTool === tb.id
                        ? 'bg-[#60a5fa] text-[#09090b] font-bold'
                        : 'text-zinc-300 hover:text-white hover:bg-zinc-800'
                    }`}
                  >
                    {tb.icon}
                    <span className="hidden xl:inline">{tb.label}</span>
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={() => setCommandsFocus((v) => !v)}
                aria-pressed={commandsFocus}
                title="Keyboard Commands Focus [a..z] (B split, A/S trim edge, D/G fade, F crossfade, X/C/V cut/copy/paste, R/T zoom)"
                className={`px-1.5 py-0.5 text-[10px] font-mono rounded border cursor-pointer ${
                  commandsFocus
                    ? 'border-amber-400/70 bg-amber-400/15 text-amber-300'
                    : 'border-zinc-700 bg-[#0e0e10] text-zinc-400'
                }`}
              >
                a..z
              </button>
            </>
          ) : (
            /* Compact inline tool switcher so dynamic mouse cursors are testable & switchable outside fullscreen too */
            <div className="flex items-center gap-0.5 ml-0.5" role="group" aria-label="Quick Tools">
              {toolButtons.map((tb) => (
                <button
                  key={tb.id}
                  type="button"
                  onClick={() => setPtTool(tb.id)}
                  title={`${tb.label} (${tb.keyHint})`}
                  className={`w-4 h-4 rounded inline-flex items-center justify-center cursor-pointer text-[9px] ${
                    ptTool === tb.id
                      ? 'bg-zinc-200 text-zinc-950 font-bold'
                      : 'text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800'
                  }`}
                >
                  {tb.id === 'zoomer' ? (
                    <ZoomIn className="w-2.5 h-2.5" />
                  ) : tb.id === 'trim' ? (
                    '['
                  ) : tb.id === 'selector' ? (
                    'I'
                  ) : tb.id === 'grabber' ? (
                    <Hand className="w-2.5 h-2.5" />
                  ) : tb.id === 'smart' ? (
                    'S'
                  ) : tb.id === 'scrubber' ? (
                    <Volume2 className="w-2.5 h-2.5" />
                  ) : (
                    <Pencil className="w-2.5 h-2.5" />
                  )}
                </button>
              ))}
            </div>
          )}

          {zoom > 1.05 && (
            <button
              type="button"
              onClick={() => {
                zoomRef.current = 1;
                viewStartSecRef.current = 0;
                setZoom(1);
                setViewStartSec(0);
              }}
              title="Reset zoom to 1.0x (E)"
              className="px-1 py-0 text-[9px] font-mono rounded bg-zinc-800 text-zinc-300 hover:text-white cursor-pointer shrink-0"
            >
              {zoom.toFixed(1)}x
            </button>
          )}
          {!isFullscreen && screenAudioArmed && (
            <span className="text-[9px] font-medium text-red-400 truncate">Screen Audio</span>
          )}
        </div>

        {/* Upper-right controls: [Undo] [Redo] [Square Fullscreen Toggle] [X] */}
        <div className="flex items-center gap-1 shrink-0 ml-auto">
          <button
            type="button"
            disabled={phase === 'recording' || undoCount === 0}
            onClick={handleUndo}
            aria-label="Undo audio edit"
            title="Undo audio edit (Ctrl+Z or Z)"
            className={`${isFullscreen ? 'w-6 h-6' : 'w-4 h-4'} rounded-full border inline-flex items-center justify-center shrink-0 ${
              phase !== 'recording' && undoCount > 0
                ? 'border-zinc-600 bg-[#202024] text-zinc-200 hover:bg-zinc-100 hover:text-zinc-950 cursor-pointer'
                : 'border-zinc-800 bg-[#141417] text-zinc-600 cursor-not-allowed'
            }`}
          >
            <Redo2 className={`${isFullscreen ? 'w-3 h-3' : 'w-2.5 h-2.5'} -scale-x-100`} />
          </button>
          <button
            type="button"
            disabled={phase === 'recording' || redoCount === 0}
            onClick={handleRedo}
            aria-label="Redo audio edit"
            title="Redo audio edit (Ctrl+Y or Ctrl+Shift+Z)"
            className={`${isFullscreen ? 'w-6 h-6' : 'w-4 h-4'} rounded-full border inline-flex items-center justify-center shrink-0 ${
              phase !== 'recording' && redoCount > 0
                ? 'border-zinc-600 bg-[#202024] text-zinc-200 hover:bg-zinc-100 hover:text-zinc-950 cursor-pointer'
                : 'border-zinc-800 bg-[#141417] text-zinc-600 cursor-not-allowed'
            }`}
          >
            <Redo2 className={isFullscreen ? 'w-3 h-3' : 'w-2.5 h-2.5'} />
          </button>
          {!isFullscreen && (
            <button
              type="button"
              onClick={() => setIsFullscreen((v) => !v)}
              aria-label="Open Fullscreen Preview"
              title="Expand Recording Player to fullscreen Pro Tools edit window"
              className="w-4 h-4 rounded border border-zinc-600 bg-[#202024] text-zinc-200 hover:bg-zinc-100 hover:text-zinc-950 hover:border-zinc-100 inline-flex items-center justify-center cursor-pointer shrink-0"
            >
              <Square className="w-2.5 h-2.5" />
            </button>
          )}
          <button
            type="button"
            onClick={handleCancel}
            aria-label="Close Recording Player"
            title={isFullscreen ? 'Exit fullscreen & close Recording Player' : 'Exit without saving'}
            className={`${isFullscreen ? 'w-6 h-6' : 'w-4 h-4'} rounded-full border border-zinc-600 bg-[#202024] text-zinc-300 hover:bg-zinc-100 hover:text-zinc-950 hover:border-zinc-100 inline-flex items-center justify-center cursor-pointer shrink-0`}
          >
            <X className={isFullscreen ? 'w-3.5 h-3.5' : 'w-2.5 h-2.5'} />
          </button>
        </div>
      </div>

      {/* Fullscreen-Only Pro Tools 2021 Counter & Edit Commands Sub-Header */}
      {isFullscreen && (
        <div className="bg-[#141417] border border-zinc-800 rounded-md px-2.5 py-1.5 flex flex-wrap items-center justify-between gap-2 shrink-0">
          {/* Pro Tools Counters: MAIN / START / END / LENGTH */}
          <div className="flex items-center gap-3 bg-[#09090b] border border-zinc-800 rounded px-2.5 py-1 font-mono tabular-nums text-[11px]">
            <div className="flex items-center gap-1">
              <span className="text-[9px] text-zinc-500 uppercase">Main</span>
              <span className="text-zinc-100 font-semibold">{fmtPtCounter(phase === 'recording' ? durationSec : playheadSec)}</span>
            </div>
            <div className="flex items-center gap-1">
              <span className="text-[9px] text-zinc-500 uppercase">Start</span>
              <span className="text-blue-300">{fmtPtCounter(selStartSec ?? trimStartSec)}</span>
            </div>
            <div className="flex items-center gap-1">
              <span className="text-[9px] text-zinc-500 uppercase">End</span>
              <span className="text-blue-300">{fmtPtCounter(selEndSec ?? (trimEndSec || durationSec))}</span>
            </div>
            <div className="flex items-center gap-1">
              <span className="text-[9px] text-zinc-500 uppercase">Len</span>
              <span className="text-amber-300">{fmtPtCounter(selLenSec > 0 ? selLenSec : trimmedDuration)}</span>
            </div>
          </div>

          {/* All Pro Tools 2021 Edit Action Buttons */}
          <div className="flex items-center gap-1 flex-wrap">
            <button
              type="button"
              disabled={!hasAudio || phase === 'recording'}
              onClick={executeSeparateSelectionOrCursor}
              title="Separate / Split Clip at Cursor or Selection (B / Ctrl+E)"
              className="px-2 py-1 rounded text-[10px] font-medium bg-[#1d1d22] border border-zinc-700 text-zinc-200 hover:border-zinc-500 disabled:opacity-40 cursor-pointer inline-flex items-center gap-1"
            >
              <Scissors className="w-3 h-3" />
              <span>Separate (B)</span>
            </button>
            <button
              type="button"
              disabled={!hasAudio || phase === 'recording'}
              onClick={executeCutSelectionToClipboard}
              title="Cut Selection or Clip (X / Ctrl+X)"
              className="px-2 py-1 rounded text-[10px] font-medium bg-[#1d1d22] border border-zinc-700 text-zinc-200 hover:border-zinc-500 disabled:opacity-40 cursor-pointer"
            >
              Cut (X)
            </button>
            <button
              type="button"
              disabled={!hasAudio || phase === 'recording'}
              onClick={executeCopySelection}
              title="Copy Selection or Clip (C / Ctrl+C)"
              className="px-2 py-1 rounded text-[10px] font-medium bg-[#1d1d22] border border-zinc-700 text-zinc-200 hover:border-zinc-500 disabled:opacity-40 cursor-pointer inline-flex items-center gap-1"
            >
              <ClipboardCopy className="w-3 h-3" />
              <span>Copy (C)</span>
            </button>
            <button
              type="button"
              disabled={!hasClipboardClip || phase === 'recording'}
              onClick={executePasteAtCursor}
              title="Paste at Playhead (V / Ctrl+V)"
              className="px-2 py-1 rounded text-[10px] font-medium bg-[#1d1d22] border border-zinc-700 text-zinc-200 hover:border-zinc-500 disabled:opacity-40 cursor-pointer inline-flex items-center gap-1"
            >
              <ClipboardPaste className="w-3 h-3" />
              <span>Paste (V)</span>
            </button>
            <button
              type="button"
              disabled={!hasAudio || phase === 'recording'}
              onClick={executeDuplicate}
              title="Duplicate Selection/Clip (Ctrl+D)"
              className="px-2 py-1 rounded text-[10px] font-medium bg-[#1d1d22] border border-zinc-700 text-zinc-200 hover:border-zinc-500 disabled:opacity-40 cursor-pointer inline-flex items-center gap-1"
            >
              <Copy className="w-3 h-3" />
              <span>Dup</span>
            </button>
            <button
              type="button"
              disabled={!hasAudio || phase === 'recording'}
              onClick={executeTrimStartToCursor}
              title="Trim Start to Cursor (A)"
              className="px-1.5 py-1 rounded text-[10px] font-medium bg-[#1d1d22] border border-zinc-700 text-zinc-200 hover:border-zinc-500 disabled:opacity-40 cursor-pointer"
            >
              Trim Start (A)
            </button>
            <button
              type="button"
              disabled={!hasAudio || phase === 'recording'}
              onClick={executeTrimEndToCursor}
              title="Trim End to Cursor (S)"
              className="px-1.5 py-1 rounded text-[10px] font-medium bg-[#1d1d22] border border-zinc-700 text-zinc-200 hover:border-zinc-500 disabled:opacity-40 cursor-pointer"
            >
              Trim End (S)
            </button>
            <button
              type="button"
              disabled={!hasAudio || phase === 'recording'}
              onClick={executeTrimToSelection}
              title="Trim Timeline to Selection or Trim Bounds (Ctrl+T)"
              className="px-1.5 py-1 rounded text-[10px] font-medium bg-[#1d1d22] border border-zinc-700 text-zinc-200 hover:border-zinc-500 disabled:opacity-40 cursor-pointer"
            >
              Trim Sel
            </button>
            <button
              type="button"
              disabled={!hasAudio || phase === 'recording'}
              onClick={executeFadeInToCursor}
              title="Fade In to Playhead (D)"
              className="px-1.5 py-1 rounded text-[10px] font-medium bg-[#1d1d22] border border-zinc-700 text-amber-200 hover:border-amber-400 disabled:opacity-40 cursor-pointer"
            >
              Fade In (D)
            </button>
            <button
              type="button"
              disabled={!hasAudio || phase === 'recording'}
              onClick={executeFadeOutFromCursor}
              title="Fade Out from Playhead (G)"
              className="px-1.5 py-1 rounded text-[10px] font-medium bg-[#1d1d22] border border-zinc-700 text-amber-200 hover:border-amber-400 disabled:opacity-40 cursor-pointer"
            >
              Fade Out (G)
            </button>
            <button
              type="button"
              disabled={clipsRef.current.length < 2 || phase === 'recording'}
              onClick={executeSmartCrossfadeCommand}
              title="Crossfade Cut Boundary (F)"
              className="px-1.5 py-1 rounded text-[10px] font-medium bg-[#1d1d22] border border-zinc-700 text-amber-300 hover:border-amber-400 disabled:opacity-40 cursor-pointer inline-flex items-center gap-1"
            >
              <Sparkles className="w-3 h-3" />
              <span>X-Fade (F)</span>
            </button>
            <button
              type="button"
              disabled={!hasAudio || phase === 'recording'}
              onClick={executeSilenceSelection}
              title="Silence Selection or Active Clip"
              className="px-1.5 py-1 rounded text-[10px] font-medium bg-[#1d1d22] border border-zinc-700 text-zinc-200 hover:border-zinc-500 disabled:opacity-40 cursor-pointer"
            >
              Silence
            </button>
            <button
              type="button"
              disabled={!hasAudio || phase === 'recording'}
              onClick={executeReverseSelectionOrClip}
              title="Reverse Selection or Clip AudioSuite"
              className="px-1.5 py-1 rounded text-[10px] font-medium bg-[#1d1d22] border border-zinc-700 text-zinc-200 hover:border-zinc-500 disabled:opacity-40 cursor-pointer inline-flex items-center gap-1"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Reverse</span>
            </button>
            <button
              type="button"
              disabled={!hasAudio || phase === 'recording'}
              onClick={executeNormalizeSelectionOrClip}
              title="Normalize Selection or Clip Peak (-0.4 dBFS)"
              className="px-1.5 py-1 rounded text-[10px] font-medium bg-[#1d1d22] border border-zinc-700 text-zinc-200 hover:border-zinc-500 disabled:opacity-40 cursor-pointer"
            >
              Normalize
            </button>
            <button
              type="button"
              disabled={!hasAudio || phase === 'recording'}
              onClick={executeClearSelectionOrClip}
              title="Clear Selection or Selected Clip (Delete/Backspace)"
              className="px-1.5 py-1 rounded text-[10px] font-medium bg-[#1d1d22] border border-zinc-700 text-red-400 hover:border-red-400 disabled:opacity-40 cursor-pointer inline-flex items-center gap-1"
            >
              <Trash2 className="w-3 h-3" />
              <span>Clear</span>
            </button>
          </div>
        </div>
      )}

      {/* Track Edit Workspace: Fullscreen Pro Tools Track Header + Ruler + Waveform Canvas OR Compact Waveform Canvas */}
      <div className={isFullscreen ? 'flex-1 min-h-0 flex border border-zinc-800 rounded-md overflow-hidden bg-[#09090b]' : ''}>
        {isFullscreen && (
          /* Left Pro Tools Track Control Strip */
          <div className="w-[210px] shrink-0 bg-[#141417] border-r border-zinc-800 p-2.5 flex flex-col justify-between gap-2">
            <div className="space-y-2">
              <div className="h-[26px] flex items-center justify-between border-b border-zinc-800 pb-1">
                <span className="text-[11px] font-bold text-zinc-100 truncate">Audio 1</span>
                <span className="text-[9px] font-mono text-zinc-500 uppercase">24-bit WAV</span>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    if (phaseRef.current === 'recording') stopRecordingTemporarily();
                    else startRecording();
                  }}
                  title="Track Record Enable / Punch-In (F12 / Numpad 3)"
                  className={`px-2 py-1 rounded text-[10px] font-bold border cursor-pointer ${
                    phase === 'recording'
                      ? 'bg-red-600 border-red-400 text-white animate-pulse'
                      : 'bg-[#202024] border-zinc-700 text-red-400 hover:border-red-400'
                  }`}
                >
                  REC
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTrackSoloed((v) => {
                      const next = !v;
                      if (next && trackMutedRef.current) setTrackMuted(false);
                      return next;
                    });
                  }}
                  aria-pressed={trackSoloed}
                  title="Solo Track Monitoring"
                  className={`w-7 py-1 rounded text-[10px] font-bold border cursor-pointer ${
                    trackSoloed
                      ? 'bg-amber-400 border-amber-300 text-zinc-950'
                      : 'bg-[#202024] border-zinc-700 text-zinc-300 hover:border-zinc-500'
                  }`}
                >
                  S
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTrackMuted((v) => {
                      const next = !v;
                      if (next && trackSoloed) setTrackSoloed(false);
                      return next;
                    });
                  }}
                  aria-pressed={trackMuted}
                  title="Mute Track Playback"
                  className={`w-7 py-1 rounded text-[10px] font-bold border cursor-pointer ${
                    trackMuted
                      ? 'bg-amber-600 border-amber-400 text-white'
                      : 'bg-[#202024] border-zinc-700 text-zinc-300 hover:border-zinc-500'
                  }`}
                >
                  {trackMuted ? <VolumeX className="w-3 h-3 mx-auto" /> : 'M'}
                </button>
              </div>
              {availableInputs.length > 0 && (
                <div className="space-y-0.5 pt-1 border-t border-zinc-800/80">
                  <div className="flex items-center justify-between text-[9px] text-zinc-500">
                    <span>Input</span>
                    <span className="truncate max-w-[110px]" title={detectedEnvLabel}>
                      {detectedEnvLabel || 'Auto'}
                    </span>
                  </div>
                  <select
                    aria-label="Audio capture input source"
                    value={selectedInputDeviceId}
                    onChange={(e) => setSelectedInputDeviceId(e.target.value)}
                    disabled={phase === 'recording'}
                    className="w-full bg-[#09090b] border border-zinc-700 rounded px-1.5 py-0.5 text-[10px] text-zinc-200 truncate cursor-pointer"
                  >
                    <option value="">Auto ({detectedEnvLabel || 'Best Input'})</option>
                    {availableInputs
                      .filter((d) => !d.isLoopback)
                      .map((d) => (
                        <option key={d.deviceId || d.label} value={d.deviceId}>
                          {d.label}
                        </option>
                      ))}
                  </select>
                </div>
              )}

              <div className="space-y-1 pt-1 border-t border-zinc-800/80">
                <div className="flex items-center justify-between text-[10px] text-zinc-400">
                  <span>Clip Gain</span>
                  <span className="font-mono tabular-nums text-zinc-200">
                    {activeClipGainDb >= 0 ? `+${activeClipGainDb.toFixed(1)}` : activeClipGainDb.toFixed(1)} dB
                  </span>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={!hasAudio}
                    onClick={() => executeClipGainDelta(-2)}
                    className="flex-1 py-0.5 text-[10px] rounded bg-[#202024] border border-zinc-700 text-zinc-200 hover:border-zinc-500 disabled:opacity-40 cursor-pointer"
                  >
                    -2 dB
                  </button>
                  <button
                    type="button"
                    disabled={!hasAudio}
                    onClick={() => executeClipGainDelta(2)}
                    className="flex-1 py-0.5 text-[10px] rounded bg-[#202024] border border-zinc-700 text-zinc-200 hover:border-zinc-500 disabled:opacity-40 cursor-pointer"
                  >
                    +2 dB
                  </button>
                </div>
              </div>

              <div className="space-y-1 pt-1 border-t border-zinc-800/80">
                <div className="flex items-center justify-between text-[10px] text-zinc-400">
                  <span>Waveform Zoom</span>
                  <span className="font-mono tabular-nums text-zinc-200">{verticalGainZoom.toFixed(1)}x</span>
                </div>
                <input
                  type="range"
                  min={0.5}
                  max={3.5}
                  step={0.1}
                  value={verticalGainZoom}
                  aria-label="Vertical waveform zoom"
                  onChange={(e) => setVerticalGainZoom(Number(e.target.value))}
                  className="w-full h-1.5 accent-blue-400 cursor-pointer"
                />
              </div>

              <div className="flex items-center gap-1 pt-1">
                <button
                  type="button"
                  disabled={!hasAudio}
                  onClick={() => applyZoomFactor(1.4)}
                  title="Zoom In (T)"
                  className="flex-1 py-1 rounded bg-[#202024] border border-zinc-700 text-zinc-200 hover:border-zinc-500 disabled:opacity-40 cursor-pointer inline-flex items-center justify-center gap-1 text-[10px]"
                >
                  <ZoomIn className="w-3 h-3" />
                  <span>In</span>
                </button>
                <button
                  type="button"
                  disabled={!hasAudio}
                  onClick={() => applyZoomFactor(0.7)}
                  title="Zoom Out (R)"
                  className="flex-1 py-1 rounded bg-[#202024] border border-zinc-700 text-zinc-200 hover:border-zinc-500 disabled:opacity-40 cursor-pointer inline-flex items-center justify-center gap-1 text-[10px]"
                >
                  <ZoomOut className="w-3 h-3" />
                  <span>Out</span>
                </button>
              </div>
            </div>

            {/* Live Vertical Level Meter */}
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[9px] text-zinc-500 font-mono">
                <span>LEVEL</span>
                <span>{meterLevel > 0.01 ? `${(20 * Math.log10(meterLevel)).toFixed(0)} dBFS` : '-inf'}</span>
              </div>
              <div className="w-full h-2.5 bg-[#09090b] border border-zinc-800 rounded overflow-hidden">
                <div
                  style={{ width: `${Math.min(100, Math.round(meterLevel * 100))}%` }}
                  className={`h-full transition-[width] duration-75 ${
                    meterLevel > 0.88 ? 'bg-red-500' : meterLevel > 0.6 ? 'bg-amber-400' : 'bg-emerald-400'
                  }`}
                />
              </div>
            </div>
          </div>
        )}

        <div className={isFullscreen ? 'flex-1 min-w-0 flex flex-col min-h-0' : ''}>
          {isFullscreen && (
            <canvas
              ref={rulerCanvasRef}
              onClick={(e) => {
                const box = waveformBoxRef.current;
                if (!box || durationSec <= 0) return;
                const sec = xToTimeSec(e.clientX);
                playheadSecRef.current = sec;
                insertSampleRef.current = Math.round(sec * (sampleRateRef.current || 48000));
                setPlayheadSec(sec);
                drawRulerAndWaveform();
              }}
              className="w-full h-[26px] block cursor-pointer shrink-0 border-b border-zinc-800"
            />
          )}

          {/* Waveform Panel with Dynamic Pro Tools Mouse Cursors ALWAYS enabled (compact & fullscreen) */}
          <div
            ref={waveformBoxRef}
            onPointerMove={(e) => setHoverCursor(resolveHoverCursor(e.clientX, e.clientY))}
            onPointerEnter={(e) => setHoverCursor(resolveHoverCursor(e.clientX, e.clientY))}
            onPointerDown={handleWaveformPointerDown}
            onClick={handleWaveformClick}
            onContextMenu={handleWaveformContextMenu}
            style={{ cursor: effectiveCursor }}
            title={
              hasAudio
                ? 'Pro Tools Edit Window · Scroll to zoom · Drag edges/corners for Fades/Crossfades/Trim · Right-click for Cut/Crossfade/Delete'
                : 'Real-time waveform (max 10:00)'
            }
            className={`relative w-full ${
              isFullscreen ? 'flex-1 min-h-[180px]' : 'h-[72px] border border-zinc-800 rounded'
            } bg-[#09090b] overflow-hidden select-none`}
          >
            <canvas ref={canvasRef} className="w-full h-full block" />
            {!hasAudio && phase === 'idle' && (
              <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                <span className={`${isFullscreen ? 'text-xs' : 'text-[10px]'} text-zinc-500`}>
                  Press Record or Spacebar (max 10:00)
                </span>
              </div>
            )}
            {hasAudio && phase !== 'recording' && (
              <>
                {trimLeftPct >= -2 && trimLeftPct <= 102 && (
                  <div
                    role="slider"
                    aria-label="Trim start"
                    aria-valuemin={0}
                    aria-valuemax={Number(trimEndSec.toFixed(2))}
                    aria-valuenow={Number(trimStartSec.toFixed(2))}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      dragMovedRef.current = false;
                      dragStateRef.current = { kind: 'trimStart', baseline: captureCurrentSnapshot() };
                    }}
                    onClick={(e) => e.stopPropagation()}
                    style={{ left: `${trimLeftPct}%`, cursor: PT_CURSORS.trimLeft }}
                    title="Drag to trim audio start"
                    className="absolute top-0 bottom-0 w-2.5 -translate-x-1/2 z-10 flex flex-col items-center justify-between group"
                  >
                    <div className="w-0.5 h-full bg-zinc-200 group-hover:bg-white" />
                    <div className="absolute top-0 w-2.5 h-2.5 bg-zinc-200 group-hover:bg-white rounded-b-sm" />
                    <div className="absolute bottom-0 w-2.5 h-2.5 bg-zinc-200 group-hover:bg-white rounded-t-sm" />
                  </div>
                )}

                {trimRightPct >= -2 && trimRightPct <= 102 && (
                  <div
                    role="slider"
                    aria-label="Trim end"
                    aria-valuemin={Number(trimStartSec.toFixed(2))}
                    aria-valuemax={Number(durationSec.toFixed(2))}
                    aria-valuenow={Number(trimEndSec.toFixed(2))}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      dragMovedRef.current = false;
                      dragStateRef.current = { kind: 'trimEnd', baseline: captureCurrentSnapshot() };
                    }}
                    onClick={(e) => e.stopPropagation()}
                    style={{ left: `${trimRightPct}%`, cursor: PT_CURSORS.trimRight }}
                    title="Drag to trim audio end"
                    className="absolute top-0 bottom-0 w-2.5 -translate-x-1/2 z-10 flex flex-col items-center justify-between group"
                  >
                    <div className="w-0.5 h-full bg-zinc-200 group-hover:bg-white" />
                    <div className="absolute top-0 w-2.5 h-2.5 bg-zinc-200 group-hover:bg-white rounded-b-sm" />
                    <div className="absolute bottom-0 w-2.5 h-2.5 bg-zinc-200 group-hover:bg-white rounded-t-sm" />
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      {/* Scroll-zoom horizontal pan bar when zoomed in */}
      {hasAudio && zoom > 1.05 && durationSec > viewSpan && (
        <input
          type="range"
          min={0}
          max={Math.max(0.01, durationSec - viewSpan)}
          step={0.01}
          value={clampedViewStart}
          aria-label="Pan zoomed waveform"
          onChange={(e) => {
            const v = Number(e.target.value);
            viewStartSecRef.current = v;
            setViewStartSec(v);
            drawRulerAndWaveform();
          }}
          className="w-full h-1.5 accent-blue-400 cursor-pointer block shrink-0"
        />
      )}

      {!isFullscreen && hasAudio && (
        <div className="flex items-center justify-between text-[9px] font-mono tabular-nums text-zinc-400">
          <span>Kept: {fmtRecTime(trimmedDuration)}</span>
          <span>
            {fmtRecTime(trimStartSec)}–{fmtRecTime(trimEndSec || durationSec)}
          </span>
        </div>
      )}

      {aiCrossfading && (
        <div className="text-[10px] text-amber-300 leading-tight shrink-0">
          AI analyzing optimal click-free crossfade...
        </div>
      )}
      {statusNote && <div className="text-[10px] text-zinc-400 leading-tight shrink-0">{statusNote}</div>}

      {/* Transport Bar (compact & fullscreen) */}
      <div
        className={`flex items-center justify-between gap-1.5 ${
          isFullscreen ? 'bg-[#141417] border border-zinc-800 rounded-md px-3 py-2 shrink-0' : 'pt-0.5'
        }`}
      >
        <div className="flex items-center gap-1.5 shrink-0">
          {phase === 'paused' && (
            <button
              type="button"
              onClick={startRecording}
              aria-label="Resume or record over"
              title="Record / Punch-in from cursor (Ctrl+Spacebar / F12)"
              className="w-7 h-7 rounded-full border border-zinc-600 bg-[#202024] hover:border-red-400 flex items-center justify-center cursor-pointer"
            >
              <span className="w-2.5 h-2.5 rounded-full bg-red-500 block" />
            </button>
          )}
          <button
            type="button"
            onClick={handleScreenAudioToggleClick}
            aria-pressed={screenAudioArmed}
            aria-label="Screen Recording Audio Only"
            title={
              phase === 'recording' && activeCaptureMode === 'screen'
                ? 'Click to temporarily stop capturing screen audio'
                : screenAudioArmed
                ? 'Screen Recording Audio Only: ON (click Record or Ctrl+Spacebar)'
                : 'Screen Recording Audio Only (capture external PC/screen audio only)'
            }
            className={`w-7 h-7 rounded flex items-center justify-center cursor-pointer border ${
              screenAudioArmed
                ? 'border-red-500/60 text-zinc-100 bg-transparent'
                : 'border-zinc-700 text-zinc-300 hover:text-zinc-100 hover:border-zinc-500 bg-transparent'
            }`}
          >
            <ScreenAudioCaptureIcon active={screenAudioArmed} />
          </button>
          {isFullscreen && (
            <span className="text-[10px] text-zinc-400 ml-1 hidden sm:inline">
              {phase === 'recording'
                ? 'Recording… (Spacebar pauses)'
                : 'Enter commits Done · Spacebar Play/Stop · Square or X exits fullscreen'}
            </span>
          )}
        </div>

        <div className="flex items-center justify-center gap-2">
          {isFullscreen && hasAudio && (
            <button
              type="button"
              disabled={phase === 'recording'}
              onClick={() => {
                stopPlayback(0);
                playheadSecRef.current = 0;
                insertSampleRef.current = 0;
                setPlayheadSec(0);
                drawRulerAndWaveform();
              }}
              aria-label="Return to Start (Home)"
              title="Return to Start (Home)"
              className="w-7 h-7 rounded-full border border-zinc-700 bg-[#202024] text-zinc-300 hover:border-zinc-500 hover:text-white disabled:opacity-40 flex items-center justify-center cursor-pointer"
            >
              <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <rect x="4" y="4" width="3" height="16" />
                <polygon points="19,4 8,12 19,20" />
              </svg>
            </button>
          )}
          {phase === 'idle' && (
            <button
              type="button"
              onClick={startRecording}
              aria-label="Record Audio"
              title="Start recording (Spacebar or Ctrl+Spacebar or F12)"
              className="w-8 h-8 rounded-full border border-zinc-600 bg-[#202024] hover:border-red-400 flex items-center justify-center cursor-pointer"
            >
              <span className="w-3.5 h-3.5 rounded-full bg-red-500 block" />
            </button>
          )}
          {phase === 'recording' && (
            <button
              type="button"
              onClick={stopRecordingTemporarily}
              aria-label="Stop Recording"
              title="Stop recording temporarily (Spacebar)"
              className="w-8 h-8 rounded-full border border-[#6e6e70] bg-[#6e6e70] text-[#101012] hover:bg-zinc-300 flex items-center justify-center cursor-pointer"
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <rect x="5" y="5" width="14" height="14" rx="1.5" />
              </svg>
            </button>
          )}
          {phase === 'paused' && (
            <button
              type="button"
              onClick={togglePlayback}
              aria-label={isPlaying ? 'Stop Playback' : 'Play Recorded Audio'}
              title={isPlaying ? 'Stop playback (Spacebar)' : 'Play recorded audio (Spacebar)'}
              className={`w-8 h-8 rounded-full border flex items-center justify-center cursor-pointer ${
                isPlaying
                  ? 'bg-[#6e6e70] text-[#101012] border-[#6e6e70]'
                  : 'bg-[#202024] text-zinc-100 border-zinc-600 hover:bg-[#6e6e70] hover:text-[#101012] hover:border-[#6e6e70]'
              }`}
            >
              {isPlaying ? (
                <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <rect x="6" y="4" width="4" height="16" />
                  <rect x="14" y="4" width="4" height="16" />
                </svg>
              ) : (
                <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <polygon points="7,4 20,12 7,20" />
                </svg>
              )}
            </button>
          )}
        </div>

        <button
          type="button"
          disabled={!hasAudio || isEncoding}
          onClick={handleDone}
          aria-label="Done recording"
          title={hasAudio ? 'Save edited WAV to Audio References (Enter in Fullscreen)' : 'Record audio first'}
          className={`px-3 py-1 rounded text-[11px] font-semibold shrink-0 cursor-pointer ${
            hasAudio && !isEncoding
              ? 'bg-[#f4f3ef] text-[#101012] hover:bg-white'
              : 'bg-[#202024] text-zinc-500 border border-zinc-800 cursor-not-allowed'
          }`}
        >
          {isEncoding ? 'Saving...' : 'Done'}
        </button>
      </div>

      {/* Pro Tools DAW Right-Click Context Menu */}
      {contextMenu && (
        <div
          role="menu"
          aria-label="Audio edit menu"
          onClick={(e) => e.stopPropagation()}
          style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
          className="fixed z-[130] min-w-[170px] bg-[#18181b] border border-zinc-700 rounded shadow-2xl py-1 text-xs"
        >
          <button
            type="button"
            role="menuitem"
            disabled={!contextMenu.canCut}
            onClick={() => executeCutAt(contextMenu.clickSec)}
            className={`w-full px-2.5 py-1.5 flex items-center gap-2 text-left ${
              contextMenu.canCut
                ? 'text-zinc-100 hover:bg-zinc-800 cursor-pointer'
                : 'text-zinc-600 cursor-not-allowed'
            }`}
          >
            <Scissors className="w-3.5 h-3.5 shrink-0" />
            <span>Cut / Separate (B)</span>
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={!contextMenu.canCrossfade}
            title={
              contextMenu.canCrossfade
                ? 'AI auto-crossfade clips at this Cut'
                : 'Right-click directly on a Cut boundary to Crossfade'
            }
            onClick={() => {
              if (contextMenu.boundaryIndex !== null) {
                executeAiCrossfade(contextMenu.boundaryIndex);
              }
            }}
            className={`w-full px-2.5 py-1.5 flex items-center gap-2 text-left ${
              contextMenu.canCrossfade
                ? 'text-amber-300 hover:bg-zinc-800 cursor-pointer'
                : 'text-zinc-600 cursor-not-allowed'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5 shrink-0" />
            <span>Crossfade (F)</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setContextMenu(null);
              executeCopySelection();
            }}
            className="w-full px-2.5 py-1.5 flex items-center gap-2 text-left text-zinc-100 hover:bg-zinc-800 cursor-pointer"
          >
            <ClipboardCopy className="w-3.5 h-3.5 shrink-0" />
            <span>Copy (C)</span>
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={!hasClipboardClip}
            onClick={() => {
              setContextMenu(null);
              executePasteAtCursor();
            }}
            className={`w-full px-2.5 py-1.5 flex items-center gap-2 text-left ${
              hasClipboardClip
                ? 'text-zinc-100 hover:bg-zinc-800 cursor-pointer'
                : 'text-zinc-600 cursor-not-allowed'
            }`}
          >
            <ClipboardPaste className="w-3.5 h-3.5 shrink-0" />
            <span>Paste (V)</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setContextMenu(null);
              executeReverseSelectionOrClip();
            }}
            className="w-full px-2.5 py-1.5 flex items-center gap-2 text-left text-zinc-100 hover:bg-zinc-800 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5 shrink-0" />
            <span>Reverse</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setContextMenu(null);
              executeNormalizeSelectionOrClip();
            }}
            className="w-full px-2.5 py-1.5 flex items-center gap-2 text-left text-zinc-100 hover:bg-zinc-800 cursor-pointer"
          >
            <Magnet className="w-3.5 h-3.5 shrink-0" />
            <span>Normalize</span>
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={!contextMenu.canDelete}
            onClick={() => {
              if (contextMenu.clipIndex !== null) {
                executeDeleteClip(contextMenu.clipIndex);
              }
            }}
            className={`w-full px-2.5 py-1.5 flex items-center gap-2 text-left ${
              contextMenu.canDelete
                ? 'text-red-400 hover:bg-zinc-800 cursor-pointer'
                : 'text-zinc-600 cursor-not-allowed'
            }`}
          >
            <Trash2 className="w-3.5 h-3.5 shrink-0" />
            <span>Delete Clip</span>
          </button>
        </div>
      )}
    </div>
  );
};
