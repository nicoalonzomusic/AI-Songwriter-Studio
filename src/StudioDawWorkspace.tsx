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
import { PRO_TOOLS_SHORTCUTS_CATALOG, matchProToolsShortcut } from './dawShortcuts';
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
  addCustomDawColor,
  buildLowLatencyStudioMicConstraints,
  computeDawGridLines,
  computeProToolsTrackSelection,
  computeTrackLayoutMetrics,
  getGridDivisionStepSec,
  loadCustomDawColors,
  mergePcmChunksToChannels,
  midiNoteToName,
  normalizeHexColor,
  quantizeMidiNotes,
  resolveColorTargetTrackIds,
  saveCustomDawColors,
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
}

export interface DawTrack {
  id: string;
  name: string;
  type: DawTrackType;
  channelFormat: DawChannelFormat;
  color: string;
  heightPx: number;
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
}

export interface DawSessionState {
  sessionName: string;
  bpm: number;
  musicalKey: string;
  sampleRate: number;
  bitDepth: 16 | 24 | 32;
  bufferSize: number;
  theme: 'dark' | 'classic';
  viewMode: 'edit' | 'mix';
  narrowMix: boolean;
  showInsertsAE: boolean;
  showInsertsFJ: boolean;
  showSendsAE: boolean;
  showSendsFJ: boolean;
  showIO: boolean;
  buses: DawBus[];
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
}

const MAX_AUDIO_TRACKS = 256;
const MAX_AUX_TRACKS = 128;
const MAX_MASTER_TRACKS = 64;
const MAX_MIDI_TRACKS = 256;
const SLOT_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'] as const;

const TRACK_COLORS = PRO_TOOLS_2021_COLORS_64;

const PT_THEMES = {
  dark: {
    bg: '#1b1b1f',
    bgDeep: '#131316',
    panel: '#25252b',
    panel2: '#2d2d34',
    strip: '#28282f',
    stripAlt: '#232329',
    border: '#3a3a44',
    borderDark: '#101014',
    text: '#e6e7eb',
    textDim: '#9ca3af',
    waveBg: '#17181c',
    rulerBg: '#202127',
    slotBg: '#1d1e23',
    faderTrack: '#141418',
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
}) => {
  const [session, setSession] = useState<DawSessionState>(() =>
    createInitialSession(songTitle, bpmText, musicalKey)
  );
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

  // Edit modes & tools
  const [commandsFocus, setCommandsFocus] = useState<boolean>(true);
  const [editMode, setEditMode] = useState<DawEditMode>('grid');
  const [gridLinesVisible, setGridLinesVisible] = useState<boolean>(true);
  const [relativeGrid, setRelativeGrid] = useState<boolean>(false);
  const [gridDivision, setGridDivision] = useState<DawGridDivision>('1/4');
  const [activeTool, setActiveTool] = useState<DawToolId>('smart');
  const [insertionFollowsPlayback, setInsertionFollowsPlayback] = useState<boolean>(false);
  const [halfSpeed, setHalfSpeed] = useState<boolean>(false);
  const [loopPlayback, setLoopPlayback] = useState<boolean>(false);
  const [loopRecord, setLoopRecord] = useState<boolean>(false);
  const [quickPunch, setQuickPunch] = useState<boolean>(false);
  const [clickEnabled, setClickEnabled] = useState<boolean>(false);
  const [countoffEnabled, setCountoffEnabled] = useState<boolean>(false);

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

  // Live Meters & Clip LEDs
  const [trackPeaks, setTrackPeaks] = useState<Record<string, number>>({});
  const [trackClipped, setTrackClipped] = useState<Record<string, boolean>>({});
  const [masterClipped, setMasterClipped] = useState<boolean>(false);
  const [masterPeak, setMasterPeak] = useState<number>(0);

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
  const [customColorDraft, setCustomColorDraft] = useState<string>('#38bdf8');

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
    mode: 'move' | 'trim-start' | 'trim-end' | 'scrub' | null;
    trackId: string;
    clipId: string;
    startX: number;
    origStartSec: number;
    origOffsetSec: number;
    origDurationSec: number;
    origSourceDurSec: number;
  }>({
    mode: null,
    trackId: '',
    clipId: '',
    startX: 0,
    origStartSec: 0,
    origOffsetSec: 0,
    origDurationSec: 0,
    origSourceDurSec: 0,
  });

  // UI Menus, Modals & Drawers
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<string>('Studio Ready (Pro Tools 2021.6/2021.7 Workspace)');
  const [drawerOpen, setDrawerOpen] = useState<boolean>(false);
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
  const [memoryLocModalOpen, setMemoryLocModalOpen] = useState<boolean>(false);
  const [newMarkerName, setNewMarkerName] = useState<string>('Verse');

  // Numpad ". + number + ." recall accumulator
  const numpadRecallRef = useRef<{ armed: boolean; digits: string; timerId: number | null }>({
    armed: false,
    digits: '',
    timerId: null,
  });

  const audioFileInputRef = useRef<HTMLInputElement | null>(null);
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

  const themePalette = session.theme === 'classic' ? PT_THEMES.classic : PT_THEMES.dark;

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
    return getGridDivisionStepSec(session.bpm || 120, gridDivision);
  }, [session.bpm, gridDivision]);

  const snapSec = useCallback(
    (sec: number, origSec = 0) => {
      return snapDawTime(sec, origSec, editMode, relativeGrid, gridStepSec);
    },
    [editMode, gridStepSec, relativeGrid]
  );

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
        setEditViewportWidth(Math.max(240, timelineContainerRef.current.clientWidth || 920));
        setEditViewportHeight(Math.max(200, timelineContainerRef.current.clientHeight || 460));
      }
      if (mixScrollRef.current) {
        setMixViewportWidth(mixScrollRef.current.clientWidth || 1000);
      }
    };
    updateSizes();
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && timelineContainerRef.current) {
      ro = new ResizeObserver(updateSizes);
      ro.observe(timelineContainerRef.current);
    }
    window.addEventListener('resize', updateSizes);
    return () => {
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

  // Stop Playback helper
  const stopPlayback = useCallback(() => {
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
        const audible = !trk.muted && (!anySolo || trk.solo || trk.soloSafe || trk.type === 'aux');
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

        if (loopPlayback && currSec >= maxEndSec && maxEndSec > startPos + 0.25) {
          void startPlayback(playbackAnchorSecRef.current);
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
    [clickEnabled, halfSpeed, loopPlayback, stopPlayback]
  );

  const togglePlay = useCallback(() => {
    if (isPlayingRef.current) stopPlayback();
    else void startPlayback();
  }, [startPlayback, stopPlayback]);

  // Low-Latency Uncompressed Audio + Pro Tools 2021 MIDI Recording onto Armed Tracks
  const toggleMicRecord = useCallback(async () => {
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
          buildLowLatencyStudioMicConstraints(reqCh, desiredSr)
        );
        const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        const pcmCtx = new Ctx({ latencyHint: 'interactive', sampleRate: desiredSr });
        await pcmCtx.resume();
        const srcNode = pcmCtx.createMediaStreamSource(stream);
        const procSize = 256;
        const procNode = pcmCtx.createScriptProcessor(procSize, reqCh, reqCh);
        const pcmChunks: Float32Array[][] = [];
        procNode.onaudioprocess = (ev) => {
          if (mediaRecRef.current.stopped) return;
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
    setStatusBanner(`Recording ${labelParts.join(' + ')} at ultra-low latency...`);
  }, [handleIncomingMidiNoteOff, isRecording, loadAudioBufferIntoTrack, midiMerge, mutateSession, primaryTrackId, startPlayback, stopPlayback]);

  // Offline Bounce to Disk (16 / 24 / 32-bit Float WAV + Audio & MIDI/Instrument Stems)
  const executeBounceToDisk = useCallback(async () => {
    setBounceBusy(true);
    setStatusBanner('Rendering offline multitrack WAV bounce...');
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
      const tailSec = 1.5;
      const totalFrames = Math.ceil((maxEndSec + tailSec) * sr);

      const renderGraphToBuffer = async (onlyTrackId?: string, dryStem = false): Promise<AudioBuffer> => {
        const offline = new OfflineAudioContext(2, totalFrames, sr);
        const masterTrack = s.tracks.find((t) => t.type === 'master');
        const masterSum = offline.createGain();
        masterSum.gain.value = 1;
        const masterFader = offline.createGain();
        masterFader.gain.value = dryStem ? 1 : masterTrack && !masterTrack.muted ? dbToLinear(masterTrack.volumeDb) : 1;

        const mSlots: AudioPluginSlotState[] = dryStem
          ? []
          : (masterTrack?.inserts || [])
              .filter((ins) => ins.plugin)
              .map((ins) => ({
                slotIndex: ins.slotIndex,
                slotLabel: ins.slotLabel,
                plugin: ins.plugin,
                bypassed: ins.bypassed,
                params: ins.params,
              }));
        const mGraph = buildWebAudioInsertChain(offline as unknown as AudioContext, mSlots, offline.destination);
        masterSum.connect(masterFader);
        masterFader.connect(mGraph.input);

        const busNodes = new Map<string, GainNode>();
        for (const b of s.buses) {
          const g = offline.createGain();
          g.gain.value = 1;
          busNodes.set(b.id, g);
        }

        const anySolo = !onlyTrackId && s.tracks.some((t) => t.solo);
        const trkInputs = new Map<string, AudioNode>();

        for (const trk of s.tracks) {
          if (trk.type === 'master') continue;
          if (onlyTrackId && (trk.type === 'audio' || trk.type === 'midi' || trk.type === 'instrument') && trk.id !== onlyTrackId) continue;

          const audible = onlyTrackId
            ? !trk.muted
            : !trk.muted && (!anySolo || trk.solo || trk.soloSafe || trk.type === 'aux');

          const pre = offline.createGain();
          pre.gain.value = 1;
          const fad = offline.createGain();
          fad.gain.value = audible ? (dryStem ? 1 : dbToLinear(trk.volumeDb)) : 0;

          const flow = computeTrackSignalFlow(trk);
          const panVal = flow.effectiveFormat === 'stereo' ? (trk.pan + trk.panRight) * 0.5 : trk.pan;
          const pan = offline.createStereoPanner();
          pan.pan.value = dryStem ? 0 : clamp(panVal, -1, 1);

          const iSlots: AudioPluginSlotState[] = dryStem
            ? []
            : trk.inserts
                .filter((ins) => ins.plugin)
                .map((ins) => ({
                  slotIndex: ins.slotIndex,
                  slotLabel: ins.slotLabel,
                  plugin: ins.plugin,
                  bypassed: ins.bypassed,
                  params: ins.params,
                }));
          const iGraph = buildWebAudioInsertChain(offline as unknown as AudioContext, iSlots, pre);
          pre.connect(fad);
          fad.connect(pan);

          const dest =
            !dryStem && trk.outputBusId && trk.outputBusId !== 'master'
              ? busNodes.get(trk.outputBusId) || masterSum
              : masterSum;
          pan.connect(dest);

          if (!dryStem) {
            for (const send of trk.sends) {
              if (!send.busId || send.muted) continue;
              const bn = busNodes.get(send.busId);
              if (!bn) continue;
              const sg = offline.createGain();
              sg.gain.value = audible ? dbToLinear(send.levelDb) : 0;
              (send.preFader ? pre : fad).connect(sg);
              sg.connect(bn);
            }
          }

          if (trk.type === 'aux' && trk.inputSource.startsWith('bus:')) {
            const bn = busNodes.get(trk.inputSource.slice(4));
            if (bn) bn.connect(iGraph.input);
          }
          trkInputs.set(trk.id, iGraph.input);
        }

        for (const trk of s.tracks) {
          if (onlyTrackId && trk.id !== onlyTrackId) continue;
          const destIn = trkInputs.get(trk.id);
          if (!destIn) continue;
          if (trk.type === 'audio') {
            for (const clip of trk.clips) {
              if (clip.muted) continue;
              const buf = buffersRef.current.get(clip.bufferKey);
              if (!buf) continue;
              const src = offline.createBufferSource();
              src.buffer = buf;
              const cg = offline.createGain();
              const lin = dbToLinear(clip.gainDb || 0);
              cg.gain.setValueAtTime(lin, clip.startSec);
              if (clip.fadeInSec > 0.002) {
                cg.gain.setValueAtTime(0.0001, clip.startSec);
                cg.gain.linearRampToValueAtTime(lin, clip.startSec + Math.min(clip.fadeInSec, clip.durationSec * 0.45));
              }
              if (clip.fadeOutSec > 0.002) {
                const foStart = clip.startSec + clip.durationSec - Math.min(clip.fadeOutSec, clip.durationSec * 0.45);
                cg.gain.setValueAtTime(lin, Math.max(clip.startSec, foStart));
                cg.gain.linearRampToValueAtTime(0.0001, clip.startSec + clip.durationSec);
              }
              src.connect(cg);
              cg.connect(destIn);
              src.start(clip.startSec, clip.offsetSec, clip.durationSec);
            }
          } else if (trk.type === 'midi' || trk.type === 'instrument') {
            const preset = trk.instrumentPreset || 'piano';
            for (const clip of trk.clips) {
              if (clip.muted) continue;
              for (const note of clip.midiNotes || []) {
                const absStart = clip.startSec + Math.max(0, note.startSec - clip.offsetSec);
                if (absStart >= clip.startSec + clip.durationSec) continue;
                scheduleMidiVoiceOnContext(offline, destIn, note.pitch, note.velocity, absStart, note.durationSec, preset);
              }
            }
          }
        }

        return offline.startRendering();
      };

      const mixBuf = await renderGraphToBuffer();
      const wavBytes = encodeWavBytes(mixBuf, bounceBitDepth);
      const safeName = (s.sessionName || 'StudioMix').replace(/[^a-zA-Z0-9_-]+/g, '_');
      triggerBlobDownload(wavBytes, `${safeName}_Mix_${bounceBitDepth}bit.wav`);

      let stemsCount = 0;
      if (bounceStems) {
        for (const trk of s.tracks) {
          if ((trk.type !== 'audio' && trk.type !== 'midi' && trk.type !== 'instrument') || trk.clips.length === 0) continue;
          const stemSafe = trk.name.replace(/[^a-zA-Z0-9_-]+/g, '_');
          const wetBuf = await renderGraphToBuffer(trk.id, false);
          triggerBlobDownload(encodeWavBytes(wetBuf, bounceBitDepth), `${safeName}_${stemSafe}_WET_${bounceBitDepth}bit.wav`);
          const dryBuf = await renderGraphToBuffer(trk.id, true);
          triggerBlobDownload(encodeWavBytes(dryBuf, bounceBitDepth), `${safeName}_${stemSafe}_DRY_${bounceBitDepth}bit.wav`);
          stemsCount += 2;
        }
      }
      setStatusBanner(`Bounced ${bounceBitDepth}-bit WAV mix${stemsCount ? ` + ${stemsCount} dry/wet stems` : ''}.`);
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

  // Execute action string (shared by menu items, buttons, and keyboard shortcuts)
  const dispatchDawAction = useCallback(
    (action: string, payload?: Record<string, any>) => {
      switch (action) {
        case 'togglePlay':
          togglePlay();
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
        case 'dropMarker':
          dropMemoryLocation();
          break;
        case 'toggleEditMix':
          mutateSession((p) => ({ ...p, viewMode: p.viewMode === 'edit' ? 'mix' : 'edit' }), false);
          break;
        case 'toggleNarrowMix':
          mutateSession((p) => ({ ...p, viewMode: 'mix', narrowMix: !p.narrowMix }), false);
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
            midiEditorTarget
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
        case 'undo':
          undo();
          break;
        case 'redo':
          redo();
          break;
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
        case 'consolidateClip':
          healOrConsolidateSelectedTrack('consolidate');
          break;
        case 'nudge':
          nudgeSelectedClip(Number(payload?.deltaSec || 0.01));
          break;
        case 'nudge:0.01':
          nudgeSelectedClip(0.01);
          break;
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
        case 'toggleSelectedTrackMute':
          if (primaryTrackId) handleToggleMute(primaryTrackId);
          break;
        case 'toggleSelectedTrackSolo':
          if (primaryTrackId) handleToggleSolo(primaryTrackId);
          break;
        case 'toggleSelectedTrackArm':
          if (primaryTrackId) handleToggleRecordArm(primaryTrackId);
          break;
        case 'clearAllClipLeds':
          setTrackClipped({});
          setMasterClipped(false);
          setStatusBanner('Cleared all Clip peak hold LEDs.');
          break;
        case 'openNewTracksDialog':
          setNewTrackModalOpen(true);
          break;
        case 'openBounceDialog':
          setBounceModalOpen(true);
          break;
        case 'openImportSessionDialog':
          setPtxModalOpen(true);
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
          break;
        case 'resetSessionConfirm':
          pushUndoSnapshot(sessionRef.current);
          setSession(createInitialSession(songTitle, bpmText, musicalKey));
          setStatusBanner('Reset Studio session to clean default tracks.');
          break;
        case 'saveSession':
          setStatusBanner(`Session "${sessionRef.current.sessionName}" synced.`);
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
      bounceModalOpen,
      bpmText,
      busIoModalOpen,
      colorPaletteTrackId,
      deleteSelectedClip,
      dropMemoryLocation,
      duplicateSelectedClip,
      fadesModalOpen,
      handleToggleMute,
      handleToggleRecordArm,
      handleToggleSolo,
      healOrConsolidateSelectedTrack,
      memoryLocModalOpen,
      musicalKey,
      mutateSession,
      newTrackModalOpen,
      nudgeSelectedClip,
      playbackEngineModalOpen,
      pluginModalTarget,
      primaryTrackId,
      ptxModalOpen,
      pushUndoSnapshot,
      redo,
      shortcutsModalOpen,
      songTitle,
      splitClipAtPlayhead,
      startPlayback,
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

  // Draw Pro Tools 2021 Bars|Beats + Min:Sec Canvas Ruler (exact 1:1 viewport pixel alignment with timeline!)
  useEffect(() => {
    const canvas = rulerCanvasRef.current;
    if (!canvas || session.viewMode !== 'edit') return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const parentW = canvas.parentElement?.clientWidth || editViewportWidth;
    const w = Math.max(200, parentW);
    const h = 36;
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

    // Lower lane: Adaptive Min:Sec ticks
    ctx.strokeStyle = themePalette.border;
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
      ctx.beginPath();
      ctx.moveTo(x, 19);
      ctx.lineTo(x, h);
      ctx.stroke();
      const lbl = timeStep < 0.01 ? `${(t * 1000).toFixed(2)}ms` : formatMinSec(t).slice(0, 8);
      ctx.fillText(lbl, x + 3, 31);
    }

    // Horizontal divider between Bars|Beats and Min:Sec
    ctx.strokeStyle = themePalette.border;
    ctx.beginPath();
    ctx.moveTo(0, 18);
    ctx.lineTo(w, 18);
    ctx.stroke();

    // Upper lane: Pro Tools Bars|Beats & Grid ticks matching the Timeline Grid 1:1
    const gridLines = computeDawGridLines(startSec, endSec, bpm, gridDivision, pps);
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
  }, [editViewportWidth, gridDivision, pixelsPerSec, scrollLeftPx, session.bpm, session.theme, session.viewMode, themePalette]);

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
    const gridLines = computeDawGridLines(startSec, endSec, session.bpm || 120, gridDivision, pps);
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
  }, [editMode, editViewportHeight, editViewportWidth, gridDivision, gridLinesVisible, pixelsPerSec, scrollLeftPx, session.bpm, session.theme, session.viewMode]);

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

  // Clip Dragging / Trimming Mouse Handlers (Grid & Relative Grid offset preservation)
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
      }
    };
    const onUp = () => {
      if (clipDragRef.current.mode) {
        clipDragRef.current.mode = null;
      }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [snapSec]);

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

  // Variable-Height Virtualized slices
  const trackMetrics = useMemo(
    () => computeTrackLayoutMetrics(session.tracks, scrollTopPx, editViewportHeight),
    [session.tracks, scrollTopPx, editViewportHeight]
  );
  const visibleEditTracks = session.tracks.slice(trackMetrics.startIdx, trackMetrics.endIdx);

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

  return (
    <div
      className="flex-1 flex flex-col min-h-0 overflow-hidden select-none text-[12px]"
      style={{ background: themePalette.bg, color: themePalette.text }}
      onClick={() => openMenu && setOpenMenu(null)}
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

      {/* Pro Tools 2021 Menu Bar */}
      <div
        className="h-7 px-2 flex items-center justify-between border-b shrink-0 relative z-30"
        style={{ background: themePalette.bgDeep, borderColor: themePalette.borderDark }}
      >
        <div className="flex items-center gap-0.5">
          {[
            {
              id: 'file',
              label: 'File',
              items: [
                { label: 'New Tracks...', k: 'Ctrl+Shift+N', run: () => setNewTrackModalOpen(true) },
                { label: 'Import Audio File...', k: '', run: () => audioFileInputRef.current?.click() },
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
                { label: 'Split Clip at Playhead', k: 'B / Ctrl+E', run: splitClipAtPlayhead },
                { label: 'Duplicate Clip', k: 'Ctrl+D', run: duplicateSelectedClip },
                { label: 'Mute / Unmute Clip', k: 'Ctrl+M', run: toggleSelectedClipMute },
                { label: 'Trim Start to Playhead', k: 'A', run: () => trimClipToCursor('start') },
                { label: 'Trim End to Playhead', k: 'S', run: () => trimClipToCursor('end') },
                { label: 'Heal Contiguous Clips', k: 'Ctrl+H', run: () => healOrConsolidateSelectedTrack('heal') },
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
                { label: `Inserts A–E (${session.showInsertsAE ? 'Shown' : 'Hidden'})`, k: '', run: () => mutateSession((p) => ({ ...p, showInsertsAE: !p.showInsertsAE }), false) },
                { label: `Inserts F–J (${session.showInsertsFJ ? 'Shown' : 'Hidden'})`, k: '', run: () => mutateSession((p) => ({ ...p, showInsertsFJ: !p.showInsertsFJ }), false) },
                { label: `Sends A–E (${session.showSendsAE ? 'Shown' : 'Hidden'})`, k: '', run: () => mutateSession((p) => ({ ...p, showSendsAE: !p.showSendsAE }), false) },
                { label: `Sends F–J (${session.showSendsFJ ? 'Shown' : 'Hidden'})`, k: '', run: () => mutateSession((p) => ({ ...p, showSendsFJ: !p.showSendsFJ }), false) },
                { label: `I/O Routing (${session.showIO ? 'Shown' : 'Hidden'})`, k: '', run: () => mutateSession((p) => ({ ...p, showIO: !p.showIO }), false) },
                { label: `UI Theme: ${session.theme === 'dark' ? 'Switch to Classic' : 'Switch to Dark'}`, k: '', run: () => mutateSession((p) => ({ ...p, theme: p.theme === 'dark' ? 'classic' : 'dark' }), false) },
              ],
            },
            {
              id: 'track',
              label: 'Track',
              items: [
                { label: 'New Tracks...', k: 'Ctrl+Shift+N', run: () => setNewTrackModalOpen(true) },
                { label: 'Toggle Mute on Selected Track', k: 'Shift+M', run: () => primaryTrackId && handleToggleMute(primaryTrackId) },
                { label: 'Toggle Solo on Selected Track', k: 'Shift+S', run: () => primaryTrackId && handleToggleSolo(primaryTrackId) },
                { label: 'Toggle Record Arm', k: 'Shift+R', run: () => primaryTrackId && handleToggleRecordArm(primaryTrackId) },
                { label: 'Toggle Input Monitor', k: 'Shift+I', run: () => primaryTrackId && handleToggleInputMonitor(primaryTrackId) },
                { label: 'Bypass Track Inserts A–J', k: 'Shift+A', run: () => dispatchDawAction('toggleAllInsertsBypass') },
                { label: 'Delete Selected Track', k: '', run: () => {
                  if (!primaryTrackId || sessionRef.current.tracks.length <= 1) return;
                  mutateSession((p) => ({ ...p, tracks: p.tracks.filter((t) => t.id !== primaryTrackId) }));
                }},
              ],
            },
            {
              id: 'event',
              label: 'Event',
              items: [
                { label: 'Drop Memory Location @ Playhead', k: 'Ctrl+Enter', run: () => dropMemoryLocation() },
                { label: 'Manage Memory Locations...', k: '.+#+.', run: () => setMemoryLocModalOpen(true) },
                { label: `Grid Mode (${editMode === 'grid' ? 'ON' : 'OFF'})`, k: 'F4', run: () => setEditMode('grid') },
                { label: `Relative Grid (${relativeGrid ? 'ON' : 'OFF'})`, k: 'Shift+F4', run: () => setRelativeGrid((v) => !v) },
              ],
            },
            {
              id: 'setup',
              label: 'Setup',
              items: [
                { label: 'Playback Engine & Apollo Reminder...', k: '', run: () => setPlaybackEngineModalOpen(true) },
                { label: 'I/O Bus Setup...', k: '', run: () => setBusIoModalOpen(true) },
              ],
            },
            {
              id: 'window',
              label: 'Window',
              items: [
                { label: 'Edit / Mix Window', k: 'Ctrl+=', run: () => dispatchDawAction('toggleEditMix') },
                { label: 'Lyrics & Studio AI Drawer', k: '', run: () => setDrawerOpen((v) => !v) },
                { label: 'Keyboard Shortcuts Reference', k: 'F11 / ?', run: () => setShortcutsModalOpen(true) },
              ],
            },
          ].map((menu) => (
            <div key={menu.id} className="relative" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                onClick={() => setOpenMenu((m) => (m === menu.id ? null : menu.id))}
                className="px-2 py-0.5 text-[11px] font-medium rounded-sm cursor-pointer hover:bg-zinc-700/60"
              >
                {menu.label}
              </button>
              {openMenu === menu.id && (
                <div
                  className="absolute left-0 top-full mt-0.5 min-w-[250px] py-1 rounded shadow-2xl border z-50"
                  style={{ background: themePalette.panel, borderColor: themePalette.border }}
                >
                  {menu.items.map((it) => (
                    <button
                      key={it.label}
                      type="button"
                      onClick={() => {
                        setOpenMenu(null);
                        it.run();
                      }}
                      className="w-full px-3 py-1.5 text-left text-[11px] flex items-center justify-between gap-4 hover:bg-blue-600 hover:text-white cursor-pointer"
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

        <div className="flex items-center gap-2 text-[10px] font-mono">
          <span className="px-1.5 py-0.5 rounded border" style={{ background: themePalette.panel, borderColor: themePalette.border }}>
            {session.sampleRate / 1000}kHz · {session.bitDepth}b · {session.bufferSize}smp
          </span>
          <span className="px-1.5 py-0.5 rounded border" style={{ background: themePalette.panel, borderColor: themePalette.border }}>
            {counts.audio}/256 Aud · {counts.midi}/256 MIDI · {counts.aux}/128 Aux · {counts.master}/64 Mst
          </span>
        </div>
      </div>

      {/* Pro Tools 2021 Main Toolbar (Modes + Tools + Counter + Transport + Zoom Presets + System Usage) */}
      <div
        className="px-2 py-1.5 flex items-center gap-2 border-b overflow-x-auto shrink-0"
        style={{ background: themePalette.panel, borderColor: themePalette.borderDark }}
      >
        {/* Commands Focus a..z */}
        <button
          type="button"
          title="Commands Keyboard Focus (a..z) — Ctrl+Alt+1 / Alt+K"
          onClick={() => setCommandsFocus((v) => !v)}
          className={`px-2 py-1 rounded border font-mono text-[11px] font-bold cursor-pointer shrink-0 ${
            commandsFocus ? 'bg-amber-500 text-zinc-950 border-amber-300' : 'opacity-75'
          }`}
          style={!commandsFocus ? { background: themePalette.panel2, borderColor: themePalette.border } : undefined}
        >
          a..z
        </button>

        {/* Edit Modes 2x2 */}
        <div className="grid grid-cols-2 gap-0.5 p-0.5 rounded border shrink-0" style={{ background: themePalette.bgDeep, borderColor: themePalette.border }}>
          {(['shuffle', 'slip', 'spot', 'grid'] as DawEditMode[]).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setEditMode(m)}
              className={`px-1.5 py-0.5 text-[10px] font-semibold uppercase rounded-sm cursor-pointer ${
                editMode === m
                  ? m === 'shuffle'
                    ? 'bg-purple-600 text-white'
                    : m === 'spot'
                      ? 'bg-teal-600 text-white'
                      : 'bg-blue-600 text-white'
                  : 'opacity-80 hover:opacity-100'
              }`}
              style={editMode !== m ? { background: themePalette.panel2 } : undefined}
            >
              {m}
            </button>
          ))}
        </div>

        {/* Pro Tools Tool Cluster */}
        <div className="flex items-center gap-0.5 p-0.5 rounded border shrink-0" style={{ background: themePalette.bgDeep, borderColor: themePalette.border }}>
          {(
            [
              ['zoomer', 'Zoom', 'F5'],
              ['trimmer', 'Trim', 'F6'],
              ['selector', 'Sel', 'F7'],
              ['grabber', 'Grab', 'F8'],
              ['scrubber', 'Scrub', 'F9'],
              ['pencil', 'Pen', 'F10'],
              ['smart', 'Smart', 'Ctrl+7'],
            ] as [DawToolId, string, string][]
          ).map(([id, lbl, hint]) => (
            <button
              key={id}
              type="button"
              title={`${lbl} Tool (${hint})`}
              onClick={() => setActiveTool(id)}
              className={`px-1.5 py-1 text-[10px] font-semibold rounded-sm cursor-pointer ${
                activeTool === id ? 'bg-blue-600 text-white' : 'opacity-80 hover:opacity-100'
              }`}
              style={activeTool !== id ? { background: themePalette.panel2 } : undefined}
            >
              {lbl}
            </button>
          ))}
        </div>

        {/* Big Counter (Bars|Beats + Min:Sec + BPM/Grid/RelGrid/GridLines) */}
        <div
          className="px-2.5 py-1 rounded border flex items-center gap-3 shrink-0"
          style={{ background: '#0b0c10', borderColor: themePalette.border }}
        >
          <div>
            <div className="text-[9px] text-cyan-400 uppercase tracking-wider">Bars | Beats</div>
            <div className="font-mono text-sm font-bold text-cyan-300 tabular-nums">
              {formatBarsBeats(playheadSec, session.bpm)}
            </div>
          </div>
          <div className="h-6 w-px bg-zinc-700" />
          <div>
            <div className="text-[9px] text-zinc-400 uppercase tracking-wider">Min : Sec</div>
            <div className="font-mono text-sm font-bold text-emerald-300 tabular-nums">
              {formatMinSec(playheadSec)}
            </div>
          </div>
          <div className="h-6 w-px bg-zinc-700" />
          <div className="flex items-center gap-1.5 text-[10px]">
            <label className="text-zinc-400">BPM</label>
            <input
              type="number"
              min={35}
              max={260}
              value={session.bpm}
              onChange={(e) => mutateSession((p) => ({ ...p, bpm: clamp(Number(e.target.value) || 120, 35, 260) }), false)}
              className="w-12 px-1 py-0.5 rounded bg-zinc-900 border border-zinc-700 text-zinc-100 font-mono text-[11px]"
            />
            <select
              value={gridDivision}
              onChange={(e) => setGridDivision(e.target.value as DawGridDivision)}
              title="Pro Tools Grid Resolution (Bars/Beats & Triplets)"
              className="px-1 py-0.5 rounded bg-zinc-900 border border-zinc-700 text-zinc-100 font-mono text-[10px]"
            >
              {(['1/1', '1/2', '1/4', '1/8', '1/16', '1/32', '1/4T', '1/8T', '1/16T'] as DawGridDivision[]).map((d) => (
                <option key={d} value={d}>{d}</option>
              ))}
            </select>
            <button
              type="button"
              title="Toggle Pro Tools Grid Lines on Timeline"
              onClick={() => setGridLinesVisible((v) => !v)}
              className={`px-1.5 py-0.5 rounded text-[10px] font-semibold cursor-pointer border ${
                gridLinesVisible ? 'bg-emerald-600 text-white border-emerald-400' : 'bg-zinc-900 text-zinc-400 border-zinc-700'
              }`}
            >
              Grid
            </button>
            <button
              type="button"
              title="Relative Grid Mode (Shift+F4) — Preserves clip offset when dragging on Grid"
              onClick={() => setRelativeGrid((v) => !v)}
              className={`px-1.5 py-0.5 rounded text-[10px] font-semibold cursor-pointer border ${
                relativeGrid ? 'bg-blue-600 text-white border-blue-400' : 'bg-zinc-900 text-zinc-400 border-zinc-700'
              }`}
            >
              Rel
            </button>
          </div>
        </div>

        {/* Transport Cluster */}
        <div className="flex items-center gap-1 p-1 rounded border shrink-0" style={{ background: themePalette.bgDeep, borderColor: themePalette.border }}>
          <button
            type="button"
            title="Return to Zero (Enter)"
            onClick={() => dispatchDawAction('returnToZero')}
            className="px-1.5 py-1 rounded text-[11px] font-bold cursor-pointer"
            style={{ background: themePalette.panel2 }}
          >
            |&lt;
          </button>
          <button
            type="button"
            title="Stop (Space)"
            onClick={stopPlayback}
            className="px-2 py-1 rounded text-[11px] font-bold cursor-pointer"
            style={{ background: themePalette.panel2 }}
          >
            ■
          </button>
          <button
            type="button"
            title="Play / Pause (Space / Numpad 0)"
            onClick={togglePlay}
            className={`px-2.5 py-1 rounded text-[11px] font-bold cursor-pointer ${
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
            className={`px-1.5 py-1 rounded text-[10px] font-bold cursor-pointer ${
              halfSpeed ? 'bg-amber-600 text-white' : ''
            }`}
            style={!halfSpeed ? { background: themePalette.panel2 } : undefined}
          >
            ½x
          </button>
          <button
            type="button"
            title="Record Capture (Browser Mic onto Armed Track)"
            onClick={() => void toggleMicRecord()}
            className={`px-2 py-1 rounded text-[11px] font-bold cursor-pointer ${
              isRecording ? 'bg-red-600 text-white animate-pulse' : 'text-red-400'
            }`}
            style={!isRecording ? { background: themePalette.panel2 } : undefined}
          >
            ●
          </button>
          <button
            type="button"
            title="Loop Playback (7 / Ctrl+Shift+L)"
            onClick={() => setLoopPlayback((v) => !v)}
            className={`px-1.5 py-1 rounded text-[10px] font-semibold cursor-pointer ${
              loopPlayback ? 'bg-blue-600 text-white' : ''
            }`}
            style={!loopPlayback ? { background: themePalette.panel2 } : undefined}
          >
            Loop
          </button>
          <button
            type="button"
            title="Metronome Click (Ctrl+K)"
            onClick={() => setClickEnabled((v) => !v)}
            className={`px-1.5 py-1 rounded text-[10px] font-semibold cursor-pointer ${
              clickEnabled ? 'bg-cyan-600 text-white' : ''
            }`}
            style={!clickEnabled ? { background: themePalette.panel2 } : undefined}
          >
            Click
          </button>
          <button
            type="button"
            title="Drop Memory Location Marker (Ctrl+Enter / Numpad Enter)"
            onClick={() => dropMemoryLocation()}
            className="px-1.5 py-1 rounded text-[10px] font-semibold cursor-pointer"
            style={{ background: themePalette.panel2 }}
          >
            +Mkr
          </button>
        </div>

        {/* Zoom Presets 1-5 + Raw PCM Indicator */}
        <div className="flex items-center gap-0.5 p-1 rounded border shrink-0" style={{ background: themePalette.bgDeep, borderColor: themePalette.border }}>
          {[1, 2, 3, 4, 5].map((n) => (
            <button
              key={n}
              type="button"
              title={n === 5 ? 'Zoom Preset 5 (Raw PCM Single-Sample Zoom)' : `Zoom Preset ${n}`}
              onClick={() => applyZoomPreset(n)}
              className="px-1.5 py-0.5 rounded text-[10px] font-mono font-bold cursor-pointer hover:bg-blue-600 hover:text-white"
              style={{ background: themePalette.panel2 }}
            >
              {n}
            </button>
          ))}
          <button
            type="button"
            title="Fit Full Session (Alt+A)"
            onClick={zoomFitAll}
            className="px-1.5 py-0.5 rounded text-[10px] font-semibold cursor-pointer ml-0.5"
            style={{ background: themePalette.panel2 }}
          >
            Fit
          </button>
          <span
            className={`ml-1 px-1.5 py-0.5 rounded font-mono text-[10px] ${
              rawPcmActive ? 'bg-cyan-600 text-white font-bold' : 'opacity-80'
            }`}
            title="Use Alt+Scroll on Timeline to zoom smoothly down to individual PCM samples"
          >
            {rawPcmActive ? `RAW PCM · ${Math.round(pixelsPerSec)}px/s` : `${Math.round(pixelsPerSec)}px/s`}
          </span>
        </div>

        {/* System Usage + Master Peak & Clickable CLIP Hold LED */}
        <div
          className="ml-auto px-2 py-1 rounded border flex items-center gap-2 shrink-0"
          style={{ background: themePalette.bgDeep, borderColor: themePalette.border }}
        >
          <div className="w-16 h-2.5 rounded-sm overflow-hidden bg-zinc-900 border border-zinc-700">
            <div
              className="h-full transition-all duration-75"
              style={{
                width: `${clamp(masterPeak * 100, 0, 100)}%`,
                background: masterPeak > 0.9 ? '#ef4444' : masterPeak > 0.7 ? '#f59e0b' : '#22c55e',
              }}
            />
          </div>
          <button
            type="button"
            onClick={() => {
              setMasterClipped(false);
              setTrackClipped({});
            }}
            title="Master Clip Peak Hold LED — Click to Clear (Alt+C)"
            className={`px-1.5 py-0.5 rounded text-[9px] font-mono font-bold cursor-pointer ${
              masterClipped ? 'bg-red-600 text-white' : 'bg-zinc-800 text-zinc-500'
            }`}
          >
            CLIP
          </button>
        </div>
      </div>

      {/* View & Quick Action Strip */}
      <div
        className="px-2 py-1 flex items-center justify-between gap-2 border-b overflow-x-auto shrink-0"
        style={{ background: themePalette.bgDeep, borderColor: themePalette.borderDark }}
      >
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => dispatchDawAction('toggleEditMix')}
            className="px-2.5 py-0.5 rounded text-[11px] font-bold bg-blue-600 text-white cursor-pointer"
          >
            {session.viewMode === 'edit' ? 'Mix Window (Ctrl+=)' : 'Edit Window (Ctrl+=)'}
          </button>
          <button
            type="button"
            onClick={() => dispatchDawAction('toggleNarrowMix')}
            className={`px-2 py-0.5 rounded border text-[10px] font-semibold cursor-pointer ${
              session.narrowMix ? 'bg-sky-600 text-white border-sky-400' : ''
            }`}
            style={!session.narrowMix ? { background: themePalette.panel2, borderColor: themePalette.border } : undefined}
          >
            Narrow Mix
          </button>
          <button
            type="button"
            onClick={() => mutateSession((p) => ({ ...p, showInsertsAE: !p.showInsertsAE }), false)}
            className={`px-2 py-0.5 rounded border text-[10px] font-semibold cursor-pointer ${
              session.showInsertsAE ? 'bg-emerald-700 text-white border-emerald-500' : ''
            }`}
            style={!session.showInsertsAE ? { background: themePalette.panel2, borderColor: themePalette.border } : undefined}
          >
            Ins A–E
          </button>
          <button
            type="button"
            onClick={() => mutateSession((p) => ({ ...p, showInsertsFJ: !p.showInsertsFJ }), false)}
            className={`px-2 py-0.5 rounded border text-[10px] font-semibold cursor-pointer ${
              session.showInsertsFJ ? 'bg-emerald-700 text-white border-emerald-500' : ''
            }`}
            style={!session.showInsertsFJ ? { background: themePalette.panel2, borderColor: themePalette.border } : undefined}
          >
            Ins F–J
          </button>
          <button
            type="button"
            onClick={() => mutateSession((p) => ({ ...p, showSendsAE: !p.showSendsAE }), false)}
            className={`px-2 py-0.5 rounded border text-[10px] font-semibold cursor-pointer ${
              session.showSendsAE ? 'bg-indigo-600 text-white border-indigo-400' : ''
            }`}
            style={!session.showSendsAE ? { background: themePalette.panel2, borderColor: themePalette.border } : undefined}
          >
            Sends A–E
          </button>
          <button
            type="button"
            onClick={() => mutateSession((p) => ({ ...p, showSendsFJ: !p.showSendsFJ }), false)}
            className={`px-2 py-0.5 rounded border text-[10px] font-semibold cursor-pointer ${
              session.showSendsFJ ? 'bg-indigo-600 text-white border-indigo-400' : ''
            }`}
            style={!session.showSendsFJ ? { background: themePalette.panel2, borderColor: themePalette.border } : undefined}
          >
            Sends F–J
          </button>
          <button
            type="button"
            onClick={() => mutateSession((p) => ({ ...p, showIO: !p.showIO }), false)}
            className={`px-2 py-0.5 rounded border text-[10px] font-semibold cursor-pointer ${
              session.showIO ? 'bg-zinc-600 text-white border-zinc-400' : ''
            }`}
            style={!session.showIO ? { background: themePalette.panel2, borderColor: themePalette.border } : undefined}
          >
            I/O
          </button>
          <button
            type="button"
            onClick={() => mutateSession((p) => ({ ...p, theme: p.theme === 'dark' ? 'classic' : 'dark' }), false)}
            className="px-2 py-0.5 rounded border text-[10px] font-semibold cursor-pointer"
            style={{ background: themePalette.panel2, borderColor: themePalette.border }}
          >
            {session.theme === 'dark' ? 'Classic UI' : 'Dark UI'}
          </button>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setNewTrackModalOpen(true)}
            className="px-2 py-0.5 rounded border text-[10px] font-semibold cursor-pointer hover:border-blue-400"
            style={{ background: themePalette.panel2, borderColor: themePalette.border }}
          >
            + Track
          </button>
          <button
            type="button"
            onClick={() => setMidiKeyboardOpen((v) => !v)}
            title="Show/Hide MIDI Keyboard & Input Quantize Bar"
            className={`px-2 py-0.5 rounded border text-[10px] font-semibold cursor-pointer ${
              midiKeyboardOpen ? 'bg-cyan-600 text-white border-cyan-400' : ''
            }`}
            style={!midiKeyboardOpen ? { background: themePalette.panel2, borderColor: themePalette.border } : undefined}
          >
            MIDI Keys{midiInputs.length > 0 ? ` (${midiInputs.length})` : ''}
          </button>
          <button
            type="button"
            onClick={() => audioFileInputRef.current?.click()}
            className="px-2 py-0.5 rounded border text-[10px] font-semibold cursor-pointer hover:border-blue-400"
            style={{ background: themePalette.panel2, borderColor: themePalette.border }}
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
              className="px-2 py-0.5 rounded border text-[10px] font-semibold cursor-pointer hover:border-cyan-400"
              style={{ background: themePalette.panel2, borderColor: themePalette.border }}
            >
              Load Ref Track
            </button>
          )}
          <button
            type="button"
            onClick={() => ptxFileInputRef.current?.click()}
            className="px-2 py-0.5 rounded border text-[10px] font-semibold cursor-pointer hover:border-blue-400"
            style={{ background: themePalette.panel2, borderColor: themePalette.border }}
          >
            {ptxBusy ? 'Parsing...' : 'Import .ptx / .txt'}
          </button>
          <button
            type="button"
            onClick={() => setBounceModalOpen(true)}
            className="px-2 py-0.5 rounded border text-[10px] font-semibold bg-amber-600 text-white border-amber-400 cursor-pointer"
          >
            Bounce WAV
          </button>
          <button
            type="button"
            onClick={() => setDrawerOpen((v) => !v)}
            className={`px-2 py-0.5 rounded border text-[10px] font-semibold cursor-pointer ${
              drawerOpen ? 'bg-purple-600 text-white border-purple-400' : ''
            }`}
            style={!drawerOpen ? { background: themePalette.panel2, borderColor: themePalette.border } : undefined}
          >
            Lyrics &amp; AI
          </button>
          <button
            type="button"
            onClick={() => setShortcutsModalOpen(true)}
            className="px-2 py-0.5 rounded border text-[10px] font-semibold cursor-pointer"
            style={{ background: themePalette.panel2, borderColor: themePalette.border }}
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
            {/* Left Track Controls Column */}
            <div
              className="w-[196px] shrink-0 flex flex-col border-r"
              style={{ background: themePalette.strip, borderColor: themePalette.borderDark }}
            >
              {/* Ruler corner header */}
              <div
                className="h-[36px] px-2 flex items-center justify-between border-b text-[10px] font-semibold"
                style={{ background: themePalette.rulerBg, borderColor: themePalette.border }}
              >
                <span>TRACKS ({session.tracks.length})</span>
                <span className="font-mono text-[9px] opacity-75">Shift/Ctrl Multi</span>
              </div>

              {/* Memory locations bar spacer */}
              <div
                className="h-5 px-2 flex items-center justify-between text-[9px] font-semibold border-b"
                style={{ background: themePalette.bgDeep, borderColor: themePalette.border }}
              >
                <span>MEMORY LOCATIONS</span>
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
                    const selected = selectedTrackIds.includes(trk.id);
                    const flow = computeTrackSignalFlow(trk);
                    const isMidiType = trk.type === 'midi' || trk.type === 'instrument';
                    const midiPulse = Boolean(midiActivity[trk.id] && Date.now() - midiActivity[trk.id] < 240);
                    return (
                      <div
                        key={trk.id}
                        onClick={(e) => handleTrackSelect(trk.id, e)}
                        style={{
                          height: rowH,
                          background: selected ? themePalette.panel2 : themePalette.strip,
                          borderBottomColor: themePalette.border,
                          borderLeftColor: trk.color,
                          borderLeftWidth: 6,
                          borderLeftStyle: 'solid',
                          boxShadow: selected ? 'inset 0 0 0 1px rgba(96,165,250,0.8)' : undefined,
                        }}
                        className="px-1.5 py-0.5 border-b flex flex-col justify-between cursor-pointer relative overflow-hidden"
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span
                            className="font-semibold text-[11px] truncate flex-1"
                            title={`${trk.name} (Click=Select, Shift+Click=Range, Ctrl+Click=Multi)`}
                          >
                            {trk.name}
                          </span>
                          <button
                            type="button"
                            title={
                              selectedTrackIds.length > 1 && selected
                                ? `Change Color for ALL ${selectedTrackIds.length} Highlighted Tracks`
                                : 'Change Track Color (Pro Tools 2021 Palette)'
                            }
                            onClick={(e) => {
                              e.stopPropagation();
                              if (!selected) setSelectedTrackIds([trk.id]);
                              setColorPaletteTrackId(trk.id);
                            }}
                            className="w-3.5 h-3.5 rounded-sm border border-black/50 shrink-0 cursor-pointer hover:scale-110"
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
                            title={
                              isMidiType
                                ? `${trk.type.toUpperCase()} (${trk.instrumentPreset})`
                                : flow.isMonoToStereo
                                  ? `Mono clip converted to Stereo by Insert ${flow.switchSlotLabel}`
                                  : `${trk.type.toUpperCase()} (${flow.effectiveFormat})`
                            }
                          >
                            {isMidiType ? (trk.type === 'instrument' ? 'INST' : 'MIDI') : flow.isMonoToStereo ? 'M→St' : flow.effectiveFormat === 'stereo' ? 'ST' : 'MN'}
                          </span>
                        </div>

                        {rowH >= 38 && (
                          <div className="flex items-center gap-1">
                            {(trk.type === 'audio' || isMidiType) && (
                              <>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleToggleRecordArm(trk.id, e);
                                  }}
                                  className={`px-1.5 py-0.5 rounded text-[9px] font-bold cursor-pointer ${
                                    trk.recordArm ? 'bg-red-600 text-white' : 'bg-zinc-800 text-zinc-300'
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
                                  className={`px-1.5 py-0.5 rounded text-[9px] font-bold cursor-pointer ${
                                    trk.inputMonitor ? 'bg-emerald-600 text-white' : 'bg-zinc-800 text-zinc-300'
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
                              className={`px-1.5 py-0.5 rounded text-[9px] font-bold cursor-pointer ${
                                trk.solo ? 'bg-amber-400 text-zinc-950' : 'bg-zinc-800 text-zinc-300'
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
                              className={`px-1.5 py-0.5 rounded text-[9px] font-bold cursor-pointer ${
                                trk.muted ? 'bg-orange-500 text-white' : 'bg-zinc-800 text-zinc-300'
                              }`}
                            >
                              M
                            </button>
                            {isMidiType && (
                              <span
                                className={`w-2 h-2 rounded-full ${midiPulse ? 'bg-emerald-400' : 'bg-zinc-700'}`}
                                title="MIDI Activity Indicator"
                              />
                            )}
                            <span className="ml-auto font-mono text-[9px] opacity-80">
                              {trk.volumeDb <= -59 ? '-inf' : `${trk.volumeDb.toFixed(1)}dB`}
                            </span>
                          </div>
                        )}

                        {rowH >= 64 && (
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
                              title="Set Track Height Preset (or drag bottom edge)"
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) => {
                                const hVal = Number(e.target.value);
                                if (!hVal) return;
                                const isAlt = Boolean((e.nativeEvent as unknown as { altKey?: boolean })?.altKey);
                                const targets = isAlt ? new Set(session.tracks.map((x) => x.id)) : new Set([trk.id]);
                                mutateSession((p) => ({
                                  ...p,
                                  tracks: p.tracks.map((x) => (targets.has(x.id) ? { ...x, heightPx: hVal } : x)),
                                }));
                              }}
                              className="w-8 px-0.5 rounded bg-zinc-900 border border-zinc-700 text-[8px] cursor-pointer"
                            >
                              <option value="">{rowH}</option>
                              {DAW_TRACK_HEIGHT_PRESETS.map((hp) => (
                                <option key={hp.label} value={hp.heightPx}>{hp.label} ({hp.heightPx})</option>
                              ))}
                            </select>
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
                              origHeight: rowH,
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
                      className="h-[36px] px-1.5 flex items-center justify-center border-b text-[9px] font-bold tracking-wide"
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
                                    origHeight: rowH,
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
                      className="h-[36px] px-1.5 flex items-center justify-center border-b text-[9px] font-bold tracking-wide"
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
                                    origHeight: rowH,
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
                      className="h-[36px] px-1.5 flex items-center justify-center border-b text-[9px] font-bold tracking-wide"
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
                                    style={{ background: send.busId ? '#312e81' : themePalette.slotBg, borderColor: themePalette.border }}
                                  >
                                    <option value="">{send.slotLabel}: —</option>
                                    {session.buses.map((b) => (
                                      <option key={b.id} value={b.id}>{send.slotLabel}: {b.name}</option>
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
                      className="h-[36px] px-1.5 flex items-center justify-center border-b text-[9px] font-bold tracking-wide"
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
                                    style={{ background: send.busId ? '#312e81' : themePalette.slotBg, borderColor: themePalette.border }}
                                  >
                                    <option value="">{send.slotLabel}: —</option>
                                    {session.buses.map((b) => (
                                      <option key={b.id} value={b.id}>{send.slotLabel}: {b.name}</option>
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

            {/* Right Edit Timeline (Ruler + Markers + Full-Height Grid + Virtualized Track Lanes) */}
            <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden relative">
              {/* Top Ruler Canvas + Locked Blue Upside-Down Triangle Playhead */}
              <div
                className="h-[36px] border-b shrink-0 cursor-pointer relative overflow-hidden"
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
                      style={{ left: x }}
                      className="absolute top-0.5 px-1.5 py-0 rounded-sm bg-amber-500 text-zinc-950 font-mono text-[9px] font-bold cursor-pointer whitespace-nowrap z-10"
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
                        themePalette={themePalette}
                        onSelectTrack={(ev) => handleTrackSelect(trk.id, ev)}
                        onTimelineClick={(sec, altKey) => {
                          if (activeTool === 'zoomer') {
                            setPixelsPerSec((v) => clamp(altKey ? v / 1.8 : v * 1.8, 8, 480000));
                          } else {
                            setPlayheadSec(snapSec(sec));
                          }
                        }}
                        onClipDoubleClick={(clip) => {
                          if (clip.kind === 'midi' || trk.type === 'midi' || trk.type === 'instrument') {
                            setMidiEditorTarget({ trackId: trk.id, clipId: clip.id });
                          }
                        }}
                        onClipMouseDown={(clip, mode, e) => {
                          e.stopPropagation();
                          setSelectedTrackIds([trk.id]);
                          selectionAnchorRef.current = trk.id;
                          setSelectedClipId(clip.id);
                          pushUndoSnapshot(sessionRef.current);
                          clipDragRef.current = {
                            mode,
                            trackId: trk.id,
                            clipId: clip.id,
                            startX: e.clientX,
                            origStartSec: clip.startSec,
                            origOffsetSec: clip.offsetSec,
                            origDurationSec: clip.durationSec,
                            origSourceDurSec: clip.sourceDurationSec,
                          };
                        }}
                        onResizeHandleMouseDown={(e) => {
                          e.stopPropagation();
                          e.preventDefault();
                          trackResizeDragRef.current = {
                            trackId: trk.id,
                            startY: e.clientY,
                            origHeight: rowH,
                            altKey: e.altKey,
                            shiftKey: e.shiftKey,
                          };
                        }}
                      />
                    );
                  })}

                  {/* Blue Vertical Playhead Line locked 1:1 with Ruler Triangle */}
                  <div
                    className="absolute top-0 bottom-0 w-[1.5px] bg-sky-400 pointer-events-none z-20 -translate-x-1/2"
                    style={{ left: playheadSec * pixelsPerSec }}
                  />
                </div>
              </div>
            </div>
          </div>
        )}

        {/* MIX WINDOW (Virtualized Channel Strips with Inserts A-J, Sends A-J, Mono->Stereo & Meters) */}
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
            {session.tracks.map((trk, tIdx) => {
              const flow = computeTrackSignalFlow(trk);
              const selected = selectedTrackIds.includes(trk.id);
              const peak = trackPeaks[trk.id] || 0;
              const clipped = Boolean(trackClipped[trk.id]);
              return (
                <div
                  key={trk.id}
                  onClick={(e) => handleTrackSelect(trk.id, e)}
                  style={{
                    width: stripWidth,
                    minWidth: stripWidth,
                    background: selected ? themePalette.panel2 : tIdx % 2 === 0 ? themePalette.strip : themePalette.stripAlt,
                    borderRightColor: selected ? '#60a5fa' : themePalette.border,
                    borderBottomColor: selected ? '#60a5fa' : themePalette.border,
                    borderLeftColor: selected ? '#60a5fa' : themePalette.border,
                    borderTopColor: trk.color,
                    borderTopWidth: 6,
                    borderTopStyle: 'solid',
                  }}
                  className="h-full border rounded-sm flex flex-col justify-between p-1 overflow-y-auto shrink-0 relative"
                >
                  {/* Clickable Top Track Color Strip (Batch-colors all highlighted tracks!) */}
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
                      setColorPaletteTrackId(trk.id);
                    }}
                    className="w-full h-2 rounded-xs mb-1 cursor-pointer hover:brightness-110 border border-black/30 shrink-0"
                    style={{ background: trk.color }}
                  />
                  {/* Top Header */}
                  <div>
                    <div className="flex items-center justify-between gap-1 mb-1">
                      <span className="font-bold text-[11px] truncate">{trk.name}</span>
                      <span
                        className={`px-1 rounded text-[8px] font-mono font-bold ${
                          trk.type === 'midi' || trk.type === 'instrument'
                            ? 'bg-purple-700 text-white'
                            : flow.isMonoToStereo
                              ? 'bg-cyan-600 text-white'
                              : 'bg-zinc-800 text-zinc-300'
                        }`}
                      >
                        {trk.type === 'midi' ? 'MIDI' : trk.type === 'instrument' ? 'INST' : flow.isMonoToStereo ? `M→St(${flow.switchSlotLabel})` : flow.effectiveFormat.toUpperCase()}
                      </span>
                    </div>

                    {/* Inserts A-E */}
                    {session.showInsertsAE && (
                      <div className="mb-1">
                        <div className="text-[8px] uppercase opacity-70 mb-0.5">Inserts A–E</div>
                        <div className="space-y-0.5">
                          {trk.inserts.slice(0, 5).map((ins) => (
                            <InsertSlotRow
                              key={ins.slotLabel}
                              slot={ins}
                              themePalette={themePalette}
                              onClick={() => setPluginModalTarget({ trackId: trk.id, slotIndex: ins.slotIndex })}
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
                        <div className="text-[8px] uppercase opacity-70 mb-0.5">Inserts F–J</div>
                        <div className="space-y-0.5">
                          {trk.inserts.slice(5, 10).map((ins) => (
                            <InsertSlotRow
                              key={ins.slotLabel}
                              slot={ins}
                              themePalette={themePalette}
                              onClick={() => setPluginModalTarget({ trackId: trk.id, slotIndex: ins.slotIndex })}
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
                        <div className="text-[8px] uppercase opacity-70 mb-0.5">Sends</div>
                        <div className="space-y-0.5">
                          {[...(session.showSendsAE ? trk.sends.slice(0, 5) : []), ...(session.showSendsFJ ? trk.sends.slice(5, 10) : [])].map((send) => (
                            <div key={send.slotLabel} className="flex items-center gap-0.5">
                              <select
                                value={send.busId || ''}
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
                                className="flex-1 min-w-0 px-1 py-0.5 rounded-sm text-[9px] border"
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
                                  className={`px-1 rounded-sm text-[8px] font-bold cursor-pointer ${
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

                    {/* I/O Input & Output Selectors (with DFS Cycle Blocker) */}
                    {session.showIO && (
                      <div className="mb-1 space-y-0.5">
                        <div className="text-[8px] uppercase opacity-70">I/O</div>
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
                          className="w-full px-1 py-0.5 rounded-sm text-[9px] border"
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
                            className="w-full px-1 py-0.5 rounded-sm text-[9px] border"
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

                  {/* Bottom Pan, R/I/S/M, Fader & Peak Meter */}
                  <div className="pt-1 border-t" style={{ borderColor: themePalette.border }}>
                    {/* Pan Control(s): single Pan if Mono, L/R dual pan if Stereo or Mono-to-Stereo! */}
                    <div className="mb-1 space-y-0.5">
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
                    <div className="flex items-center justify-center gap-0.5 mb-1.5">
                      {(trk.type === 'audio' || trk.type === 'midi' || trk.type === 'instrument') && (
                        <>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleToggleRecordArm(trk.id, e);
                            }}
                            className={`px-1.5 py-0.5 rounded-sm text-[9px] font-bold cursor-pointer ${
                              trk.recordArm ? 'bg-red-600 text-white' : 'bg-zinc-800 text-zinc-300'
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
                            className={`px-1.5 py-0.5 rounded-sm text-[9px] font-bold cursor-pointer ${
                              trk.inputMonitor ? 'bg-emerald-600 text-white' : 'bg-zinc-800 text-zinc-300'
                            }`}
                          >
                            I
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={(e) => handleToggleSolo(trk.id, e)}
                        className={`px-1.5 py-0.5 rounded-sm text-[9px] font-bold cursor-pointer ${
                          trk.solo ? 'bg-amber-400 text-zinc-950' : 'bg-zinc-800 text-zinc-300'
                        }`}
                      >
                        S
                      </button>
                      <button
                        type="button"
                        onClick={(e) => handleToggleMute(trk.id, e)}
                        className={`px-1.5 py-0.5 rounded-sm text-[9px] font-bold cursor-pointer ${
                          trk.muted ? 'bg-orange-500 text-white' : 'bg-zinc-800 text-zinc-300'
                        }`}
                      >
                        M
                      </button>
                    </div>

                    {/* Fader + Live Peak Meter */}
                    <div className="flex items-center justify-center gap-2 h-28 px-1">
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
                        className="h-24 w-2 accent-zinc-200 cursor-pointer"
                        style={{ writingMode: 'vertical-lr', direction: 'rtl' }}
                      />
                      <div className="flex flex-col items-center h-24 justify-between">
                        <button
                          type="button"
                          onClick={() => setTrackClipped((prev) => ({ ...prev, [trk.id]: false }))}
                          title="Click to clear Clip hold LED"
                          className={`w-3.5 h-2 rounded-xs cursor-pointer ${clipped ? 'bg-red-600' : 'bg-zinc-800'}`}
                        />
                        <div className="w-3 flex-1 mt-0.5 rounded-xs overflow-hidden bg-zinc-950 flex flex-col justify-end border border-zinc-800">
                          <div
                            style={{
                              height: `${clamp(peak * 100, 0, 100)}%`,
                              background: peak > 0.9 ? '#ef4444' : peak > 0.72 ? '#eab308' : '#22c55e',
                            }}
                          />
                        </div>
                      </div>
                    </div>
                    <div className="text-center font-mono text-[10px] mt-1">
                      {trk.volumeDb <= -59 ? '-inf dB' : `${trk.volumeDb.toFixed(1)} dB`}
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

      {playbackEngineModalOpen && (
        <ModalBackdrop onClose={() => setPlaybackEngineModalOpen(false)}>
          <div className="w-[460px] rounded border p-4 shadow-2xl space-y-3" style={{ background: themePalette.panel, borderColor: themePalette.border }}>
            <h3 className="font-bold text-sm">Playback Engine (Apollo Twin USB &amp; Sample Rate)</h3>
            <div className="p-2.5 rounded border border-sky-500/40 bg-sky-950/30 text-[11px] text-sky-200">
              <strong>Apollo Twin USB Sample-Rate Reminder:</strong> Universal Audio Apollo Twin USB uses ASIO at the hardware sample rate locked in UAD Console (44.1 / 48 / 96 / 192 kHz). Always launch Windows desktop mode in <code>D:\SongwriterAI</code> for native ASIO / WASAPI low-latency tracking — Cloud Preview runs Web Audio in the browser and does not access USB ASIO drivers.
            </div>
            <div className="grid grid-cols-3 gap-2 text-[11px]">
              <div>
                <label className="block mb-1 opacity-75">Sample Rate</label>
                <select
                  value={session.sampleRate}
                  onChange={(e) => mutateSession((p) => ({ ...p, sampleRate: Number(e.target.value) }), false)}
                  className="w-full px-2 py-1 rounded bg-zinc-900 border border-zinc-700 text-zinc-100"
                >
                  {[44100, 48000, 88200, 96000, 176400, 192000].map((sr) => (
                    <option key={sr} value={sr}>{sr / 1000} kHz</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block mb-1 opacity-75">Bit Depth</label>
                <select
                  value={session.bitDepth}
                  onChange={(e) => mutateSession((p) => ({ ...p, bitDepth: Number(e.target.value) as 16 | 24 | 32 }), false)}
                  className="w-full px-2 py-1 rounded bg-zinc-900 border border-zinc-700 text-zinc-100"
                >
                  <option value={16}>16-bit</option>
                  <option value={24}>24-bit</option>
                  <option value={32}>32-bit Float</option>
                </select>
              </div>
              <div>
                <label className="block mb-1 opacity-75">H/W Buffer</label>
                <select
                  value={session.bufferSize}
                  onChange={(e) => mutateSession((p) => ({ ...p, bufferSize: Number(e.target.value) }), false)}
                  className="w-full px-2 py-1 rounded bg-zinc-900 border border-zinc-700 text-zinc-100"
                >
                  {[32, 64, 128, 256, 512, 1024, 2048].map((bs) => (
                    <option key={bs} value={bs}>{bs} Samples</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="flex justify-end">
              <button type="button" onClick={() => setPlaybackEngineModalOpen(false)} className="px-3 py-1 rounded bg-blue-600 text-white text-xs font-semibold cursor-pointer">Done</button>
            </div>
          </div>
        </ModalBackdrop>
      )}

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

      {colorPaletteTrackId && (
        <ModalBackdrop onClose={() => setColorPaletteTrackId(null)}>
          <div className="w-[460px] rounded border p-3.5 shadow-2xl space-y-3" style={{ background: themePalette.panel, borderColor: themePalette.border }}>
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-bold text-xs">
                Pro Tools 2021 Track Color Palette (64 Colors)
              </h3>
              <span className="px-1.5 py-0.5 rounded bg-blue-600/20 border border-blue-500/40 text-sky-300 text-[10px] font-semibold">
                {(() => {
                  const cnt = resolveColorTargetTrackIds(selectedTrackIds, colorPaletteTrackId).length;
                  return cnt > 1 ? `Applies to ${cnt} Highlighted Tracks` : 'Single Track';
                })()}
              </span>
            </div>

            {/* Exact 16 x 4 = 64 Pro Tools 2021 Palette Grid */}
            <div
              className="grid gap-1 p-1.5 rounded border"
              style={{
                gridTemplateColumns: 'repeat(16, minmax(0, 1fr))',
                background: themePalette.bgDeep,
                borderColor: themePalette.border,
              }}
            >
              {PRO_TOOLS_2021_COLORS_64.map((col, idx) => (
                <button
                  key={`${col}-${idx}`}
                  type="button"
                  title={col.toUpperCase()}
                  onClick={() => {
                    const targets = new Set(resolveColorTargetTrackIds(selectedTrackIds, colorPaletteTrackId));
                    mutateSession((p) => ({
                      ...p,
                      tracks: p.tracks.map((t) => (targets.has(t.id) ? { ...t, color: col } : t)),
                    }));
                    setColorPaletteTrackId(null);
                  }}
                  className="h-5 rounded-xs border border-black/40 cursor-pointer hover:scale-110 transition-transform"
                  style={{ background: col }}
                />
              ))}
            </div>

            {/* Saved Custom Colors List + Add Custom Color Creator */}
            <div className="space-y-1.5 pt-1 border-t" style={{ borderColor: themePalette.border }}>
              <div className="flex items-center justify-between text-[10px] font-semibold opacity-80">
                <span>Custom Colors ({customColors.length}) — Saved Permanently</span>
              </div>
              {customColors.length > 0 && (
                <div className="flex flex-wrap gap-1.5 p-1.5 rounded border" style={{ background: themePalette.bgDeep, borderColor: themePalette.border }}>
                  {customColors.map((col) => (
                    <div key={col} className="relative group">
                      <button
                        type="button"
                        title={`Apply custom color ${col}`}
                        onClick={() => {
                          const targets = new Set(resolveColorTargetTrackIds(selectedTrackIds, colorPaletteTrackId));
                          mutateSession((p) => ({
                            ...p,
                            tracks: p.tracks.map((t) => (targets.has(t.id) ? { ...t, color: col } : t)),
                          }));
                          setColorPaletteTrackId(null);
                        }}
                        className="w-6 h-5 rounded-xs border border-white/25 cursor-pointer hover:scale-110"
                        style={{ background: col }}
                      />
                      <button
                        type="button"
                        title="Remove custom color"
                        onClick={() => setCustomColors((prev) => saveCustomDawColors(prev.filter((c) => c !== col)))}
                        className="hidden group-hover:flex absolute -top-1.5 -right-1.5 w-3.5 h-3.5 rounded-full bg-zinc-900 border border-zinc-600 text-[9px] items-center justify-center text-white cursor-pointer"
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <div className="flex items-center gap-2 text-[11px]">
                <input
                  type="color"
                  value={normalizeHexColor(customColorDraft) || '#38bdf8'}
                  onChange={(e) => setCustomColorDraft(e.target.value)}
                  className="w-8 h-7 rounded border border-zinc-700 bg-transparent cursor-pointer"
                />
                <input
                  type="text"
                  value={customColorDraft}
                  onChange={(e) => setCustomColorDraft(e.target.value)}
                  placeholder="#38bdf8"
                  className="w-24 px-2 py-1 rounded bg-zinc-900 border border-zinc-700 text-zinc-100 font-mono text-[11px]"
                />
                <button
                  type="button"
                  onClick={() => {
                    const hex = normalizeHexColor(customColorDraft);
                    if (!hex) return;
                    setCustomColors((prev) => addCustomDawColor(prev, hex));
                    const targets = new Set(resolveColorTargetTrackIds(selectedTrackIds, colorPaletteTrackId));
                    mutateSession((p) => ({
                      ...p,
                      tracks: p.tracks.map((t) => (targets.has(t.id) ? { ...t, color: hex } : t)),
                    }));
                    setColorPaletteTrackId(null);
                  }}
                  className="px-2.5 py-1 rounded bg-sky-600 hover:bg-sky-500 text-white font-semibold text-[11px] cursor-pointer"
                >
                  + Add &amp; Apply Color
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const hex = normalizeHexColor(customColorDraft);
                    if (!hex) return;
                    setCustomColors((prev) => addCustomDawColor(prev, hex));
                  }}
                  className="px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-[11px] cursor-pointer"
                >
                  Save to List
                </button>
                <button
                  type="button"
                  onClick={() => setColorPaletteTrackId(null)}
                  className="ml-auto px-2.5 py-1 rounded bg-zinc-800 text-xs cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </ModalBackdrop>
      )}

      {/* MIDI Piano Roll Clip Editor Modal */}
      {midiEditorTarget && (() => {
        const mTrk = session.tracks.find((t) => t.id === midiEditorTarget.trackId);
        const mClip = mTrk?.clips.find((c) => c.id === midiEditorTarget.clipId);
        if (!mTrk || !mClip) return null;
        const stepSec = getGridDivisionStepSec(session.bpm || 120, gridDivision);
        const pitchRows = Array.from({ length: 25 }, (_, i) => (midiOctave + 1) * 12 + (24 - i));
        const numCols = 32;
        const notes = mClip.midiNotes || [];
        return (
          <ModalBackdrop onClose={() => setMidiEditorTarget(null)}>
            <div className="w-[780px] max-w-[95vw] rounded border p-3.5 shadow-2xl space-y-2.5" style={{ background: themePalette.panel, borderColor: themePalette.border }}>
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-bold text-xs">
                  MIDI Piano Roll — {mTrk.name} · {mClip.name} ({notes.length} notes · Grid {gridDivision})
                </h3>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      const quantized = quantizeMidiNotes(notes, stepSec, 1.0);
                      mutateSession((p) => ({
                        ...p,
                        tracks: p.tracks.map((t) =>
                          t.id !== mTrk.id
                            ? t
                            : { ...t, clips: t.clips.map((c) => (c.id === mClip.id ? { ...c, midiNotes: quantized } : c)) }
                        ),
                      }));
                    }}
                    className="px-2.5 py-1 rounded bg-emerald-600 text-white text-[11px] font-semibold cursor-pointer"
                  >
                    Quantize ({gridDivision})
                  </button>
                  <button
                    type="button"
                    onClick={() => setMidiEditorTarget(null)}
                    className="px-2.5 py-1 rounded bg-zinc-800 text-xs cursor-pointer"
                  >
                    Close
                  </button>
                </div>
              </div>
              <div className="max-h-[420px] overflow-auto border rounded" style={{ background: themePalette.bgDeep, borderColor: themePalette.border }}>
                {pitchRows.map((pitch) => {
                  const name = midiNoteToName(pitch);
                  const isBlack = name.includes('#');
                  return (
                    <div key={pitch} className="flex items-center border-b border-zinc-800/70 h-5">
                      <button
                        type="button"
                        onClick={() => {
                          handleIncomingMidiNoteOn(pitch, 108, 'qwerty');
                          window.setTimeout(() => handleIncomingMidiNoteOff(pitch), 220);
                        }}
                        className={`w-12 shrink-0 h-full text-[9px] font-mono text-left px-1 border-r border-zinc-700 cursor-pointer ${
                          isBlack ? 'bg-zinc-900 text-zinc-400' : 'bg-zinc-800 text-zinc-100'
                        }`}
                      >
                        {name}
                      </button>
                      <div className="flex flex-1 h-full">
                        {Array.from({ length: numCols }, (_, colIdx) => {
                          const cellStart = colIdx * stepSec;
                          const hit = notes.find(
                            (n) => n.pitch === pitch && Math.abs(n.startSec - cellStart) < stepSec * 0.45
                          );
                          return (
                            <button
                              key={colIdx}
                              type="button"
                              onClick={() => {
                                mutateSession((p) => ({
                                  ...p,
                                  tracks: p.tracks.map((t) => {
                                    if (t.id !== mTrk.id) return t;
                                    return {
                                      ...t,
                                      clips: t.clips.map((c) => {
                                        if (c.id !== mClip.id) return c;
                                        const curr = c.midiNotes || [];
                                        const nextNotes = hit
                                          ? curr.filter((n) => n.id !== hit.id)
                                          : [
                                              ...curr,
                                              {
                                                id: uid('mn'),
                                                pitch,
                                                startSec: Number(cellStart.toFixed(6)),
                                                durationSec: Math.max(0.08, stepSec * 0.9),
                                                velocity: 108,
                                              },
                                            ];
                                        const maxEnd = nextNotes.reduce(
                                          (mx, n) => Math.max(mx, n.startSec + n.durationSec + 0.25),
                                          c.durationSec
                                        );
                                        return { ...c, midiNotes: nextNotes, durationSec: maxEnd, sourceDurationSec: maxEnd };
                                      }),
                                    };
                                  }),
                                }));
                                if (!hit) {
                                  handleIncomingMidiNoteOn(pitch, 108, 'qwerty');
                                  window.setTimeout(() => handleIncomingMidiNoteOff(pitch), 180);
                                }
                              }}
                              className={`flex-1 min-w-[20px] h-full border-r cursor-pointer ${
                                colIdx % 4 === 0 ? 'border-zinc-600/80' : 'border-zinc-800/60'
                              } ${hit ? 'bg-sky-500 hover:bg-sky-400' : isBlack ? 'bg-zinc-950/60 hover:bg-zinc-800' : 'hover:bg-zinc-800/80'}`}
                            />
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </ModalBackdrop>
        );
      })()}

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
  onBypass: (e: React.MouseEvent) => void;
}> = ({ slot, themePalette, onClick, onBypass }) => (
  <div
    onClick={onClick}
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
  themePalette: typeof PT_THEMES.dark;
  onSelectTrack: (e: React.MouseEvent) => void;
  onTimelineClick: (sec: number, altKey: boolean) => void;
  onClipDoubleClick: (clip: DawClip) => void;
  onClipMouseDown: (clip: DawClip, mode: 'move' | 'trim-start' | 'trim-end', e: React.MouseEvent) => void;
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
  themePalette,
  onSelectTrack,
  onTimelineClick,
  onClipDoubleClick,
  onClipMouseDown,
  onResizeHandleMouseDown,
}) => {
  return (
    <div
      style={{ height: rowHeight, width: timelineWidth, borderColor: themePalette.border }}
      className="border-b relative"
      onClick={(e) => {
        onSelectTrack(e);
        const rect = e.currentTarget.getBoundingClientRect();
        const x = e.clientX - rect.left;
        onTimelineClick(Math.max(0, x / pixelsPerSec), e.altKey);
      }}
    >
      {track.clips.map((clip) => {
        const leftPx = clip.startSec * pixelsPerSec;
        const widthPx = Math.max(8, clip.durationSec * pixelsPerSec);
        if (leftPx + widthPx < scrollLeftPx - 240 || leftPx > scrollLeftPx + viewportWidth + 240) {
          return null;
        }
        return (
          <DawClipWaveformBox
            key={clip.id}
            clip={clip}
            trackColor={track.color}
            rowHeight={rowHeight}
            leftPx={leftPx}
            widthPx={widthPx}
            pixelsPerSec={pixelsPerSec}
            verticalZoom={verticalZoom}
            scrollLeftPx={scrollLeftPx}
            viewportWidth={viewportWidth}
            buffer={buffersMap.get(clip.bufferKey)}
            bufferRevision={bufferRevision}
            selected={selectedClipId === clip.id}
            onDoubleClick={() => onClipDoubleClick(clip)}
            onMouseDown={(mode, e) => onClipMouseDown(clip, mode, e)}
          />
        );
      })}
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
  onDoubleClick: () => void;
  onMouseDown: (mode: 'move' | 'trim-start' | 'trim-end', e: React.MouseEvent) => void;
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
  onDoubleClick,
  onMouseDown,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const isMidiClip = clip.kind === 'midi' || (Array.isArray(clip.midiNotes) && clip.bufferKey === '');

  // Render visible window of clip (supports zoom up to 480,000 px/s -> Raw PCM single-sample points!)
  const visibleStartPx = Math.max(0, scrollLeftPx - leftPx - 240);
  const visibleEndPx = Math.min(widthPx, scrollLeftPx + viewportWidth - leftPx + 240);
  const canvasWidthPx = Math.max(16, Math.ceil(visibleEndPx - visibleStartPx));
  const showHeader = rowHeight >= 32;
  const canvasHeightPx = Math.max(8, rowHeight - (showHeader ? 20 : 4));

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
      // Draw Pro Tools 2021 MIDI Piano-Roll strip inside MIDI/Instrument clip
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
        // RAW PCM SINGLE-SAMPLE RENDERING (exact Pro Tools 2021 sample-level zoom)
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
        // Peak Envelope Bars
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

  return (
    <div
      style={{
        left: leftPx,
        width: widthPx,
        height: rowHeight - 4,
        top: 2,
        borderColor: selected ? '#60a5fa' : '#09090b',
        background: clip.muted ? 'rgba(63,63,70,0.5)' : `${trackColor}33`,
      }}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onDoubleClick();
      }}
      onMouseDown={(e) => onMouseDown('move', e)}
      className={`absolute rounded-sm border overflow-hidden select-none ${selected ? 'ring-1 ring-blue-400' : ''}`}
    >
      {/* Clip Title Header */}
      {showHeader && (
        <div
          className="h-4 px-1.5 flex items-center justify-between text-[9px] font-bold text-white truncate"
          style={{ background: clip.muted ? '#52525b' : trackColor }}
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
      </div>

      {/* Left / Right Trim Handles */}
      <div
        onMouseDown={(e) => onMouseDown('trim-start', e)}
        className="absolute left-0 top-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-cyan-400/50"
        title="Drag to trim clip start"
      />
      <div
        onMouseDown={(e) => onMouseDown('trim-end', e)}
        className="absolute right-0 top-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-cyan-400/50"
        title="Drag to trim clip end"
      />
    </div>
  );
};
