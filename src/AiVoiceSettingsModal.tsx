import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AudioWaveform,
  Check,
  ChevronDown,
  ChevronRight,
  Mic,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  ShieldAlert,
  Square,
  Trash2,
  Upload,
  Volume2,
  X,
} from 'lucide-react';
import {
  AiBuiltinVoiceDef,
  AiCustomVoiceProfile,
  AiVoiceBehaviorSettings,
  AiVoiceEnginePreference,
  AiVoiceSystemState,
  CHATTERBOX_BUILTIN_VOICES,
  DEFAULT_AI_VOICE_BEHAVIOR_SETTINGS,
  KOKORO_BUILTIN_VOICES,
  VOICE_PERSONALITY_PRESETS,
  normalizeAiVoiceBehaviorSettings,
} from './aiWorkspaceTypes';
import {
  KOKORO_MODEL_VERSION,
  KOKORO_OFFICIAL_MODEL_ID,
  KokoroAudioAnalysis,
  kokoroBrowserEngine,
} from './kokoroBrowserEngine';
import {
  blobToBase64,
  encodeFloat32ChunksToWavBlob,
  preprocessAudioFileToWavBlob,
  SpeechQueueController,
} from './voiceAudioUtils';
import {
  BUILTIN_PARALINGUISTIC_CUES,
  DEFAULT_PARALINGUISTIC_RATE,
  PARALINGUISTIC_ACOUSTIC_STYLE_OPTIONS,
  ParalinguisticAcousticStyle,
  normalizeCueTagKey,
} from './paralinguisticCues';
import { RankedAudioInputDevice, listBrowserAudioInputs } from './audioInputAndTranscribe';

const TURBO_NATIVE_PARALINGUISTIC_TAGS = [
  '[laugh]',
  '[sigh]',
  '[cough]',
  '[chuckle]',
  '[gasp]',
  '[clear throat]',
  '[groan]',
  '[sniff]',
  '[shush]',
];

export interface SessionAudioCandidateItem {
  id: string;
  name: string;
  folder: string;
  sizeBytes?: number;
}

export interface AiVoiceBehaviorSectionProps {
  voiceState: AiVoiceSystemState | null;
  settings: AiVoiceBehaviorSettings;
  speakingActive: boolean;
  speechQueue: SpeechQueueController;
  sessionId?: string | null;
  sessionName?: string;
  sessionAudioCandidates?: SessionAudioCandidateItem[];
  onLoadSessionAudio?: (candidateId: string) => Promise<{ name: string; blob: Blob } | null>;
  audioInputs?: RankedAudioInputDevice[];
  preferredAudioInputId?: string;
  onRefreshAudioInputs?: () => Promise<void>;
  sessionDisabledCues?: string[];
  onToggleSessionCue?: (cueTag: string) => void;
  onUpdateSettings: (patch: Partial<AiVoiceBehaviorSettings>) => Promise<void>;
  onRefreshVoiceState: () => Promise<void>;
  onSpeakingChange: (speaking: boolean) => void;
}

interface VoiceDiagnosticEntry {
  voiceId: string;
  shortName: string;
  displayName: string;
  groupLabel: string;
  status: 'pending' | 'running' | 'pass' | 'fail';
  modelUsed: string;
  modelLoadStatus: string;
  generationMs?: number;
  durationSec?: number;
  analysis?: KokoroAudioAnalysis;
  objectUrl?: string;
  differsFromOthers?: boolean;
  duplicateWith?: string[];
  error?: string;
}

const PARALINGUISTIC_TAGS = BUILTIN_PARALINGUISTIC_CUES.map((c) => c.tag);

function shortVoiceDisplayName(fullName: string): string {
  return String(fullName || '').split('(')[0].trim();
}

const KOKORO_GROUPS: Array<{ label: string; ids: string[] }> = [
  { label: 'Female American', ids: ['af_heart', 'af_bella', 'af_nicole', 'af_sarah', 'af_sky'] },
  { label: 'Male American', ids: ['am_adam', 'am_michael', 'am_echo'] },
  { label: 'Female British', ids: ['bf_emma', 'bf_isabella'] },
  { label: 'Male British', ids: ['bm_george'] },
];

export const AiVoiceBehaviorSection: React.FC<AiVoiceBehaviorSectionProps> = ({
  voiceState,
  settings,
  speakingActive,
  speechQueue,
  sessionId = null,
  sessionName = '',
  sessionAudioCandidates = [],
  onLoadSessionAudio,
  audioInputs: propAudioInputs,
  preferredAudioInputId = '',
  onRefreshAudioInputs,
  sessionDisabledCues = [],
  onToggleSessionCue,
  onUpdateSettings,
  onRefreshVoiceState,
  onSpeakingChange,
}) => {
  const customVoices = voiceState?.customVoices || [];
  const chatterboxVoices = voiceState?.chatterboxVoices?.length
    ? voiceState.chatterboxVoices
    : CHATTERBOX_BUILTIN_VOICES;
  const kokoroVoices = voiceState?.kokoroVoices?.length
    ? voiceState.kokoroVoices
    : KOKORO_BUILTIN_VOICES;
  const modelStatus = voiceState?.modelStatus || {};

  const [previewSampleText, setPreviewSampleText] = useState(
    'Hello! Ready to write lyrics, shape harmonies, and dial in the mix together.'
  );
  const [statusNotice, setStatusNotice] = useState('');
  const [errorNotice, setErrorNotice] = useState('');

  // Custom Personality creator & long-press delete state
  const [customPersonalityOpen, setCustomPersonalityOpen] = useState(false);
  const [newPersonalityTitle, setNewPersonalityTitle] = useState('');
  const [newPersonalityBody, setNewPersonalityBody] = useState('');
  const [deletePersonalityId, setDeletePersonalityId] = useState<string | null>(null);
  const personalityHoldTimerRef = useRef<number>(0);
  const personalityLongPressedRef = useRef(false);

  // Expressive Cues expand, session toggle, top Custom creator, and long-press delete state
  const [showAllCues, setShowAllCues] = useState(false);
  const [customCueOpen, setCustomCueOpen] = useState(false);
  const [deleteCueKey, setDeleteCueKey] = useState<string | null>(null);
  const cueHoldTimerRef = useRef<number>(0);
  const cueLongPressedRef = useRef(false);

  // Track which voice card is currently generating or playing
  const [previewingVoiceId, setPreviewingVoiceId] = useState<string | null>(null);
  const [previewPhase, setPreviewPhase] = useState<'idle' | 'synthesizing' | 'speaking'>('idle');
  const previewSeqRef = useRef(0);

  // Live Kokoro browser model loader status
  const [kokoroEngineStatus, setKokoroEngineStatus] = useState(() => kokoroBrowserEngine.getStatus());

  // Diagnostics panel state
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(true);
  const [diagRunning, setDiagRunning] = useState(false);
  const [diagEntries, setDiagEntries] = useState<VoiceDiagnosticEntry[]>([]);
  const [playingDiagVoiceId, setPlayingDiagVoiceId] = useState<string | null>(null);
  const diagAudioRef = useRef<HTMLAudioElement | null>(null);
  const diagEntriesRef = useRef<VoiceDiagnosticEntry[]>([]);
  const [assetVerification, setAssetVerification] = useState<{
    checked: boolean;
    allPresent?: boolean;
    allDistinctEmbeddings?: boolean;
    error?: string;
    voices?: Array<{ voiceId: string; embeddingSha256: string; byteLength: number; firstVectorNorm: number }>;
  }>({ checked: false });

  // Create Voice modal/subpanel state (Chatterbox-Turbo 350M)
  const [createOpen, setCreateOpen] = useState(false);
  const [newVoiceName, setNewVoiceName] = useState('');
  const [newVoicePerm, setNewVoicePerm] = useState(false);
  const [newVoiceScope, setNewVoiceScope] = useState<'global' | 'session'>('global');
  const [localAudioInputs, setLocalAudioInputs] = useState<RankedAudioInputDevice[]>([]);
  const [selectedMicId, setSelectedMicId] = useState<string>('');
  const [recordingRef, setRecordingRef] = useState(false);
  const [recordElapsedSec, setRecordElapsedSec] = useState(0);
  const [recordRmsLevel, setRecordRmsLevel] = useState(0);
  const [capturedBlob, setCapturedBlob] = useState<Blob | null>(null);
  const [capturedFilename, setCapturedFilename] = useState<string>('reference.wav');
  const [capturedSummary, setCapturedSummary] = useState<string>('');
  const [capturedPreviewUrl, setCapturedPreviewUrl] = useState('');
  const [capturedSourceType, setCapturedSourceType] = useState<'recorded' | 'imported' | 'session'>('recorded');
  const [preprocessingRef, setPreprocessingRef] = useState(false);
  const [creatingVoice, setCreatingVoice] = useState(false);
  const [selectedSessionAudioId, setSelectedSessionAudioId] = useState('');

  // Per-voice edit / rename / replace / delete states
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [replacingId, setReplacingId] = useState<string | null>(null);

  const micList = propAudioInputs && propAudioInputs.length > 0 ? propAudioInputs : localAudioInputs;
  const activeMicId = selectedMicId || preferredAudioInputId || micList[0]?.deviceId || '';

  useEffect(() => {
    if (!createOpen) return;
    if (propAudioInputs && propAudioInputs.length > 0) {
      if (!selectedMicId) setSelectedMicId(preferredAudioInputId || propAudioInputs[0].deviceId);
      return;
    }
    listBrowserAudioInputs()
      .then((list) => {
        setLocalAudioInputs(list);
        if (!selectedMicId && list[0]) setSelectedMicId(list[0].deviceId);
      })
      .catch(() => {});
  }, [createOpen, propAudioInputs, preferredAudioInputId, selectedMicId]);

  const importWavRef = useRef<HTMLInputElement | null>(null);
  const replaceWavRef = useRef<HTMLInputElement | null>(null);
  const recCtxRef = useRef<AudioContext | null>(null);
  const recStreamRef = useRef<MediaStream | null>(null);
  const recProcRef = useRef<ScriptProcessorNode | null>(null);
  const recChunksRef = useRef<Float32Array[]>([]);
  const recSampleRateRef = useRef<number>(24000);
  const recTimerRef = useRef<number>(0);
  const recStartTsRef = useRef<number>(0);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setDeletePersonalityId(null);
        setDeleteCueKey(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      if (personalityHoldTimerRef.current) window.clearTimeout(personalityHoldTimerRef.current);
      if (cueHoldTimerRef.current) window.clearTimeout(cueHoldTimerRef.current);
    };
  }, []);

  useEffect(() => {
    const unsub = kokoroBrowserEngine.subscribeStatus((st) => {
      setKokoroEngineStatus(st);
    });
    // Probe voice .bin verification from server
    fetch('/api/voice/kokoro-verify')
      .then((r) => r.json())
      .then((d) => {
        if (d?.ok) {
          setAssetVerification({
            checked: true,
            allPresent: d.allPresent,
            allDistinctEmbeddings: d.allDistinctEmbeddings,
            voices: d.voices,
          });
        } else {
          setAssetVerification({ checked: true, error: d?.error || 'Verification failed' });
        }
      })
      .catch((err) => {
        setAssetVerification({ checked: true, error: err instanceof Error ? err.message : String(err) });
      });

    return () => {
      unsub();
      stopMicCaptureCleanup();
      stopDiagAudio();
      diagEntriesRef.current.forEach((row) => {
        if (row.objectUrl) {
          try {
            URL.revokeObjectURL(row.objectUrl);
          } catch {}
        }
      });
      if (capturedPreviewUrl) {
        try {
          URL.revokeObjectURL(capturedPreviewUrl);
        } catch {}
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const stopDiagAudio = () => {
    if (diagAudioRef.current) {
      try {
        diagAudioRef.current.onended = null;
        diagAudioRef.current.onerror = null;
        diagAudioRef.current.pause();
        diagAudioRef.current.src = '';
      } catch {}
      diagAudioRef.current = null;
    }
    setPlayingDiagVoiceId(null);
  };

  const stopAllActivePreviewAudio = async () => {
    previewSeqRef.current += 1;
    stopDiagAudio();
    await speechQueue.stop();
    onSpeakingChange(false);
    setPreviewingVoiceId(null);
    setPreviewPhase('idle');
  };

  const stopMicCaptureCleanup = () => {
    if (recTimerRef.current) {
      window.clearInterval(recTimerRef.current);
      recTimerRef.current = 0;
    }
    if (recProcRef.current) {
      try {
        recProcRef.current.disconnect();
      } catch {}
      recProcRef.current = null;
    }
    if (recCtxRef.current) {
      try {
        void recCtxRef.current.close();
      } catch {}
      recCtxRef.current = null;
    }
    if (recStreamRef.current) {
      recStreamRef.current.getTracks().forEach((t) => t.stop());
      recStreamRef.current = null;
    }
    setRecordingRef(false);
    setRecordRmsLevel(0);
  };

  const isKokoroSelected = useMemo(
    () =>
      kokoroVoices.some((v) => v.id === settings.voiceId) ||
      settings.enginePreference === 'kokoro_q8' ||
      settings.enginePreference === 'kokoro_fp32',
    [kokoroVoices, settings.voiceId, settings.enginePreference]
  );

  const activePersonalityPresetObj = useMemo(
    () => VOICE_PERSONALITY_PRESETS.find((p) => p.id === settings.personalityPreset) || VOICE_PERSONALITY_PRESETS[0],
    [settings.personalityPreset]
  );

  const handleSelectVoice = async (newVoiceId: string) => {
    setErrorNotice('');
    setStatusNotice('');
    if (previewingVoiceId || speakingActive || playingDiagVoiceId) {
      await stopAllActivePreviewAudio();
    }
    await onUpdateSettings({ voiceId: newVoiceId });
  };

  const applyPreprocessedReference = async (
    rawBlob: Blob,
    sourceLabel: string,
    sourceType: 'recorded' | 'imported' | 'session'
  ) => {
    setErrorNotice('');
    setPreprocessingRef(true);
    try {
      const cleaned = await preprocessAudioFileToWavBlob(rawBlob, { targetSampleRate: 24000, minDurationSec: 5.0 });
      if (capturedPreviewUrl) {
        try {
          URL.revokeObjectURL(capturedPreviewUrl);
        } catch {}
      }
      const url = URL.createObjectURL(cleaned.blob);
      setCapturedBlob(cleaned.blob);
      setCapturedFilename(sourceLabel);
      setCapturedSourceType(sourceType);
      setCapturedPreviewUrl(url);
      setCapturedSummary(
        `Cleaned mono 24 kHz WAV • ${cleaned.durationSec.toFixed(1)}s (trimmed ${(cleaned.trimmedStartSec + cleaned.trimmedEndSec).toFixed(2)}s silence, ${cleaned.rmsDbfs.toFixed(1)} dBFS RMS)`
      );
      if (!newVoiceName.trim() && sourceType !== 'recorded') {
        setNewVoiceName(sourceLabel.replace(/\.[^.]+$/, ''));
      }
    } catch (err) {
      setErrorNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setPreprocessingRef(false);
    }
  };

  const handleStartRecordReference = async () => {
    setErrorNotice('');
    setStatusNotice('');
    if (!navigator.mediaDevices?.getUserMedia) {
      setErrorNotice('Microphone capture is not available here. Use "Import Audio" instead.');
      return;
    }
    try {
      const audioConstraints: MediaTrackConstraints = {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        ...(activeMicId ? { deviceId: { ideal: activeMicId } } : {}),
      };
      const stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
      const AC =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) {
        stream.getTracks().forEach((t) => t.stop());
        setErrorNotice('Web Audio API is unavailable for WAV capture. Use "Import Audio".');
        return;
      }
      const ac = new AC();
      recSampleRateRef.current = ac.sampleRate || 44100;
      const src = ac.createMediaStreamSource(stream);
      const proc = ac.createScriptProcessor(4096, 1, 1);
      recChunksRef.current = [];
      proc.onaudioprocess = (ev) => {
        const input = ev.inputBuffer.getChannelData(0);
        const copy = new Float32Array(input.length);
        copy.set(input);
        recChunksRef.current.push(copy);
        let sumSq = 0;
        for (let i = 0; i < input.length; i += 4) sumSq += input[i] * input[i];
        const rms = Math.sqrt(sumSq / Math.max(1, Math.ceil(input.length / 4)));
        setRecordRmsLevel(Math.min(1, rms * 5.5));
      };
      src.connect(proc);
      proc.connect(ac.destination);

      recCtxRef.current = ac;
      recStreamRef.current = stream;
      recProcRef.current = proc;
      recStartTsRef.current = Date.now();
      setRecordElapsedSec(0);
      setRecordingRef(true);
      recTimerRef.current = window.setInterval(() => {
        setRecordElapsedSec((Date.now() - recStartTsRef.current) / 1000);
      }, 100);
    } catch (err) {
      setErrorNotice(`Could not access microphone: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleStopRecordReference = () => {
    const chunks = [...recChunksRef.current];
    const sr = recSampleRateRef.current || 44100;
    stopMicCaptureCleanup();
    if (chunks.length === 0) {
      setErrorNotice('No microphone audio frames captured.');
      return;
    }
    const rawWavBlob = encodeFloat32ChunksToWavBlob(chunks, sr);
    void applyPreprocessedReference(rawWavBlob, 'mic_recording.wav', 'recorded');
  };

  const handleImportAudioFile = async (file: File | null) => {
    if (!file) return;
    setErrorNotice('');
    setStatusNotice('');
    if (!/\.(wav|mp3|flac|m4a)$/i.test(file.name) && file.type && !/wav|mpeg|mp3|flac|mp4|m4a|aac/i.test(file.type)) {
      setErrorNotice('Supported formats: WAV, MP3, FLAC, or M4A (> 5.0 seconds after silence trim).');
      return;
    }
    await applyPreprocessedReference(file, file.name, 'imported');
  };

  const handleImportFromSessionAudio = async (candidateId: string) => {
    if (!candidateId || !onLoadSessionAudio) return;
    setErrorNotice('');
    setStatusNotice('');
    try {
      const loaded = await onLoadSessionAudio(candidateId);
      if (!loaded) {
        setErrorNotice('Could not load the selected session audio file.');
        return;
      }
      await applyPreprocessedReference(loaded.blob, loaded.name, 'session');
    } catch (err) {
      setErrorNotice(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveCustomVoice = async () => {
    setErrorNotice('');
    setStatusNotice('');
    const cleanName = newVoiceName.trim();
    if (!cleanName) {
      setErrorNotice('Enter a Voice Name.');
      return;
    }
    if (!capturedBlob) {
      setErrorNotice('Record, import (WAV/MP3/FLAC/M4A), or pick Session Audio (> 5 seconds; 10–30s recommended).');
      return;
    }
    if (!newVoicePerm) {
      setErrorNotice('Confirm ownership / explicit permission before creating a cloned voice.');
      return;
    }
    const effectiveScope: 'global' | 'session' = newVoiceScope === 'session' && sessionId ? 'session' : 'global';

    setCreatingVoice(true);
    try {
      const audioBase64 = await blobToBase64(capturedBlob);
      const resp = await fetch('/api/voice/custom', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: cleanName,
          audioBase64,
          wavBase64: audioBase64,
          filename: capturedFilename,
          scope: effectiveScope,
          ...(sessionId ? { sessionId } : {}),
          preprocess: true,
          permissionConfirmed: true,
          sourceType: capturedSourceType,
          speed: settings.speed,
          expressiveness: settings.expressiveness,
          volume: settings.volume,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.ok) {
        setErrorNotice(data.error || 'Failed to create custom voice.');
        return;
      }
      await onRefreshVoiceState();
      if (data.voice?.id) {
        await onUpdateSettings({ voiceId: data.voice.id });
      }
      const whereTxt =
        effectiveScope === 'session'
          ? `this session (${sessionName || 'AI Data/voices'})`
          : 'global D:\\SongwriterAI\\voices\\';
      setStatusNotice(`Created voice "${cleanName}" in ${whereTxt} and selected it in the Voice Selector.`);
      setCreateOpen(false);
      setNewVoiceName('');
      setNewVoicePerm(false);
      setCapturedBlob(null);
      setCapturedSummary('');
      setSelectedSessionAudioId('');
      if (capturedPreviewUrl) {
        try {
          URL.revokeObjectURL(capturedPreviewUrl);
        } catch {}
        setCapturedPreviewUrl('');
      }
    } catch (err) {
      setErrorNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setCreatingVoice(false);
    }
  };

  const handlePreviewVoice = async (targetVoiceId?: string, customLine?: string) => {
    const vid = String(targetVoiceId || settings.voiceId).trim();
    if (previewingVoiceId === vid && (previewPhase === 'synthesizing' || previewPhase === 'speaking')) {
      await stopAllActivePreviewAudio();
      setStatusNotice(`Stopped preview for ${vid}.`);
      return;
    }

    await stopAllActivePreviewAudio();
    const mySeq = ++previewSeqRef.current;

    setErrorNotice('');
    setStatusNotice(`Generating speech for ${vid}...`);
    setPreviewingVoiceId(vid);
    setPreviewPhase('synthesizing');
    onSpeakingChange(true);

    // Selecting a voice card or clicking Preview makes it the active selected voice too
    if (targetVoiceId && targetVoiceId !== settings.voiceId) {
      await onUpdateSettings({ voiceId: targetVoiceId });
    }
    if (mySeq !== previewSeqRef.current) return;

    const customMatch = customVoices.find((v) => v.id === vid);
    const effective = normalizeAiVoiceBehaviorSettings({
      ...settings,
      voiceId: vid,
      speed: customMatch ? customMatch.speed : settings.speed,
      expressiveness: customMatch ? customMatch.expressiveness : settings.expressiveness,
      volume: customMatch ? customMatch.volume : settings.volume,
    });

    const kvMatch = kokoroVoices.find((v) => v.id === vid);
    const lineToSpeak =
      customLine ||
      (kvMatch &&
      previewSampleText.trim() === 'Hello! Ready to write lyrics, shape harmonies, and dial in the mix together.'
        ? `Hello! My name is ${shortVoiceDisplayName(kvMatch.name)}. I am speaking to you using my own individual voice. It is wonderful to meet you today.`
        : previewSampleText);

    try {
      await speechQueue.speakStreaming(
        lineToSpeak,
        effective,
        (info) => {
          if (mySeq !== previewSeqRef.current) return;
          if (info.phase === 'synthesizing') {
            setPreviewPhase('synthesizing');
            setStatusNotice(`Synthesizing ${vid} (${info.sentenceIndex + 1}/${info.total})...`);
          } else if (info.phase === 'speaking') {
            setPreviewPhase('speaking');
            const hashTag = info.wavSha256 ? ` • hash ${info.wavSha256.slice(0, 8)}` : '';
            setStatusNotice(`Playing ${vid} via ${info.engine || 'Kokoro-82M'}${hashTag}`);
          } else if (info.phase === 'done') {
            onSpeakingChange(false);
            setPreviewingVoiceId(null);
            setPreviewPhase('idle');
            setStatusNotice(`Completed playback for ${vid}.`);
          } else if (info.phase === 'error' && info.error) {
            setErrorNotice(info.error);
            setStatusNotice('');
          }
        },
        {
          isPreview: true,
          disabledParalinguisticCues: sessionDisabledCues,
          sessionId,
        }
      );
    } catch (err) {
      if (mySeq !== previewSeqRef.current) return;
      const msg = err instanceof Error ? err.message : String(err);
      setErrorNotice(
        msg.includes('has not substituted another speaker')
          ? msg
          : `Voice ${vid} failed to load: ${msg}. The application has not substituted another speaker.`
      );
      setStatusNotice('');
      onSpeakingChange(false);
      setPreviewingVoiceId(null);
      setPreviewPhase('idle');
    }
  };

  const handleRunTestAll11Voices = async () => {
    if (diagRunning) return;
    await stopAllActivePreviewAudio();
    setErrorNotice('');
    setStatusNotice('Running individual Kokoro-82M neural synthesis check for all 11 voices...');
    setDiagRunning(true);

    // Revoke previous diagnostic URLs cleanly
    diagEntriesRef.current.forEach((row) => {
      if (row.objectUrl) {
        try {
          URL.revokeObjectURL(row.objectUrl);
        } catch {}
      }
    });

    const orderedVoices: Array<{ voice: AiBuiltinVoiceDef; groupLabel: string }> = [];
    for (const grp of KOKORO_GROUPS) {
      for (const vid of grp.ids) {
        const found = kokoroVoices.find((v) => v.id === vid);
        if (found) orderedVoices.push({ voice: found, groupLabel: grp.label });
      }
    }

    const initial: VoiceDiagnosticEntry[] = orderedVoices.map(({ voice, groupLabel }) => ({
      voiceId: voice.id,
      shortName: shortVoiceDisplayName(voice.name),
      displayName: voice.name,
      groupLabel,
      status: 'pending',
      modelUsed: `${KOKORO_OFFICIAL_MODEL_ID} (${settings.enginePreference === 'kokoro_fp32' ? 'fp32' : 'q8'})`,
      modelLoadStatus: 'Queued',
    }));
    diagEntriesRef.current = initial;
    setDiagEntries(initial);

    const dtype = settings.enginePreference === 'kokoro_fp32' ? 'fp32' : 'q8';
    const working: VoiceDiagnosticEntry[] = [...initial];

    for (let i = 0; i < working.length; i++) {
      const row = working[i];
      working[i] = { ...row, status: 'running', modelLoadStatus: 'Synthesizing...' };
      diagEntriesRef.current = [...working];
      setDiagEntries([...working]);

      const testSentence = `Hello! My name is ${row.shortName}. I am speaking to you using my own individual voice. It is wonderful to meet you today.`;

      try {
        const res = await kokoroBrowserEngine.synthesize({
          text: testSentence,
          voiceId: row.voiceId,
          speed: settings.speed,
          volume: settings.volume,
          dtype,
          bypassCache: true,
        });
        const objUrl = URL.createObjectURL(res.blob);
        working[i] = {
          ...row,
          status: 'pass',
          modelUsed: `${KOKORO_MODEL_VERSION} • ${res.backend}`,
          modelLoadStatus: `Loaded (${res.voiceMeta.language}, ${res.voiceMeta.gender})`,
          generationMs: res.generationMs,
          durationSec: res.analysis.durationSec,
          analysis: res.analysis,
          objectUrl: objUrl,
        };
      } catch (err) {
        working[i] = {
          ...row,
          status: 'fail',
          modelLoadStatus: 'Failed',
          error: err instanceof Error ? err.message : String(err),
        };
      }
      diagEntriesRef.current = [...working];
      setDiagEntries([...working]);
    }

    // Compare SHA-256 hashes & acoustic fingerprints across all passing voices
    const passed = working.filter((w) => w.status === 'pass' && w.analysis);
    const finalized = working.map((row) => {
      if (row.status !== 'pass' || !row.analysis) return row;
      const dups = passed
        .filter((other) => other.voiceId !== row.voiceId && other.analysis!.wavSha256 === row.analysis!.wavSha256)
        .map((other) => other.voiceId);
      return {
        ...row,
        differsFromOthers: dups.length === 0,
        duplicateWith: dups,
      };
    });

    diagEntriesRef.current = finalized;
    setDiagEntries(finalized);
    setDiagRunning(false);

    const failCount = finalized.filter((r) => r.status === 'fail').length;
    const dupCount = finalized.filter((r) => r.differsFromOthers === false).length;
    if (failCount === 0 && dupCount === 0) {
      setStatusNotice('All 11 Kokoro-82M voices synthesized distinctly with zero hash collisions.');
    } else {
      setErrorNotice(
        `Diagnostics finished: ${11 - failCount}/11 passed, ${dupCount} hash collisions.`
      );
    }
  };

  const handlePlayDiagRow = async (row: VoiceDiagnosticEntry) => {
    if (!row.objectUrl) return;
    if (playingDiagVoiceId === row.voiceId) {
      stopDiagAudio();
      return;
    }
    await stopAllActivePreviewAudio();
    const audio = new Audio(row.objectUrl);
    audio.volume = Math.max(0.0, Math.min(1.0, Number(settings.volume ?? 1.0)));
    diagAudioRef.current = audio;
    setPlayingDiagVoiceId(row.voiceId);
    setStatusNotice(`Playing diagnostic sample: ${row.displayName} (${row.voiceId})`);
    audio.onended = () => {
      stopDiagAudio();
    };
    audio.onerror = () => {
      stopDiagAudio();
      setErrorNotice(`Playback failed for diagnostic sample ${row.voiceId}.`);
    };
    audio.play().catch((err) => {
      stopDiagAudio();
      setErrorNotice(`Playback error for ${row.voiceId}: ${err instanceof Error ? err.message : String(err)}`);
    });
  };

  const handleCommitRename = async (voice: AiCustomVoiceProfile) => {
    const clean = renameDraft.trim();
    if (!clean || clean === voice.name) {
      setRenamingId(null);
      return;
    }
    try {
      const resp = await fetch(`/api/voice/custom/${encodeURIComponent(voice.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: clean, ...(sessionId ? { sessionId } : {}) }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.ok) {
        setErrorNotice(data.error || 'Rename failed.');
      } else {
        await onRefreshVoiceState();
        setStatusNotice(`Renamed voice to "${clean}".`);
      }
    } finally {
      setRenamingId(null);
    }
  };

  const handleReplaceRecording = async (voiceId: string, file: File | null) => {
    if (!file) return;
    setErrorNotice('');
    try {
      const cleaned = await preprocessAudioFileToWavBlob(file, { targetSampleRate: 24000, minDurationSec: 5.0 });
      const audioBase64 = await blobToBase64(cleaned.blob);
      const resp = await fetch(`/api/voice/custom/${encodeURIComponent(voiceId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          audioBase64,
          wavBase64: audioBase64,
          filename: file.name,
          preprocess: true,
          ...(sessionId ? { sessionId } : {}),
          permissionConfirmed: true,
          sourceType: 'imported',
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.ok) {
        setErrorNotice(data.error || 'Failed to replace voice recording.');
        return;
      }
      await onRefreshVoiceState();
      setStatusNotice('Replaced reference audio (preprocessed mono 24 kHz WAV) and invalidated cached speaker conditioning (conds.pt).');
    } catch (err) {
      setErrorNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setReplacingId(null);
    }
  };

  const handleDeleteCustomVoice = async (voiceId: string) => {
    setErrorNotice('');
    const qs = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : '';
    const resp = await fetch(`/api/voice/custom/${encodeURIComponent(voiceId)}${qs}`, {
      method: 'DELETE',
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data.ok) {
      setErrorNotice(data.error || 'Failed to delete voice.');
      return;
    }
    setConfirmDeleteId(null);
    await onRefreshVoiceState();
    setStatusNotice('Deleted custom voice.');
  };

  const handleUpdateCustomVoiceParams = async (
    voice: AiCustomVoiceProfile,
    patch: Partial<Pick<AiCustomVoiceProfile, 'speed' | 'expressiveness' | 'volume'>>
  ) => {
    await fetch(`/api/voice/custom/${encodeURIComponent(voice.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...patch, ...(sessionId ? { sessionId } : {}) }),
    });
    await onRefreshVoiceState();
  };

  const chatterboxReady = Boolean(modelStatus?.chatterboxTurbo?.installed || modelStatus?.chatterbox_turbo?.ready);
  const kokoroReady = Boolean(modelStatus?.kokoroOnnx?.installed || modelStatus?.kokoro_onnx?.ready);

  return (
    <div className="space-y-4 text-xs text-zinc-100">
      {/* Grok Behavior Header & Quick Playback Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-zinc-800">
        <div>
          <h3 className="text-sm font-bold text-zinc-100">Voice</h3>
          <p className="text-[11px] text-zinc-400">
            Official Kokoro-82M v1.0 ONNX (11 neural voices in Cloud Preview) + Chatterbox-Turbo (350M) offline cloning in windows_app/.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {(speakingActive || playingDiagVoiceId) && (
            <button
              type="button"
              onClick={() => {
                void stopAllActivePreviewAudio();
                setStatusNotice('Playback stopped.');
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-950/70 border border-red-700 text-red-200 hover:bg-red-900/70 font-semibold cursor-pointer"
            >
              <Square className="w-3 h-3" />
              <span>Stop Speaking</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setCreateOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-100 hover:bg-white text-zinc-950 font-bold cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Create Voice</span>
          </button>
        </div>
      </div>

      {/* Live Preview Kokoro-82M Model Status Banner */}
      <div className="px-3 py-2 rounded-lg bg-[#0e0e10] border border-zinc-800 flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex items-center gap-2">
            <span
              className={`inline-block w-2 h-2 rounded-full ${
                kokoroEngineStatus.state === 'ready'
                  ? 'bg-emerald-400'
                  : kokoroEngineStatus.state === 'loading'
                    ? 'bg-amber-400 animate-pulse'
                    : kokoroEngineStatus.state === 'error'
                      ? 'bg-red-400'
                      : 'bg-sky-400'
              }`}
            />
            <span className="font-semibold text-zinc-200 truncate">{kokoroEngineStatus.statusText}</span>
          </div>
          <div className="text-[10px] text-zinc-500">
            Development Preview: downloads &amp; runs official{' '}
            <span className="font-mono text-zinc-400">{KOKORO_OFFICIAL_MODEL_ID}</span> via{' '}
            <span className="font-mono text-zinc-400">kokoro-js</span> (NO browser SpeechSynthesis fallback).
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            kokoroBrowserEngine.clearAudioCache();
            setStatusNotice('Cleared client synthesis audio cache.');
          }}
          className="px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-[10px] font-semibold text-zinc-200 cursor-pointer shrink-0"
        >
          Clear Audio Cache
        </button>
      </div>

      {(errorNotice || statusNotice) && (
        <div
          className={`px-3 py-2 rounded-lg text-[11px] border flex items-start gap-2 ${
            errorNotice
              ? 'bg-red-950/50 border-red-800 text-red-200'
              : 'bg-zinc-900 border-zinc-700 text-zinc-200'
          }`}
        >
          {errorNotice && <ShieldAlert className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />}
          <span className="break-words">{errorNotice || statusNotice}</span>
        </div>
      )}

      {/* Create Voice (Chatterbox-Turbo 350M) Subpanel */}
      {createOpen && (
        <div className="p-3.5 rounded-xl bg-[#0e0e10] border border-zinc-600 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <div className="text-xs font-bold text-zinc-100">Create Voice (Chatterbox-Turbo 350M)</div>
              <div className="text-[11px] text-zinc-400">
                100% offline MIT-licensed cloning in <span className="font-mono">windows_app/</span> ($0, unlimited). Record or import WAV / MP3 / FLAC / M4A (&gt; 5.0s; 10–30s clean speech recommended).
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                stopMicCaptureCleanup();
                setCreateOpen(false);
              }}
              className="p-1 text-zinc-400 hover:text-zinc-100 cursor-pointer"
              aria-label="Close Create Voice (Chatterbox-Turbo 350M)"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {!chatterboxReady && (
            <div className="px-2.5 py-1.5 rounded-lg bg-amber-950/40 border border-amber-800/70 text-[11px] text-amber-200">
              Cloud Preview saves and validates your voice profile &amp; reference audio locally. Real offline neural Chatterbox-Turbo (350M) cloning runs natively inside <span className="font-mono">windows_app/</span> on D:\SongwriterAI\.
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div className="space-y-1">
              <label className="text-[11px] font-semibold text-zinc-300">Voice Name</label>
              <input
                type="text"
                value={newVoiceName}
                onChange={(e) => setNewVoiceName(e.target.value)}
                placeholder="e.g., Studio Producer Warm, Nico Natural"
                className="w-full px-2.5 py-1.5 rounded-lg bg-[#141417] border border-zinc-700 text-zinc-100 focus:outline-none focus:border-zinc-500"
              />
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-semibold text-zinc-300">Save Scope</label>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => setNewVoiceScope('global')}
                  className={`px-2 py-1.5 rounded-lg border text-[11px] font-semibold cursor-pointer ${
                    newVoiceScope === 'global'
                      ? 'bg-zinc-100 text-zinc-950 border-zinc-100'
                      : 'bg-[#141417] text-zinc-300 border-zinc-700 hover:border-zinc-500'
                  }`}
                >
                  Global (D:\voices)
                </button>
                <button
                  type="button"
                  disabled={!sessionId}
                  onClick={() => setNewVoiceScope('session')}
                  className={`px-2 py-1.5 rounded-lg border text-[11px] font-semibold cursor-pointer disabled:opacity-40 ${
                    newVoiceScope === 'session'
                      ? 'bg-zinc-100 text-zinc-950 border-zinc-100'
                      : 'bg-[#141417] text-zinc-300 border-zinc-700 hover:border-zinc-500'
                  }`}
                >
                  Session Only
                </button>
              </div>
            </div>
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <label className="text-[11px] font-semibold text-zinc-300">Microphone Input (Auto-prefers Apollo Twin USB)</label>
              <button
                type="button"
                onClick={() => {
                  if (onRefreshAudioInputs) void onRefreshAudioInputs();
                  else void listBrowserAudioInputs().then(setLocalAudioInputs).catch(() => {});
                }}
                className="text-[10px] text-zinc-400 hover:text-zinc-200 inline-flex items-center gap-1 cursor-pointer"
              >
                <RefreshCw className="w-3 h-3" /> Refresh Mics
              </button>
            </div>
            <select
              aria-label="Create Voice Microphone Input"
              value={activeMicId}
              onChange={(e) => setSelectedMicId(e.target.value)}
              className="w-full px-2.5 py-1.5 rounded-lg bg-[#141417] border border-zinc-700 text-[11px] text-zinc-100 focus:outline-none focus:border-zinc-500"
            >
              {micList.length === 0 ? (
                <option value="">Default System Microphone (Apollo Twin USB auto-selected on Windows)</option>
              ) : (
                micList.map((mic) => (
                  <option key={mic.deviceId} value={mic.deviceId}>
                    {mic.label}{mic.isApollo ? ' ★ Preferred' : ''}
                  </option>
                ))
              )}
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!recordingRef ? (
              <button
                type="button"
                onClick={() => void handleStartRecordReference()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#202024] hover:bg-zinc-700 border border-zinc-600 text-zinc-100 font-semibold cursor-pointer"
              >
                <Mic className="w-3.5 h-3.5 text-red-400" />
                <span>Record Voice</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={handleStopRecordReference}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-500 text-white font-semibold cursor-pointer"
              >
                <Square className="w-3 h-3" />
                <span>Stop Recording ({recordElapsedSec.toFixed(1)}s)</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => importWavRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#202024] hover:bg-zinc-700 border border-zinc-600 text-zinc-100 font-semibold cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5 text-zinc-300" />
              <span>Import WAV / MP3 / FLAC / M4A</span>
            </button>
            <input
              ref={importWavRef}
              type="file"
              accept=".wav,.mp3,.flac,.m4a,audio/wav,audio/mpeg,audio/flac,audio/mp4,audio/x-m4a"
              className="hidden"
              onChange={(e) => {
                void handleImportAudioFile(e.target.files?.[0] || null);
                e.target.value = '';
              }}
            />

            {recordingRef && (
              <div className="flex-1 min-w-[140px] space-y-1">
                <div className="h-2 rounded-full bg-zinc-800 overflow-hidden">
                  <div
                    className="h-full bg-emerald-400 transition-all duration-75"
                    style={{ width: `${Math.round(recordRmsLevel * 100)}%` }}
                  />
                </div>
                <div className="text-[10px] text-zinc-400">
                  {recordElapsedSec < 5 ? 'Keep speaking (need > 5.0s)...' : 'Minimum met (10–30s ideal)'}
                </div>
              </div>
            )}
          </div>

          {onLoadSessionAudio && (
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Import from Session Audio"
                value={selectedSessionAudioId}
                onChange={(e) => setSelectedSessionAudioId(e.target.value)}
                className="flex-1 min-w-[180px] px-2.5 py-1.5 rounded-lg bg-[#141417] border border-zinc-700 text-[11px] text-zinc-100"
              >
                <option value="">
                  {sessionAudioCandidates.length > 0
                    ? 'Select from Session Audio Files / References...'
                    : 'No audio files in this session yet'}
                </option>
                {sessionAudioCandidates.map((cand) => (
                  <option key={cand.id} value={cand.id}>
                    [{cand.folder}] {cand.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={!selectedSessionAudioId || preprocessingRef}
                onClick={() => void handleImportFromSessionAudio(selectedSessionAudioId)}
                className="px-2.5 py-1.5 rounded-lg bg-[#202024] hover:bg-zinc-700 border border-zinc-600 text-[11px] font-semibold text-zinc-100 disabled:opacity-40 cursor-pointer"
              >
                Import from Session
              </button>
            </div>
          )}

          {preprocessingRef && (
            <div className="text-[11px] text-sky-300">
              Preprocessing audio: converting to mono 24 kHz WAV, trimming silence, normalizing loudness...
            </div>
          )}

          {capturedPreviewUrl && (
            <div className="p-2.5 rounded-lg bg-[#141417] border border-zinc-800 space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-zinc-300 font-medium">
                <span>
                  Reference ({capturedSourceType === 'recorded' ? 'Recorded' : capturedSourceType === 'session' ? 'Session Audio' : 'Imported'}): {capturedFilename}
                </span>
                {capturedSummary && <span className="text-[10px] font-mono text-emerald-300">{capturedSummary}</span>}
              </div>
              <audio controls src={capturedPreviewUrl} className="w-full h-8" />
            </div>
          )}

          <label className="flex items-start gap-2 text-[11px] text-zinc-300 cursor-pointer">
            <input
              type="checkbox"
              checked={newVoicePerm}
              onChange={(e) => setNewVoicePerm(e.target.checked)}
              className="mt-0.5"
            />
            <span>I own or have explicit permission to clone this voice recording.</span>
          </label>

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                stopMicCaptureCleanup();
                setCreateOpen(false);
              }}
              className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-semibold cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={creatingVoice || preprocessingRef}
              onClick={() => void handleSaveCustomVoice()}
              className="px-3.5 py-1.5 rounded-lg bg-zinc-100 hover:bg-white text-zinc-950 font-bold cursor-pointer disabled:opacity-50"
            >
              {creatingVoice ? 'Saving Voice...' : 'Save Voice'}
            </button>
          </div>
        </div>
      )}

      {/* 1. VOICE (Grok Behavior Control 1) + Individual Voice Cards */}
      <div className="p-3 rounded-xl bg-[#0e0e10] border border-zinc-800 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="font-semibold text-zinc-100">Voice</div>
            <div className="text-[11px] text-zinc-400">
              Select any of the 11 Kokoro-82M voices (active in Cloud Preview) or local Chatterbox-Turbo (350M) voices.
            </div>
          </div>
          <button
            type="button"
            onClick={() => void handlePreviewVoice()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#202024] hover:bg-zinc-700 border border-zinc-700 text-[11px] font-semibold text-zinc-100 cursor-pointer"
          >
            {previewingVoiceId === settings.voiceId ? (
              <>
                <Square className="w-3 h-3 text-red-400" />
                <span>{previewPhase === 'synthesizing' ? 'Stop Gen' : 'Stop'}</span>
              </>
            ) : (
              <>
                <Play className="w-3 h-3" />
                <span>Preview Active</span>
              </>
            )}
          </button>
        </div>

        <select
          aria-label="Voice selection"
          value={settings.voiceId}
          onChange={(e) => void handleSelectVoice(e.target.value)}
          className="w-full bg-[#141417] border border-zinc-700 rounded-lg px-2.5 py-2 text-xs text-zinc-100 focus:outline-none focus:border-zinc-500"
        >
          {customVoices.length > 0 && (
            <optgroup label={`Custom Cloned Voices (${customVoices.length})`}>
              {customVoices.map((cv) => (
                <option key={cv.id} value={cv.id}>
                  {cv.name} — Custom ({cv.validation?.durationSec?.toFixed(1) || '?'}s, {cv.validation?.qualityTier || 'ready'})
                </option>
              ))}
            </optgroup>
          )}
          <optgroup label={`Kokoro 82M Built-in Collection (${kokoroVoices.length} Voices — Live Preview Ready)`}>
            {kokoroVoices.map((kv) => (
              <option key={kv.id} value={kv.id}>
                {kv.name} — {kv.id} ({kv.styleTag})
              </option>
            ))}
          </optgroup>
          <optgroup label="Chatterbox-Turbo (350M) Built-in (Local Windows Python Backend)">
            {chatterboxVoices.map((bv) => (
              <option key={bv.id} value={bv.id}>
                {bv.name}
              </option>
            ))}
          </optgroup>
        </select>

        <input
          type="text"
          value={previewSampleText}
          onChange={(e) => setPreviewSampleText(e.target.value)}
          placeholder="Sample line to test selected voice (supports [laugh], [sigh], [cough], [chuckle] on Chatterbox-Turbo)..."
          className="w-full bg-[#141417] border border-zinc-800 rounded-lg px-2.5 py-1.5 text-[11px] text-zinc-200 focus:outline-none"
        />

        {!isKokoroSelected && (
          <div className="flex flex-wrap items-center gap-1 pt-0.5">
            <span className="text-[10px] text-zinc-400 mr-1">Chatterbox-Turbo tags:</span>
            {TURBO_NATIVE_PARALINGUISTIC_TAGS.map((tag) => (
              <button
                key={tag}
                type="button"
                onClick={() =>
                  setPreviewSampleText((prev) => (prev.trim() ? `${prev.trim()} ${tag}` : tag))
                }
                className="px-1.5 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-[10px] font-mono text-emerald-300 cursor-pointer"
              >
                {tag}
              </button>
            ))}
          </div>
        )}

        {/* Individual Voice Cards with Preview buttons (Section 7) */}
        <div className="space-y-2.5 pt-1">
          {KOKORO_GROUPS.map((grp) => {
            const members = grp.ids
              .map((id) => kokoroVoices.find((v) => v.id === id))
              .filter((v): v is AiBuiltinVoiceDef => Boolean(v));
            return (
              <div key={grp.label} className="space-y-1.5">
                <div className="text-[10px] font-bold uppercase tracking-wider text-zinc-400">
                  {grp.label}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                  {members.map((kv) => {
                    const isSelected = settings.voiceId === kv.id;
                    const isThisActive = previewingVoiceId === kv.id;
                    const shortName = shortVoiceDisplayName(kv.name);
                    return (
                      <div
                        key={kv.id}
                        onClick={() => void handleSelectVoice(kv.id)}
                        className={`p-2 rounded-lg border flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                          isSelected
                            ? 'bg-[#1a1a20] border-zinc-400'
                            : 'bg-[#141417] border-zinc-800 hover:border-zinc-600'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="font-semibold text-zinc-100 truncate">{shortName}</span>
                            <span className="px-1.5 py-0.5 rounded bg-zinc-800 text-[10px] font-mono text-zinc-300">
                              {kv.id}
                            </span>
                            {isSelected && <Check className="w-3 h-3 text-emerald-400 shrink-0" />}
                          </div>
                          <div className="text-[10px] text-zinc-400 truncate">
                            {kv.accent} • {kv.gender} • {kv.styleTag}
                          </div>
                        </div>
                        <button
                          type="button"
                          aria-label={`Preview ${shortName}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handlePreviewVoice(kv.id);
                          }}
                          className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[10px] font-semibold shrink-0 cursor-pointer ${
                            isThisActive
                              ? 'bg-red-900/80 border border-red-600 text-red-100'
                              : 'bg-zinc-800 hover:bg-zinc-700 text-zinc-100'
                          }`}
                        >
                          {isThisActive ? (
                            <>
                              <Square className="w-2.5 h-2.5" />
                              <span>{previewPhase === 'synthesizing' ? 'Gen...' : 'Stop'}</span>
                            </>
                          ) : (
                            <>
                              <Play className="w-2.5 h-2.5" />
                              <span>Preview</span>
                            </>
                          )}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Developer Voice Diagnostics Section (Sections 6, 8, 9) */}
      <div className="p-3 rounded-xl bg-[#0e0e10] border border-zinc-700 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setDiagnosticsOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 font-semibold text-zinc-100 cursor-pointer"
          >
            {diagnosticsOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
            <Activity className="w-3.5 h-3.5 text-emerald-400" />
            <span>Voice Diagnostics (Kokoro-82M Neural Identity Verification)</span>
          </button>
          <button
            type="button"
            disabled={diagRunning}
            onClick={() => void handleRunTestAll11Voices()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-bold text-[11px] cursor-pointer"
          >
            <RefreshCw className={`w-3 h-3 ${diagRunning ? 'animate-spin' : ''}`} />
            <span>{diagRunning ? 'TESTING ALL 11 VOICES...' : 'TEST ALL 11 VOICES'}</span>
          </button>
        </div>

        {diagnosticsOpen && (
          <div className="space-y-2 pt-1">
            <div className="p-2 rounded bg-[#141417] border border-zinc-800 text-[10px] text-zinc-300 space-y-1">
              <div>
                <span className="font-semibold text-zinc-100">Model:</span>{' '}
                <span className="font-mono">{KOKORO_OFFICIAL_MODEL_ID}</span>
                {' • '}
                <span className="font-semibold text-zinc-100">Voice Embedding Verification:</span>{' '}
                {!assetVerification.checked ? (
                  <span className="text-zinc-400">Checking .bin voice tensors...</span>
                ) : assetVerification.error ? (
                  <span className="text-red-300">{assetVerification.error}</span>
                ) : (
                  <span className={assetVerification.allPresent && assetVerification.allDistinctEmbeddings ? 'text-emerald-300' : 'text-red-300'}>
                    {assetVerification.voices?.length || 0}/11 .bin embeddings verified,{' '}
                    {assetVerification.allDistinctEmbeddings ? '11/11 unique SHA-256 vectors' : 'DUPLICATE EMBEDDING DETECTED'}
                  </span>
                )}
              </div>
              <div className="text-zinc-400">
                Test sentence: &ldquo;Hello! My name is [VOICE NAME]. I am speaking to you using my own individual voice. It is wonderful to meet you today.&rdquo;
              </div>
            </div>

            {diagEntries.length > 0 && (
              <div className="space-y-1.5 max-h-80 overflow-y-auto pr-1">
                {diagEntries.map((row) => (
                  <div
                    key={row.voiceId}
                    className={`p-2 rounded-lg border text-[10px] space-y-1 ${
                      row.status === 'fail'
                        ? 'bg-red-950/30 border-red-800'
                        : row.status === 'pass'
                          ? 'bg-[#141417] border-zinc-800'
                          : 'bg-[#141417] border-zinc-800/60'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className={`px-1.5 py-0.5 rounded font-bold uppercase ${
                            row.status === 'pass'
                              ? 'bg-emerald-900/70 text-emerald-200'
                              : row.status === 'fail'
                                ? 'bg-red-900/70 text-red-200'
                                : row.status === 'running'
                                  ? 'bg-amber-900/70 text-amber-200'
                                  : 'bg-zinc-800 text-zinc-400'
                          }`}
                        >
                          {row.status}
                        </span>
                        <span className="font-bold text-zinc-100">{row.shortName}</span>
                        <span className="font-mono text-zinc-400">{row.voiceId}</span>
                        <span className="text-zinc-500">({row.groupLabel})</span>
                      </div>

                      {row.objectUrl && (
                        <button
                          type="button"
                          onClick={() => void handlePlayDiagRow(row)}
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded font-semibold cursor-pointer ${
                            playingDiagVoiceId === row.voiceId
                              ? 'bg-red-700 text-white'
                              : 'bg-zinc-800 hover:bg-zinc-700 text-zinc-100'
                          }`}
                        >
                          {playingDiagVoiceId === row.voiceId ? (
                            <>
                              <Square className="w-2.5 h-2.5" />
                              <span>Stop</span>
                            </>
                          ) : (
                            <>
                              <Play className="w-2.5 h-2.5" />
                              <span>Play</span>
                            </>
                          )}
                        </button>
                      )}
                    </div>

                    <div className="text-zinc-400 flex flex-wrap gap-x-3 gap-y-0.5">
                      <span>Model: {row.modelUsed}</span>
                      <span>Load: {row.modelLoadStatus}</span>
                      {row.generationMs !== undefined && <span>Gen: {row.generationMs}ms</span>}
                      {row.durationSec !== undefined && <span>Dur: {row.durationSec.toFixed(2)}s</span>}
                      {row.analysis && (
                        <>
                          <span className="font-mono" title={row.analysis.wavSha256}>
                            WAV SHA-256: {row.analysis.wavSha256.slice(0, 12)}
                          </span>
                          <span>RMS: {row.analysis.rms}</span>
                          <span>Centroid: {row.analysis.spectralCentroidProxyHz} Hz</span>
                        </>
                      )}
                      {row.differsFromOthers !== undefined && (
                        <span className={row.differsFromOthers ? 'text-emerald-300 font-semibold' : 'text-red-300 font-semibold'}>
                          {row.differsFromOthers
                            ? 'Audio differs from all other voices'
                            : `DUPLICATE AUDIO WITH: ${row.duplicateWith?.join(', ')}`}
                        </span>
                      )}
                    </div>

                    {row.error && <div className="text-red-300 font-mono break-words">Error: {row.error}</div>}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* 2. SPEED (Grok Behavior Control 2) */}
      <div className="p-3 rounded-xl bg-[#0e0e10] border border-zinc-800 space-y-2">
        <div className="flex items-center justify-between">
          <div>
            <div className="font-semibold text-zinc-100">Speed</div>
            <div className="text-[11px] text-zinc-400">
              {isKokoroSelected
                ? 'Applied natively via Kokoro ONNX inference speed tensor.'
                : 'Applied via pitch-preserving post-processing time-scale DSP on Chatterbox-Turbo (350M) output.'}
            </div>
          </div>
          <span className="font-mono font-semibold text-zinc-100">{settings.speed.toFixed(2)}x</span>
        </div>
        <input
          type="range"
          min={0.5}
          max={2.0}
          step={0.05}
          value={settings.speed}
          onChange={(e) => void onUpdateSettings({ speed: Number(e.target.value) })}
          aria-label="Voice Speed"
          className="w-full accent-zinc-200 cursor-pointer"
        />
      </div>

      {/* 3. PERSONALITY (Built-in + Unlimited Custom Personalities + Long-Press Delete + Live Unrestricted Editing) */}
      <div className="p-3 rounded-xl bg-[#0e0e10] border border-zinc-800 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="font-semibold text-zinc-100">Personality</div>
            <div className="text-[11px] text-zinc-400">
              Applies live across any selected voice &amp; AI model. Hold any Custom button briefly to reveal &times; and delete it.
            </div>
          </div>
          {settings.personalityTitle && (
            <span className="px-2 py-0.5 rounded bg-[#18181b] border border-zinc-700 text-[10px] font-semibold text-zinc-200 shrink-0">
              Active: {settings.personalityTitle}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {VOICE_PERSONALITY_PRESETS.filter((p) => p.id !== 'custom').map((preset) => {
            const active = settings.personalityPreset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => {
                  setDeletePersonalityId(null);
                  setCustomPersonalityOpen(false);
                  void onUpdateSettings({
                    personalityPreset: preset.id,
                    personalityTitle: preset.label,
                    personalityInstructions: preset.instructions,
                  });
                }}
                className={`px-2.5 py-1 rounded-lg border text-[11px] font-medium cursor-pointer ${
                  active
                    ? 'bg-zinc-100 text-zinc-950 border-zinc-100 font-semibold'
                    : 'bg-[#141417] text-zinc-300 border-zinc-700 hover:border-zinc-500'
                }`}
              >
                {preset.label}
              </button>
            );
          })}

          {(settings.customPersonalities || []).map((cp) => {
            const active = settings.personalityPreset === cp.id;
            const showX = deletePersonalityId === cp.id;
            return (
              <div key={cp.id} className="relative inline-flex items-center">
                <button
                  type="button"
                  onPointerDown={() => {
                    personalityLongPressedRef.current = false;
                    if (personalityHoldTimerRef.current) window.clearTimeout(personalityHoldTimerRef.current);
                    personalityHoldTimerRef.current = window.setTimeout(() => {
                      personalityLongPressedRef.current = true;
                      setDeletePersonalityId(cp.id);
                    }, 620);
                  }}
                  onPointerUp={() => {
                    if (personalityHoldTimerRef.current) window.clearTimeout(personalityHoldTimerRef.current);
                  }}
                  onPointerLeave={() => {
                    if (personalityHoldTimerRef.current) window.clearTimeout(personalityHoldTimerRef.current);
                  }}
                  onPointerCancel={() => {
                    if (personalityHoldTimerRef.current) window.clearTimeout(personalityHoldTimerRef.current);
                  }}
                  onClick={() => {
                    if (personalityLongPressedRef.current) {
                      personalityLongPressedRef.current = false;
                      return;
                    }
                    setDeletePersonalityId(null);
                    setCustomPersonalityOpen(false);
                    void onUpdateSettings({
                      personalityPreset: cp.id,
                      personalityTitle: cp.title,
                      personalityInstructions: cp.instructions,
                    });
                  }}
                  className={`px-2.5 py-1 rounded-lg border text-[11px] font-medium cursor-pointer select-none ${
                    active
                      ? 'bg-zinc-100 text-zinc-950 border-zinc-100 font-semibold'
                      : 'bg-[#141417] text-zinc-300 border-zinc-700 hover:border-zinc-500'
                  }`}
                >
                  {cp.title}
                </button>
                {showX && (
                  <button
                    type="button"
                    aria-label={`Delete personality ${cp.title}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      const nextCustom = (settings.customPersonalities || []).filter((x) => x.id !== cp.id);
                      setDeletePersonalityId(null);
                      const fallback = VOICE_PERSONALITY_PRESETS[0];
                      void onUpdateSettings(
                        settings.personalityPreset === cp.id
                          ? {
                              customPersonalities: nextCustom,
                              personalityPreset: fallback.id,
                              personalityTitle: fallback.label,
                              personalityInstructions: fallback.instructions,
                            }
                          : { customPersonalities: nextCustom }
                      );
                    }}
                    className="absolute -top-1.5 -right-1.5 w-4 h-4 rounded-full bg-red-600 hover:bg-red-500 text-white border border-zinc-950 flex items-center justify-center text-[10px] leading-none cursor-pointer z-10"
                  >
                    <X className="w-2.5 h-2.5" />
                  </button>
                )}
              </div>
            );
          })}

          <button
            type="button"
            onClick={() => {
              setDeletePersonalityId(null);
              setCustomPersonalityOpen((v) => !v);
            }}
            className={`px-2.5 py-1 rounded-lg border text-[11px] font-medium cursor-pointer inline-flex items-center gap-1 ${
              customPersonalityOpen
                ? 'bg-zinc-200 text-zinc-950 border-zinc-200 font-semibold'
                : 'bg-[#141417] text-zinc-200 border-zinc-600 hover:border-zinc-400'
            }`}
          >
            <Plus className="w-3 h-3" />
            <span>Custom</span>
          </button>
        </div>

        {customPersonalityOpen && (
          <div className="p-2.5 rounded-lg bg-[#141417] border border-zinc-700 space-y-2">
            <div className="text-[11px] font-semibold text-zinc-200">
              Create Custom Personality (Unlimited &amp; Unrestricted)
            </div>
            <input
              type="text"
              value={newPersonalityTitle}
              onChange={(e) => setNewPersonalityTitle(e.target.value)}
              placeholder="Title (e.g., Lover, Friend, Teacher, Superhero, Batman, Reporter, Naughty, Girlfriend...)"
              aria-label="Custom Personality Title"
              className="w-full bg-[#0e0e10] border border-zinc-700 rounded-lg px-2.5 py-1.5 text-[11px] text-zinc-100 focus:outline-none focus:border-zinc-500"
            />
            <textarea
              rows={3}
              value={newPersonalityBody}
              onChange={(e) => setNewPersonalityBody(e.target.value)}
              placeholder="Detailed Personality instructions (unrestricted — how this voice thinks, talks, acts, flirts, teaches, narrates, or responds)..."
              aria-label="Custom Personality Instructions"
              className="w-full bg-[#0e0e10] border border-zinc-700 rounded-lg px-2.5 py-1.5 text-[11px] text-zinc-100 focus:outline-none focus:border-zinc-500"
            />
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setCustomPersonalityOpen(false)}
                className="px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-[11px] text-zinc-200 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!newPersonalityTitle.trim()}
                onClick={() => {
                  const cleanTitle = newPersonalityTitle.trim();
                  if (!cleanTitle) return;
                  const newItem = {
                    id: `cp_${cleanTitle.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 32) || 'custom'}_${Date.now().toString(36)}`,
                    title: cleanTitle,
                    instructions: newPersonalityBody,
                    createdAt: new Date().toISOString(),
                  };
                  const nextList = [...(settings.customPersonalities || []), newItem];
                  void onUpdateSettings({
                    customPersonalities: nextList,
                    personalityPreset: newItem.id,
                    personalityTitle: newItem.title,
                    personalityInstructions: newItem.instructions,
                  });
                  setNewPersonalityTitle('');
                  setNewPersonalityBody('');
                  setCustomPersonalityOpen(false);
                }}
                className="px-3 py-1 rounded bg-zinc-100 hover:bg-white disabled:opacity-40 text-zinc-950 text-[11px] font-semibold cursor-pointer"
              >
                Create Personality
              </button>
            </div>
          </div>
        )}

        <textarea
          rows={3}
          value={settings.personalityInstructions}
          onChange={(e) => {
            const val = e.target.value;
            const customList = settings.customPersonalities || [];
            const activeCustomIdx = customList.findIndex((p) => p.id === settings.personalityPreset);
            if (activeCustomIdx >= 0) {
              const updatedList = customList.map((p, idx) =>
                idx === activeCustomIdx ? { ...p, instructions: val, updatedAt: new Date().toISOString() } : p
              );
              void onUpdateSettings({
                customPersonalities: updatedList,
                personalityInstructions: val,
              });
              return;
            }
            const matchedBuiltin = VOICE_PERSONALITY_PRESETS.find((p) => p.id === settings.personalityPreset);
            const matchesBuiltin = matchedBuiltin && matchedBuiltin.id !== 'custom' && val === matchedBuiltin.instructions;
            void onUpdateSettings({
              personalityPreset: matchesBuiltin ? matchedBuiltin!.id : 'custom',
              personalityTitle: matchesBuiltin ? matchedBuiltin!.label : (settings.personalityTitle || 'Custom'),
              personalityInstructions: val,
            });
          }}
          placeholder="Detailed personality & speaking instructions (editable live anytime with zero limits)..."
          aria-label="Detailed Personality Instructions"
          className="w-full bg-[#141417] border border-zinc-800 rounded-lg px-2.5 py-1.5 text-[11px] text-zinc-200 focus:outline-none focus:border-zinc-600"
        />
      </div>

      {/* 4. DICTATION REFINEMENT */}
      <div className="p-3 rounded-xl bg-[#0e0e10] border border-zinc-800 flex items-center justify-between gap-3">
        <div>
          <div className="font-semibold text-zinc-100">Dictation Refinement</div>
          <div className="text-[11px] text-zinc-400">
            Automatically removes filler words (um/uh), restores capitalization &amp; punctuation, and normalizes audio terms (VST3, BPM, EQ, DAW).
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={settings.dictationRefinement}
          aria-label="Dictation Refinement"
          onClick={() => void onUpdateSettings({ dictationRefinement: !settings.dictationRefinement })}
          className={`w-10 h-5 rounded-full transition-colors p-0.5 shrink-0 cursor-pointer ${
            settings.dictationRefinement ? 'bg-zinc-100' : 'bg-zinc-700'
          }`}
        >
          <span
            className={`block w-4 h-4 rounded-full transition-transform ${
              settings.dictationRefinement ? 'translate-x-5 bg-zinc-950' : 'translate-x-0 bg-zinc-300'
            }`}
          />
        </button>
      </div>

      {/* Expressiveness, Volume & Auto-Speak */}
      <div className="p-3 rounded-xl bg-[#0e0e10] border border-zinc-800 space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-zinc-100">Expressiveness (Chatterbox Temp)</span>
              <span className="font-mono text-zinc-300">{settings.expressiveness.toFixed(2)}</span>
            </div>
            <input
              type="range"
              min={0.4}
              max={1.2}
              step={0.05}
              value={settings.expressiveness}
              onChange={(e) => void onUpdateSettings({ expressiveness: Number(e.target.value) })}
              className="w-full accent-zinc-200 cursor-pointer"
            />
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-zinc-100 inline-flex items-center gap-1">
                <Volume2 className="w-3.5 h-3.5 text-zinc-400" /> Volume
              </span>
              <span className="font-mono text-zinc-300">{Math.round(settings.volume * 100)}%</span>
            </div>
            <input
              type="range"
              min={0.0}
              max={1.5}
              step={0.05}
              value={settings.volume}
              onChange={(e) => void onUpdateSettings({ volume: Number(e.target.value) })}
              className="w-full accent-zinc-200 cursor-pointer"
            />
          </div>
        </div>

        <div className="flex items-center justify-between pt-2 border-t border-zinc-800/80">
          <div>
            <div className="font-semibold text-zinc-100">Auto-Speak AI Replies</div>
            <div className="text-[11px] text-zinc-400">
              Stream replies sentence-by-sentence automatically after each chat turn.
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={settings.autoSpeakReplies}
            aria-label="Auto-Speak AI Replies"
            onClick={() => void onUpdateSettings({ autoSpeakReplies: !settings.autoSpeakReplies })}
            className={`w-10 h-5 rounded-full transition-colors p-0.5 shrink-0 cursor-pointer ${
              settings.autoSpeakReplies ? 'bg-zinc-100' : 'bg-zinc-700'
            }`}
          >
            <span
              className={`block w-4 h-4 rounded-full transition-transform ${
                settings.autoSpeakReplies ? 'translate-x-5 bg-zinc-950' : 'translate-x-0 bg-zinc-300'
              }`}
            />
          </button>
        </div>

        <div className="pt-2 border-t border-zinc-800/80 space-y-2.5">
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-zinc-100">
                Expressive Paralinguistic Cues
              </span>
              <span className="font-mono text-zinc-200">
                {Math.round(settings.paralinguisticRate ?? DEFAULT_PARALINGUISTIC_RATE) === 0
                  ? '0% (Off)'
                  : `${Math.round(settings.paralinguisticRate ?? DEFAULT_PARALINGUISTIC_RATE)}%`}
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={Math.round(settings.paralinguisticRate ?? DEFAULT_PARALINGUISTIC_RATE)}
              onChange={(e) =>
                void onUpdateSettings({ paralinguisticRate: Number(e.target.value) })
              }
              aria-label="Expressive Paralinguistic Cues Rate"
              className="w-full accent-zinc-200 cursor-pointer"
            />
            <div className="text-[11px] text-zinc-400">
              Click any cue to de-activate/re-activate it for this session. Long-click any cue to reveal &times; and delete it. Use Custom at the top to add unrestricted tones, emotions, or characters.
            </div>
          </div>

          {/* Custom button at the VERY TOP of Expressive Paralinguistic Cues */}
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => {
                setDeleteCueKey(null);
                setCustomCueOpen((v) => !v);
              }}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] font-semibold cursor-pointer ${
                customCueOpen
                  ? 'bg-zinc-100 text-zinc-950 border-zinc-100'
                  : 'bg-[#141417] text-zinc-200 border-zinc-600 hover:border-zinc-400'
              }`}
            >
              <Plus className="w-3 h-3" />
              <span>Custom</span>
            </button>
            {sessionDisabledCues.length > 0 && (
              <span className="text-[10px] text-zinc-400">
                {sessionDisabledCues.length} paused this session
              </span>
            )}
          </div>

          {customCueOpen && (
            <CustomParalinguisticCuesEditor
              customCues={settings.customParalinguisticCues || []}
              onChange={(next, addedKey) => {
                const nextDeleted = addedKey
                  ? (settings.deletedParalinguisticCues || []).filter((d) => d !== addedKey)
                  : settings.deletedParalinguisticCues || [];
                void onUpdateSettings({
                  customParalinguisticCues: next,
                  deletedParalinguisticCues: nextDeleted,
                });
                setCustomCueOpen(false);
              }}
              onCancel={() => setCustomCueOpen(false)}
            />
          )}

          {(() => {
            const deletedSet = new Set(
              (settings.deletedParalinguisticCues || []).map((t) => normalizeCueTagKey(t))
            );
            const disabledSet = new Set(sessionDisabledCues.map((t) => normalizeCueTagKey(t)));
            const customItems = (settings.customParalinguisticCues || [])
              .filter((cc) => !deletedSet.has(normalizeCueTagKey(cc.tag)))
              .map((cc) => ({
                key: normalizeCueTagKey(cc.tag),
                tag: cc.tag,
                title: cc.description || `Custom cue (${cc.style})`,
                isCustom: true as const,
                customId: cc.id,
              }));
            const builtinItems = PARALINGUISTIC_TAGS.filter(
              (tag) =>
                !deletedSet.has(normalizeCueTagKey(tag)) &&
                !customItems.some((ci) => ci.key === normalizeCueTagKey(tag))
            ).map((tag) => ({
              key: normalizeCueTagKey(tag),
              tag,
              title: 'Click to toggle for this session • Hold to delete',
              isCustom: false as const,
              customId: '',
            }));
            const allItems = [...customItems, ...builtinItems];
            const visibleItems = showAllCues ? allItems : allItems.slice(0, 18);
            const hiddenCount = Math.max(0, allItems.length - visibleItems.length);

            return (
              <div className="flex flex-wrap gap-1.5 items-center">
                {visibleItems.map((item) => {
                  const isSessionDisabled = disabledSet.has(item.key);
                  const showX = deleteCueKey === item.key;
                  return (
                    <div key={item.key} className="relative inline-flex items-center">
                      <button
                        type="button"
                        onPointerDown={() => {
                          cueLongPressedRef.current = false;
                          if (cueHoldTimerRef.current) window.clearTimeout(cueHoldTimerRef.current);
                          cueHoldTimerRef.current = window.setTimeout(() => {
                            cueLongPressedRef.current = true;
                            setDeleteCueKey(item.key);
                          }, 620);
                        }}
                        onPointerUp={() => {
                          if (cueHoldTimerRef.current) window.clearTimeout(cueHoldTimerRef.current);
                        }}
                        onPointerLeave={() => {
                          if (cueHoldTimerRef.current) window.clearTimeout(cueHoldTimerRef.current);
                        }}
                        onPointerCancel={() => {
                          if (cueHoldTimerRef.current) window.clearTimeout(cueHoldTimerRef.current);
                        }}
                        onClick={() => {
                          if (cueLongPressedRef.current) {
                            cueLongPressedRef.current = false;
                            return;
                          }
                          setDeleteCueKey(null);
                          onToggleSessionCue?.(item.tag);
                        }}
                        aria-pressed={!isSessionDisabled}
                        className={`px-1.5 py-0.5 rounded border text-[10px] font-mono cursor-pointer select-none transition-colors ${
                          isSessionDisabled
                            ? 'bg-[#0b0b0d] border-zinc-800 text-zinc-600 line-through opacity-55'
                            : item.isCustom
                              ? 'bg-[#202024] border-zinc-500 text-zinc-100 font-semibold hover:border-zinc-300'
                              : 'bg-[#141417] border-zinc-700 text-zinc-300 hover:border-zinc-500'
                        }`}
                      >
                        {item.tag}
                      </button>
                      {showX && (
                        <button
                          type="button"
                          aria-label={`Delete cue ${item.tag}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            setDeleteCueKey(null);
                            if (item.isCustom) {
                              void onUpdateSettings({
                                customParalinguisticCues: (settings.customParalinguisticCues || []).filter(
                                  (c) => normalizeCueTagKey(c.tag) !== item.key
                                ),
                              });
                            } else {
                              void onUpdateSettings({
                                deletedParalinguisticCues: Array.from(
                                  new Set([...(settings.deletedParalinguisticCues || []), item.key])
                                ),
                              });
                            }
                          }}
                          className="absolute -top-1.5 -right-1.5 w-3.5 h-3.5 rounded-full bg-red-600 hover:bg-red-500 text-white border border-zinc-950 flex items-center justify-center text-[9px] leading-none cursor-pointer z-10"
                        >
                          <X className="w-2 h-2" />
                        </button>
                      )}
                    </div>
                  );
                })}
                {hiddenCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowAllCues(true)}
                    className="px-2 py-0.5 rounded bg-[#18181b] hover:bg-zinc-800 border border-zinc-700 text-[10px] font-mono text-zinc-300 cursor-pointer"
                  >
                    +{hiddenCount} more auto
                  </button>
                )}
                {showAllCues && allItems.length > 18 && (
                  <button
                    type="button"
                    onClick={() => setShowAllCues(false)}
                    className="px-2 py-0.5 rounded bg-[#18181b] hover:bg-zinc-800 border border-zinc-700 text-[10px] font-mono text-zinc-400 cursor-pointer"
                  >
                    Show fewer
                  </button>
                )}
              </div>
            );
          })()}
        </div>
      </div>

      {/* Custom Voices Library Management */}
      <div className="p-3 rounded-xl bg-[#0e0e10] border border-zinc-800 space-y-2.5">
        <div className="flex items-center justify-between">
          <div className="font-semibold text-zinc-100">
            Custom Cloned Voices ({customVoices.length})
          </div>
          <button
            type="button"
            onClick={() => void onRefreshVoiceState()}
            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#141417] hover:bg-zinc-800 border border-zinc-700 text-[11px] text-zinc-300 cursor-pointer"
          >
            <RefreshCw className="w-3 h-3" />
            <span>Refresh</span>
          </button>
        </div>

        <input
          ref={replaceWavRef}
          type="file"
          accept=".wav,audio/wav"
          className="hidden"
          onChange={(e) => {
            if (replacingId) {
              void handleReplaceRecording(replacingId, e.target.files?.[0] || null);
            }
            e.target.value = '';
          }}
        />

        {customVoices.length === 0 ? (
          <div className="text-[11px] text-zinc-500 py-2">
            No custom cloned voices yet. Click &ldquo;Create Voice&rdquo; to record or import a WAV reference.
          </div>
        ) : (
          <div className="space-y-2">
            {customVoices.map((cv) => {
              const isSelected = settings.voiceId === cv.id;
              return (
                <div
                  key={cv.id}
                  className={`p-2.5 rounded-lg border space-y-2 ${
                    isSelected ? 'bg-[#18181b] border-zinc-500' : 'bg-[#141417] border-zinc-800'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      {renamingId === cv.id ? (
                        <input
                          type="text"
                          autoFocus
                          value={renameDraft}
                          onChange={(e) => setRenameDraft(e.target.value)}
                          onBlur={() => void handleCommitRename(cv)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') void handleCommitRename(cv);
                            if (e.key === 'Escape') setRenamingId(null);
                          }}
                          className="w-full px-2 py-0.5 rounded bg-[#0e0e10] border border-zinc-600 text-xs text-zinc-100 focus:outline-none"
                        />
                      ) : (
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-semibold text-zinc-100 truncate">{cv.name}</span>
                          <span className="px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-700 text-[9px] uppercase tracking-wide text-zinc-300">
                            {cv.scope === 'session' ? 'Session' : 'Global'}
                          </span>
                          <span className="text-[10px] font-mono text-zinc-400">
                            {cv.validation?.durationSec?.toFixed(1) || '?'}s • {cv.validation?.qualityTier || 'ready'}
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleSelectVoice(cv.id)}
                        className={`px-2 py-0.5 rounded text-[11px] font-semibold cursor-pointer ${
                          isSelected
                            ? 'bg-zinc-100 text-zinc-950'
                            : 'bg-zinc-800 text-zinc-200 hover:bg-zinc-700'
                        }`}
                      >
                        {isSelected ? (
                          <span className="inline-flex items-center gap-1">
                            <Check className="w-3 h-3" /> Active
                          </span>
                        ) : (
                          'Use'
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handlePreviewVoice(cv.id)}
                        title="Preview custom voice"
                        className="p-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
                      >
                        <Play className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setReplacingId(cv.id);
                          replaceWavRef.current?.click();
                        }}
                        title="Replace WAV recording (invalidates cached conds.pt)"
                        className="p-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
                      >
                        <Upload className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setRenamingId(cv.id);
                          setRenameDraft(cv.name);
                        }}
                        title="Rename voice"
                        className="p-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
                      >
                        <Pencil className="w-3 h-3" />
                      </button>
                      {confirmDeleteId === cv.id ? (
                        <button
                          type="button"
                          onClick={() => void handleDeleteCustomVoice(cv.id)}
                          className="px-2 py-0.5 rounded bg-red-600 hover:bg-red-500 text-white text-[10px] font-bold cursor-pointer"
                        >
                          Confirm
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(cv.id)}
                          title="Delete custom voice"
                          className="p-1 rounded bg-zinc-800 hover:bg-red-900/70 text-zinc-300 hover:text-red-200 cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Per-voice Speed / Expressiveness / Volume overrides */}
                  <div className="grid grid-cols-3 gap-2 text-[10px] text-zinc-400">
                    <label className="space-y-0.5">
                      <span>Speed {cv.speed.toFixed(2)}x</span>
                      <input
                        type="range"
                        min={0.5}
                        max={2.0}
                        step={0.05}
                        value={cv.speed}
                        onChange={(e) =>
                          void handleUpdateCustomVoiceParams(cv, { speed: Number(e.target.value) })
                        }
                        className="w-full accent-zinc-300"
                      />
                    </label>
                    <label className="space-y-0.5">
                      <span>Temp {cv.expressiveness.toFixed(2)}</span>
                      <input
                        type="range"
                        min={0.4}
                        max={1.2}
                        step={0.05}
                        value={cv.expressiveness}
                        onChange={(e) =>
                          void handleUpdateCustomVoiceParams(cv, { expressiveness: Number(e.target.value) })
                        }
                        className="w-full accent-zinc-300"
                      />
                    </label>
                    <label className="space-y-0.5">
                      <span>Vol {Math.round(cv.volume * 100)}%</span>
                      <input
                        type="range"
                        min={0.0}
                        max={1.5}
                        step={0.05}
                        value={cv.volume}
                        onChange={(e) =>
                          void handleUpdateCustomVoiceParams(cv, { volume: Number(e.target.value) })
                        }
                        className="w-full accent-zinc-300"
                      />
                    </label>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Engine & Hardware Configuration */}
      <div className="p-3 rounded-xl bg-[#0e0e10] border border-zinc-800 space-y-2.5">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <div className="space-y-1">
            <label className="text-[11px] font-semibold text-zinc-300">Local Voice Engine Mode</label>
            <select
              aria-label="Local Voice Engine Mode"
              value={settings.enginePreference}
              onChange={(e) =>
                void onUpdateSettings({ enginePreference: e.target.value as AiVoiceEnginePreference })
              }
              className="w-full bg-[#141417] border border-zinc-700 rounded-lg px-2.5 py-1.5 text-xs text-zinc-100"
            >
              <option value="auto">Auto (Kokoro Q8 in Cloud Preview / Chatterbox-Turbo 350M on Windows)</option>
              <option value="kokoro_q8">Kokoro 82M Q8 ONNX (92.4 MB Fast Built-in)</option>
              <option value="kokoro_fp32">Kokoro 82M FP32 ONNX (325.5 MB Eval)</option>
              <option value="chatterbox_turbo">Chatterbox-Turbo (350M) (Windows Local Primary)</option>
            </select>
          </div>
          <div className="space-y-1">
            <label className="text-[11px] font-semibold text-zinc-300">CPU Threads (i7-8700 6C/12T)</label>
            <select
              aria-label="CPU Threads"
              value={settings.cpuThreads}
              onChange={(e) =>
                void onUpdateSettings({ cpuThreads: Number(e.target.value) as 4 | 6 | 8 })
              }
              className="w-full bg-[#141417] border border-zinc-700 rounded-lg px-2.5 py-1.5 text-xs text-zinc-100"
            >
              <option value={4}>4 threads (lower thermals)</option>
              <option value={6}>6 threads (physical cores — balanced default)</option>
              <option value={8}>8 threads (peak throughput)</option>
            </select>
          </div>
        </div>

        <div className="text-[11px] text-zinc-400 space-y-1 pt-1 border-t border-zinc-800/80">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 font-medium text-zinc-200">
              <AudioWaveform className="w-3.5 h-3.5 text-zinc-400" />
              Neural Speech Engines:
            </span>
            <span className={kokoroReady ? 'text-emerald-300' : 'text-zinc-400'}>
              Kokoro 82M ONNX ({kokoroReady ? '11 neural voices active' : 'initializing'})
            </span>
            <span>•</span>
            <span className={chatterboxReady ? 'text-emerald-300' : 'text-zinc-400'}>
              Chatterbox-Turbo (350M) ({chatterboxReady ? 'staged ready on D:' : 'runs locally in windows_app/'})
            </span>
          </div>
          <div className="text-zinc-500">
            In Cloud Preview, Kokoro-82M v1.0 ONNX synthesizes all 11 built-in voices via real neural inference. Real offline Chatterbox-Turbo (350M) voice cloning runs locally in <span className="font-mono">windows_app/</span> on D:\SongwriterAI\ with GTX 1060 3GB VRAM guard &amp; automatic CPU fallback.
          </div>
        </div>
      </div>

      <div className="flex justify-end">
        <button
          type="button"
          onClick={() => void onUpdateSettings({ ...DEFAULT_AI_VOICE_BEHAVIOR_SETTINGS })}
          className="px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-[11px] font-semibold text-zinc-200 cursor-pointer"
        >
          Reset Voice Defaults
        </button>
      </div>
    </div>
  );
};

interface CustomCueItem {
  id: string;
  tag: string;
  style: string;
  triggers: string[];
  description?: string;
}

const CustomParalinguisticCuesEditor: React.FC<{
  customCues: CustomCueItem[];
  onChange: (next: CustomCueItem[], addedKey?: string) => void;
  onCancel?: () => void;
}> = ({ customCues, onChange, onCancel }) => {
  const [tagInput, setTagInput] = useState('');
  const [styleInput, setStyleInput] = useState<ParalinguisticAcousticStyle>('tone_directive');
  const [triggersInput, setTriggersInput] = useState('');
  const [descInput, setDescInput] = useState('');

  const handleAdd = () => {
    const key = normalizeCueTagKey(tagInput);
    if (!key) return;
    const formatted = `[${key}]`;
    const triggers = triggersInput
      .split(',')
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean)
      .slice(0, 20);
    const desc = descInput.trim();
    const id = `custom_${key.replace(/[^a-z0-9]+/g, '_')}_${Date.now().toString(36)}`;
    const filtered = customCues.filter((c) => normalizeCueTagKey(c.tag) !== key);
    onChange(
      [
        ...filtered,
        {
          id,
          tag: formatted,
          style: styleInput,
          triggers,
          ...(desc ? { description: desc } : {}),
        },
      ],
      key
    );
    setTagInput('');
    setTriggersInput('');
    setDescInput('');
  };

  return (
    <div className="p-2.5 rounded-lg bg-[#141417] border border-zinc-700 space-y-2">
      <div className="text-[11px] font-semibold text-zinc-200">
        Create Custom Paralinguistic Cue (Unrestricted)
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-12 gap-1.5">
        <input
          type="text"
          value={tagInput}
          onChange={(e) => setTagInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              handleAdd();
            }
          }}
          placeholder="Cue / style / mood / character (e.g., [intimate], [flirty], [batman]...)"
          aria-label="Custom paralinguistic cue tag"
          className="sm:col-span-7 bg-[#0e0e10] border border-zinc-700 rounded px-2 py-1 text-[11px] text-zinc-100 focus:outline-none focus:border-zinc-500"
        />
        <select
          value={styleInput}
          onChange={(e) => setStyleInput(e.target.value as ParalinguisticAcousticStyle)}
          aria-label="Custom paralinguistic sound style"
          className="sm:col-span-5 bg-[#0e0e10] border border-zinc-700 rounded px-2 py-1 text-[11px] text-zinc-100 focus:outline-none focus:border-zinc-500"
        >
          {PARALINGUISTIC_ACOUSTIC_STYLE_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </div>
      <input
        type="text"
        value={descInput}
        onChange={(e) => setDescInput(e.target.value)}
        placeholder="How the AI should perform this cue (unrestricted — any creative emotion, role, or tone)..."
        aria-label="Custom cue description"
        className="w-full bg-[#0e0e10] border border-zinc-700 rounded px-2 py-1 text-[11px] text-zinc-100 focus:outline-none focus:border-zinc-500"
      />
      <div className="flex items-center gap-1.5 flex-wrap">
        <input
          type="text"
          value={triggersInput}
          onChange={(e) => setTriggersInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              handleAdd();
            }
          }}
          placeholder="Optional auto-triggers: comma, separated"
          aria-label="Custom cue trigger keywords"
          className="flex-1 min-w-[140px] bg-[#0e0e10] border border-zinc-700 rounded px-2 py-1 text-[11px] text-zinc-100 focus:outline-none focus:border-zinc-500"
        />
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-[11px] cursor-pointer"
          >
            Cancel
          </button>
        )}
        <button
          type="button"
          onClick={handleAdd}
          disabled={!normalizeCueTagKey(tagInput)}
          className="inline-flex items-center justify-center gap-1 px-3 py-1 rounded bg-zinc-100 hover:bg-white disabled:opacity-40 text-zinc-950 text-[11px] font-semibold cursor-pointer"
        >
          <Plus className="w-3 h-3" />
          <span>Add Cue</span>
        </button>
      </div>
    </div>
  );
};
