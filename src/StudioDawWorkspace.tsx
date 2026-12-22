import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AudioPluginDescriptor,
  AudioPluginSlotParams,
  AudioPluginSlotState,
  BUILTIN_PRO_TOOLS_PLUGINS,
  DEFAULT_PLUGIN_PARAMS,
  buildWebAudioInsertChain,
  defaultParamsForEngine,
} from './audioPlugins';
import { decodeAudioFileOnce } from './audioRecorderUtils';
import {
  AudioSuiteOperation,
  bounceSessionFloat64,
  convertAudioBufferToMidiNotes,
  encodeStandardMidiFile,
  parseStandardMidiFile,
  processAudioSuiteFloat64,
} from './daw64BitEngine';
import {
  DawExtendedGridConfig,
  DawMinSecGridStep,
  DawSamplesGridStep,
  DawTrackPlaylist,
  SmartToolZone,
  buildNextPlaylistName,
  cloneClipList,
  computeExtendedGridStepSec,
  computeFitToWindowTrackHeight,
  detectSmartToolZone,
  formatSamplesCounter,
  promoteSelectionToMainPlaylist,
  syncActivePlaylistClips,
} from './dawPlaylistsAndSmartTool';
import {
  AudioSuiteModal,
  ColorPaletteProModal,
  DawContextMenuState,
  DawContextMenuOverlay,
  MidiPianoRollProModal,
  OfflineMarketplaceModal,
  OfflineMarketplacePreset,
  PlaybackEngineProModal,
} from './StudioDawExtraPanels';
import { PRO_TOOLS_SHORTCUTS_CATALOG, matchProToolsShortcut } from './dawShortcuts';
import {
  TranscriptSegment,
  formatLrcFromSegments,
  formatShortTimestamp,
  formatSrtFromSegments,
  transcribeAudioBlob,
} from './audioInputAndTranscribe';
import {
  DAW_DEFAULT_TRACK_HEIGHT,
  DAW_INSTRUMENT_PRESETS,
  DAW_MAX_TRACK_HEIGHT,
  DAW_MIN_TRACK_HEIGHT,
  DAW_TRACK_HEIGHT_PRESETS,
  DawGridDivision,
  DawMidiInstrumentPreset,
  DawMidiNote,
  PRO_TOOLS_2021_COLORS_64,
  QWERTY_PIANO_MAP,
  buildLowLatencyStudioMicConstraints,
  computeDawGridLines,
  computeProToolsTrackSelection,
  computeTrackLayoutMetrics,
  getGridDivisionStepSec,
  loadCustomDawColors,
  mergePcmChunksToChannels,
  midiNoteToName,
  quantizeMidiNotes,
  resolveColorTargetTrackIds,
  scheduleMidiVoiceOnContext,
  snapDawTime,
} from './dawProToolsHelpers';

export type DawTrackType = 'audio' | 'aux' | 'master' | 'midi' | 'instrument';
export type DawChannelFormat = 'mono' | 'stereo';
export type DawEditMode = 'shuffle' | 'slip' | 'spot' | 'grid';
export type DawToolId = 'zoomer' | 'trimmer' | 'selector' | 'grabber' | 'scrubber' | 'pencil' | 'smart';
export type DawInsertFormat = 'mono' | 'mono-to-stereo' | 'stereo';

export interface DawInsertSlot {
  slotIndex: number; // 0..9 (A..J)
  slotLabel: string; // 'A'..'J'
  plugin: AudioPluginDescriptor | null;
  format: DawInsertFormat;
  bypassed: boolean;
  params: AudioPluginSlotParams;
}

export interface DawSendSlot {
  slotIndex: number; // 0..9 (A..J)
  slotLabel: string;
  busId: string | null;
  levelDb: number; // -60..+12
  preFader: boolean;
  muted: boolean;
}

export interface DawClip {
  id: string;
  name: string;
  kind?: 'audio' | 'midi';
  color?: string;
  bufferKey: string;
  startSec: number;
  offsetSec: number;
  durationSec: number;
  sourceDurationSec: number;
  fadeInSec: number;
  fadeOutSec: number;
  gainDb: number;
  muted: boolean;
  channels: number;
  sampleRate: number;
  midiNotes?: DawMidiNote[];
}

export interface DawBus {
  id: string;
  name: string;
  width: DawChannelFormat;
}

export interface DawMemoryLocation {
  id: string;
  number: number;
  timeSec: number;
  name: string;
  color?: string;
}

export interface DawGroup {
  id: string;
  name: string;
  trackIds: string[];
  enabled: boolean;
}

export interface DawTrack {
  id: string;
  name: string;
  type: DawTrackType;
  channelFormat: DawChannelFormat;
  color: string;
  heightPx: number;
  hidden?: boolean;
  autoMode?: 'read' | 'off' | 'touch' | 'latch' | 'write';
  inputSource: string; // e.g. 'mic:1', 'mic:1-2', 'bus:bus-1', 'midi:all', 'none'
  midiInputPort: string; // 'all' | 'qwerty' | port id
  instrumentPreset: DawMidiInstrumentPreset;
  outputBusId: string; // 'master' | bus id
  volumeDb: number; // -60..+12
  pan: number; // -1..1 (mono pan or stereo balance/L)
  panRight: number; // -1..1 (stereo right)
  muted: boolean;
  solo: boolean;
  soloSafe: boolean;
  recordArm: boolean;
  recordSafe: boolean;
  inputMonitor: boolean;
  inserts: DawInsertSlot[];
  sends: DawSendSlot[];
  clips: DawClip[];
  playlists?: DawTrackPlaylist<DawClip>[];
  activePlaylistId?: string;
  trackView?: 'waveform' | 'playlists' | 'volume' | 'notes';
}

export interface DawSessionState {
  sessionName: string;
  bpm: number;
  musicalKey: string;
  sampleRate: number;
  bitDepth: 16 | 24 | 32;
  bufferSize: number;
  theme: 'dark' | 'classic';
  highContrast?: boolean;
  colorBrightness?: number;
  colorSaturation?: number;
  inputDeviceId?: string;
  outputDeviceId?: string;
  gridConfig?: DawExtendedGridConfig;
  viewMode: 'edit' | 'mix';
  narrowMix: boolean;
  showInsertsAE: boolean;
  showInsertsFJ: boolean;
  showSendsAE: boolean;
  showSendsFJ: boolean;
  showIO: boolean;
  buses: DawBus[];
  groups?: DawGroup[];
  tracks: DawTrack[];
  memoryLocations: DawMemoryLocation[];
}

export interface PreviewLyricSheetSummary {
  id: string;
  sheetNumber: number;
  title?: string | null;
  lyricsText: string;
}

export interface PreviewAudioReferenceSummary {
  id: string;
  name: string;
  url: string;
  file?: File;
}

export interface StudioDawWorkspaceProps {
  songTitle: string;
  bpmText: string;
  musicalKey: string;
  lyricsSheets: PreviewLyricSheetSummary[];
  mainInstrumentalUrl: string | null;
  mainInstrumentalFile: File | null;
  mainInstrumentalName: string;
  audioReferences: PreviewAudioReferenceSummary[];
  availablePlugins: AudioPluginDescriptor[];
  sessionLoadToken?: number;
  initialDawSession?: Partial<DawSessionState> | null;
  sessionBitDepth?: 16 | 24 | 32;
  sessionSampleRate?: number;
  onDawStateChange?: (snap: DawSessionState) => void;
  onRequestSaveSession?: () => void;
  onRequestSaveAsSession?: () => void;
  onRequestOpenDashboard?: (tab?: 'create' | 'recent' | 'open') => void;
  sessionId?: string;
  sessionVocab?: string;
  onSendTranscriptToLyrics?: (text: string) => void;
}

const MAX_AUDIO_TRACKS = 256;
const MAX_AUX_TRACKS = 128;
const MAX_MASTER_TRACKS = 64;
const MAX_MIDI_TRACKS = 256;
const SLOT_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'] as const;

const TRACK_COLORS = PRO_TOOLS_2021_COLORS_64;

const PT_THEMES = {
  dark: {
    bg: '#1e1e1e',
    bgDeep: '#111111',
    panel: '#333333',
    panel2: '#2b2b2b',
    strip: '#2a2a2a',
    stripAlt: '#242424',
    border: '#444444',
    borderDark: '#161616',
    text: '#e6e7eb',
    textDim: '#a1a1aa',
    waveBg: '#1e1e1e',
    rulerBg: '#2a2a2a',
    slotBg: '#1c1c1c',
    faderTrack: '#141414',
  },
  classic: {
    bg: '#8a8d93',
    bgDeep: '#6b6e74',
    panel: '#a8abb0',
    panel2: '#b9bcc2',
    strip: '#b0b3b9',
    stripAlt: '#a4a7ad',
    border: '#555860',
    borderDark: '#3f4248',
    text: '#111317',
    textDim: '#2f333a',
    waveBg: '#dcdedf',
    rulerBg: '#9c9fa5',
    slotBg: '#c6c9ce',
    faderTrack: '#4c4f57',
  },
};

function uid(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function dbToLinear(db: number): number {
  if (db <= -59.5) return 0;
  return Math.pow(10, clamp(db, -60, 12) / 20);
}

function formatMinSec(sec: number): string {
  const s = Math.max(0, Number(sec) || 0);
  const m = Math.floor(s / 60);
  const rem = s % 60;
  const whole = Math.floor(rem);
  const ms = Math.floor((rem - whole) * 1000);
  return `${String(m).padStart(2, '0')}:${String(whole).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

function formatBarsBeats(sec: number, bpm: number): string {
  const safeBpm = clamp(Number(bpm) || 120, 30, 300);
  const beatSec = 60 / safeBpm;
  const totalBeats = Math.max(0, sec) / beatSec;
  const bar = Math.floor(totalBeats / 4) + 1;
  const beat = Math.floor(totalBeats % 4) + 1;
  const ticks = Math.floor((totalBeats - Math.floor(totalBeats)) * 960);
  return `${bar}|${beat}|${String(ticks).padStart(3, '0')}`;
}

function createEmptyInserts(): DawInsertSlot[] {
  return SLOT_LETTERS.map((label, idx) => ({
    slotIndex: idx,
    slotLabel: label,
    plugin: null,
    format: 'mono',
    bypassed: false,
    params: { ...DEFAULT_PLUGIN_PARAMS },
  }));
}

function createEmptySends(): DawSendSlot[] {
  return SLOT_LETTERS.map((label, idx) => ({
    slotIndex: idx,
    slotLabel: label,
    busId: null,
    levelDb: -12,
    preFader: false,
    muted: false,
  }));
}

function createTrack(
  name: string,
  type: DawTrackType,
  channelFormat: DawChannelFormat,
  colorIdx: number
): DawTrack {
  const defaultColor = TRACK_COLORS[(16 + ((colorIdx * 3) % 16)) % TRACK_COLORS.length];
  return {
    id: uid('trk'),
    name,
    type,
    channelFormat: type === 'midi' || type === 'instrument' ? 'stereo' : channelFormat,
    color: defaultColor,
    heightPx: DAW_DEFAULT_TRACK_HEIGHT,
    inputSource:
      type === 'audio'
        ? channelFormat === 'stereo'
          ? 'mic:1-2'
          : 'mic:1'
        : type === 'aux'
          ? 'bus:bus-1'
          : type === 'midi' || type === 'instrument'
            ? 'midi:all'
            : 'master',
    midiInputPort: 'all',
    instrumentPreset: 'piano',
    outputBusId: 'master',
    volumeDb: 0,
    pan: channelFormat === 'stereo' || type === 'midi' || type === 'instrument' ? -1 : 0,
    panRight: 1,
    muted: false,
    solo: false,
    soloSafe: false,
    recordArm: false,
    recordSafe: false,
    inputMonitor: false,
    hidden: false,
    autoMode: 'read',
    trackView: 'waveform',
    inserts: createEmptyInserts(),
    sends: createEmptySends(),
    clips: [],
  };
}

function computeTrackSignalFlow(track: DawTrack): {
  effectiveFormat: DawChannelFormat;
  isMonoToStereo: boolean;
  switchSlotLabel: string | null;
} {
  if (track.channelFormat === 'stereo') {
    return { effectiveFormat: 'stereo', isMonoToStereo: false, switchSlotLabel: null };
  }
  for (const ins of track.inserts) {
    if (!ins || !ins.plugin || ins.bypassed) continue;
    if (ins.format === 'mono-to-stereo' || ins.format === 'stereo') {
      return {
        effectiveFormat: 'stereo',
        isMonoToStereo: true,
        switchSlotLabel: ins.slotLabel,
      };
    }
  }
  return { effectiveFormat: 'mono', isMonoToStereo: false, switchSlotLabel: null };
}

/**
 * 3-Color DFS Bus Cycle Detection matching Windows daw_engine.py:
 * Prevents Audio -> Bus -> Aux -> same Bus infinite feedback loops.
 */
function wouldCreateBusCycle(
  tracks: DawTrack[],
  sourceTrackId: string,
  candidateTargetBusId: string,
  viaSend: boolean
): boolean {
  if (!candidateTargetBusId || candidateTargetBusId === 'master') return false;
  // Build directed graph: busId -> downstream busIds reachable through Aux tracks
  const adj = new Map<string, Set<string>>();
  const addEdge = (fromBus: string, toBus: string) => {
    if (!fromBus || !toBus || toBus === 'master') return;
    if (!adj.has(fromBus)) adj.set(fromBus, new Set());
    adj.get(fromBus)!.add(toBus);
  };

  for (const t of tracks) {
    if (t.type !== 'aux') continue;
    const inBus = t.inputSource.startsWith('bus:') ? t.inputSource.slice(4) : '';
    if (!inBus) continue;
    const effOutBus =
      !viaSend && t.id === sourceTrackId ? candidateTargetBusId : t.outputBusId;
    if (effOutBus && effOutBus !== 'master') {
      addEdge(inBus, effOutBus);
    }
    for (const s of t.sends) {
      if (s.busId && !s.muted) addEdge(inBus, s.busId);
    }
    if (viaSend && t.id === sourceTrackId) {
      addEdge(inBus, candidateTargetBusId);
    }
  }

  // If the edited track is an Aux reading from inBus, verify inBus doesn't reach itself
  const edited = tracks.find((t) => t.id === sourceTrackId);
  if (edited && edited.type === 'aux' && edited.inputSource.startsWith('bus:')) {
    const startBus = edited.inputSource.slice(4);
    if (startBus === candidateTargetBusId) return true;
  }

  // 3-color DFS across full graph
  const color = new Map<string, number>(); // 0=unvisited, 1=visiting, 2=done
  const dfs = (u: string): boolean => {
    color.set(u, 1);
    for (const v of adj.get(u) || []) {
      const c = color.get(v) || 0;
      if (c === 1) return true;
      if (c === 0 && dfs(v)) return true;
    }
    color.set(u, 2);
    return false;
  };
  for (const node of adj.keys()) {
    if ((color.get(node) || 0) === 0 && dfs(node)) return true;
  }
  return false;
}

function encodeWavBytes(buffer: AudioBuffer, bitDepth: 16 | 24 | 32): Uint8Array {
  const numCh = buffer.numberOfChannels;
  const numFrames = buffer.length;
  const sr = Math.round(buffer.sampleRate);
  const bytesPerSample = bitDepth === 16 ? 2 : bitDepth === 24 ? 3 : 4;
  const blockAlign = numCh * bytesPerSample;
  const dataBytes = numFrames * blockAlign;
  const out = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(out);
  const writeAscii = (off: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, bitDepth === 32 ? 3 : 1, true); // 3 = IEEE Float, 1 = PCM
  view.setUint16(22, numCh, true);
  view.setUint32(24, sr, true);
  view.setUint32(28, sr * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataBytes, true);

  const channels: Float32Array[] = [];
  for (let c = 0; c < numCh; c++) channels.push(buffer.getChannelData(c));

  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    for (let c = 0; c < numCh; c++) {
      const s = clamp(channels[c][i] || 0, -1, 1);
      if (bitDepth === 16) {
        view.setInt16(offset, Math.round(s * 32767), true);
        offset += 2;
      } else if (bitDepth === 24) {
        const val = Math.round(clamp(s, -0.9999998, 0.9999998) * 8388607);
        view.setUint8(offset, val & 0xff);
        view.setUint8(offset + 1, (val >> 8) & 0xff);
        view.setUint8(offset + 2, (val >> 16) & 0xff);
        offset += 3;
      } else {
        view.setFloat32(offset, channels[c][i] || 0, true);
        offset += 4;
      }
    }
  }
  return new Uint8Array(out);
}

function triggerBlobDownload(bytes: Uint8Array, filename: string, mime = 'audio/wav') {
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const blob = new Blob([ab], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function createInitialSession(songTitle: string, bpmText: string, musicalKey: string): DawSessionState {
  const parsedBpm = Number(String(bpmText || '').replace(/[^0-9.]/g, ''));
  const bpm = Number.isFinite(parsedBpm) && parsedBpm >= 35 && parsedBpm <= 260 ? Math.round(parsedBpm) : 120;
  const beatTrack = createTrack('Instrumental Beat', 'audio', 'stereo', 0);
  const leadVox = createTrack('Lead Vocal', 'audio', 'mono', 11);
  const adlibs = createTrack('Adlibs / Doubles', 'audio', 'mono', 12);
  const voxBusAux = createTrack('Vox Verb Aux', 'aux', 'stereo', 15);
  voxBusAux.inputSource = 'bus:bus-1';
  const masterFader = createTrack('Master Fader', 'master', 'stereo', 17);
  masterFader.inputSource = 'master';

  return {
    sessionName: songTitle.trim() || 'Untitled Studio Session',
    bpm,
    musicalKey: musicalKey.trim() || 'C',
    sampleRate: 48000,
    bitDepth: 24,
    bufferSize: 64,
    theme: 'dark',
    highContrast: true,
    colorBrightness: 1.0,
    colorSaturation: 1.0,
    inputDeviceId: '',
    outputDeviceId: '',
    gridConfig: {
      unitMode: 'bars_beats',
      division: '1/4',
      dotted: false,
      triplet: false,
      minSecStep: '100ms',
      samplesStep: '1000smp',
    },
    viewMode: 'edit',
    narrowMix: false,
    showInsertsAE: true,
    showInsertsFJ: true,
    showSendsAE: true,
    showSendsFJ: true,
    showIO: true,
    buses: [
      { id: 'bus-1', name: 'Bus 1-2 (Vox Reverb)', width: 'stereo' },
      { id: 'bus-2', name: 'Bus 3-4 (Vocal Sum)', width: 'stereo' },
      { id: 'bus-3', name: 'Bus 5 (Mono Parallel)', width: 'mono' },
    ],
    groups: [
      { id: 'grp-all', name: '<ALL>', trackIds: [beatTrack.id, leadVox.id, adlibs.id, voxBusAux.id, masterFader.id], enabled: false },
      { id: 'grp-vox', name: '1 Vocals', trackIds: [leadVox.id, adlibs.id, voxBusAux.id], enabled: true },
    ],
    tracks: [beatTrack, leadVox, adlibs, voxBusAux, masterFader],
    memoryLocations: [
      { id: 'mkr-1', number: 1, timeSec: 0, name: 'Session Start' },
    ],
  };
}

export const StudioDawWorkspace: React.FC<StudioDawWorkspaceProps> = ({
  songTitle,
  bpmText,
  musicalKey,
  lyricsSheets,
  mainInstrumentalUrl,
  mainInstrumentalFile,
  mainInstrumentalName,
  audioReferences,
  availablePlugins,
  sessionLoadToken = 0,
  initialDawSession = null,
  sessionBitDepth = 24,
  sessionSampleRate = 48000,
  onDawStateChange,
  onRequestSaveSession,
  onRequestSaveAsSession,
  onRequestOpenDashboard,
  sessionId,
  sessionVocab,
  onSendTranscriptToLyrics,
}) => {
  const [session, setSession] = useState<DawSessionState>(() => {
    if (initialDawSession && Array.isArray(initialDawSession.tracks) && initialDawSession.tracks.length > 0) {
      return {
        ...createInitialSession(songTitle, bpmText, musicalKey),
        ...(initialDawSession as DawSessionState),
      };
    }
    const fresh = createInitialSession(songTitle, bpmText, musicalKey);
    fresh.bitDepth = sessionBitDepth;
    fresh.sampleRate = sessionSampleRate;
    return fresh;
  });
  const sessionRef = useRef<DawSessionState>(session);
  sessionRef.current = session;

  const [undoStack, setUndoStack] = useState<DawSessionState[]>([]);
  const [redoStack, setRedoStack] = useState<DawSessionState[]>([]);
  const [selectedTrackIds, setSelectedTrackIds] = useState<string[]>(() =>
    session.tracks[0] ? [session.tracks[0].id] : []
  );
  const selectionAnchorRef = useRef<string | null>(session.tracks[0]?.id || null);
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [clipboardClip, setClipboardClip] = useState<DawClip | null>(null);

  const onDawStateChangeRef = useRef(onDawStateChange);
  onDawStateChangeRef.current = onDawStateChange;
  const onRequestSaveSessionRef = useRef(onRequestSaveSession);
  onRequestSaveSessionRef.current = onRequestSaveSession;
  const onRequestSaveAsSessionRef = useRef(onRequestSaveAsSession);
  onRequestSaveAsSessionRef.current = onRequestSaveAsSession;
  const lastAppliedTokenRef = useRef<number>(sessionLoadToken);

  useEffect(() => {
    onDawStateChangeRef.current?.(session);
  }, [session]);

  useEffect(() => {
    if (lastAppliedTokenRef.current === sessionLoadToken) return;
    lastAppliedTokenRef.current = sessionLoadToken;
    const base = createInitialSession(songTitle, bpmText, musicalKey);
    base.bitDepth = sessionBitDepth;
    base.sampleRate = sessionSampleRate;
    const nextSession: DawSessionState =
      initialDawSession && Array.isArray(initialDawSession.tracks) && initialDawSession.tracks.length > 0
        ? { ...base, ...(initialDawSession as DawSessionState) }
        : base;
    setSession(nextSession);
    setUndoStack([]);
    setRedoStack([]);
    setSelectedTrackIds(nextSession.tracks[0] ? [nextSession.tracks[0].id] : []);
    selectionAnchorRef.current = nextSession.tracks[0]?.id || null;
    setSelectedClipId(null);
    setClipboardClip(null);
    setPlayheadSec(0);
    setSelectionRange(null);
    setStatusBanner(`Loaded isolated DAW session "${nextSession.sessionName}"`);
  }, [sessionLoadToken, initialDawSession, songTitle, bpmText, musicalKey, sessionBitDepth, sessionSampleRate]);

  // Edit modes & tools
  const [commandsFocus, setCommandsFocus] = useState<boolean>(true);
  const [editMode, setEditMode] = useState<DawEditMode>('grid');
  const [gridLinesVisible, setGridLinesVisible] = useState<boolean>(true);
  const [relativeGrid, setRelativeGrid] = useState<boolean>(false);
  const [gridDivision, setGridDivision] = useState<DawGridDivision>('1/4');
  const [gridDropdownOpen, setGridDropdownOpen] = useState<boolean>(false);
  const [nudgeUnit, setNudgeUnit] = useState<'10ms' | '100ms' | '1/16' | '1/4' | '100smp' | '1000smp'>('100ms');
  const [trackListOpen, setTrackListOpen] = useState<boolean>(true);
  const [clipListOpen, setClipListOpen] = useState<boolean>(false);
  const [trackFilter, setTrackFilter] = useState<string>('');
  const [clipFilter, setClipFilter] = useState<string>('');
  const [playlistMenuTrackId, setPlaylistMenuTrackId] = useState<string | null>(null);
  const [newGroupName, setNewGroupName] = useState<string>('');
  const [activeTool, setActiveTool] = useState<DawToolId>('smart');
  const [selectionRange, setSelectionRange] = useState<{ startSec: number; endSec: number; trackIds: string[] } | null>(null);
  const [insertionFollowsPlayback, setInsertionFollowsPlayback] = useState<boolean>(false);
  const [halfSpeed, setHalfSpeed] = useState<boolean>(false);
  const [loopPlayback, setLoopPlayback] = useState<boolean>(false);
  const [loopRecord, setLoopRecord] = useState<boolean>(false);
  const [quickPunch, setQuickPunch] = useState<boolean>(false);
  const [clickEnabled, setClickEnabled] = useState<boolean>(false);
  const [countoffEnabled, setCountoffEnabled] = useState<boolean>(false);
  const [isCountingOff, setIsCountingOff] = useState<boolean>(false);
  const [countoffLabel, setCountoffLabel] = useState<string>('');
  const countoffCancelRef = useRef<(() => void) | null>(null);

  // Transport & Zoom
  const [playheadSec, setPlayheadSec] = useState<number>(0);
  const playheadRef = useRef<number>(0);
  playheadRef.current = playheadSec;
  const [pixelsPerSec, setPixelsPerSec] = useState<number>(64);
  const pixelsPerSecRef = useRef<number>(64);
  pixelsPerSecRef.current = pixelsPerSec;
  const [verticalZoom, setVerticalZoom] = useState<number>(1.0);
  const [zoomTogglePrev, setZoomTogglePrev] = useState<number | null>(null);
  const [scrollLeftPx, setScrollLeftPx] = useState<number>(0);
  const [scrollTopPx, setScrollTopPx] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const isPlayingRef = useRef<boolean>(false);
  isPlayingRef.current = isPlaying;
  const [isRecording, setIsRecording] = useState<boolean>(false);
  const isRecordingRef = useRef<boolean>(false);
  isRecordingRef.current = isRecording;

  // Live Meters, XRUN Dropout Detection & Clip LEDs
  const [trackPeaks, setTrackPeaks] = useState<Record<string, number>>({});
  const [trackClipped, setTrackClipped] = useState<Record<string, boolean>>({});
  const [masterClipped, setMasterClipped] = useState<boolean>(false);
  const [masterPeak, setMasterPeak] = useState<number>(0);
  const [xrunCount, setXrunCount] = useState<number>(0);
  const lastAudioProcTimeRef = useRef<number>(0);

  // Real Audio I/O Device Enumeration
  const [inputDevices, setInputDevices] = useState<Array<{ deviceId: string; label: string; api?: string }>>([]);
  const [outputDevices, setOutputDevices] = useState<Array<{ deviceId: string; label: string; api?: string }>>([]);
  const [backendAsioNote, setBackendAsioNote] = useState<string>('Scanning browser Web Audio I/O (WASAPI/WDM via Windows OS).');

  // Audio Buffer store
  const buffersRef = useRef<Map<string, AudioBuffer>>(new Map());
  const [bufferRevision, setBufferRevision] = useState<number>(0);
  const importedInstUrlRef = useRef<string | null>(null);

  // Low-Latency Playback graph refs
  const warmAudioCtxRef = useRef<AudioContext | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const playbackCleanupsRef = useRef<Array<() => void>>([]);
  const playbackRafRef = useRef<number | null>(null);
  const playbackAnchorWallRef = useRef<number>(0);
  const playbackAnchorCtxRef = useRef<number>(0);
  const playbackAnchorSecRef = useRef<number>(0);
  const playbackAnalysersRef = useRef<Map<string, AnalyserNode>>(new Map());
  const masterAnalyserRef = useRef<AnalyserNode | null>(null);

  // Lossless PCM & Fallback Mic Recording refs
  const mediaRecRef = useRef<{
    stream: MediaStream | null;
    recorder: MediaRecorder | null;
    chunks: Blob[];
    pcmCtx: AudioContext | null;
    pcmSource: MediaStreamAudioSourceNode | null;
    pcmProc: ScriptProcessorNode | null;
    pcmChunks: Float32Array[][];
    pcmChannels: number;
    pcmSampleRate: number;
    startSec: number;
    targetTrackId: string | null;
    stopped: boolean;
  }>({
    stream: null,
    recorder: null,
    chunks: [],
    pcmCtx: null,
    pcmSource: null,
    pcmProc: null,
    pcmChunks: [],
    pcmChannels: 1,
    pcmSampleRate: 48000,
    startSec: 0,
    targetTrackId: null,
    stopped: false,
  });

  // MIDI Hardware + Virtual QWERTY Recording & Live Audition refs/state
  const [midiInputs, setMidiInputs] = useState<Array<{ id: string; name: string }>>([]);
  const [midiActivity, setMidiActivity] = useState<Record<string, number>>({});
  const [midiKeyboardOpen, setMidiKeyboardOpen] = useState<boolean>(false);
  const [midiOctave, setMidiOctave] = useState<number>(4);
  const [activeMidiPitches, setActiveMidiPitches] = useState<number[]>([]);
  const [inputQuantize, setInputQuantize] = useState<'off' | '1/4' | '1/8' | '1/16' | '1/32'>('off');
  const [midiMerge, setMidiMerge] = useState<boolean>(true);
  const [midiEditorTarget, setMidiEditorTarget] = useState<{ trackId: string; clipId: string } | null>(null);
  const liveMidiVoicesRef = useRef<Map<number, () => void>>(new Map());
  const liveMidiCtxRef = useRef<AudioContext | null>(null);
  const midiRecSessionRef = useRef<{
    active: boolean;
    startSec: number;
    trackIds: string[];
    clipIds: Record<string, string>;
    openNotes: Map<string, { pitch: number; startSec: number; velocity: number }>;
  }>({
    active: false,
    startSec: 0,
    trackIds: [],
    clipIds: {},
    openNotes: new Map(),
  });

  // Track Height Bottom-Edge Drag Resizing ref
  const trackResizeDragRef = useRef<{
    trackId: string;
    startY: number;
    origHeight: number;
    altKey: boolean;
    shiftKey: boolean;
  } | null>(null);

  // Custom Colors persisted across sessions
  const [customColors, setCustomColors] = useState<string[]>(() => loadCustomDawColors());

  // Timeline & Ruler refs
  const timelineContainerRef = useRef<HTMLDivElement | null>(null);
  const rulerCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const editGridCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const editTrackListRef = useRef<HTMLDivElement | null>(null);
  const editInsertsScrollRef = useRef<HTMLDivElement | null>(null);
  const mixScrollRef = useRef<HTMLDivElement | null>(null);
  const [editViewportWidth, setEditViewportWidth] = useState<number>(920);
  const [editViewportHeight, setEditViewportHeight] = useState<number>(460);
  const [mixViewportWidth, setMixViewportWidth] = useState<number>(1000);

  const clipDragRef = useRef<{
    mode: SmartToolZone | 'scrub' | null;
    trackId: string;
    clipId: string;
    neighborClipId?: string;
    startX: number;
    startY: number;
    anchorSec: number;
    origStartSec: number;
    origOffsetSec: number;
    origDurationSec: number;
    origSourceDurSec: number;
    origFadeInSec: number;
    origFadeOutSec: number;
    origNeighborFadeSec?: number;
  }>({
    mode: null,
    trackId: '',
    clipId: '',
    startX: 0,
    startY: 0,
    anchorSec: 0,
    origStartSec: 0,
    origOffsetSec: 0,
    origDurationSec: 0,
    origSourceDurSec: 0,
    origFadeInSec: 0,
    origFadeOutSec: 0,
  });

  // UI Menus, Context Menus, Modals & Drawers
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const menuBarRef = useRef<HTMLDivElement | null>(null);
  const [contextMenu, setContextMenu] = useState<DawContextMenuState | null>(null);
  const [insertClipboard, setInsertClipboard] = useState<DawInsertSlot | null>(null);
  const [soloedPlaylistKey, setSoloedPlaylistKey] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<string>('Studio Ready (Pro Tools 2021.6/2021.7 · 64-Bit Float Engine)');
  const [drawerOpen, setDrawerOpen] = useState<boolean>(false);

  useEffect(() => {
    const handleGlobalMouseDown = (ev: MouseEvent) => {
      if (openMenu && menuBarRef.current && !menuBarRef.current.contains(ev.target as Node)) {
        setOpenMenu(null);
      }
      if (playlistMenuTrackId) {
        setPlaylistMenuTrackId(null);
      }
    };
    const handleGlobalKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setOpenMenu(null);
        setGridDropdownOpen(false);
        setPlaylistMenuTrackId(null);
      }
    };
    window.addEventListener('mousedown', handleGlobalMouseDown);
    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => {
      window.removeEventListener('mousedown', handleGlobalMouseDown);
      window.removeEventListener('keydown', handleGlobalKeyDown);
    };
  }, [openMenu, playlistMenuTrackId]);
  const [aiPrompt, setAiPrompt] = useState<string>('');
  const [aiResponse, setAiResponse] = useState<string>('');
  const [aiLoading, setAiLoading] = useState<boolean>(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiModel, setAiModel] = useState<string>('');

  // Modals
  const [newTrackModalOpen, setNewTrackModalOpen] = useState<boolean>(false);
  const [newTrackCount, setNewTrackCount] = useState<number>(1);
  const [newTrackType, setNewTrackType] = useState<DawTrackType>('audio');
  const [newTrackFormat, setNewTrackFormat] = useState<DawChannelFormat>('mono');
  const [newTrackName, setNewTrackName] = useState<string>('Audio');

  const [pluginModalTarget, setPluginModalTarget] = useState<{ trackId: string; slotIndex: number } | null>(null);
  const [pluginSearch, setPluginSearch] = useState<string>('');
  const [bounceModalOpen, setBounceModalOpen] = useState<boolean>(false);
  const [bounceBitDepth, setBounceBitDepth] = useState<16 | 24 | 32>(24);
  const [bounceStems, setBounceStems] = useState<boolean>(true);
  const [bounceBusy, setBounceBusy] = useState<boolean>(false);
  const [ptxModalOpen, setPtxModalOpen] = useState<boolean>(false);
  const [ptxResult, setPtxResult] = useState<any | null>(null);
  const [ptxBusy, setPtxBusy] = useState<boolean>(false);
  const [busIoModalOpen, setBusIoModalOpen] = useState<boolean>(false);
  const [newBusName, setNewBusName] = useState<string>('Bus 7-8');
  const [newBusWidth, setNewBusWidth] = useState<DawChannelFormat>('stereo');
  const [playbackEngineModalOpen, setPlaybackEngineModalOpen] = useState<boolean>(false);
  const [shortcutsModalOpen, setShortcutsModalOpen] = useState<boolean>(false);
  const [shortcutFilter, setShortcutFilter] = useState<string>('');
  const [fadesModalOpen, setFadesModalOpen] = useState<boolean>(false);
  const [fadeInDraft, setFadeInDraft] = useState<number>(0.02);
  const [fadeOutDraft, setFadeOutDraft] = useState<number>(0.04);
  const [colorPaletteTrackId, setColorPaletteTrackId] = useState<string | null>(null);
  const [colorTargetMode, setColorTargetMode] = useState<'tracks' | 'clips' | 'markers'>('tracks');
  const [memoryLocModalOpen, setMemoryLocModalOpen] = useState<boolean>(false);
  const [newMarkerName, setNewMarkerName] = useState<string>('Verse');
  const [audioSuiteModalOpen, setAudioSuiteModalOpen] = useState<boolean>(false);
  const [audioSuiteOp, setAudioSuiteOp] = useState<AudioSuiteOperation>('normalize');
  const [transcribeModalOpen, setTranscribeModalOpen] = useState<boolean>(false);
  const [transcribeTargetClip, setTranscribeTargetClip] = useState<{ trackId: string; clipId: string; name: string; startSec: number } | null>(null);
  const [transcribeIsolateVocals, setTranscribeIsolateVocals] = useState<boolean>(false);
  const [transcribeLoading, setTranscribeLoading] = useState<boolean>(false);
  const [transcribeError, setTranscribeError] = useState<string | null>(null);
  const [transcribeSegments, setTranscribeSegments] = useState<TranscriptSegment[]>([]);
  const [transcribeFullText, setTranscribeFullText] = useState<string>('');
  const [transcribeMeta, setTranscribeMeta] = useState<string>('');
  const [marketplaceModalOpen, setMarketplaceModalOpen] = useState<boolean>(false);
  const [sessionSetupModalOpen, setSessionSetupModalOpen] = useState<boolean>(false);
  const [systemUsageModalOpen, setSystemUsageModalOpen] = useState<boolean>(false);
  const [transportWindowOpen, setTransportWindowOpen] = useState<boolean>(false);

  // Numpad ". + number + ." recall accumulator
  const numpadRecallRef = useRef<{ armed: boolean; digits: string; timerId: number | null }>({
    armed: false,
    digits: '',
    timerId: null,
  });

  const audioFileInputRef = useRef<HTMLInputElement | null>(null);
  const midiFileInputRef = useRef<HTMLInputElement | null>(null);
  const ptxFileInputRef = useRef<HTMLInputElement | null>(null);
  const jsonFileInputRef = useRef<HTMLInputElement | null>(null);

  const allPluginsCatalog = useMemo(() => {
    const map = new Map<string, AudioPluginDescriptor>();
    for (const p of BUILTIN_PRO_TOOLS_PLUGINS) map.set(p.id, p);
    for (const p of availablePlugins || []) {
      if (p && p.id && !map.has(p.id)) map.set(p.id, p);
    }
    return Array.from(map.values());
  }, [availablePlugins]);

  const themePalette = useMemo(() => {
    const base = session.theme === 'classic' ? PT_THEMES.classic : PT_THEMES.dark;
    if (session.theme === 'dark' && session.highContrast) {
      return {
        ...base,
        bgDeep: '#111111',
        panel: '#333333',
        panel2: '#2b2b2b',
        strip: '#2a2a2a',
        border: '#444444',
        borderDark: '#161616',
        text: '#f4f4f8',
      };
    }
    return base;
  }, [session.highContrast, session.theme]);

  const nudgeStepSec = useMemo(() => {
    const bpm = clamp(session.bpm || 120, 35, 260);
    const beat = 60 / bpm;
    const sr = session.sampleRate || 48000;
    switch (nudgeUnit) {
      case '10ms': return 0.01;
      case '100ms': return 0.1;
      case '1/16': return beat / 4;
      case '1/4': return beat;
      case '100smp': return 100 / sr;
      case '1000smp': return 1000 / sr;
      default: return 0.1;
    }
  }, [nudgeUnit, session.bpm, session.sampleRate]);

  const effectiveGridConfig: DawExtendedGridConfig = useMemo(
    () =>
      session.gridConfig || {
        unitMode: 'bars_beats',
        division: gridDivision,
        dotted: false,
        triplet: gridDivision.endsWith('T'),
        minSecStep: '100ms',
        samplesStep: '1000smp',
      },
    [gridDivision, session.gridConfig]
  );

  const primaryTrackId = selectedTrackIds[0] || session.tracks[0]?.id || '';

  const counts = useMemo(() => {
    let audio = 0;
    let aux = 0;
    let master = 0;
    let midi = 0;
    for (const t of session.tracks) {
      if (t.type === 'audio') audio++;
      else if (t.type === 'aux') aux++;
      else if (t.type === 'midi' || t.type === 'instrument') midi++;
      else master++;
    }
    return { audio, aux, master, midi, total: session.tracks.length };
  }, [session.tracks]);

  const pushUndoSnapshot = useCallback((curr: DawSessionState) => {
    setUndoStack((prev) => [...prev.slice(-34), JSON.parse(JSON.stringify(curr))]);
    setRedoStack([]);
  }, []);

  const mutateSession = useCallback(
    (updater: (prev: DawSessionState) => DawSessionState, recordUndo = true) => {
      setSession((prev) => {
        if (recordUndo) {
          setUndoStack((u) => [...u.slice(-34), JSON.parse(JSON.stringify(prev))]);
          setRedoStack([]);
        }
        return updater(prev);
      });
    },
    []
  );

  const undo = useCallback(() => {
    setUndoStack((u) => {
      if (!u.length) return u;
      const last = u[u.length - 1];
      setRedoStack((r) => [...r, JSON.parse(JSON.stringify(sessionRef.current))]);
      setSession(last);
      setStatusBanner('Undo');
      return u.slice(0, -1);
    });
  }, []);

  const redo = useCallback(() => {
    setRedoStack((r) => {
      if (!r.length) return r;
      const next = r[r.length - 1];
      setUndoStack((u) => [...u, JSON.parse(JSON.stringify(sessionRef.current))]);
      setSession(next);
      setStatusBanner('Redo');
      return r.slice(0, -1);
    });
  }, []);

  const gridStepSec = useMemo(() => {
    return computeExtendedGridStepSec(session.bpm || 120, session.sampleRate || 48000, effectiveGridConfig);
  }, [effectiveGridConfig, session.bpm, session.sampleRate]);

  const snapSec = useCallback(
    (sec: number, origSec = 0) => {
      return snapDawTime(sec, origSec, editMode, relativeGrid, gridStepSec);
    },
    [editMode, gridStepSec, relativeGrid]
  );

  // Scan real browser Web Audio & optional Windows WASAPI/ASIO backend devices (NEVER fake ASIO!)
  const refreshAudioHardwareDevices = useCallback(async () => {
    const ins: Array<{ deviceId: string; label: string; api?: string }> = [];
    const outs: Array<{ deviceId: string; label: string; api?: string }> = [];
    try {
      if (navigator.mediaDevices?.enumerateDevices) {
        const list = await navigator.mediaDevices.enumerateDevices();
        for (const d of list) {
          if (d.kind === 'audioinput') {
            ins.push({ deviceId: d.deviceId, label: d.label || `Audio Input ${ins.length + 1}`, api: 'WebAudio' });
          } else if (d.kind === 'audiooutput') {
            outs.push({ deviceId: d.deviceId, label: d.label || `Audio Output ${outs.length + 1}`, api: 'WebAudio' });
          }
        }
      }
    } catch {}
    let note = 'Reporting real browser audio I/O devices via Web Audio (OS WASAPI/WDM). ASIO is NOT simulated in browser mode.';
    try {
      const resp = await fetch('/api/daw/devices');
      if (resp.ok) {
        const data = await resp.json();
        const backendAsio = Array.isArray(data?.asio) ? data.asio : [];
        const hasRealAsio = backendAsio.length > 0;
        if (hasRealAsio) {
          note = `Detected ${backendAsio.length} native Windows ASIO device(s) on local backend.`;
        } else if (Array.isArray(data?.wasapi) && data.wasapi.length > 0) {
          note = `Local backend reports ${data.wasapi.length} WASAPI device(s). Zero fake ASIO entries.`;
        }
      }
    } catch {}
    setInputDevices(ins);
    setOutputDevices(outs);
    setBackendAsioNote(note);
  }, []);

  useEffect(() => {
    void refreshAudioHardwareDevices();
  }, [refreshAudioHardwareDevices]);

  // Auto-sync BPM & Key from Lyrics Studio if user hasn't added clips yet
  useEffect(() => {
    const parsedBpm = Number(String(bpmText || '').replace(/[^0-9.]/g, ''));
    setSession((prev) => {
      const nextBpm = Number.isFinite(parsedBpm) && parsedBpm >= 35 && parsedBpm <= 260 ? Math.round(parsedBpm) : prev.bpm;
      const nextKey = musicalKey?.trim() || prev.musicalKey;
      const nextTitle = songTitle?.trim() || prev.sessionName;
      if (prev.bpm === nextBpm && prev.musicalKey === nextKey && prev.sessionName === nextTitle) return prev;
      return { ...prev, bpm: nextBpm, musicalKey: nextKey, sessionName: nextTitle };
    });
  }, [songTitle, bpmText, musicalKey]);

  const loadAudioBufferIntoTrack = useCallback(
    (decoded: AudioBuffer, displayName: string, explicitTrackId?: string, explicitStartSec?: number) => {
      const key = uid('buf');
      buffersRef.current.set(key, decoded);
      setBufferRevision((r) => r + 1);

      const detectedFormat: DawChannelFormat = decoded.numberOfChannels >= 2 ? 'stereo' : 'mono';
      mutateSession((prev) => {
        const targetId =
          explicitTrackId ||
          prev.tracks.find((t) => t.type === 'audio' && t.id === selectedTrackIds[0])?.id ||
          prev.tracks.find((t) => t.type === 'audio')?.id;

        let nextTracks = [...prev.tracks];
        if (!targetId) {
          const created = createTrack(displayName.replace(/\.[^.]+$/, ''), 'audio', detectedFormat, prev.tracks.length);
          nextTracks.push(created);
        }
        const finalId = targetId || nextTracks[nextTracks.length - 1].id;
        nextTracks = nextTracks.map((t) => {
          if (t.id !== finalId) return t;
          const placementSec =
            explicitStartSec !== undefined && Number.isFinite(explicitStartSec)
              ? Math.max(0, explicitStartSec)
              : t.clips.length === 0
                ? 0
                : Math.max(0, ...t.clips.map((c) => c.startSec + c.durationSec));
          const clip: DawClip = {
            id: uid('clip'),
            name: displayName.replace(/\.[^.]+$/, ''),
            kind: 'audio',
            bufferKey: key,
            startSec: placementSec,
            offsetSec: 0,
            durationSec: decoded.duration,
            sourceDurationSec: decoded.duration,
            fadeInSec: 0.002,
            fadeOutSec: 0.002,
            gainDb: 0,
            muted: false,
            channels: decoded.numberOfChannels,
            sampleRate: decoded.sampleRate,
          };
          return {
            ...t,
            channelFormat: t.clips.length === 0 ? detectedFormat : t.channelFormat,
            clips: [...t.clips, clip],
          };
        });
        return { ...prev, tracks: nextTracks };
      });
      setStatusBanner(`Loaded "${displayName}" (${decoded.numberOfChannels >= 2 ? 'Stereo' : 'Mono'}, ${decoded.sampleRate} Hz)`);
    },
    [mutateSession, selectedTrackIds]
  );

  const loadBlobOrFileIntoTrack = useCallback(
    async (fileOrUrl: File | string, displayName: string, explicitTrackId?: string, explicitStartSec?: number) => {
      try {
        setStatusBanner(`Decoding "${displayName}"...`);
        let fileObj: File;
        if (typeof fileOrUrl === 'string') {
          const resp = await fetch(fileOrUrl);
          const blob = await resp.blob();
          fileObj = new File([blob], displayName || 'audio.wav', { type: blob.type || 'audio/wav' });
        } else {
          fileObj = fileOrUrl;
        }
        const decoded = await decodeAudioFileOnce(fileObj);
        if (!decoded) {
          throw new Error(`Could not decode audio "${displayName}".`);
        }
        loadAudioBufferIntoTrack(decoded, displayName, explicitTrackId, explicitStartSec);
      } catch (err) {
        setStatusBanner(`Audio decode failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [loadAudioBufferIntoTrack]
  );

  // Auto-load Main Instrumental from Lyrics Studio once into Track 1 if Track 1 has no clips
  useEffect(() => {
    const sourceUrl = mainInstrumentalUrl;
    if (!sourceUrl && !mainInstrumentalFile) return;
    if (importedInstUrlRef.current === (sourceUrl || mainInstrumentalFile?.name)) return;
    const trk1 = sessionRef.current.tracks[0];
    if (!trk1 || trk1.clips.length > 0) return;
    importedInstUrlRef.current = sourceUrl || mainInstrumentalFile?.name || null;
    void loadBlobOrFileIntoTrack(
      mainInstrumentalFile || (sourceUrl as string),
      mainInstrumentalName || 'Main Instrumental.wav',
      trk1.id,
      0
    );
  }, [mainInstrumentalUrl, mainInstrumentalFile, mainInstrumentalName, loadBlobOrFileIntoTrack]);

  // Measure Edit / Mix viewports accurately with ResizeObserver (timelineContainerRef already excludes left panels!)
  useEffect(() => {
    const updateSizes = () => {
      if (timelineContainerRef.current) {
        const nextW = Math.max(240, timelineContainerRef.current.clientWidth || 920);
        const nextH = Math.max(200, timelineContainerRef.current.clientHeight || 460);
        setEditViewportWidth((prev) => (prev === nextW ? prev : nextW));
        setEditViewportHeight((prev) => (prev === nextH ? prev : nextH));
      }
      if (mixScrollRef.current) {
        const nextMixW = mixScrollRef.current.clientWidth || 1000;
        setMixViewportWidth((prev) => (prev === nextMixW ? prev : nextMixW));
      }
    };
    updateSizes();
    let roRaf: number | null = null;
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && timelineContainerRef.current) {
      ro = new ResizeObserver(() => {
        if (roRaf !== null) cancelAnimationFrame(roRaf);
        roRaf = requestAnimationFrame(() => {
          roRaf = null;
          updateSizes();
        });
      });
      ro.observe(timelineContainerRef.current);
    }
    window.addEventListener('resize', updateSizes);
    return () => {
      if (roRaf !== null) cancelAnimationFrame(roRaf);
      if (ro) ro.disconnect();
      window.removeEventListener('resize', updateSizes);
    };
  }, [session.viewMode, drawerOpen, session.showInsertsAE, session.showInsertsFJ, session.showSendsAE, session.showSendsFJ]);

  // Per-track bottom-edge drag resizing mouse listeners (Alt+Drag = all tracks, Alt+Shift+Drag = selected tracks)
  useEffect(() => {
    const onMove = (ev: MouseEvent) => {
      const drag = trackResizeDragRef.current;
      if (!drag) return;
      const nextH = clamp(Math.round(drag.origHeight + (ev.clientY - drag.startY)), DAW_MIN_TRACK_HEIGHT, DAW_MAX_TRACK_HEIGHT);
      const alt = ev.altKey || drag.altKey;
      const shift = ev.shiftKey || drag.shiftKey;
      setSession((prev) => ({
        ...prev,
        tracks: prev.tracks.map((t) => {
          const hit = alt && shift ? selectedTrackIds.includes(t.id) : alt ? true : t.id === drag.trackId;
          return hit ? { ...t, heightPx: nextH } : t;
        }),
      }));
    };
    const onUp = () => {
      if (trackResizeDragRef.current) {
        trackResizeDragRef.current = null;
      }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [selectedTrackIds]);

  // Helper: get target tracks respecting Alt+Click (all) and Alt+Shift+Click (selected)
  const getTargetTrackIds = useCallback(
    (clickedId: string, e?: React.MouseEvent | MouseEvent) => {
      if (e && e.altKey && e.shiftKey && selectedTrackIds.length > 0) return selectedTrackIds;
      if (e && e.altKey && !e.shiftKey) return sessionRef.current.tracks.map((t) => t.id);
      return [clickedId];
    },
    [selectedTrackIds]
  );

  const handleTrackSelect = useCallback(
    (clickedId: string, e?: React.MouseEvent) => {
      const orderedIds = sessionRef.current.tracks.map((t) => t.id);
      const { nextSelected, nextAnchor } = computeProToolsTrackSelection(
        orderedIds,
        selectedTrackIds,
        clickedId,
        selectionAnchorRef.current,
        {
          shiftKey: e?.shiftKey,
          ctrlKey: e?.ctrlKey,
          metaKey: e?.metaKey,
          altKey: e?.altKey,
        }
      );
      selectionAnchorRef.current = nextAnchor;
      setSelectedTrackIds(nextSelected);
    },
    [selectedTrackIds]
  );

  const handleToggleMute = useCallback(
    (trackId: string, e?: React.MouseEvent) => {
      const targets = new Set(getTargetTrackIds(trackId, e));
      mutateSession((prev) => {
        const clicked = prev.tracks.find((t) => t.id === trackId);
        const nextVal = !(clicked?.muted);
        return {
          ...prev,
          tracks: prev.tracks.map((t) => (targets.has(t.id) ? { ...t, muted: nextVal } : t)),
        };
      });
    },
    [getTargetTrackIds, mutateSession]
  );

  const handleToggleSolo = useCallback(
    (trackId: string, e?: React.MouseEvent) => {
      if (e && (e.ctrlKey || e.metaKey)) {
        mutateSession((prev) => ({
          ...prev,
          tracks: prev.tracks.map((t) => (t.id === trackId ? { ...t, soloSafe: !t.soloSafe } : t)),
        }));
        return;
      }
      const targets = new Set(getTargetTrackIds(trackId, e));
      mutateSession((prev) => {
        const clicked = prev.tracks.find((t) => t.id === trackId);
        const nextVal = !(clicked?.solo);
        return {
          ...prev,
          tracks: prev.tracks.map((t) => (targets.has(t.id) ? { ...t, solo: nextVal } : t)),
        };
      });
    },
    [getTargetTrackIds, mutateSession]
  );

  const handleToggleRecordArm = useCallback(
    (trackId: string, e?: React.MouseEvent) => {
      if (e && (e.ctrlKey || e.metaKey)) {
        mutateSession((prev) => ({
          ...prev,
          tracks: prev.tracks.map((t) => (t.id === trackId ? { ...t, recordSafe: !t.recordSafe } : t)),
        }));
        return;
      }
      const targets = new Set(getTargetTrackIds(trackId, e));
      mutateSession((prev) => {
        const clicked = prev.tracks.find((t) => t.id === trackId);
        const nextVal = !(clicked?.recordArm);
        return {
          ...prev,
          tracks: prev.tracks.map((t) =>
            targets.has(t.id) && (t.type === 'audio' || t.type === 'midi' || t.type === 'instrument') && !t.recordSafe
              ? { ...t, recordArm: nextVal }
              : t
          ),
        };
      });
    },
    [getTargetTrackIds, mutateSession]
  );

  const handleToggleInputMonitor = useCallback(
    (trackId: string, e?: React.MouseEvent) => {
      const targets = new Set(getTargetTrackIds(trackId, e));
      mutateSession((prev) => {
        const clicked = prev.tracks.find((t) => t.id === trackId);
        const nextVal = !(clicked?.inputMonitor);
        return {
          ...prev,
          tracks: prev.tracks.map((t) =>
            targets.has(t.id) && (t.type === 'audio' || t.type === 'midi' || t.type === 'instrument')
              ? { ...t, inputMonitor: nextVal }
              : t
          ),
        };
      });
    },
    [getTargetTrackIds, mutateSession]
  );

  const handleVolumeChange = useCallback(
    (trackId: string, volumeDb: number, e?: React.MouseEvent | React.ChangeEvent) => {
      const alt = Boolean((e as React.MouseEvent)?.altKey);
      const targets = alt && (e as React.MouseEvent)?.shiftKey && selectedTrackIds.length > 0
        ? new Set(selectedTrackIds)
        : alt
          ? new Set(sessionRef.current.tracks.map((t) => t.id))
          : new Set([trackId]);
      mutateSession(
        (prev) => ({
          ...prev,
          tracks: prev.tracks.map((t) => (targets.has(t.id) ? { ...t, volumeDb: clamp(volumeDb, -60, 12) } : t)),
        }),
        false
      );
    },
    [mutateSession, selectedTrackIds]
  );

  // Live MIDI Synth Audition + Recording Event Handlers
  const ensureLiveMidiCtx = useCallback((): AudioContext | null => {
    try {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!liveMidiCtxRef.current || liveMidiCtxRef.current.state === 'closed') {
        liveMidiCtxRef.current = new Ctx({ latencyHint: 'interactive', sampleRate: clamp(sessionRef.current.sampleRate || 48000, 44100, 192000) });
      }
      if (liveMidiCtxRef.current.state === 'suspended') {
        void liveMidiCtxRef.current.resume();
      }
      return liveMidiCtxRef.current;
    } catch {
      return null;
    }
  }, []);

  const handleIncomingMidiNoteOn = useCallback(
    (pitch: number, velocity = 100, sourcePortId = 'qwerty') => {
      const safePitch = clamp(Math.round(pitch), 0, 127);
      const safeVel = clamp(Math.round(velocity), 1, 127);
      setActiveMidiPitches((prev) => (prev.includes(safePitch) ? prev : [...prev, safePitch]));

      const armedMidiTracks = sessionRef.current.tracks.filter(
        (t) =>
          (t.type === 'midi' || t.type === 'instrument') &&
          !t.recordSafe &&
          (t.recordArm || t.inputMonitor) &&
          (t.midiInputPort === 'all' || t.midiInputPort === sourcePortId || sourcePortId === 'qwerty')
      );
      const fallbackSel = sessionRef.current.tracks.find(
        (t) => t.id === primaryTrackId && (t.type === 'midi' || t.type === 'instrument')
      );
      const targets = armedMidiTracks.length > 0 ? armedMidiTracks : fallbackSel ? [fallbackSel] : [];

      if (targets.length > 0) {
        const now = Date.now();
        setMidiActivity((prev) => {
          const next = { ...prev };
          for (const t of targets) next[t.id] = now;
          return next;
        });
        const ctx = ensureLiveMidiCtx();
        if (ctx) {
          const prevStop = liveMidiVoicesRef.current.get(safePitch);
          if (prevStop) prevStop();
          const preset = targets[0].instrumentPreset || 'piano';
          const outGain = ctx.createGain();
          outGain.gain.value = dbToLinear(targets[0].volumeDb) * 0.75;
          outGain.connect(ctx.destination);
          const stopVoice = scheduleMidiVoiceOnContext(ctx, outGain, safePitch, safeVel, ctx.currentTime, 2.2, preset);
          liveMidiVoicesRef.current.set(safePitch, () => {
            stopVoice();
            try { outGain.disconnect(); } catch {}
          });
        }
      }

      // Record note into active MIDI recording clip if recording!
      const mRec = midiRecSessionRef.current;
      if (isRecordingRef.current && mRec.active) {
        const rawLocalSec = Math.max(0, playheadRef.current - mRec.startSec);
        const qStep = inputQuantize !== 'off' ? getGridDivisionStepSec(sessionRef.current.bpm || 120, inputQuantize) : 0;
        const localStart = qStep > 0 ? Math.max(0, Math.round(rawLocalSec / qStep) * qStep) : rawLocalSec;
        for (const tid of mRec.trackIds) {
          const key = `${tid}:${safePitch}`;
          mRec.openNotes.set(key, { pitch: safePitch, startSec: localStart, velocity: safeVel });
        }
      }
    },
    [ensureLiveMidiCtx, inputQuantize, primaryTrackId]
  );

  const handleIncomingMidiNoteOff = useCallback(
    (pitch: number) => {
      const safePitch = clamp(Math.round(pitch), 0, 127);
      setActiveMidiPitches((prev) => prev.filter((p) => p !== safePitch));
      const stopVoice = liveMidiVoicesRef.current.get(safePitch);
      if (stopVoice) {
        stopVoice();
        liveMidiVoicesRef.current.delete(safePitch);
      }

      const mRec = midiRecSessionRef.current;
      if (isRecordingRef.current && mRec.active) {
        const rawLocalEnd = Math.max(0.05, playheadRef.current - mRec.startSec);
        for (const tid of mRec.trackIds) {
          const key = `${tid}:${safePitch}`;
          const openNote = mRec.openNotes.get(key);
          if (!openNote) continue;
          mRec.openNotes.delete(key);
          const noteDur = Math.max(0.06, rawLocalEnd - openNote.startSec);
          const noteObj: DawMidiNote = {
            id: uid('mn'),
            pitch: safePitch,
            startSec: openNote.startSec,
            durationSec: noteDur,
            velocity: openNote.velocity,
          };
          const clipId = mRec.clipIds[tid];
          if (!clipId) continue;
          setSession((prev) => ({
            ...prev,
            tracks: prev.tracks.map((t) => {
              if (t.id !== tid) return t;
              return {
                ...t,
                clips: t.clips.map((c) => {
                  if (c.id !== clipId) return c;
                  const nextNotes = [...(c.midiNotes || []), noteObj];
                  const nextDur = Math.max(c.durationSec, openNote.startSec + noteDur + 0.25);
                  return { ...c, midiNotes: nextNotes, durationSec: nextDur, sourceDurationSec: nextDur };
                }),
              };
            }),
          }));
        }
      }
    },
    []
  );

  // Web MIDI API Hardware Input Listener
  useEffect(() => {
    const nav = navigator as unknown as { requestMIDIAccess?: () => Promise<any> };
    if (typeof nav?.requestMIDIAccess !== 'function') return;
    let accessObj: any = null;
    let cancelled = false;
    const bindInputs = (acc: any) => {
      const list: Array<{ id: string; name: string }> = [];
      if (!acc?.inputs) return;
      acc.inputs.forEach((input: any) => {
        list.push({ id: input.id, name: input.name || `MIDI Port ${list.length + 1}` });
        input.onmidimessage = (msg: any) => {
          const d: Uint8Array = msg?.data;
          if (!d || d.length < 2) return;
          const status = d[0] & 0xf0;
          const note = d[1];
          const vel = d.length > 2 ? d[2] : 0;
          if (status === 0x90 && vel > 0) {
            handleIncomingMidiNoteOn(note, vel, input.id);
          } else if (status === 0x80 || (status === 0x90 && vel === 0)) {
            handleIncomingMidiNoteOff(note);
          }
        };
      });
      setMidiInputs(list);
    };
    nav
      .requestMIDIAccess()
      .then((acc) => {
        if (cancelled) return;
        accessObj = acc;
        bindInputs(acc);
        acc.onstatechange = () => bindInputs(acc);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      if (accessObj?.inputs) {
        accessObj.inputs.forEach((inp: any) => {
          inp.onmidimessage = null;
        });
      }
    };
  }, [handleIncomingMidiNoteOff, handleIncomingMidiNoteOn]);

  // Stop Playback / Cancel any active Count-Off helper
  const stopPlayback = useCallback(() => {
    if (countoffCancelRef.current) {
      countoffCancelRef.current();
      countoffCancelRef.current = null;
    }
    setIsCountingOff(false);
    setCountoffLabel('');
    if (playbackRafRef.current !== null) {
      cancelAnimationFrame(playbackRafRef.current);
      playbackRafRef.current = null;
    }
    for (const fn of playbackCleanupsRef.current) {
      try {
        fn();
      } catch {}
    }
    playbackCleanupsRef.current = [];
    playbackAnalysersRef.current.clear();
    masterAnalyserRef.current = null;
    if (audioCtxRef.current && audioCtxRef.current !== warmAudioCtxRef.current) {
      try {
        void audioCtxRef.current.close();
      } catch {}
    }
    audioCtxRef.current = null;
    setIsPlaying(false);
    setTrackPeaks({});
    setMasterPeak(0);
    if (!insertionFollowsPlayback && !isRecordingRef.current) {
      setPlayheadSec(playbackAnchorSecRef.current);
    }
  }, [insertionFollowsPlayback]);

  // Start Real Ultra-Low-Latency Multitrack Audio + MIDI Web Audio Playback
  const startPlayback = useCallback(
    async (fromSec?: number) => {
      stopPlayback();
      const s = sessionRef.current;
      const startPos = Math.max(0, fromSec !== undefined ? fromSec : playheadRef.current);
      const rate = halfSpeed ? 0.5 : 1.0;

      const desiredSr = clamp(s.sampleRate || 48000, 44100, 192000);
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      let ctx = warmAudioCtxRef.current;
      if (!ctx || ctx.state === 'closed' || Math.round(ctx.sampleRate) !== Math.round(desiredSr)) {
        if (ctx && ctx.state !== 'closed') {
          try { void ctx.close(); } catch {}
        }
        ctx = new Ctx({ latencyHint: 'interactive', sampleRate: desiredSr });
        warmAudioCtxRef.current = ctx;
      }
      if (s.outputDeviceId && typeof (ctx as unknown as { setSinkId?: (id: string) => Promise<void> }).setSinkId === 'function') {
        try {
          await (ctx as unknown as { setSinkId: (id: string) => Promise<void> }).setSinkId(s.outputDeviceId);
        } catch {}
      }
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      audioCtxRef.current = ctx;

      const cleanups: Array<() => void> = [];
      const anySolo = s.tracks.some((t) => t.solo);

      // Master bus chain
      const masterTrack = s.tracks.find((t) => t.type === 'master');
      const masterSum = ctx.createGain();
      masterSum.gain.value = 1;
      const masterFader = ctx.createGain();
      masterFader.gain.value = masterTrack && !masterTrack.muted ? dbToLinear(masterTrack.volumeDb) : 1;
      const masterAnalyser = ctx.createAnalyser();
      masterAnalyser.fftSize = 256;
      masterAnalyserRef.current = masterAnalyser;

      const masterInsertSlots: AudioPluginSlotState[] = (masterTrack?.inserts || [])
        .filter((ins) => ins.plugin)
        .map((ins) => ({
          slotIndex: ins.slotIndex,
          slotLabel: ins.slotLabel,
          plugin: ins.plugin,
          bypassed: ins.bypassed,
          params: ins.params,
        }));

      const masterGraph = buildWebAudioInsertChain(ctx, masterInsertSlots, masterAnalyser);
      masterSum.connect(masterFader);
      masterFader.connect(masterGraph.input);
      masterAnalyser.connect(ctx.destination);
      cleanups.push(masterGraph.cleanup, () => {
        try {
          masterSum.disconnect();
          masterFader.disconnect();
          masterAnalyser.disconnect();
        } catch {}
      });

      // Create bus summing nodes
      const busInputMap = new Map<string, GainNode>();
      for (const bus of s.buses) {
        const g = ctx.createGain();
        g.gain.value = 1;
        busInputMap.set(bus.id, g);
        cleanups.push(() => {
          try {
            g.disconnect();
          } catch {}
        });
      }

      // Track output nodes & insert chains
      const trackPostFaderMap = new Map<string, GainNode>();
      const trackPreFaderMap = new Map<string, GainNode>();

      for (const trk of s.tracks) {
        if (trk.type === 'master') continue;
        const hasSoloPlaylistOnTrack = Boolean(soloedPlaylistKey && soloedPlaylistKey.startsWith(`${trk.id}:`));
        const audible = !trk.muted && !hasSoloPlaylistOnTrack && (!anySolo || trk.solo || trk.soloSafe || trk.type === 'aux');
        const preFaderNode = ctx.createGain();
        preFaderNode.gain.value = 1;
        const faderNode = ctx.createGain();
        faderNode.gain.value = audible ? dbToLinear(trk.volumeDb) : 0;

        const flow = computeTrackSignalFlow(trk);
        const panVal = flow.effectiveFormat === 'stereo' ? (trk.pan + trk.panRight) * 0.5 : trk.pan;
        const panner = ctx.createStereoPanner();
        panner.pan.value = clamp(panVal, -1, 1);

        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        playbackAnalysersRef.current.set(trk.id, analyser);

        const insertSlots: AudioPluginSlotState[] = trk.inserts
          .filter((ins) => ins.plugin)
          .map((ins) => ({
            slotIndex: ins.slotIndex,
            slotLabel: ins.slotLabel,
            plugin: ins.plugin,
            bypassed: ins.bypassed,
            params: ins.params,
          }));
        const insGraph = buildWebAudioInsertChain(ctx, insertSlots, preFaderNode);
        preFaderNode.connect(faderNode);
        faderNode.connect(panner);
        panner.connect(analyser);

        const targetDest = trk.outputBusId && trk.outputBusId !== 'master'
          ? busInputMap.get(trk.outputBusId) || masterSum
          : masterSum;
        analyser.connect(targetDest);

        // Sends A-J
        for (const send of trk.sends) {
          if (!send.busId || send.muted) continue;
          const bNode = busInputMap.get(send.busId);
          if (!bNode) continue;
          const sg = ctx.createGain();
          sg.gain.value = audible ? dbToLinear(send.levelDb) : 0;
          if (send.preFader) preFaderNode.connect(sg);
          else faderNode.connect(sg);
          sg.connect(bNode);
          cleanups.push(() => {
            try {
              sg.disconnect();
            } catch {}
          });
        }

        // If Aux reading from a bus
        if (trk.type === 'aux' && trk.inputSource.startsWith('bus:')) {
          const inBus = trk.inputSource.slice(4);
          const bNode = busInputMap.get(inBus);
          if (bNode) {
            bNode.connect(insGraph.input);
          }
        }

        trackPreFaderMap.set(trk.id, insGraph.input as GainNode);
        trackPostFaderMap.set(trk.id, faderNode);
        cleanups.push(insGraph.cleanup, () => {
          try {
            preFaderNode.disconnect();
            faderNode.disconnect();
            panner.disconnect();
            analyser.disconnect();
          } catch {}
        });
      }

      // Ultra-low-latency audio scheduling lookahead (4ms @ <=64 buffer)
      const lookaheadSec = s.bufferSize <= 64 ? 0.004 : s.bufferSize <= 128 ? 0.008 : 0.014;
      const audioStartCtxTime = ctx.currentTime + lookaheadSec;
      let maxEndSec = 8;

      for (const trk of s.tracks) {
        const destInput = trackPreFaderMap.get(trk.id);
        if (!destInput) continue;

        if (trk.type === 'audio') {
          for (const clip of trk.clips) {
            if (clip.muted) continue;
            const buf = buffersRef.current.get(clip.bufferKey);
            if (!buf) continue;
            const clipEnd = clip.startSec + clip.durationSec;
            maxEndSec = Math.max(maxEndSec, clipEnd);
            if (clipEnd <= startPos) continue;

            const src = ctx.createBufferSource();
            src.buffer = buf;
            src.playbackRate.value = rate;

            const clipGain = ctx.createGain();
            const baseLin = dbToLinear(clip.gainDb || 0);
            clipGain.gain.value = baseLin;

            const schedWhen = clip.startSec >= startPos ? audioStartCtxTime + (clip.startSec - startPos) / rate : audioStartCtxTime;
            const bufOffset = clip.startSec >= startPos
              ? clip.offsetSec
              : clip.offsetSec + (startPos - clip.startSec);
            const playDur = Math.max(0.005, clipEnd - Math.max(startPos, clip.startSec));

            if (clip.fadeInSec > 0.002 && clip.startSec >= startPos) {
              clipGain.gain.setValueAtTime(0.0001, schedWhen);
              clipGain.gain.linearRampToValueAtTime(baseLin, schedWhen + Math.min(clip.fadeInSec / rate, playDur * 0.45));
            }
            if (clip.fadeOutSec > 0.002) {
              const foDur = Math.min(clip.fadeOutSec / rate, playDur * 0.45);
              const foStart = schedWhen + playDur / rate - foDur;
              if (foStart > schedWhen) {
                clipGain.gain.setValueAtTime(baseLin, foStart);
                clipGain.gain.linearRampToValueAtTime(0.0001, schedWhen + playDur / rate);
              }
            }

            src.connect(clipGain);
            clipGain.connect(destInput);
            try {
              src.start(schedWhen, Math.max(0, bufOffset), Math.max(0.001, playDur));
            } catch {}
            cleanups.push(() => {
              try {
                src.stop();
                src.disconnect();
                clipGain.disconnect();
              } catch {}
            });
          }
        } else if (trk.type === 'midi' || trk.type === 'instrument') {
          const preset = trk.instrumentPreset || 'piano';
          for (const clip of trk.clips) {
            if (clip.muted) continue;
            const clipEnd = clip.startSec + clip.durationSec;
            maxEndSec = Math.max(maxEndSec, clipEnd);
            if (clipEnd <= startPos) continue;
            for (const note of clip.midiNotes || []) {
              const absStart = clip.startSec + Math.max(0, note.startSec - clip.offsetSec);
              const absEnd = Math.min(clipEnd, absStart + note.durationSec);
              if (absEnd <= startPos || absStart >= clipEnd) continue;
              const effStart = Math.max(startPos, absStart);
              const noteDur = Math.max(0.03, (absEnd - effStart) / rate);
              const whenSec = audioStartCtxTime + (effStart - startPos) / rate;
              const stopNote = scheduleMidiVoiceOnContext(
                ctx,
                destInput,
                note.pitch,
                note.velocity,
                whenSec,
                noteDur,
                preset
              );
              cleanups.push(stopNote);
            }
          }
        }
      }

      // Metronome Click scheduler when enabled
      let nextClickBeat = Math.ceil((startPos * (s.bpm || 120)) / 60);
      const clickStepSec = 60 / clamp(s.bpm || 120, 30, 300);

      playbackCleanupsRef.current = cleanups;
      playbackAnchorWallRef.current = performance.now();
      playbackAnchorCtxRef.current = audioStartCtxTime;
      playbackAnchorSecRef.current = startPos;
      setIsPlaying(true);

      const meterBuf = new Float32Array(256);
      const masterBuf = new Float32Array(256);

      const tick = () => {
        if (!audioCtxRef.current) return;
        // Exact audio-clock locked playhead (eliminates visual-ahead-of-audio drift!)
        const rawAudioElapsed = Math.max(0, ctx.currentTime - playbackAnchorCtxRef.current) * rate;
        const currSec = playbackAnchorSecRef.current + rawAudioElapsed;

        // Smooth Page-Scroll during playback so playhead & active clips stay visible & aligned
        const tc = timelineContainerRef.current;
        if (tc) {
          const phWorldX = currSec * pixelsPerSecRef.current;
          const viewW = tc.clientWidth || 600;
          if (phWorldX > tc.scrollLeft + viewW - 48 || phWorldX < tc.scrollLeft) {
            const nextScroll = Math.max(0, phWorldX - viewW * 0.2);
            tc.scrollLeft = nextScroll;
            setScrollLeftPx(nextScroll);
          }
        }

        if (clickEnabled && currSec >= nextClickBeat * clickStepSec - 0.04) {
          const clickTime = nextClickBeat * clickStepSec;
          const accent = nextClickBeat % 4 === 0;
          const osc = ctx.createOscillator();
          const cg = ctx.createGain();
          osc.frequency.value = accent ? 1320 : 880;
          cg.gain.setValueAtTime(0.18, ctx.currentTime);
          cg.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.045);
          osc.connect(cg);
          cg.connect(ctx.destination);
          osc.start();
          osc.stop(ctx.currentTime + 0.05);
          nextClickBeat = Math.floor(clickTime / clickStepSec) + 1;
        }

        // Sample live meters
        const nextPeaks: Record<string, number> = {};
        const nextClips: Record<string, boolean> = {};
        playbackAnalysersRef.current.forEach((an, tid) => {
          an.getFloatTimeDomainData(meterBuf);
          let pk = 0;
          for (let i = 0; i < meterBuf.length; i++) {
            const a = Math.abs(meterBuf[i]);
            if (a > pk) pk = a;
          }
          nextPeaks[tid] = pk;
          if (pk >= 0.99) nextClips[tid] = true;
        });
        if (masterAnalyserRef.current) {
          masterAnalyserRef.current.getFloatTimeDomainData(masterBuf);
          let mp = 0;
          for (let i = 0; i < masterBuf.length; i++) {
            const a = Math.abs(masterBuf[i]);
            if (a > mp) mp = a;
          }
          setMasterPeak(mp);
          if (mp >= 0.99) setMasterClipped(true);
        }
        setTrackPeaks(nextPeaks);
        if (Object.keys(nextClips).length > 0) {
          setTrackClipped((prev) => ({ ...prev, ...nextClips }));
        }

        const loopStart = selectionRange && selectionRange.endSec - selectionRange.startSec > 0.15
          ? selectionRange.startSec
          : playbackAnchorSecRef.current;
        const loopEnd = selectionRange && selectionRange.endSec - selectionRange.startSec > 0.15
          ? selectionRange.endSec
          : maxEndSec;

        if (loopPlayback && currSec >= loopEnd && loopEnd > loopStart + 0.15) {
          void startPlayback(loopStart);
          return;
        }
        if (!isRecordingRef.current && currSec >= maxEndSec + 1.5) {
          stopPlayback();
          return;
        }
        setPlayheadSec(currSec);
        playbackRafRef.current = requestAnimationFrame(tick);
      };
      playbackRafRef.current = requestAnimationFrame(tick);
    },
    [clickEnabled, halfSpeed, loopPlayback, selectionRange, soloedPlaylistKey, stopPlayback]
  );

  // Execute 1-Bar Pro Tools Count-Off Pre-Roll before recording/playback when armed
  const runCountoffPreRoll = useCallback(async (): Promise<boolean> => {
    const s = sessionRef.current;
    const beatSec = 60 / clamp(s.bpm || 120, 30, 300);
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    let ctx = warmAudioCtxRef.current;
    if (!ctx || ctx.state === 'closed') {
      ctx = new Ctx({ latencyHint: 'interactive', sampleRate: clamp(s.sampleRate || 48000, 44100, 192000) });
      warmAudioCtxRef.current = ctx;
    }
    if (ctx.state === 'suspended') await ctx.resume();

    setIsCountingOff(true);
    let aborted = false;
    const timers: number[] = [];
    countoffCancelRef.current = () => {
      aborted = true;
      timers.forEach((t) => window.clearTimeout(t));
      setIsCountingOff(false);
      setCountoffLabel('');
    };

    for (let beat = 0; beat < 4; beat++) {
      const when = ctx.currentTime + 0.02 + beat * beatSec;
      const osc = ctx.createOscillator();
      const cg = ctx.createGain();
      osc.frequency.value = beat === 0 ? 1320 : 880;
      cg.gain.setValueAtTime(0.22, when);
      cg.gain.exponentialRampToValueAtTime(0.0001, when + 0.05);
      osc.connect(cg);
      cg.connect(ctx.destination);
      osc.start(when);
      osc.stop(when + 0.06);
      const tId = window.setTimeout(() => {
        if (!aborted) setCountoffLabel(`Count-Off: ${beat + 1}/4`);
      }, Math.round(beat * beatSec * 1000));
      timers.push(tId);
    }

    await new Promise<void>((resolve) => {
      const doneId = window.setTimeout(() => resolve(), Math.round(4 * beatSec * 1000));
      timers.push(doneId);
    });
    countoffCancelRef.current = null;
    setIsCountingOff(false);
    setCountoffLabel('');
    return !aborted;
  }, []);

  const togglePlay = useCallback(() => {
    if (isPlayingRef.current || isCountingOff) stopPlayback();
    else void startPlayback();
  }, [isCountingOff, startPlayback, stopPlayback]);

  // Low-Latency Uncompressed Audio + Pro Tools 2021 MIDI Recording + Count-Off + Loop Record Playlists
  const toggleMicRecord = useCallback(async () => {
    if (isCountingOff) {
      stopPlayback();
      return;
    }
    if (isRecording) {
      setIsRecording(false);
      isRecordingRef.current = false;

      // Flush open MIDI notes on stop
      if (midiRecSessionRef.current.active) {
        const openEntries = Array.from(midiRecSessionRef.current.openNotes.keys());
        for (const k of openEntries) {
          const pitch = Number(k.split(':').pop());
          if (Number.isFinite(pitch)) handleIncomingMidiNoteOff(pitch);
        }
        midiRecSessionRef.current.active = false;
      }

      // Finalize Lossless PCM Audio Capture if running
      const recState = mediaRecRef.current;
      recState.stopped = true;
      if (recState.pcmProc && recState.pcmCtx) {
        try { recState.pcmProc.disconnect(); } catch {}
        try { recState.pcmSource?.disconnect(); } catch {}
        try { recState.stream?.getTracks().forEach((tr) => tr.stop()); } catch {}
        const chunks = recState.pcmChunks;
        const chCount = recState.pcmChannels;
        const sr = recState.pcmSampleRate;
        const targetId = recState.targetTrackId;
        const recStartSec = recState.startSec;
        try { void recState.pcmCtx.close(); } catch {}
        recState.pcmProc = null;
        recState.pcmSource = null;
        recState.pcmCtx = null;
        recState.pcmChunks = [];

        const merged = mergePcmChunksToChannels(chunks, chCount);
        const totalFrames = merged[0]?.length || 0;
        if (totalFrames > 0 && targetId) {
          const offlineCtx = new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)({ sampleRate: sr });
          const audioBuf = offlineCtx.createBuffer(merged.length, totalFrames, sr);
          for (let c = 0; c < merged.length; c++) {
            audioBuf.getChannelData(c).set(merged[c]);
          }
          try { void offlineCtx.close(); } catch {}
          const trkObj = sessionRef.current.tracks.find((t) => t.id === targetId);
          // Archive previous take into auto-numbered .01 / .02 Playlist when Loop Record is active
          if (loopRecord && trkObj && trkObj.clips.length > 0) {
            mutateSession((prev) => ({
              ...prev,
              tracks: prev.tracks.map((t) => {
                if (t.id !== targetId) return t;
                const synced = syncActivePlaylistClips(t.name, t.clips, t.playlists, t.activePlaylistId);
                const takeName = buildNextPlaylistName(t.name, synced.playlists);
                const newPlId = uid('pl');
                return {
                  ...t,
                  playlists: [...synced.playlists, { id: newPlId, name: takeName, clips: cloneClipList(t.clips) }],
                  activePlaylistId: newPlId,
                  clips: [],
                  trackView: 'playlists',
                };
              }),
            }));
          }
          loadAudioBufferIntoTrack(audioBuf, `${trkObj?.name || 'Take'}_PCM`, targetId, recStartSec);
        }
      } else if (recState.recorder && recState.recorder.state !== 'inactive') {
        try {
          recState.recorder.stop();
        } catch {}
      }

      stopPlayback();
      return;
    }

    const recStartSec = playheadRef.current;
    const armedAudio =
      sessionRef.current.tracks.find((t) => t.type === 'audio' && t.recordArm && !t.recordSafe) ||
      sessionRef.current.tracks.find((t) => t.id === primaryTrackId && t.type === 'audio' && !t.recordSafe) ||
      null;

    const armedMidi = sessionRef.current.tracks.filter(
      (t) => (t.type === 'midi' || t.type === 'instrument') && t.recordArm && !t.recordSafe
    );
    const fallbackMidi =
      armedMidi.length === 0 && !armedAudio
        ? sessionRef.current.tracks.filter(
            (t) => t.id === primaryTrackId && (t.type === 'midi' || t.type === 'instrument') && !t.recordSafe
          )
        : [];
    const targetMidiTracks = armedMidi.length > 0 ? armedMidi : fallbackMidi;

    if (!armedAudio && targetMidiTracks.length === 0) {
      setStatusBanner('Arm an Audio, MIDI, or Instrument track (R) before recording.');
      return;
    }

    if (countoffEnabled) {
      const ok = await runCountoffPreRoll();
      if (!ok) return;
    }

    // Prepare MIDI Recording Clip(s) if any MIDI/Instrument track is armed
    if (targetMidiTracks.length > 0) {
      const createdClipIds: Record<string, string> = {};
      mutateSession((prev) => ({
        ...prev,
        tracks: prev.tracks.map((t) => {
          if (!targetMidiTracks.some((m) => m.id === t.id)) return t;
          const existingOverlap = midiMerge
            ? t.clips.find((c) => recStartSec >= c.startSec && recStartSec <= c.startSec + c.durationSec)
            : null;
          if (existingOverlap) {
            createdClipIds[t.id] = existingOverlap.id;
            return t;
          }
          const cid = uid('mclip');
          createdClipIds[t.id] = cid;
          const newMidiClip: DawClip = {
            id: cid,
            name: `${t.name}_MIDI`,
            kind: 'midi',
            bufferKey: '',
            startSec: recStartSec,
            offsetSec: 0,
            durationSec: 4,
            sourceDurationSec: 4,
            fadeInSec: 0,
            fadeOutSec: 0,
            gainDb: 0,
            muted: false,
            channels: 2,
            sampleRate: prev.sampleRate,
            midiNotes: [],
          };
          return { ...t, clips: [...t.clips, newMidiClip] };
        }),
      }));
      midiRecSessionRef.current = {
        active: true,
        startSec: recStartSec,
        trackIds: targetMidiTracks.map((t) => t.id),
        clipIds: createdClipIds,
        openNotes: new Map(),
      };
      setMidiKeyboardOpen(true);
    }

    // Prepare Lossless PCM Mic Capture if an Audio track is armed
    if (armedAudio) {
      try {
        const reqCh: 1 | 2 = armedAudio.channelFormat === 'stereo' ? 2 : 1;
        const desiredSr = clamp(sessionRef.current.sampleRate || 48000, 44100, 192000);
        const stream = await navigator.mediaDevices.getUserMedia(
          buildLowLatencyStudioMicConstraints(reqCh, desiredSr, sessionRef.current.inputDeviceId || undefined)
        );
        const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        const pcmCtx = new Ctx({ latencyHint: 'interactive', sampleRate: desiredSr });
        await pcmCtx.resume();
        const srcNode = pcmCtx.createMediaStreamSource(stream);
        const procSize = 256;
        const procNode = pcmCtx.createScriptProcessor(procSize, reqCh, reqCh);
        const pcmChunks: Float32Array[][] = [];
        lastAudioProcTimeRef.current = performance.now();
        const expectedBlockMs = (procSize / pcmCtx.sampleRate) * 1000;
        procNode.onaudioprocess = (ev) => {
          if (mediaRecRef.current.stopped) return;
          const now = performance.now();
          if (now - lastAudioProcTimeRef.current > Math.max(45, expectedBlockMs * 3.5)) {
            setXrunCount((c) => c + 1);
          }
          lastAudioProcTimeRef.current = now;
          const chData: Float32Array[] = [];
          for (let c = 0; c < reqCh; c++) {
            const buf = ev.inputBuffer.getChannelData(Math.min(c, ev.inputBuffer.numberOfChannels - 1));
            chData.push(new Float32Array(buf));
          }
          pcmChunks.push(chData);
        };
        const silentSink = pcmCtx.createGain();
        silentSink.gain.value = 0;
        srcNode.connect(procNode);
        procNode.connect(silentSink);
        silentSink.connect(pcmCtx.destination);

        mediaRecRef.current = {
          stream,
          recorder: null,
          chunks: [],
          pcmCtx,
          pcmSource: srcNode,
          pcmProc: procNode,
          pcmChunks,
          pcmChannels: reqCh,
          pcmSampleRate: pcmCtx.sampleRate,
          startSec: recStartSec,
          targetTrackId: armedAudio.id,
          stopped: false,
        };
      } catch (err) {
        if (targetMidiTracks.length === 0) {
          setStatusBanner(`Mic capture denied/unavailable: ${err instanceof Error ? err.message : String(err)}`);
          return;
        }
      }
    }

    setIsRecording(true);
    isRecordingRef.current = true;
    void startPlayback(recStartSec);
    const labelParts = [
      armedAudio ? `Audio (${armedAudio.name})` : '',
      targetMidiTracks.length > 0 ? `MIDI (${targetMidiTracks.map((t) => t.name).join(', ')})` : '',
    ].filter(Boolean);
    setStatusBanner(`Recording ${labelParts.join(' + ')} at ${sessionRef.current.sampleRate / 1000} kHz uncompressed...`);
  }, [
    countoffEnabled,
    handleIncomingMidiNoteOff,
    isCountingOff,
    isRecording,
    loadAudioBufferIntoTrack,
    loopRecord,
    midiMerge,
    mutateSession,
    primaryTrackId,
    runCountoffPreRoll,
    startPlayback,
    stopPlayback,
  ]);

  // 64-Bit Floating-Point Internal Summing Offline Bounce to Disk (16 / 24 / 32-bit Float WAV + Dry/Wet Stems)
  const executeBounceToDisk = useCallback(async () => {
    setBounceBusy(true);
    setStatusBanner('Rendering 64-bit float internal summing offline WAV bounce...');
    try {
      const s = sessionRef.current;
      const sr = clamp(s.sampleRate || 48000, 44100, 192000);
      let maxEndSec = 0;
      for (const trk of s.tracks) {
        for (const c of trk.clips) {
          if (!c.muted) maxEndSec = Math.max(maxEndSec, c.startSec + c.durationSec);
        }
      }
      if (maxEndSec <= 0.05) {
        setStatusBanner('Nothing to bounce — add at least one unmuted audio or MIDI clip.');
        setBounceBusy(false);
        return;
      }

      const audioBufferMap = new Map<string, { channels: Float32Array[]; sampleRate: number }>();
      buffersRef.current.forEach((buf, key) => {
        const chs: Float32Array[] = [];
        for (let c = 0; c < buf.numberOfChannels; c++) {
          chs.push(buf.getChannelData(c));
        }
        audioBufferMap.set(key, { channels: chs, sampleRate: buf.sampleRate });
      });

      const mixRes = bounceSessionFloat64({
        tracks: s.tracks.map((t) => ({ ...t })),
        buses: s.buses,
        audioBuffers: audioBufferMap,
        sampleRate: sr,
        bitDepth: bounceBitDepth,
        durationSec: maxEndSec + 1.25,
      });

      const safeName = (s.sessionName || 'StudioMix').replace(/[^a-zA-Z0-9_-]+/g, '_');
      triggerBlobDownload(mixRes.wavBytes, `${safeName}_Mix_${bounceBitDepth}bit_64fSum.wav`);

      let stemsCount = 0;
      if (bounceStems) {
        for (const trk of s.tracks) {
          if ((trk.type !== 'audio' && trk.type !== 'midi' && trk.type !== 'instrument') || trk.clips.length === 0) continue;
          const stemSafe = trk.name.replace(/[^a-zA-Z0-9_-]+/g, '_');
          const wetRes = bounceSessionFloat64({
            tracks: s.tracks.map((t) => ({ ...t })),
            buses: s.buses,
            audioBuffers: audioBufferMap,
            sampleRate: sr,
            bitDepth: bounceBitDepth,
            durationSec: maxEndSec + 1.25,
            includeTrackIds: new Set([trk.id]),
          });
          triggerBlobDownload(wetRes.wavBytes, `${safeName}_${stemSafe}_WET_${bounceBitDepth}bit.wav`);

          const dryTrack = {
            ...trk,
            volumeDb: 0,
            pan: 0,
            outputBusId: 'master',
            inserts: trk.inserts.map((ins) => ({ ...ins, bypassed: true })),
            sends: [],
          };
          const dryRes = bounceSessionFloat64({
            tracks: [dryTrack],
            buses: [],
            audioBuffers: audioBufferMap,
            sampleRate: sr,
            bitDepth: bounceBitDepth,
            durationSec: maxEndSec + 1.25,
          });
          triggerBlobDownload(dryRes.wavBytes, `${safeName}_${stemSafe}_DRY_${bounceBitDepth}bit.wav`);
          stemsCount += 2;
        }
      }

      setStatusBanner(
        `64-bit Float Bounce complete (${bounceBitDepth}-bit WAV, Peak ${mixRes.peakDb.toFixed(1)} dBFS${stemsCount ? `, +${stemsCount} stems` : ''}).`
      );
      setBounceModalOpen(false);
    } catch (err) {
      setStatusBanner(`Bounce error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBounceBusy(false);
    }
  }, [bounceBitDepth, bounceStems]);

  // Editing operations
  const getTargetClip = useCallback((): { track: DawTrack; clip: DawClip } | null => {
    const s = sessionRef.current;
    if (selectedClipId) {
      for (const t of s.tracks) {
        const c = t.clips.find((x) => x.id === selectedClipId);
        if (c) return { track: t, clip: c };
      }
    }
    const selTrk = s.tracks.find((t) => t.id === primaryTrackId) || s.tracks.find((t) => t.clips.length > 0);
    if (!selTrk) return null;
    const atPlayhead = selTrk.clips.find(
      (c) => playheadRef.current >= c.startSec && playheadRef.current <= c.startSec + c.durationSec
    );
    const fallback = atPlayhead || selTrk.clips[0];
    return fallback ? { track: selTrk, clip: fallback } : null;
  }, [primaryTrackId, selectedClipId]);

  const splitClipAtPlayhead = useCallback(() => {
    const found = getTargetClip();
    if (!found) {
      setStatusBanner('Select a clip or move playhead over a clip to split.');
      return;
    }
    const { track, clip } = found;
    const cutSec = playheadRef.current;
    if (cutSec <= clip.startSec + 0.01 || cutSec >= clip.startSec + clip.durationSec - 0.01) {
      setStatusBanner('Move playhead inside the clip to split it.');
      return;
    }
    const leftDur = cutSec - clip.startSec;
    const rightDur = clip.durationSec - leftDur;
    const leftClip: DawClip = { ...clip, durationSec: leftDur, fadeOutSec: 0.003 };
    const rightClip: DawClip = {
      ...clip,
      id: uid('clip'),
      name: `${clip.name}-2`,
      startSec: cutSec,
      offsetSec: clip.offsetSec + leftDur,
      durationSec: rightDur,
      fadeInSec: 0.003,
    };
    mutateSession((prev) => ({
      ...prev,
      tracks: prev.tracks.map((t) =>
        t.id === track.id
          ? { ...t, clips: t.clips.flatMap((c) => (c.id === clip.id ? [leftClip, rightClip] : [c])) }
          : t
      ),
    }));
    setSelectedClipId(rightClip.id);
    setStatusBanner(`Split "${clip.name}" at ${formatMinSec(cutSec)}`);
  }, [getTargetClip, mutateSession]);

  const duplicateSelectedClip = useCallback(() => {
    const found = getTargetClip();
    if (!found) return;
    const dup: DawClip = {
      ...found.clip,
      id: uid('clip'),
      startSec: found.clip.startSec + found.clip.durationSec,
    };
    mutateSession((prev) => ({
      ...prev,
      tracks: prev.tracks.map((t) =>
        t.id === found.track.id ? { ...t, clips: [...t.clips, dup] } : t
      ),
    }));
    setSelectedClipId(dup.id);
    setStatusBanner(`Duplicated "${found.clip.name}"`);
  }, [getTargetClip, mutateSession]);

  const toggleSelectedClipMute = useCallback(() => {
    const found = getTargetClip();
    if (!found) return;
    mutateSession((prev) => ({
      ...prev,
      tracks: prev.tracks.map((t) =>
        t.id === found.track.id
          ? { ...t, clips: t.clips.map((c) => (c.id === found.clip.id ? { ...c, muted: !c.muted } : c)) }
          : t
      ),
    }));
  }, [getTargetClip, mutateSession]);

  const deleteSelectedClip = useCallback(() => {
    const found = getTargetClip();
    if (!found) return;
    mutateSession((prev) => ({
      ...prev,
      tracks: prev.tracks.map((t) =>
        t.id === found.track.id
          ? { ...t, clips: t.clips.filter((c) => c.id !== found.clip.id) }
          : t
      ),
    }));
    setSelectedClipId(null);
    setStatusBanner(`Deleted clip "${found.clip.name}"`);
  }, [getTargetClip, mutateSession]);

  const trimClipToCursor = useCallback(
    (which: 'start' | 'end') => {
      const found = getTargetClip();
      if (!found) return;
      const { track, clip } = found;
      const tPos = playheadRef.current;
      mutateSession((prev) => ({
        ...prev,
        tracks: prev.tracks.map((t) => {
          if (t.id !== track.id) return t;
          return {
            ...t,
            clips: t.clips.map((c) => {
              if (c.id !== clip.id) return c;
              if (which === 'start' && tPos > c.startSec && tPos < c.startSec + c.durationSec - 0.02) {
                const delta = tPos - c.startSec;
                return { ...c, startSec: tPos, offsetSec: c.offsetSec + delta, durationSec: c.durationSec - delta };
              }
              if (which === 'end' && tPos > c.startSec + 0.02 && tPos < c.startSec + c.durationSec) {
                return { ...c, durationSec: tPos - c.startSec };
              }
              return c;
            }),
          };
        }),
      }));
    },
    [getTargetClip, mutateSession]
  );

  const healOrConsolidateSelectedTrack = useCallback(
    (mode: 'heal' | 'consolidate') => {
      const s = sessionRef.current;
      const trk = s.tracks.find((t) => t.id === primaryTrackId);
      if (!trk || trk.clips.length < 2) {
        setStatusBanner('Select a track with 2+ clips.');
        return;
      }
      const sorted = [...trk.clips].sort((a, b) => a.startSec - b.startSec);
      if (mode === 'heal') {
        const merged: DawClip[] = [];
        for (const c of sorted) {
          const prevC = merged[merged.length - 1];
          if (
            prevC &&
            prevC.bufferKey === c.bufferKey &&
            Math.abs(prevC.startSec + prevC.durationSec - c.startSec) < 0.05
          ) {
            prevC.durationSec = c.startSec + c.durationSec - prevC.startSec;
          } else {
            merged.push({ ...c });
          }
        }
        mutateSession((prev) => ({
          ...prev,
          tracks: prev.tracks.map((t) => (t.id === trk.id ? { ...t, clips: merged } : t)),
        }));
        setStatusBanner(`Healed contiguous clips on "${trk.name}"`);
      } else {
        setStatusBanner(`Consolidated clip timing on "${trk.name}"`);
      }
    },
    [mutateSession, primaryTrackId]
  );

  const nudgeSelectedClip = useCallback(
    (deltaSec: number) => {
      const found = getTargetClip();
      if (!found) return;
      mutateSession((prev) => ({
        ...prev,
        tracks: prev.tracks.map((t) =>
          t.id === found.track.id
            ? {
                ...t,
                clips: t.clips.map((c) =>
                  c.id === found.clip.id ? { ...c, startSec: Math.max(0, c.startSec + deltaSec) } : c
                ),
              }
            : t
        ),
      }));
    },
    [getTargetClip, mutateSession]
  );

  const applyZoomPreset = useCallback(
    (preset: number) => {
      const map: Record<number, number> = {
        1: 22,
        2: 75,
        3: 280,
        4: 2400,
        5: 36000, // Deep Raw PCM single-sample view!
      };
      const next = map[preset] || 64;
      setPixelsPerSec(next);
      setStatusBanner(preset === 5 ? `Zoom Preset 5: Raw PCM Sample View (${next} px/s)` : `Zoom Preset ${preset} (${next} px/s)`);
    },
    []
  );

  const zoomFitAll = useCallback(() => {
    let maxEnd = 16;
    for (const t of sessionRef.current.tracks) {
      for (const c of t.clips) maxEnd = Math.max(maxEnd, c.startSec + c.durationSec);
    }
    const availW = Math.max(320, editViewportWidth - 24);
    setPixelsPerSec(clamp(availW / maxEnd, 8, 480000));
    setScrollLeftPx(0);
  }, [editViewportWidth]);

  const dropMemoryLocation = useCallback(
    (label?: string) => {
      mutateSession((prev) => {
        const nextNum = prev.memoryLocations.reduce((m, x) => Math.max(m, x.number), 0) + 1;
        return {
          ...prev,
          memoryLocations: [
            ...prev.memoryLocations,
            {
              id: uid('mkr'),
              number: nextNum,
              timeSec: playheadRef.current,
              name: label || `Marker ${nextNum}`,
            },
          ],
        };
      });
      setStatusBanner(`Dropped Memory Location @ ${formatMinSec(playheadRef.current)}`);
    },
    [mutateSession]
  );

  const addNewTracks = useCallback(() => {
    const s = sessionRef.current;
    const count = clamp(Math.round(newTrackCount) || 1, 1, 32);
    if (newTrackType === 'audio' && counts.audio + count > MAX_AUDIO_TRACKS) {
      setStatusBanner(`Limit reached: Max ${MAX_AUDIO_TRACKS} Audio tracks.`);
      return;
    }
    if ((newTrackType === 'midi' || newTrackType === 'instrument') && counts.midi + count > MAX_MIDI_TRACKS) {
      setStatusBanner(`Limit reached: Max ${MAX_MIDI_TRACKS} MIDI/Instrument tracks.`);
      return;
    }
    if (newTrackType === 'aux' && counts.aux + count > MAX_AUX_TRACKS) {
      setStatusBanner(`Limit reached: Max ${MAX_AUX_TRACKS} Aux tracks.`);
      return;
    }
    if (newTrackType === 'master' && counts.master + count > MAX_MASTER_TRACKS) {
      setStatusBanner(`Limit reached: Max ${MAX_MASTER_TRACKS} Master Fader tracks.`);
      return;
    }
    const created: DawTrack[] = [];
    for (let i = 0; i < count; i++) {
      const idx = s.tracks.length + i + 1;
      const base =
        newTrackName.trim() ||
        (newTrackType === 'aux'
          ? 'Aux'
          : newTrackType === 'master'
            ? 'Master'
            : newTrackType === 'midi'
              ? 'MIDI'
              : newTrackType === 'instrument'
                ? 'Instrument'
                : 'Audio');
      const name = count === 1 ? base : `${base} ${idx}`;
      const fmt: DawChannelFormat =
        newTrackType === 'midi' || newTrackType === 'instrument' ? 'stereo' : newTrackFormat;
      created.push(createTrack(name, newTrackType, fmt, s.tracks.length + i));
    }
    mutateSession((prev) => ({ ...prev, tracks: [...prev.tracks, ...created] }));
    setSelectedTrackIds([created[0].id]);
    selectionAnchorRef.current = created[0].id;
    if (newTrackType === 'midi' || newTrackType === 'instrument') {
      setMidiKeyboardOpen(true);
    }
    setNewTrackModalOpen(false);
    setStatusBanner(`Created ${count} ${newTrackType} track(s).`);
  }, [counts.audio, counts.aux, counts.master, counts.midi, mutateSession, newTrackCount, newTrackFormat, newTrackName, newTrackType]);

  // AudioSuite 64-Bit Offline Clip Render (Never mutates original source buffer!)
  const executeAudioSuiteOnClip = useCallback(
    (params: {
      operation: AudioSuiteOperation;
      gainDb: number;
      targetPeakDb: number;
      semitones: number;
      fadeCurve: 'linear' | 'equalPower';
    }) => {
      const found = getTargetClip();
      if (!found || found.clip.kind === 'midi') {
        setStatusBanner('Select an Audio clip before running AudioSuite.');
        return;
      }
      const srcBuf = buffersRef.current.get(found.clip.bufferKey);
      if (!srcBuf) {
        setStatusBanner('Source audio buffer unavailable for AudioSuite.');
        return;
      }
      const chs: Float32Array[] = [];
      for (let c = 0; c < srcBuf.numberOfChannels; c++) {
        chs.push(new Float32Array(srcBuf.getChannelData(c)));
      }
      const processed = processAudioSuiteFloat64(chs, srcBuf.sampleRate, params);
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const tmpCtx = new Ctx({ sampleRate: processed.sampleRate });
      const newFrames = processed.channels[0]?.length || 1;
      const nextBuf = tmpCtx.createBuffer(processed.channels.length, newFrames, processed.sampleRate);
      for (let c = 0; c < processed.channels.length; c++) {
        nextBuf.getChannelData(c).set(processed.channels[c]);
      }
      try { void tmpCtx.close(); } catch {}

      const nextKey = uid('buf-as');
      buffersRef.current.set(nextKey, nextBuf);
      setBufferRevision((r) => r + 1);
      const newDur = nextBuf.duration;

      mutateSession((prev) => ({
        ...prev,
        tracks: prev.tracks.map((t) =>
          t.id !== found.track.id
            ? t
            : {
                ...t,
                clips: t.clips.map((c) =>
                  c.id === found.clip.id
                    ? {
                        ...c,
                        name: `${c.name}_${params.operation}`,
                        bufferKey: nextKey,
                        offsetSec: Math.min(c.offsetSec, Math.max(0, newDur - 0.05)),
                        durationSec: params.operation === 'pitchShift' ? newDur : Math.min(c.durationSec, newDur),
                        sourceDurationSec: newDur,
                      }
                    : c
                ),
              }
        ),
      }));
      setAudioSuiteModalOpen(false);
      setStatusBanner(`AudioSuite 64-bit "${params.operation}" rendered onto copy of "${found.clip.name}".`);
    },
    [getTargetClip, mutateSession]
  );

  const downloadDawTranscriptFile = useCallback((filename: string, content: string) => {
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, []);

  const runTranscribeOnClip = useCallback(
    async (explicitTrackId?: string, explicitClipId?: string, isolateOverride?: boolean) => {
      let targetTrack = explicitTrackId
        ? sessionRef.current.tracks.find((t) => t.id === explicitTrackId)
        : null;
      let targetClip = targetTrack && explicitClipId
        ? targetTrack.clips.find((c) => c.id === explicitClipId)
        : null;
      if (!targetClip || !targetTrack) {
        const found = getTargetClip();
        if (found) {
          targetTrack = found.track;
          targetClip = found.clip;
        }
      }
      if (!targetClip || !targetTrack || targetClip.kind === 'midi') {
        setTranscribeError('Select an audio clip on a track before transcribing.');
        setTranscribeModalOpen(true);
        return;
      }
      const srcBuf = buffersRef.current.get(targetClip.bufferKey);
      if (!srcBuf) {
        setTranscribeError(`Audio buffer for "${targetClip.name}" is not loaded yet.`);
        setTranscribeTargetClip({ trackId: targetTrack.id, clipId: targetClip.id, name: targetClip.name, startSec: targetClip.startSec });
        setTranscribeModalOpen(true);
        return;
      }

      const useIsolate = isolateOverride ?? transcribeIsolateVocals;
      setTranscribeTargetClip({ trackId: targetTrack.id, clipId: targetClip.id, name: targetClip.name, startSec: targetClip.startSec });
      setTranscribeModalOpen(true);
      setTranscribeLoading(true);
      setTranscribeError(null);
      setTranscribeSegments([]);
      setTranscribeFullText('');
      setTranscribeMeta('');

      try {
        const wavBytes = encodeWavBytes(srcBuf, 16);
        const wavBlob = new Blob([wavBytes.buffer as ArrayBuffer], { type: 'audio/wav' });
        const tx = await transcribeAudioBlob(wavBlob, {
          filename: `${targetClip.name.replace(/[^\w.-]+/g, '_')}.wav`,
          sessionVocab: sessionVocab || '',
          isolateVocals: useIsolate,
          sessionId,
          saveToSession: Boolean(sessionId),
        });
        if (!tx.ok || !tx.text) {
          setTranscribeError(tx.technicalReason || tx.error || 'Transcription returned no text.');
          return;
        }
        const offset = Number(targetClip.startSec) || 0;
        const timelineSegs: TranscriptSegment[] = (tx.segments || []).map((s) => ({
          ...s,
          start: s.start + offset,
          end: s.end + offset,
        }));
        setTranscribeSegments(
          timelineSegs.length > 0
            ? timelineSegs
            : [{ start: offset, end: offset + srcBuf.duration, text: tx.text }]
        );
        setTranscribeFullText(tx.text);
        setTranscribeMeta(
          [tx.engine, tx.model, tx.vocalsIsolated ? 'Vocals isolated' : ''].filter(Boolean).join(' · ')
        );
        setStatusBanner(`Transcribed "${targetClip.name}" (${timelineSegs.length || 1} line(s)).`);
      } catch (err) {
        setTranscribeError(err instanceof Error ? err.message : String(err));
      } finally {
        setTranscribeLoading(false);
      }
    },
    [getTargetClip, sessionId, sessionVocab, transcribeIsolateVocals]
  );

  // Offline Audio-to-MIDI (YIN CMNDF) -> creates MIDI clip on new Instrument track or target MIDI track
  const convertClipAudioToMidi = useCallback(
    (trackId: string, clipId: string, destinationTrackId?: string) => {
      const trk = sessionRef.current.tracks.find((t) => t.id === trackId);
      const clip = trk?.clips.find((c) => c.id === clipId);
      if (!clip || clip.kind === 'midi') {
        setStatusBanner('Select an Audio clip to convert to MIDI.');
        return;
      }
      const buf = buffersRef.current.get(clip.bufferKey);
      if (!buf) {
        setStatusBanner('Audio buffer not loaded yet for MIDI transcription.');
        return;
      }
      const sr = buf.sampleRate || 48000;
      const iStart = Math.max(0, Math.floor((clip.offsetSec || 0) * sr));
      const iEnd = Math.min(buf.length, Math.ceil(((clip.offsetSec || 0) + clip.durationSec) * sr));
      const sliceChs: Float32Array[] = [];
      for (let c = 0; c < buf.numberOfChannels; c++) {
        sliceChs.push(buf.getChannelData(c).slice(iStart, iEnd));
      }
      const notes = convertAudioBufferToMidiNotes(sliceChs, sr);
      if (notes.length === 0) {
        setStatusBanner(`Audio-to-MIDI: no pitched notes above threshold detected in "${clip.name}".`);
        return;
      }

      const newMidiClip: DawClip = {
        id: uid('mclip'),
        name: `${clip.name}_MIDI`,
        kind: 'midi',
        bufferKey: '',
        startSec: clip.startSec,
        offsetSec: 0,
        durationSec: Math.max(0.25, clip.durationSec),
        sourceDurationSec: Math.max(0.25, clip.durationSec),
        fadeInSec: 0,
        fadeOutSec: 0,
        gainDb: 0,
        muted: false,
        channels: 2,
        sampleRate: sessionRef.current.sampleRate,
        midiNotes: notes,
      };

      let targetMidiTrkId = destinationTrackId;
      mutateSession((prev) => {
        if (targetMidiTrkId && prev.tracks.some((t) => t.id === targetMidiTrkId && (t.type === 'midi' || t.type === 'instrument'))) {
          return {
            ...prev,
            tracks: prev.tracks.map((t) =>
              t.id === targetMidiTrkId ? { ...t, clips: [...t.clips, newMidiClip] } : t
            ),
          };
        }
        const created = createTrack(`${clip.name} MIDI`, 'instrument', 'stereo', prev.tracks.length);
        created.clips = [newMidiClip];
        targetMidiTrkId = created.id;
        return { ...prev, tracks: [...prev.tracks, created] };
      });
      if (targetMidiTrkId) setSelectedTrackIds([targetMidiTrkId]);
      setSelectedClipId(newMidiClip.id);
      setMidiKeyboardOpen(true);
      setStatusBanner(`Converted "${clip.name}" -> ${notes.length} editable MIDI note(s) (original audio preserved).`);
    },
    [mutateSession]
  );

  // Import Standard MIDI File (.mid) onto selected MIDI/Instrument track or new Instrument track
  const importMidFileToTrack = useCallback(
    async (file: File) => {
      try {
        const parsed = parseStandardMidiFile(await file.arrayBuffer(), sessionRef.current.bpm);
        const dur = parsed.notes.reduce((mx, n) => Math.max(mx, n.startSec + n.durationSec + 0.25), 2);
        const cid = uid('mclip');
        const newMidiClip: DawClip = {
          id: cid,
          name: file.name.replace(/\.(mid|midi)$/i, ''),
          kind: 'midi',
          bufferKey: '',
          startSec: playheadRef.current,
          offsetSec: 0,
          durationSec: dur,
          sourceDurationSec: dur,
          fadeInSec: 0,
          fadeOutSec: 0,
          gainDb: 0,
          muted: false,
          channels: 2,
          sampleRate: sessionRef.current.sampleRate,
          midiNotes: parsed.notes,
        };
        mutateSession((prev) => {
          const selMidi = prev.tracks.find(
            (t) => t.id === primaryTrackId && (t.type === 'midi' || t.type === 'instrument')
          );
          if (selMidi) {
            return {
              ...prev,
              tracks: prev.tracks.map((t) => (t.id === selMidi.id ? { ...t, clips: [...t.clips, newMidiClip] } : t)),
            };
          }
          const created = createTrack(parsed.trackName || newMidiClip.name, 'instrument', 'stereo', prev.tracks.length);
          created.clips = [newMidiClip];
          return { ...prev, tracks: [...prev.tracks, created] };
        });
        setMidiKeyboardOpen(true);
        setStatusBanner(`Imported "${file.name}" (${parsed.notes.length} notes, ${parsed.bpm} BPM).`);
      } catch (err) {
        setStatusBanner(`MIDI Import error: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [mutateSession, primaryTrackId]
  );

  // Track Playlist Management (New, Duplicate, Switch, Promote Comp Range w/ 3ms micro-crossfades)
  const createPlaylistOnTrack = useCallback(
    (trackId: string, duplicateExisting: boolean) => {
      mutateSession((prev) => ({
        ...prev,
        tracks: prev.tracks.map((t) => {
          if (t.id !== trackId) return t;
          const synced = syncActivePlaylistClips(t.name, t.clips, t.playlists, t.activePlaylistId);
          const nextName = buildNextPlaylistName(t.name, synced.playlists);
          const newId = uid('pl');
          const nextClips = duplicateExisting ? cloneClipList(t.clips) : [];
          return {
            ...t,
            playlists: [...synced.playlists, { id: newId, name: nextName, clips: nextClips }],
            activePlaylistId: newId,
            clips: nextClips,
            trackView: 'playlists',
          };
        }),
      }));
    },
    [mutateSession]
  );

  const switchTrackPlaylist = useCallback(
    (trackId: string, playlistId: string) => {
      mutateSession((prev) => ({
        ...prev,
        tracks: prev.tracks.map((t) => {
          if (t.id !== trackId) return t;
          const synced = syncActivePlaylistClips(t.name, t.clips, t.playlists, t.activePlaylistId);
          const chosen = synced.playlists.find((p) => p.id === playlistId);
          if (!chosen) return t;
          return {
            ...t,
            playlists: synced.playlists,
            activePlaylistId: playlistId,
            clips: cloneClipList(chosen.clips),
          };
        }),
      }));
    },
    [mutateSession]
  );

  const promotePlaylistLaneToMain = useCallback(
    (trackId: string, sourcePlaylistId: string) => {
      mutateSession((prev) => ({
        ...prev,
        tracks: prev.tracks.map((t) => {
          if (t.id !== trackId) return t;
          const synced = syncActivePlaylistClips(t.name, t.clips, t.playlists, t.activePlaylistId);
          const mainPl = synced.playlists[0];
          const srcPl = synced.playlists.find((p) => p.id === sourcePlaylistId);
          if (!mainPl || !srcPl || mainPl.id === srcPl.id) return t;
          const r0 = selectionRange ? selectionRange.startSec : 0;
          const r1 = selectionRange
            ? selectionRange.endSec
            : Math.max(1, ...srcPl.clips.map((c) => c.startSec + c.durationSec));
          const updatedMainClips = promoteSelectionToMainPlaylist(mainPl.clips, srcPl.clips, r0, r1, () => uid('clip'));
          const nextPlaylists = synced.playlists.map((pl) =>
            pl.id === mainPl.id ? { ...pl, clips: cloneClipList(updatedMainClips) } : pl
          );
          return {
            ...t,
            playlists: nextPlaylists,
            activePlaylistId: mainPl.id,
            clips: updatedMainClips,
          };
        }),
      }));
      setStatusBanner('Promoted selection to Main Playlist with 3 ms micro-crossfades.');
    },
    [mutateSession, selectionRange]
  );

  // Execute action string (shared by menu items, buttons, and keyboard shortcuts)
  const dispatchDawAction = useCallback(
    (action: string, payload?: Record<string, any>) => {
      switch (action) {
        case 'togglePlay':
          togglePlay();
          break;
        case 'toggleRecord':
          void toggleMicRecord();
          break;
        case 'toggleHalfSpeed':
          setHalfSpeed((v) => !v);
          break;
        case 'toggleLoopPlayback':
          setLoopPlayback((v) => !v);
          break;
        case 'toggleLoopRecord':
          setLoopRecord((v) => !v);
          break;
        case 'toggleQuickPunch':
          setQuickPunch((v) => !v);
          break;
        case 'toggleCountoff':
          setCountoffEnabled((v) => !v);
          break;
        case 'toggleClick':
          setClickEnabled((v) => !v);
          break;
        case 'toggleMidiMerge':
          setMidiMerge((v) => !v);
          break;
        case 'toggleQwertyMidi':
          setMidiKeyboardOpen((v) => !v);
          break;
        case 'toggleCommandsFocus':
          setCommandsFocus((v) => !v);
          break;
        case 'toggleInsertionFollowsPlayback':
          setInsertionFollowsPlayback((v) => !v);
          break;
        case 'returnToZero':
          setPlayheadSec(0);
          if (isPlayingRef.current) void startPlayback(0);
          break;
        case 'rewind':
          setPlayheadSec((p) => Math.max(0, p - gridStepSec * 4));
          break;
        case 'fastForward':
          setPlayheadSec((p) => p + gridStepSec * 4);
          break;
        case 'dropMarker':
          dropMemoryLocation();
          break;
        case 'toggleEditMix':
          mutateSession((p) => ({ ...p, viewMode: p.viewMode === 'edit' ? 'mix' : 'edit' }), false);
          break;
        case 'toggleNarrowMix':
          mutateSession((p) => ({ ...p, viewMode: 'mix', narrowMix: !p.narrowMix }), false);
          break;
        case 'toggleShowGridLines':
          setGridLinesVisible((v) => !v);
          break;
        case 'setEditMode':
          if (payload?.mode) setEditMode(payload.mode);
          break;
        case 'cycleEditMode': {
          const order: DawEditMode[] = ['shuffle', 'slip', 'spot', 'grid'];
          setEditMode((prev) => order[(order.indexOf(prev) + 1) % order.length]);
          break;
        }
        case 'toggleRelativeGrid':
          setRelativeGrid((v) => !v);
          break;
        case 'setTool':
          if (payload?.tool) setActiveTool(payload.tool);
          break;
        case 'escapeOrCycleTool':
          if (
            pluginModalTarget ||
            newTrackModalOpen ||
            bounceModalOpen ||
            ptxModalOpen ||
            busIoModalOpen ||
            playbackEngineModalOpen ||
            shortcutsModalOpen ||
            fadesModalOpen ||
            memoryLocModalOpen ||
            colorPaletteTrackId ||
            midiEditorTarget ||
            audioSuiteModalOpen ||
            marketplaceModalOpen ||
            sessionSetupModalOpen ||
            systemUsageModalOpen ||
            contextMenu
          ) {
            setPluginModalTarget(null);
            setNewTrackModalOpen(false);
            setBounceModalOpen(false);
            setPtxModalOpen(false);
            setBusIoModalOpen(false);
            setPlaybackEngineModalOpen(false);
            setShortcutsModalOpen(false);
            setFadesModalOpen(false);
            setMemoryLocModalOpen(false);
            setColorPaletteTrackId(null);
            setMidiEditorTarget(null);
            setAudioSuiteModalOpen(false);
            setMarketplaceModalOpen(false);
            setSessionSetupModalOpen(false);
            setSystemUsageModalOpen(false);
            setContextMenu(null);
          } else {
            const tools: DawToolId[] = ['zoomer', 'trimmer', 'selector', 'grabber', 'scrubber', 'pencil', 'smart'];
            setActiveTool((prev) => tools[(tools.indexOf(prev) + 1) % tools.length]);
          }
          break;
        case 'zoomPreset':
          applyZoomPreset(Number(payload?.preset || 3));
          break;
        case 'zoomPreset:1':
          applyZoomPreset(1);
          break;
        case 'zoomPreset:2':
          applyZoomPreset(2);
          break;
        case 'zoomPreset:3':
          applyZoomPreset(3);
          break;
        case 'zoomPreset:4':
          applyZoomPreset(4);
          break;
        case 'zoomPreset:5':
          applyZoomPreset(5);
          break;
        case 'zoomIn':
          setPixelsPerSec((v) => clamp(v * 1.65, 8, 480000));
          break;
        case 'zoomOut':
          setPixelsPerSec((v) => clamp(v / 1.65, 8, 480000));
          break;
        case 'zoomToggle':
          setPixelsPerSec((curr) => {
            if (zoomTogglePrev !== null) {
              const prev = zoomTogglePrev;
              setZoomTogglePrev(null);
              return prev;
            }
            setZoomTogglePrev(curr);
            return 2400;
          });
          break;
        case 'zoomFitAll':
          zoomFitAll();
          break;
        case 'adjustTrackHeight': {
          const delta = Number(payload?.delta || 24);
          const targets = new Set(selectedTrackIds.length > 0 ? selectedTrackIds : [primaryTrackId]);
          mutateSession((p) => ({
            ...p,
            tracks: p.tracks.map((t) =>
              targets.has(t.id) ? { ...t, heightPx: clamp(t.heightPx + delta, DAW_MIN_TRACK_HEIGHT, DAW_MAX_TRACK_HEIGHT) } : t
            ),
          }));
          break;
        }
        case 'fitTracksToWindow': {
          const fitH = computeFitToWindowTrackHeight(sessionRef.current.tracks.length, editViewportHeight);
          mutateSession((p) => ({
            ...p,
            tracks: p.tracks.map((t) => ({ ...t, heightPx: fitH })),
          }));
          break;
        }
        case 'undo':
          undo();
          break;
        case 'redo':
          redo();
          break;
        case 'cutClip': {
          const found = getTargetClip();
          if (found) {
            setClipboardClip({ ...found.clip });
            deleteSelectedClip();
          }
          break;
        }
        case 'copyClip': {
          const found = getTargetClip();
          if (found) {
            setClipboardClip({ ...found.clip });
            setStatusBanner(`Copied "${found.clip.name}"`);
          }
          break;
        }
        case 'pasteClip': {
          if (clipboardClip) {
            const pasted: DawClip = { ...clipboardClip, id: uid('clip'), startSec: playheadRef.current };
            mutateSession((p) => ({
              ...p,
              tracks: p.tracks.map((t) => (t.id === primaryTrackId ? { ...t, clips: [...t.clips, pasted] } : t)),
            }));
            setSelectedClipId(pasted.id);
          }
          break;
        }
        case 'splitClip':
          splitClipAtPlayhead();
          break;
        case 'duplicateClip':
          duplicateSelectedClip();
          break;
        case 'toggleClipMute':
          toggleSelectedClipMute();
          break;
        case 'deleteClip':
          deleteSelectedClip();
          break;
        case 'trimStartToCursor':
          trimClipToCursor('start');
          break;
        case 'trimEndToCursor':
          trimClipToCursor('end');
          break;
        case 'fadeInToCursor':
        case 'fadeOutFromCursor': {
          const found = getTargetClip();
          if (found) {
            const cur = playheadRef.current;
            const c = found.clip;
            const fi = action === 'fadeInToCursor' ? clamp(cur - c.startSec, 0.01, c.durationSec * 0.45) : c.fadeInSec;
            const fo = action === 'fadeOutFromCursor' ? clamp(c.startSec + c.durationSec - cur, 0.01, c.durationSec * 0.45) : c.fadeOutSec;
            mutateSession((p) => ({
              ...p,
              tracks: p.tracks.map((t) =>
                t.id !== found.track.id ? t : { ...t, clips: t.clips.map((x) => (x.id === c.id ? { ...x, fadeInSec: fi, fadeOutSec: fo } : x)) }
              ),
            }));
          }
          break;
        }
        case 'healClip':
          healOrConsolidateSelectedTrack('heal');
          break;
        case 'consolidateClip':
        case 'stripSilence':
          healOrConsolidateSelectedTrack('consolidate');
          break;
        case 'nudge':
          nudgeSelectedClip(Number(payload?.deltaSec || 0.01));
          break;
        case 'nudgeByGrid': {
          const dir = Number(payload?.direction || 1);
          nudgeSelectedClip(dir * gridStepSec);
          break;
        }
        case 'nudge:0.01':
          nudgeSelectedClip(0.01);
          break;
        case 'jumpSelectionStart':
          if (selectionRange) setPlayheadSec(selectionRange.startSec);
          break;
        case 'jumpSelectionEnd':
          if (selectionRange) setPlayheadSec(selectionRange.endSec);
          break;
        case 'duplicateSelectedTrack': {
          const trk = sessionRef.current.tracks.find((t) => t.id === primaryTrackId);
          if (trk) {
            const dup: DawTrack = {
              ...JSON.parse(JSON.stringify(trk)),
              id: uid('trk'),
              name: `${trk.name} Dup`,
              clips: trk.clips.map((c) => ({ ...c, id: uid('clip') })),
            };
            mutateSession((p) => ({ ...p, tracks: [...p.tracks, dup] }));
            setSelectedTrackIds([dup.id]);
          }
          break;
        }
        case 'toggleAllInsertsBypass':
          mutateSession((prev) => ({
            ...prev,
            tracks: prev.tracks.map((t) =>
              t.id === primaryTrackId
                ? {
                    ...t,
                    inserts: t.inserts.map((ins) => (ins.plugin ? { ...ins, bypassed: !ins.bypassed } : ins)),
                  }
                : t
            ),
          }));
          break;
        case 'toggleCategoryBypass': {
          const cat = String(payload?.category || '').toLowerCase();
          mutateSession((prev) => ({
            ...prev,
            tracks: prev.tracks.map((t) =>
              t.id !== primaryTrackId
                ? t
                : {
                    ...t,
                    inserts: t.inserts.map((ins) =>
                      ins.plugin && ins.plugin.category.toLowerCase().includes(cat)
                        ? { ...ins, bypassed: !ins.bypassed }
                        : ins
                    ),
                  }
            ),
          }));
          break;
        }
        case 'toggleTrackSendsMute':
          mutateSession((prev) => ({
            ...prev,
            tracks: prev.tracks.map((t) =>
              t.id !== primaryTrackId
                ? t
                : { ...t, sends: t.sends.map((ss) => (ss.busId ? { ...ss, muted: !ss.muted } : ss)) }
            ),
          }));
          break;
        case 'toggleSendBankView':
          mutateSession((p) => ({
            ...p,
            showSendsAE: !p.showSendsAE || !p.showSendsFJ ? true : false,
            showSendsFJ: !p.showSendsFJ,
          }), false);
          break;
        case 'openQuickInsertSlot':
          if (primaryTrackId) setPluginModalTarget({ trackId: primaryTrackId, slotIndex: Number(payload?.slot || 0) });
          break;
        case 'quantizeSelectedMidi': {
          const found = getTargetClip();
          if (found && (found.clip.kind === 'midi' || found.track.type === 'midi' || found.track.type === 'instrument')) {
            const qNotes = quantizeMidiNotes(found.clip.midiNotes || [], gridStepSec, 1.0);
            mutateSession((p) => ({
              ...p,
              tracks: p.tracks.map((t) =>
                t.id !== found.track.id
                  ? t
                  : { ...t, clips: t.clips.map((c) => (c.id === found.clip.id ? { ...c, midiNotes: qNotes } : c)) }
              ),
            }));
            setStatusBanner(`Quantized MIDI notes in "${found.clip.name}" to ${effectiveGridConfig.division}.`);
          }
          break;
        }
        case 'promotePlaylistSelection': {
          const trk = sessionRef.current.tracks.find((t) => t.id === primaryTrackId);
          if (trk?.playlists && trk.playlists.length > 1) {
            const altPl = trk.playlists.find((pl) => pl.id !== trk.playlists![0].id);
            if (altPl) promotePlaylistLaneToMain(trk.id, altPl.id);
          }
          break;
        }
        case 'toggleSelectedTrackMute':
          if (primaryTrackId) handleToggleMute(primaryTrackId);
          break;
        case 'toggleSelectedTrackSolo':
          if (primaryTrackId) handleToggleSolo(primaryTrackId);
          break;
        case 'toggleSelectedTrackArm':
          if (primaryTrackId) handleToggleRecordArm(primaryTrackId);
          break;
        case 'toggleSelectedTrackInputMonitor':
          if (primaryTrackId) handleToggleInputMonitor(primaryTrackId);
          break;
        case 'clearAllClipLeds':
          setTrackClipped({});
          setMasterClipped(false);
          setStatusBanner('Cleared all Clip peak hold LEDs.');
          break;
        case 'openNewTracksDialog':
          setNewTrackModalOpen(true);
          break;
        case 'importAudioFiles':
          audioFileInputRef.current?.click();
          break;
        case 'openBounceDialog':
          setBounceModalOpen(true);
          break;
        case 'openImportSessionDialog':
          setPtxModalOpen(true);
          break;
        case 'openColorPaletteDialog':
          setColorTargetMode('tracks');
          setColorPaletteTrackId(primaryTrackId || sessionRef.current.tracks[0]?.id || null);
          break;
        case 'openPlaybackEngineDialog':
          void refreshAudioHardwareDevices();
          setPlaybackEngineModalOpen(true);
          break;
        case 'openSessionSetupDialog':
          setSessionSetupModalOpen(true);
          break;
        case 'openSystemUsageDialog':
          setSystemUsageModalOpen(true);
          break;
        case 'toggleTransportWindow':
          setTransportWindowOpen((v) => !v);
          break;
        case 'openShortcutsModal':
          setShortcutsModalOpen(true);
          break;
        case 'openFadesDialog':
          setFadesModalOpen(true);
          break;
        case 'openMemoryLocationsDialog':
          setMemoryLocModalOpen(true);
          break;
        case 'closeActiveDialog':
          setPluginModalTarget(null);
          setNewTrackModalOpen(false);
          setBounceModalOpen(false);
          setPtxModalOpen(false);
          setBusIoModalOpen(false);
          setPlaybackEngineModalOpen(false);
          setShortcutsModalOpen(false);
          setFadesModalOpen(false);
          setMemoryLocModalOpen(false);
          setAudioSuiteModalOpen(false);
          setMarketplaceModalOpen(false);
          setSessionSetupModalOpen(false);
          setSystemUsageModalOpen(false);
          break;
        case 'resetSessionConfirm':
          pushUndoSnapshot(sessionRef.current);
          setSession(createInitialSession(songTitle, bpmText, musicalKey));
          setStatusBanner('Reset Studio session to clean default tracks.');
          break;
        case 'saveSession':
          onRequestSaveSessionRef.current?.();
          setStatusBanner(`Session "${sessionRef.current.sessionName}" saved.`);
          break;
        default:
          if (action.startsWith('zoomPreset:')) {
            applyZoomPreset(Number(action.split(':')[1] || 3));
          }
          break;
      }
    },
    [
      applyZoomPreset,
      audioSuiteModalOpen,
      bounceModalOpen,
      bpmText,
      busIoModalOpen,
      clipboardClip,
      colorPaletteTrackId,
      contextMenu,
      deleteSelectedClip,
      dropMemoryLocation,
      duplicateSelectedClip,
      editViewportHeight,
      effectiveGridConfig.division,
      fadesModalOpen,
      getTargetClip,
      gridStepSec,
      handleToggleInputMonitor,
      handleToggleMute,
      handleToggleRecordArm,
      handleToggleSolo,
      healOrConsolidateSelectedTrack,
      marketplaceModalOpen,
      memoryLocModalOpen,
      midiEditorTarget,
      musicalKey,
      mutateSession,
      newTrackModalOpen,
      nudgeSelectedClip,
      playbackEngineModalOpen,
      pluginModalTarget,
      primaryTrackId,
      promotePlaylistLaneToMain,
      ptxModalOpen,
      pushUndoSnapshot,
      redo,
      refreshAudioHardwareDevices,
      selectedTrackIds,
      selectionRange,
      sessionSetupModalOpen,
      shortcutsModalOpen,
      songTitle,
      splitClipAtPlayhead,
      startPlayback,
      systemUsageModalOpen,
      toggleMicRecord,
      togglePlay,
      toggleSelectedClipMute,
      trimClipToCursor,
      undo,
      zoomFitAll,
      zoomTogglePrev,
    ]
  );

  // Keyboard listener (Pro Tools 2021.6 Windows key commands + Numpad ". + # + .")
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = String(target?.tagName || '').toUpperCase();
      const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

      if (midiKeyboardOpen && !inInput && !e.ctrlKey && !e.altKey && !e.metaKey) {
        if (e.code === 'BracketLeft') {
          setMidiOctave((o) => clamp(o - 1, 1, 7));
          e.preventDefault();
          return;
        }
        if (e.code === 'BracketRight') {
          setMidiOctave((o) => clamp(o + 1, 1, 7));
          e.preventDefault();
          return;
        }
        const offset = QWERTY_PIANO_MAP[e.code];
        if (offset !== undefined) {
          e.preventDefault();
          e.stopPropagation();
          if (!e.repeat) {
            const pitch = clamp((midiOctave + 1) * 12 + offset, 0, 127);
            handleIncomingMidiNoteOn(pitch, 108, 'qwerty');
          }
          return;
        }
      }

      if (!inInput && !e.ctrlKey && !e.altKey && !e.metaKey) {
        if (e.code === 'NumpadDecimal' || e.key === '.') {
          const rec = numpadRecallRef.current;
          if (!rec.armed) {
            rec.armed = true;
            rec.digits = '';
            if (rec.timerId) window.clearTimeout(rec.timerId);
            rec.timerId = window.setTimeout(() => {
              rec.armed = false;
              rec.digits = '';
            }, 2000);
          } else if (rec.digits) {
            const num = Number(rec.digits);
            rec.armed = false;
            rec.digits = '';
            const m = sessionRef.current.memoryLocations.find((x) => x.number === num);
            if (m) {
              setPlayheadSec(m.timeSec);
              setStatusBanner(`Recalled Memory Location #${m.number} (${m.name})`);
              e.preventDefault();
              return;
            }
          }
        } else if (numpadRecallRef.current.armed && /^[0-9]$/.test(e.key)) {
          numpadRecallRef.current.digits += e.key;
          e.preventDefault();
          return;
        }
      }

      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.shiftKey && String(e.key || '').toLowerCase() === 's') {
        e.preventDefault();
        e.stopPropagation();
        onRequestSaveAsSessionRef.current?.();
        return;
      }

      const matched = matchProToolsShortcut(e, commandsFocus);
      if (!matched) return;
      e.preventDefault();
      e.stopPropagation();
      dispatchDawAction(matched.action, matched.payload);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (!midiKeyboardOpen) return;
      const offset = QWERTY_PIANO_MAP[e.code];
      if (offset !== undefined) {
        const pitch = clamp((midiOctave + 1) * 12 + offset, 0, 127);
        handleIncomingMidiNoteOff(pitch);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
    };
  }, [commandsFocus, dispatchDawAction, handleIncomingMidiNoteOff, handleIncomingMidiNoteOn, midiKeyboardOpen, midiOctave]);

  // Draw Pro Tools 2021 4-Row Timebase Rulers (Bars|Beats + Min:Sec + Tempo + Markers lane, exact 56px alignment)
  useEffect(() => {
    const canvas = rulerCanvasRef.current;
    if (!canvas || session.viewMode !== 'edit') return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const parentW = canvas.parentElement?.clientWidth || editViewportWidth;
    const w = Math.max(200, parentW);
    const h = 56;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = themePalette.rulerBg;
    ctx.fillRect(0, 0, w, h);

    const pps = pixelsPerSec;
    const startSec = scrollLeftPx / pps;
    const endSec = (scrollLeftPx + w) / pps;
    const bpm = clamp(session.bpm || 120, 30, 300);

    // Row 1 (0..18): Bars | Beats
    // Row 2 (18..36): Min : Sec
    // Row 3 (36..56): Tempo (BPM & Time Sig)
    ctx.strokeStyle = themePalette.border;
    [18, 36].forEach((ry) => {
      ctx.beginPath();
      ctx.moveTo(0, ry);
      ctx.lineTo(w, ry);
      ctx.stroke();
    });

    // Row 2: Adaptive Min:Sec ticks
    ctx.fillStyle = themePalette.textDim;
    ctx.font = '10px Consolas, monospace';
    const minPxPerLabel = 72;
    let timeStep = 1;
    const steps = [0.0001, 0.001, 0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60];
    for (const st of steps) {
      if (st * pps >= minPxPerLabel) {
        timeStep = st;
        break;
      }
    }
    const firstTick = Math.floor(startSec / timeStep) * timeStep;
    for (let t = firstTick; t <= endSec + timeStep; t += timeStep) {
      if (t < 0) continue;
      const x = t * pps - scrollLeftPx;
      ctx.strokeStyle = themePalette.border;
      ctx.beginPath();
      ctx.moveTo(x, 19);
      ctx.lineTo(x, 36);
      ctx.stroke();
      const lbl = timeStep < 0.01 ? `${(t * 1000).toFixed(2)}ms` : formatMinSec(t).slice(0, 8);
      ctx.fillStyle = themePalette.textDim;
      ctx.fillText(lbl, x + 3, 30);
    }

    // Row 1: Bars|Beats & Grid ticks
    const gridLines = computeDawGridLines(startSec, endSec, bpm, gridDivision, pps, gridStepSec);
    let lastBarLabelX = -100;
    let lastBeatLabelX = -100;
    for (const ln of gridLines) {
      const x = ln.timeSec * pps - scrollLeftPx;
      if (ln.kind === 'bar') {
        ctx.strokeStyle = session.theme === 'classic' ? '#1d4ed8' : '#38bdf8';
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, 18);
        ctx.stroke();
        if (x - lastBarLabelX >= 34) {
          ctx.fillStyle = themePalette.text;
          ctx.fillText(`${ln.barNumber}|1`, x + 3, 12);
          lastBarLabelX = x;
          lastBeatLabelX = x;
        }
      } else if (ln.kind === 'beat') {
        ctx.strokeStyle = session.theme === 'classic' ? 'rgba(29,78,216,0.5)' : 'rgba(148,163,184,0.5)';
        ctx.beginPath();
        ctx.moveTo(x, 8);
        ctx.lineTo(x, 18);
        ctx.stroke();
        if (x - lastBeatLabelX >= 36 && x - lastBarLabelX >= 30) {
          ctx.fillStyle = themePalette.textDim;
          ctx.fillText(`${ln.barNumber}|${ln.beatNumber}`, x + 2, 12);
          lastBeatLabelX = x;
        }
      } else {
        ctx.strokeStyle = session.theme === 'classic' ? 'rgba(51,65,85,0.3)' : 'rgba(148,163,184,0.22)';
        ctx.beginPath();
        ctx.moveTo(x, 13);
        ctx.lineTo(x, 18);
        ctx.stroke();
      }
    }

    // Row 3: Tempo & Meter bar
    ctx.fillStyle = session.theme === 'classic' ? '#92400e' : '#34d399';
    ctx.font = 'bold 10px Consolas, monospace';
    ctx.fillText(`♩= ${bpm} BPM  ·  4/4  ·  Key ${session.musicalKey || 'C'}`, 8, 50);
  }, [editViewportWidth, gridDivision, gridStepSec, pixelsPerSec, scrollLeftPx, session.bpm, session.musicalKey, session.theme, session.viewMode, themePalette]);

  // Draw Pro Tools 2021 Full-Height Timeline Grid Overlay (Bars, Beats & Subdivisions)
  useEffect(() => {
    const canvas = editGridCanvasRef.current;
    if (!canvas || session.viewMode !== 'edit') return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(200, editViewportWidth);
    const h = Math.max(200, editViewportHeight);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (!gridLinesVisible) return;

    const pps = pixelsPerSec;
    const startSec = scrollLeftPx / pps;
    const endSec = (scrollLeftPx + w) / pps;
    const gridLines = computeDawGridLines(startSec, endSec, session.bpm || 120, gridDivision, pps, gridStepSec);
    const classic = session.theme === 'classic';
    const strong = editMode === 'grid';

    for (const ln of gridLines) {
      const x = ln.timeSec * pps - scrollLeftPx;
      if (x < -1 || x > w + 1) continue;
      if (ln.kind === 'bar') {
        ctx.strokeStyle = classic
          ? strong ? 'rgba(30,64,175,0.34)' : 'rgba(30,64,175,0.18)'
          : strong ? 'rgba(56,189,248,0.26)' : 'rgba(56,189,248,0.13)';
        ctx.lineWidth = 1;
      } else if (ln.kind === 'beat') {
        ctx.strokeStyle = classic
          ? strong ? 'rgba(51,65,85,0.22)' : 'rgba(51,65,85,0.11)'
          : strong ? 'rgba(148,163,184,0.17)' : 'rgba(148,163,184,0.09)';
        ctx.lineWidth = 1;
      } else {
        ctx.strokeStyle = classic
          ? strong ? 'rgba(71,85,105,0.12)' : 'rgba(71,85,105,0.06)'
          : strong ? 'rgba(148,163,184,0.085)' : 'rgba(148,163,184,0.045)';
        ctx.lineWidth = 1;
      }
      const alignedX = Math.round(x) + 0.5;
      ctx.beginPath();
      ctx.moveTo(alignedX, 0);
      ctx.lineTo(alignedX, h);
      ctx.stroke();
    }
  }, [editMode, editViewportHeight, editViewportWidth, gridDivision, gridLinesVisible, gridStepSec, pixelsPerSec, scrollLeftPx, session.bpm, session.theme, session.viewMode]);

  // Handle wheel on Edit Timeline (Alt+Wheel = cursor-centered zoom to 1 PCM sample; Alt+Shift+Wheel = vertical zoom; Shift+Wheel = H-scroll)
  const handleTimelineWheel = useCallback((e: React.WheelEvent<HTMLDivElement>) => {
    if (e.altKey && e.shiftKey) {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
      setVerticalZoom((v) => clamp(v * factor, 0.4, 8.0));
      return;
    }
    if (e.altKey || e.ctrlKey) {
      e.preventDefault();
      const rect = e.currentTarget.getBoundingClientRect();
      const mouseX = clamp(e.clientX - rect.left, 0, rect.width);
      const oldPps = pixelsPerSecRef.current;
      const factor = e.deltaY < 0 ? 1.32 : 1 / 1.32;
      const newPps = clamp(oldPps * factor, 8, 480000);
      const anchorSec = (e.currentTarget.scrollLeft + mouseX) / oldPps;
      setPixelsPerSec(newPps);
      const nextScroll = Math.max(0, anchorSec * newPps - mouseX);
      requestAnimationFrame(() => {
        if (timelineContainerRef.current) {
          timelineContainerRef.current.scrollLeft = nextScroll;
          setScrollLeftPx(nextScroll);
        }
      });
      return;
    }
    if (e.shiftKey) {
      e.preventDefault();
      const next = Math.max(0, (timelineContainerRef.current?.scrollLeft || 0) + (e.deltaY || e.deltaX));
      if (timelineContainerRef.current) {
        timelineContainerRef.current.scrollLeft = next;
        setScrollLeftPx(next);
      }
    }
  }, []);

  // Smart Tool Hover/Drag: Move, Trim, Corner Fades, Bottom-Seam Crossfades, Range Selector, and Audio->MIDI Drop
  useEffect(() => {
    const onMove = (ev: MouseEvent) => {
      const d = clipDragRef.current;
      if (!d.mode) return;
      const dxSec = (ev.clientX - d.startX) / pixelsPerSecRef.current;
      if (d.mode === 'move') {
        const nextStart = snapSec(Math.max(0, d.origStartSec + dxSec), d.origStartSec);
        setSession((prev) => ({
          ...prev,
          tracks: prev.tracks.map((t) =>
            t.id !== d.trackId
              ? t
              : {
                  ...t,
                  clips: t.clips.map((c) => (c.id === d.clipId ? { ...c, startSec: nextStart } : c)),
                }
          ),
        }));
      } else if (d.mode === 'trim-start') {
        const clampedDx = clamp(dxSec, -d.origOffsetSec, d.origDurationSec - 0.02);
        const nextStart = snapSec(Math.max(0, d.origStartSec + clampedDx), d.origStartSec);
        const actualDx = nextStart - d.origStartSec;
        setSession((prev) => ({
          ...prev,
          tracks: prev.tracks.map((t) =>
            t.id !== d.trackId
              ? t
              : {
                  ...t,
                  clips: t.clips.map((c) =>
                    c.id === d.clipId
                      ? {
                          ...c,
                          startSec: nextStart,
                          offsetSec: Math.max(0, d.origOffsetSec + actualDx),
                          durationSec: Math.max(0.02, d.origDurationSec - actualDx),
                        }
                      : c
                  ),
                }
          ),
        }));
      } else if (d.mode === 'trim-end') {
        const maxDur = Math.max(0.05, d.origSourceDurSec - d.origOffsetSec);
        const rawEnd = d.origStartSec + clamp(d.origDurationSec + dxSec, 0.02, maxDur);
        const snappedEnd = snapSec(rawEnd, d.origStartSec + d.origDurationSec);
        const nextDur = clamp(snappedEnd - d.origStartSec, 0.02, maxDur);
        setSession((prev) => ({
          ...prev,
          tracks: prev.tracks.map((t) =>
            t.id !== d.trackId
              ? t
              : {
                  ...t,
                  clips: t.clips.map((c) => (c.id === d.clipId ? { ...c, durationSec: nextDur } : c)),
                }
          ),
        }));
      } else if (d.mode === 'fade-in') {
        const nextFi = clamp(d.origFadeInSec + dxSec, 0, Math.max(0.01, d.origDurationSec * 0.48));
        setSession((prev) => ({
          ...prev,
          tracks: prev.tracks.map((t) =>
            t.id !== d.trackId
              ? t
              : { ...t, clips: t.clips.map((c) => (c.id === d.clipId ? { ...c, fadeInSec: Number(nextFi.toFixed(4)) } : c)) }
          ),
        }));
      } else if (d.mode === 'fade-out') {
        const nextFo = clamp(d.origFadeOutSec - dxSec, 0, Math.max(0.01, d.origDurationSec * 0.48));
        setSession((prev) => ({
          ...prev,
          tracks: prev.tracks.map((t) =>
            t.id !== d.trackId
              ? t
              : { ...t, clips: t.clips.map((c) => (c.id === d.clipId ? { ...c, fadeOutSec: Number(nextFo.toFixed(4)) } : c)) }
          ),
        }));
      } else if (d.mode === 'crossfade-left' || d.mode === 'crossfade-right') {
        const baseXfade = Math.max(0.01, Math.abs(dxSec));
        const clampedX = clamp(baseXfade, 0.005, Math.min(2.0, d.origDurationSec * 0.45));
        setSession((prev) => ({
          ...prev,
          tracks: prev.tracks.map((t) => {
            if (t.id !== d.trackId) return t;
            return {
              ...t,
              clips: t.clips.map((c) => {
                if (c.id === d.clipId) {
                  return d.mode === 'crossfade-left' ? { ...c, fadeInSec: clampedX } : { ...c, fadeOutSec: clampedX };
                }
                if (d.neighborClipId && c.id === d.neighborClipId) {
                  return d.mode === 'crossfade-left' ? { ...c, fadeOutSec: clampedX } : { ...c, fadeInSec: clampedX };
                }
                return c;
              }),
            };
          }),
        }));
      } else if (d.mode === 'selector') {
        const curSec = snapSec(Math.max(0, d.anchorSec + dxSec));
        const r0 = Math.min(d.anchorSec, curSec);
        const r1 = Math.max(d.anchorSec, curSec);
        setSelectionRange({ startSec: r0, endSec: r1, trackIds: selectedTrackIds.length > 0 ? selectedTrackIds : [d.trackId] });
      }
    };
    const onUp = (ev: MouseEvent) => {
      const d = clipDragRef.current;
      if (!d.mode) return;
      if (d.mode === 'move' && Math.abs(ev.clientY - d.startY) > 18 && timelineContainerRef.current) {
        const rect = timelineContainerRef.current.getBoundingClientRect();
        const relY = ev.clientY - rect.top + timelineContainerRef.current.scrollTop;
        let accY = 0;
        let dropTrack: DawTrack | null = null;
        for (const t of sessionRef.current.tracks) {
          const rowH = t.trackView === 'playlists' && t.playlists?.length ? t.heightPx + Math.max(0, t.playlists.length - 1) * 44 : t.heightPx;
          if (relY >= accY && relY <= accY + rowH) {
            dropTrack = t;
            break;
          }
          accY += rowH;
        }
        const srcTrack = sessionRef.current.tracks.find((t) => t.id === d.trackId);
        const srcClip = srcTrack?.clips.find((c) => c.id === d.clipId);
        if (
          dropTrack &&
          srcTrack &&
          srcClip &&
          dropTrack.id !== srcTrack.id &&
          srcClip.kind !== 'midi' &&
          (dropTrack.type === 'midi' || dropTrack.type === 'instrument')
        ) {
          // Restore source clip original startSec & convert audio clip onto dropped MIDI/Instrument track!
          setSession((prev) => ({
            ...prev,
            tracks: prev.tracks.map((t) =>
              t.id === srcTrack.id
                ? { ...t, clips: t.clips.map((c) => (c.id === srcClip.id ? { ...c, startSec: d.origStartSec } : c)) }
                : t
            ),
          }));
          window.setTimeout(() => convertClipAudioToMidi(srcTrack.id, srcClip.id, dropTrack!.id), 0);
        }
      }
      clipDragRef.current.mode = null;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [convertClipAudioToMidi, selectedTrackIds, snapSec]);

  // .ptx / .txt Session Import handler calling POST /api/preview/daw-ptx-parse
  const handlePtxFileSelected = useCallback(
    async (file: File) => {
      setPtxBusy(true);
      try {
        const lower = file.name.toLowerCase();
        let body: Record<string, any> = { fileName: file.name };
        if (lower.endsWith('.txt')) {
          body.textContent = await file.text();
        } else {
          const ab = await file.arrayBuffer();
          const bytes = new Uint8Array(ab);
          let bin = '';
          const chunkSize = 0x8000;
          for (let i = 0; i < bytes.length; i += chunkSize) {
            bin += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
          }
          body.contentBase64 = btoa(bin);
        }
        const resp = await fetch('/api/preview/daw-ptx-parse', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        const data = await resp.json();
        if (!resp.ok) throw new Error(data.error || 'Failed to parse session file.');
        setPtxResult(data);
        setPtxModalOpen(true);
      } catch (err) {
        setStatusBanner(`PTX Import error: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        setPtxBusy(false);
      }
    },
    []
  );

  const commitImportedPtxTracks = useCallback(() => {
    if (!ptxResult) return;
    const incoming: any[] = Array.isArray(ptxResult.tracks) ? ptxResult.tracks : [];
    const created: DawTrack[] = incoming.slice(0, 64).map((it, idx) =>
      createTrack(
        String(it.name || `Imported ${idx + 1}`),
        it.type === 'aux' || it.type === 'master' || it.type === 'midi' || it.type === 'instrument' ? it.type : 'audio',
        it.channelFormat === 'stereo' ? 'stereo' : 'mono',
        sessionRef.current.tracks.length + idx
      )
    );
    const markers: DawMemoryLocation[] = Array.isArray(ptxResult.memoryLocations)
      ? ptxResult.memoryLocations.map((m: any, i: number) => ({
          id: m.id || uid('mkr'),
          number: Number(m.number || i + 1),
          timeSec: Number(m.timeSec || 0),
          name: String(m.name || `Location ${i + 1}`),
        }))
      : [];
    mutateSession((prev) => ({
      ...prev,
      sessionName: ptxResult.sessionName || prev.sessionName,
      sampleRate: Number(ptxResult.sampleRate || prev.sampleRate),
      bitDepth: [16, 24, 32].includes(Number(ptxResult.bitDepth)) ? (Number(ptxResult.bitDepth) as 16 | 24 | 32) : prev.bitDepth,
      tracks: [...prev.tracks, ...created],
      memoryLocations: [...prev.memoryLocations, ...markers],
    }));
    setStatusBanner(`Imported ${created.length} track(s) from ${ptxResult.sourceFormat === 'ptx_binary' ? '.ptx' : 'Export Session Info .txt'}.`);
    setPtxModalOpen(false);
  }, [mutateSession, ptxResult]);

  // Studio AI Assistant calling POST /api/preview/daw-ai
  const runStudioAiAssist = useCallback(
    async (customQuestion?: string) => {
      setAiLoading(true);
      setAiError(null);
      try {
        const s = sessionRef.current;
        const lyricsJoined = lyricsSheets
          .map((sh) => `[${sh.title || `Sheet ${sh.sheetNumber}`}]\n${sh.lyricsText}`)
          .join('\n\n')
          .trim();

        const serializedSession = {
          ...s,
          tracks: s.tracks.map((t) => ({
            ...t,
            signalFlow: computeTrackSignalFlow(t),
          })),
        };

        const resp = await fetch('/api/preview/daw-ai', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            prompt: customQuestion ?? aiPrompt,
            session: serializedSession,
            lyricsText: lyricsJoined,
            songTitle: s.sessionName || songTitle,
            bpm: s.bpm,
            musicalKey: s.musicalKey || musicalKey,
            ...(aiModel.trim() ? { model: aiModel.trim() } : {}),
          }),
        });
        const data = await resp.json();
        if (!resp.ok) throw new Error(data.error || 'Studio AI request failed.');
        setAiResponse(String(data.text || ''));
        setStatusBanner(`Studio AI responded (${data.model || 'Gemini'})`);
      } catch (err) {
        setAiError(err instanceof Error ? err.message : String(err));
      } finally {
        setAiLoading(false);
      }
    },
    [aiModel, aiPrompt, lyricsSheets, musicalKey, songTitle]
  );

  // Variable-Height Virtualized slices (respects Track List visibility eye & expanded Playlist sub-lanes!)
  const unhiddenTracks = useMemo(() => session.tracks.filter((t) => !t.hidden), [session.tracks]);
  const tracksWithExpandedHeights = useMemo(
    () =>
      unhiddenTracks.map((t) => ({
        ...t,
        heightPx:
          (t.heightPx || DAW_DEFAULT_TRACK_HEIGHT) +
          (t.trackView === 'playlists' && (t.playlists?.length || 0) > 1 ? (t.playlists!.length - 1) * 44 : 0),
      })),
    [unhiddenTracks]
  );
  const trackMetrics = useMemo(
    () => computeTrackLayoutMetrics(tracksWithExpandedHeights, scrollTopPx, editViewportHeight),
    [tracksWithExpandedHeights, scrollTopPx, editViewportHeight]
  );
  const visibleEditTracks = unhiddenTracks.slice(trackMetrics.startIdx, trackMetrics.endIdx);

  const stripWidth = session.narrowMix ? 88 : 154;
  const totalTimelineWidth = useMemo(() => {
    let maxEnd = 120;
    for (const t of session.tracks) {
      for (const c of t.clips) maxEnd = Math.max(maxEnd, c.startSec + c.durationSec + 20);
    }
    return Math.max(1200, Math.ceil(maxEnd * pixelsPerSec));
  }, [pixelsPerSec, session.tracks]);

  const activePluginSlot = useMemo(() => {
    if (!pluginModalTarget) return null;
    const t = session.tracks.find((x) => x.id === pluginModalTarget.trackId);
    const ins = t?.inserts[pluginModalTarget.slotIndex];
    return t && ins ? { track: t, ins } : null;
  }, [pluginModalTarget, session.tracks]);

  const rawPcmActive = pixelsPerSec >= 18000;

  const openTrackContextMenu = useCallback(
    (trk: DawTrack, e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const hasPlaylists = (trk.playlists?.length || 0) > 1;
      setContextMenu({
        x: e.clientX,
        y: e.clientY,
        title: `Track: ${trk.name}`,
        items: [
          {
            label: 'Track Color Palette...',
            shortcut: 'Alt+Shift+L',
            onClick: () => {
              if (!selectedTrackIds.includes(trk.id)) setSelectedTrackIds([trk.id]);
              setColorTargetMode('tracks');
              setColorPaletteTrackId(trk.id);
            },
          },
          {
            label: 'New Track Playlist',
            onClick: () => createPlaylistOnTrack(trk.id, false),
          },
          {
            label: 'Duplicate Track Playlist',
            onClick: () => createPlaylistOnTrack(trk.id, true),
          },
          {
            label: trk.trackView === 'playlists' ? 'Switch View -> Waveform' : 'Switch View -> Playlists',
            disabled: !hasPlaylists && trk.trackView !== 'playlists',
            dividerAfter: true,
            onClick: () =>
              mutateSession((p) => ({
                ...p,
                tracks: p.tracks.map((x) =>
                  x.id === trk.id ? { ...x, trackView: x.trackView === 'playlists' ? 'waveform' : 'playlists' } : x
                ),
              })),
          },
          {
            label: 'Duplicate Track',
            shortcut: 'Alt+Shift+D',
            onClick: () => {
              setSelectedTrackIds([trk.id]);
              window.setTimeout(() => dispatchDawAction('duplicateSelectedTrack'), 0);
            },
          },
          {
            label: 'Clear Clip Peak LED',
            onClick: () => setTrackClipped((prev) => ({ ...prev, [trk.id]: false })),
          },
          {
            label: 'Delete Track',
            danger: true,
            disabled: sessionRef.current.tracks.length <= 1,
            onClick: () =>
              mutateSession((p) => ({
                ...p,
                tracks: p.tracks.length > 1 ? p.tracks.filter((x) => x.id !== trk.id) : p.tracks,
              })),
          },
        ],
      });
    },
    [createPlaylistOnTrack, dispatchDawAction, mutateSession, selectedTrackIds]
  );

  const openInsertContextMenu = useCallback(
    (trkId: string, ins: DawInsertSlot, e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setContextMenu({
        x: e.clientX,
        y: e.clientY,
        title: `Insert ${ins.slotLabel}`,
        items: [
          {
            label: ins.plugin ? `Edit ${ins.plugin.name}...` : 'Load Plugin...',
            onClick: () => setPluginModalTarget({ trackId: trkId, slotIndex: ins.slotIndex }),
          },
          {
            label: ins.bypassed ? 'Unbypass Insert' : 'Bypass Insert',
            disabled: !ins.plugin,
            onClick: () =>
              mutateSession((p) => ({
                ...p,
                tracks: p.tracks.map((x) =>
                  x.id !== trkId
                    ? x
                    : { ...x, inserts: x.inserts.map((s) => (s.slotIndex === ins.slotIndex ? { ...s, bypassed: !s.bypassed } : s)) }
                ),
              })),
          },
          {
            label: 'Copy Insert Settings',
            disabled: !ins.plugin,
            onClick: () => setInsertClipboard(JSON.parse(JSON.stringify(ins))),
          },
          {
            label: 'Paste Insert Settings',
            disabled: !insertClipboard || !insertClipboard.plugin,
            dividerAfter: true,
            onClick: () => {
              if (!insertClipboard) return;
              mutateSession((p) => ({
                ...p,
                tracks: p.tracks.map((x) =>
                  x.id !== trkId
                    ? x
                    : {
                        ...x,
                        inserts: x.inserts.map((s) =>
                          s.slotIndex === ins.slotIndex
                            ? { ...s, plugin: insertClipboard.plugin, format: insertClipboard.format, bypassed: insertClipboard.bypassed, params: { ...insertClipboard.params } }
                            : s
                        ),
                      }
                ),
              }));
            },
          },
          {
            label: 'Remove Insert',
            danger: true,
            disabled: !ins.plugin,
            onClick: () =>
              mutateSession((p) => ({
                ...p,
                tracks: p.tracks.map((x) =>
                  x.id !== trkId
                    ? x
                    : { ...x, inserts: x.inserts.map((s) => (s.slotIndex === ins.slotIndex ? { ...s, plugin: null, format: 'mono', bypassed: false } : s)) }
                ),
              })),
          },
        ],
      });
    },
    [insertClipboard, mutateSession]
  );

  const openSendContextMenu = useCallback(
    (trkId: string, send: DawSendSlot, e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setContextMenu({
        x: e.clientX,
        y: e.clientY,
        title: `Send ${send.slotLabel}`,
        items: [
          {
            label: send.preFader ? 'Switch to Post-Fader' : 'Switch to Pre-Fader',
            disabled: !send.busId,
            onClick: () =>
              mutateSession((p) => ({
                ...p,
                tracks: p.tracks.map((x) =>
                  x.id !== trkId
                    ? x
                    : { ...x, sends: x.sends.map((ss) => (ss.slotIndex === send.slotIndex ? { ...ss, preFader: !ss.preFader } : ss)) }
                ),
              })),
          },
          {
            label: send.muted ? 'Unmute Send' : 'Mute Send',
            disabled: !send.busId,
            onClick: () =>
              mutateSession((p) => ({
                ...p,
                tracks: p.tracks.map((x) =>
                  x.id !== trkId
                    ? x
                    : { ...x, sends: x.sends.map((ss) => (ss.slotIndex === send.slotIndex ? { ...ss, muted: !ss.muted } : ss)) }
                ),
              })),
          },
          {
            label: 'Set Unity Level (0 dB)',
            disabled: !send.busId,
            onClick: () =>
              mutateSession((p) => ({
                ...p,
                tracks: p.tracks.map((x) =>
                  x.id !== trkId
                    ? x
                    : { ...x, sends: x.sends.map((ss) => (ss.slotIndex === send.slotIndex ? { ...ss, levelDb: 0 } : ss)) }
                ),
              })),
          },
          {
            label: 'Clear Send Bus',
            danger: true,
            disabled: !send.busId,
            onClick: () =>
              mutateSession((p) => ({
                ...p,
                tracks: p.tracks.map((x) =>
                  x.id !== trkId
                    ? x
                    : { ...x, sends: x.sends.map((ss) => (ss.slotIndex === send.slotIndex ? { ...ss, busId: null } : ss)) }
                ),
              })),
          },
        ],
      });
    },
    [mutateSession]
  );

  const openClipContextMenu = useCallback(
    (trk: DawTrack, clip: DawClip, e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setSelectedClipId(clip.id);
      setSelectedTrackIds([trk.id]);
      const isMidi = clip.kind === 'midi' || trk.type === 'midi' || trk.type === 'instrument';
      const firstMidiTrack = sessionRef.current.tracks.find((t) => t.type === 'midi' || t.type === 'instrument');
      setContextMenu({
        x: e.clientX,
        y: e.clientY,
        title: `Clip: ${clip.name}`,
        items: [
          ...(isMidi
            ? [
                {
                  label: 'Open MIDI Piano Roll...',
                  onClick: () => setMidiEditorTarget({ trackId: trk.id, clipId: clip.id }),
                },
                {
                  label: 'Quantize MIDI to Grid',
                  shortcut: 'Alt+0',
                  onClick: () => dispatchDawAction('quantizeSelectedMidi'),
                },
              ]
            : [
                {
                  label: 'Convert Audio to MIDI (New Track)',
                  onClick: () => convertClipAudioToMidi(trk.id, clip.id),
                },
                {
                  label: firstMidiTrack ? `Copy Audio as MIDI -> ${firstMidiTrack.name}` : 'Copy Audio as MIDI (No MIDI Track)',
                  disabled: !firstMidiTrack,
                  onClick: () => firstMidiTrack && convertClipAudioToMidi(trk.id, clip.id, firstMidiTrack.id),
                },
                {
                  label: 'Transcribe Clip (Timestamps / LRC / Lyrics)...',
                  onClick: () => void runTranscribeOnClip(trk.id, clip.id),
                },
                {
                  label: 'AudioSuite 64-Bit Processor...',
                  dividerAfter: true,
                  onClick: () => setAudioSuiteModalOpen(true),
                },
              ]),
          {
            label: 'Color Clip...',
            onClick: () => {
              setColorTargetMode('clips');
              setColorPaletteTrackId(trk.id);
            },
          },
          {
            label: 'Split at Playhead',
            shortcut: 'B / Ctrl+E',
            onClick: splitClipAtPlayhead,
          },
          {
            label: 'Duplicate Clip',
            shortcut: 'Ctrl+D',
            onClick: duplicateSelectedClip,
          },
          {
            label: clip.muted ? 'Unmute Clip' : 'Mute Clip',
            shortcut: 'Ctrl+M',
            onClick: toggleSelectedClipMute,
          },
          {
            label: 'Clip Fades...',
            shortcut: 'F / Ctrl+F',
            dividerAfter: true,
            onClick: () => setFadesModalOpen(true),
          },
          {
            label: 'Delete Clip',
            shortcut: 'Del',
            danger: true,
            onClick: deleteSelectedClip,
          },
        ],
      });
    },
    [
      convertClipAudioToMidi,
      deleteSelectedClip,
      dispatchDawAction,
      duplicateSelectedClip,
      splitClipAtPlayhead,
      toggleSelectedClipMute,
    ]
  );

  return (
    <div
      className="flex-1 flex flex-col min-h-0 overflow-hidden select-none text-[12px]"
      style={{ background: themePalette.bg, color: themePalette.text }}
      onClick={() => {
        if (openMenu) setOpenMenu(null);
        if (gridDropdownOpen) setGridDropdownOpen(false);
      }}
    >
      {/* Hidden File Inputs */}
      <input
        ref={audioFileInputRef}
        type="file"
        accept="audio/*,.wav,.mp3,.flac,.ogg,.m4a,.aiff"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void loadBlobOrFileIntoTrack(f, f.name);
          e.target.value = '';
        }}
      />
      <input
        ref={midiFileInputRef}
        type="file"
        accept=".mid,.midi"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void importMidFileToTrack(f);
          e.target.value = '';
        }}
      />
      <input
        ref={ptxFileInputRef}
        type="file"
        accept=".ptx,.txt"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handlePtxFileSelected(f);
          e.target.value = '';
        }}
      />
      <input
        ref={jsonFileInputRef}
        type="file"
        accept=".json"
        className="hidden"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          if (f) {
            try {
              const parsed = JSON.parse(await f.text());
              if (parsed && Array.isArray(parsed.tracks)) {
                pushUndoSnapshot(sessionRef.current);
                setSession(parsed);
                setStatusBanner(`Loaded native Studio JSON "${f.name}"`);
              }
            } catch {
              setStatusBanner('Invalid Studio JSON file.');
            }
          }
          e.target.value = '';
        }}
      />

      {/* Honest Cloud Preview Boundary Banner */}
      <div
        className="px-3 py-1 text-[11px] flex flex-wrap items-center justify-between gap-2 border-b shrink-0"
        style={{ background: themePalette.bgDeep, borderColor: themePalette.borderDark }}
      >
        <span className="truncate">
          <strong className="text-sky-400">Pro Tools 2021.6/2021.7 Studio DAW:</strong>{' '}
          <span style={{ color: themePalette.textDim }}>
            Apollo Twin USB ASIO/WASAPI hardware drivers &amp; native Windows <code>.vst3</code> subprocess GUIs run inside Windows desktop <code>D:\SongwriterAI</code>. Multitrack Edit/Mix, Mono→Stereo Inserts A–J, Bus-to-Aux routing, raw PCM single-sample zoom, 16/24/32f WAV Offline Bounce &amp; Studio AI run live here.
          </span>
        </span>
        <span className="font-mono text-[10px] shrink-0" style={{ color: themePalette.textDim }}>
          {statusBanner}
        </span>
      </div>

      {/* Pro Tools 2021 Complete 12-Item Menu Bar (overflow visible + z-index 9999/10000 + hover-to-switch) */}
      <div
        ref={menuBarRef}
        className="h-7 px-2 flex items-center justify-between border-b shrink-0"
        style={{ position: 'relative', zIndex: 9999, overflow: 'visible', background: themePalette.bgDeep, borderColor: themePalette.borderDark }}
      >
        <div className="flex items-center gap-0.5" style={{ overflow: 'visible' }}>
          {[
            {
              id: 'file',
              label: 'File',
              items: [
                ...(onRequestOpenDashboard
                  ? [
                      { label: 'New Session (Dashboard)...', k: 'Ctrl+N', run: () => onRequestOpenDashboard('create') },
                      { label: 'Open / Recent Session...', k: 'Ctrl+O', run: () => onRequestOpenDashboard('recent') },
                    ]
                  : []),
                ...(onRequestSaveSession
                  ? [{ label: 'Save Session', k: 'Ctrl+S', run: () => onRequestSaveSession() }]
                  : []),
                ...(onRequestSaveAsSession
                  ? [{ label: 'Save As / Save Copy In...', k: 'Ctrl+Shift+S', run: () => onRequestSaveAsSession() }]
                  : []),
                { label: 'New Tracks...', k: 'Ctrl+Shift+N', run: () => setNewTrackModalOpen(true) },
                { label: 'Import Audio File...', k: '', run: () => audioFileInputRef.current?.click() },
                { label: 'Import MIDI File (.mid)...', k: '', run: () => midiFileInputRef.current?.click() },
                ...(mainInstrumentalUrl || mainInstrumentalFile
                  ? [{
                      label: `Load Main Instrumental (${mainInstrumentalName || 'Beat'})`,
                      k: '',
                      run: () => void loadBlobOrFileIntoTrack(mainInstrumentalFile || (mainInstrumentalUrl as string), mainInstrumentalName || 'Main Instrumental'),
                    }]
                  : []),
                { label: 'Import Session Data (.ptx / .txt)...', k: 'Alt+Shift+I', run: () => ptxFileInputRef.current?.click() },
                { label: 'Export Native Session (.json)', k: '', run: () => {
                  const bytes = new TextEncoder().encode(JSON.stringify(sessionRef.current, null, 2));
                  triggerBlobDownload(bytes, `${(sessionRef.current.sessionName || 'StudioSession').replace(/[^a-zA-Z0-9_-]+/g, '_')}.studio.json`, 'application/json');
                }},
                { label: 'Import Native Session (.json)...', k: '', run: () => jsonFileInputRef.current?.click() },
                { label: 'Bounce to Disk (16/24/32f WAV)...', k: 'Ctrl+Alt+B', run: () => setBounceModalOpen(true) },
                { label: 'Reset Studio Session', k: '', run: () => dispatchDawAction('resetSessionConfirm') },
              ],
            },
            {
              id: 'edit',
              label: 'Edit',
              items: [
                { label: 'Undo', k: 'Z / Ctrl+Z', run: undo },
                { label: 'Redo', k: 'Shift+Z / Ctrl+Y', run: redo },
                { label: 'Cut Clip', k: 'Ctrl+X', run: () => dispatchDawAction('cutClip') },
                { label: 'Copy Clip', k: 'Ctrl+C', run: () => dispatchDawAction('copyClip') },
                { label: 'Paste Clip @ Playhead', k: 'Ctrl+V', run: () => dispatchDawAction('pasteClip') },
                { label: 'Split Clip at Playhead', k: 'B / Ctrl+E', run: splitClipAtPlayhead },
                { label: 'Duplicate Clip', k: 'Ctrl+D', run: duplicateSelectedClip },
                { label: 'Mute / Unmute Clip', k: 'Ctrl+M', run: toggleSelectedClipMute },
                { label: 'Trim Start to Playhead', k: 'A', run: () => trimClipToCursor('start') },
                { label: 'Trim End to Playhead', k: 'S', run: () => trimClipToCursor('end') },
                { label: 'Heal Contiguous Clips', k: 'Ctrl+H', run: () => healOrConsolidateSelectedTrack('heal') },
                { label: 'Consolidate Selection', k: 'Alt+Shift+3', run: () => healOrConsolidateSelectedTrack('consolidate') },
                { label: 'Batch Fades...', k: 'D / F / G', run: () => setFadesModalOpen(true) },
                { label: 'Delete Selected Clip', k: 'Del', run: deleteSelectedClip },
                { label: 'Clear All Clip LEDs', k: 'Alt+C', run: () => dispatchDawAction('clearAllClipLeds') },
              ],
            },
            {
              id: 'view',
              label: 'View',
              items: [
                { label: session.viewMode === 'edit' ? 'Switch to Mix Window' : 'Switch to Edit Window', k: 'Ctrl+=', run: () => dispatchDawAction('toggleEditMix') },
                { label: `Narrow Mix Strips (${session.narrowMix ? 'ON' : 'OFF'})`, k: 'Ctrl+Alt+M', run: () => dispatchDawAction('toggleNarrowMix') },
                { label: `Grid Lines (${gridLinesVisible ? 'Shown' : 'Hidden'})`, k: 'Ctrl+Alt+G', run: () => setGridLinesVisible((v) => !v) },
                { label: `Track List & Groups Sidebar (${trackListOpen ? 'Shown' : 'Hidden'})`, k: '', run: () => setTrackListOpen((v) => !v) },
                { label: `Clip List Sidebar (${clipListOpen ? 'Shown' : 'Hidden'})`, k: '', run: () => setClipListOpen((v) => !v) },
                { label: 'Fit Tracks to Window', k: 'Ctrl+Alt+Home', run: () => dispatchDawAction('fitTracksToWindow') },
                { label: `Inserts A–E (${session.showInsertsAE ? 'Shown' : 'Hidden'})`, k: '', run: () => mutateSession((p) => ({ ...p, showInsertsAE: !p.showInsertsAE }), false) },
                { label: `Inserts F–J (${session.showInsertsFJ ? 'Shown' : 'Hidden'})`, k: '', run: () => mutateSession((p) => ({ ...p, showInsertsFJ: !p.showInsertsFJ }), false) },
                { label: `Sends A–E (${session.showSendsAE ? 'Shown' : 'Hidden'})`, k: '', run: () => mutateSession((p) => ({ ...p, showSendsAE: !p.showSendsAE }), false) },
                { label: `Sends F–J (${session.showSendsFJ ? 'Shown' : 'Hidden'})`, k: '', run: () => mutateSession((p) => ({ ...p, showSendsFJ: !p.showSendsFJ }), false) },
                { label: `I/O Routing (${session.showIO ? 'Shown' : 'Hidden'})`, k: '', run: () => mutateSession((p) => ({ ...p, showIO: !p.showIO }), false) },
                { label: `High-Contrast Dark UI (${session.highContrast ? 'ON' : 'OFF'})`, k: '', run: () => mutateSession((p) => ({ ...p, highContrast: !p.highContrast }), false) },
                { label: `UI Theme: ${session.theme === 'dark' ? 'Switch to Classic' : 'Switch to Dark'}`, k: '', run: () => mutateSession((p) => ({ ...p, theme: p.theme === 'dark' ? 'classic' : 'dark' }), false) },
              ],
            },
            {
              id: 'track',
              label: 'Track',
              items: [
                { label: 'New Tracks...', k: 'Ctrl+Shift+N', run: () => setNewTrackModalOpen(true) },
                { label: 'Duplicate Selected Track', k: 'Alt+Shift+D', run: () => dispatchDawAction('duplicateSelectedTrack') },
                { label: 'New Track Playlist', k: '', run: () => primaryTrackId && createPlaylistOnTrack(primaryTrackId, false) },
                { label: 'Duplicate Track Playlist', k: '', run: () => primaryTrackId && createPlaylistOnTrack(primaryTrackId, true) },
                { label: 'Toggle Mute on Selected Track', k: 'Shift+M', run: () => primaryTrackId && handleToggleMute(primaryTrackId) },
                { label: 'Toggle Solo on Selected Track', k: 'Shift+S', run: () => primaryTrackId && handleToggleSolo(primaryTrackId) },
                { label: 'Toggle Record Arm', k: 'Shift+R', run: () => primaryTrackId && handleToggleRecordArm(primaryTrackId) },
                { label: 'Toggle Input Monitor', k: 'Shift+I', run: () => primaryTrackId && handleToggleInputMonitor(primaryTrackId) },
                { label: 'Bypass Track Inserts A–J', k: 'Shift+A', run: () => dispatchDawAction('toggleAllInsertsBypass') },
                { label: 'Show All Hidden Tracks', k: '', run: () => mutateSession((p) => ({ ...p, tracks: p.tracks.map((t) => ({ ...t, hidden: false })) })) },
                { label: 'Delete Selected Track', k: '', run: () => {
                  if (!primaryTrackId || sessionRef.current.tracks.length <= 1) return;
                  mutateSession((p) => ({ ...p, tracks: p.tracks.filter((t) => t.id !== primaryTrackId) }));
                }},
              ],
            },
            {
              id: 'clip',
              label: 'Clip',
              items: [
                { label: 'Convert Audio Clip to MIDI (New Track)', k: '', run: () => {
                  const found = getTargetClip();
                  if (found) convertClipAudioToMidi(found.track.id, found.clip.id);
                }},
                { label: 'Copy Audio Clip as MIDI (First MIDI Track)', k: '', run: () => {
                  const found = getTargetClip();
                  const midiTrk = sessionRef.current.tracks.find((t) => t.type === 'midi' || t.type === 'instrument');
                  if (found) convertClipAudioToMidi(found.track.id, found.clip.id, midiTrk?.id);
                }},
                { label: 'Open MIDI Piano Roll...', k: '', run: () => {
                  const found = getTargetClip();
                  if (found && (found.clip.kind === 'midi' || found.track.type === 'midi' || found.track.type === 'instrument')) {
                    setMidiEditorTarget({ trackId: found.track.id, clipId: found.clip.id });
                  } else {
                    setStatusBanner('Select a MIDI/Instrument clip to open the Piano Roll.');
                  }
                }},
                { label: 'Quantize MIDI Notes to Grid', k: 'Alt+0', run: () => dispatchDawAction('quantizeSelectedMidi') },
                { label: 'Clear Clip Peak LEDs', k: 'Alt+C', run: () => dispatchDawAction('clearAllClipLeds') },
              ],
            },
            {
              id: 'event',
              label: 'Event',
              items: [
                { label: 'Drop Memory Location @ Playhead', k: 'Ctrl+Enter', run: () => dropMemoryLocation() },
                { label: 'Manage Memory Locations...', k: '.+#+.', run: () => setMemoryLocModalOpen(true) },
                { label: 'Convert Audio to MIDI', k: '', run: () => {
                  const found = getTargetClip();
                  if (found) convertClipAudioToMidi(found.track.id, found.clip.id);
                }},
                { label: `Grid Mode (${editMode === 'grid' ? 'ON' : 'OFF'})`, k: 'F4', run: () => setEditMode('grid') },
                { label: `Relative Grid (${relativeGrid ? 'ON' : 'OFF'})`, k: 'Shift+F4', run: () => setRelativeGrid((v) => !v) },
              ],
            },
            {
              id: 'audiosuite',
              label: 'AudioSuite',
              items: [
                { label: 'Open AudioSuite 64-Bit Window...', k: '', run: () => setAudioSuiteModalOpen(true) },
                { label: 'Normalize Peak (Float64)...', k: '', run: () => { setAudioSuiteOp('normalize'); setAudioSuiteModalOpen(true); } },
                { label: 'Gain (dB) (Float64)...', k: '', run: () => { setAudioSuiteOp('gain'); setAudioSuiteModalOpen(true); } },
                { label: 'Reverse Clip (Float64)...', k: '', run: () => { setAudioSuiteOp('reverse'); setAudioSuiteModalOpen(true); } },
                { label: 'Invert Polarity (Float64)...', k: '', run: () => { setAudioSuiteOp('invert'); setAudioSuiteModalOpen(true); } },
                { label: 'DC Offset Removal (Float64)...', k: '', run: () => { setAudioSuiteOp('dcRemove'); setAudioSuiteModalOpen(true); } },
                { label: 'Pitch / Varispeed Shift...', k: '', run: () => { setAudioSuiteOp('pitchShift'); setAudioSuiteModalOpen(true); } },
              ],
            },
            {
              id: 'options',
              label: 'Options',
              items: [
                { label: `Loop Playback (${loopPlayback ? 'ON' : 'OFF'})`, k: 'Ctrl+Shift+L', run: () => setLoopPlayback((v) => !v) },
                { label: `Loop Record Playlists (${loopRecord ? 'ON' : 'OFF'})`, k: 'Alt+L', run: () => setLoopRecord((v) => !v) },
                { label: `QuickPunch Audio (${quickPunch ? 'ON' : 'OFF'})`, k: 'Ctrl+Shift+P', run: () => setQuickPunch((v) => !v) },
                { label: `Metronome Click (${clickEnabled ? 'ON' : 'OFF'})`, k: 'Num 7 / Ctrl+K', run: () => setClickEnabled((v) => !v) },
                { label: `Count-Off Pre-Roll (${countoffEnabled ? 'ON' : 'OFF'})`, k: 'Num 8', run: () => setCountoffEnabled((v) => !v) },
                { label: `MIDI Merge (${midiMerge ? 'ON' : 'OFF'})`, k: 'Num 9', run: () => setMidiMerge((v) => !v) },
                { label: `Insertion Follows Playback (${insertionFollowsPlayback ? 'ON' : 'OFF'})`, k: 'N', run: () => setInsertionFollowsPlayback((v) => !v) },
                { label: `Commands Focus a..z (${commandsFocus ? 'ON' : 'OFF'})`, k: 'Alt+K', run: () => setCommandsFocus((v) => !v) },
              ],
            },
            {
              id: 'setup',
              label: 'Setup',
              items: [
                { label: 'Playback Engine & Audio I/O...', k: '', run: () => dispatchDawAction('openPlaybackEngineDialog') },
                { label: 'I/O Bus Setup...', k: '', run: () => setBusIoModalOpen(true) },
                { label: 'Session Setup (Rate / Key / BPM)...', k: 'Ctrl+2', run: () => setSessionSetupModalOpen(true) },
              ],
            },
            {
              id: 'window',
              label: 'Window',
              items: [
                { label: 'Edit / Mix Window', k: 'Ctrl+=', run: () => dispatchDawAction('toggleEditMix') },
                { label: `Transport Strip (${transportWindowOpen ? 'Hide' : 'Show'})`, k: 'Ctrl+1', run: () => setTransportWindowOpen((v) => !v) },
                { label: `Track List Sidebar (${trackListOpen ? 'Hide' : 'Show'})`, k: '', run: () => setTrackListOpen((v) => !v) },
                { label: `Clip List Sidebar (${clipListOpen ? 'Hide' : 'Show'})`, k: '', run: () => setClipListOpen((v) => !v) },
                { label: 'Color Palette (64 Colors)...', k: 'Alt+Shift+L', run: () => dispatchDawAction('openColorPaletteDialog') },
                { label: 'Memory Locations...', k: '.+#+.', run: () => setMemoryLocModalOpen(true) },
                { label: 'System Usage & XRUNs...', k: '', run: () => setSystemUsageModalOpen(true) },
                { label: 'Lyrics & Studio AI Drawer', k: '', run: () => setDrawerOpen((v) => !v) },
                { label: 'Keyboard Shortcuts Reference', k: 'F11 / ?', run: () => setShortcutsModalOpen(true) },
              ],
            },
            {
              id: 'marketplace',
              label: 'Marketplace',
              items: [
                { label: 'Offline Local VST3 & Preset Chains...', k: '', run: () => setMarketplaceModalOpen(true) },
                { label: 'Browse Vocal & Mastering Insert Presets...', k: '', run: () => setMarketplaceModalOpen(true) },
              ],
            },
            {
              id: 'help',
              label: 'Help',
              items: [
                { label: 'Pro Tools 2021 Shortcuts Catalog', k: '?', run: () => setShortcutsModalOpen(true) },
                { label: 'Playback & Apollo Hardware Status', k: '', run: () => dispatchDawAction('openPlaybackEngineDialog') },
                { label: 'Audit Session with Studio AI', k: '', run: () => {
                  setDrawerOpen(true);
                  void runStudioAiAssist('Audit my Mono-to-Stereo inserts, Bus-to-Aux routing, and gain staging.');
                }},
              ],
            },
          ].map((menu) => (
            <div
              key={menu.id}
              className="relative shrink-0"
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              onMouseEnter={() => {
                if (openMenu && openMenu !== menu.id) setOpenMenu(menu.id);
              }}
            >
              <button
                type="button"
                aria-expanded={openMenu === menu.id}
                onClick={(e) => {
                  e.stopPropagation();
                  setOpenMenu((m) => (m === menu.id ? null : menu.id));
                }}
                className={`px-2 py-0.5 text-[11px] font-medium rounded-sm cursor-pointer ${
                  openMenu === menu.id ? 'bg-[#3a6ea5] text-white' : 'hover:bg-[#3a3a3a] text-[#e6e7eb]'
                }`}
              >
                {menu.label}
              </button>
              {openMenu === menu.id && (
                <div
                  className="absolute left-0 top-full mt-0.5 min-w-[265px] py-1 rounded-sm shadow-2xl border"
                  style={{ background: '#2b2b2b', borderColor: '#444444', zIndex: 10000 }}
                >
                  {menu.items.map((it) => (
                    <button
                      key={it.label}
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setOpenMenu(null);
                        it.run();
                      }}
                      className="w-full px-3 py-1.5 text-left text-[11px] text-[#e6e7eb] flex items-center justify-between gap-4 hover:bg-[#3a6ea5] hover:text-white cursor-pointer"
                    >
                      <span>{it.label}</span>
                      {it.k && <span className="font-mono text-[10px] opacity-75">{it.k}</span>}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>

        <div className="flex items-center gap-2 text-[10px] font-mono shrink-0 ml-2">
          <button
            type="button"
            onClick={() => dispatchDawAction('openPlaybackEngineDialog')}
            className="px-1.5 py-0.5 rounded border cursor-pointer hover:border-sky-400"
            style={{ background: themePalette.panel2, borderColor: themePalette.border }}
          >
            {session.sampleRate / 1000}kHz · {session.bitDepth}b · {session.bufferSize}smp · 64f
          </button>
          <span className="px-1.5 py-0.5 rounded border" style={{ background: themePalette.panel2, borderColor: themePalette.border }}>
            {counts.audio}/256 Aud · {counts.midi}/256 MIDI · {counts.aux}/128 Aux · {counts.master}/64 Mst
          </span>
        </div>
      </div>

      {/* Pro Tools 2021.6 Main Toolbar: Modes -> Tools+Smart Bracket -> Counter+Grid+Nudge -> Transport -> Lyrics & AI + Vertical Stereo Loudness Meter */}
      <div
        className="px-2 py-1 flex items-center gap-1.5 border-b shrink-0 relative"
        style={{ background: themePalette.panel, borderColor: themePalette.borderDark, zIndex: 40 }}
      >
        {/* 1. Far Left: a..z Commands Focus + Edit Modes 2x2 + Abs/Rel Grid */}
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            title="Commands Keyboard Focus (a..z) — Ctrl+Alt+1 / Alt+K"
            onClick={() => setCommandsFocus((v) => !v)}
            className={`px-1.5 py-2 rounded-sm border font-mono text-[10px] font-bold cursor-pointer shrink-0 ${
              commandsFocus ? 'bg-amber-500 text-zinc-950 border-amber-300' : 'opacity-75'
            }`}
            style={!commandsFocus ? { background: themePalette.panel2, borderColor: themePalette.border } : undefined}
          >
            a..z
          </button>

          <div className="grid grid-cols-2 gap-0.5 p-0.5 rounded-sm border shrink-0" style={{ background: themePalette.bgDeep, borderColor: themePalette.border }}>
            {(['shuffle', 'slip', 'spot', 'grid'] as DawEditMode[]).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setEditMode(m)}
                className={`px-1.5 py-0.5 text-[9px] font-semibold uppercase rounded-xs cursor-pointer ${
                  editMode === m
                    ? m === 'shuffle'
                      ? 'bg-purple-600 text-white'
                      : m === 'spot'
                        ? 'bg-teal-600 text-white'
                        : 'bg-[#2563eb] text-white'
                    : 'opacity-85 hover:opacity-100 text-zinc-300'
                }`}
                style={editMode !== m ? { background: themePalette.panel2 } : undefined}
              >
                {m}
              </button>
            ))}
          </div>

          <button
            type="button"
            title="Toggle Absolute vs Relative Grid Mode (Shift+F4)"
            onClick={() => setRelativeGrid((v) => !v)}
            className={`px-1.5 py-2 rounded-sm text-[9px] font-bold cursor-pointer border ${
              relativeGrid ? 'bg-[#2563eb] text-white border-blue-400' : 'text-zinc-300'
            }`}
            style={!relativeGrid ? { background: themePalette.panel2, borderColor: themePalette.border } : undefined}
          >
            {relativeGrid ? 'Rel' : 'Abs'}
          </button>
        </div>

        {/* 2. Edit Tools Cluster with Smart Tool Bracket spanning Trimmer + Selector + Grabber */}
        <div
          className="flex flex-col px-1 py-0.5 rounded-sm border shrink-0"
          style={{ background: themePalette.bgDeep, borderColor: themePalette.border }}
        >
          <div className="flex items-end gap-0.5">
            {/* Zoomer */}
            <button
              type="button"
              title="Zoomer Tool (F5)"
              onClick={() => setActiveTool('zoomer')}
              className={`px-1.5 py-1 text-[10px] font-semibold rounded-xs cursor-pointer mt-2.5 ${
                activeTool === 'zoomer' ? 'bg-[#2563eb] text-white' : 'text-zinc-300 hover:text-white'
              }`}
              style={activeTool !== 'zoomer' ? { background: themePalette.panel2 } : undefined}
            >
              Zoom
            </button>

            {/* Smart Tool Bracket spanning Trim + Sel + Grab */}
            <div className="flex flex-col items-stretch">
              <button
                type="button"
                title="Smart Tool (Ctrl+7 — spans Trimmer, Selector & Grabber)"
                onClick={() => setActiveTool('smart')}
                className={`h-2.5 px-1 rounded-t-xs border border-b-0 flex items-center justify-center text-[8px] font-bold tracking-wider uppercase cursor-pointer ${
                  activeTool === 'smart'
                    ? 'bg-[#2563eb] text-white border-blue-400'
                    : 'bg-[#262626] text-zinc-400 border-[#444] hover:text-white'
                }`}
              >
                ┌─ Smart ─┐
              </button>
              <div className="flex items-center gap-0.5">
                {(['trimmer', 'selector', 'grabber'] as DawToolId[]).map((tid) => {
                  const lbl = tid === 'trimmer' ? 'Trim' : tid === 'selector' ? 'Sel' : 'Grab';
                  const active = activeTool === tid || activeTool === 'smart';
                  return (
                    <button
                      key={tid}
                      type="button"
                      title={`${tid} Tool`}
                      onClick={() => setActiveTool(tid)}
                      className={`px-1.5 py-1 text-[10px] font-semibold rounded-b-xs cursor-pointer ${
                        active ? 'bg-[#3a6ea5] text-white' : 'text-zinc-300 hover:text-white'
                      }`}
                      style={!active ? { background: themePalette.panel2 } : undefined}
                    >
                      {lbl}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Scrubber & Pencil */}
            {(['scrubber', 'pencil'] as DawToolId[]).map((tid) => (
              <button
                key={tid}
                type="button"
                title={tid === 'scrubber' ? 'Scrubber Tool (F9)' : 'Pencil Tool (F10)'}
                onClick={() => setActiveTool(tid)}
                className={`px-1.5 py-1 text-[10px] font-semibold rounded-xs cursor-pointer mt-2.5 ${
                  activeTool === tid ? 'bg-[#2563eb] text-white' : 'text-zinc-300 hover:text-white'
                }`}
                style={activeTool !== tid ? { background: themePalette.panel2 } : undefined}
              >
                {tid === 'scrubber' ? 'Scrub' : 'Pen'}
              </button>
            ))}
          </div>
        </div>

        {/* 3. Center-Left: #111111 Counter Well + Grid Value + Blue Grid Lines Button + Nudge Value */}
        <div
          className="px-2 py-0.5 rounded-sm border flex items-center gap-2 shrink-0 relative"
          style={{ background: '#111111', borderColor: themePalette.border }}
        >
          <div>
            <div className="text-[8px] text-cyan-400 uppercase tracking-wider leading-none">Bars | Beats</div>
            <div className="font-mono text-[13px] font-bold text-cyan-300 tabular-nums leading-tight">
              {formatBarsBeats(playheadSec, session.bpm)}
            </div>
          </div>
          <div className="h-6 w-px bg-[#333]" />
          <div>
            <div className="text-[8px] text-zinc-400 uppercase tracking-wider leading-none">Min : Sec</div>
            <div className="font-mono text-[12px] font-bold text-emerald-400 tabular-nums leading-tight">
              {formatMinSec(playheadSec)}
            </div>
          </div>
          <div className="h-6 w-px bg-[#333]" />
          <div>
            <div className="text-[8px] text-zinc-400 uppercase tracking-wider leading-none">Samples</div>
            <div className="font-mono text-[10px] font-bold text-zinc-200 tabular-nums leading-tight">
              {formatSamplesCounter(playheadSec, session.sampleRate)}
            </div>
          </div>
          <div className="h-6 w-px bg-[#333]" />
          <div className="flex items-center gap-1 text-[10px]" onClick={(e) => e.stopPropagation()}>
            <label className="text-zinc-400 text-[9px]">BPM</label>
            <input
              type="number"
              min={35}
              max={260}
              value={session.bpm}
              onChange={(e) => mutateSession((p) => ({ ...p, bpm: clamp(Number(e.target.value) || 120, 35, 260) }), false)}
              className="w-11 px-1 py-0.5 rounded-xs bg-[#1c1c1c] border border-[#444] text-zinc-100 font-mono text-[10px]"
            />
            <button
              type="button"
              onClick={() => setGridDropdownOpen((v) => !v)}
              title="Grid Value & Timebase Configuration"
              className="px-1.5 py-0.5 rounded-xs bg-[#1c1c1c] border border-[#444] text-emerald-300 font-mono text-[10px] font-bold cursor-pointer hover:border-cyan-400"
            >
              Grid: {effectiveGridConfig.unitMode === 'min_sec'
                ? effectiveGridConfig.minSecStep
                : effectiveGridConfig.unitMode === 'samples'
                  ? effectiveGridConfig.samplesStep
                  : `${effectiveGridConfig.division}${effectiveGridConfig.dotted ? 'D' : ''}${effectiveGridConfig.triplet && !effectiveGridConfig.division.endsWith('T') ? 'T' : ''}`} ▾
            </button>
            {/* Blue Show/Hide Grid Lines Toggle */}
            <button
              type="button"
              title="Show / Hide Vertical Grid Lines (Ctrl+Alt+G)"
              onClick={() => setGridLinesVisible((v) => !v)}
              className={`px-1.5 py-0.5 rounded-xs text-[10px] font-bold cursor-pointer border ${
                gridLinesVisible ? 'bg-[#2563eb] text-white border-[#60a5fa]' : 'bg-[#222] text-zinc-400 border-[#444]'
              }`}
            >
              Grid
            </button>

            {/* Nudge Value Selector + Step Buttons */}
            <div className="flex items-center border border-[#444] rounded-xs overflow-hidden bg-[#1c1c1c]">
              <button
                type="button"
                title="Nudge Backward (-)"
                onClick={() => nudgeSelectedClip(-nudgeStepSec)}
                className="px-1 py-0.5 text-[10px] font-mono hover:bg-[#3a6ea5] cursor-pointer text-zinc-300"
              >
                &lt;
              </button>
              <select
                value={nudgeUnit}
                title="Nudge Step Value"
                onChange={(e) => setNudgeUnit(e.target.value as typeof nudgeUnit)}
                className="bg-[#1c1c1c] text-sky-300 font-mono text-[9px] px-1 py-0.5 outline-none cursor-pointer"
              >
                <option value="10ms">Nudge 10ms</option>
                <option value="100ms">Nudge 100ms</option>
                <option value="1/16">Nudge 1/16</option>
                <option value="1/4">Nudge 1/4</option>
                <option value="100smp">100 smp</option>
                <option value="1000smp">1000 smp</option>
              </select>
              <button
                type="button"
                title="Nudge Forward (+)"
                onClick={() => nudgeSelectedClip(nudgeStepSec)}
                className="px-1 py-0.5 text-[10px] font-mono hover:bg-[#3a6ea5] cursor-pointer text-zinc-300"
              >
                &gt;
              </button>
            </div>
          </div>

          {gridDropdownOpen && (
            <div
              onClick={(e) => e.stopPropagation()}
              style={{ background: '#2b2b2b', borderColor: '#444444', zIndex: 10000 }}
              className="absolute right-0 top-full mt-1 w-[280px] p-2.5 rounded-sm border shadow-2xl space-y-2 text-[10px]"
            >
              <div className="flex items-center justify-between font-bold text-cyan-300">
                <span>Grid Mode &amp; Timebase</span>
                <button type="button" onClick={() => setGridDropdownOpen(false)} className="px-1.5 rounded bg-zinc-800 cursor-pointer">×</button>
              </div>
              <div className="grid grid-cols-2 gap-1">
                <button
                  type="button"
                  onClick={() => { setEditMode('grid'); setRelativeGrid(false); }}
                  className={`py-1 rounded border font-semibold cursor-pointer ${!relativeGrid && editMode === 'grid' ? 'bg-blue-600 text-white border-blue-400' : 'bg-zinc-900 border-zinc-700'}`}
                >
                  Absolute Grid
                </button>
                <button
                  type="button"
                  onClick={() => { setEditMode('grid'); setRelativeGrid(true); }}
                  className={`py-1 rounded border font-semibold cursor-pointer ${relativeGrid && editMode === 'grid' ? 'bg-blue-600 text-white border-blue-400' : 'bg-zinc-900 border-zinc-700'}`}
                >
                  Relative Grid
                </button>
              </div>
              <div className="grid grid-cols-3 gap-1">
                {([['bars_beats', 'Bars|Beats'], ['min_sec', 'Min:Sec'], ['samples', 'Samples']] as const).map(([u, lbl]) => (
                  <button
                    key={u}
                    type="button"
                    onClick={() => mutateSession((p) => ({ ...p, gridConfig: { ...effectiveGridConfig, unitMode: u } }), false)}
                    className={`py-1 rounded border cursor-pointer ${effectiveGridConfig.unitMode === u ? 'bg-emerald-600 text-white border-emerald-400' : 'bg-zinc-900 border-zinc-700'}`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
              {effectiveGridConfig.unitMode === 'bars_beats' && (
                <>
                  <div className="grid grid-cols-4 gap-1">
                    {(['1/1', '1/2', '1/4', '1/8', '1/16', '1/32', '1/64'] as DawGridDivision[]).map((d) => (
                      <button
                        key={d}
                        type="button"
                        onClick={() => {
                          setGridDivision(d);
                          mutateSession((p) => ({ ...p, gridConfig: { ...effectiveGridConfig, division: d } }), false);
                        }}
                        className={`py-0.5 rounded border font-mono cursor-pointer ${effectiveGridConfig.division === d ? 'bg-sky-600 text-white border-sky-400' : 'bg-zinc-900 border-zinc-700'}`}
                      >
                        {d}
                      </button>
                    ))}
                  </div>
                  <div className="flex gap-2 pt-0.5">
                    <label className="flex items-center gap-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={effectiveGridConfig.dotted}
                        onChange={(e) => mutateSession((p) => ({ ...p, gridConfig: { ...effectiveGridConfig, dotted: e.target.checked, triplet: e.target.checked ? false : effectiveGridConfig.triplet } }), false)}
                      />
                      <span>Dotted (D)</span>
                    </label>
                    <label className="flex items-center gap-1 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={effectiveGridConfig.triplet}
                        onChange={(e) => mutateSession((p) => ({ ...p, gridConfig: { ...effectiveGridConfig, triplet: e.target.checked, dotted: e.target.checked ? false : effectiveGridConfig.dotted } }), false)}
                      />
                      <span>Triplet (T)</span>
                    </label>
                  </div>
                </>
              )}
              {effectiveGridConfig.unitMode === 'min_sec' && (
                <div className="grid grid-cols-4 gap-1">
                  {(['10ms', '100ms', '500ms', '1s'] as DawMinSecGridStep[]).map((st) => (
                    <button
                      key={st}
                      type="button"
                      onClick={() => mutateSession((p) => ({ ...p, gridConfig: { ...effectiveGridConfig, minSecStep: st } }), false)}
                      className={`py-1 rounded border font-mono cursor-pointer ${effectiveGridConfig.minSecStep === st ? 'bg-sky-600 text-white border-sky-400' : 'bg-zinc-900 border-zinc-700'}`}
                    >
                      {st}
                    </button>
                  ))}
                </div>
              )}
              {effectiveGridConfig.unitMode === 'samples' && (
                <div className="grid grid-cols-4 gap-1">
                  {(['10smp', '100smp', '1000smp', '10000smp'] as DawSamplesGridStep[]).map((st) => (
                    <button
                      key={st}
                      type="button"
                      onClick={() => mutateSession((p) => ({ ...p, gridConfig: { ...effectiveGridConfig, samplesStep: st } }), false)}
                      className={`py-1 rounded border font-mono cursor-pointer ${effectiveGridConfig.samplesStep === st ? 'bg-sky-600 text-white border-sky-400' : 'bg-zinc-900 border-zinc-700'}`}
                    >
                      {st}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* 4. Center-Right: Pro Tools Transport Cluster + Zoom Presets */}
        <div
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setContextMenu({
              x: e.clientX,
              y: e.clientY,
              title: 'Transport Modes',
              items: [
                { label: `Loop Playback (${loopPlayback ? 'ON' : 'OFF'})`, shortcut: 'Ctrl+Shift+L', onClick: () => setLoopPlayback((v) => !v) },
                { label: `Loop Record Playlists (${loopRecord ? 'ON' : 'OFF'})`, shortcut: 'Alt+L', onClick: () => setLoopRecord((v) => !v) },
                { label: `QuickPunch (${quickPunch ? 'ON' : 'OFF'})`, shortcut: 'Ctrl+Shift+P', onClick: () => setQuickPunch((v) => !v) },
                { label: `Count-Off Pre-Roll (${countoffEnabled ? 'ON' : 'OFF'})`, shortcut: 'Num 8', onClick: () => setCountoffEnabled((v) => !v) },
                { label: `Metronome Click (${clickEnabled ? 'ON' : 'OFF'})`, shortcut: 'Num 7', onClick: () => setClickEnabled((v) => !v) },
                { label: `MIDI Merge (${midiMerge ? 'ON' : 'OFF'})`, shortcut: 'Num 9', onClick: () => setMidiMerge((v) => !v) },
              ],
            });
          }}
          className="flex items-center gap-0.5 p-1 rounded-sm border shrink-0"
          style={{ background: themePalette.bgDeep, borderColor: themePalette.border }}
        >
          <button
            type="button"
            title="Return to Zero (Enter)"
            onClick={() => dispatchDawAction('returnToZero')}
            className="px-1.5 py-1 rounded-xs text-[10px] font-bold cursor-pointer"
            style={{ background: themePalette.panel2 }}
          >
            |&lt;
          </button>
          <button
            type="button"
            title="Rewind 4s"
            onClick={() => setPlayheadSec((p) => Math.max(0, p - 4))}
            className="px-1.5 py-1 rounded-xs text-[10px] font-bold cursor-pointer"
            style={{ background: themePalette.panel2 }}
          >
            &lt;&lt;
          </button>
          <button
            type="button"
            title="Stop (Space)"
            onClick={stopPlayback}
            className="px-1.5 py-1 rounded-xs text-[10px] font-bold cursor-pointer"
            style={{ background: themePalette.panel2 }}
          >
            ■
          </button>
          <button
            type="button"
            title="Play / Pause (Space / Numpad 0)"
            onClick={togglePlay}
            className={`px-2 py-1 rounded-xs text-[10px] font-bold cursor-pointer ${
              isPlaying ? 'bg-emerald-600 text-white' : ''
            }`}
            style={!isPlaying ? { background: themePalette.panel2 } : undefined}
          >
            ▶
          </button>
          <button
            type="button"
            title="Half-Speed 0.5x Playback (Shift+Space)"
            onClick={() => setHalfSpeed((v) => !v)}
            className={`px-1 py-1 rounded-xs text-[9px] font-bold cursor-pointer ${
              halfSpeed ? 'bg-amber-600 text-white' : ''
            }`}
            style={!halfSpeed ? { background: themePalette.panel2 } : undefined}
          >
            ½x
          </button>
          <button
            type="button"
            title="Fast Forward 4s"
            onClick={() => setPlayheadSec((p) => p + 4)}
            className="px-1.5 py-1 rounded-xs text-[10px] font-bold cursor-pointer"
            style={{ background: themePalette.panel2 }}
          >
            &gt;&gt;
          </button>
          <button
            type="button"
            title="Record Capture (Audio/MIDI onto Armed Track)"
            onClick={() => void toggleMicRecord()}
            className={`px-2 py-1 rounded-xs text-[10px] font-bold cursor-pointer ${
              isRecording ? 'bg-red-600 text-white animate-pulse' : 'text-red-400'
            }`}
            style={!isRecording ? { background: themePalette.panel2 } : undefined}
          >
            ●
          </button>
          <button
            type="button"
            title="Loop Playback (Ctrl+Shift+L)"
            onClick={() => setLoopPlayback((v) => !v)}
            className={`px-1.5 py-1 rounded-xs text-[9px] font-semibold cursor-pointer ${
              loopPlayback ? 'bg-blue-600 text-white' : ''
            }`}
            style={!loopPlayback ? { background: themePalette.panel2 } : undefined}
          >
            Loop
          </button>
          <button
            type="button"
            title="Loop Record Auto-Playlists .01/.02 (Alt+L)"
            onClick={() => setLoopRecord((v) => !v)}
            className={`px-1 py-1 rounded-xs text-[9px] font-semibold cursor-pointer ${
              loopRecord ? 'bg-red-700 text-white' : ''
            }`}
            style={!loopRecord ? { background: themePalette.panel2 } : undefined}
          >
            LRec
          </button>
          <button
            type="button"
            title="Metronome Click (Num 7 / Ctrl+K)"
            onClick={() => setClickEnabled((v) => !v)}
            className={`px-1.5 py-1 rounded-xs text-[9px] font-semibold cursor-pointer ${
              clickEnabled ? 'bg-cyan-600 text-white' : ''
            }`}
            style={!clickEnabled ? { background: themePalette.panel2 } : undefined}
          >
            Click
          </button>
          <button
            type="button"
            title="1-Bar Count-Off Pre-Roll (Num 8)"
            onClick={() => setCountoffEnabled((v) => !v)}
            className={`px-1.5 py-1 rounded-xs text-[9px] font-semibold cursor-pointer ${
              isCountingOff
                ? 'bg-amber-400 text-zinc-950 animate-pulse'
                : countoffEnabled
                  ? 'bg-amber-600 text-white'
                  : ''
            }`}
            style={!countoffEnabled && !isCountingOff ? { background: themePalette.panel2 } : undefined}
          >
            {isCountingOff && countoffLabel ? countoffLabel : 'Count'}
          </button>
          <button
            type="button"
            title="MIDI Merge Mode (Num 9)"
            onClick={() => setMidiMerge((v) => !v)}
            className={`px-1 py-1 rounded-xs text-[9px] font-semibold cursor-pointer ${
              midiMerge ? 'bg-purple-600 text-white' : ''
            }`}
            style={!midiMerge ? { background: themePalette.panel2 } : undefined}
          >
            Merge
          </button>
          <button
            type="button"
            title="Drop Memory Location Marker (Ctrl+Enter)"
            onClick={() => dropMemoryLocation()}
            className="px-1.5 py-1 rounded-xs text-[9px] font-semibold cursor-pointer"
            style={{ background: themePalette.panel2 }}
          >
            +Mkr
          </button>
        </div>

        {/* Zoom Presets 1-5 */}
        <div className="flex items-center gap-0.5 p-0.5 rounded-sm border shrink-0" style={{ background: themePalette.bgDeep, borderColor: themePalette.border }}>
          {[1, 2, 3, 4, 5].map((n) => (
            <button
              key={n}
              type="button"
              title={n === 5 ? 'Zoom Preset 5 (Raw PCM Single-Sample Zoom)' : `Zoom Preset ${n}`}
              onClick={() => applyZoomPreset(n)}
              className="px-1 py-0.5 rounded-xs text-[9px] font-mono font-bold cursor-pointer hover:bg-[#3a6ea5] hover:text-white"
              style={{ background: themePalette.panel2 }}
            >
              {n}
            </button>
          ))}
          <button
            type="button"
            title="Fit Full Session (Alt+A)"
            onClick={zoomFitAll}
            className="px-1 py-0.5 rounded-xs text-[9px] font-semibold cursor-pointer"
            style={{ background: themePalette.panel2 }}
          >
            Fit
          </button>
        </div>

        {/* 5. FAR RIGHT (REQUIRED): "Lyrics & AI" button DIRECTLY TO THE LEFT of the Upright Vertical Stereo Loudness Meter Bar */}
        <div className="ml-auto flex items-center gap-2 shrink-0">
          <button
            type="button"
            data-testid="daw-lyrics-ai-btn"
            onClick={() => setDrawerOpen((v) => !v)}
            title="Toggle Lyrics Reference & Studio AI Drawer"
            className={`px-2.5 py-1.5 rounded-sm border text-[11px] font-bold cursor-pointer whitespace-nowrap ${
              drawerOpen ? 'bg-purple-600 text-white border-purple-400' : 'text-zinc-100 hover:border-purple-400'
            }`}
            style={!drawerOpen ? { background: themePalette.panel2, borderColor: themePalette.border } : undefined}
          >
            Lyrics &amp; AI
          </button>

          {/* Upright Vertical Stereo Loudness / Output Meter Bar Rectangle */}
          <div
            className="px-1.5 py-1 rounded-sm border flex items-center gap-1.5 shrink-0"
            style={{ background: '#111111', borderColor: themePalette.border }}
          >
            <div
              data-testid="daw-vertical-loudness-meter"
              title="Master Output Stereo Loudness Meter (Green/Yellow/Red)"
              className="w-4 h-8 rounded-xs bg-[#08080a] border border-[#333] p-[1px] flex items-end gap-[1px]"
            >
              {[0, 1].map((ch) => {
                const lvl = clamp(masterPeak * 100 * (ch === 1 ? 0.96 : 1), 0, 100);
                return (
                  <div key={ch} className="flex-1 h-full bg-[#16161a] flex flex-col justify-end overflow-hidden rounded-[1px]">
                    <div
                      className="w-full transition-all duration-75"
                      style={{
                        height: `${lvl}%`,
                        background: 'linear-gradient(180deg, #ef4444 0%, #eab308 24%, #22c55e 48%, #15803d 100%)',
                      }}
                    />
                  </div>
                );
              })}
            </div>
            <div className="flex flex-col justify-between h-8 text-[8px] font-mono">
              <button
                type="button"
                onClick={() => {
                  setMasterClipped(false);
                  setTrackClipped({});
                }}
                title="Master Clip Peak Hold LED — Click to Clear (Alt+C)"
                className={`px-1 py-0 rounded-xs font-bold cursor-pointer leading-tight ${
                  masterClipped ? 'bg-red-600 text-white' : 'bg-[#252525] text-zinc-400'
                }`}
              >
                CLIP
              </button>
              <button
                type="button"
                onClick={() => setSystemUsageModalOpen(true)}
                title="System Usage & XRUN Dropouts"
                className={`px-1 py-0 rounded-xs font-bold cursor-pointer leading-tight ${
                  xrunCount > 0 ? 'bg-red-700 text-white' : 'bg-[#1a1a1a] text-emerald-400'
                }`}
              >
                XR:{xrunCount}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Optional Floating Mini Transport Strip (Ctrl+1) */}
      {transportWindowOpen && (
        <div
          className="px-3 py-1 border-b flex items-center justify-between gap-2 text-[10px] shrink-0"
          style={{ background: themePalette.bgDeep, borderColor: themePalette.border }}
        >
          <div className="flex items-center gap-2 font-mono">
            <span className="font-bold text-sky-400">TRANSPORT (Ctrl+1)</span>
            <span>Pos: {formatBarsBeats(playheadSec, session.bpm)}</span>
            <span>·</span>
            <span>{formatMinSec(playheadSec)}</span>
            {selectionRange && (
              <span className="text-cyan-300">
                · Sel: {formatMinSec(selectionRange.startSec)} → {formatMinSec(selectionRange.endSec)}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void runTranscribeOnClip()}
              title="Transcribe selected audio clip with clickable timestamps, .lrc/.srt export, and Send to Lyrics"
              className="px-2 py-0.5 rounded bg-emerald-700 hover:bg-emerald-600 text-white font-semibold cursor-pointer"
            >
              Transcribe
            </button>
            <button
              type="button"
              onClick={() => setAudioSuiteModalOpen(true)}
              className="px-2 py-0.5 rounded bg-amber-700 text-white font-semibold cursor-pointer"
            >
              AudioSuite
            </button>
            <button
              type="button"
              onClick={() => setMarketplaceModalOpen(true)}
              className="px-2 py-0.5 rounded bg-indigo-700 text-white font-semibold cursor-pointer"
            >
              Presets/VST3
            </button>
            <button
              type="button"
              onClick={() => setTransportWindowOpen(false)}
              className="px-1.5 py-0.5 rounded bg-zinc-800 cursor-pointer"
            >
              Hide
            </button>
          </div>
        </div>
      )}

      {/* View & Quick Action Strip */}
      <div
        className="px-2 py-1 flex items-center justify-between gap-2 border-b overflow-x-auto shrink-0"
        style={{ background: themePalette.panel2, borderColor: themePalette.borderDark }}
      >
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => dispatchDawAction('toggleEditMix')}
            className="px-2.5 py-0.5 rounded-sm text-[11px] font-bold bg-[#2563eb] text-white cursor-pointer"
          >
            {session.viewMode === 'edit' ? 'Mix Window (Ctrl+=)' : 'Edit Window (Ctrl+=)'}
          </button>
          <button
            type="button"
            onClick={() => setTrackListOpen((v) => !v)}
            className={`px-2 py-0.5 rounded-sm border text-[10px] font-semibold cursor-pointer ${
              trackListOpen ? 'bg-[#3a6ea5] text-white border-sky-400' : ''
            }`}
            style={!trackListOpen ? { background: themePalette.panel, borderColor: themePalette.border } : undefined}
          >
            Tracks/Groups
          </button>
          <button
            type="button"
            onClick={() => setClipListOpen((v) => !v)}
            className={`px-2 py-0.5 rounded-sm border text-[10px] font-semibold cursor-pointer ${
              clipListOpen ? 'bg-[#3a6ea5] text-white border-sky-400' : ''
            }`}
            style={!clipListOpen ? { background: themePalette.panel, borderColor: themePalette.border } : undefined}
          >
            Clips
          </button>
          <button
            type="button"
            onClick={() => dispatchDawAction('toggleNarrowMix')}
            className={`px-2 py-0.5 rounded-sm border text-[10px] font-semibold cursor-pointer ${
              session.narrowMix ? 'bg-sky-600 text-white border-sky-400' : ''
            }`}
            style={!session.narrowMix ? { background: themePalette.panel, borderColor: themePalette.border } : undefined}
          >
            Narrow Mix
          </button>
          <button
            type="button"
            onClick={() => mutateSession((p) => ({ ...p, showInsertsAE: !p.showInsertsAE }), false)}
            className={`px-2 py-0.5 rounded-sm border text-[10px] font-semibold cursor-pointer ${
              session.showInsertsAE ? 'bg-emerald-700 text-white border-emerald-500' : ''
            }`}
            style={!session.showInsertsAE ? { background: themePalette.panel, borderColor: themePalette.border } : undefined}
          >
            Ins A–E
          </button>
          <button
            type="button"
            onClick={() => mutateSession((p) => ({ ...p, showInsertsFJ: !p.showInsertsFJ }), false)}
            className={`px-2 py-0.5 rounded-sm border text-[10px] font-semibold cursor-pointer ${
              session.showInsertsFJ ? 'bg-emerald-700 text-white border-emerald-500' : ''
            }`}
            style={!session.showInsertsFJ ? { background: themePalette.panel, borderColor: themePalette.border } : undefined}
          >
            Ins F–J
          </button>
          <button
            type="button"
            onClick={() => mutateSession((p) => ({ ...p, showSendsAE: !p.showSendsAE }), false)}
            className={`px-2 py-0.5 rounded-sm border text-[10px] font-semibold cursor-pointer ${
              session.showSendsAE ? 'bg-indigo-600 text-white border-indigo-400' : ''
            }`}
            style={!session.showSendsAE ? { background: themePalette.panel, borderColor: themePalette.border } : undefined}
          >
            Sends A–E
          </button>
          <button
            type="button"
            onClick={() => mutateSession((p) => ({ ...p, showSendsFJ: !p.showSendsFJ }), false)}
            className={`px-2 py-0.5 rounded-sm border text-[10px] font-semibold cursor-pointer ${
              session.showSendsFJ ? 'bg-indigo-600 text-white border-indigo-400' : ''
            }`}
            style={!session.showSendsFJ ? { background: themePalette.panel, borderColor: themePalette.border } : undefined}
          >
            Sends F–J
          </button>
          <button
            type="button"
            onClick={() => mutateSession((p) => ({ ...p, showIO: !p.showIO }), false)}
            className={`px-2 py-0.5 rounded-sm border text-[10px] font-semibold cursor-pointer ${
              session.showIO ? 'bg-zinc-600 text-white border-zinc-400' : ''
            }`}
            style={!session.showIO ? { background: themePalette.panel, borderColor: themePalette.border } : undefined}
          >
            I/O
          </button>
          <button
            type="button"
            onClick={() => mutateSession((p) => ({ ...p, theme: p.theme === 'dark' ? 'classic' : 'dark' }), false)}
            className="px-2 py-0.5 rounded-sm border text-[10px] font-semibold cursor-pointer"
            style={{ background: themePalette.panel, borderColor: themePalette.border }}
          >
            {session.theme === 'dark' ? 'Classic UI' : 'Dark UI'}
          </button>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setNewTrackModalOpen(true)}
            className="px-2 py-0.5 rounded-sm border text-[10px] font-semibold cursor-pointer hover:border-blue-400"
            style={{ background: themePalette.panel, borderColor: themePalette.border }}
          >
            + Track
          </button>
          <button
            type="button"
            onClick={() => setMidiKeyboardOpen((v) => !v)}
            title="Show/Hide MIDI Keyboard & Input Quantize Bar"
            className={`px-2 py-0.5 rounded-sm border text-[10px] font-semibold cursor-pointer ${
              midiKeyboardOpen ? 'bg-cyan-600 text-white border-cyan-400' : ''
            }`}
            style={!midiKeyboardOpen ? { background: themePalette.panel, borderColor: themePalette.border } : undefined}
          >
            MIDI Keys{midiInputs.length > 0 ? ` (${midiInputs.length})` : ''}
          </button>
          <button
            type="button"
            onClick={() => audioFileInputRef.current?.click()}
            className="px-2 py-0.5 rounded-sm border text-[10px] font-semibold cursor-pointer hover:border-blue-400"
            style={{ background: themePalette.panel, borderColor: themePalette.border }}
          >
            + Import Audio
          </button>
          {audioReferences.length > 0 && (
            <button
              type="button"
              onClick={() => {
                const ref0 = audioReferences[0];
                if (ref0) void loadBlobOrFileIntoTrack(ref0.file || ref0.url, ref0.name);
              }}
              className="px-2 py-0.5 rounded-sm border text-[10px] font-semibold cursor-pointer hover:border-cyan-400"
              style={{ background: themePalette.panel, borderColor: themePalette.border }}
            >
              Load Ref Track
            </button>
          )}
          <button
            type="button"
            onClick={() => ptxFileInputRef.current?.click()}
            className="px-2 py-0.5 rounded-sm border text-[10px] font-semibold cursor-pointer hover:border-blue-400"
            style={{ background: themePalette.panel, borderColor: themePalette.border }}
          >
            {ptxBusy ? 'Parsing...' : 'Import .ptx / .txt'}
          </button>
          <button
            type="button"
            onClick={() => setBounceModalOpen(true)}
            className="px-2 py-0.5 rounded-sm border text-[10px] font-semibold bg-amber-600 text-white border-amber-400 cursor-pointer"
          >
            Bounce WAV
          </button>
          <button
            type="button"
            onClick={() => setShortcutsModalOpen(true)}
            className="px-2 py-0.5 rounded-sm border text-[10px] font-semibold cursor-pointer"
            style={{ background: themePalette.panel, borderColor: themePalette.border }}
          >
            Shortcuts (?)
          </button>
        </div>
      </div>

      {/* Main Workspace + Optional Lyrics/AI Drawer */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* EDIT WINDOW */}
        {session.viewMode === 'edit' && (
          <div className="flex-1 flex min-h-0 overflow-hidden">
            {/* Collapsible Left Track List + Groups Sidebar */}
            {trackListOpen && (
              <aside
                className="w-[152px] shrink-0 border-r flex flex-col min-h-0 overflow-hidden"
                style={{ background: themePalette.bgDeep, borderColor: themePalette.border }}
              >
                <div
                  className="h-[24px] px-2 flex items-center justify-between border-b text-[9px] font-bold uppercase tracking-wider"
                  style={{ background: themePalette.panel2, borderColor: themePalette.border }}
                >
                  <span>Tracks ({unhiddenTracks.length}/{session.tracks.length})</span>
                  <button
                    type="button"
                    onClick={() => setTrackListOpen(false)}
                    className="text-zinc-400 hover:text-white cursor-pointer"
                    title="Collapse Track List Sidebar"
                  >
                    «
                  </button>
                </div>
                <div className="p-1 border-b" style={{ borderColor: themePalette.border }}>
                  <input
                    type="text"
                    value={trackFilter}
                    onChange={(e) => setTrackFilter(e.target.value)}
                    placeholder="Filter tracks..."
                    className="w-full px-1.5 py-0.5 rounded-xs bg-[#1c1c1c] border border-[#3a3a3a] text-[10px] outline-none"
                  />
                </div>
                <div className="flex-1 overflow-y-auto divide-y divide-[#252525]">
                  {session.tracks
                    .filter((t) => !trackFilter.trim() || t.name.toLowerCase().includes(trackFilter.trim().toLowerCase()))
                    .map((t) => {
                      const sel = selectedTrackIds.includes(t.id);
                      return (
                        <div
                          key={t.id}
                          onClick={(e) => handleTrackSelect(t.id, e)}
                          className={`px-1.5 py-1 flex items-center gap-1.5 text-[10px] cursor-pointer ${
                            sel ? 'bg-[#3a6ea5]/40 text-white font-semibold' : 'hover:bg-[#242424] text-zinc-300'
                          }`}
                        >
                          <button
                            type="button"
                            title={t.hidden ? 'Show Track in Edit/Mix' : 'Hide Track'}
                            onClick={(e) => {
                              e.stopPropagation();
                              mutateSession((p) => ({
                                ...p,
                                tracks: p.tracks.map((x) => (x.id === t.id ? { ...x, hidden: !x.hidden } : x)),
                              }), false);
                            }}
                            className={`w-3 h-3 rounded-full border shrink-0 cursor-pointer ${
                              t.hidden ? 'bg-transparent border-zinc-600' : 'border-black/40'
                            }`}
                            style={!t.hidden ? { background: t.color } : undefined}
                          />
                          <span className={`truncate flex-1 ${t.hidden ? 'opacity-45 line-through' : ''}`}>
                            {t.name}
                          </span>
                        </div>
                      );
                    })}
                </div>
                {/* Groups Subpanel */}
                <div className="border-t flex flex-col max-h-[155px]" style={{ borderColor: themePalette.border }}>
                  <div
                    className="h-[22px] px-2 flex items-center justify-between text-[9px] font-bold uppercase tracking-wider border-b"
                    style={{ background: themePalette.panel2, borderColor: themePalette.border }}
                  >
                    <span>Groups</span>
                  </div>
                  <div className="overflow-y-auto flex-1 divide-y divide-[#242424]">
                    {(session.groups || []).map((g) => (
                      <button
                        key={g.id}
                        type="button"
                        onClick={() => {
                          mutateSession((p) => ({
                            ...p,
                            groups: (p.groups || []).map((x) => (x.id === g.id ? { ...x, enabled: !x.enabled } : x)),
                          }), false);
                        }}
                        className={`w-full px-2 py-1 text-left text-[10px] flex items-center justify-between cursor-pointer ${
                          g.enabled ? 'bg-[#3a6ea5]/50 text-white font-bold' : 'text-zinc-400 hover:bg-[#222]'
                        }`}
                      >
                        <span className="truncate">{g.name}</span>
                        <span className="text-[8px] font-mono">{g.enabled ? 'ON' : 'off'}</span>
                      </button>
                    ))}
                  </div>
                  <div className="p-1 flex gap-1 border-t" style={{ borderColor: themePalette.border }}>
                    <input
                      type="text"
                      value={newGroupName}
                      onChange={(e) => setNewGroupName(e.target.value)}
                      placeholder="+ Group name"
                      className="flex-1 min-w-0 px-1 py-0.5 rounded-xs bg-[#1c1c1c] border border-[#3a3a3a] text-[9px]"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const nm = newGroupName.trim();
                        if (!nm || selectedTrackIds.length === 0) return;
                        mutateSession((p) => ({
                          ...p,
                          groups: [
                            ...(p.groups || []),
                            { id: uid('grp'), name: nm, trackIds: [...selectedTrackIds], enabled: true },
                          ],
                        }));
                        setNewGroupName('');
                      }}
                      className="px-1.5 py-0.5 rounded-xs bg-[#3a6ea5] text-white text-[9px] font-bold cursor-pointer"
                    >
                      +
                    </button>
                  </div>
                </div>
              </aside>
            )}

            {/* Left Track Controls Column */}
            <div
              className="w-[214px] shrink-0 flex flex-col border-r"
              style={{ background: themePalette.strip, borderColor: themePalette.borderDark }}
            >
              {/* Ruler corner header matching 56px 4-row Timebase Rulers */}
              <div
                className="h-[56px] px-2 py-1 flex flex-col justify-between border-b text-[9px] font-semibold"
                style={{ background: themePalette.rulerBg, borderColor: themePalette.border }}
              >
                <div className="flex items-center justify-between">
                  <span className="text-sky-300">Bars | Beats</span>
                  <span className="font-mono text-[8px] opacity-75">{unhiddenTracks.length} Tracks</span>
                </div>
                <div className="flex items-center justify-between text-zinc-400">
                  <span>Min : Sec</span>
                  <span className="text-[8px]">Shift/Ctrl Multi</span>
                </div>
                <div className="flex items-center justify-between text-emerald-400">
                  <span>Tempo ({session.bpm})</span>
                  <span className="text-[8px] font-mono">4/4</span>
                </div>
              </div>

              {/* Memory locations bar spacer */}
              <div
                className="h-5 px-2 flex items-center justify-between text-[9px] font-semibold border-b"
                style={{ background: themePalette.bgDeep, borderColor: themePalette.border }}
              >
                <span>MARKERS</span>
                <span className="opacity-70">{selectedTrackIds.length > 1 ? `${selectedTrackIds.length} Sel` : ''}</span>
              </div>

              {/* Synchronized Variable-Height Virtualized Track Rows */}
              <div
                ref={editTrackListRef}
                className="flex-1 overflow-hidden relative"
              >
                <div style={{ height: trackMetrics.totalHeight, transform: `translateY(-${scrollTopPx}px)` }}>
                  <div style={{ height: trackMetrics.topSpacerPx }} />
                  {visibleEditTracks.map((trk, vIdx) => {
                    const rowH = trackMetrics.heights[trackMetrics.startIdx + vIdx] || DAW_DEFAULT_TRACK_HEIGHT;
                    const baseH = trk.heightPx || DAW_DEFAULT_TRACK_HEIGHT;
                    const selected = selectedTrackIds.includes(trk.id);
                    const flow = computeTrackSignalFlow(trk);
                    const isMidiType = trk.type === 'midi' || trk.type === 'instrument';
                    const midiPulse = Boolean(midiActivity[trk.id] && Date.now() - midiActivity[trk.id] < 240);
                    const hasPlaylists = (trk.playlists?.length || 0) > 1;
                    return (
                      <div
                        key={trk.id}
                        onClick={(e) => handleTrackSelect(trk.id, e)}
                        onContextMenu={(e) => openTrackContextMenu(trk, e)}
                        style={{
                          height: rowH,
                          background: selected ? themePalette.panel2 : themePalette.strip,
                          borderBottomColor: themePalette.border,
                          borderLeftColor: trk.color,
                          borderLeftWidth: 6,
                          borderLeftStyle: 'solid',
                          boxShadow: selected ? 'inset 0 0 0 1px rgba(96,165,250,0.8)' : undefined,
                        }}
                        className="border-b flex flex-col cursor-pointer relative overflow-visible"
                      >
                        <div style={{ height: baseH }} className="px-1.5 py-0.5 flex flex-col justify-between shrink-0 relative">
                          <div className="flex items-center justify-between gap-1">
                            <span
                              className="font-semibold text-[11px] truncate flex-1"
                              title={`${trk.name} (Right-Click = Menu, Double-Click Color = Palette)`}
                            >
                              {trk.name}
                            </span>
                            {/* Track Playlist Dropdown Chevron */}
                            <button
                              type="button"
                              title="Track Playlists (New / Duplicate / Switch)"
                              onClick={(e) => {
                                e.stopPropagation();
                                setPlaylistMenuTrackId((prev) => (prev === trk.id ? null : trk.id));
                              }}
                              className="px-1 rounded-xs bg-[#1c1c1c] border border-[#444] text-[9px] text-zinc-300 hover:text-white hover:border-sky-400 cursor-pointer shrink-0"
                            >
                              ▾
                            </button>
                            <button
                              type="button"
                              title={
                                selectedTrackIds.length > 1 && selected
                                  ? `Change Color for ALL ${selectedTrackIds.length} Highlighted Tracks`
                                  : 'Click or Double-Click to Change Track Color'
                              }
                              onClick={(e) => {
                                e.stopPropagation();
                                if (!selected) setSelectedTrackIds([trk.id]);
                                setColorTargetMode('tracks');
                                setColorPaletteTrackId(trk.id);
                              }}
                              onDoubleClick={(e) => {
                                e.stopPropagation();
                                setColorTargetMode('tracks');
                                setColorPaletteTrackId(trk.id);
                              }}
                              className="w-3.5 h-3.5 rounded-xs border border-black/50 shrink-0 cursor-pointer hover:scale-110"
                              style={{ background: trk.color }}
                            />
                            <span
                              className={`px-1 rounded text-[8px] font-mono font-bold ${
                                isMidiType
                                  ? 'bg-purple-700 text-white'
                                  : flow.isMonoToStereo
                                    ? 'bg-cyan-600 text-white'
                                    : flow.effectiveFormat === 'stereo'
                                      ? 'bg-zinc-700 text-zinc-200'
                                      : 'bg-zinc-800 text-zinc-400'
                              }`}
                            >
                              {isMidiType ? (trk.type === 'instrument' ? 'INST' : 'MIDI') : flow.isMonoToStereo ? 'M→St' : flow.effectiveFormat === 'stereo' ? 'ST' : 'MN'}
                            </span>
                          </div>

                          {/* Track Playlist Dropdown Popover */}
                          {playlistMenuTrackId === trk.id && (
                            <div
                              onClick={(e) => e.stopPropagation()}
                              className="absolute left-1 top-5 w-48 py-1 rounded-sm border shadow-2xl text-[10px]"
                              style={{ background: '#2b2b2b', borderColor: '#444444', zIndex: 9500 }}
                            >
                              <button
                                type="button"
                                onClick={() => { setPlaylistMenuTrackId(null); createPlaylistOnTrack(trk.id, false); }}
                                className="w-full px-2.5 py-1 text-left hover:bg-[#3a6ea5] hover:text-white cursor-pointer"
                              >
                                New Playlist...
                              </button>
                              <button
                                type="button"
                                onClick={() => { setPlaylistMenuTrackId(null); createPlaylistOnTrack(trk.id, true); }}
                                className="w-full px-2.5 py-1 text-left hover:bg-[#3a6ea5] hover:text-white cursor-pointer border-b border-[#444]"
                              >
                                Duplicate Playlist...
                              </button>
                              {(trk.playlists || [{ id: 'main', name: `${trk.name}.01`, clips: trk.clips }]).map((pl) => (
                                <button
                                  key={pl.id}
                                  type="button"
                                  onClick={() => { setPlaylistMenuTrackId(null); switchTrackPlaylist(trk.id, pl.id); }}
                                  className={`w-full px-2.5 py-1 text-left flex items-center justify-between hover:bg-[#3a6ea5] hover:text-white cursor-pointer ${
                                    trk.activePlaylistId === pl.id ? 'text-cyan-300 font-bold' : ''
                                  }`}
                                >
                                  <span className="truncate">{pl.name}</span>
                                  <span className="font-mono text-[9px] opacity-75">{pl.clips.length}</span>
                                </button>
                              ))}
                            </div>
                          )}

                          {baseH >= 38 && (
                            <div className="flex items-center gap-1">
                              {(trk.type === 'audio' || isMidiType) && (
                                <>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleToggleRecordArm(trk.id, e);
                                    }}
                                    className={`px-1.5 py-0.5 rounded-xs text-[9px] font-bold cursor-pointer border border-black/30 ${
                                      trk.recordArm ? 'bg-red-600 text-white' : 'bg-[#1f1f1f] text-zinc-300'
                                    }`}
                                  >
                                    R
                                  </button>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleToggleInputMonitor(trk.id, e);
                                    }}
                                    className={`px-1.5 py-0.5 rounded-xs text-[9px] font-bold cursor-pointer border border-black/30 ${
                                      trk.inputMonitor ? 'bg-emerald-600 text-white' : 'bg-[#1f1f1f] text-zinc-300'
                                    }`}
                                  >
                                    I
                                  </button>
                                </>
                              )}
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleToggleSolo(trk.id, e);
                                }}
                                className={`px-1.5 py-0.5 rounded-xs text-[9px] font-bold cursor-pointer border border-black/30 ${
                                  trk.solo ? 'bg-amber-400 text-zinc-950' : 'bg-[#1f1f1f] text-zinc-300'
                                }`}
                              >
                                S
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleToggleMute(trk.id, e);
                                }}
                                className={`px-1.5 py-0.5 rounded-xs text-[9px] font-bold cursor-pointer border border-black/30 ${
                                  trk.muted ? 'bg-orange-500 text-white' : 'bg-[#1f1f1f] text-zinc-300'
                                }`}
                              >
                                M
                              </button>
                              {/* Track View Selector: Waveform / Playlists / Volume / Notes */}
                              <select
                                value={trk.trackView || 'waveform'}
                                title="Track View Selector"
                                onClick={(e) => e.stopPropagation()}
                                onChange={(e) => {
                                  const nextView = e.target.value as DawTrack['trackView'];
                                  mutateSession((p) => ({
                                    ...p,
                                    tracks: p.tracks.map((x) => (x.id === trk.id ? { ...x, trackView: nextView } : x)),
                                  }), false);
                                }}
                                className="px-1 py-0.5 rounded-xs bg-[#1c1c1c] border border-[#444] text-[8px] text-zinc-200 cursor-pointer max-w-[62px]"
                              >
                                <option value="waveform">Wave</option>
                                <option value="playlists">Play{hasPlaylists ? ` (${trk.playlists!.length})` : ''}</option>
                                <option value="volume">Vol</option>
                                <option value="notes">Notes</option>
                              </select>
                              {isMidiType && (
                                <span
                                  className={`w-2 h-2 rounded-full ${midiPulse ? 'bg-emerald-400' : 'bg-zinc-700'}`}
                                  title="MIDI Activity Indicator"
                                />
                              )}
                              <span className="ml-auto font-mono text-[9px] opacity-80">
                                {trk.volumeDb <= -59 ? '-inf' : `${trk.volumeDb.toFixed(1)}`}
                              </span>
                            </div>
                          )}

                          {baseH >= 64 && (
                            <div className="flex items-center justify-between gap-1 text-[9px] font-mono opacity-85 pb-0.5">
                              {isMidiType ? (
                                <select
                                  value={trk.instrumentPreset}
                                  onClick={(e) => e.stopPropagation()}
                                  onChange={(e) =>
                                    mutateSession((p) => ({
                                      ...p,
                                      tracks: p.tracks.map((x) =>
                                        x.id === trk.id ? { ...x, instrumentPreset: e.target.value as DawMidiInstrumentPreset } : x
                                      ),
                                    }))
                                  }
                                  className="flex-1 min-w-0 px-1 py-0 rounded bg-zinc-900 border border-zinc-700 text-zinc-100 text-[9px]"
                                >
                                  {DAW_INSTRUMENT_PRESETS.map((pr) => (
                                    <option key={pr.id} value={pr.id}>{pr.name}</option>
                                  ))}
                                </select>
                              ) : (
                                <span className="truncate">
                                  Out: {trk.outputBusId === 'master' ? 'Main Out' : session.buses.find((b) => b.id === trk.outputBusId)?.name || trk.outputBusId}
                                </span>
                              )}
                              <select
                                value=""
                                title="Set Track Height Preset or Fit to Window"
                                onClick={(e) => e.stopPropagation()}
                                onChange={(e) => {
                                  const hVal = Number(e.target.value);
                                  if (!hVal) return;
                                  if (hVal === -1) {
                                    dispatchDawAction('fitTracksToWindow');
                                    return;
                                  }
                                  const isAlt = Boolean((e.nativeEvent as unknown as { altKey?: boolean })?.altKey);
                                  const targets = isAlt ? new Set(session.tracks.map((x) => x.id)) : new Set([trk.id]);
                                  mutateSession((p) => ({
                                    ...p,
                                    tracks: p.tracks.map((x) => (targets.has(x.id) ? { ...x, heightPx: hVal } : x)),
                                  }));
                                }}
                                className="w-9 px-0.5 rounded bg-zinc-900 border border-zinc-700 text-[8px] cursor-pointer"
                              >
                                <option value="">{baseH}</option>
                                {DAW_TRACK_HEIGHT_PRESETS.map((hp) => (
                                  <option key={hp.label} value={hp.heightPx}>{hp.label}{hp.heightPx > 0 ? ` (${hp.heightPx})` : ''}</option>
                                ))}
                              </select>
                            </div>
                          )}
                        </div>

                        {/* Secondary Playlist Headers when Track View = Playlists */}
                        {trk.trackView === 'playlists' && hasPlaylists && (
                          <div className="flex-1 flex flex-col border-t" style={{ borderColor: themePalette.border }}>
                            {trk.playlists!.slice(1).map((pl) => {
                              const pKey = `${trk.id}:${pl.id}`;
                              const isPlSolo = soloedPlaylistKey === pKey;
                              return (
                                <div
                                  key={pl.id}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    switchTrackPlaylist(trk.id, pl.id);
                                  }}
                                  style={{ height: 44, borderColor: themePalette.border }}
                                  className="px-1.5 border-b flex items-center justify-between gap-1 text-[9px] bg-black/25 hover:bg-black/40"
                                >
                                  <span className={`truncate ${trk.activePlaylistId === pl.id ? 'text-cyan-300 font-bold' : 'opacity-80'}`}>
                                    {pl.name} ({pl.clips.length})
                                  </span>
                                  <div className="flex items-center gap-0.5 shrink-0">
                                    <button
                                      type="button"
                                      title="Audition / Solo this Playlist"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setSoloedPlaylistKey((prev) => (prev === pKey ? null : pKey));
                                      }}
                                      className={`px-1 rounded text-[8px] font-bold cursor-pointer ${isPlSolo ? 'bg-amber-400 text-black' : 'bg-zinc-800 text-zinc-300'}`}
                                    >
                                      S
                                    </button>
                                    <button
                                      type="button"
                                      title="Promote Selection Range to Main Playlist (with 3ms crossfades)"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        promotePlaylistLaneToMain(trk.id, pl.id);
                                      }}
                                      className="px-1 rounded bg-sky-600 hover:bg-sky-500 text-white text-[8px] font-bold cursor-pointer"
                                    >
                                      ▲
                                    </button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}

                        {/* Bottom-edge Drag Resize Handle (Alt+Drag = all tracks, Alt+Shift+Drag = selected tracks) */}
                        <div
                          onMouseDown={(e) => {
                            e.stopPropagation();
                            e.preventDefault();
                            trackResizeDragRef.current = {
                              trackId: trk.id,
                              startY: e.clientY,
                              origHeight: baseH,
                              altKey: e.altKey,
                              shiftKey: e.shiftKey,
                            };
                          }}
                          title="Drag bottom edge to resize track height (Alt+Drag = all tracks, Alt+Shift+Drag = selected tracks)"
                          className="absolute left-0 right-0 bottom-0 h-1.5 cursor-ns-resize hover:bg-sky-400/70 z-10"
                        />
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Edit Window Inserts A-E, Inserts F-J, Sends A-E, Sends F-J Columns (All shown by default!) */}
            {(session.showInsertsAE || session.showInsertsFJ || session.showSendsAE || session.showSendsFJ) && (
              <div
                className="shrink-0 flex border-r"
                style={{ background: themePalette.bgDeep, borderColor: themePalette.borderDark }}
              >
                {session.showInsertsAE && (
                  <div className="w-[96px] flex flex-col border-r" style={{ borderColor: themePalette.border }}>
                    <div
                      className="h-[56px] px-1.5 flex items-center justify-center border-b text-[9px] font-bold tracking-wide"
                      style={{ background: themePalette.rulerBg, borderColor: themePalette.border }}
                    >
                      INSERTS A–E
                    </div>
                    <div className="h-5 border-b" style={{ background: themePalette.bgDeep, borderColor: themePalette.border }} />
                    <div className="flex-1 overflow-hidden relative">
                      <div style={{ height: trackMetrics.totalHeight, transform: `translateY(-${scrollTopPx}px)` }}>
                        <div style={{ height: trackMetrics.topSpacerPx }} />
                        {visibleEditTracks.map((trk, vIdx) => {
                          const rowH = trackMetrics.heights[trackMetrics.startIdx + vIdx] || DAW_DEFAULT_TRACK_HEIGHT;
                          return (
                            <div
                              key={trk.id}
                              style={{ height: rowH, borderColor: themePalette.border }}
                              className="p-0.5 border-b overflow-y-auto space-y-0.5 relative"
                            >
                              {trk.inserts.slice(0, 5).map((ins) => (
                                <InsertSlotRow
                                  key={ins.slotLabel}
                                  slot={ins}
                                  themePalette={themePalette}
                                  onClick={() => setPluginModalTarget({ trackId: trk.id, slotIndex: ins.slotIndex })}
                                  onContextMenu={(e) => openInsertContextMenu(trk.id, ins, e)}
                                  onBypass={(e) => {
                                    e.stopPropagation();
                                    mutateSession((p) => ({
                                      ...p,
                                      tracks: p.tracks.map((x) =>
                                        x.id !== trk.id
                                          ? x
                                          : {
                                              ...x,
                                              inserts: x.inserts.map((s) =>
                                                s.slotIndex === ins.slotIndex ? { ...s, bypassed: !s.bypassed } : s
                                              ),
                                            }
                                      ),
                                    }));
                                  }}
                                />
                              ))}
                              <div
                                onMouseDown={(e) => {
                                  e.stopPropagation();
                                  e.preventDefault();
                                  trackResizeDragRef.current = {
                                    trackId: trk.id,
                                    startY: e.clientY,
                                    origHeight: trk.heightPx || DAW_DEFAULT_TRACK_HEIGHT,
                                    altKey: e.altKey,
                                    shiftKey: e.shiftKey,
                                  };
                                }}
                                className="absolute left-0 right-0 bottom-0 h-1 cursor-ns-resize hover:bg-sky-400/70"
                              />
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}

                {session.showInsertsFJ && (
                  <div className="w-[96px] flex flex-col border-r" style={{ borderColor: themePalette.border }}>
                    <div
                      className="h-[56px] px-1.5 flex items-center justify-center border-b text-[9px] font-bold tracking-wide"
                      style={{ background: themePalette.rulerBg, borderColor: themePalette.border }}
                    >
                      INSERTS F–J
                    </div>
                    <div className="h-5 border-b" style={{ background: themePalette.bgDeep, borderColor: themePalette.border }} />
                    <div className="flex-1 overflow-hidden relative">
                      <div style={{ height: trackMetrics.totalHeight, transform: `translateY(-${scrollTopPx}px)` }}>
                        <div style={{ height: trackMetrics.topSpacerPx }} />
                        {visibleEditTracks.map((trk, vIdx) => {
                          const rowH = trackMetrics.heights[trackMetrics.startIdx + vIdx] || DAW_DEFAULT_TRACK_HEIGHT;
                          return (
                            <div
                              key={trk.id}
                              style={{ height: rowH, borderColor: themePalette.border }}
                              className="p-0.5 border-b overflow-y-auto space-y-0.5 relative"
                            >
                              {trk.inserts.slice(5, 10).map((ins) => (
                                <InsertSlotRow
                                  key={ins.slotLabel}
                                  slot={ins}
                                  themePalette={themePalette}
                                  onClick={() => setPluginModalTarget({ trackId: trk.id, slotIndex: ins.slotIndex })}
                                  onContextMenu={(e) => openInsertContextMenu(trk.id, ins, e)}
                                  onBypass={(e) => {
                                    e.stopPropagation();
                                    mutateSession((p) => ({
                                      ...p,
                                      tracks: p.tracks.map((x) =>
                                        x.id !== trk.id
                                          ? x
                                          : {
                                              ...x,
                                              inserts: x.inserts.map((s) =>
                                                s.slotIndex === ins.slotIndex ? { ...s, bypassed: !s.bypassed } : s
                                              ),
                                            }
                                      ),
                                    }));
                                  }}
                                />
                              ))}
                              <div
                                onMouseDown={(e) => {
                                  e.stopPropagation();
                                  e.preventDefault();
                                  trackResizeDragRef.current = {
                                    trackId: trk.id,
                                    startY: e.clientY,
                                    origHeight: trk.heightPx || DAW_DEFAULT_TRACK_HEIGHT,
                                    altKey: e.altKey,
                                    shiftKey: e.shiftKey,
                                  };
                                }}
                                className="absolute left-0 right-0 bottom-0 h-1 cursor-ns-resize hover:bg-sky-400/70"
                              />
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}

                {session.showSendsAE && (
                  <div className="w-[96px] flex flex-col border-r" style={{ borderColor: themePalette.border }}>
                    <div
                      className="h-[56px] px-1.5 flex items-center justify-center border-b text-[9px] font-bold tracking-wide"
                      style={{ background: themePalette.rulerBg, borderColor: themePalette.border }}
                    >
                      SENDS A–E
                    </div>
                    <div className="h-5 border-b" style={{ background: themePalette.bgDeep, borderColor: themePalette.border }} />
                    <div className="flex-1 overflow-hidden relative">
                      <div style={{ height: trackMetrics.totalHeight, transform: `translateY(-${scrollTopPx}px)` }}>
                        <div style={{ height: trackMetrics.topSpacerPx }} />
                        {visibleEditTracks.map((trk, vIdx) => {
                          const rowH = trackMetrics.heights[trackMetrics.startIdx + vIdx] || DAW_DEFAULT_TRACK_HEIGHT;
                          return (
                            <div
                              key={trk.id}
                              style={{ height: rowH, borderColor: themePalette.border }}
                              className="p-0.5 border-b overflow-y-auto space-y-0.5 relative"
                            >
                              {trk.type !== 'master' ? (
                                trk.sends.slice(0, 5).map((send) => (
                                  <select
                                    key={send.slotLabel}
                                    value={send.busId || ''}
                                    onContextMenu={(e) => openSendContextMenu(trk.id, send, e)}
                                    onChange={(e) => {
                                      const nextBus = e.target.value || null;
                                      if (nextBus && wouldCreateBusCycle(session.tracks, trk.id, nextBus, true)) {
                                        setStatusBanner(`Blocked Bus Cycle into "${nextBus}".`);
                                        return;
                                      }
                                      mutateSession((p) => ({
                                        ...p,
                                        tracks: p.tracks.map((x) =>
                                          x.id !== trk.id
                                            ? x
                                            : {
                                                ...x,
                                                sends: x.sends.map((ss) =>
                                                  ss.slotIndex === send.slotIndex ? { ...ss, busId: nextBus } : ss
                                                ),
                                              }
                                        ),
                                      }));
                                    }}
                                    className="w-full px-1 py-0 rounded-sm text-[8px] border"
                                    style={{ background: send.busId ? (send.muted ? '#4338ca' : '#312e81') : themePalette.slotBg, borderColor: themePalette.border }}
                                  >
                                    <option value="">{send.slotLabel}: —</option>
                                    {session.buses.map((b) => (
                                      <option key={b.id} value={b.id}>{send.slotLabel}: {b.name}{send.preFader ? ' (P)' : ''}</option>
                                    ))}
                                  </select>
                                ))
                              ) : (
                                <div className="text-[8px] opacity-40 px-1">—</div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}

                {session.showSendsFJ && (
                  <div className="w-[96px] flex flex-col border-r" style={{ borderColor: themePalette.border }}>
                    <div
                      className="h-[56px] px-1.5 flex items-center justify-center border-b text-[9px] font-bold tracking-wide"
                      style={{ background: themePalette.rulerBg, borderColor: themePalette.border }}
                    >
                      SENDS F–J
                    </div>
                    <div className="h-5 border-b" style={{ background: themePalette.bgDeep, borderColor: themePalette.border }} />
                    <div className="flex-1 overflow-hidden relative">
                      <div style={{ height: trackMetrics.totalHeight, transform: `translateY(-${scrollTopPx}px)` }}>
                        <div style={{ height: trackMetrics.topSpacerPx }} />
                        {visibleEditTracks.map((trk, vIdx) => {
                          const rowH = trackMetrics.heights[trackMetrics.startIdx + vIdx] || DAW_DEFAULT_TRACK_HEIGHT;
                          return (
                            <div
                              key={trk.id}
                              style={{ height: rowH, borderColor: themePalette.border }}
                              className="p-0.5 border-b overflow-y-auto space-y-0.5 relative"
                            >
                              {trk.type !== 'master' ? (
                                trk.sends.slice(5, 10).map((send) => (
                                  <select
                                    key={send.slotLabel}
                                    value={send.busId || ''}
                                    onContextMenu={(e) => openSendContextMenu(trk.id, send, e)}
                                    onChange={(e) => {
                                      const nextBus = e.target.value || null;
                                      if (nextBus && wouldCreateBusCycle(session.tracks, trk.id, nextBus, true)) {
                                        setStatusBanner(`Blocked Bus Cycle into "${nextBus}".`);
                                        return;
                                      }
                                      mutateSession((p) => ({
                                        ...p,
                                        tracks: p.tracks.map((x) =>
                                          x.id !== trk.id
                                            ? x
                                            : {
                                                ...x,
                                                sends: x.sends.map((ss) =>
                                                  ss.slotIndex === send.slotIndex ? { ...ss, busId: nextBus } : ss
                                                ),
                                              }
                                        ),
                                      }));
                                    }}
                                    className="w-full px-1 py-0 rounded-sm text-[8px] border"
                                    style={{ background: send.busId ? (send.muted ? '#4338ca' : '#312e81') : themePalette.slotBg, borderColor: themePalette.border }}
                                  >
                                    <option value="">{send.slotLabel}: —</option>
                                    {session.buses.map((b) => (
                                      <option key={b.id} value={b.id}>{send.slotLabel}: {b.name}{send.preFader ? ' (P)' : ''}</option>
                                    ))}
                                  </select>
                                ))
                              ) : (
                                <div className="text-[8px] opacity-40 px-1">—</div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Right Edit Timeline (4-Row Timebase Ruler + Markers + Full-Height Grid + Virtualized Track Lanes) */}
            <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden relative">
              {/* Top 56px Ruler Canvas + Locked Blue Upside-Down Triangle Playhead */}
              <div
                className="h-[56px] border-b shrink-0 cursor-pointer relative overflow-hidden"
                style={{ borderColor: themePalette.border }}
                onClick={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const x = e.clientX - rect.left + scrollLeftPx;
                  const targetSec = snapSec(Math.max(0, x / pixelsPerSec));
                  setPlayheadSec(targetSec);
                  if (isPlayingRef.current) void startPlayback(targetSec);
                }}
              >
                <canvas ref={rulerCanvasRef} className="w-full h-full block" />
                {/* Blue Upside-Down Triangle Playhead locked 1:1 with the Blue Vertical Line below */}
                <div
                  className="absolute top-0 bottom-0 pointer-events-none z-20"
                  style={{ left: playheadSec * pixelsPerSec - scrollLeftPx }}
                >
                  <svg
                    width="12"
                    height="12"
                    viewBox="0 0 12 12"
                    className="-translate-x-1/2 block"
                  >
                    <polygon points="0,0 12,0 6,11" fill="#38bdf8" stroke="#0284c7" strokeWidth="0.75" />
                  </svg>
                  <div className="w-[1.5px] -translate-x-1/2 bg-sky-400 h-full mx-auto" />
                </div>
              </div>

              {/* Memory Locations Bar */}
              <div
                className="h-5 border-b shrink-0 relative overflow-hidden"
                style={{ background: themePalette.bgDeep, borderColor: themePalette.border }}
              >
                {session.memoryLocations.map((m) => {
                  const x = m.timeSec * pixelsPerSec - scrollLeftPx;
                  if (x < -80 || x > editViewportWidth + 80) return null;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => {
                        setPlayheadSec(m.timeSec);
                        if (isPlayingRef.current) void startPlayback(m.timeSec);
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setContextMenu({
                          x: e.clientX,
                          y: e.clientY,
                          title: `Marker #${m.number}: ${m.name}`,
                          items: [
                            {
                              label: 'Jump Playhead Here',
                              onClick: () => setPlayheadSec(m.timeSec),
                            },
                            {
                              label: 'Marker Color Palette...',
                              onClick: () => {
                                setColorTargetMode('markers');
                                setColorPaletteTrackId(primaryTrackId || sessionRef.current.tracks[0]?.id || 'mkr');
                              },
                            },
                            {
                              label: 'Delete Marker',
                              danger: true,
                              onClick: () =>
                                mutateSession((p) => ({
                                  ...p,
                                  memoryLocations: p.memoryLocations.filter((x) => x.id !== m.id),
                                })),
                            },
                          ],
                        });
                      }}
                      style={{ left: x, background: m.color || '#f59e0b' }}
                      className="absolute top-0.5 px-1.5 py-0 rounded-sm text-zinc-950 font-mono text-[9px] font-bold cursor-pointer whitespace-nowrap z-10"
                    >
                      ◆ {m.number}:{m.name}
                    </button>
                  );
                })}
                {/* Playhead continuity through Memory Locations bar */}
                <div
                  className="absolute top-0 bottom-0 w-[1.5px] bg-sky-400 pointer-events-none z-20 -translate-x-1/2"
                  style={{ left: playheadSec * pixelsPerSec - scrollLeftPx }}
                />
              </div>

              {/* Virtualized Scrollable Timeline Lanes */}
              <div
                ref={timelineContainerRef}
                onScroll={(e) => {
                  setScrollLeftPx(e.currentTarget.scrollLeft);
                  setScrollTopPx(e.currentTarget.scrollTop);
                }}
                onWheel={handleTimelineWheel}
                onDoubleClick={(e) => {
                  if (e.target === e.currentTarget) setNewTrackModalOpen(true);
                }}
                className="flex-1 overflow-auto relative"
                style={{ background: themePalette.waveBg }}
              >
                {/* Full-Height Pro Tools 2021 Grid Overlay */}
                <div
                  className="sticky top-0 left-0 w-0 h-0 pointer-events-none z-0"
                >
                  <canvas
                    ref={editGridCanvasRef}
                    style={{ width: editViewportWidth, height: editViewportHeight, display: 'block' }}
                  />
                </div>

                <div
                  style={{
                    width: totalTimelineWidth,
                    height: Math.max(editViewportHeight, trackMetrics.totalHeight + 90),
                    position: 'relative',
                  }}
                  onClick={(e) => {
                    if (e.target !== e.currentTarget) return;
                    const rect = e.currentTarget.getBoundingClientRect();
                    const x = e.clientX - rect.left;
                    const sec = snapSec(Math.max(0, x / pixelsPerSec));
                    if (activeTool === 'zoomer') {
                      setPixelsPerSec((v) => clamp(e.altKey ? v / 1.8 : v * 1.8, 8, 480000));
                    } else {
                      setPlayheadSec(sec);
                    }
                  }}
                >
                  {/* Virtualized Top Spacer */}
                  <div style={{ height: trackMetrics.topSpacerPx }} />

                  {visibleEditTracks.map((trk, vIdx) => {
                    const rowH = trackMetrics.heights[trackMetrics.startIdx + vIdx] || DAW_DEFAULT_TRACK_HEIGHT;
                    return (
                      <DawTrackTimelineLane
                        key={trk.id}
                        track={trk}
                        rowHeight={rowH}
                        timelineWidth={totalTimelineWidth}
                        pixelsPerSec={pixelsPerSec}
                        verticalZoom={verticalZoom}
                        scrollLeftPx={scrollLeftPx}
                        viewportWidth={editViewportWidth}
                        buffersMap={buffersRef.current}
                        bufferRevision={bufferRevision}
                        selectedClipId={selectedClipId}
                        activeTool={activeTool}
                        themePalette={themePalette}
                        onSelectTrack={(ev) => handleTrackSelect(trk.id, ev)}
                        onTimelineClick={(sec, altKey) => {
                          if (activeTool === 'zoomer') {
                            setPixelsPerSec((v) => clamp(altKey ? v / 1.8 : v * 1.8, 8, 480000));
                          } else {
                            setPlayheadSec(snapSec(sec));
                          }
                        }}
                        onLaneMouseDown={(sec, e) => {
                          if (activeTool === 'selector' && e.button === 0) {
                            setSelectedTrackIds([trk.id]);
                            const snapped = snapSec(sec);
                            setSelectionRange({ startSec: snapped, endSec: snapped, trackIds: [trk.id] });
                            clipDragRef.current = {
                              mode: 'selector',
                              trackId: trk.id,
                              clipId: '',
                              startX: e.clientX,
                              startY: e.clientY,
                              anchorSec: snapped,
                              origStartSec: snapped,
                              origOffsetSec: 0,
                              origDurationSec: 0,
                              origSourceDurSec: 0,
                              origFadeInSec: 0,
                              origFadeOutSec: 0,
                            };
                          }
                        }}
                        onLaneContextMenu={(sec, e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setContextMenu({
                            x: e.clientX,
                            y: e.clientY,
                            title: `${trk.name} @ ${formatMinSec(sec)}`,
                            items: [
                              {
                                label: 'Move Playhead Here',
                                onClick: () => setPlayheadSec(snapSec(sec)),
                              },
                              {
                                label: 'Paste Clip Here',
                                disabled: !clipboardClip,
                                onClick: () => {
                                  if (!clipboardClip) return;
                                  const pasted: DawClip = { ...clipboardClip, id: uid('clip'), startSec: snapSec(sec) };
                                  mutateSession((p) => ({
                                    ...p,
                                    tracks: p.tracks.map((t) => (t.id === trk.id ? { ...t, clips: [...t.clips, pasted] } : t)),
                                  }));
                                },
                              },
                              {
                                label: 'Drop Memory Location Here',
                                onClick: () => {
                                  setPlayheadSec(snapSec(sec));
                                  window.setTimeout(() => dropMemoryLocation(), 0);
                                },
                              },
                              {
                                label: 'New Track Playlist',
                                onClick: () => createPlaylistOnTrack(trk.id, false),
                              },
                              {
                                label: 'Import Audio File...',
                                onClick: () => audioFileInputRef.current?.click(),
                              },
                              {
                                label: 'Import MIDI (.mid)...',
                                onClick: () => midiFileInputRef.current?.click(),
                              },
                            ],
                          });
                        }}
                        onClipDoubleClick={(clip) => {
                          if (clip.kind === 'midi' || trk.type === 'midi' || trk.type === 'instrument') {
                            setMidiEditorTarget({ trackId: trk.id, clipId: clip.id });
                          }
                        }}
                        onClipContextMenu={(clip, e) => openClipContextMenu(trk, clip, e)}
                        onClipMouseDown={(clip, mode, neighborId, e) => {
                          e.stopPropagation();
                          setSelectedTrackIds([trk.id]);
                          selectionAnchorRef.current = trk.id;
                          setSelectedClipId(clip.id);
                          pushUndoSnapshot(sessionRef.current);
                          const rect = e.currentTarget.getBoundingClientRect();
                          const clickLocalSec = clip.startSec + ((e.clientX - rect.left) / Math.max(1, rect.width)) * clip.durationSec;
                          const neighbor = neighborId ? trk.clips.find((x) => x.id === neighborId) : undefined;
                          clipDragRef.current = {
                            mode,
                            trackId: trk.id,
                            clipId: clip.id,
                            neighborClipId: neighborId,
                            startX: e.clientX,
                            startY: e.clientY,
                            anchorSec: snapSec(Math.max(0, clickLocalSec)),
                            origStartSec: clip.startSec,
                            origOffsetSec: clip.offsetSec,
                            origDurationSec: clip.durationSec,
                            origSourceDurSec: clip.sourceDurationSec,
                            origFadeInSec: clip.fadeInSec || 0,
                            origFadeOutSec: clip.fadeOutSec || 0,
                            origNeighborFadeSec: mode === 'crossfade-left' ? neighbor?.fadeOutSec : neighbor?.fadeInSec,
                          };
                          if (mode === 'selector') {
                            const s0 = snapSec(Math.max(0, clickLocalSec));
                            setSelectionRange({ startSec: s0, endSec: s0, trackIds: [trk.id] });
                          }
                        }}
                        onSwitchPlaylist={(plId) => switchTrackPlaylist(trk.id, plId)}
                        onResizeHandleMouseDown={(e) => {
                          e.stopPropagation();
                          e.preventDefault();
                          trackResizeDragRef.current = {
                            trackId: trk.id,
                            startY: e.clientY,
                            origHeight: trk.heightPx || DAW_DEFAULT_TRACK_HEIGHT,
                            altKey: e.altKey,
                            shiftKey: e.shiftKey,
                          };
                        }}
                      />
                    );
                  })}

                  {/* Timeline Range Selection Highlight */}
                  {selectionRange && selectionRange.endSec > selectionRange.startSec && (
                    <div
                      className="absolute top-0 bottom-0 bg-cyan-400/15 border-x border-cyan-400/70 pointer-events-none z-10"
                      style={{
                        left: selectionRange.startSec * pixelsPerSec,
                        width: Math.max(2, (selectionRange.endSec - selectionRange.startSec) * pixelsPerSec),
                      }}
                    />
                  )}

                  {/* Blue Vertical Playhead Line locked 1:1 with Ruler Triangle */}
                  <div
                    className="absolute top-0 bottom-0 w-[1.5px] bg-sky-400 pointer-events-none z-20 -translate-x-1/2"
                    style={{ left: playheadSec * pixelsPerSec }}
                  />
                </div>
              </div>
            </div>

            {/* Collapsible Right Clip List Sidebar */}
            {clipListOpen && (
              <aside
                className="w-[170px] shrink-0 border-l flex flex-col min-h-0 overflow-hidden"
                style={{ background: themePalette.bgDeep, borderColor: themePalette.border }}
              >
                <div
                  className="h-[24px] px-2 flex items-center justify-between border-b text-[9px] font-bold uppercase tracking-wider"
                  style={{ background: themePalette.panel2, borderColor: themePalette.border }}
                >
                  <span>Clips</span>
                  <button
                    type="button"
                    onClick={() => setClipListOpen(false)}
                    className="text-zinc-400 hover:text-white cursor-pointer"
                    title="Collapse Clip List Sidebar"
                  >
                    »
                  </button>
                </div>
                <div className="p-1 border-b" style={{ borderColor: themePalette.border }}>
                  <input
                    type="text"
                    value={clipFilter}
                    onChange={(e) => setClipFilter(e.target.value)}
                    placeholder="Find clip..."
                    className="w-full px-1.5 py-0.5 rounded-xs bg-[#1c1c1c] border border-[#3a3a3a] text-[10px] outline-none"
                  />
                </div>
                <div className="flex-1 overflow-y-auto divide-y divide-[#252525]">
                  {session.tracks
                    .flatMap((t) => t.clips.map((c) => ({ t, c })))
                    .filter(({ c }) => !clipFilter.trim() || c.name.toLowerCase().includes(clipFilter.trim().toLowerCase()))
                    .map(({ t, c }) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => {
                          setSelectedTrackIds([t.id]);
                          setSelectedClipId(c.id);
                          setPlayheadSec(c.startSec);
                        }}
                        className={`w-full px-2 py-1 text-left flex items-center justify-between gap-1 text-[10px] cursor-pointer ${
                          selectedClipId === c.id ? 'bg-[#3a6ea5] text-white' : 'hover:bg-[#242424] text-zinc-300'
                        }`}
                      >
                        <span className="truncate flex-1">{c.name}</span>
                        <span className="font-mono text-[8px] opacity-75">
                          {c.kind === 'midi' ? 'MIDI' : `${c.durationSec.toFixed(1)}s`}
                        </span>
                      </button>
                    ))}
                </div>
              </aside>
            )}
          </div>
        )}

        {/* MIX WINDOW (Authentic Pro Tools 2021 Channel Strips with Inserts A-J, Sends A-J, I/O, Auto Mode, Long Fader & Bottom Track Nameplate + Color Bar) */}
        {session.viewMode === 'mix' && (
          <div
            ref={mixScrollRef}
            onScroll={(e) => {
              const idxStart = Math.max(0, Math.floor(e.currentTarget.scrollLeft / stripWidth) - 2);
              void idxStart;
            }}
            className="flex-1 flex overflow-x-auto overflow-y-hidden p-1.5 gap-1"
            style={{ background: themePalette.bgDeep }}
          >
            {unhiddenTracks.map((trk, tIdx) => {
              const flow = computeTrackSignalFlow(trk);
              const selected = selectedTrackIds.includes(trk.id);
              const peak = trackPeaks[trk.id] || 0;
              const clipped = Boolean(trackClipped[trk.id]);
              return (
                <div
                  key={trk.id}
                  onClick={(e) => handleTrackSelect(trk.id, e)}
                  onContextMenu={(e) => openTrackContextMenu(trk, e)}
                  style={{
                    width: stripWidth,
                    minWidth: stripWidth,
                    background: selected ? themePalette.panel2 : tIdx % 2 === 0 ? themePalette.strip : themePalette.stripAlt,
                    borderRightColor: selected ? '#60a5fa' : themePalette.border,
                    borderBottomColor: selected ? '#60a5fa' : themePalette.border,
                    borderLeftColor: selected ? '#60a5fa' : themePalette.border,
                    borderTopColor: selected ? '#60a5fa' : themePalette.border,
                  }}
                  className="h-full border rounded-xs flex flex-col justify-between p-1 overflow-y-auto shrink-0 relative"
                >
                  {/* Top Section: Format Badge + Inserts A-E + Inserts F-J + Sends + I/O */}
                  <div>
                    <div className="flex items-center justify-between gap-1 mb-1 px-0.5">
                      <span className="text-[9px] font-mono text-zinc-400 uppercase">{trk.type}</span>
                      <span
                        className={`px-1 rounded-xs text-[8px] font-mono font-bold ${
                          trk.type === 'midi' || trk.type === 'instrument'
                            ? 'bg-purple-700 text-white'
                            : flow.isMonoToStereo
                              ? 'bg-cyan-600 text-white'
                              : 'bg-[#1c1c1c] text-zinc-300 border border-[#444]'
                        }`}
                      >
                        {trk.type === 'midi' ? 'MIDI' : trk.type === 'instrument' ? 'INST' : flow.isMonoToStereo ? `M→St(${flow.switchSlotLabel})` : flow.effectiveFormat.toUpperCase()}
                      </span>
                    </div>

                    {/* Inserts A-E */}
                    {session.showInsertsAE && (
                      <div className="mb-1">
                        <div className="text-[8px] uppercase text-zinc-400 mb-0.5 text-center">Inserts A–E</div>
                        <div className="space-y-0.5">
                          {trk.inserts.slice(0, 5).map((ins) => (
                            <InsertSlotRow
                              key={ins.slotLabel}
                              slot={ins}
                              themePalette={themePalette}
                              onClick={() => setPluginModalTarget({ trackId: trk.id, slotIndex: ins.slotIndex })}
                              onContextMenu={(e) => openInsertContextMenu(trk.id, ins, e)}
                              onBypass={(e) => {
                                e.stopPropagation();
                                mutateSession((p) => ({
                                  ...p,
                                  tracks: p.tracks.map((x) =>
                                    x.id !== trk.id
                                      ? x
                                      : {
                                          ...x,
                                          inserts: x.inserts.map((s) =>
                                            s.slotIndex === ins.slotIndex ? { ...s, bypassed: !s.bypassed } : s
                                          ),
                                        }
                                  ),
                                }));
                              }}
                            />
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Inserts F-J */}
                    {session.showInsertsFJ && (
                      <div className="mb-1">
                        <div className="text-[8px] uppercase text-zinc-400 mb-0.5 text-center">Inserts F–J</div>
                        <div className="space-y-0.5">
                          {trk.inserts.slice(5, 10).map((ins) => (
                            <InsertSlotRow
                              key={ins.slotLabel}
                              slot={ins}
                              themePalette={themePalette}
                              onClick={() => setPluginModalTarget({ trackId: trk.id, slotIndex: ins.slotIndex })}
                              onContextMenu={(e) => openInsertContextMenu(trk.id, ins, e)}
                              onBypass={(e) => {
                                e.stopPropagation();
                                mutateSession((p) => ({
                                  ...p,
                                  tracks: p.tracks.map((x) =>
                                    x.id !== trk.id
                                      ? x
                                      : {
                                          ...x,
                                          inserts: x.inserts.map((s) =>
                                            s.slotIndex === ins.slotIndex ? { ...s, bypassed: !s.bypassed } : s
                                          ),
                                        }
                                  ),
                                }));
                              }}
                            />
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Sends A-E & F-J */}
                    {(session.showSendsAE || session.showSendsFJ) && trk.type !== 'master' && (
                      <div className="mb-1">
                        <div className="text-[8px] uppercase text-zinc-400 mb-0.5 text-center">Sends</div>
                        <div className="space-y-0.5">
                          {[...(session.showSendsAE ? trk.sends.slice(0, 5) : []), ...(session.showSendsFJ ? trk.sends.slice(5, 10) : [])].map((send) => (
                            <div key={send.slotLabel} className="flex items-center gap-0.5">
                              <select
                                value={send.busId || ''}
                                onContextMenu={(e) => openSendContextMenu(trk.id, send, e)}
                                onChange={(e) => {
                                  const nextBus = e.target.value || null;
                                  if (nextBus && wouldCreateBusCycle(session.tracks, trk.id, nextBus, true)) {
                                    setStatusBanner(`Blocked Bus Cycle: Aux feedback loop into "${nextBus}" is not allowed.`);
                                    return;
                                  }
                                  mutateSession((p) => ({
                                    ...p,
                                    tracks: p.tracks.map((x) =>
                                      x.id !== trk.id
                                        ? x
                                        : {
                                            ...x,
                                            sends: x.sends.map((ss) =>
                                              ss.slotIndex === send.slotIndex ? { ...ss, busId: nextBus } : ss
                                            ),
                                          }
                                    ),
                                  }));
                                }}
                                className="flex-1 min-w-0 px-1 py-0.5 rounded-xs text-[9px] border"
                                style={{ background: themePalette.slotBg, borderColor: themePalette.border }}
                              >
                                <option value="">{send.slotLabel}: —</option>
                                {session.buses.map((b) => (
                                  <option key={b.id} value={b.id}>{b.name}</option>
                                ))}
                              </select>
                              {send.busId && (
                                <button
                                  type="button"
                                  title={send.preFader ? 'Pre-Fader' : 'Post-Fader'}
                                  onClick={() =>
                                    mutateSession((p) => ({
                                      ...p,
                                      tracks: p.tracks.map((x) =>
                                        x.id !== trk.id
                                          ? x
                                          : {
                                              ...x,
                                              sends: x.sends.map((ss) =>
                                                ss.slotIndex === send.slotIndex ? { ...ss, preFader: !ss.preFader } : ss
                                              ),
                                            }
                                      ),
                                    }))
                                  }
                                  className={`px-1 rounded-xs text-[8px] font-bold cursor-pointer ${
                                    send.preFader ? 'bg-cyan-600 text-white' : 'bg-zinc-700 text-zinc-200'
                                  }`}
                                >
                                  {send.preFader ? 'P' : '·'}
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* I/O Input & Output Selectors */}
                    {session.showIO && (
                      <div className="mb-1 space-y-0.5">
                        <div className="text-[8px] uppercase text-zinc-400 text-center">I/O</div>
                        <select
                          value={trk.inputSource}
                          disabled={trk.type === 'master'}
                          onChange={(e) => {
                            const val = e.target.value;
                            mutateSession((p) => ({
                              ...p,
                              tracks: p.tracks.map((x) => (x.id === trk.id ? { ...x, inputSource: val } : x)),
                            }));
                          }}
                          className="w-full px-1 py-0.5 rounded-xs text-[9px] border"
                          style={{ background: themePalette.slotBg, borderColor: themePalette.border }}
                        >
                          {trk.type === 'audio' && (
                            <>
                              <option value="mic:1">In: Mic/Line 1</option>
                              <option value="mic:1-2">In: Mic/Line 1-2</option>
                            </>
                          )}
                          {session.buses.map((b) => (
                            <option key={b.id} value={`bus:${b.id}`}>In: {b.name}</option>
                          ))}
                          {trk.type === 'master' && <option value="master">Main Mix</option>}
                        </select>

                        {trk.type !== 'master' && (
                          <select
                            value={trk.outputBusId}
                            onChange={(e) => {
                              const nextOut = e.target.value;
                              if (wouldCreateBusCycle(session.tracks, trk.id, nextOut, false)) {
                                setStatusBanner(`Blocked Bus Cycle: Cannot route "${trk.name}" back into "${nextOut}".`);
                                return;
                              }
                              mutateSession((p) => ({
                                ...p,
                                tracks: p.tracks.map((x) => (x.id === trk.id ? { ...x, outputBusId: nextOut } : x)),
                              }));
                            }}
                            className="w-full px-1 py-0.5 rounded-xs text-[9px] border"
                            style={{ background: themePalette.slotBg, borderColor: themePalette.border }}
                          >
                            <option value="master">Out: Main Out 1-2</option>
                            {session.buses.map((b) => (
                              <option key={b.id} value={b.id}>Out: {b.name}</option>
                            ))}
                          </select>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Bottom Fader Bank: Auto Mode + Pan + R/I/S/M + Long Vertical Fader + Peak Meter + Track Color Bar + Track Nameplate */}
                  <div className="pt-1 border-t flex flex-col gap-1" style={{ borderColor: themePalette.border }}>
                    {/* Automation Mode Selector */}
                    <select
                      value={trk.autoMode || 'read'}
                      title="Automation Mode (Read / Off / Touch / Latch / Write)"
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => {
                        const mode = e.target.value as DawTrack['autoMode'];
                        mutateSession((p) => ({
                          ...p,
                          tracks: p.tracks.map((x) => (x.id === trk.id ? { ...x, autoMode: mode } : x)),
                        }), false);
                      }}
                      className={`w-full px-1 py-0.5 rounded-xs text-[9px] font-semibold border text-center cursor-pointer ${
                        trk.autoMode === 'write'
                          ? 'bg-red-900/70 text-red-200 border-red-500'
                          : trk.autoMode === 'touch' || trk.autoMode === 'latch'
                            ? 'bg-amber-900/60 text-amber-200 border-amber-500'
                            : 'bg-[#1a1a1a] text-emerald-300 border-[#444]'
                      }`}
                    >
                      <option value="read">auto: read</option>
                      <option value="off">auto: off</option>
                      <option value="touch">auto: touch</option>
                      <option value="latch">auto: latch</option>
                      <option value="write">auto: write</option>
                    </select>

                    {/* Pan Control(s) */}
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-1">
                        <span className="text-[8px] font-mono w-3">{flow.effectiveFormat === 'stereo' ? 'L' : 'P'}</span>
                        <input
                          type="range"
                          min={-1}
                          max={1}
                          step={0.01}
                          value={trk.pan}
                          onDoubleClick={() =>
                            mutateSession((p) => ({
                              ...p,
                              tracks: p.tracks.map((x) =>
                                x.id === trk.id ? { ...x, pan: flow.effectiveFormat === 'stereo' ? -1 : 0 } : x
                              ),
                            }))
                          }
                          onChange={(e) =>
                            mutateSession(
                              (p) => ({
                                ...p,
                                tracks: p.tracks.map((x) =>
                                  x.id === trk.id ? { ...x, pan: Number(e.target.value) } : x
                                ),
                              }),
                              false
                            )
                          }
                          className="w-full accent-cyan-400 h-1.5"
                        />
                      </div>
                      {flow.effectiveFormat === 'stereo' && (
                        <div className="flex items-center gap-1">
                          <span className="text-[8px] font-mono w-3">R</span>
                          <input
                            type="range"
                            min={-1}
                            max={1}
                            step={0.01}
                            value={trk.panRight}
                            onDoubleClick={() =>
                              mutateSession((p) => ({
                                ...p,
                                tracks: p.tracks.map((x) => (x.id === trk.id ? { ...x, panRight: 1 } : x)),
                              }))
                            }
                            onChange={(e) =>
                              mutateSession(
                                (p) => ({
                                  ...p,
                                  tracks: p.tracks.map((x) =>
                                    x.id === trk.id ? { ...x, panRight: Number(e.target.value) } : x
                                  ),
                                }),
                                false
                              )
                            }
                            className="w-full accent-cyan-400 h-1.5"
                          />
                        </div>
                      )}
                    </div>

                    {/* R I S M Buttons */}
                    <div className="flex items-center justify-center gap-0.5">
                      {(trk.type === 'audio' || trk.type === 'midi' || trk.type === 'instrument') && (
                        <>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleToggleRecordArm(trk.id, e);
                            }}
                            className={`px-1.5 py-0.5 rounded-xs text-[9px] font-bold cursor-pointer border border-black/30 ${
                              trk.recordArm ? 'bg-red-600 text-white' : 'bg-[#1c1c1c] text-zinc-300'
                            }`}
                          >
                            R
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleToggleInputMonitor(trk.id, e);
                            }}
                            className={`px-1.5 py-0.5 rounded-xs text-[9px] font-bold cursor-pointer border border-black/30 ${
                              trk.inputMonitor ? 'bg-emerald-600 text-white' : 'bg-[#1c1c1c] text-zinc-300'
                            }`}
                          >
                            I
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={(e) => handleToggleSolo(trk.id, e)}
                        className={`px-1.5 py-0.5 rounded-xs text-[9px] font-bold cursor-pointer border border-black/30 ${
                          trk.solo ? 'bg-amber-400 text-zinc-950' : 'bg-[#1c1c1c] text-zinc-300'
                        }`}
                      >
                        S
                      </button>
                      <button
                        type="button"
                        onClick={(e) => handleToggleMute(trk.id, e)}
                        className={`px-1.5 py-0.5 rounded-xs text-[9px] font-bold cursor-pointer border border-black/30 ${
                          trk.muted ? 'bg-orange-500 text-white' : 'bg-[#1c1c1c] text-zinc-300'
                        }`}
                      >
                        M
                      </button>
                    </div>

                    {/* Long-Throw Vertical Fader + Upright Stereo LED Peak Meter */}
                    <div className="flex items-center justify-center gap-2 h-32 px-1 bg-[#141414] rounded-xs border border-[#333] py-1">
                      <input
                        type="range"
                        min={-60}
                        max={12}
                        step={0.1}
                        value={trk.volumeDb}
                        title="Alt+Click or Double-Click to reset to 0.0 dB"
                        onClick={(e) => {
                          if (e.altKey) handleVolumeChange(trk.id, 0, e);
                        }}
                        onDoubleClick={(e) => handleVolumeChange(trk.id, 0, e)}
                        onChange={(e) => handleVolumeChange(trk.id, Number(e.target.value), e)}
                        className="h-28 w-2.5 accent-zinc-200 cursor-pointer"
                        style={{ writingMode: 'vertical-lr', direction: 'rtl' }}
                      />
                      <div className="flex flex-col items-center h-28 justify-between">
                        <button
                          type="button"
                          onClick={() => setTrackClipped((prev) => ({ ...prev, [trk.id]: false }))}
                          title="Click to clear Clip hold LED"
                          className={`w-3.5 h-2 rounded-xs cursor-pointer ${clipped ? 'bg-red-600' : 'bg-[#262626]'}`}
                        />
                        <div className="w-3.5 flex-1 mt-0.5 rounded-xs overflow-hidden bg-[#08080a] flex gap-[1px] items-end p-[1px] border border-[#333]">
                          <div className="flex-1 h-full flex flex-col justify-end">
                            <div
                              style={{
                                height: `${clamp(peak * 100, 0, 100)}%`,
                                background: 'linear-gradient(180deg, #ef4444 0%, #eab308 24%, #22c55e 48%, #15803d 100%)',
                              }}
                            />
                          </div>
                          {flow.effectiveFormat === 'stereo' && (
                            <div className="flex-1 h-full flex flex-col justify-end">
                              <div
                                style={{
                                  height: `${clamp(peak * 96, 0, 100)}%`,
                                  background: 'linear-gradient(180deg, #ef4444 0%, #eab308 24%, #22c55e 48%, #15803d 100%)',
                                }}
                              />
                            </div>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* #111111 Recessed dB Readout Well */}
                    <div className="text-center font-mono text-[10px] py-0.5 rounded-xs bg-[#111111] border border-[#333] tabular-nums">
                      {trk.volumeDb <= -59 ? '-inf dB' : `${trk.volumeDb.toFixed(1)} dB`}
                    </div>

                    {/* Bottom Track Color Bar + Bottom Track Nameplate (Authentic Pro Tools Mix Layout!) */}
                    <button
                      type="button"
                      title={
                        selectedTrackIds.length > 1 && selected
                          ? `Change Color for ALL ${selectedTrackIds.length} Highlighted Tracks`
                          : 'Click to change Track Color (Pro Tools 2021 Palette)'
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        if (!selected) setSelectedTrackIds([trk.id]);
                        setColorTargetMode('tracks');
                        setColorPaletteTrackId(trk.id);
                      }}
                      className="w-full h-2.5 rounded-xs cursor-pointer hover:brightness-110 border border-black/40 shrink-0"
                      style={{ background: trk.color }}
                    />
                    <div
                      className={`px-1 py-1 text-center font-bold text-[10px] truncate rounded-xs border ${
                        selected ? 'bg-[#3a6ea5] text-white border-sky-400' : 'bg-[#202020] text-zinc-100 border-[#444]'
                      }`}
                      title={trk.name}
                    >
                      {trk.name}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* RIGHT DRAWER: Read-Only Lyrics Sheet Reference + Studio AI Assistant */}
        {drawerOpen && (
          <aside
            className="w-[340px] shrink-0 border-l flex flex-col min-h-0 overflow-hidden"
            style={{ background: themePalette.panel, borderColor: themePalette.borderDark }}
          >
            <div
              className="px-3 py-2 border-b flex items-center justify-between"
              style={{ borderColor: themePalette.border }}
            >
              <span className="font-bold text-xs">Lyrics Reference &amp; Studio AI</span>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                className="px-1.5 py-0.5 rounded text-[10px] bg-zinc-800 text-zinc-200 cursor-pointer"
              >
                Close
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-2.5 space-y-3">
              <div>
                <div className="text-[10px] font-bold uppercase tracking-wider mb-1 opacity-80">
                  Read-Only Lyrics Sheets ({lyricsSheets.length})
                </div>
                {lyricsSheets.map((sh) => (
                  <div
                    key={sh.id}
                    className="p-2 rounded border mb-2 text-[11px] max-h-40 overflow-y-auto whitespace-pre-wrap select-text"
                    style={{ background: themePalette.bgDeep, borderColor: themePalette.border }}
                  >
                    <div className="font-bold text-cyan-400 mb-1 flex items-center justify-between">
                      <span>{sh.title || `Sheet ${sh.sheetNumber}`}</span>
                      <button
                        type="button"
                        onClick={() => dropMemoryLocation(sh.title || `Sheet ${sh.sheetNumber}`)}
                        className="px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-200 text-[9px] cursor-pointer"
                      >
                        + Marker Here
                      </button>
                    </div>
                    {sh.lyricsText || '(Empty sheet)'}
                  </div>
                ))}
              </div>

              <div className="pt-2 border-t space-y-2" style={{ borderColor: themePalette.border }}>
                <div className="text-[10px] font-bold uppercase tracking-wider opacity-80">
                  Studio Mix &amp; Routing AI Assistant
                </div>
                <input
                  type="text"
                  data-no-autocorrect="true"
                  value={aiModel}
                  onChange={(e) => setAiModel(e.target.value)}
                  placeholder="Optional Gemini model override (blank = server default)"
                  className="w-full px-2 py-1 rounded border text-[11px] bg-zinc-900 border-zinc-700 text-zinc-100"
                />
                <textarea
                  rows={3}
                  value={aiPrompt}
                  onChange={(e) => setAiPrompt(e.target.value)}
                  placeholder="Ask about vocal chains, Mono-to-Stereo plugins, Bus-to-Aux reverb routing, gain staging..."
                  className="w-full px-2 py-1.5 rounded border text-[11px] bg-zinc-900 border-zinc-700 text-zinc-100 select-text"
                />
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={aiLoading}
                    onClick={() => void runStudioAiAssist()}
                    className="flex-1 py-1.5 rounded bg-blue-600 hover:bg-blue-500 text-white font-semibold text-[11px] cursor-pointer disabled:opacity-50"
                  >
                    {aiLoading ? 'Analyzing Session...' : 'Ask Studio AI'}
                  </button>
                  <button
                    type="button"
                    disabled={aiLoading}
                    onClick={() =>
                      void runStudioAiAssist('Audit my Mono-to-Stereo inserts, Bus-to-Aux routing, and recommend vocal mix moves.')
                    }
                    className="px-2.5 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-100 text-[10px] font-semibold cursor-pointer"
                  >
                    Audit Mix
                  </button>
                </div>
                {aiError && <div className="text-[11px] text-red-400">{aiError}</div>}
                {aiResponse && (
                  <div className="p-2 rounded border bg-zinc-950 border-zinc-800 text-[11px] whitespace-pre-wrap select-text">
                    {aiResponse}
                  </div>
                )}
              </div>
            </div>
          </aside>
        )}
      </div>

      {/* MODALS */}
      {newTrackModalOpen && (
        <ModalBackdrop onClose={() => setNewTrackModalOpen(false)}>
          <div className="w-[380px] rounded border p-4 shadow-2xl space-y-3" style={{ background: themePalette.panel, borderColor: themePalette.border }}>
            <h3 className="font-bold text-sm">New Tracks (Ctrl+Shift+N)</h3>
            <div className="grid grid-cols-3 gap-2 text-[11px]">
              <div>
                <label className="block mb-1 opacity-75">Create</label>
                <input
                  type="number"
                  min={1}
                  max={32}
                  value={newTrackCount}
                  onChange={(e) => setNewTrackCount(Number(e.target.value) || 1)}
                  className="w-full px-2 py-1 rounded bg-zinc-900 border border-zinc-700 text-zinc-100"
                />
              </div>
              <div>
                <label className="block mb-1 opacity-75">Format</label>
                <select
                  value={newTrackFormat}
                  onChange={(e) => setNewTrackFormat(e.target.value as DawChannelFormat)}
                  className="w-full px-2 py-1 rounded bg-zinc-900 border border-zinc-700 text-zinc-100"
                >
                  <option value="mono">Mono</option>
                  <option value="stereo">Stereo</option>
                </select>
              </div>
              <div>
                <label className="block mb-1 opacity-75">Type</label>
                <select
                  value={newTrackType}
                  onChange={(e) => setNewTrackType(e.target.value as DawTrackType)}
                  className="w-full px-2 py-1 rounded bg-zinc-900 border border-zinc-700 text-zinc-100"
                >
                  <option value="audio">Audio Track</option>
                  <option value="instrument">Instrument Track (MIDI + Synth)</option>
                  <option value="midi">MIDI Track</option>
                  <option value="aux">Aux Input</option>
                  <option value="master">Master Fader</option>
                </select>
              </div>
            </div>
            <div>
              <label className="block mb-1 text-[11px] opacity-75">Name</label>
              <input
                type="text"
                value={newTrackName}
                onChange={(e) => setNewTrackName(e.target.value)}
                className="w-full px-2 py-1 rounded bg-zinc-900 border border-zinc-700 text-zinc-100 text-xs"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setNewTrackModalOpen(false)} className="px-3 py-1 rounded bg-zinc-800 text-xs cursor-pointer">Cancel</button>
              <button type="button" onClick={addNewTracks} className="px-3 py-1 rounded bg-blue-600 text-white text-xs font-semibold cursor-pointer">Create</button>
            </div>
          </div>
        </ModalBackdrop>
      )}

      {activePluginSlot && (
        <ModalBackdrop onClose={() => setPluginModalTarget(null)}>
          <div className="w-[520px] max-h-[82vh] overflow-y-auto rounded border p-4 shadow-2xl space-y-3" style={{ background: themePalette.panel, borderColor: themePalette.border }}>
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-sm">
                Insert {activePluginSlot.ins.slotLabel} — {activePluginSlot.track.name} ({activePluginSlot.track.channelFormat.toUpperCase()})
              </h3>
              {activePluginSlot.ins.plugin && (
                <button
                  type="button"
                  onClick={() => {
                    mutateSession((p) => ({
                      ...p,
                      tracks: p.tracks.map((t) =>
                        t.id !== activePluginSlot.track.id
                          ? t
                          : {
                              ...t,
                              inserts: t.inserts.map((s) =>
                                s.slotIndex === activePluginSlot.ins.slotIndex
                                  ? { ...s, plugin: null, format: 'mono', bypassed: false }
                                  : s
                              ),
                            }
                      ),
                    }));
                    setPluginModalTarget(null);
                  }}
                  className="px-2 py-0.5 rounded bg-red-600 text-white text-[11px] cursor-pointer"
                >
                  Remove Insert
                </button>
              )}
            </div>

            {/* Mono / Mono-to-Stereo / Stereo Format Switcher */}
            {activePluginSlot.track.channelFormat === 'mono' && activePluginSlot.ins.plugin && (
              <div className="p-2 rounded border bg-zinc-900/70 border-zinc-700 flex items-center justify-between text-[11px]">
                <span>Channel Width Conversion:</span>
                <div className="flex gap-1">
                  {(['mono', 'mono-to-stereo'] as DawInsertFormat[]).map((fmt) => (
                    <button
                      key={fmt}
                      type="button"
                      onClick={() =>
                        mutateSession((p) => ({
                          ...p,
                          tracks: p.tracks.map((t) =>
                            t.id !== activePluginSlot.track.id
                              ? t
                              : {
                                  ...t,
                                  inserts: t.inserts.map((s) =>
                                    s.slotIndex === activePluginSlot.ins.slotIndex ? { ...s, format: fmt } : s
                                  ),
                                }
                          ),
                        }))
                      }
                      className={`px-2 py-0.5 rounded text-[10px] font-bold cursor-pointer ${
                        activePluginSlot.ins.format === fmt ? 'bg-cyan-600 text-white' : 'bg-zinc-800 text-zinc-300'
                      }`}
                    >
                      {fmt === 'mono-to-stereo' ? 'Mono → Stereo' : 'Mono'}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Plugin Picker */}
            <input
              type="text"
              value={pluginSearch}
              onChange={(e) => setPluginSearch(e.target.value)}
              placeholder="Filter built-in & scanned plugins..."
              className="w-full px-2 py-1 rounded bg-zinc-900 border border-zinc-700 text-zinc-100 text-xs"
            />
            <div className="max-h-40 overflow-y-auto border rounded divide-y divide-zinc-800" style={{ borderColor: themePalette.border }}>
              {allPluginsCatalog
                .filter((p) => !pluginSearch.trim() || `${p.name} ${p.category} ${p.format}`.toLowerCase().includes(pluginSearch.toLowerCase()))
                .map((plug) => (
                  <div key={plug.id} className="px-2 py-1.5 flex items-center justify-between gap-2 text-[11px] bg-zinc-900/60">
                    <div>
                      <span className="font-semibold">{plug.name}</span>
                      <span className="ml-2 text-[10px] opacity-65">{plug.category} · {plug.format}</span>
                    </div>
                    <div className="flex gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          mutateSession((p) => ({
                            ...p,
                            tracks: p.tracks.map((t) =>
                              t.id !== activePluginSlot.track.id
                                ? t
                                : {
                                    ...t,
                                    inserts: t.inserts.map((s) =>
                                      s.slotIndex === activePluginSlot.ins.slotIndex
                                        ? { ...s, plugin: plug, format: t.channelFormat === 'stereo' ? 'stereo' : 'mono', params: defaultParamsForEngine(plug.engine) }
                                        : s
                                    ),
                                  }
                            ),
                          }));
                        }}
                        className="px-2 py-0.5 rounded bg-blue-600 text-white text-[10px] font-semibold cursor-pointer"
                      >
                        {activePluginSlot.track.channelFormat === 'mono' ? 'Load Mono' : 'Load Stereo'}
                      </button>
                      {activePluginSlot.track.channelFormat === 'mono' && (
                        <button
                          type="button"
                          onClick={() => {
                            mutateSession((p) => ({
                              ...p,
                              tracks: p.tracks.map((t) =>
                                t.id !== activePluginSlot.track.id
                                  ? t
                                  : {
                                      ...t,
                                      inserts: t.inserts.map((s) =>
                                        s.slotIndex === activePluginSlot.ins.slotIndex
                                          ? { ...s, plugin: plug, format: 'mono-to-stereo', params: defaultParamsForEngine(plug.engine) }
                                          : s
                                      ),
                                    }
                              ),
                            }));
                          }}
                          className="px-2 py-0.5 rounded bg-cyan-600 text-white text-[10px] font-semibold cursor-pointer"
                        >
                          Mono→Stereo
                        </button>
                      )}
                    </div>
                  </div>
                ))}
            </div>

            {/* Real-time DSP Parameter Sliders when a plugin is active */}
            {activePluginSlot.ins.plugin && (
              <div className="p-2.5 rounded border bg-zinc-900/70 border-zinc-700 space-y-2 text-[11px]">
                <div className="font-bold text-cyan-400">
                  {activePluginSlot.ins.plugin.name} Parameters
                </div>
                {(
                  [
                    ['mix', 'Mix %', 0, 100, 1],
                    ['outputGainDb', 'Output dB', -12, 12, 0.5],
                    ['eqLowDb', 'Low EQ dB', -12, 12, 0.5],
                    ['eqMidDb', 'Mid EQ dB', -12, 12, 0.5],
                    ['eqHighDb', 'High EQ dB', -12, 12, 0.5],
                    ['compThreshDb', 'Comp Thresh dB', -40, 0, 1],
                    ['compRatio', 'Comp Ratio', 1, 20, 0.5],
                    ['reverbDecay', 'Verb Decay s', 0.3, 4.5, 0.1],
                    ['delayTimeMs', 'Delay ms', 20, 650, 5],
                    ['drive', 'Drive %', 0, 100, 1],
                  ] as [keyof AudioPluginSlotParams, string, number, number, number][]
                ).map(([key, label, min, max, step]) => (
                  <div key={key} className="flex items-center gap-2">
                    <span className="w-28 text-[10px]">{label}</span>
                    <input
                      type="range"
                      min={min}
                      max={max}
                      step={step}
                      value={activePluginSlot.ins.params[key]}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        mutateSession(
                          (p) => ({
                            ...p,
                            tracks: p.tracks.map((t) =>
                              t.id !== activePluginSlot.track.id
                                ? t
                                : {
                                    ...t,
                                    inserts: t.inserts.map((s) =>
                                      s.slotIndex === activePluginSlot.ins.slotIndex
                                        ? { ...s, params: { ...s.params, [key]: v } }
                                        : s
                                    ),
                                  }
                            ),
                          }),
                          false
                        );
                      }}
                      className="flex-1 accent-cyan-400"
                    />
                    <span className="w-12 text-right font-mono text-[10px]">
                      {activePluginSlot.ins.params[key]}
                    </span>
                  </div>
                ))}
              </div>
            )}

            <div className="flex justify-end">
              <button type="button" onClick={() => setPluginModalTarget(null)} className="px-3 py-1 rounded bg-blue-600 text-white text-xs font-semibold cursor-pointer">Done</button>
            </div>
          </div>
        </ModalBackdrop>
      )}

      {bounceModalOpen && (
        <ModalBackdrop onClose={() => setBounceModalOpen(false)}>
          <div className="w-[400px] rounded border p-4 shadow-2xl space-y-3" style={{ background: themePalette.panel, borderColor: themePalette.border }}>
            <h3 className="font-bold text-sm">Bounce to Disk (Ctrl+Alt+B)</h3>
            <p className="text-[11px] opacity-80">
              Renders Clips, Fades, Inserts A–J, Sends A–J, Bus-to-Aux routing, and Master Fader into uncompressed WAV. Never alters original files.
            </p>
            <div className="space-y-2 text-[11px]">
              <div>
                <label className="block mb-1 opacity-75">WAV Bit Depth</label>
                <select
                  value={bounceBitDepth}
                  onChange={(e) => setBounceBitDepth(Number(e.target.value) as 16 | 24 | 32)}
                  className="w-full px-2 py-1 rounded bg-zinc-900 border border-zinc-700 text-zinc-100"
                >
                  <option value={16}>16-bit PCM WAV</option>
                  <option value={24}>24-bit PCM WAV (Studio Default)</option>
                  <option value={32}>32-bit IEEE Float WAV</option>
                </select>
              </div>
              <label className="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={bounceStems} onChange={(e) => setBounceStems(e.target.checked)} />
                <span>Also export Dry &amp; Wet Stems per track</span>
              </label>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setBounceModalOpen(false)} className="px-3 py-1 rounded bg-zinc-800 text-xs cursor-pointer">Cancel</button>
              <button
                type="button"
                disabled={bounceBusy}
                onClick={() => void executeBounceToDisk()}
                className="px-3 py-1 rounded bg-amber-600 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                {bounceBusy ? 'Bouncing...' : 'Bounce WAV'}
              </button>
            </div>
          </div>
        </ModalBackdrop>
      )}

      {ptxModalOpen && (
        <ModalBackdrop onClose={() => setPtxModalOpen(false)}>
          <div className="w-[500px] max-h-[82vh] overflow-y-auto rounded border p-4 shadow-2xl space-y-3" style={{ background: themePalette.panel, borderColor: themePalette.border }}>
            <h3 className="font-bold text-sm">Import Session Data (.ptx / Export Session Info .txt)</h3>
            {!ptxResult ? (
              <div className="space-y-2 text-[11px]">
                <p>Select a Pro Tools <code>.ptx</code> file or Pro Tools <em>Export Session Info as Text</em> <code>.txt</code> file.</p>
                <button
                  type="button"
                  onClick={() => ptxFileInputRef.current?.click()}
                  className="px-3 py-1.5 rounded bg-blue-600 text-white font-semibold cursor-pointer"
                >
                  Choose .ptx / .txt File
                </button>
              </div>
            ) : (
              <div className="space-y-2.5 text-[11px]">
                <div className="p-2 rounded border border-amber-500/40 bg-amber-950/30 text-amber-200">
                  {ptxResult.aaxNotice}
                </div>
                <div>
                  <strong>Session:</strong> {ptxResult.sessionName} ({ptxResult.sampleRate} Hz / {ptxResult.bitDepth}-bit)
                </div>
                <div>
                  <strong>Detected Tracks ({ptxResult.tracks?.length || 0}):</strong>{' '}
                  {(ptxResult.tracks || []).map((t: any) => `${t.name} [${t.channelFormat}]`).join(', ') || 'None'}
                </div>
                {ptxResult.detectedAaxPlugins?.length > 0 && (
                  <div>
                    <strong>AAX Plugin Checklist (load matching replacements manually):</strong>
                    <ul className="list-disc pl-5 mt-1 max-h-28 overflow-y-auto">
                      {ptxResult.detectedAaxPlugins.map((a: any, i: number) => (
                        <li key={i}>{a.trackName}: {a.pluginName}</li>
                      ))}
                    </ul>
                  </div>
                )}
                <div className="flex justify-end gap-2 pt-2">
                  <button type="button" onClick={() => setPtxModalOpen(false)} className="px-3 py-1 rounded bg-zinc-800 text-xs cursor-pointer">Close</button>
                  <button type="button" onClick={commitImportedPtxTracks} className="px-3 py-1 rounded bg-blue-600 text-white text-xs font-semibold cursor-pointer">
                    Create Detected Tracks
                  </button>
                </div>
              </div>
            )}
          </div>
        </ModalBackdrop>
      )}

      {busIoModalOpen && (
        <ModalBackdrop onClose={() => setBusIoModalOpen(false)}>
          <div className="w-[440px] rounded border p-4 shadow-2xl space-y-3" style={{ background: themePalette.panel, borderColor: themePalette.border }}>
            <h3 className="font-bold text-sm">I/O Setup — Unlimited Mono/Stereo Buses</h3>
            <div className="max-h-44 overflow-y-auto border rounded divide-y divide-zinc-800" style={{ borderColor: themePalette.border }}>
              {session.buses.map((b) => (
                <div key={b.id} className="px-2.5 py-1.5 flex items-center justify-between text-[11px]">
                  <span>{b.name} <em className="opacity-65">({b.width})</em></span>
                  <button
                    type="button"
                    onClick={() => mutateSession((p) => ({ ...p, buses: p.buses.filter((x) => x.id !== b.id) }))}
                    className="px-2 py-0.5 rounded bg-zinc-800 text-red-400 text-[10px] cursor-pointer"
                  >
                    Delete
                  </button>
                </div>
              ))}
            </div>
            <div className="flex items-center gap-1.5 text-[11px]">
              <input
                type="text"
                value={newBusName}
                onChange={(e) => setNewBusName(e.target.value)}
                className="flex-1 px-2 py-1 rounded bg-zinc-900 border border-zinc-700 text-zinc-100"
              />
              <select
                value={newBusWidth}
                onChange={(e) => setNewBusWidth(e.target.value as DawChannelFormat)}
                className="px-2 py-1 rounded bg-zinc-900 border border-zinc-700 text-zinc-100"
              >
                <option value="mono">Mono</option>
                <option value="stereo">Stereo</option>
              </select>
              <button
                type="button"
                onClick={() => {
                  const id = `bus-${session.buses.length + 1}-${Date.now().toString(36).slice(-3)}`;
                  mutateSession((p) => ({ ...p, buses: [...p.buses, { id, name: newBusName.trim() || id, width: newBusWidth }] }));
                }}
                className="px-3 py-1 rounded bg-blue-600 text-white font-semibold cursor-pointer"
              >
                Add Bus
              </button>
            </div>
            <div className="flex justify-end">
              <button type="button" onClick={() => setBusIoModalOpen(false)} className="px-3 py-1 rounded bg-zinc-800 text-xs cursor-pointer">Done</button>
            </div>
          </div>
        </ModalBackdrop>
      )}

      <PlaybackEngineProModal
        open={playbackEngineModalOpen}
        onClose={() => setPlaybackEngineModalOpen(false)}
        panelBg={themePalette.panel}
        deepBg={themePalette.bgDeep}
        borderColor={themePalette.border}
        sampleRate={session.sampleRate}
        bitDepth={session.bitDepth}
        bufferSize={session.bufferSize}
        inputDeviceId={session.inputDeviceId || ''}
        outputDeviceId={session.outputDeviceId || ''}
        inputDevices={inputDevices}
        outputDevices={outputDevices}
        backendAsioNote={backendAsioNote}
        xrunCount={xrunCount}
        onResetXruns={() => setXrunCount(0)}
        onRefreshDevices={() => void refreshAudioHardwareDevices()}
        onChangeSessionAudio={(patch) => mutateSession((p) => ({ ...p, ...patch }), false)}
      />

      {shortcutsModalOpen && (
        <ModalBackdrop onClose={() => setShortcutsModalOpen(false)}>
          <div className="w-[640px] max-h-[82vh] flex flex-col rounded border p-4 shadow-2xl space-y-2.5" style={{ background: themePalette.panel, borderColor: themePalette.border }}>
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-sm">Pro Tools 2021.6 Windows Keyboard Shortcuts (Click Fallbacks Supported)</h3>
              <button type="button" onClick={() => setShortcutsModalOpen(false)} className="px-2 py-0.5 rounded bg-zinc-800 text-xs cursor-pointer">Close</button>
            </div>
            <input
              type="text"
              value={shortcutFilter}
              onChange={(e) => setShortcutFilter(e.target.value)}
              placeholder="Search shortcuts (e.g. Zoom, Mono, Bounce, Shuffle, Nudge)..."
              className="w-full px-2.5 py-1 rounded bg-zinc-900 border border-zinc-700 text-zinc-100 text-xs"
            />
            <div className="flex-1 overflow-y-auto border rounded divide-y divide-zinc-800" style={{ borderColor: themePalette.border }}>
              {PRO_TOOLS_SHORTCUTS_CATALOG.filter((sc) =>
                !shortcutFilter.trim() ||
                `${sc.group} ${sc.keys} ${sc.label}`.toLowerCase().includes(shortcutFilter.toLowerCase())
              ).map((sc) => (
                <div key={sc.id} className="px-3 py-1.5 flex items-center justify-between gap-2 text-[11px]">
                  <div>
                    <span className="text-[9px] uppercase text-cyan-400 mr-2">{sc.group}</span>
                    <span>{sc.label}</span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <kbd className="px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-700 font-mono text-[10px]">
                      {sc.keys}
                    </kbd>
                    <button
                      type="button"
                      onClick={() => {
                        setShortcutsModalOpen(false);
                        dispatchDawAction(sc.action);
                      }}
                      className="px-2 py-0.5 rounded bg-blue-600 text-white text-[10px] font-semibold cursor-pointer"
                    >
                      Run
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </ModalBackdrop>
      )}

      {fadesModalOpen && (
        <ModalBackdrop onClose={() => setFadesModalOpen(false)}>
          <div className="w-[340px] rounded border p-4 shadow-2xl space-y-3" style={{ background: themePalette.panel, borderColor: themePalette.border }}>
            <h3 className="font-bold text-sm">Clip Fades (D / F / G)</h3>
            <div className="grid grid-cols-2 gap-2 text-[11px]">
              <div>
                <label className="block mb-1 opacity-75">Fade In (sec)</label>
                <input type="number" step="0.01" min={0} max={10} value={fadeInDraft} onChange={(e) => setFadeInDraft(Number(e.target.value) || 0)} className="w-full px-2 py-1 rounded bg-zinc-900 border border-zinc-700 text-zinc-100" />
              </div>
              <div>
                <label className="block mb-1 opacity-75">Fade Out (sec)</label>
                <input type="number" step="0.01" min={0} max={10} value={fadeOutDraft} onChange={(e) => setFadeOutDraft(Number(e.target.value) || 0)} className="w-full px-2 py-1 rounded bg-zinc-900 border border-zinc-700 text-zinc-100" />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setFadesModalOpen(false)} className="px-3 py-1 rounded bg-zinc-800 text-xs cursor-pointer">Cancel</button>
              <button
                type="button"
                onClick={() => {
                  const found = getTargetClip();
                  if (found) {
                    mutateSession((p) => ({
                      ...p,
                      tracks: p.tracks.map((t) =>
                        t.id === found.track.id
                          ? {
                              ...t,
                              clips: t.clips.map((c) =>
                                c.id === found.clip.id ? { ...c, fadeInSec: fadeInDraft, fadeOutSec: fadeOutDraft } : c
                              ),
                            }
                          : t
                      ),
                    }));
                  }
                  setFadesModalOpen(false);
                }}
                className="px-3 py-1 rounded bg-blue-600 text-white text-xs font-semibold cursor-pointer"
              >
                Apply Fades
              </button>
            </div>
          </div>
        </ModalBackdrop>
      )}

      {memoryLocModalOpen && (
        <ModalBackdrop onClose={() => setMemoryLocModalOpen(false)}>
          <div className="w-[360px] rounded border p-4 shadow-2xl space-y-3" style={{ background: themePalette.panel, borderColor: themePalette.border }}>
            <h3 className="font-bold text-sm">Memory Locations (. + # + .)</h3>
            <div className="max-h-36 overflow-y-auto border rounded divide-y divide-zinc-800" style={{ borderColor: themePalette.border }}>
              {session.memoryLocations.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => {
                    setPlayheadSec(m.timeSec);
                    setMemoryLocModalOpen(false);
                  }}
                  className="w-full px-2.5 py-1 text-left flex justify-between text-[11px] hover:bg-blue-600 hover:text-white cursor-pointer"
                >
                  <span>#{m.number} {m.name}</span>
                  <span className="font-mono">{formatMinSec(m.timeSec)}</span>
                </button>
              ))}
            </div>
            <div className="flex gap-1.5">
              <input
                type="text"
                value={newMarkerName}
                onChange={(e) => setNewMarkerName(e.target.value)}
                className="flex-1 px-2 py-1 rounded bg-zinc-900 border border-zinc-700 text-zinc-100 text-xs"
              />
              <button
                type="button"
                onClick={() => {
                  dropMemoryLocation(newMarkerName.trim() || 'Marker');
                  setMemoryLocModalOpen(false);
                }}
                className="px-3 py-1 rounded bg-amber-500 text-zinc-950 font-semibold text-xs cursor-pointer"
              >
                Add @ Playhead
              </button>
            </div>
          </div>
        </ModalBackdrop>
      )}

      <ColorPaletteProModal
        open={Boolean(colorPaletteTrackId)}
        onClose={() => setColorPaletteTrackId(null)}
        panelBg={themePalette.panel}
        deepBg={themePalette.bgDeep}
        borderColor={themePalette.border}
        targetCount={colorPaletteTrackId ? resolveColorTargetTrackIds(selectedTrackIds, colorPaletteTrackId).length : 1}
        targetMode={colorTargetMode}
        onChangeTargetMode={setColorTargetMode}
        brightness={session.colorBrightness ?? 1}
        saturation={session.colorSaturation ?? 1}
        onChangeBrightness={(v) => mutateSession((p) => ({ ...p, colorBrightness: v }), false)}
        onChangeSaturation={(v) => mutateSession((p) => ({ ...p, colorSaturation: v }), false)}
        theme={session.theme}
        highContrast={Boolean(session.highContrast)}
        onToggleTheme={() => mutateSession((p) => ({ ...p, theme: p.theme === 'dark' ? 'classic' : 'dark' }), false)}
        onToggleHighContrast={() => mutateSession((p) => ({ ...p, highContrast: !p.highContrast }), false)}
        customColors={customColors}
        onUpdateCustomColors={setCustomColors}
        onApplyColor={(hex) => {
          if (colorTargetMode === 'clips' && selectedClipId) {
            mutateSession((p) => ({
              ...p,
              tracks: p.tracks.map((t) => ({
                ...t,
                clips: t.clips.map((c) => (c.id === selectedClipId ? { ...c, color: hex } : c)),
              })),
            }));
          } else if (colorTargetMode === 'markers') {
            mutateSession((p) => ({
              ...p,
              memoryLocations: p.memoryLocations.map((m) => ({ ...m, color: hex })),
            }));
          } else if (colorPaletteTrackId) {
            const targets = new Set(resolveColorTargetTrackIds(selectedTrackIds, colorPaletteTrackId));
            mutateSession((p) => ({
              ...p,
              tracks: p.tracks.map((t) => (targets.has(t.id) ? { ...t, color: hex } : t)),
            }));
          }
          setColorPaletteTrackId(null);
        }}
      />

      {midiEditorTarget && (() => {
        const mTrk = session.tracks.find((t) => t.id === midiEditorTarget.trackId);
        const mClip = mTrk?.clips.find((c) => c.id === midiEditorTarget.clipId);
        if (!mTrk || !mClip) return null;
        const notes = mClip.midiNotes || [];
        return (
          <MidiPianoRollProModal
            open={true}
            onClose={() => setMidiEditorTarget(null)}
            panelBg={themePalette.panel}
            deepBg={themePalette.bgDeep}
            borderColor={themePalette.border}
            trackName={mTrk.name}
            clipName={mClip.name}
            bpm={session.bpm}
            midiOctave={midiOctave}
            gridDivision={gridDivision}
            notes={notes}
            onPreviewPitch={(pitch, vel) => {
              handleIncomingMidiNoteOn(pitch, vel, 'qwerty');
              window.setTimeout(() => handleIncomingMidiNoteOff(pitch), 200);
            }}
            onUpdateNotes={(nextNotes) => {
              const maxEnd = nextNotes.reduce((mx, n) => Math.max(mx, n.startSec + n.durationSec + 0.25), mClip.durationSec);
              mutateSession((p) => ({
                ...p,
                tracks: p.tracks.map((t) =>
                  t.id !== mTrk.id
                    ? t
                    : {
                        ...t,
                        clips: t.clips.map((c) =>
                          c.id === mClip.id ? { ...c, midiNotes: nextNotes, durationSec: maxEnd, sourceDurationSec: maxEnd } : c
                        ),
                      }
                ),
              }));
            }}
            onExportMid={() => {
              const bytes = encodeStandardMidiFile(notes, session.bpm, mClip.name);
              triggerBlobDownload(bytes, `${(mClip.name || 'midi').replace(/[^a-zA-Z0-9_-]+/g, '_')}.mid`, 'audio/midi');
              setStatusBanner(`Exported Standard MIDI File "${mClip.name}.mid".`);
            }}
            onImportMidNotes={(importedNotes) => {
              const maxEnd = importedNotes.reduce((mx, n) => Math.max(mx, n.startSec + n.durationSec + 0.25), mClip.durationSec);
              mutateSession((p) => ({
                ...p,
                tracks: p.tracks.map((t) =>
                  t.id !== mTrk.id
                    ? t
                    : {
                        ...t,
                        clips: t.clips.map((c) =>
                          c.id === mClip.id ? { ...c, midiNotes: importedNotes, durationSec: maxEnd, sourceDurationSec: maxEnd } : c
                        ),
                      }
                ),
              }));
            }}
          />
        );
      })()}

      <AudioSuiteModal
        open={audioSuiteModalOpen}
        onClose={() => setAudioSuiteModalOpen(false)}
        panelBg={themePalette.panel}
        deepBg={themePalette.bgDeep}
        borderColor={themePalette.border}
        targetClipName={getTargetClip()?.clip.name || null}
        operation={audioSuiteOp}
        onChangeOp={setAudioSuiteOp}
        onRender={executeAudioSuiteOnClip}
      />

      {transcribeModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
          onClick={() => setTranscribeModalOpen(false)}
        >
          <div
            className="w-full max-w-2xl rounded-lg border shadow-2xl overflow-hidden text-zinc-100"
            style={{ background: themePalette.panel, borderColor: themePalette.border }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="px-4 py-2.5 border-b flex items-center justify-between gap-2"
              style={{ background: themePalette.bgDeep, borderColor: themePalette.border }}
            >
              <div className="min-w-0">
                <h3 className="text-sm font-bold truncate">
                  Transcribe Clip{transcribeTargetClip ? ` — ${transcribeTargetClip.name}` : ''}
                </h3>
                {transcribeMeta && (
                  <p className="text-[10px] text-zinc-400 truncate">{transcribeMeta}</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setTranscribeModalOpen(false)}
                className="px-2 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-xs cursor-pointer"
              >
                Close
              </button>
            </div>
            <div className="p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <label className="inline-flex items-center gap-2 cursor-pointer text-zinc-200">
                  <input
                    type="checkbox"
                    checked={transcribeIsolateVocals}
                    onChange={(e) => setTranscribeIsolateVocals(e.target.checked)}
                  />
                  <span>Isolate Vocals First (recommended for full songs / beats)</span>
                </label>
                <button
                  type="button"
                  disabled={transcribeLoading || !transcribeTargetClip}
                  onClick={() =>
                    transcribeTargetClip &&
                    void runTranscribeOnClip(
                      transcribeTargetClip.trackId,
                      transcribeTargetClip.clipId,
                      transcribeIsolateVocals
                    )
                  }
                  className="px-3 py-1 rounded bg-emerald-700 hover:bg-emerald-600 disabled:opacity-50 text-white font-semibold cursor-pointer"
                >
                  {transcribeLoading ? 'Transcribing...' : 'Run Transcription'}
                </button>
              </div>

              {transcribeError && (
                <div className="p-2.5 rounded border border-red-800 bg-red-950/50 text-xs text-red-200">
                  {transcribeError}
                </div>
              )}

              <div
                className="max-h-72 overflow-y-auto rounded border p-2 space-y-1 text-xs"
                style={{ background: themePalette.bgDeep, borderColor: themePalette.border }}
              >
                {transcribeLoading ? (
                  <p className="text-zinc-400 p-2">Transcribing audio clip with session vocabulary biasing...</p>
                ) : transcribeSegments.length === 0 ? (
                  <p className="text-zinc-500 p-2">No transcript lines yet.</p>
                ) : (
                  transcribeSegments.map((seg, idx) => (
                    <button
                      key={`${seg.start}-${idx}`}
                      type="button"
                      onClick={() => setPlayheadSec(Math.max(0, seg.start))}
                      className="w-full text-left px-2 py-1.5 rounded hover:bg-zinc-800 flex items-start gap-2.5 cursor-pointer"
                      title="Jump DAW playhead to this timestamp"
                    >
                      <span className="font-mono text-[11px] text-emerald-400 shrink-0">
                        [{formatShortTimestamp(seg.start)}]
                      </span>
                      <span className="text-zinc-100 leading-snug">{seg.text}</span>
                    </button>
                  ))
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={transcribeSegments.length === 0}
                    onClick={() => {
                      const stem = (transcribeTargetClip?.name || 'clip').replace(/[^\w.-]+/g, '_');
                      downloadDawTranscriptFile(
                        `${stem}.lrc`,
                        formatLrcFromSegments(transcribeSegments, transcribeTargetClip?.name || '')
                      );
                    }}
                    className="px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-xs font-medium cursor-pointer"
                  >
                    Download .LRC
                  </button>
                  <button
                    type="button"
                    disabled={transcribeSegments.length === 0}
                    onClick={() => {
                      const stem = (transcribeTargetClip?.name || 'clip').replace(/[^\w.-]+/g, '_');
                      downloadDawTranscriptFile(`${stem}.srt`, formatSrtFromSegments(transcribeSegments));
                    }}
                    className="px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-xs font-medium cursor-pointer"
                  >
                    Download .SRT
                  </button>
                </div>
                {onSendTranscriptToLyrics && (
                  <button
                    type="button"
                    disabled={!transcribeFullText.trim()}
                    onClick={() => {
                      onSendTranscriptToLyrics(transcribeFullText);
                      setTranscribeModalOpen(false);
                    }}
                    className="px-3 py-1 rounded bg-sky-600 hover:bg-sky-500 disabled:opacity-40 text-xs font-semibold text-white cursor-pointer"
                  >
                    Send to Lyrics Sheet
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      <OfflineMarketplaceModal
        open={marketplaceModalOpen}
        onClose={() => setMarketplaceModalOpen(false)}
        panelBg={themePalette.panel}
        deepBg={themePalette.bgDeep}
        borderColor={themePalette.border}
        selectedTrackName={session.tracks.find((t) => t.id === primaryTrackId)?.name || 'Track'}
        availablePlugins={allPluginsCatalog}
        onApplyChainPreset={(preset: OfflineMarketplacePreset) => {
          mutateSession((p) => ({
            ...p,
            tracks: p.tracks.map((t) => {
              if (t.id !== primaryTrackId) return t;
              const nextInserts = [...t.inserts];
              for (const item of preset.slots) {
                const plug = allPluginsCatalog.find((x) => x.id === item.pluginId);
                if (plug && nextInserts[item.slotIndex]) {
                  nextInserts[item.slotIndex] = {
                    ...nextInserts[item.slotIndex],
                    plugin: plug,
                    format: t.channelFormat === 'stereo' ? 'stereo' : item.format,
                    bypassed: false,
                    params: defaultParamsForEngine(plug.engine),
                  };
                }
              }
              return { ...t, inserts: nextInserts };
            }),
          }));
          setStatusBanner(`Loaded offline preset chain "${preset.name}".`);
        }}
      />

      {sessionSetupModalOpen && (
        <ModalBackdrop onClose={() => setSessionSetupModalOpen(false)}>
          <div className="w-[400px] rounded border p-4 shadow-2xl space-y-3" style={{ background: themePalette.panel, borderColor: themePalette.border }}>
            <h3 className="font-bold text-sm">Session Setup (Ctrl+2)</h3>
            <div className="space-y-2 text-[11px]">
              <div>
                <label className="block mb-1 opacity-75">Session Name</label>
                <input
                  type="text"
                  value={session.sessionName}
                  onChange={(e) => mutateSession((p) => ({ ...p, sessionName: e.target.value }), false)}
                  className="w-full px-2 py-1 rounded bg-zinc-900 border border-zinc-700 text-zinc-100"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block mb-1 opacity-75">BPM</label>
                  <input
                    type="number"
                    min={35}
                    max={260}
                    value={session.bpm}
                    onChange={(e) => mutateSession((p) => ({ ...p, bpm: clamp(Number(e.target.value) || 120, 35, 260) }), false)}
                    className="w-full px-2 py-1 rounded bg-zinc-900 border border-zinc-700 text-zinc-100"
                  />
                </div>
                <div>
                  <label className="block mb-1 opacity-75">Musical Key</label>
                  <input
                    type="text"
                    value={session.musicalKey}
                    onChange={(e) => mutateSession((p) => ({ ...p, musicalKey: e.target.value }), false)}
                    className="w-full px-2 py-1 rounded bg-zinc-900 border border-zinc-700 text-zinc-100"
                  />
                </div>
              </div>
            </div>
            <div className="flex justify-end">
              <button type="button" onClick={() => setSessionSetupModalOpen(false)} className="px-3 py-1 rounded bg-blue-600 text-white text-xs font-semibold cursor-pointer">Done</button>
            </div>
          </div>
        </ModalBackdrop>
      )}

      {systemUsageModalOpen && (
        <ModalBackdrop onClose={() => setSystemUsageModalOpen(false)}>
          <div className="w-[410px] rounded border p-4 shadow-2xl space-y-3" style={{ background: themePalette.panel, borderColor: themePalette.border }}>
            <h3 className="font-bold text-sm">System Usage &amp; Audio Engine Diagnostics</h3>
            <div className="p-2.5 rounded border space-y-1.5 text-[11px]" style={{ background: themePalette.bgDeep, borderColor: themePalette.border }}>
              <div>Internal Mixing Resolution: <strong>64-Bit Floating Point (Float64)</strong></div>
              <div>Active Sample Rate / H/W Buffer: <strong>{session.sampleRate / 1000} kHz / {session.bufferSize} Samples</strong> ({((session.bufferSize / session.sampleRate) * 1000).toFixed(2)} ms)</div>
              <div>Track Pool Usage: <strong>{counts.audio}/256 Audio · {counts.midi}/256 MIDI · {counts.aux}/128 Aux · {counts.master}/64 Master</strong></div>
              <div className="flex items-center justify-between pt-1">
                <span>Buffer Dropouts (XRUNs): <strong className={xrunCount > 0 ? 'text-red-400' : 'text-emerald-400'}>{xrunCount}</strong></span>
                <button type="button" onClick={() => setXrunCount(0)} className="px-2 py-0.5 rounded bg-zinc-800 cursor-pointer">Reset XRUNs</button>
              </div>
            </div>
            <div className="flex justify-end">
              <button type="button" onClick={() => setSystemUsageModalOpen(false)} className="px-3 py-1 rounded bg-blue-600 text-white text-xs font-semibold cursor-pointer">Close</button>
            </div>
          </div>
        </ModalBackdrop>
      )}

      <DawContextMenuOverlay
        menu={contextMenu}
        onClose={() => setContextMenu(null)}
        panelBg={themePalette.panel}
        borderColor={themePalette.border}
      />

      {/* Bottom Dockable Virtual MIDI Keyboard & Input Quantize Bar */}
      {midiKeyboardOpen && (
        <div
          className="px-3 py-1.5 border-t flex items-center justify-between gap-3 shrink-0"
          style={{ background: themePalette.bgDeep, borderColor: themePalette.borderDark }}
        >
          <div className="flex items-center gap-2 text-[10px] shrink-0">
            <span className="font-bold text-cyan-400">MIDI KEYS</span>
            <button
              type="button"
              onClick={() => setMidiOctave((o) => clamp(o - 1, 1, 7))}
              className="px-1.5 py-0.5 rounded bg-zinc-800 border border-zinc-700 cursor-pointer"
            >
              Oct -
            </button>
            <span className="font-mono font-bold">C{midiOctave}</span>
            <button
              type="button"
              onClick={() => setMidiOctave((o) => clamp(o + 1, 1, 7))}
              className="px-1.5 py-0.5 rounded bg-zinc-800 border border-zinc-700 cursor-pointer"
            >
              Oct +
            </button>
            <label className="opacity-75 ml-1">In Quant:</label>
            <select
              value={inputQuantize}
              onChange={(e) => setInputQuantize(e.target.value as typeof inputQuantize)}
              className="px-1 py-0.5 rounded bg-zinc-900 border border-zinc-700 text-zinc-100 text-[10px]"
            >
              <option value="off">Off</option>
              <option value="1/4">1/4</option>
              <option value="1/8">1/8</option>
              <option value="1/16">1/16</option>
              <option value="1/32">1/32</option>
            </select>
            <button
              type="button"
              onClick={() => setMidiMerge((v) => !v)}
              className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold cursor-pointer ${
                midiMerge ? 'bg-purple-600 text-white border-purple-400' : 'bg-zinc-900 border-zinc-700'
              }`}
            >
              Merge {midiMerge ? 'ON' : 'OFF'}
            </button>
          </div>

          <div className="flex items-stretch h-11 overflow-x-auto select-none">
            {Array.from({ length: 18 }, (_, i) => {
              const pitch = clamp((midiOctave + 1) * 12 + i, 0, 127);
              const name = midiNoteToName(pitch);
              const isBlack = name.includes('#');
              const active = activeMidiPitches.includes(pitch);
              return (
                <button
                  key={pitch}
                  type="button"
                  onMouseDown={() => handleIncomingMidiNoteOn(pitch, 108, 'qwerty')}
                  onMouseUp={() => handleIncomingMidiNoteOff(pitch)}
                  onMouseLeave={() => active && handleIncomingMidiNoteOff(pitch)}
                  onTouchStart={(e) => {
                    e.preventDefault();
                    handleIncomingMidiNoteOn(pitch, 108, 'qwerty');
                  }}
                  onTouchEnd={() => handleIncomingMidiNoteOff(pitch)}
                  className={`border border-zinc-700 rounded-b-sm px-1 flex items-end justify-center pb-0.5 text-[8px] font-mono cursor-pointer ${
                    isBlack
                      ? active
                        ? 'w-5 h-7 -mx-2.5 z-10 bg-cyan-500 text-black'
                        : 'w-5 h-7 -mx-2.5 z-10 bg-zinc-950 text-zinc-400'
                      : active
                        ? 'w-7 h-full bg-cyan-400 text-black font-bold'
                        : 'w-7 h-full bg-zinc-100 text-zinc-800 hover:bg-zinc-200'
                  }`}
                >
                  {name}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => setMidiKeyboardOpen(false)}
            className="px-2 py-1 rounded bg-zinc-800 text-[10px] cursor-pointer shrink-0"
          >
            Hide
          </button>
        </div>
      )}
    </div>
  );
};

const ModalBackdrop: React.FC<{ onClose: () => void; children: React.ReactNode }> = ({ onClose, children }) => (
  <div
    className="fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-4"
    onClick={onClose}
  >
    <div onClick={(e) => e.stopPropagation()}>{children}</div>
  </div>
);

const InsertSlotRow: React.FC<{
  slot: DawInsertSlot;
  themePalette: typeof PT_THEMES.dark;
  onClick: () => void;
  onContextMenu?: (e: React.MouseEvent) => void;
  onBypass: (e: React.MouseEvent) => void;
}> = ({ slot, themePalette, onClick, onContextMenu, onBypass }) => (
  <div
    onClick={onClick}
    onContextMenu={onContextMenu}
    style={{ background: slot.plugin ? (slot.bypassed ? themePalette.bgDeep : '#1e3a8a') : themePalette.slotBg, borderColor: themePalette.border }}
    className="px-1 py-0.5 rounded-sm border flex items-center justify-between gap-1 text-[9px] cursor-pointer hover:border-cyan-400"
  >
    <span className={`truncate ${slot.bypassed ? 'line-through opacity-60' : ''}`}>
      {slot.slotLabel}: {slot.plugin ? slot.plugin.name : '—'}
    </span>
    {slot.plugin && (
      <button
        type="button"
        onClick={onBypass}
        title="Bypass Insert"
        className={`px-1 rounded-xs font-mono text-[8px] cursor-pointer ${
          slot.bypassed ? 'bg-blue-500 text-white' : 'bg-black/40 text-zinc-200'
        }`}
      >
        B
      </button>
    )}
  </div>
);

const DawTrackTimelineLane: React.FC<{
  track: DawTrack;
  rowHeight: number;
  timelineWidth: number;
  pixelsPerSec: number;
  verticalZoom: number;
  scrollLeftPx: number;
  viewportWidth: number;
  buffersMap: Map<string, AudioBuffer>;
  bufferRevision: number;
  selectedClipId: string | null;
  activeTool: DawToolId;
  themePalette: typeof PT_THEMES.dark;
  onSelectTrack: (e: React.MouseEvent) => void;
  onTimelineClick: (sec: number, altKey: boolean) => void;
  onLaneMouseDown: (sec: number, e: React.MouseEvent) => void;
  onLaneContextMenu: (sec: number, e: React.MouseEvent) => void;
  onClipDoubleClick: (clip: DawClip) => void;
  onClipContextMenu: (clip: DawClip, e: React.MouseEvent) => void;
  onClipMouseDown: (clip: DawClip, mode: SmartToolZone, neighborId: string | undefined, e: React.MouseEvent) => void;
  onSwitchPlaylist: (playlistId: string) => void;
  onResizeHandleMouseDown: (e: React.MouseEvent) => void;
}> = ({
  track,
  rowHeight,
  timelineWidth,
  pixelsPerSec,
  verticalZoom,
  scrollLeftPx,
  viewportWidth,
  buffersMap,
  bufferRevision,
  selectedClipId,
  activeTool,
  themePalette,
  onSelectTrack,
  onTimelineClick,
  onLaneMouseDown,
  onLaneContextMenu,
  onClipDoubleClick,
  onClipContextMenu,
  onClipMouseDown,
  onSwitchPlaylist,
  onResizeHandleMouseDown,
}) => {
  const baseH = track.heightPx || DAW_DEFAULT_TRACK_HEIGHT;
  const hasPlaylists = track.trackView === 'playlists' && (track.playlists?.length || 0) > 1;

  return (
    <div
      style={{ height: rowHeight, width: timelineWidth, borderColor: themePalette.border }}
      className="border-b relative flex flex-col"
    >
      <div
        style={{ height: baseH }}
        className={`relative shrink-0 ${activeTool === 'selector' ? 'cursor-text' : activeTool === 'zoomer' ? 'cursor-zoom-in' : ''}`}
        onClick={(e) => {
          onSelectTrack(e);
          const rect = e.currentTarget.getBoundingClientRect();
          const x = e.clientX - rect.left;
          onTimelineClick(Math.max(0, x / pixelsPerSec), e.altKey);
        }}
        onMouseDown={(e) => {
          if (e.target !== e.currentTarget) return;
          const rect = e.currentTarget.getBoundingClientRect();
          const x = e.clientX - rect.left;
          onLaneMouseDown(Math.max(0, x / pixelsPerSec), e);
        }}
        onContextMenu={(e) => {
          if (e.target !== e.currentTarget) return;
          const rect = e.currentTarget.getBoundingClientRect();
          const x = e.clientX - rect.left;
          onLaneContextMenu(Math.max(0, x / pixelsPerSec), e);
        }}
      >
        {track.clips.map((clip) => {
          const leftPx = clip.startSec * pixelsPerSec;
          const widthPx = Math.max(8, clip.durationSec * pixelsPerSec);
          if (leftPx + widthPx < scrollLeftPx - 240 || leftPx > scrollLeftPx + viewportWidth + 240) {
            return null;
          }
          const leftNeighbor = track.clips.find(
            (other) => other.id !== clip.id && Math.abs(other.startSec + other.durationSec - clip.startSec) < 0.08
          );
          const rightNeighbor = track.clips.find(
            (other) => other.id !== clip.id && Math.abs(clip.startSec + clip.durationSec - other.startSec) < 0.08
          );
          return (
            <DawClipWaveformBox
              key={clip.id}
              clip={clip}
              trackColor={track.color}
              rowHeight={baseH}
              leftPx={leftPx}
              widthPx={widthPx}
              pixelsPerSec={pixelsPerSec}
              verticalZoom={verticalZoom}
              scrollLeftPx={scrollLeftPx}
              viewportWidth={viewportWidth}
              buffer={buffersMap.get(clip.bufferKey)}
              bufferRevision={bufferRevision}
              selected={selectedClipId === clip.id}
              activeTool={activeTool}
              hasLeftNeighbor={Boolean(leftNeighbor)}
              hasRightNeighbor={Boolean(rightNeighbor)}
              onDoubleClick={() => onClipDoubleClick(clip)}
              onContextMenu={(e) => onClipContextMenu(clip, e)}
              onMouseDown={(mode, e) => {
                const nId = mode === 'crossfade-left' ? leftNeighbor?.id : mode === 'crossfade-right' ? rightNeighbor?.id : undefined;
                onClipMouseDown(clip, mode, nId, e);
              }}
            />
          );
        })}

        {/* Track Volume Overlay Curve when Track View = Volume */}
        {track.trackView === 'volume' && (
          <div
            className="absolute left-0 right-0 pointer-events-none border-t border-dashed border-sky-400/90 flex items-center"
            style={{
              top: `${clamp(1 - (track.volumeDb + 60) / 72, 0.05, 0.94) * 100}%`,
            }}
          >
            <span className="ml-2 px-1.5 py-0 rounded-xs bg-sky-600/85 text-white font-mono text-[8px] font-bold">
              Vol: {track.volumeDb <= -59 ? '-inf' : `${track.volumeDb.toFixed(1)} dB`}
            </span>
          </div>
        )}
      </div>

      {/* Expanded Secondary Playlist Sub-Lanes */}
      {hasPlaylists && (
        <div className="flex-1 flex flex-col border-t" style={{ borderColor: themePalette.border }}>
          {track.playlists!.slice(1).map((pl) => (
            <div
              key={pl.id}
              onClick={() => onSwitchPlaylist(pl.id)}
              style={{ height: 44, borderColor: themePalette.border }}
              className="relative border-b bg-black/20 hover:bg-black/30 cursor-pointer"
            >
              {pl.clips.map((pc) => {
                const lPx = pc.startSec * pixelsPerSec;
                const wPx = Math.max(8, pc.durationSec * pixelsPerSec);
                if (lPx + wPx < scrollLeftPx - 240 || lPx > scrollLeftPx + viewportWidth + 240) return null;
                return (
                  <div
                    key={pc.id}
                    style={{ left: lPx, width: wPx, top: 3, height: 36, background: `${track.color}44`, borderColor: track.color }}
                    className="absolute rounded-xs border px-1 py-0.5 text-[8px] font-semibold text-white truncate"
                  >
                    {pl.name}: {pc.name}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}

      {/* Bottom-edge Resize Handle aligned across Timeline Lane */}
      <div
        onMouseDown={onResizeHandleMouseDown}
        onClick={(e) => e.stopPropagation()}
        className="absolute left-0 right-0 bottom-0 h-1 cursor-ns-resize hover:bg-sky-400/50 z-10"
        title="Drag bottom edge to resize track height"
      />
    </div>
  );
};

const DawClipWaveformBox: React.FC<{
  clip: DawClip;
  trackColor: string;
  rowHeight: number;
  leftPx: number;
  widthPx: number;
  pixelsPerSec: number;
  verticalZoom: number;
  scrollLeftPx: number;
  viewportWidth: number;
  buffer: AudioBuffer | undefined;
  bufferRevision: number;
  selected: boolean;
  activeTool: DawToolId;
  hasLeftNeighbor: boolean;
  hasRightNeighbor: boolean;
  onDoubleClick: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
  onMouseDown: (mode: SmartToolZone, e: React.MouseEvent) => void;
}> = ({
  clip,
  trackColor,
  rowHeight,
  leftPx,
  widthPx,
  pixelsPerSec,
  verticalZoom,
  scrollLeftPx,
  viewportWidth,
  buffer,
  bufferRevision,
  selected,
  activeTool,
  hasLeftNeighbor,
  hasRightNeighbor,
  onDoubleClick,
  onContextMenu,
  onMouseDown,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [hoverZone, setHoverZone] = useState<SmartToolZone>('move');
  const clipBaseColor = clip.color || trackColor;
  const isMidiClip = clip.kind === 'midi' || (Array.isArray(clip.midiNotes) && clip.bufferKey === '');

  // Render visible window of clip (supports zoom up to 480,000 px/s -> Raw PCM single-sample points!)
  const visibleStartPx = Math.max(0, scrollLeftPx - leftPx - 240);
  const visibleEndPx = Math.min(widthPx, scrollLeftPx + viewportWidth - leftPx + 240);
  const canvasWidthPx = Math.max(16, Math.ceil(visibleEndPx - visibleStartPx));
  const showHeader = rowHeight >= 32;
  const canvasHeightPx = Math.max(8, rowHeight - (showHeader ? 20 : 4));

  const resolveToolZone = (e: React.MouseEvent<HTMLDivElement>): SmartToolZone => {
    if (activeTool === 'trimmer') {
      const rect = e.currentTarget.getBoundingClientRect();
      return e.clientX - rect.left < rect.width * 0.5 ? 'trim-start' : 'trim-end';
    }
    if (activeTool === 'selector') return 'selector';
    if (activeTool === 'grabber') return 'move';
    const rect = e.currentTarget.getBoundingClientRect();
    return detectSmartToolZone({
      relX: e.clientX - rect.left,
      relY: e.clientY - rect.top,
      widthPx: rect.width,
      heightPx: rect.height,
      activeTool,
      hasTouchingLeftClip: hasLeftNeighbor,
      hasTouchingRightClip: hasRightNeighbor,
    }).zone;
  };

  const zoneCursor =
    activeTool === 'zoomer'
      ? 'zoom-in'
      : activeTool === 'scrubber'
        ? 'col-resize'
        : activeTool === 'pencil'
          ? 'crosshair'
          : hoverZone === 'trim-start' || hoverZone === 'trim-end' || hoverZone === 'crossfade-left' || hoverZone === 'crossfade-right'
            ? 'ew-resize'
            : hoverZone === 'fade-in' || hoverZone === 'fade-out'
              ? 'ne-resize'
              : hoverZone === 'selector'
                ? 'text'
                : 'grab';

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (!buffer && !isMidiClip) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(canvasWidthPx * dpr);
    canvas.height = Math.round(canvasHeightPx * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, canvasWidthPx, canvasHeightPx);

    if (isMidiClip) {
      const notes = clip.midiNotes || [];
      ctx.fillStyle = clip.muted ? '#a1a1aa' : '#e0f2fe';
      for (const n of notes) {
        const nx = (n.startSec - clip.offsetSec) * pixelsPerSec - visibleStartPx;
        const nw = Math.max(3, n.durationSec * pixelsPerSec);
        if (nx + nw < 0 || nx > canvasWidthPx) continue;
        const pitchRatio = clamp((108 - n.pitch) / 72, 0.05, 0.92);
        const ny = pitchRatio * (canvasHeightPx - 4);
        ctx.fillRect(nx, ny, nw, Math.max(2.5, Math.min(5, canvasHeightPx / 12)));
      }
      return;
    }

    if (!buffer) return;
    const sr = buffer.sampleRate || 48000;
    const chCount = Math.min(2, buffer.numberOfChannels);
    const chHeight = canvasHeightPx / chCount;
    const samplesPerPx = sr / pixelsPerSec;

    for (let ch = 0; ch < chCount; ch++) {
      const data = buffer.getChannelData(ch);
      const midY = ch * chHeight + chHeight * 0.5;
      const ampScale = chHeight * 0.44 * verticalZoom;

      ctx.strokeStyle = 'rgba(255,255,255,0.14)';
      ctx.beginPath();
      ctx.moveTo(0, midY);
      ctx.lineTo(canvasWidthPx, midY);
      ctx.stroke();

      if (samplesPerPx <= 4.5) {
        ctx.strokeStyle = clip.muted ? '#71717a' : '#e0f2fe';
        ctx.fillStyle = clip.muted ? '#a1a1aa' : '#38bdf8';
        ctx.lineWidth = 1.15;
        ctx.beginPath();
        const startTimeSec = clip.offsetSec + visibleStartPx / pixelsPerSec;
        const endTimeSec = clip.offsetSec + visibleEndPx / pixelsPerSec;
        const iStart = Math.max(0, Math.floor(startTimeSec * sr) - 1);
        const iEnd = Math.min(data.length - 1, Math.ceil(endTimeSec * sr) + 1);
        let first = true;
        const dots: Array<[number, number]> = [];
        for (let i = iStart; i <= iEnd; i++) {
          const tSec = i / sr;
          const px = (tSec - clip.offsetSec) * pixelsPerSec - visibleStartPx;
          const y = clamp(midY - data[i] * ampScale, ch * chHeight + 1, (ch + 1) * chHeight - 1);
          if (first) {
            ctx.moveTo(px, y);
            first = false;
          } else {
            ctx.lineTo(px, y);
          }
          if (samplesPerPx <= 1.2) dots.push([px, y]);
        }
        ctx.stroke();
        if (dots.length > 0 && dots.length <= 2400) {
          for (const [dx, dy] of dots) {
            ctx.beginPath();
            ctx.arc(dx, dy, 2.0, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      } else {
        ctx.fillStyle = clip.muted ? 'rgba(161,161,170,0.45)' : 'rgba(244,244,245,0.88)';
        for (let px = 0; px < canvasWidthPx; px++) {
          const s0Sec = clip.offsetSec + (visibleStartPx + px) / pixelsPerSec;
          const s1Sec = clip.offsetSec + (visibleStartPx + px + 1) / pixelsPerSec;
          const i0 = clamp(Math.floor(s0Sec * sr), 0, data.length - 1);
          const i1 = clamp(Math.ceil(s1Sec * sr), i0 + 1, data.length);
          const stride = Math.max(1, Math.floor((i1 - i0) / 16));
          let mn = 1;
          let mx = -1;
          for (let i = i0; i < i1; i += stride) {
            const v = data[i];
            if (v < mn) mn = v;
            if (v > mx) mx = v;
          }
          const yTop = clamp(midY - mx * ampScale, ch * chHeight + 1, (ch + 1) * chHeight - 1);
          const yBot = clamp(midY - mn * ampScale, ch * chHeight + 1, (ch + 1) * chHeight - 1);
          ctx.fillRect(px, yTop, 1, Math.max(1, yBot - yTop));
        }
      }
    }
  }, [
    buffer,
    bufferRevision,
    canvasHeightPx,
    canvasWidthPx,
    clip.midiNotes,
    clip.muted,
    clip.offsetSec,
    isMidiClip,
    pixelsPerSec,
    verticalZoom,
    visibleEndPx,
    visibleStartPx,
  ]);

  const fadeInPx = Math.min(widthPx * 0.48, (clip.fadeInSec || 0) * pixelsPerSec);
  const fadeOutPx = Math.min(widthPx * 0.48, (clip.fadeOutSec || 0) * pixelsPerSec);

  return (
    <div
      style={{
        left: leftPx,
        width: widthPx,
        height: rowHeight - 4,
        top: 2,
        cursor: zoneCursor,
        borderColor: selected ? '#60a5fa' : '#09090b',
        background: clip.muted ? 'rgba(63,63,70,0.5)' : `${clipBaseColor}33`,
      }}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onDoubleClick();
      }}
      onContextMenu={onContextMenu}
      onMouseMove={(e) => setHoverZone(resolveToolZone(e))}
      onMouseDown={(e) => {
        if (e.button === 2) return;
        const z = resolveToolZone(e);
        onMouseDown(z, e);
      }}
      className={`absolute rounded-sm border overflow-hidden select-none ${selected ? 'ring-1 ring-blue-400' : ''}`}
    >
      {/* Clip Title Header */}
      {showHeader && (
        <div
          className="h-4 px-1.5 flex items-center justify-between text-[9px] font-bold text-white truncate"
          style={{ background: clip.muted ? '#52525b' : clipBaseColor }}
        >
          <span className="truncate">
            {clip.name}
            {clip.muted ? ' (MUTE)' : ''}
            {isMidiClip ? ` · ${(clip.midiNotes || []).length} notes (2xClick Edit)` : ''}
          </span>
          <span className="font-mono opacity-85 ml-1">
            {isMidiClip ? 'MIDI' : clip.channels >= 2 ? 'ST' : 'MN'}
          </span>
        </div>
      )}

      {/* Waveform / MIDI Piano Roll Canvas Positioned in Visible Window */}
      <div className="relative flex-1" style={{ height: canvasHeightPx }}>
        <canvas
          ref={canvasRef}
          style={{ position: 'absolute', left: visibleStartPx, top: 0, width: canvasWidthPx, height: canvasHeightPx }}
        />

        {/* Visual Fade-In / Fade-Out Overlay Shapes */}
        {fadeInPx > 2 && (
          <svg width={fadeInPx} height={canvasHeightPx} className="absolute left-0 top-0 pointer-events-none">
            <polygon points={`0,0 ${fadeInPx},0 0,${canvasHeightPx}`} fill="rgba(15,23,42,0.55)" />
            <line x1="0" y1={canvasHeightPx} x2={fadeInPx} y2="0" stroke="#7dd3fc" strokeWidth="1.2" />
          </svg>
        )}
        {fadeOutPx > 2 && (
          <svg width={fadeOutPx} height={canvasHeightPx} className="absolute right-0 top-0 pointer-events-none">
            <polygon points={`0,0 ${fadeOutPx},0 ${fadeOutPx},${canvasHeightPx}`} fill="rgba(15,23,42,0.55)" />
            <line x1="0" y1="0" x2={fadeOutPx} y2={canvasHeightPx} stroke="#7dd3fc" strokeWidth="1.2" />
          </svg>
        )}
      </div>
    </div>
  );
};
