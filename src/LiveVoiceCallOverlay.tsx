import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AudioWaveform, Mic, MicOff, PhoneOff, Settings2, Volume2 } from 'lucide-react';
import type { AiVoiceBehaviorSettings } from './aiWorkspaceTypes';
import {
  RankedAudioInputDevice,
  transcribeAudioBlob,
} from './audioInputAndTranscribe';
import {
  SpeechQueueController,
  refineDictatedTextClient,
} from './voiceAudioUtils';

export interface LiveVoiceCallOverlayProps {
  open: boolean;
  onClose: () => void;
  voiceSettings: AiVoiceBehaviorSettings;
  selectedAudioInput: RankedAudioInputDevice | null;
  selectedInputChannel?: 'Input 1' | 'Input 2' | 'Stereo (1+2)';
  sessionVocabPrompt?: string;
  sessionId?: string;
  contextLabel?: string;
  speechQueue: SpeechQueueController;
  onSubmitVoiceTurn: (spokenText: string) => Promise<string>;
  onSpeakingChange?: (speaking: boolean) => void;
  onOpenVoiceSettings?: () => void;
  sessionDisabledCues?: string[];
}

type VoiceCallPhase = 'listening' | 'thinking' | 'speaking' | 'muted';

function formatCallDuration(totalSec: number): string {
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export const LiveVoiceCallOverlay: React.FC<LiveVoiceCallOverlayProps> = ({
  open,
  onClose,
  voiceSettings,
  selectedAudioInput,
  selectedInputChannel,
  sessionVocabPrompt = '',
  sessionId,
  contextLabel = 'AI Studio Call',
  speechQueue,
  onSubmitVoiceTurn,
  onSpeakingChange,
  onOpenVoiceSettings,
  sessionDisabledCues = [],
}) => {
  const [phase, setPhase] = useState<VoiceCallPhase>('listening');
  const [statusText, setStatusText] = useState('Listening...');
  const [liveUserCaption, setLiveUserCaption] = useState('');
  const [lastAiReply, setLastAiReply] = useState('');
  const [turnDraft, setTurnDraft] = useState('');
  const [callSeconds, setCallSeconds] = useState(0);
  const [voiceErrorNote, setVoiceErrorNote] = useState<string | null>(null);

  const openRef = useRef(open);
  openRef.current = open;
  const phaseRef = useRef<VoiceCallPhase>(phase);
  phaseRef.current = phase;
  const voiceSettingsRef = useRef(voiceSettings);
  voiceSettingsRef.current = voiceSettings;
  const sessionDisabledCuesRef = useRef<string[]>(sessionDisabledCues);
  sessionDisabledCuesRef.current = sessionDisabledCues;
  const mutedRef = useRef(false);
  const busyTurnRef = useRef(false);
  const speechRecRef = useRef<any>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const animRef = useRef<number>(0);
  const vadTimerRef = useRef<number | null>(null);
  const vadRecorderRef = useRef<MediaRecorder | null>(null);
  const vadSpeakingStartRef = useRef<number>(0);
  const vadSilenceStartRef = useRef<number>(0);

  const stopAudioEngine = useCallback(() => {
    if (vadTimerRef.current !== null) {
      window.clearInterval(vadTimerRef.current);
      vadTimerRef.current = null;
    }
    if (vadRecorderRef.current && vadRecorderRef.current.state !== 'inactive') {
      try {
        vadRecorderRef.current.onstop = null;
        vadRecorderRef.current.stop();
      } catch {}
      vadRecorderRef.current = null;
    }
    if (speechRecRef.current) {
      try {
        speechRecRef.current.onresult = null;
        speechRecRef.current.onend = null;
        speechRecRef.current.onerror = null;
        speechRecRef.current.stop();
      } catch {}
      speechRecRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (audioCtxRef.current) {
      try {
        void audioCtxRef.current.close();
      } catch {}
      audioCtxRef.current = null;
      analyserRef.current = null;
    }
  }, []);

  const commitTurnRef = useRef<(rawText: string) => Promise<void>>(async () => {});

  const startContinuousRecognition = useCallback(() => {
    if (!openRef.current || mutedRef.current) return;
    const w = window as unknown as { SpeechRecognition?: any; webkitSpeechRecognition?: any };
    const SR = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!SR) return false;
    if (speechRecRef.current) {
      try {
        speechRecRef.current.stop();
      } catch {}
      speechRecRef.current = null;
    }
    try {
      const rec = new SR();
      rec.lang = 'en-US';
      rec.continuous = true;
      rec.interimResults = true;
      rec.onresult = (ev: any) => {
        if (!openRef.current || mutedRef.current) return;
        let interim = '';
        let finalized = '';
        for (let i = ev.resultIndex || 0; i < (ev.results?.length || 0); i++) {
          const r = ev.results[i];
          const txt = String(r?.[0]?.transcript || '').trim();
          if (!txt) continue;
          if (r?.isFinal) finalized += `${finalized ? ' ' : ''}${txt}`;
          else interim += `${interim ? ' ' : ''}${txt}`;
        }
        // Real phone-call barge-in: if user starts speaking while AI is speaking, interrupt playback immediately
        if (phaseRef.current === 'speaking' && (interim.length >= 3 || finalized.length >= 2)) {
          void speechQueue.stop();
          onSpeakingChange?.(false);
          phaseRef.current = 'listening';
          setPhase('listening');
          setStatusText('Listening...');
        }
        if (interim) {
          setLiveUserCaption(interim);
        }
        if (finalized && !busyTurnRef.current) {
          setLiveUserCaption(finalized);
          void commitTurnRef.current(finalized);
        }
      };
      rec.onerror = (ev: any) => {
        const errCode = String(ev?.error || '');
        if (errCode === 'not-allowed' || errCode === 'service-not-allowed') {
          speechRecRef.current = null;
        }
      };
      rec.onend = () => {
        speechRecRef.current = null;
        if (openRef.current && !mutedRef.current && !busyTurnRef.current) {
          window.setTimeout(() => {
            if (openRef.current && !mutedRef.current && !speechRecRef.current) {
              startContinuousRecognition();
            }
          }, 180);
        }
      };
      speechRecRef.current = rec;
      rec.start();
      return true;
    } catch {
      speechRecRef.current = null;
      return false;
    }
  }, [onSpeakingChange, speechQueue]);

  commitTurnRef.current = async (rawText: string) => {
    const cfg = voiceSettingsRef.current;
    const clean = cfg.dictationRefinement
      ? refineDictatedTextClient(rawText.trim())
      : rawText.trim();
    if (!clean || !openRef.current || busyTurnRef.current) return;

    busyTurnRef.current = true;
    setVoiceErrorNote(null);
    // Pause SR while thinking/playing to reduce echo loops; user can still barge in via Interrupt or SR restart on demand
    if (speechRecRef.current) {
      try {
        speechRecRef.current.onend = null;
        speechRecRef.current.stop();
      } catch {}
      speechRecRef.current = null;
    }

    await speechQueue.stop();
    onSpeakingChange?.(false);
    phaseRef.current = 'thinking';
    setPhase('thinking');
    setStatusText(`Thinking on "${clean}"...`);

    let reply = '';
    try {
      reply = await onSubmitVoiceTurn(clean);
    } catch (err) {
      reply = err instanceof Error ? err.message : String(err);
    }

    if (!openRef.current) {
      busyTurnRef.current = false;
      return;
    }

    if (reply) {
      setLastAiReply(reply);
      phaseRef.current = 'speaking';
      setPhase('speaking');
      onSpeakingChange?.(true);
      setStatusText(`Speaking as ${cfg.voiceId}...`);
      // Allow live barge-in while speaking
      startContinuousRecognition();
      try {
        await speechQueue.speakStreaming(
          reply,
          cfg,
          (info) => {
            if (!openRef.current) return;
            if (info.phase === 'synthesizing') {
              setStatusText(`Preparing ${info.voiceId || cfg.voiceId}...`);
            } else if (info.phase === 'speaking') {
              setStatusText(
                `Speaking (${info.voiceId || cfg.voiceId} · ${info.engine || 'Active Voice'})...`
              );
            } else if (info.phase === 'error' && info.error) {
              setVoiceErrorNote(info.error);
            }
          },
          { disabledParalinguisticCues: sessionDisabledCuesRef.current }
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (openRef.current) setVoiceErrorNote(msg);
      } finally {
        onSpeakingChange?.(false);
      }
    }

    busyTurnRef.current = false;
    if (openRef.current) {
      if (mutedRef.current) {
        phaseRef.current = 'muted';
        setPhase('muted');
        setStatusText('Microphone muted');
      } else {
        phaseRef.current = 'listening';
        setPhase('listening');
        setLiveUserCaption('');
        setStatusText('Listening...');
        startContinuousRecognition();
      }
    }
  };

  // Start hardware mic stream, analyser, SR, and RMS VAD fallback when Voice Call opens
  useEffect(() => {
    if (!open) {
      stopAudioEngine();
      void speechQueue.stop();
      onSpeakingChange?.(false);
      busyTurnRef.current = false;
      mutedRef.current = false;
      setPhase('listening');
      setCallSeconds(0);
      setLiveUserCaption('');
      setVoiceErrorNote(null);
      return;
    }

    mutedRef.current = false;
    busyTurnRef.current = false;
    setPhase('listening');
    setStatusText('Listening...');
    setCallSeconds(0);
    setLiveUserCaption('');
    setVoiceErrorNote(null);

    const timer = window.setInterval(() => {
      setCallSeconds((prev) => prev + 1);
    }, 1000);

    const initMic = async () => {
      let stream: MediaStream | null = null;
      if (typeof navigator !== 'undefined' && navigator.mediaDevices?.getUserMedia) {
        const prefId = selectedAudioInput?.deviceId;
        try {
          stream = await navigator.mediaDevices.getUserMedia(
            prefId && prefId !== 'default'
              ? {
                  audio: {
                    deviceId: { exact: prefId },
                    echoCancellation: true,
                    noiseSuppression: true,
                    autoGainControl: true,
                  },
                }
              : {
                  audio: {
                    echoCancellation: true,
                    noiseSuppression: true,
                    autoGainControl: true,
                  },
                }
          );
        } catch {
          try {
            stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          } catch {
            stream = null;
          }
        }
      }

      if (!openRef.current) {
        stream?.getTracks().forEach((t) => t.stop());
        return;
      }

      if (stream) {
        streamRef.current = stream;
        const AC =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (AC) {
          try {
            const ac = new AC();
            const src = ac.createMediaStreamSource(stream);
            const an = ac.createAnalyser();
            an.fftSize = 128;
            src.connect(an);
            audioCtxRef.current = ac;
            analyserRef.current = an;
          } catch {}
        }
      }

      const srStarted = startContinuousRecognition();

      // Hands-free VAD auto-turn fallback when Web Speech API isn't running
      if (!srStarted && stream && typeof MediaRecorder !== 'undefined' && analyserRef.current) {
        const an = analyserRef.current;
        const timeData = new Uint8Array(an.fftSize);
        let chunks: Blob[] = [];
        let isCapturingUtterance = false;

        const beginUtteranceCapture = () => {
          if (vadRecorderRef.current || !streamRef.current) return;
          try {
            const mr = new MediaRecorder(streamRef.current);
            chunks = [];
            mr.ondataavailable = (e) => {
              if (e.data.size > 0) chunks.push(e.data);
            };
            mr.onstop = async () => {
              vadRecorderRef.current = null;
              const blob = new Blob(chunks, { type: mr.mimeType || 'audio/webm' });
              chunks = [];
              if (!openRef.current || blob.size < 1200 || busyTurnRef.current) return;
              const tx = await transcribeAudioBlob(blob, {
                filename: 'voice_call_turn.webm',
                sessionVocab: sessionVocabPrompt,
                sessionId,
                saveToSession: false,
              }).catch(() => null);
              if (tx?.ok && tx.text?.trim()) {
                setLiveUserCaption(tx.text.trim());
                await commitTurnRef.current(tx.text.trim());
              }
            };
            mr.start(250);
            vadRecorderRef.current = mr;
          } catch {
            vadRecorderRef.current = null;
          }
        };

        vadTimerRef.current = window.setInterval(() => {
          if (!openRef.current || mutedRef.current || busyTurnRef.current || !analyserRef.current) return;
          an.getByteTimeDomainData(timeData);
          let sum = 0;
          for (let i = 0; i < timeData.length; i++) {
            const v = (timeData[i] - 128) / 128;
            sum += v * v;
          }
          const rms = Math.sqrt(sum / Math.max(1, timeData.length));
          const now = Date.now();
          if (rms > 0.038) {
            vadSilenceStartRef.current = 0;
            if (!isCapturingUtterance) {
              if (!vadSpeakingStartRef.current) vadSpeakingStartRef.current = now;
              if (now - vadSpeakingStartRef.current > 180) {
                isCapturingUtterance = true;
                setLiveUserCaption('Listening to you...');
                beginUtteranceCapture();
              }
            }
          } else if (isCapturingUtterance) {
            if (!vadSilenceStartRef.current) vadSilenceStartRef.current = now;
            if (now - vadSilenceStartRef.current > 1050) {
              isCapturingUtterance = false;
              vadSpeakingStartRef.current = 0;
              vadSilenceStartRef.current = 0;
              if (vadRecorderRef.current && vadRecorderRef.current.state !== 'inactive') {
                try {
                  vadRecorderRef.current.stop();
                } catch {}
              }
            }
          } else {
            vadSpeakingStartRef.current = 0;
          }
        }, 90);
      }
    };

    void initMic();

    return () => {
      window.clearInterval(timer);
      stopAudioEngine();
    };
  }, [open, selectedAudioInput?.deviceId, sessionId, sessionVocabPrompt, speechQueue, startContinuousRecognition, stopAudioEngine, onSpeakingChange]);

  // Smooth Grok/ChatGPT-style animated voice orb + spectrum bars
  useEffect(() => {
    if (!open) return;
    let alive = true;
    const draw = () => {
      if (!alive || !canvasRef.current) return;
      const canvas = canvasRef.current;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        const w = canvas.width;
        const h = canvas.height;
        ctx.clearRect(0, 0, w, h);
        const bars = 28;
        const bw = Math.floor((w - 32) / bars);
        const t = Date.now() * 0.0055;
        let lvl = phaseRef.current === 'speaking' ? 0.72 : phaseRef.current === 'thinking' ? 0.5 : phaseRef.current === 'muted' ? 0.14 : 0.36;
        if (analyserRef.current && phaseRef.current !== 'muted') {
          const arr = new Uint8Array(analyserRef.current.frequencyBinCount);
          analyserRef.current.getByteFrequencyData(arr);
          const avg = arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length);
          const micBoost = Math.min(1, avg / 75);
          if (phaseRef.current === 'listening') {
            lvl = Math.max(0.22, micBoost);
          } else if (phaseRef.current === 'speaking') {
            lvl = Math.max(0.45, Math.min(1, 0.58 + 0.35 * Math.abs(Math.sin(t * 1.4))));
          }
        }
        ctx.fillStyle =
          phaseRef.current === 'speaking'
            ? '#fafafa'
            : phaseRef.current === 'thinking'
            ? '#a1a1aa'
            : phaseRef.current === 'muted'
            ? '#52525b'
            : '#e4e4e7';
        for (let i = 0; i < bars; i++) {
          const centerWeight = 1 - Math.abs(i - (bars - 1) / 2) / (bars * 0.7);
          const amp =
            (0.25 + 0.75 * Math.abs(Math.sin(t + i * 0.42))) *
            lvl *
            Math.max(0.45, centerWeight) *
            (h * 0.78);
          const bh = Math.max(6, amp);
          ctx.fillRect(16 + i * bw + 2, (h - bh) / 2, Math.max(3, bw - 4), bh);
        }
      }
      animRef.current = requestAnimationFrame(draw);
    };
    draw();
    return () => {
      alive = false;
      cancelAnimationFrame(animRef.current);
    };
  }, [open]);

  if (!open) return null;

  const handleToggleMute = () => {
    const nextMuted = !mutedRef.current;
    mutedRef.current = nextMuted;
    if (nextMuted) {
      if (speechRecRef.current) {
        try {
          speechRecRef.current.onend = null;
          speechRecRef.current.stop();
        } catch {}
        speechRecRef.current = null;
      }
      if (phaseRef.current !== 'speaking') {
        phaseRef.current = 'muted';
        setPhase('muted');
        setStatusText('Microphone muted');
      }
    } else {
      if (phaseRef.current === 'muted' || phaseRef.current === 'listening') {
        phaseRef.current = 'listening';
        setPhase('listening');
        setStatusText('Listening...');
        startContinuousRecognition();
      }
    }
  };

  const handleInterruptSpeech = () => {
    void speechQueue.stop();
    onSpeakingChange?.(false);
    busyTurnRef.current = false;
    phaseRef.current = mutedRef.current ? 'muted' : 'listening';
    setPhase(phaseRef.current);
    setStatusText(mutedRef.current ? 'Microphone muted' : 'Listening...');
    if (!mutedRef.current) {
      startContinuousRecognition();
    }
  };

  return (
    <div
      className="fixed inset-0 z-[130] bg-[#09090b]/92 backdrop-blur-sm flex items-center justify-center p-6"
      role="dialog"
      aria-modal="true"
      aria-label="Live Voice Call"
    >
      <div className="w-full max-w-md bg-[#141417] border border-zinc-700/90 rounded-2xl p-6 flex flex-col items-center gap-4 shadow-2xl">
        <div className="w-full flex items-center justify-between text-[11px] text-zinc-400">
          <div className="flex items-center gap-1.5 min-w-0">
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                phase === 'speaking'
                  ? 'bg-emerald-400 animate-pulse'
                  : phase === 'thinking'
                  ? 'bg-amber-400 animate-pulse'
                  : phase === 'muted'
                  ? 'bg-zinc-600'
                  : 'bg-zinc-100 animate-pulse'
              }`}
            />
            <span className="font-semibold text-zinc-200 truncate">{contextLabel}</span>
            <span className="font-mono text-zinc-500">· {formatCallDuration(callSeconds)}</span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#1f1f24] border border-zinc-700/80 text-[10px] text-zinc-300">
              <Volume2 className="w-3 h-3 text-zinc-400" />
              <span className="truncate max-w-[110px]">{voiceSettings.voiceId}</span>
            </span>
            {onOpenVoiceSettings && (
              <button
                type="button"
                onClick={onOpenVoiceSettings}
                title="Voice settings"
                aria-label="Voice settings"
                className="p-1 rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-[#202024] cursor-pointer"
              >
                <Settings2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        <div className="w-full rounded-xl bg-[#0e0e10] border border-zinc-800/90 py-3 px-2 flex flex-col items-center">
          <canvas ref={canvasRef} width={340} height={110} className="w-full" />
        </div>

        <div className="text-center space-y-1 w-full">
          <div className="text-xs font-medium text-zinc-100">{statusText}</div>
          <div className="text-[11px] text-zinc-500 truncate">
            Mic: {selectedAudioInput?.label || 'Default System Mic'}
            {selectedAudioInput?.isProInterface && selectedInputChannel
              ? ` (${selectedInputChannel})`
              : ''}
          </div>
          {liveUserCaption && (
            <div className="text-[11px] text-zinc-300 bg-[#19191e] border border-zinc-800 rounded-lg px-2.5 py-1.5 mt-1.5 line-clamp-2">
              You: {liveUserCaption}
            </div>
          )}
          {lastAiReply && !liveUserCaption && (
            <div className="text-[11px] text-zinc-400 bg-[#19191e]/70 border border-zinc-800/70 rounded-lg px-2.5 py-1.5 mt-1.5 line-clamp-2">
              {lastAiReply}
            </div>
          )}
          {voiceErrorNote && (
            <div className="text-[11px] text-amber-300/90 bg-amber-950/30 border border-amber-800/50 rounded-lg px-2.5 py-1.5 mt-1.5 text-left">
              {voiceErrorNote}
            </div>
          )}
        </div>

        <div className="w-full flex gap-2">
          <input
            type="text"
            value={turnDraft}
            onChange={(e) => setTurnDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && turnDraft.trim()) {
                const t = turnDraft;
                setTurnDraft('');
                void commitTurnRef.current(t);
              }
            }}
            placeholder="Or type a voice turn..."
            className="flex-1 bg-[#0e0e10] border border-zinc-700 rounded-lg px-2.5 py-1.5 text-xs text-zinc-100 focus:outline-none focus:border-zinc-500"
          />
          <button
            type="button"
            onClick={() => {
              if (turnDraft.trim()) {
                const t = turnDraft;
                setTurnDraft('');
                void commitTurnRef.current(t);
              }
            }}
            className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-semibold text-zinc-100 cursor-pointer"
          >
            Speak
          </button>
        </div>

        <div className="flex items-center justify-center gap-3 pt-1">
          <button
            type="button"
            onClick={handleToggleMute}
            aria-label={phase === 'muted' ? 'Unmute microphone' : 'Mute microphone'}
            title={phase === 'muted' ? 'Unmute microphone' : 'Mute microphone'}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-semibold border cursor-pointer ${
              phase === 'muted'
                ? 'bg-amber-950/60 border-amber-600 text-amber-200'
                : 'bg-[#202024] border-zinc-700 text-zinc-200 hover:text-white'
            }`}
          >
            {phase === 'muted' ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
            <span>{phase === 'muted' ? 'Unmute' : 'Mute'}</span>
          </button>

          {phase === 'speaking' && (
            <button
              type="button"
              onClick={handleInterruptSpeech}
              aria-label="Interrupt AI and speak"
              title="Interrupt current reply and talk now"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-zinc-800 hover:bg-zinc-700 border border-zinc-600 text-zinc-100 text-xs font-semibold cursor-pointer"
            >
              <AudioWaveform className="w-3.5 h-3.5" />
              <span>Interrupt</span>
            </button>
          )}

          <button
            type="button"
            onClick={onClose}
            aria-label="Stop Voice"
            className="inline-flex items-center gap-2 px-5 py-2 rounded-full bg-[#e4e4e7] hover:bg-white text-[#09090b] text-xs font-bold cursor-pointer"
          >
            <PhoneOff className="w-3.5 h-3.5" />
            <span>Stop Voice</span>
          </button>
        </div>
      </div>
    </div>
  );
};
