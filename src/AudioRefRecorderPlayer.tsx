import React, { useCallback, useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import {
  MAX_RECORDING_SECONDS,
  computeWaveformEnvelope,
  encodeLosslessWav24,
  spliceAudioChunks,
} from './audioRecorderUtils';

export interface AudioRefRecorderPlayerProps {
  nextIndexNumber: number;
  volume: number;
  onCancel: () => void;
  onDone: (file: File) => void;
}

type RecorderPhase = 'idle' | 'recording' | 'paused';
type CaptureSourceMode = 'mic' | 'screen';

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
  onCancel,
  onDone,
}) => {
  const [phase, setPhase] = useState<RecorderPhase>('idle');
  const [isPlaying, setIsPlaying] = useState(false);
  const [screenAudioArmed, setScreenAudioArmed] = useState(false);
  const [activeCaptureMode, setActiveCaptureMode] = useState<CaptureSourceMode>('mic');
  const [statusError, setStatusError] = useState<string | null>(null);
  const [durationSec, setDurationSec] = useState(0);
  const [playheadSec, setPlayheadSec] = useState(0);
  const [trimStartSec, setTrimStartSec] = useState(0);
  const [trimEndSec, setTrimEndSec] = useState(0);
  const [isEncoding, setIsEncoding] = useState(false);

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

  // Mutable high-precision PCM audio state
  const sampleRateRef = useRef<number>(48000);
  const channelsRef = useRef<Float32Array[]>([]);
  const totalSamplesRef = useRef<number>(0);
  const insertSampleRef = useRef<number>(0);
  const lastTakeStartSampleRef = useRef<number>(0);
  const trimStartSecRef = useRef<number>(0);
  const trimEndSecRef = useRef<number>(0);
  const playheadSecRef = useRef<number>(0);
  trimStartSecRef.current = trimStartSec;
  trimEndSecRef.current = trimEndSec;
  playheadSecRef.current = playheadSec;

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
  const dragTrimRef = useRef<'start' | 'end' | null>(null);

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
      const clamped = Math.max(0, Math.min(totalSamplesRef.current / (sampleRateRef.current || 48000), seekToSec));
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

  useEffect(() => {
    return () => {
      fullCleanup();
    };
  }, [fullCleanup]);

  useEffect(() => {
    if (playGainRef.current) {
      playGainRef.current.gain.value = Number.isFinite(volume) ? volume : 1;
    }
  }, [volume]);

  const drawWaveform = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cssW = Math.max(160, canvas.clientWidth || 240);
    const cssH = Math.max(48, canvas.clientHeight || 66);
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

    // Audacity 4.0 / Pro Tools subtle track gridlines & zero-crossing centerline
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

    const totalSamples = totalSamplesRef.current;
    const sr = sampleRateRef.current || 48000;
    const dur = totalSamples / sr;

    if (totalSamples > 0 && channelsRef.current.length > 0 && dur > 0) {
      const cols = Math.max(40, Math.floor(cssW));
      const env = computeWaveformEnvelope(channelsRef.current, totalSamples, cols);
      const tStartX = (trimStartSecRef.current / dur) * cssW;
      const tEndX = (trimEndSecRef.current / dur) * cssW;

      for (let x = 0; x < cols; x++) {
        const px = (x / cols) * cssW;
        const amp = Math.min(1, env[x] || 0);
        const barH = Math.max(1.5, amp * (cssH - 10));
        const inKeep = px >= tStartX - 0.5 && px <= tEndX + 0.5;
        ctx.fillStyle = inKeep ? '#93c5fd' : '#3f3f46';
        ctx.fillRect(px, midY - barH / 2, Math.max(1, cssW / cols - 0.3), barH);
      }

      // Dim excluded trim regions cleanly
      if (tStartX > 0.5) {
        ctx.fillStyle = 'rgba(0,0,0,0.52)';
        ctx.fillRect(0, 0, tStartX, cssH);
      }
      if (tEndX < cssW - 0.5) {
        ctx.fillStyle = 'rgba(0,0,0,0.52)';
        ctx.fillRect(tEndX, 0, cssW - tEndX, cssH);
      }

      // Playhead cursor line
      const playX = Math.max(0, Math.min(cssW - 1, (playheadSecRef.current / dur) * cssW));
      ctx.strokeStyle = phaseRef.current === 'recording' ? '#ef4444' : '#f4f3ef';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(playX, 0);
      ctx.lineTo(playX, cssH);
      ctx.stroke();

      // Record punch-in insertion marker when distinct from playhead while paused
      if (phaseRef.current === 'paused') {
        const recInsertSec = insertSampleRef.current / sr;
        const insX = Math.max(0, Math.min(cssW - 1, (recInsertSec / dur) * cssW));
        if (Math.abs(insX - playX) > 2) {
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
  }, [durationSec, playheadSec, trimStartSec, trimEndSec, phase, isPlaying, drawWaveform]);

  const stopRecordingTemporarily = useCallback(() => {
    if (phaseRef.current !== 'recording') return;
    if (rafRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    disconnectCaptureNodes();
    // Pause microphone stream to turn off active mic badge; keep live display audio track open during temporary pause so resuming doesn't re-open picker unless cancelled/done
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
    const totalDur = totalSamplesRef.current / sr;
    const resumePlaySec = Math.max(0, Math.min(totalDur, lastTakeStartSampleRef.current / sr));
    setDurationSec(totalDur);
    playheadSecRef.current = resumePlaySec;
    setPlayheadSec(resumePlaySec);
    if (trimEndSecRef.current <= 0 || trimEndSecRef.current > totalDur) {
      trimEndSecRef.current = totalDur;
      setTrimEndSec(totalDur);
    }
    drawWaveform();
  }, [disconnectCaptureNodes, drawWaveform]);

  const startRecording = useCallback(async () => {
    if (phaseRef.current === 'recording') return;
    setStatusError(null);
    stopPlayback();

    const sr = sampleRateRef.current || 48000;
    const maxSamples = sr * MAX_RECORDING_SECONDS;
    if (insertSampleRef.current >= maxSamples) {
      setStatusError('Maximum 10:00 recording length reached.');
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
          if (!navigator.mediaDevices?.getDisplayMedia) {
            throw new Error('Screen audio capture is not supported in this browser.');
          }
          const displayStream = await navigator.mediaDevices.getDisplayMedia({
            video: true,
            audio: {
              echoCancellation: false,
              noiseSuppression: false,
              autoGainControl: false,
            } as MediaTrackConstraints,
          });
          // Immediately stop captured video frames — capture ONLY external PC/screen audio
          displayStream.getVideoTracks().forEach((vt) => {
            try {
              vt.stop();
            } catch {}
          });
          if (displayStream.getAudioTracks().length === 0) {
            throw new Error('No screen audio shared. Select a tab/screen with "Share audio" enabled.');
          }
          displayStream.getAudioTracks().forEach((at) => {
            at.onended = () => {
              if (phaseRef.current === 'recording' && activeModeRef.current === 'screen') {
                stopRecordingTemporarily();
              }
            };
          });
          screenStreamRef.current = displayStream;
          stream = displayStream;
        }
        setActiveCaptureMode('screen');
        activeModeRef.current = 'screen';
      } else {
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error('Microphone recording is not available in this browser.');
        }
        stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
            channelCount: { ideal: 2 },
            sampleRate: { ideal: 48000 },
          },
        });
        micStreamRef.current = stream;
        setActiveCaptureMode('mic');
        activeModeRef.current = 'mic';
      }

      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) throw new Error('Web Audio API unavailable.');

      if (!recCtxRef.current || recCtxRef.current.state === 'closed') {
        recCtxRef.current = new AudioCtx({ latencyHint: 'interactive' });
      }
      const ctx = recCtxRef.current;
      if (ctx.state === 'suspended') {
        await ctx.resume().catch(() => {});
      }
      if (totalSamplesRef.current === 0) {
        sampleRateRef.current = ctx.sampleRate || 48000;
      }
      const activeSr = sampleRateRef.current || 48000;
      const activeMaxSamples = activeSr * MAX_RECORDING_SECONDS;

      const audioTracks = stream.getAudioTracks();
      const audioOnlyStream = new MediaStream(audioTracks);
      const trackChannels = Math.min(2, Math.max(1, audioTracks[0]?.getSettings?.().channelCount || 2));

      disconnectCaptureNodes();
      const source = ctx.createMediaStreamSource(audioOnlyStream);
      const processor = ctx.createScriptProcessor(2048, trackChannels, trackChannels);
      const zeroGain = ctx.createGain();
      zeroGain.gain.value = 0;

      lastTakeStartSampleRef.current = insertSampleRef.current;
      let prevDurWasAtEnd =
        totalSamplesRef.current === 0 ||
        Math.abs(trimEndSecRef.current - totalSamplesRef.current / activeSr) < 0.08;

      processor.onaudioprocess = (ev: AudioProcessingEvent) => {
        if (phaseRef.current !== 'recording') return;
        const inBuf = ev.inputBuffer;
        const chCount = Math.max(1, Math.min(2, inBuf.numberOfChannels || 1));
        const incoming: Float32Array[] = [];
        for (let ch = 0; ch < chCount; ch++) {
          incoming.push(new Float32Array(inBuf.getChannelData(ch)));
        }
        const spliced = spliceAudioChunks(
          channelsRef.current,
          incoming,
          insertSampleRef.current,
          activeMaxSamples
        );
        channelsRef.current = spliced.channels;
        insertSampleRef.current = spliced.nextInsertSample;
        totalSamplesRef.current = spliced.totalSamples;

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
        const curDur = totalSamplesRef.current / (sampleRateRef.current || 48000);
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
      setStatusError(err instanceof Error ? err.message : String(err));
      phaseRef.current = totalSamplesRef.current > 0 ? 'paused' : 'idle';
      setPhase(phaseRef.current);
    }
  }, [disconnectCaptureNodes, drawWaveform, stopPlayback, stopRecordingTemporarily]);

  const startPlayback = useCallback(async () => {
    if (phaseRef.current === 'recording') return;
    if (totalSamplesRef.current === 0 || channelsRef.current.length === 0) return;

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      stopPlayback();
      if (!playCtxRef.current || playCtxRef.current.state === 'closed') {
        playCtxRef.current = new AudioCtx();
      }
      const ctx = playCtxRef.current;
      if (ctx.state === 'suspended') await ctx.resume().catch(() => {});

      const sr = sampleRateRef.current || 48000;
      const totalSamples = totalSamplesRef.current;
      const numCh = Math.max(1, Math.min(2, channelsRef.current.length));
      const audioBuf = ctx.createBuffer(numCh, totalSamples, sr);
      for (let ch = 0; ch < numCh; ch++) {
        audioBuf.getChannelData(ch).set(channelsRef.current[ch].subarray(0, totalSamples));
      }

      if (!playGainRef.current) {
        playGainRef.current = ctx.createGain();
        playGainRef.current.connect(ctx.destination);
      }
      playGainRef.current.gain.value = Number.isFinite(volume) ? volume : 1;

      const dur = totalSamples / sr;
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
      setStatusError(err instanceof Error ? err.message : String(err));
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

    const total = totalSamplesRef.current;
    const sr = sampleRateRef.current || 48000;
    if (total <= 0 || channelsRef.current.length === 0) {
      setStatusError('Record audio first before clicking Done.');
      return;
    }

    setIsEncoding(true);
    try {
      const startSample = Math.max(0, Math.min(total - 1, Math.floor(trimStartSecRef.current * sr)));
      const endSample = Math.max(
        startSample + 1,
        Math.min(total, Math.ceil((trimEndSecRef.current || total / sr) * sr))
      );
      const encoded = encodeLosslessWav24(channelsRef.current, sr, startSample, endSample);
      const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, '');
      const fileName = `Recording_${nextIndexNumber}_${stamp}.wav`;
      const wavFile = new File([encoded.blob], fileName, { type: 'audio/wav' });
      fullCleanup();
      onDone(wavFile);
    } catch (err) {
      setIsEncoding(false);
      setStatusError(err instanceof Error ? err.message : String(err));
    }
  }, [fullCleanup, isEncoding, nextIndexNumber, onDone, stopPlayback, stopRecordingTemporarily]);

  const handleCancel = useCallback(() => {
    fullCleanup();
    onCancel();
  }, [fullCleanup, onCancel]);

  // Spacebar & Ctrl+Spacebar global keyboard shortcuts while Recording Player is open
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space' && e.key !== ' ') return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toUpperCase() || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
        return;
      }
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
  }, [startRecording, stopRecordingTemporarily, togglePlayback]);

  // Dragging Audacity 4.0 style far-left / far-right trim handles
  useEffect(() => {
    const onPointerMove = (ev: PointerEvent) => {
      const which = dragTrimRef.current;
      if (!which) return;
      const box = waveformBoxRef.current;
      const total = totalSamplesRef.current / (sampleRateRef.current || 48000);
      if (!box || total <= 0) return;
      const rect = box.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (ev.clientX - rect.left) / Math.max(1, rect.width)));
      const sec = ratio * total;
      if (which === 'start') {
        const nextStart = Math.max(0, Math.min((trimEndSecRef.current || total) - 0.05, sec));
        trimStartSecRef.current = nextStart;
        setTrimStartSec(nextStart);
        if (playheadSecRef.current < nextStart) {
          playheadSecRef.current = nextStart;
          setPlayheadSec(nextStart);
        }
      } else {
        const nextEnd = Math.max(trimStartSecRef.current + 0.05, Math.min(total, sec));
        trimEndSecRef.current = nextEnd;
        setTrimEndSec(nextEnd);
        if (playheadSecRef.current > nextEnd) {
          playheadSecRef.current = nextEnd;
          setPlayheadSec(nextEnd);
        }
      }
    };
    const onPointerUp = () => {
      dragTrimRef.current = null;
    };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
    };
  }, []);

  const handleWaveformClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (dragTrimRef.current || phaseRef.current === 'recording') return;
    const total = totalSamplesRef.current / (sampleRateRef.current || 48000);
    if (total <= 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const clickedSec = ratio * total;
    const sr = sampleRateRef.current || 48000;
    const samplePos = Math.max(0, Math.min(totalSamplesRef.current, Math.round(clickedSec * sr)));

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

  const handleScreenAudioToggleClick = () => {
    // If actively capturing screen audio, clicking this button pauses/stops capturing temporarily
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
  const trimLeftPct = hasAudio ? Math.max(0, Math.min(100, (trimStartSec / durationSec) * 100)) : 0;
  const trimRightPct = hasAudio ? Math.max(trimLeftPct, Math.min(100, (trimEndSec / durationSec) * 100)) : 100;
  const trimmedDuration = Math.max(0, (trimEndSec || durationSec) - trimStartSec);

  return (
    <div
      data-testid="audio-ref-recorder-player"
      className="bg-[#0e0e10] border border-zinc-700 rounded p-2 space-y-1.5"
    >
      {/* Top status + close × button */}
      <div className="flex items-center justify-between gap-1.5 min-w-0">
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
          {screenAudioArmed && (
            <span className="text-[9px] font-medium text-red-400 truncate">Screen Audio</span>
          )}
        </div>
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

      {/* Real-time Audacity 4.0 / Pro Tools waveform + far-left/far-right trim handles */}
      <div
        ref={waveformBoxRef}
        onClick={handleWaveformClick}
        title={
          hasAudio
            ? 'Click waveform to pick play/record position · Drag left/right handles to trim'
            : 'Real-time waveform (max 10:00)'
        }
        className={`relative w-full h-[64px] bg-[#09090b] border border-zinc-800 rounded overflow-hidden select-none ${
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
            {/* Far-left trim handle */}
            <div
              role="slider"
              aria-label="Trim start"
              aria-valuemin={0}
              aria-valuemax={Number(trimEndSec.toFixed(2))}
              aria-valuenow={Number(trimStartSec.toFixed(2))}
              onPointerDown={(e) => {
                e.stopPropagation();
                dragTrimRef.current = 'start';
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

            {/* Far-right trim handle */}
            <div
              role="slider"
              aria-label="Trim end"
              aria-valuemin={Number(trimStartSec.toFixed(2))}
              aria-valuemax={Number(durationSec.toFixed(2))}
              aria-valuenow={Number(trimEndSec.toFixed(2))}
              onPointerDown={(e) => {
                e.stopPropagation();
                dragTrimRef.current = 'end';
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
          </>
        )}
      </div>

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

      {statusError && <div className="text-[10px] text-red-400 leading-tight">{statusError}</div>}

      {/* Transport bar */}
      <div className="flex items-center justify-between gap-1.5 pt-0.5">
        {/* Left group: when paused show far-left Record button + Screen Recording Audio Only button; otherwise Screen Audio toggle */}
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

        {/* Center control: Idle -> Record | Recording -> Square Stop | Paused -> Play/Stop */}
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

        {/* Far Right: Done button */}
        <button
          type="button"
          disabled={!hasAudio || isEncoding}
          onClick={handleDone}
          aria-label="Done recording"
          title={hasAudio ? 'Save trimmed WAV to Audio References' : 'Record audio first'}
          className={`px-2.5 py-1 rounded text-[11px] font-semibold shrink-0 cursor-pointer ${
            hasAudio && !isEncoding
              ? 'bg-[#f4f3ef] text-[#101012] hover:bg-white'
              : 'bg-[#202024] text-zinc-500 border border-zinc-800 cursor-not-allowed'
          }`}
        >
          {isEncoding ? 'Saving...' : 'Done'}
        </button>
      </div>
    </div>
  );
};
