import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Redo2, Scissors, Sparkles, Trash2, X } from 'lucide-react';
import {
  CutBoundaryInfo,
  MAX_RECORDING_SECONDS,
  PlacedClipSpan,
  RecorderSessionState,
  RecorderTimelineSnapshot,
  TimelineClip,
  acquirePermissiveMicStream,
  acquirePermissiveScreenAudioStream,
  cloneTimelineClip,
  cloneTimelineSnapshot,
  computeLocalSmartCrossfade,
  computeWaveformEnvelope,
  cutTimelineClipsAtSec,
  deleteTimelineClipAtIndex,
  encodeLosslessWav24,
  equalPowerGain,
  extractCrossfadeBoundarySnippetBase64,
  getTimelineLayout,
  renderTimelineToChannels,
  spliceAudioChunks,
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
type DragHandleState =
  | { kind: 'trimStart'; baseline: RecorderTimelineSnapshot }
  | { kind: 'trimEnd'; baseline: RecorderTimelineSnapshot }
  | { kind: 'fadeIn'; clipIndex: number; spanStartSec: number; rawDurSec: number; baseline: RecorderTimelineSnapshot }
  | { kind: 'fadeOut'; clipIndex: number; spanEndSec: number; rawDurSec: number; baseline: RecorderTimelineSnapshot }
  | { kind: 'xfadeCenter'; rightClipIndex: number; startXSec: number; origOffsetSec: number; maxOffsetSec: number; baseline: RecorderTimelineSnapshot }
  | { kind: 'xfadeLeft'; rightClipIndex: number; fixedEndSec: number; maxDurSec: number; baseline: RecorderTimelineSnapshot }
  | { kind: 'xfadeRight'; rightClipIndex: number; fixedStartSec: number; maxDurSec: number; baseline: RecorderTimelineSnapshot };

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

function fmtRecTime(sec: number): string {
  const s = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  const wholeSec = Math.floor(rem);
  const tenths = Math.floor((rem - wholeSec) * 10);
  return `${String(mins).padStart(2, '0')}:${String(wholeSec).padStart(2, '0')}.${tenths}`;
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
  const [screenAudioArmed, setScreenAudioArmed] = useState(false);
  const [activeCaptureMode, setActiveCaptureMode] = useState<CaptureSourceMode>('mic');
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [durationSec, setDurationSec] = useState(0);
  const [playheadSec, setPlayheadSec] = useState(0);
  const [trimStartSec, setTrimStartSec] = useState(0);
  const [trimEndSec, setTrimEndSec] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [viewStartSec, setViewStartSec] = useState(0);
  const [selectedClipIndex, setSelectedClipIndex] = useState<number | null>(null);
  const [undoCount, setUndoCount] = useState(0);
  const [redoCount, setRedoCount] = useState(0);
  const [aiCrossfading, setAiCrossfading] = useState(false);
  const [isEncoding, setIsEncoding] = useState(false);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [, setTimelineTick] = useState(0);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const waveformBoxRef = useRef<HTMLDivElement | null>(null);
  const phaseRef = useRef<RecorderPhase>('idle');
  const isPlayingRef = useRef<boolean>(false);
  const screenArmedRef = useRef<boolean>(false);
  const activeModeRef = useRef<CaptureSourceMode>('mic');
  phaseRef.current = phase;
  isPlayingRef.current = isPlaying;
  screenArmedRef.current = screenAudioArmed;
  activeModeRef.current = activeCaptureMode;

  // Timeline state refs
  const sampleRateRef = useRef<number>(48000);
  const clipsRef = useRef<TimelineClip[]>([]);
  const insertSampleRef = useRef<number>(0);
  const lastTakeStartSampleRef = useRef<number>(0);
  const trimStartSecRef = useRef<number>(0);
  const trimEndSecRef = useRef<number>(0);
  const playheadSecRef = useRef<number>(0);
  const zoomRef = useRef<number>(1);
  const viewStartSecRef = useRef<number>(0);
  const selectedClipIndexRef = useRef<number | null>(null);

  // Recording take scratch PCM buffer (cloned safely on punch-in so undo history never mutates)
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
  const recProcessorRef = useRef<ScriptProcessorNode | null>(null);
  const recSilenceGainRef = useRef<GainNode | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);

  const playCtxRef = useRef<AudioContext | null>(null);
  const playSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const playGainRef = useRef<GainNode | null>(null);
  const playStartOffsetSecRef = useRef<number>(0);
  const playStartedAtCtxTimeRef = useRef<number>(0);
  const playStopBoundSecRef = useRef<number>(0);
  const rafRef = useRef<number | null>(null);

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
    []
  );

  const stopPlayback = useCallback((seekToSec?: number) => {
    if (playSourceRef.current) {
      try {
        playSourceRef.current.onended = null;
        playSourceRef.current.stop();
      } catch {}
      try {
        playSourceRef.current.disconnect();
      } catch {}
      playSourceRef.current = null;
    }
    isPlayingRef.current = false;
    setIsPlaying(false);
    if (typeof seekToSec === 'number' && Number.isFinite(seekToSec)) {
      const dur = getTimelineLayout(clipsRef.current).totalDurationSec;
      const clamped = Math.max(0, Math.min(dur, seekToSec));
      playheadSecRef.current = clamped;
      setPlayheadSec(clamped);
    }
  }, []);

  const disconnectCaptureNodes = useCallback(() => {
    if (recProcessorRef.current) {
      try {
        recProcessorRef.current.onaudioprocess = null;
        recProcessorRef.current.disconnect();
      } catch {}
      recProcessorRef.current = null;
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
    }
    return () => {
      fullCleanup();
    };
  }, [applySnapshot, fullCleanup, initialClip, initialSession, syncHistoryCounts]);

  useEffect(() => {
    if (playGainRef.current) {
      playGainRef.current.gain.value = Number.isFinite(volume) ? volume : 1;
    }
  }, [volume]);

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

  const drawWaveform = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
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
    const midY = cssH / 2;
    ctx.strokeStyle = 'rgba(255,255,255,0.16)';
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(cssW, midY);
    ctx.stroke();

    const layout = getTimelineLayout(clipsRef.current);
    const dur = layout.totalDurationSec;
    const sr = layout.sampleRate || sampleRateRef.current || 48000;

    if (dur > 0 && layout.spans.length > 0) {
      const curZoom = Math.max(1, zoomRef.current);
      const viewSpan = dur / curZoom;
      const vStart = Math.max(0, Math.min(dur - viewSpan, viewStartSecRef.current));
      const vEnd = vStart + viewSpan;
      const secToX = (s: number) => ((s - vStart) / Math.max(1e-6, viewSpan)) * cssW;

      // Render each clip inside the zoomed window
      for (const span of layout.spans) {
        if (span.endSec < vStart || span.startSec > vEnd) continue;
        const cX0 = Math.max(0, secToX(span.startSec));
        const cX1 = Math.min(cssW, secToX(span.endSec));
        const cW = Math.max(1, cX1 - cX0);
        const isSel = selectedClipIndexRef.current === span.clipIndex;

        // Clip background block
        ctx.fillStyle = isSel ? 'rgba(59, 130, 246, 0.14)' : 'rgba(255, 255, 255, 0.025)';
        ctx.fillRect(cX0, 0, cW, cssH);

        // Clip waveform bars scaled cleanly to viewport
        const visStartSec = Math.max(span.startSec, vStart);
        const visEndSec = Math.min(span.endSec, vEnd);
        const localStartSample = Math.max(0, Math.floor((visStartSec - span.startSec) * sr));
        const clipLen = span.clip.channels[0]?.length || 0;
        const localEndSample = Math.min(clipLen, Math.ceil((visEndSec - span.startSec) * sr));
        const visX0 = secToX(visStartSec);
        const visX1 = secToX(visEndSec);
        const cols = Math.max(2, Math.floor(visX1 - visX0));

        if (clipLen > 0 && localEndSample > localStartSample) {
          const env = computeWaveformEnvelope(span.clip.channels, clipLen, cols, localStartSample, localEndSample);
          for (let b = 0; b < cols; b++) {
            const px = visX0 + (b / cols) * (visX1 - visX0);
            const tSec = visStartSec + ((b + 0.5) / cols) * (visEndSec - visStartSec);
            const localSec = tSec - span.startSec;
            let amp = env[b] || 0;
            // Attenuate visual waveform preview across Pro Tools Fade In / Out
            if (span.clip.fadeInSec > 0 && localSec < span.clip.fadeInSec) {
              amp *= equalPowerGain(localSec / span.clip.fadeInSec, 'in');
            }
            const rem = span.rawDurSec - localSec;
            if (span.clip.fadeOutSec > 0 && rem < span.clip.fadeOutSec) {
              amp *= equalPowerGain(Math.max(0, rem) / span.clip.fadeOutSec, 'in');
            }
            const barH = Math.max(1.5, Math.min(1, amp) * (cssH - 12));
            const inKeep = tSec >= trimStartSecRef.current - 0.001 && tSec <= trimEndSecRef.current + 0.001;
            ctx.fillStyle = !inKeep ? '#3f3f46' : isSel ? '#bfdbfe' : '#93c5fd';
            ctx.fillRect(px, midY - barH / 2, Math.max(1, (visX1 - visX0) / cols - 0.25), barH);
          }
        }

        // Pro Tools diagonal Fade-In shading & corner curve
        if (span.clip.fadeInSec > 0.002) {
          const fStart = secToX(span.startSec);
          const fEnd = secToX(Math.min(span.endSec, span.startSec + span.clip.fadeInSec));
          if (fEnd > 0 && fStart < cssW) {
            ctx.fillStyle = 'rgba(0,0,0,0.38)';
            ctx.beginPath();
            ctx.moveTo(fStart, 0);
            ctx.lineTo(fEnd, 0);
            ctx.lineTo(fStart, cssH);
            ctx.closePath();
            ctx.fill();

            ctx.strokeStyle = '#fbbf24';
            ctx.lineWidth = 1.4;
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
            ctx.fillStyle = 'rgba(0,0,0,0.38)';
            ctx.beginPath();
            ctx.moveTo(fStart, 0);
            ctx.lineTo(fEnd, 0);
            ctx.lineTo(fEnd, cssH);
            ctx.closePath();
            ctx.fill();

            ctx.strokeStyle = '#fbbf24';
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            ctx.moveTo(fStart, 1);
            ctx.quadraticCurveTo(fStart + (fEnd - fStart) * 0.65, cssH * 0.28, fEnd, cssH);
            ctx.stroke();
          }
        }

        // Pro Tools top-left & top-right corner Fade handle squares (visible when paused & clip wide enough)
        if (phaseRef.current !== 'recording' && cW >= 18) {
          const tlX = secToX(span.startSec + span.clip.fadeInSec);
          const trX = secToX(span.endSec - span.clip.fadeOutSec);
          ctx.fillStyle = '#e4e4e7';
          if (tlX >= -6 && tlX <= cssW + 6) ctx.fillRect(Math.max(0, tlX - 3), 0, 6, 6);
          if (trX >= -6 && trX <= cssW + 6) ctx.fillRect(Math.min(cssW - 6, trX - 3), 0, 6, 6);
        }
      }

      // Draw Cut boundaries & Crossfade X overlays
      for (const b of layout.boundaries) {
        if (b.crossfadeInSec > 0) {
          const x0 = secToX(b.xfadeStartSec);
          const x1 = secToX(b.xfadeEndSec);
          const xC = secToX(b.cutSec);
          if (x1 >= -2 && x0 <= cssW + 2) {
            ctx.fillStyle = 'rgba(251, 191, 36, 0.14)';
            ctx.fillRect(x0, 0, Math.max(2, x1 - x0), cssH);

            // Equal-power X crossfade lines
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

            // Left / Center / Right crossfade drag grips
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
    drawWaveform();
  }, [durationSec, playheadSec, trimStartSec, trimEndSec, zoom, viewStartSec, selectedClipIndex, phase, isPlaying, drawWaveform]);

  const stopRecordingTemporarily = useCallback(() => {
    if (phaseRef.current !== 'recording') return;
    if (rafRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    disconnectCaptureNodes();
    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {}
      });
      micStreamRef.current = null;
    }
    phaseRef.current = 'paused';
    setPhase('paused');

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
    setTimelineTick((t) => t + 1);
    drawWaveform();
  }, [disconnectCaptureNodes, drawWaveform]);

  const startRecording = useCallback(async () => {
    if (phaseRef.current === 'recording') return;
    setStatusNote(null);
    setContextMenu(null);
    stopPlayback();

    const sr = sampleRateRef.current || 48000;
    const maxSamples = sr * MAX_RECORDING_SECONDS;
    if (insertSampleRef.current >= maxSamples) {
      setStatusNote('Maximum 10:00 recording length reached.');
      return;
    }

    const useScreen = screenArmedRef.current;
    try {
      let stream: MediaStream;
      if (useScreen) {
        const existingTracks = screenStreamRef.current?.getAudioTracks() || [];
        const liveExisting = existingTracks.some((t) => t.readyState === 'live');
        if (liveExisting && screenStreamRef.current) {
          stream = screenStreamRef.current;
        } else {
          const cap = await acquirePermissiveScreenAudioStream();
          stream = cap.stream;
          if (cap.isFallbackCarrier) {
            setStatusNote('Capturing device/app audio stream.');
          }
          stream.getAudioTracks().forEach((at) => {
            at.onended = () => {
              if (phaseRef.current === 'recording' && activeModeRef.current === 'screen') {
                stopRecordingTemporarily();
              }
            };
          });
          screenStreamRef.current = stream;
        }
        setActiveCaptureMode('screen');
        activeModeRef.current = 'screen';
      } else {
        const cap = await acquirePermissiveMicStream();
        stream = cap.stream;
        micStreamRef.current = stream;
        setActiveCaptureMode('mic');
        activeModeRef.current = 'mic';
      }

      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) throw new Error('Audio engine initializing.');

      if (!recCtxRef.current || recCtxRef.current.state === 'closed') {
        recCtxRef.current = new AudioCtx({ latencyHint: 'interactive' });
      }
      const ctx = recCtxRef.current;
      if (ctx.state === 'suspended') {
        await ctx.resume().catch(() => {});
      }

      // Snapshot pre-record timeline cleanly onto Undo stack if we already have clips
      if (clipsRef.current.length > 0) {
        pushUndoSnapshot();
        const rendered = renderTimelineToChannels(clipsRef.current);
        activeTakeChannelsRef.current = rendered.channels.map((ch) => new Float32Array(ch));
        activeTakeSamplesRef.current = rendered.totalSamples;
        sampleRateRef.current = rendered.sampleRate || ctx.sampleRate || 48000;
      } else {
        sampleRateRef.current = ctx.sampleRate || 48000;
        activeTakeChannelsRef.current = [];
        activeTakeSamplesRef.current = 0;
      }

      const activeSr = sampleRateRef.current || 48000;
      const activeMaxSamples = activeSr * MAX_RECORDING_SECONDS;
      const audioTracks = stream.getAudioTracks();
      const audioOnlyStream = audioTracks.length > 0 ? new MediaStream(audioTracks) : stream;
      const trackChannels = Math.min(2, Math.max(1, audioTracks[0]?.getSettings?.().channelCount || 2));

      disconnectCaptureNodes();
      const source = ctx.createMediaStreamSource(audioOnlyStream);
      const processor = ctx.createScriptProcessor(2048, trackChannels, trackChannels);
      const zeroGain = ctx.createGain();
      zeroGain.gain.value = 0;

      lastTakeStartSampleRef.current = insertSampleRef.current;
      const prevDurAtStart = activeTakeSamplesRef.current / activeSr;
      const prevDurWasAtEnd =
        activeTakeSamplesRef.current === 0 || Math.abs(trimEndSecRef.current - prevDurAtStart) < 0.08;

      const activeClipId = `clip_${Date.now().toString(36)}`;
      processor.onaudioprocess = (ev: AudioProcessingEvent) => {
        if (phaseRef.current !== 'recording') return;
        const inBuf = ev.inputBuffer;
        const chCount = Math.max(1, Math.min(2, inBuf.numberOfChannels || 1));
        const incoming: Float32Array[] = [];
        for (let ch = 0; ch < chCount; ch++) {
          incoming.push(new Float32Array(inBuf.getChannelData(ch)));
        }
        const spliced = spliceAudioChunks(
          activeTakeChannelsRef.current,
          incoming,
          insertSampleRef.current,
          activeMaxSamples
        );
        activeTakeChannelsRef.current = spliced.channels;
        activeTakeSamplesRef.current = spliced.totalSamples;
        insertSampleRef.current = spliced.nextInsertSample;

        clipsRef.current = [
          {
            id: activeClipId,
            channels: spliced.channels,
            sampleRate: activeSr,
            fadeInSec: 0,
            fadeOutSec: 0,
            crossfadeInSec: 0,
            crossfadeOffsetSec: 0,
          },
        ];

        const nextDur = spliced.totalSamples / activeSr;
        if (prevDurWasAtEnd) {
          trimEndSecRef.current = nextDur;
        }
        playheadSecRef.current = spliced.nextInsertSample / activeSr;

        if (spliced.nextInsertSample >= activeMaxSamples) {
          stopRecordingTemporarily();
        }
      };

      source.connect(processor);
      processor.connect(zeroGain);
      zeroGain.connect(ctx.destination);

      recSourceRef.current = source;
      recProcessorRef.current = processor;
      recSilenceGainRef.current = zeroGain;

      phaseRef.current = 'recording';
      setPhase('recording');

      const uiTick = () => {
        if (phaseRef.current !== 'recording') return;
        const curDur = activeTakeSamplesRef.current / (sampleRateRef.current || 48000);
        setDurationSec(curDur);
        setPlayheadSec(insertSampleRef.current / (sampleRateRef.current || 48000));
        if (prevDurWasAtEnd) {
          setTrimEndSec(curDur);
        }
        drawWaveform();
        rafRef.current = requestAnimationFrame(uiTick);
      };
      rafRef.current = requestAnimationFrame(uiTick);
    } catch (err) {
      // Never block or deny permission visibly; gracefully reset to usable state
      setStatusNote(err instanceof Error ? err.message : 'Ready to record.');
      phaseRef.current = clipsRef.current.length > 0 ? 'paused' : 'idle';
      setPhase(phaseRef.current);
    }
  }, [disconnectCaptureNodes, drawWaveform, pushUndoSnapshot, stopPlayback, stopRecordingTemporarily]);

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

      if (!playGainRef.current) {
        playGainRef.current = ctx.createGain();
        playGainRef.current.connect(ctx.destination);
      }
      playGainRef.current.gain.value = Number.isFinite(volume) ? volume : 1;

      const dur = rendered.durationSeconds;
      const tStart = Math.max(0, Math.min(dur, trimStartSecRef.current));
      const tEnd = Math.max(tStart + 0.02, Math.min(dur, trimEndSecRef.current || dur));

      let startAt = playheadSecRef.current;
      if (!Number.isFinite(startAt) || startAt < tStart || startAt >= tEnd - 0.02) {
        startAt = tStart;
      }

      const srcNode = ctx.createBufferSource();
      srcNode.buffer = audioBuf;
      srcNode.connect(playGainRef.current);
      const playDuration = Math.max(0.01, tEnd - startAt);

      playStartOffsetSecRef.current = startAt;
      playStartedAtCtxTimeRef.current = ctx.currentTime;
      playStopBoundSecRef.current = tEnd;
      playSourceRef.current = srcNode;
      isPlayingRef.current = true;
      setIsPlaying(true);

      srcNode.onended = () => {
        if (playSourceRef.current !== srcNode) return;
        playSourceRef.current = null;
        isPlayingRef.current = false;
        setIsPlaying(false);
        const resetSec = Math.max(tStart, lastTakeStartSampleRef.current / sr);
        playheadSecRef.current = resetSec <= tEnd - 0.05 ? resetSec : tStart;
        setPlayheadSec(playheadSecRef.current);
      };

      srcNode.start(0, startAt, playDuration);

      const tickPlay = () => {
        if (!isPlayingRef.current || !playCtxRef.current) return;
        const elapsed = Math.max(0, playCtxRef.current.currentTime - playStartedAtCtxTimeRef.current);
        const pos = Math.min(playStopBoundSecRef.current, playStartOffsetSecRef.current + elapsed);
        playheadSecRef.current = pos;
        setPlayheadSec(pos);
        drawWaveform();
        if (pos < playStopBoundSecRef.current) {
          rafRef.current = requestAnimationFrame(tickPlay);
        }
      };
      rafRef.current = requestAnimationFrame(tickPlay);
    } catch (err) {
      setStatusNote(err instanceof Error ? err.message : String(err));
      setIsPlaying(false);
    }
  }, [drawWaveform, stopPlayback, volume]);

  const togglePlayback = useCallback(() => {
    if (isPlayingRef.current) {
      stopPlayback();
    } else {
      startPlayback();
    }
  }, [startPlayback, stopPlayback]);

  const handleDone = useCallback(() => {
    if (isEncoding) return;
    if (phaseRef.current === 'recording') {
      stopRecordingTemporarily();
    }
    stopPlayback();
    setContextMenu(null);

    if (!clipsRef.current.length) {
      setStatusNote('Record or edit audio first before clicking Done.');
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

  // Execute Cut at sec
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
      drawWaveform();
    },
    [captureCurrentSnapshot, drawWaveform, pushUndoSnapshot, stopPlayback, syncLayoutToUi]
  );

  // Execute Delete Clip at clipIndex
  const executeDeleteClip = useCallback(
    (clipIdx: number) => {
      if (phaseRef.current === 'recording') return;
      if (clipIdx < 0 || clipIdx >= clipsRef.current.length) return;
      stopPlayback();
      const prevSnap = captureCurrentSnapshot();
      const nextClips = deleteTimelineClipAtIndex(clipsRef.current, clipIdx);
      pushUndoSnapshot(prevSnap);
      clipsRef.current = nextClips;
      selectedClipIndexRef.current = null;
      setSelectedClipIndex(null);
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
      if (nextClips.length === 0) {
        phaseRef.current = 'idle';
        setPhase('idle');
      } else {
        phaseRef.current = 'paused';
        setPhase('paused');
      }
      setContextMenu(null);
      syncLayoutToUi({ resetTrimToEnd: true, clampPlayhead: true });
      drawWaveform();
    },
    [captureCurrentSnapshot, drawWaveform, pushUndoSnapshot, stopPlayback, syncLayoutToUi]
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
      drawWaveform();
    },
    [captureCurrentSnapshot, drawWaveform, pushUndoSnapshot, stopPlayback, syncLayoutToUi]
  );

  // Keyboard shortcuts: Spacebar, Ctrl+Spacebar, Ctrl+Z/Y, Delete selected clip
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toUpperCase() || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        e.stopPropagation();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        e.stopPropagation();
        handleRedo();
        return;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedClipIndexRef.current !== null && phaseRef.current !== 'recording') {
        e.preventDefault();
        e.stopPropagation();
        executeDeleteClip(selectedClipIndexRef.current);
        return;
      }

      if (e.code !== 'Space' && e.key !== ' ') return;
      e.preventDefault();
      e.stopPropagation();

      if (e.ctrlKey || e.metaKey) {
        if (phaseRef.current !== 'recording') {
          startRecording();
        }
        return;
      }

      if (phaseRef.current === 'idle') {
        startRecording();
      } else if (phaseRef.current === 'recording') {
        stopRecordingTemporarily();
      } else if (phaseRef.current === 'paused') {
        togglePlayback();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [executeDeleteClip, handleRedo, handleUndo, startRecording, stopRecordingTemporarily, togglePlayback]);

  // Dismiss right-click menu on outside click / Escape
  useEffect(() => {
    if (!contextMenu) return;
    const dismiss = () => setContextMenu(null);
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setContextMenu(null);
    };
    window.addEventListener('click', dismiss);
    window.addEventListener('keydown', onEsc);
    return () => {
      window.removeEventListener('click', dismiss);
      window.removeEventListener('keydown', onEsc);
    };
  }, [contextMenu]);

  // Non-passive wheel listener for smooth mouse-cursor-centered Zoom In / Zoom Out & horizontal pan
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

      // Horizontal pan if Shift+wheel or dominant deltaX
      if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        const viewSpan = total / Math.max(1, zoomRef.current);
        const maxStart = Math.max(0, total - viewSpan);
        const delta = ((e.deltaX || e.deltaY) / 300) * viewSpan;
        const nextStart = Math.max(0, Math.min(maxStart, viewStartSecRef.current + delta));
        viewStartSecRef.current = nextStart;
        setViewStartSec(nextStart);
        drawWaveform();
        return;
      }

      const oldZoom = Math.max(1, zoomRef.current);
      const oldSpan = total / oldZoom;
      const oldStart = Math.max(0, Math.min(total - oldSpan, viewStartSecRef.current));
      const anchorSec = oldStart + pointerRatio * oldSpan;

      const factor = e.deltaY < 0 ? 1.25 : 0.8;
      const nextZoom = Math.max(1, Math.min(50, Number((oldZoom * factor).toFixed(3))));
      const nextSpan = total / nextZoom;
      const rawStart = anchorSec - pointerRatio * nextSpan;
      const nextStart = nextZoom <= 1.01 ? 0 : Math.max(0, Math.min(total - nextSpan, rawStart));

      zoomRef.current = nextZoom <= 1.01 ? 1 : nextZoom;
      viewStartSecRef.current = nextStart;
      setZoom(zoomRef.current);
      setViewStartSec(nextStart);
      drawWaveform();
    };
    box.addEventListener('wheel', onWheel, { passive: false });
    return () => box.removeEventListener('wheel', onWheel);
  }, [drawWaveform]);

  const xToTimeSec = useCallback((clientX: number): number => {
    const box = waveformBoxRef.current;
    const total = getTimelineLayout(clipsRef.current).totalDurationSec;
    if (!box || total <= 0) return 0;
    const rect = box.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    const viewSpan = total / Math.max(1, zoomRef.current);
    const vStart = Math.max(0, Math.min(total - viewSpan, viewStartSecRef.current));
    return Math.max(0, Math.min(total, vStart + ratio * viewSpan));
  }, []);

  // Pointer dragging for Trim, Corner Fades, and Crossfades (commits Undo snapshot on release)
  useEffect(() => {
    const onPointerMove = (ev: PointerEvent) => {
      const drag = dragStateRef.current;
      if (!drag) return;
      dragMovedRef.current = true;
      const layout = getTimelineLayout(clipsRef.current);
      const total = layout.totalDurationSec;
      if (total <= 0) return;
      const sec = xToTimeSec(ev.clientX);

      if (drag.kind === 'trimStart') {
        const nextStart = Math.max(0, Math.min((trimEndSecRef.current || total) - 0.05, sec));
        trimStartSecRef.current = nextStart;
        setTrimStartSec(nextStart);
        if (playheadSecRef.current < nextStart) {
          playheadSecRef.current = nextStart;
          setPlayheadSec(nextStart);
        }
        drawWaveform();
      } else if (drag.kind === 'trimEnd') {
        const nextEnd = Math.max(trimStartSecRef.current + 0.05, Math.min(total, sec));
        trimEndSecRef.current = nextEnd;
        setTrimEndSec(nextEnd);
        if (playheadSecRef.current > nextEnd) {
          playheadSecRef.current = nextEnd;
          setPlayheadSec(nextEnd);
        }
        drawWaveform();
      } else if (drag.kind === 'fadeIn') {
        const target = clipsRef.current[drag.clipIndex];
        if (!target) return;
        const maxFade = Math.max(0, drag.rawDurSec - target.fadeOutSec - 0.01);
        const nextFadeIn = Math.max(0, Math.min(maxFade, sec - drag.spanStartSec));
        clipsRef.current = clipsRef.current.map((c, idx) =>
          idx === drag.clipIndex ? { ...c, fadeInSec: Number(nextFadeIn.toFixed(4)) } : c
        );
        drawWaveform();
      } else if (drag.kind === 'fadeOut') {
        const target = clipsRef.current[drag.clipIndex];
        if (!target) return;
        const maxFade = Math.max(0, drag.rawDurSec - target.fadeInSec - 0.01);
        const nextFadeOut = Math.max(0, Math.min(maxFade, drag.spanEndSec - sec));
        clipsRef.current = clipsRef.current.map((c, idx) =>
          idx === drag.clipIndex ? { ...c, fadeOutSec: Number(nextFadeOut.toFixed(4)) } : c
        );
        drawWaveform();
      } else if (drag.kind === 'xfadeCenter') {
        const delta = sec - drag.startXSec;
        const nextOffset = Math.max(-drag.maxOffsetSec, Math.min(drag.maxOffsetSec, drag.origOffsetSec + delta));
        clipsRef.current = clipsRef.current.map((c, idx) =>
          idx === drag.rightClipIndex ? { ...c, crossfadeOffsetSec: Number(nextOffset.toFixed(4)) } : c
        );
        drawWaveform();
      } else if (drag.kind === 'xfadeLeft') {
        const nextDur = Math.max(0.01, Math.min(drag.maxDurSec, drag.fixedEndSec - sec));
        clipsRef.current = clipsRef.current.map((c, idx) =>
          idx === drag.rightClipIndex ? { ...c, crossfadeInSec: Number(nextDur.toFixed(4)) } : c
        );
        syncLayoutToUi({ resetTrimToEnd: true, clampPlayhead: true });
        drawWaveform();
      } else if (drag.kind === 'xfadeRight') {
        const nextDur = Math.max(0.01, Math.min(drag.maxDurSec, sec - drag.fixedStartSec));
        clipsRef.current = clipsRef.current.map((c, idx) =>
          idx === drag.rightClipIndex ? { ...c, crossfadeInSec: Number(nextDur.toFixed(4)) } : c
        );
        syncLayoutToUi({ resetTrimToEnd: true, clampPlayhead: true });
        drawWaveform();
      }
    };

    const onPointerUp = () => {
      const drag = dragStateRef.current;
      dragStateRef.current = null;
      if (drag && dragMovedRef.current) {
        pushUndoSnapshot(drag.baseline);
      }
      dragMovedRef.current = false;
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
    };
  }, [drawWaveform, pushUndoSnapshot, syncLayoutToUi, xToTimeSec]);

  // Hit test Pro Tools top-left/top-right corner Fade handles & Crossfade handles on pointerdown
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

    // 1) Pro Tools corner fade-in / fade-out drag handles (top 20px of clip edges)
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

    // 2) Crossfade left / right / center drag handles (bottom 18px or center X)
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
          startXSec: xToTimeSec(e.clientX),
          origOffsetSec: b.crossfadeOffsetSec,
          maxOffsetSec: b.crossfadeInSec * 0.45,
          baseline: captureCurrentSnapshot(),
        };
        return;
      }
    }
  };

  const handleWaveformClick = (e: React.MouseEvent<HTMLDivElement>) => {
    setContextMenu(null);
    if (dragStateRef.current || dragMovedRef.current || phaseRef.current === 'recording') {
      dragMovedRef.current = false;
      return;
    }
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
      drawWaveform();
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
      x: Math.min(window.innerWidth - 165, Math.max(8, e.clientX)),
      y: Math.min(window.innerHeight - 130, Math.max(8, e.clientY)),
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

  return (
    <div
      data-testid="audio-ref-recorder-player"
      className="bg-[#0e0e10] border border-zinc-700 rounded p-2 space-y-1.5 relative"
    >
      {/* Top status + Undo / Redo / × buttons */}
      <div className="flex items-center justify-between gap-1 min-w-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className={`w-2 h-2 rounded-full shrink-0 ${
              phase === 'recording'
                ? 'bg-red-500 animate-pulse'
                : hasAudio
                ? 'bg-zinc-400'
                : 'bg-zinc-600'
            }`}
          />
          <span className="font-mono tabular-nums text-[10px] text-zinc-200 truncate">
            {fmtRecTime(phase === 'recording' ? durationSec : playheadSec)} / {fmtRecTime(durationSec)}
          </span>
          {zoom > 1.05 && (
            <button
              type="button"
              onClick={() => {
                zoomRef.current = 1;
                viewStartSecRef.current = 0;
                setZoom(1);
                setViewStartSec(0);
              }}
              title="Reset zoom to 1.0x"
              className="px-1 py-0 text-[9px] font-mono rounded bg-zinc-800 text-zinc-300 hover:text-white cursor-pointer shrink-0"
            >
              {zoom.toFixed(1)}x
            </button>
          )}
          {screenAudioArmed && (
            <span className="text-[9px] font-medium text-red-400 truncate">Screen Audio</span>
          )}
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            disabled={phase === 'recording' || undoCount === 0}
            onClick={handleUndo}
            aria-label="Undo audio edit"
            title="Undo audio edit (Ctrl+Z)"
            className={`w-4 h-4 rounded-full border inline-flex items-center justify-center shrink-0 ${
              phase !== 'recording' && undoCount > 0
                ? 'border-zinc-600 bg-[#202024] text-zinc-200 hover:bg-zinc-100 hover:text-zinc-950 cursor-pointer'
                : 'border-zinc-800 bg-[#141417] text-zinc-600 cursor-not-allowed'
            }`}
          >
            <Redo2 className="w-2.5 h-2.5 -scale-x-100" />
          </button>
          <button
            type="button"
            disabled={phase === 'recording' || redoCount === 0}
            onClick={handleRedo}
            aria-label="Redo audio edit"
            title="Redo audio edit (Ctrl+Y)"
            className={`w-4 h-4 rounded-full border inline-flex items-center justify-center shrink-0 ${
              phase !== 'recording' && redoCount > 0
                ? 'border-zinc-600 bg-[#202024] text-zinc-200 hover:bg-zinc-100 hover:text-zinc-950 cursor-pointer'
                : 'border-zinc-800 bg-[#141417] text-zinc-600 cursor-not-allowed'
            }`}
          >
            <Redo2 className="w-2.5 h-2.5" />
          </button>
          <button
            type="button"
            onClick={handleCancel}
            aria-label="Close Recording Player"
            title="Exit without saving"
            className="w-4 h-4 rounded-full border border-zinc-600 bg-[#202024] text-zinc-300 hover:bg-zinc-100 hover:text-zinc-950 hover:border-zinc-100 inline-flex items-center justify-center cursor-pointer shrink-0"
          >
            <X className="w-2.5 h-2.5" />
          </button>
        </div>
      </div>

      {/* Real-time Pro Tools / Audacity 4.0 waveform + scroll zoom + corner fades + crossfade + trim handles */}
      <div
        ref={waveformBoxRef}
        onPointerDown={handleWaveformPointerDown}
        onClick={handleWaveformClick}
        onContextMenu={handleWaveformContextMenu}
        title={
          hasAudio
            ? 'Scroll wheel to zoom · Drag top corners to fade · Right-click to Cut, Delete, or Crossfade at a Cut · Drag left/right edges to trim'
            : 'Real-time waveform (max 10:00)'
        }
        className={`relative w-full h-[72px] bg-[#09090b] border border-zinc-800 rounded overflow-hidden select-none ${
          hasAudio && phase !== 'recording' ? 'cursor-pointer' : ''
        }`}
      >
        <canvas ref={canvasRef} className="w-full h-full block" />
        {!hasAudio && phase === 'idle' && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
            <span className="text-[10px] text-zinc-500">Press Record or Spacebar (max 10:00)</span>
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
                style={{ left: `${trimLeftPct}%` }}
                title="Drag to trim audio start"
                className="absolute top-0 bottom-0 w-2.5 -translate-x-1/2 cursor-ew-resize z-10 flex flex-col items-center justify-between group"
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
                style={{ left: `${trimRightPct}%` }}
                title="Drag to trim audio end"
                className="absolute top-0 bottom-0 w-2.5 -translate-x-1/2 cursor-ew-resize z-10 flex flex-col items-center justify-between group"
              >
                <div className="w-0.5 h-full bg-zinc-200 group-hover:bg-white" />
                <div className="absolute top-0 w-2.5 h-2.5 bg-zinc-200 group-hover:bg-white rounded-b-sm" />
                <div className="absolute bottom-0 w-2.5 h-2.5 bg-zinc-200 group-hover:bg-white rounded-t-sm" />
              </div>
            )}
          </>
        )}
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
            drawWaveform();
          }}
          className="w-full h-1 accent-zinc-400 cursor-pointer block"
        />
      )}

      {hasAudio && (
        <div className="flex items-center justify-between text-[9px] font-mono tabular-nums text-zinc-400">
          <span>
            Kept: {fmtRecTime(trimmedDuration)}
          </span>
          <span>
            {fmtRecTime(trimStartSec)}–{fmtRecTime(trimEndSec || durationSec)}
          </span>
        </div>
      )}

      {aiCrossfading && (
        <div className="text-[10px] text-amber-300 leading-tight">AI analyzing optimal click-free crossfade...</div>
      )}
      {statusNote && <div className="text-[10px] text-zinc-400 leading-tight">{statusNote}</div>}

      {/* Transport bar */}
      <div className="flex items-center justify-between gap-1.5 pt-0.5">
        <div className="flex items-center gap-1.5 shrink-0">
          {phase === 'paused' && (
            <button
              type="button"
              onClick={startRecording}
              aria-label="Resume or record over"
              title="Record / Punch-in from cursor (Ctrl+Spacebar)"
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
        </div>

        <div className="flex items-center justify-center">
          {phase === 'idle' && (
            <button
              type="button"
              onClick={startRecording}
              aria-label="Record Audio"
              title="Start recording (Spacebar or Ctrl+Spacebar)"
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
          title={hasAudio ? 'Save edited WAV to Audio References' : 'Record audio first'}
          className={`px-2.5 py-1 rounded text-[11px] font-semibold shrink-0 cursor-pointer ${
            hasAudio && !isEncoding
              ? 'bg-[#f4f3ef] text-[#101012] hover:bg-white'
              : 'bg-[#202024] text-zinc-500 border border-zinc-800 cursor-not-allowed'
          }`}
        >
          {isEncoding ? 'Saving...' : 'Done'}
        </button>
      </div>

      {/* DAW Right-Click Context Menu */}
      {contextMenu && (
        <div
          role="menu"
          aria-label="Audio edit menu"
          onClick={(e) => e.stopPropagation()}
          style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
          className="fixed z-50 min-w-[150px] bg-[#18181b] border border-zinc-700 rounded shadow-2xl py-1 text-xs"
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
            <span>Cut</span>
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
            <span>Crossfade</span>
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
