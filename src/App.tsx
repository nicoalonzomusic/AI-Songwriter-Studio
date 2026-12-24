import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp,
  AudioWaveform,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  FileText,
  Flag,
  FolderOpen,
  Image as ImageIcon,
  Lock,
  Maximize2,
  Mic,
  Minus,
  Music,
  Pause,
  Play,
  Plus,
  Redo2,
  Search,
  Square,
  SquarePen,
  Trash2,
  Unlock,
  Upload,
  User,
  Video as VideoIcon,
  X,
} from 'lucide-react';
import { AudioRefRecorderPlayer } from './AudioRefRecorderPlayer';
import {
  AudioFilenameMetadata,
  BpmGridDivision,
  DetailedWaveformData,
  analyzeAudioBufferDsp,
  computeBpmGridOriginFromOnsets,
  extractDetailedWaveformFromAudioBuffer,
  formatBarBeatLabel,
  parseAudioFilenameMetadata,
  snapTimeToBpmGrid,
  summarizeWaveformContour,
} from './audioAnalysis';
import {
  MAX_AUDIO_REFERENCES,
  RecorderSessionState,
  TimelineClip,
  buildCompactAiAudioPayloadFromBuffer,
  decodeAudioFileOnce,
  decodeAudioFileToTimelineClip,
} from './audioRecorderUtils';
import {
  AudioReferenceFullscreenModal,
  BeatStarsWaveformBar,
  MainInstrumentalFullscreenModal,
  MainInstrumentalMarker,
  MainInstrumentalRangeSelection,
  MainSelectionSeekGuard,
  MarkerEditorModal,
  computeGaplessLivePosition,
  computePlaybackStartTime,
  createSelectionSeekGuard,
  evaluateSelectionPlaybackBoundary,
  normalizeMainSelection,
  shouldToggleMainPlaybackOnSpace,
} from './MainInstrumentalPlayerModals';
import {
  AudioPluginDescriptor,
  AudioPluginSlotState,
  BUILTIN_PRO_TOOLS_PLUGINS,
  BuiltInPluginEngineId,
  DEFAULT_PLUGIN_PARAMS,
  createEmptyInsertSlots,
  extractPluginsFromFileList,
} from './audioPlugins';
import { StudioDawWorkspace, DawSessionState, DawTrack, DawInsertSlot } from './StudioDawWorkspace';
import {
  RankedAudioInputDevice,
  buildSessionVocabularyPrompt,
  formatSessionMemoryForPrompt,
  formatShortTimestamp,
  listBrowserAudioInputs,
  loadCloudSessionMemory,
  selectPreferredAudioInput,
  transcribeAudioBlob,
  updateCloudSessionMemory,
} from './audioInputAndTranscribe';
import { GlobalSpellChecker, GlobalSpellCheckerHandle } from './GlobalSpellChecker';
import { normalizeDictionaryKey } from './spellcheckEngine';
import {
  clearFilePickerPending,
  getOrCreateCloudSessionId,
  loadCloudSessionDraft,
  loadSessionIgnoredWordsFromSessionStorage,
  markCloudTabAlive,
  markFilePickerPending,
  saveCloudSessionDraft,
  saveSessionIgnoredWordsToSessionStorage,
  shouldAttemptRecoveryRestore,
} from './sessionDraftStore';
import {
  CloudSessionRecord,
  RecentSessionEntry,
  SessionSavePayload,
  buildCloudLyricsPdfBytes,
  createBlankCloudSession,
  createFolderCloudSession,
  deleteAiDataInCloudSession,
  flushCloudSession,
  getSessionPreferences,
  importAisongManifestText,
  listRecentCloudSessions,
  migrateOrSaveAsCloudSession,
  openCloudSessionById,
  peekCloudSessionRecordById,
  readCloudSessionBlob,
  removeRecentCloudSessionEntry,
  sanitizeFolderName,
  updateSessionPreferences,
} from './sessionFolderSimulator';
import {
  LyricistAudioItem,
  LyricistAvatarCrop,
  LyricistImageItem,
  LyricistProfileAvatar,
  LyricistVideoItem,
  blobToDataUrl,
  buildLyricistExportBundle,
  buildLyricistMultimodalContext,
  dataUrlToBlob,
  deleteAllMediaForLyricist,
  deleteLyricistMediaBlob,
  extractRawLyricistsFromParsedJson,
  formatFileSize,
  formatMediaDuration,
  formatPersonalityCharCount,
  getLyricistMediaBlob,
  hydrateImportedLyricist,
  isAnyAudioFile,
  isAnyImageFile,
  isAnyVideoFile,
  normalizeLyricistAvatarCrop,
  probeAudioDurationSec,
  probeVideoMetadata,
  saveLyricistMediaBlob,
} from './lyricistProfileStore';
import {
  DashboardTab,
  GlobalSaveToastBanner,
  SaveSessionModal,
  SessionPrefsModal,
  ShortcutsHelpModal,
  StartupDashboardModal,
  VirtualFolderInspectorModal,
} from './StartupDashboardModal';
import { LyricsFontSizeMode, LyricsTopMenuBar } from './LyricsTopMenuBar';
import { StudioTooltipLayer } from './StudioTooltipLayer';
import { AiWorkspace } from './AiWorkspace';
import { LiveVoiceCallOverlay } from './LiveVoiceCallOverlay';
import {
  createVoiceSpeechQueueController,
  refineDictatedTextClient,
} from './voiceAudioUtils';
import {
  DEFAULT_AI_SESSION_MODEL_SETTINGS,
  DEFAULT_AI_VOICE_BEHAVIOR_SETTINGS,
  DEFAULT_PROTOOLS_COMPANION_STATE,
  buildAiSessionSnapshotText,
  detectAiTaskKindFromPrompt,
  normalizeAiSessionModelSettings,
  normalizeAiVoiceBehaviorSettings,
  resolveOptimalAiModelForTask,
} from './aiWorkspaceTypes';
import type {
  AiBotDefinition,
  AiChatThread,
  AiExecutedActionSummary,
  AiLibraryItem,
  AiMentionRef,
  AiProjectItem,
  AiSessionModelSettings,
  AiSessionSnapshotInput,
  AiStudioAction,
  AiVoiceBehaviorSettings,
  AiVoiceSystemState,
  ProToolsCompanionState,
} from './aiWorkspaceTypes';
import { ProToolsCompanionPanel } from './ProToolsCompanionPanel';
import {
  isDevEditorPreviewHost,
  readUniversalClipboard,
  recordTrackedClipboardText,
  replaceControlledInputText,
  shouldShowCloudPreviewStrip,
  writeUniversalClipboard,
} from './previewEnvUtils';

const MAX_IMAGE_REFERENCES = 24;

type MainTab = 'preview' | 'studio' | 'ai' | 'setup' | 'tests' | 'files';
type CoWriterMode = 'continue' | 'rewrite' | 'rhymes' | 'hook' | 'shorten' | 'emotion' | 'custom' | 'prompt';
type DefaultAiMode = 'continue' | 'rewrite' | 'rhymes' | 'hook' | 'shorten' | 'emotion';

interface AiButtonHistorySnapshot {
  label: string;
  instruction: string;
  edited: boolean;
}

interface DefaultAiButtonState {
  id: DefaultAiMode;
  defaultLabel: string;
  defaultInstruction: string;
  label: string;
  instruction: string;
  edited: boolean;
  deleted: boolean;
  history: AiButtonHistorySnapshot[];
}

interface PreviewCustomButton {
  id: string;
  label: string;
  instruction: string;
  initialLabel?: string;
  initialInstruction?: string;
  edited?: boolean;
  history?: AiButtonHistorySnapshot[];
}

const DEFAULT_AI_BUTTON_SPECS: Array<{
  id: DefaultAiMode;
  defaultLabel: string;
  defaultInstruction: string;
}> = [
  {
    id: 'continue',
    defaultLabel: 'Continue',
    defaultInstruction:
      'Continue the lyrics directly following the cursor / last line written with 1 to 2 cohesive rhyming lines fitting the song BPM, Key, and context (do NOT repeat existing lyrics).',
  },
  {
    id: 'rewrite',
    defaultLabel: 'Rewrite Selection',
    defaultInstruction:
      'Rewrite the selected lyric passage (or polish the current draft if none is selected) keeping rhyming flow, BPM/Key fit, and locked lines intact.',
  },
  {
    id: 'rhymes',
    defaultLabel: 'Suggest Rhymes',
    defaultInstruction:
      'Write crisp, singable rhyming lines or rhyme pairs fitting the selected text or last line, paced for the song BPM and Key.',
  },
  {
    id: 'hook',
    defaultLabel: 'Write Hook',
    defaultInstruction:
      'Write a memorable, rhyming [Hook] or [Chorus] section (2 to 4 lines) matching the song brief, prior lyrics, BPM, and Key.',
  },
  {
    id: 'shorten',
    defaultLabel: 'Shorten',
    defaultInstruction:
      'Write a tighter, shorter version of the selected text (or current lyrics if none selected) preserving rhymes, core imagery, and locked lines.',
  },
  {
    id: 'emotion',
    defaultLabel: 'Adjust Emotion',
    defaultInstruction:
      'Adjust the emotional intensity and depth of the selected text (or current lyrics if none selected) toward the song emotional direction within BPM and Key.',
  },
];

function createInitialDefaultAiButtons(): DefaultAiButtonState[] {
  return DEFAULT_AI_BUTTON_SPECS.map((spec) => ({
    id: spec.id,
    defaultLabel: spec.defaultLabel,
    defaultInstruction: spec.defaultInstruction,
    label: spec.defaultLabel,
    instruction: spec.defaultInstruction,
    edited: false,
    deleted: false,
    history: [],
  }));
}

function normalizeHistorySnapshots(raw: unknown): AiButtonHistorySnapshot[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => ({
      label: typeof item.label === 'string' ? item.label : '',
      instruction: typeof item.instruction === 'string' ? item.instruction : '',
      edited: Boolean(item.edited),
    }))
    .filter((item) => item.label.trim().length > 0)
    .slice(-40);
}

interface BundleFileInfo {
  path: string;
  bytes: number;
}

interface PreviewAudioRef {
  id: string;
  name: string;
  url: string;
  file?: File;
  vibeSummary: string;
  userLockedVibe?: boolean;
  userClearedVibe?: boolean;
  estimatedBpm?: number | null;
  estimatedKey?: string;
  lyricsText?: string;
  detectedLyrics?: string;
  audioBase64?: string;
  audioMimeType?: string;
  aiAnalyzing?: boolean;
  waveformPeaks?: number[];
  waveformData?: DetailedWaveformData | null;
  currentTime: number;
  duration: number;
}

interface PreviewLyricSheet {
  id: string;
  sheetNumber: number;
  title?: string | null;
  lyricsText: string;
  lockedLines: string[];
  width: number | null;
  minimized: boolean;
  minimizedAt: number | null;
  lastSelection: { selStart: number; selEnd: number };
}

interface ArtworkModalLayoutSnapshot {
  above: ('title' | 'filename' | 'description')[];
  below: ('title' | 'filename' | 'description')[];
}

interface PreviewHistorySnapshot {
  sheets: PreviewLyricSheet[];
  activeSheetId: string;
  sharedSheetHeight: number | null;
  fullscreenSheetWidths: Record<string, number>;
  fullscreenSheetHeight: number | null;
  preview: typeof INITIAL_PREVIEW;
  titleDraft: string;
  manualBpmDraft: string;
  manualKeyDraft: string;
  bpmSource: 'auto' | 'manual' | null;
  keySource: 'auto' | 'manual' | null;
  defaultAiButtons: DefaultAiButtonState[];
  customButtons: PreviewCustomButton[];
  activeMode: CoWriterMode;
  lyricists: PreviewLyricist[];
  activeLyricistIds: string[];
  mainAudioFile: File | null;
  audioUrl: string | null;
  audioName: string;
  duration: number;
  detectedBpm: number | null;
  detectedKey: string;
  detectedInstVibe: string;
  mainInstUserLockedVibe: boolean;
  mainInstNotes: string;
  mainInstMeta: AudioFilenameMetadata | null;
  mainInstDetectedLyrics: string;
  mainInstWaveformPeaks: number[];
  mainInstWaveformData: DetailedWaveformData | null;
  mainInstGridOriginSec: number;
  isManualGridOrigin: boolean;
  mainAudioCompact: { audioBase64: string; audioMimeType: string } | null;
  mainMarkers: MainInstrumentalMarker[];
  bpmGridActive: boolean;
  bpmGridDivision: BpmGridDivision;
  loopActive: boolean;
  audioRefs: PreviewAudioRef[];
  refRecorderSessions: Record<string, RecorderSessionState>;
  audioRefPluginSlotsMap: Record<string, AudioPluginSlotState[]>;
  imageRefs: PreviewImageRef[];
  activeImageIndex: number;
  artworkModalLayout: ArtworkModalLayoutSnapshot;
}

function clonePreviewSheets(items: PreviewLyricSheet[]): PreviewLyricSheet[] {
  return items.map((s) => ({
    ...s,
    title: s.title === undefined ? null : s.title,
    lockedLines: [...s.lockedLines],
    lastSelection: { ...s.lastSelection },
  }));
}

function cloneDefaultAiButtonsList(items: DefaultAiButtonState[]): DefaultAiButtonState[] {
  return items.map((b) => ({
    ...b,
    history: Array.isArray(b.history) ? b.history.map((h) => ({ ...h })) : [],
  }));
}

function cloneCustomButtonsList(items: PreviewCustomButton[]): PreviewCustomButton[] {
  return items.map((b) => ({
    ...b,
    history: Array.isArray(b.history) ? b.history.map((h) => ({ ...h })) : [],
  }));
}

function cloneLyricistsList(items: PreviewLyricist[]): PreviewLyricist[] {
  return items.map((l) => ({
    ...l,
    referenceLyrics: Array.isArray(l.referenceLyrics)
      ? l.referenceLyrics.map((r) => ({ ...r }))
      : [],
    profilePicture: l.profilePicture
      ? {
          ...l.profilePicture,
          crop: l.profilePicture.crop ? { ...l.profilePicture.crop } : { zoom: 1, panX: 0, panY: 0 },
        }
      : null,
    audioFiles: Array.isArray(l.audioFiles) ? l.audioFiles.map((a) => ({ ...a })) : [],
    imageFiles: Array.isArray(l.imageFiles) ? l.imageFiles.map((im) => ({ ...im })) : [],
    videoFiles: Array.isArray(l.videoFiles) ? l.videoFiles.map((v) => ({ ...v })) : [],
  }));
}

function cloneMainMarkersList(items: MainInstrumentalMarker[]): MainInstrumentalMarker[] {
  return items.map((m) => ({ ...m }));
}

function cloneAudioRefsList(items: PreviewAudioRef[]): PreviewAudioRef[] {
  return items.map((r) => ({ ...r }));
}

function cloneImageRefsList(items: PreviewImageRef[]): PreviewImageRef[] {
  return items.map((img) => ({
    ...img,
    regionNotes: { ...img.regionNotes },
    crop: { ...img.crop },
  }));
}

function clonePluginSlotsMap(
  map: Record<string, AudioPluginSlotState[]>
): Record<string, AudioPluginSlotState[]> {
  const out: Record<string, AudioPluginSlotState[]> = {};
  for (const [k, slots] of Object.entries(map || {})) {
    out[k] = Array.isArray(slots)
      ? slots.map((s) => ({
          ...s,
          params: { ...(s.params || {}) },
          plugin: s.plugin ? { ...s.plugin } : null,
        }))
      : [];
  }
  return out;
}

function sanitizeExportFilename(name: string, fallback = 'Untitled Song'): string {
  let cleaned = String(name || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
  cleaned = cleaned.replace(/[. ]+$/g, '').trim();
  return cleaned || fallback;
}

function isDefaultOrBlankSheetTitle(titleVal: string | null | undefined, sheetNumber: number): boolean {
  if (titleVal === null || titleVal === undefined) return true;
  const trimmed = String(titleVal).trim();
  if (!trimmed) return true;
  return trimmed.toLowerCase() === `sheet ${sheetNumber}`;
}

function getSheetDisplayTitleText(sheet: PreviewLyricSheet): string {
  if (sheet.title === null || sheet.title === undefined) {
    return `Sheet ${sheet.sheetNumber}`;
  }
  if (String(sheet.title).trim() === '') return '';
  return String(sheet.title);
}

function resolveSheetExportFilename(
  songTitle: string,
  sheetNumber: number,
  titleVal: string | null | undefined,
  ext = 'txt'
): string {
  const cleanExt = String(ext || 'txt').replace(/^\.+/, '').replace(/[^A-Za-z0-9_-]/g, '') || 'txt';
  const cleanSong = sanitizeExportFilename(songTitle, '');
  let stem: string;
  if (isDefaultOrBlankSheetTitle(titleVal, sheetNumber)) {
    stem = cleanSong ? `${cleanSong}-${sheetNumber}` : `Sheet ${sheetNumber}`;
  } else {
    stem = sanitizeExportFilename(String(titleVal), `Sheet ${sheetNumber}`);
  }
  return `${stem}.${cleanExt}`;
}

function replaceFileExtension(filename: string, newExt: string): string {
  const cleanExt = String(newExt || 'txt').replace(/^\.+/, '').replace(/[^A-Za-z0-9_-]/g, '') || 'txt';
  const raw = String(filename || 'file');
  const dot = raw.lastIndexOf('.');
  const base = dot > 0 ? raw.slice(0, dot) : raw;
  return `${base}.${cleanExt}`;
}

function formatBytesLabel(bytes: number | undefined): string {
  const n = Number(bytes || 0);
  if (!Number.isFinite(n) || n <= 0) return 'Media';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function escapeRtfText(str: string): string {
  let out = '';
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    const code = str.charCodeAt(i);
    if (ch === '\\' || ch === '{' || ch === '}') {
      out += `\\${ch}`;
    } else if (ch === '\r') {
      continue;
    } else if (ch === '\n') {
      out += '\\par\n';
    } else if (code > 127) {
      out += `\\u${code}?`;
    } else {
      out += ch;
    }
  }
  return out;
}

function formatTextExportBytes(
  textContent: string,
  ext: string,
  labelTitle: string,
  songTitle: string
): { bytes: Uint8Array; mimeType: string } {
  const cleanExt = (String(ext || 'txt').replace(/^\.+/, '').toLowerCase()) || 'txt';
  const body = String(textContent || '').replace(/\r\n/g, '\n');
  const enc = new TextEncoder();
  if (cleanExt === 'json') {
    const jsonStr = JSON.stringify(
      {
        songTitle: songTitle || '',
        sheetTitle: labelTitle || '',
        lines: body ? body.split('\n') : [],
        text: body,
      },
      null,
      2
    );
    return { bytes: enc.encode(jsonStr), mimeType: 'application/json;charset=utf-8' };
  }
  if (cleanExt === 'md') {
    const heading = labelTitle || songTitle || 'Lyrics';
    return { bytes: enc.encode(`# ${heading}\n\n${body}\n`), mimeType: 'text/markdown;charset=utf-8' };
  }
  if (cleanExt === 'lrc') {
    const lrcLines: string[] = [];
    if (songTitle) lrcLines.push(`[ti:${songTitle}]`);
    if (labelTitle) lrcLines.push(`[al:${labelTitle}]`);
    let sec = 0;
    for (const ln of body.split('\n')) {
      const stripped = ln.trim();
      if (!stripped) {
        lrcLines.push('');
        continue;
      }
      if (/^\[.+\]$/.test(stripped)) {
        lrcLines.push(stripped);
        continue;
      }
      const mm = String(Math.floor(sec / 60)).padStart(2, '0');
      const ss = String(sec % 60).padStart(2, '0');
      lrcLines.push(`[${mm}:${ss}.00]${stripped}`);
      sec += 4;
    }
    return { bytes: enc.encode(lrcLines.join('\n') + '\n'), mimeType: 'text/plain;charset=utf-8' };
  }
  if (cleanExt === 'rtf') {
    const rtfHeader = labelTitle ? `{\\b ${escapeRtfText(labelTitle)}}\\par\\par\n` : '';
    const rtfDoc = `{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0 Arial;}}\\fs22\n${rtfHeader}${escapeRtfText(body)}\n}`;
    return { bytes: enc.encode(rtfDoc), mimeType: 'application/rtf' };
  }
  return { bytes: enc.encode(body), mimeType: 'text/plain;charset=utf-8' };
}

const PKZIP_CRC32_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    tbl[i] = c >>> 0;
  }
  return tbl;
})();

function crc32Bytes(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = PKZIP_CRC32_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildStandardZip(entries: { name: string; bytes: Uint8Array }[]): Uint8Array {
  const enc = new TextEncoder();
  const now = new Date();
  const dosTime =
    ((now.getHours() & 0x1f) << 11) |
    ((now.getMinutes() & 0x3f) << 5) |
    (Math.floor(now.getSeconds() / 2) & 0x1f);
  const dosDate =
    (((Math.max(1980, now.getFullYear()) - 1980) & 0x7f) << 9) |
    (((now.getMonth() + 1) & 0x0f) << 5) |
    (now.getDate() & 0x1f);

  const usedNames = new Set<string>();
  const normalizedEntries = entries.map((entry, idx) => {
    let cleanName = String(entry.name || `file_${idx + 1}`).replace(/^[\\/]+/, '').replace(/[\\]/g, '/');
    if (usedNames.has(cleanName.toLowerCase())) {
      const dot = cleanName.lastIndexOf('.');
      const stem = dot > 0 ? cleanName.slice(0, dot) : cleanName;
      const suffix = dot > 0 ? cleanName.slice(dot) : '';
      let n = 2;
      while (usedNames.has(`${stem} (${n})${suffix}`.toLowerCase())) n++;
      cleanName = `${stem} (${n})${suffix}`;
    }
    usedNames.add(cleanName.toLowerCase());
    return {
      nameBytes: enc.encode(cleanName),
      data: entry.bytes,
      crc: crc32Bytes(entry.bytes),
    };
  });

  let offset = 0;
  const localChunks: Uint8Array[] = [];
  const centralChunks: Uint8Array[] = [];

  for (const item of normalizedEntries) {
    const nLen = item.nameBytes.length;
    const dLen = item.data.length;

    const lfh = new Uint8Array(30 + nLen);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8 filename bit
    lv.setUint16(8, 0, true); // STORE (0)
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, item.crc, true);
    lv.setUint32(18, dLen, true);
    lv.setUint32(22, dLen, true);
    lv.setUint16(26, nLen, true);
    lv.setUint16(28, 0, true);
    lfh.set(item.nameBytes, 30);

    const cdh = new Uint8Array(46 + nLen);
    const cv = new DataView(cdh.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, item.crc, true);
    cv.setUint32(20, dLen, true);
    cv.setUint32(24, dLen, true);
    cv.setUint16(28, nLen, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    cdh.set(item.nameBytes, 46);

    localChunks.push(lfh, item.data);
    centralChunks.push(cdh);
    offset += lfh.length + dLen;
  }

  const centralSize = centralChunks.reduce((acc, c) => acc + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, normalizedEntries.length, true);
  ev.setUint16(10, normalizedEntries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalLen = offset + centralSize + eocd.length;
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const ch of localChunks) {
    out.set(ch, pos);
    pos += ch.length;
  }
  for (const ch of centralChunks) {
    out.set(ch, pos);
    pos += ch.length;
  }
  out.set(eocd, pos);
  return out;
}

function applyBitTransparentAudio(el: HTMLAudioElement | null | undefined) {
  if (!el) return;
  try {
    el.playbackRate = 1.0;
    el.defaultPlaybackRate = 1.0;
    const ext = el as HTMLAudioElement & {
      preservesPitch?: boolean;
      mozPreservesPitch?: boolean;
      webkitPreservesPitch?: boolean;
    };
    if ('preservesPitch' in ext) ext.preservesPitch = false;
    if ('mozPreservesPitch' in ext) ext.mozPreservesPitch = false;
    if ('webkitPreservesPitch' in ext) ext.webkitPreservesPitch = false;
  } catch {}
}

function parseBpmAndKeyFromVibeText(text: string): { bpm: number | null; key: string } {
  const raw = String(text || '').trim();
  let bpm: number | null = null;
  const bpmMatch = raw.match(/\b(\d{2,3})\s*bpm\b/i);
  if (bpmMatch) {
    const n = Number(bpmMatch[1]);
    if (n >= 35 && n <= 260) bpm = n;
  }
  let key = '';
  const tokens = raw.split(/[·,|/]+/).map((t) => t.trim()).filter(Boolean);
  for (const tok of tokens) {
    if (/^\d{2,3}\s*bpm$/i.test(tok)) continue;
    const km = tok.match(/^([A-G](?:#|b)?(?:\s*(?:major|minor|maj|min|m))?)$/i);
    if (km) {
      key = km[1].replace(/\s+/g, ' ');
      break;
    }
  }
  return { bpm, key };
}

interface PreviewImageRef {
  id: string;
  name: string;
  url: string;
  file?: File;
  description: string;
  dimensionsText: string;
  width: number;
  height: number;
  regionNotes: Record<string, string>;
  vibeSummary: string;
  userLockedDescription: boolean;
  crop: { zoom: number; panX: number; panY: number };
  imageBase64?: string;
  mimeType?: string;
  aiAnalyzing?: boolean;
}

interface PreviewLyricistRefItem {
  id: string;
  libraryId?: string;
  title: string;
  fileName?: string;
  source: 'file' | 'manual' | 'library' | 'image';
  text: string;
  vibeSummary?: string;
  ocrText?: string;
  imageUrl?: string;
  lineCount: number;
}

interface PreviewBrowseCandidate {
  id: string;
  title: string;
  fileName?: string;
  source: 'file' | 'manual' | 'library' | 'image';
  text: string;
  vibeSummary?: string;
  ocrText?: string;
  imageUrl?: string;
  lineCount: number;
  checked: boolean;
}

interface PreviewLyricist {
  id: string;
  name: string;
  personality: string;
  referenceLyrics: PreviewLyricistRefItem[];
  sampleLyrics: string;
  styleNotes: string;
  voiceProfile: string;
  profilePicture?: LyricistProfileAvatar | null;
  audioFiles?: LyricistAudioItem[];
  imageFiles?: LyricistImageItem[];
  videoFiles?: LyricistVideoItem[];
}

function countPreviewLines(text: string): number {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean).length;
}

function derivePreviewLyricsTitle(text: string, fallback = 'New lyrics'): string {
  const lines = text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const firstLyric = lines.find((ln) => !/^\[.+\]$/.test(ln)) || lines[0] || '';
  return firstLyric ? firstLyric.slice(0, 42) : fallback;
}

function isPreviewImageCandidate(file: File): boolean {
  const fname = file.name.toLowerCase();
  const ftype = file.type.toLowerCase();
  return ftype.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp|svg|avif|ico|tiff?|heic|heif)$/i.test(fname);
}

function analyzePreviewLyricistSamples(
  sampleLyrics: string,
  personality = '',
  referenceLyrics: PreviewLyricistRefItem[] = []
): string {
  const combinedText =
    sampleLyrics.trim() ||
    referenceLyrics
      .map((r) => (r.source === 'image' ? r.ocrText || '' : r.text).trim())
      .filter(Boolean)
      .join('\n\n');
  const rawLines = combinedText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^\[.+\]$/.test(l));
  const cleanPersonality = personality.trim();
  const imgVibes = referenceLyrics
    .filter((r) => r.source === 'image' && r.vibeSummary)
    .map((r) => r.vibeSummary as string);
  if (rawLines.length === 0) {
    const parts = [imgVibes[0] ? `Visual mood: ${imgVibes[0]}` : '', cleanPersonality].filter(Boolean);
    return parts.join(' · ') || 'Custom lyrics persona';
  }
  const wordCounts = rawLines.map((l) => (l.match(/[A-Za-z0-9']+/g) || []).length);
  const avgWords = wordCounts.reduce((a, b) => a + b, 0) / Math.max(1, wordCounts.length);
  const cadence =
    avgWords <= 5.5
      ? 'short punchy lines'
      : avgWords <= 9.0
      ? 'mid-length conversational phrasing'
      : 'detailed narrative lines';

  const endWords = rawLines
    .map((l) => {
      const m = l.match(/([A-Za-z']+)(?:[^A-Za-z']*)$/);
      return m ? m[1].toLowerCase() : '';
    })
    .filter(Boolean);
  let rhymePairs = 0;
  for (let i = 1; i < endWords.length; i++) {
    const a = endWords[i - 1];
    const b = endWords[i];
    if (a && b && a !== b && a.slice(-2) === b.slice(-2)) rhymePairs++;
  }
  const rhymeStyle = rhymePairs > 0 ? 'tight end-rhyme structure' : 'natural / slant-rhyme flow';
  const lowered = ` ${rawLines.join(' ').toLowerCase()} `;
  const firstPersonHits = [' i ', " i'm ", " i've ", ' my ', ' me '].reduce(
    (acc, w) => acc + (lowered.includes(w) ? 1 : 0),
    0
  );
  const pov = firstPersonHits >= 2 ? 'intimate first-person voice' : 'vivid observational voice';
  const base = `${rawLines.length} reference line${rawLines.length === 1 ? '' : 's'} · ${cadence} · ${rhymeStyle} · ${pov}`;
  return cleanPersonality ? `${cleanPersonality} · ${base}` : base;
}

interface PreviewProject {
  title: string;
  subject: string;
  perspective: string;
  emotionalDirection: string;
  emotionalIntensity: 'Low' | 'Medium' | 'High';
  syllableTarget: number;
  acceptedReferences: string;
  manualBpm: string;
  manualKey: string;
  lyricsText: string;
  lockedLines: string[];
}

const INITIAL_PREVIEW: PreviewProject = {
  title: '',
  subject: '',
  perspective: 'First person (I)',
  emotionalDirection: '',
  emotionalIntensity: 'Medium',
  syllableTarget: 8,
  acceptedReferences: '',
  manualBpm: '',
  manualKey: '',
  lyricsText: '',
  lockedLines: [],
};

const DOWNLOAD_ITEMS = [
  {
    name: 'Portable Python 3.12 (Windows x86_64)',
    pattern: 'cpython-3.12.*-x86_64-pc-windows-msvc-install_only.tar.gz',
    url: 'https://github.com/astral-sh/python-build-standalone/releases',
    downloadSize: '~28 MB',
    installedSize: '~90 MB',
    license: 'PSF-2.0',
    purpose: 'Self-contained 64-bit Python 3.12 runtime on D:\\SongwriterAI\\runtime\\python.',
    requiredM1: true,
  },
  {
    name: 'llama.cpp Windows x64 CPU (Pinned b12628)',
    pattern: 'llama-b12628-bin-win-cpu-x64.zip',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b12628/llama-b12628-bin-win-cpu-x64.zip',
    downloadSize: '~35 MB',
    installedSize: '~85 MB',
    license: 'MIT',
    purpose: 'Pinned Windows x64 CPU llama-server.exe process bound to 127.0.0.1.',
    requiredM1: true,
  },
  {
    name: 'Qwen3-4B Q4_K_M GGUF Weights',
    pattern: 'Qwen3-4B-Q4_K_M.gguf',
    url: 'https://huggingface.co/Qwen/Qwen3-4B-GGUF/resolve/main/Qwen3-4B-Q4_K_M.gguf',
    downloadSize: '~2.50 GB',
    installedSize: '~2.50 GB (~3.5-5.5 GB RAM)',
    license: 'Apache-2.0',
    purpose: 'Default offline lyric generation model (CPU-first; avoids 3 GB GTX 1060 VRAM overflow).',
    requiredM1: true,
  },
  {
    name: 'FFmpeg Essentials Windows x64',
    pattern: 'ffmpeg-release-essentials.zip',
    url: 'https://www.gyan.dev/ffmpeg/builds/',
    downloadSize: '~85 MB',
    installedSize: '~140 MB',
    license: 'GPL-3.0',
    purpose: 'Optional in Milestone 1; required in Milestone 2 for BPM/key & audio analysis.',
    requiredM1: false,
  },
];

const TEST_LEDGER = [
  {
    category: '1. Unit Tests',
    scope: 'D: storage & cache env scoping, Lyricist CRUD/validation/uncapped Personality/unlimited refs & Reference Library + Image OCR/vibe & legacy migration, 7-mode Lyricist prompt matrix, blank defaults, universal audio validation, BPM/Key DSP accuracy, tempo/key/rhyme helpers, Qwen <think> stripping, exact HTML/Preview placeholders & Window 1/2/3/4 copy, upload labels/icons & menu order',
    status: 'PASS',
    evidence: '17 unit & HTML/preview structure tests passed via python3 -m unittest',
  },
  {
    category: '2. Mocked Interface & DOM Tests',
    scope: 'ThreadingHTTPServer + mocked llama-server bridge + Node VM live app.js DOM harness: Song Title Enter-lock/unlock, BPM/Key x-unlock, Window 1 -> Window 2 Create a Lyricist -> Window 3 Reference lyrics & songs (unlimited .txt/.md/.lrc/.srt/.rtf + image files, Songs tab, search, Edit .txt, corner x delete, Apply) -> Window 4 Add lyrics (OK) + multi-Lyricist songwriting matrix',
    status: 'PASS',
    evidence: '4 end-to-end HTTP + multi-Lyricist interactive DOM tests passed in sandbox',
  },
  {
    category: '3. Real Model Integration Tests',
    scope: 'Actual llama-server.exe (b12628) loading Qwen3-4B-Q4_K_M.gguf and generating lyric completions on CPU',
    status: 'NOT RUN',
    evidence: 'Requires Windows PC execution with Qwen3-4B-Q4_K_M.gguf in D:\\SongwriterAI\\models',
  },
  {
    category: '4. Windows Acceptance Tests',
    scope: 'D:\\SongwriterAI writability, zero C: fallback, SETUP.bat / START_APP.bat / CHECK_APP.bat exit codes, disconnected operation',
    status: 'BLOCKED',
    evidence: 'Cloud preview runs on Linux sandbox; skipped cleanly in test_windows_acceptance.py',
  },
  {
    category: '5. Human Writing-Quality Review',
    scope: 'Singability, rhyme adherence, right-click next-line flow, and lyric naturalness with your real instrumental',
    status: 'NOT RUN',
    evidence: 'Awaits your hands-on evaluation on Windows',
  },
];

function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

interface PreviewAudioAnalysis {
  estimatedBpm: number | null;
  bpmConfidence: number;
  bpmCandidates: number[];
  estimatedKey: string;
  keyConfidence: number;
  vibeSummary: string;
}

const PREVIEW_NON_AUDIO_EXTS = /\.(txt|md|json|csv|xml|html|htm|css|js|ts|tsx|py|bat|sh|exe|dll|zip|pdf|png|jpg|jpeg|webp|gif|svg)$/i;

function isPreviewAudioFile(file: File): boolean {
  if (PREVIEW_NON_AUDIO_EXTS.test(file.name)) return false;
  if (file.type && file.type.startsWith('audio/')) return true;
  return /\.(mp3|wav|m4a|flac|ogg|oga|opus|aac|aiff|aif|wma|alac|caf|webm|mka|mp2|ac3|amr|3gp|m4b|m4r|wv|mpc|mid|midi|spx|au|snd|dts|tta|dsf|dff|ra|rm)$/i.test(
    file.name
  );
}

function analyzeAudioBufferFast(decoded: AudioBuffer | null, file: File): PreviewAudioAnalysis {
  const res = analyzeAudioBufferDsp(decoded, file);
  return {
    estimatedBpm: res.estimatedBpm,
    bpmConfidence: res.bpmConfidence,
    bpmCandidates: res.bpmCandidates,
    estimatedKey: res.estimatedKey,
    keyConfidence: res.keyConfidence,
    vibeSummary: res.vibeSummary,
  };
}

async function analyzePreviewAudioFile(file: File): Promise<PreviewAudioAnalysis> {
  try {
    const decoded = await decodeAudioFileOnce(file);
    return analyzeAudioBufferFast(decoded, file);
  } catch {
    return {
      estimatedBpm: null,
      bpmConfidence: 0,
      bpmCandidates: [],
      estimatedKey: '',
      keyConfidence: 0,
      vibeSummary: `Uploaded reference (${file.name})`,
    };
  }
}

interface PreviewImageAnalysisDetails {
  description: string;
  dimensionsText: string;
  width: number;
  height: number;
  regionNotes: Record<string, string>;
  vibeSummary: string;
  imageBase64?: string;
  mimeType?: string;
}

async function analyzePreviewImageFileDetailed(file: File): Promise<PreviewImageAnalysisDetails> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const w = img.naturalWidth || img.width || 0;
        const h = img.naturalHeight || img.height || 0;
        const dimensionsText = w && h ? `(${w}x${h})` : '';
        const sz = 64;
        const canvas = document.createElement('canvas');
        canvas.width = sz;
        canvas.height = sz;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          URL.revokeObjectURL(url);
          const desc = `Uploaded Album Artwork (${file.name})`;
          resolve({
            description: desc,
            dimensionsText,
            width: w,
            height: h,
            regionNotes: {},
            vibeSummary: `${desc}${dimensionsText ? ` ${dimensionsText}` : ''}`.trim(),
          });
          return;
        }
        ctx.drawImage(img, 0, 0, sz, sz);
        const px = ctx.getImageData(0, 0, sz, sz).data;
        const n = sz * sz;
        let sR = 0, sG = 0, sB = 0, sL = 0, sS = 0;
        const lumas: number[] = [];
        const grid = Array.from({ length: 9 }, () => ({ n: 0, r: 0, g: 0, b: 0, l: 0, s: 0 }));
        for (let y = 0; y < sz; y++) {
          const gy = Math.min(2, Math.floor((y * 3) / sz));
          for (let x = 0; x < sz; x++) {
            const gx = Math.min(2, Math.floor((x * 3) / sz));
            const i = (y * sz + x) * 4;
            const r = px[i], g = px[i + 1], b = px[i + 2];
            sR += r; sG += g; sB += b;
            const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
            sL += luma;
            lumas.push(luma);
            const mx = Math.max(r, g, b);
            const mn = Math.min(r, g, b);
            const sat = mx === 0 ? 0 : (mx - mn) / mx;
            sS += sat;
            const cell = grid[gy * 3 + gx];
            cell.n += 1; cell.r += r; cell.g += g; cell.b += b; cell.l += luma; cell.s += sat;
          }
        }
        const avgR = sR / n, avgG = sG / n, avgB = sB / n, avgL = sL / n, avgS = sS / n;
        let vL = 0;
        for (const l of lumas) vL += (l - avgL) * (l - avgL);
        const stdL = Math.sqrt(vL / n);

        const describeCell = (r: number, g: number, b: number, l: number, s: number) => {
          const light = l < 58 ? 'deep shadow' : l < 110 ? 'dim moody light' : l > 185 ? 'bright glow' : 'balanced light';
          let hue = 'neutral tones';
          if (s < 0.14) hue = 'monochrome tones';
          else if (r > b + 28 && r >= g) hue = g > 110 ? 'warm amber & gold' : 'crimson & warm red';
          else if (b > r + 24 && b >= g) hue = 'cool blue & cyan';
          else if (r > g + 20 && b > g + 20) hue = 'violet & magenta';
          else if (g >= r && g >= b) hue = 'emerald & forest green';
          return `${light}, ${hue}`;
        };
        const regionKeys = [
          'top-left', 'top-center', 'top-right',
          'middle-left', 'center', 'middle-right',
          'bottom-left', 'bottom-center', 'bottom-right',
        ];
        const regionNotes: Record<string, string> = {};
        regionKeys.forEach((k, idx) => {
          const c = grid[idx];
          if (c.n > 0) regionNotes[k] = describeCell(c.r / c.n, c.g / c.n, c.b / c.n, c.l / c.n, c.s / c.n);
        });

        let brightness = 'twilight / balanced lighting';
        if (avgL < 58) brightness = 'dark / nocturnal shadow';
        else if (avgL < 105) brightness = 'moody / dim atmosphere';
        else if (avgL > 185) brightness = 'bright / sunlit clarity';

        let palette = 'neutral balanced tones';
        if (avgS < 0.14) palette = 'monochrome / muted grayscale';
        else if (avgR > avgB + 28 && avgR >= avgG) palette = avgG > 110 ? 'warm amber & golden glow' : 'fiery crimson & warm red';
        else if (avgB > avgR + 24 && avgB >= avgG) palette = 'cool midnight blue & cyan';
        else if (avgR > avgG + 20 && avgB > avgG + 20) palette = 'neon violet & magenta dusk';
        else if (avgG >= avgR && avgG >= avgB) palette = 'earthy forest & emerald';

        let contrast = 'soft hazy texture';
        if (stdL > 68) contrast = 'high-contrast dramatic';
        else if (avgS > 0.45) contrast = 'vivid saturated mood';

        let imageBase64: string | undefined;
        let mimeType = 'image/jpeg';
        try {
          const maxSide = 768;
          const scale = w > 0 && h > 0 ? Math.min(1, maxSide / Math.max(w, h)) : 1;
          const encCanvas = document.createElement('canvas');
          encCanvas.width = Math.max(64, Math.round((w || 512) * scale));
          encCanvas.height = Math.max(64, Math.round((h || 512) * scale));
          const encCtx = encCanvas.getContext('2d');
          if (encCtx) {
            encCtx.drawImage(img, 0, 0, encCanvas.width, encCanvas.height);
            const dataUrl = encCanvas.toDataURL('image/jpeg', 0.85);
            imageBase64 = dataUrl.split(',')[1];
          }
        } catch {}

        URL.revokeObjectURL(url);
        const description = `${brightness} · ${palette} · ${contrast}`;
        const vibeSummary = `${description}${dimensionsText ? ` ${dimensionsText}` : ''}`;
        resolve({
          description,
          dimensionsText,
          width: w,
          height: h,
          regionNotes,
          vibeSummary,
          imageBase64,
          mimeType,
        });
      } catch {
        URL.revokeObjectURL(url);
        const desc = `Uploaded Album Artwork (${file.name})`;
        resolve({
          description: desc,
          dimensionsText: '',
          width: 0,
          height: 0,
          regionNotes: {},
          vibeSummary: desc,
        });
      }
    };
    img.onerror = async () => {
      URL.revokeObjectURL(url);
      try {
        const buf = await file.slice(0, 65536).arrayBuffer();
        const bytes = new Uint8Array(buf);
        const ext = (file.name.split('.').pop() || 'image').toUpperCase();
        let sum = 0;
        const limit = Math.min(bytes.length, 4096);
        for (let i = 0; i < limit; i++) sum += bytes[i];
        const mean = limit ? sum / limit : 128;
        const brightness =
          mean < 88
            ? 'dark / moody shadow'
            : mean > 170
            ? 'bright / crisp exposure'
            : 'twilight / balanced atmosphere';
        const words = file.name.replace(/\.[^.]+$/, '').split(/[_\-\s.]+/).filter((w) => w.length >= 3);
        const motif = words.length ? `inspired by "${words.slice(0, 4).join(' ')}"` : `${ext} visual artwork`;
        const desc = `${brightness} · ${motif}`;
        resolve({
          description: desc,
          dimensionsText: '',
          width: 0,
          height: 0,
          regionNotes: {},
          vibeSummary: desc,
        });
      } catch {
        const desc = `Visual artwork reference (${file.name})`;
        resolve({
          description: desc,
          dimensionsText: '',
          width: 0,
          height: 0,
          regionNotes: {},
          vibeSummary: desc,
        });
      }
    };
    img.src = url;
  });
}

async function analyzePreviewImageFile(file: File): Promise<string> {
  const res = await analyzePreviewImageFileDetailed(file);
  return res.vibeSummary;
}

async function renderCroppedImageBase64(
  imageUrl: string,
  crop: { zoom: number; panX: number; panY: number }
): Promise<string | null> {
  if (!imageUrl || crop.zoom <= 1.01) return null;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val: string | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      resolve(val);
    };
    const timeoutId = window.setTimeout(() => finish(null), 2500);
    const img = new Image();
    img.onload = () => {
      try {
        const side = 512;
        const canvas = document.createElement('canvas');
        canvas.width = side;
        canvas.height = side;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          finish(null);
          return;
        }
        ctx.fillStyle = '#09090b';
        ctx.fillRect(0, 0, side, side);
        const nw = img.naturalWidth || img.width || side;
        const nh = img.naturalHeight || img.height || side;
        const fitScale = Math.min(side / nw, side / nh);
        const dw = nw * fitScale;
        const dh = nh * fitScale;
        ctx.save();
        ctx.translate(side / 2 + crop.panX * side, side / 2 + crop.panY * side);
        ctx.scale(crop.zoom, crop.zoom);
        ctx.drawImage(img, -dw / 2, -dh / 2, dw, dh);
        ctx.restore();
        const dataUrl = canvas.toDataURL('image/jpeg', 0.88);
        finish(dataUrl.split(',')[1] || null);
      } catch {
        finish(null);
      }
    };
    img.onerror = () => finish(null);
    img.src = imageUrl;
  });
}

async function renderLosslessCroppedArtworkPngBytes(
  imageUrl: string,
  crop: { zoom: number; panX: number; panY: number }
): Promise<Uint8Array | null> {
  if (!imageUrl || Number(crop?.zoom || 1) <= 1.001) return null;
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const nw = img.naturalWidth || img.width || 1024;
        const nh = img.naturalHeight || img.height || 1024;
        const side = Math.min(8192, Math.max(64, nw, nh));
        const canvas = document.createElement('canvas');
        canvas.width = side;
        canvas.height = side;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.fillStyle = '#09090b';
        ctx.fillRect(0, 0, side, side);
        const fitScale = Math.min(side / nw, side / nh);
        const dw = nw * fitScale;
        const dh = nh * fitScale;
        ctx.save();
        ctx.translate(side / 2 + (Number(crop.panX) || 0) * side, side / 2 + (Number(crop.panY) || 0) * side);
        ctx.scale(Number(crop.zoom) || 1, Number(crop.zoom) || 1);
        ctx.drawImage(img, -dw / 2, -dh / 2, dw, dh);
        ctx.restore();
        canvas.toBlob(
          async (blob) => {
            if (!blob) {
              resolve(null);
              return;
            }
            try {
              resolve(new Uint8Array(await blob.arrayBuffer()));
            } catch {
              resolve(null);
            }
          },
          'image/png'
        );
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = imageUrl;
  });
}

function computePreviewViewportLocked(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return true;
  const doc = document as Document & { webkitFullscreenElement?: Element | null };
  if (doc.fullscreenElement || doc.webkitFullscreenElement) return true;
  if (window.matchMedia?.('(display-mode: fullscreen)')?.matches) return true;
  const iw = Number(window.innerWidth) || 1280;
  const ih = Number(window.innerHeight) || 720;
  if (iw >= 768 && ih >= 480) return true;
  const ow = Number(window.outerWidth) || 0;
  const oh = Number(window.outerHeight) || 0;
  const aw = Number(window.screen?.availWidth) || 0;
  const ah = Number(window.screen?.availHeight) || 0;
  const sw = Number(window.screen?.width) || aw;
  const sh = Number(window.screen?.height) || ah;
  if (sw > 0 && sh > 0 && ow >= sw - 16 && oh >= sh - 16) return true;
  if (aw > 0 && ah > 0 && ow > 0 && oh > 0) {
    return ow >= aw - 40 && oh >= ah - 130;
  }
  return iw >= 1024;
}

export default function App() {
  const [activeTab, setActiveTab] = useState<MainTab>('preview');
  const isPreviewHost = useMemo(() => isDevEditorPreviewHost(), []);
  const [globalContextMenu, setGlobalContextMenu] = useState<{
    x: number;
    y: number;
    targetEl: HTMLElement | null;
    isEditable: boolean;
    hasSelection: boolean;
    selStart: number;
    selEnd: number;
    selectedText: string;
  } | null>(null);
  const [quickPasteModal, setQuickPasteModal] = useState<{
    onApply: (text: string) => void;
    label: string;
  } | null>(null);
  const [bundleFiles, setBundleFiles] = useState<BundleFileInfo[]>([]);
  const [selectedFile, setSelectedFile] = useState<string>('SETUP.bat');
  const [selectedContent, setSelectedContent] = useState<string>('');
  const [fileLoading, setFileLoading] = useState<boolean>(false);
  const [copiedPath, setCopiedPath] = useState<boolean>(false);
  const [diagCopied, setDiagCopied] = useState<boolean>(false);
  const [aiWorkspaceThreads, setAiWorkspaceThreads] = useState<AiChatThread[]>([]);
  const [aiWorkspaceActiveThreadId, setAiWorkspaceActiveThreadId] = useState<string | null>(null);
  const [aiWorkspaceLibraryItems, setAiWorkspaceLibraryItems] = useState<AiLibraryItem[]>([]);
  const [aiWorkspaceBots, setAiWorkspaceBots] = useState<AiBotDefinition[]>([]);
  const [aiWorkspaceProjects, setAiWorkspaceProjects] = useState<AiProjectItem[]>([]);
  const [aiWorkspaceModelSettings, setAiWorkspaceModelSettings] = useState<AiSessionModelSettings>(() => ({
    ...DEFAULT_AI_SESSION_MODEL_SETTINGS,
  }));
  const aiWorkspaceThreadsRef = useRef<AiChatThread[]>([]);
  aiWorkspaceThreadsRef.current = aiWorkspaceThreads;
  const aiWorkspaceActiveThreadIdRef = useRef<string | null>(null);
  aiWorkspaceActiveThreadIdRef.current = aiWorkspaceActiveThreadId;
  const aiWorkspaceLibraryItemsRef = useRef<AiLibraryItem[]>([]);
  aiWorkspaceLibraryItemsRef.current = aiWorkspaceLibraryItems;
  const aiWorkspaceBotsRef = useRef<AiBotDefinition[]>([]);
  aiWorkspaceBotsRef.current = aiWorkspaceBots;
  const aiWorkspaceProjectsRef = useRef<AiProjectItem[]>([]);
  aiWorkspaceProjectsRef.current = aiWorkspaceProjects;
  const aiWorkspaceModelSettingsRef = useRef<AiSessionModelSettings>(aiWorkspaceModelSettings);
  aiWorkspaceModelSettingsRef.current = aiWorkspaceModelSettings;
  const [proToolsCompanion, setProToolsCompanion] = useState<ProToolsCompanionState>(() => ({
    ...DEFAULT_PROTOOLS_COMPANION_STATE,
    geometry: { ...DEFAULT_PROTOOLS_COMPANION_STATE.geometry },
    magicWandPos: { ...DEFAULT_PROTOOLS_COMPANION_STATE.magicWandPos },
  }));
  const proToolsCompanionRef = useRef<ProToolsCompanionState>(proToolsCompanion);
  proToolsCompanionRef.current = proToolsCompanion;
  const [voiceStateSnapshot, setVoiceStateSnapshot] = useState<AiVoiceSystemState | null>(null);

  // Studio preview state
  const [preview, setPreview] = useState<PreviewProject>(INITIAL_PREVIEW);
  const [sheets, setSheets] = useState<PreviewLyricSheet[]>(() => {
    let savedTitles: Record<string, string | null> = {};
    try {
      const raw = window.localStorage.getItem('songwriter_preview_sheet_titles');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') savedTitles = parsed;
      }
    } catch {}
    const resolveSavedTitle = (id: string): string | null =>
      Object.prototype.hasOwnProperty.call(savedTitles, id) ? savedTitles[id] : null;
    return [
      {
        id: 'sheet-1',
        sheetNumber: 1,
        title: resolveSavedTitle('sheet-1'),
        lyricsText: INITIAL_PREVIEW.lyricsText,
        lockedLines: [...INITIAL_PREVIEW.lockedLines],
        width: null,
        minimized: false,
        minimizedAt: null,
        lastSelection: { selStart: 0, selEnd: 0 },
      },
      {
        id: 'sheet-2',
        sheetNumber: 2,
        title: resolveSavedTitle('sheet-2'),
        lyricsText: '',
        lockedLines: [],
        width: null,
        minimized: false,
        minimizedAt: null,
        lastSelection: { selStart: 0, selEnd: 0 },
      },
    ];
  });
  const [editingSheetTitleId, setEditingSheetTitleId] = useState<string | null>(null);
  const [sheetTitleDraft, setSheetTitleDraft] = useState<string>('');
  const sheetTitleInputRef = useRef<HTMLInputElement | null>(null);
  const [activeSheetId, setActiveSheetId] = useState<string>('sheet-1');
  const [undoStack, setUndoStack] = useState<PreviewHistorySnapshot[]>([]);
  const [redoStack, setRedoStack] = useState<PreviewHistorySnapshot[]>([]);
  const undoStackRef = useRef<PreviewHistorySnapshot[]>([]);
  undoStackRef.current = undoStack;
  const redoStackRef = useRef<PreviewHistorySnapshot[]>([]);
  redoStackRef.current = redoStack;
  const mediaBlobUrlsRef = useRef<Set<string>>(new Set());
  const trackMediaBlobUrl = (url: string | null | undefined) => {
    if (url && url.startsWith('blob:')) {
      mediaBlobUrlsRef.current.add(url);
    }
    return url;
  };
  const [draggingSwapSheetId, setDraggingSwapSheetId] = useState<string | null>(null);
  const sheetSwapDragRef = useRef<{
    dragging: boolean;
    sheetId: string | null;
    startX: number;
    startSnap: PreviewHistorySnapshot | null;
    moved: boolean;
  }>({
    dragging: false,
    sheetId: null,
    startX: 0,
    startSnap: null,
    moved: false,
  });
  const sheetResizeRef = useRef<{
    resizing: boolean;
    sheetId: string | null;
    startX: number;
    startY: number;
    startWidth: number;
    startHeight: number;
    startSnap: PreviewHistorySnapshot | null;
    moved: boolean;
  }>({
    resizing: false,
    sheetId: null,
    startX: 0,
    startY: 0,
    startWidth: 760,
    startHeight: 420,
    startSnap: null,
    moved: false,
  });
  const [resizingSheetId, setResizingSheetId] = useState<string | null>(null);
  const [sharedSheetHeight, setSharedSheetHeight] = useState<number | null>(null);
  const [lyricsPreviewFullscreen, setLyricsPreviewFullscreen] = useState<boolean>(false);
  const lyricsPreviewFullscreenRef = useRef<boolean>(false);
  lyricsPreviewFullscreenRef.current = lyricsPreviewFullscreen;
  const [lyricsDictating, setLyricsDictating] = useState<boolean>(false);
  const [lyricsTranscribing, setLyricsTranscribing] = useState<boolean>(false);
  const [lyricsRecordingTranscribe, setLyricsRecordingTranscribe] = useState<boolean>(false);
  const [lyricsMicLabel, setLyricsMicLabel] = useState<string>('');
  const [lyricsAudioInputs, setLyricsAudioInputs] = useState<RankedAudioInputDevice[]>([]);
  const [lyricsAutoInputMode, setLyricsAutoInputMode] = useState<boolean>(true);
  const [lyricsSelectedInputId, setLyricsSelectedInputId] = useState<string>('');
  const [lyricsSelectedChannel, setLyricsSelectedChannel] = useState<'Input 1' | 'Input 2' | 'Stereo (1+2)'>('Input 1');
  const [lyricsMicLevel, setLyricsMicLevel] = useState<number>(0);
  const [lyricsPlusMenuOpen, setLyricsPlusMenuOpen] = useState<boolean>(false);
  const [lyricsPendingTranscript, setLyricsPendingTranscript] = useState<{
    id: string;
    name: string;
    text: string;
    formattedText: string;
  } | null>(null);
  const [lyricsVoiceOpen, setLyricsVoiceOpen] = useState<boolean>(false);
  const [lyricsVoiceSettings, setLyricsVoiceSettings] = useState<AiVoiceBehaviorSettings>(() => {
    try {
      const raw = window.localStorage.getItem('songwriter_ai_voice_settings');
      if (raw) return normalizeAiVoiceBehaviorSettings(JSON.parse(raw));
    } catch {}
    return DEFAULT_AI_VOICE_BEHAVIOR_SETTINGS;
  });
  const lyricsSpeechQueueRef = useRef(createVoiceSpeechQueueController());
  const lyricsVoiceHistoryRef = useRef<Array<{ role: 'user' | 'assistant'; content: string }>>([]);
  const lyricsSpeechRecRef = useRef<any>(null);
  const lyricsMediaRecRef = useRef<MediaRecorder | null>(null);
  const lyricsMicStreamRef = useRef<MediaStream | null>(null);
  const lyricsMicAudioCtxRef = useRef<AudioContext | null>(null);
  const lyricsMicLevelRafRef = useRef<number>(0);
  const lyricsDictatePrefixRef = useRef<string>('');
  const lyricsTranscribeRecRef = useRef<MediaRecorder | null>(null);
  const lyricsTranscribeStreamRef = useRef<MediaStream | null>(null);
  const lyricsAudioFileInputRef = useRef<HTMLInputElement | null>(null);
  const [fullscreenSheetWidths, setFullscreenSheetWidths] = useState<Record<string, number>>(() => {
    try {
      const raw = window.localStorage.getItem('songwriter_preview_fs_sheet_widths');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          const clean: Record<string, number> = {};
          for (const [k, v] of Object.entries(parsed)) {
            const num = Number(v);
            if (Number.isFinite(num) && num >= 160 && num <= 2400) {
              clean[k] = Math.round(num);
            }
          }
          return clean;
        }
      }
    } catch {}
    return {};
  });
  const fullscreenSheetWidthsRef = useRef<Record<string, number>>(fullscreenSheetWidths);
  fullscreenSheetWidthsRef.current = fullscreenSheetWidths;
  const [fullscreenSheetHeight, setFullscreenSheetHeight] = useState<number | null>(() => {
    try {
      const raw = Number(window.localStorage.getItem('songwriter_preview_fs_sheet_height'));
      if (Number.isFinite(raw) && raw >= 150 && raw <= 1600) return Math.round(raw);
    } catch {}
    return null;
  });
  const fullscreenSheetHeightRef = useRef<number | null>(fullscreenSheetHeight);
  fullscreenSheetHeightRef.current = fullscreenSheetHeight;
  const [stageAvailWidth, setStageAvailWidth] = useState<number>(800);
  const sheetTextareaRefs = useRef<Record<string, HTMLTextAreaElement | null>>({});
  const sheetCardRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const sheetsRef = useRef<PreviewLyricSheet[]>(sheets);
  sheetsRef.current = sheets;
  const activeSheetIdRef = useRef<string>(activeSheetId);
  activeSheetIdRef.current = activeSheetId;

  const [setupOpen, setSetupOpen] = useState<boolean>(true);
  type TopbarOrderId = 'setup' | 'preview' | 'studio' | 'ai' | 'protools';
  const DEFAULT_TOPBAR_ORDER: TopbarOrderId[] = ['setup', 'preview', 'studio', 'ai', 'protools'];
  const [topbarTabOrder, setTopbarTabOrder] = useState<TopbarOrderId[]>(() => {
    try {
      const migrated = window.localStorage.getItem('songwriter_topbar_nav_order_v3_migrated') === '1';
      if (!migrated) {
        window.localStorage.setItem('songwriter_topbar_nav_order_v3_migrated', '1');
        window.localStorage.setItem('songwriter_topbar_nav_order', JSON.stringify(DEFAULT_TOPBAR_ORDER));
        return DEFAULT_TOPBAR_ORDER;
      }
      const saved = JSON.parse(window.localStorage.getItem('songwriter_topbar_nav_order') || 'null');
      if (Array.isArray(saved)) {
        const valid = saved.filter((x): x is TopbarOrderId =>
          x === 'setup' || x === 'preview' || x === 'studio' || x === 'ai' || x === 'protools'
        );
        const unique = Array.from(new Set<TopbarOrderId>([...valid, ...DEFAULT_TOPBAR_ORDER]));
        if (unique.length === DEFAULT_TOPBAR_ORDER.length) return unique;
      }
    } catch {}
    return DEFAULT_TOPBAR_ORDER;
  });
  const [draggingTopbarId, setDraggingTopbarId] = useState<TopbarOrderId | null>(null);
  const topbarDragRef = useRef<{
    id: TopbarOrderId | null;
    startX: number;
    moved: boolean;
  }>({ id: null, startX: 0, moved: false });
  const topbarBtnRefs = useRef<Partial<Record<TopbarOrderId, HTMLButtonElement | null>>>({});
  const topbarSuppressClickRef = useRef<TopbarOrderId | null>(null);
  useEffect(() => {
    try {
      window.localStorage.setItem('songwriter_topbar_nav_order', JSON.stringify(topbarTabOrder));
    } catch {}
  }, [topbarTabOrder]);
  useEffect(() => {
    if (!draggingTopbarId) return;
    const onMove = (ev: PointerEvent) => {
      const st = topbarDragRef.current;
      if (!st.id) return;
      if (!st.moved && Math.abs(ev.clientX - st.startX) >= 5) {
        st.moved = true;
      }
      if (!st.moved) return;
      const draggedId = st.id;
      setTopbarTabOrder((prev) => {
        const curIdx = prev.indexOf(draggedId);
        if (curIdx < 0) return prev;
        let targetIdx = curIdx;
        for (let i = 0; i < prev.length; i++) {
          const otherId = prev[i];
          if (otherId === draggedId) continue;
          const el = topbarBtnRefs.current[otherId];
          if (!el) continue;
          const r = el.getBoundingClientRect();
          if (r.width <= 0) continue;
          const mid = r.left + r.width / 2;
          if (i < curIdx && ev.clientX < mid) {
            targetIdx = i;
            break;
          }
          if (i > curIdx && ev.clientX > mid) {
            targetIdx = i;
          }
        }
        if (targetIdx === curIdx) return prev;
        const next = [...prev];
        next.splice(curIdx, 1);
        next.splice(targetIdx, 0, draggedId);
        return next;
      });
    };
    const onUp = () => {
      const st = topbarDragRef.current;
      if (st.id && st.moved) {
        topbarSuppressClickRef.current = st.id;
        window.setTimeout(() => {
          if (topbarSuppressClickRef.current === st.id) topbarSuppressClickRef.current = null;
        }, 120);
      }
      topbarDragRef.current = { id: null, startX: 0, moved: false };
      setDraggingTopbarId(null);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [draggingTopbarId]);
  const [setupWidth, setSetupWidth] = useState<number>(() => {
    try {
      const raw = Number(window.localStorage.getItem('songwriter_preview_setup_width'));
      if (Number.isFinite(raw) && raw >= 195 && raw <= 680) return Math.round(raw);
    } catch {}
    return 260;
  });
  const [setupSections, setSetupSections] = useState<{ mainInst: boolean; audioRefs: boolean; imageRef: boolean }>({
    mainInst: true,
    audioRefs: true,
    imageRef: true,
  });
  const setupAsideRef = useRef<HTMLElement | null>(null);
  const setupScrollTopRef = useRef<number>(0);
  const [isResizingSetup, setIsResizingSetup] = useState<boolean>(false);
  const setupResizeRef = useRef<{ resizing: boolean; startX: number; startWidth: number }>({
    resizing: false,
    startX: 0,
    startWidth: 260,
  });
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth || 1280 : 1280
  );
  const [isPreviewViewportLocked, setIsPreviewViewportLocked] = useState<boolean>(() =>
    computePreviewViewportLocked()
  );
  const [dockWidth, setDockWidth] = useState<number | null>(null);
  const [isResizingDockWidth, setIsResizingDockWidth] = useState<boolean>(false);
  const dockWidthResizeRef = useRef<{ resizing: boolean; startX: number; startWidth: number; dir: 1 | -1 }>({
    resizing: false,
    startX: 0,
    startWidth: 760,
    dir: 1,
  });
  const centerStageRef = useRef<HTMLElement | null>(null);
  const lyricColumnRef = useRef<HTMLDivElement | null>(null);
  const [cowriterDropdownOpen, setCowriterDropdownOpen] = useState<boolean>(false);
  const [activeMode, setActiveMode] = useState<CoWriterMode>('continue');
  const numAlternatives = 1;
  const [aiRequest, setAiRequest] = useState<string>('');
  const [previewAiLoading, setPreviewAiLoading] = useState<boolean>(false);
  const previewAiLoadingRef = useRef<boolean>(false);
  const [previewAiError, setPreviewAiError] = useState<string | null>(null);
  const [titleDraft, setTitleDraft] = useState<string>('');
  const [lyricists, setLyricists] = useState<PreviewLyricist[]>([]);
  const [activeLyricistIds, setActiveLyricistIds] = useState<string[]>([]);
  const [defaultAiButtons, setDefaultAiButtons] = useState<DefaultAiButtonState[]>(() => {
    const base = createInitialDefaultAiButtons();
    try {
      const raw = window.localStorage.getItem('songwriter_default_ai_buttons');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          const byId = new Map<string, Record<string, unknown>>();
          for (const entry of parsed) {
            if (entry && typeof entry === 'object' && typeof (entry as Record<string, unknown>).id === 'string') {
              byId.set(String((entry as Record<string, unknown>).id), entry as Record<string, unknown>);
            }
          }
          return base.map((defItem) => {
            const saved = byId.get(defItem.id);
            if (!saved) return defItem;
            const label =
              typeof saved.label === 'string' && saved.label.trim()
                ? saved.label.trim().slice(0, 64)
                : defItem.defaultLabel;
            const instruction =
              typeof saved.instruction === 'string' ? saved.instruction : defItem.defaultInstruction;
            return {
              ...defItem,
              label,
              instruction,
              edited: Boolean(saved.edited),
              deleted: Boolean(saved.deleted),
              history: normalizeHistorySnapshots(saved.history),
            };
          });
        }
      }
    } catch {}
    return base;
  });
  const [customButtons, setCustomButtons] = useState<PreviewCustomButton[]>(() => {
    try {
      const raw = window.localStorage.getItem('songwriter_custom_buttons');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          return parsed
            .filter((b) => b && typeof b.label === 'string' && b.label.trim())
            .map((b) => ({
              id: String(b.id || `cbtn_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`),
              label: String(b.label).trim().slice(0, 64),
              instruction: typeof b.instruction === 'string' ? b.instruction : '',
              initialLabel:
                typeof b.initialLabel === 'string' && b.initialLabel.trim()
                  ? b.initialLabel.trim().slice(0, 64)
                  : String(b.label).trim().slice(0, 64),
              initialInstruction:
                typeof b.initialInstruction === 'string'
                  ? b.initialInstruction
                  : typeof b.instruction === 'string'
                  ? b.instruction
                  : '',
              edited: Boolean(b.edited),
              history: normalizeHistorySnapshots(b.history),
            }));
        }
      }
    } catch {}
    return [];
  });
  const [editingButtonTarget, setEditingButtonTarget] = useState<{ kind: 'default' | 'custom'; id: string } | null>(
    null
  );
  const [customBtnLabelDraft, setCustomBtnLabelDraft] = useState<string>('');
  const [customBtnInstrDraft, setCustomBtnInstrDraft] = useState<string>('');
  const [customBtnError, setCustomBtnError] = useState<string | null>(null);
  const customBtnInstrRef = useRef<HTMLTextAreaElement | null>(null);
  const [aiBtnHoldMenu, setAiBtnHoldMenu] = useState<{
    kind: 'default' | 'custom';
    id: string;
    left: number;
    top: number;
  } | null>(null);
  const aiBtnHoldTimerRef = useRef<number | null>(null);
  const aiBtnHoldOriginRef = useRef<{ x: number; y: number } | null>(null);
  const aiBtnHoldSuppressRef = useRef<{ key: string; releasedAt: number } | null>(null);
  const aiBtnHoldMenuRef = useRef<HTMLDivElement | null>(null);
  const [lastPreviewSelection, setLastPreviewSelection] = useState<{ selStart: number; selEnd: number }>({
    selStart: 0,
    selEnd: 0,
  });
  const [dockScrollMetrics, setDockScrollMetrics] = useState<{ widthPct: number; leftPct: number }>({
    widthPct: 100,
    leftPct: 0,
  });
  const [dockTrackDragging, setDockTrackDragging] = useState<boolean>(false);
  const dockDragRef = useRef<{ dragging: boolean; startX: number; startScrollLeft: number }>({
    dragging: false,
    startX: 0,
    startScrollLeft: 0,
  });
  const dockButtonsAreaRef = useRef<HTMLDivElement | null>(null);
  const dockChipsRowRef = useRef<HTMLDivElement | null>(null);
  const dockScrollTrackRef = useRef<HTMLDivElement | null>(null);
  const dockCardRef = useRef<HTMLDivElement | null>(null);
  const dockWheelAnimRef = useRef<{
    rafId: number | null;
    targetScrollLeft: number;
    currentScrollLeft: number;
    lastTs: number;
  }>({
    rafId: null,
    targetScrollLeft: 0,
    currentScrollLeft: 0,
    lastTs: 0,
  });
  const [dockMinimized, setDockMinimized] = useState<boolean>(false);
  const [magicCirclePos, setMagicCirclePos] = useState<{ left: number; top: number } | null>(null);
  const [isDraggingMagic, setIsDraggingMagic] = useState<boolean>(false);
  const magicDragRef = useRef<{
    dragging: boolean;
    moved: boolean;
    startX: number;
    startY: number;
    origLeft: number;
    origTop: number;
    suppressClick: boolean;
  }>({
    dragging: false,
    moved: false,
    startX: 0,
    startY: 0,
    origLeft: 0,
    origTop: 0,
    suppressClick: false,
  });

  const [lyricistModalOpen, setLyricistModalOpen] = useState<boolean>(false);
  const [lyricistModalView, setLyricistModalView] = useState<'list' | 'form' | 'browse' | 'new_lyrics' | 'import'>('list');
  const [editingLyricistId, setEditingLyricistId] = useState<string | null>(null);
  const [lyricistNameDraft, setLyricistNameDraft] = useState<string>('');
  const [lyricistPersonalityDraft, setLyricistPersonalityDraft] = useState<string>('');
  const [personalityHelpOpen, setPersonalityHelpOpen] = useState<boolean>(false);
  const [draftLyricistRefs, setDraftLyricistRefs] = useState<PreviewLyricistRefItem[]>([]);
  const [draftLyricistAvatar, setDraftLyricistAvatar] = useState<LyricistProfileAvatar | null>(null);
  const [draftLyricistAudioFiles, setDraftLyricistAudioFiles] = useState<LyricistAudioItem[]>([]);
  const [draftLyricistImageFiles, setDraftLyricistImageFiles] = useState<LyricistImageItem[]>([]);
  const [draftLyricistVideoFiles, setDraftLyricistVideoFiles] = useState<LyricistVideoItem[]>([]);
  const [avatarViewerTarget, setAvatarViewerTarget] = useState<{
    lyricistId: string | null;
    name: string;
    avatar: LyricistProfileAvatar | null;
    isDraft: boolean;
  } | null>(null);
  const [isDraggingAvatar, setIsDraggingAvatar] = useState<boolean>(false);
  const avatarViewerOpenRef = useRef<boolean>(false);
  const avatarViewerHasImageRef = useRef<boolean>(false);
  const avatarFormStageRef = useRef<HTMLDivElement | null>(null);
  const avatarFullStageRef = useRef<HTMLDivElement | null>(null);
  const avatarHoverTargetRef = useRef<'form' | 'full' | null>(null);
  const avatarCropRef = useRef<LyricistAvatarCrop>({ zoom: 1, panX: 0, panY: 0 });
  const avatarTargetRef = useRef<{ lyricistId: string | null; isDraft: boolean }>({
    lyricistId: null,
    isDraft: true,
  });
  const avatarDragRef = useRef<{
    dragging: boolean;
    moved: boolean;
    suppressClick: boolean;
    startX: number;
    startY: number;
    startPanX: number;
    startPanY: number;
    boxWidth: number;
    boxHeight: number;
  }>({
    dragging: false,
    moved: false,
    suppressClick: false,
    startX: 0,
    startY: 0,
    startPanX: 0,
    startPanY: 0,
    boxWidth: 120,
    boxHeight: 120,
  });
  const [lyricsAddChoiceOpen, setLyricsAddChoiceOpen] = useState<boolean>(false);
  const [importSessionCandidates, setImportSessionCandidates] = useState<
    Array<{
      key: string;
      sessionId: string;
      sessionName: string;
      updatedAt: string;
      lyricist: Record<string, unknown>;
      checked: boolean;
    }>
  >([]);
  const [importSessionLoading, setImportSessionLoading] = useState<boolean>(false);
  const [lyricistMediaPreviewUrls, setLyricistMediaPreviewUrls] = useState<Record<string, string>>({});
  const [savedLibraryRefs, setSavedLibraryRefs] = useState<PreviewBrowseCandidate[]>([]);
  const [editingDraftRefIdx, setEditingDraftRefIdx] = useState<number | null>(null);
  const [editingLibraryRefId, setEditingLibraryRefId] = useState<string | null>(null);
  const [editingAudioRefId, setEditingAudioRefId] = useState<string | null>(null);
  const [newLyricsReturnView, setNewLyricsReturnView] = useState<'form' | 'browse' | 'close_audio_ref'>('form');
  const [browseTab, setBrowseTab] = useState<'lyrics' | 'audio' | 'images' | 'videos'>('lyrics');
  const [browseSearch, setBrowseSearch] = useState<string>('');
  const [browseCandidates, setBrowseCandidates] = useState<PreviewBrowseCandidate[]>([]);
  const [browseError, setBrowseError] = useState<string | null>(null);
  const [newRefTitleDraft, setNewRefTitleDraft] = useState<string>('');
  const [newRefTextDraft, setNewRefTextDraft] = useState<string>('');
  const [newLyricsError, setNewLyricsError] = useState<string | null>(null);
  const [lyricistFormError, setLyricistFormError] = useState<string | null>(null);
  const [lyricistImportStatus, setLyricistImportStatus] = useState<string | null>(null);
  const browseFileInputRef = useRef<HTMLInputElement | null>(null);
  const browseAudioInputRef = useRef<HTMLInputElement | null>(null);
  const browseImageInputRef = useRef<HTMLInputElement | null>(null);
  const browseVideoInputRef = useRef<HTMLInputElement | null>(null);
  const lyricistAvatarInputRef = useRef<HTMLInputElement | null>(null);
  const lyricistImportInputRef = useRef<HTMLInputElement | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    clientX: number;
    clientY: number;
    sheetId: string;
    hasSelection: boolean;
    selStart: number;
    selEnd: number;
    insertPos: number;
    priorContext?: string;
  } | null>(null);
  const [internalClipboard, setInternalClipboard] = useState<string>('');
  const spellCheckerRef = useRef<GlobalSpellCheckerHandle | null>(null);
  const [spellCheckEnabled, setSpellCheckEnabled] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('ai_songwriter_spellcheck_enabled_v1') !== 'false';
    } catch {
      return true;
    }
  });
  const handleToggleSpellCheck = useCallback((next: boolean) => {
    setSpellCheckEnabled(next);
    try {
      window.localStorage.setItem('ai_songwriter_spellcheck_enabled_v1', next ? 'true' : 'false');
    } catch {}
  }, []);
  const sessionIdRef = useRef<string>(getOrCreateCloudSessionId());
  const [ignoredSpellingWords, setIgnoredSpellingWords] = useState<string[]>(() =>
    loadSessionIgnoredWordsFromSessionStorage()
  );
  const toMonoFallbackPeaks = useCallback((dw: DetailedWaveformData): number[] => {
    if (dw.peaksR && dw.peaksR.length === dw.peaksL.length) {
      const out = new Array<number>(dw.peaksL.length);
      for (let i = 0; i < dw.peaksL.length; i++) {
        out[i] = 0.5 * (dw.peaksL[i] + dw.peaksR[i]);
      }
      return out;
    }
    return Array.from(dw.peaksL);
  }, []);

  interface ExportModalItem {
    id: string;
    label: string;
    isText: boolean;
    include: boolean;
    format: string;
    filename: string;
    nameEdited: boolean;
    sizeLabel: string;
  }
  const [exportModalOpen, setExportModalOpen] = useState<boolean>(false);
  const exportModalOpenRef = useRef<boolean>(false);
  exportModalOpenRef.current = exportModalOpen;
  const [exportMode, setExportMode] = useState<'zip' | 'separate'>('zip');
  const [exportArchiveName, setExportArchiveName] = useState<string>('Untitled Song.zip');
  const [exportArchiveEdited, setExportArchiveEdited] = useState<boolean>(false);
  const [exportTextFormat, setExportTextFormat] = useState<string>('txt');
  const [exportCustomExt, setExportCustomExt] = useState<string>('');
  const [exportItems, setExportItems] = useState<ExportModalItem[]>([]);
  const [exportError, setExportError] = useState<string | null>(null);

  // Audio player state
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [mainAudioFile, setMainAudioFile] = useState<File | null>(null);
  const [audioName, setAudioName] = useState<string>('No instrumental loaded');
  const [audioError, setAudioError] = useState<string | null>(null);
  const [detectedBpm, setDetectedBpm] = useState<number | null>(null);
  const [detectedKey, setDetectedKey] = useState<string>('');
  const [bpmSource, setBpmSource] = useState<'auto' | 'manual' | null>(null);
  const [keySource, setKeySource] = useState<'auto' | 'manual' | null>(null);
  const bpmSourceRef = useRef<'auto' | 'manual' | null>(null);
  bpmSourceRef.current = bpmSource;
  const keySourceRef = useRef<'auto' | 'manual' | null>(null);
  keySourceRef.current = keySource;
  const mainAudioSeqRef = useRef<number>(0);
  const [detectedInstVibe, setDetectedInstVibe] = useState<string>('');
  const [mainInstUserLockedVibe, setMainInstUserLockedVibe] = useState<boolean>(false);
  const [mainInstNotes, setMainInstNotes] = useState<string>('');
  const [mainInstMeta, setMainInstMeta] = useState<AudioFilenameMetadata | null>(null);
  const [mainInstDetectedLyrics, setMainInstDetectedLyrics] = useState<string>('');
  const [mainInstWaveformPeaks, setMainInstWaveformPeaks] = useState<number[]>([]);
  const [mainInstWaveformData, setMainInstWaveformData] = useState<DetailedWaveformData | null>(null);
  const [mainInstGridOriginSec, setMainInstGridOriginSec] = useState<number>(0);
  const isManualGridOriginRef = useRef<boolean>(false);
  const lastUiTimeCommitMsRef = useRef<number>(0);
  const [isSyncingGrid, setIsSyncingGrid] = useState<boolean>(false);
  const mainAudioCompactRef = useRef<{ audioBase64: string; audioMimeType: string } | null>(null);
  const footerPointerDownBlockedRef = useRef<boolean>(false);
  const [pressedEditRefBtn, setPressedEditRefBtn] = useState<'lyrics' | 'audio' | null>(null);
  const [mainMarkers, setMainMarkers] = useState<MainInstrumentalMarker[]>([]);
  const mainMarkersRef = useRef<MainInstrumentalMarker[]>([]);
  mainMarkersRef.current = mainMarkers;
  const [editingMarkerId, setEditingMarkerId] = useState<string | null>(null);
  const [mainInstFullscreenOpen, setMainInstFullscreenOpen] = useState<boolean>(false);
  const mainInstFullscreenRef = useRef<boolean>(false);
  mainInstFullscreenRef.current = mainInstFullscreenOpen;
  const mainInstModalContainerRef = useRef<HTMLDivElement | null>(null);
  const [mainCompactZoom, setMainCompactZoom] = useState<number>(1);
  const [mainCompactViewStartSec, setMainCompactViewStartSec] = useState<number>(0);
  const [mainSelection, setMainSelection] = useState<MainInstrumentalRangeSelection | null>(null);
  const mainSelectionRef = useRef<MainInstrumentalRangeSelection | null>(null);
  mainSelectionRef.current = mainSelection;
  const selectionSeekGuardRef = useRef<MainSelectionSeekGuard | null>(null);
  const mainPlayRequestSeqRef = useRef<number>(0);
  useEffect(() => {
    setMainCompactZoom(1);
    setMainCompactViewStartSec(0);
    setMainSelection(null);
    mainSelectionRef.current = null;
    selectionSeekGuardRef.current = null;
    mainPlayRequestSeqRef.current += 1;
  }, [audioUrl]);
  const [bpmGridActive, setBpmGridActive] = useState<boolean>(false);
  const [bpmGridDivision, setBpmGridDivision] = useState<BpmGridDivision>('1/4');
  const [manualBpmDraft, setManualBpmDraft] = useState<string>('');
  const [manualKeyDraft, setManualKeyDraft] = useState<string>('');
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const currentTimeRef = useRef<number>(0);
  currentTimeRef.current = currentTime;
  const [duration, setDuration] = useState<number>(0);
  const durationRef = useRef<number>(0);
  durationRef.current = duration;
  const [volume, setVolume] = useState<number>(1);
  const [loopActive, setLoopActive] = useState<boolean>(false);
  const loopActiveRef = useRef<boolean>(false);
  loopActiveRef.current = loopActive;
  const gaplessLoopRef = useRef<{
    ctx: AudioContext | null;
    buffer: AudioBuffer | null;
    loadedUrl: string | null;
    source: AudioBufferSourceNode | null;
    gainNode: GainNode | null;
    tapDest: MediaStreamAudioDestinationNode | null;
    playing: boolean;
    startOffset: number;
    loopStart: number;
    loopEnd: number;
    startedAtCtxTime: number;
    rafId: number | null;
  }>({
    ctx: null,
    buffer: null,
    loadedUrl: null,
    source: null,
    gainNode: null,
    tapDest: null,
    playing: false,
    startOffset: 0,
    loopStart: 0,
    loopEnd: 0,
    startedAtCtxTime: 0,
    rafId: null,
  });
  const [audioRefs, setAudioRefs] = useState<PreviewAudioRef[]>([]);
  const [playingRefId, setPlayingRefId] = useState<string | null>(null);
  const [refPaused, setRefPaused] = useState<boolean>(true);
  const [refError, setRefError] = useState<string | null>(null);
  const [refActionChooserOpen, setRefActionChooserOpen] = useState<boolean>(false);
  const [refRecorderOpen, setRefRecorderOpen] = useState<boolean>(false);
  const [editingRecorderRefId, setEditingRecorderRefId] = useState<string | null>(null);
  const [editingRecorderInitSession, setEditingRecorderInitSession] = useState<RecorderSessionState | null>(null);
  const [editingRecorderInitClip, setEditingRecorderInitClip] = useState<TimelineClip | null>(null);
  const [audioRefActionModalRefId, setAudioRefActionModalRefId] = useState<string | null>(null);
  const audioRefActionModalRef = useRef<string | null>(null);
  audioRefActionModalRef.current = audioRefActionModalRefId;
  const refRecorderSessionsRef = useRef<Record<string, RecorderSessionState>>({});
  const refUploadLabelContainerRef = useRef<HTMLDivElement | null>(null);
  const mainAudioFileInputRef = useRef<HTMLInputElement | null>(null);
  const refAudioPickerWrapRef = useRef<HTMLSpanElement | null>(null);
  const recoveryCheckedRef = useRef<boolean>(false);
  const [audioRefFullscreenId, setAudioRefFullscreenId] = useState<string | null>(null);
  const [audioRefPluginSlotsMap, setAudioRefPluginSlotsMap] = useState<Record<string, AudioPluginSlotState[]>>({});
  const [osInstalledPlugins, setOsInstalledPlugins] = useState<AudioPluginDescriptor[]>([]);
  const [browserLoadedPlugins, setBrowserLoadedPlugins] = useState<AudioPluginDescriptor[]>(() => {
    try {
      const raw = localStorage.getItem('songwriter_browser_plugins_v1');
      if (raw) {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) return arr;
      }
    } catch {}
    return [];
  });

  // Per-session folder engine + Startup Dashboard state
  const [activeSessionRecord, setActiveSessionRecord] = useState<CloudSessionRecord>(() => createBlankCloudSession());
  const activeSessionRecordRef = useRef<CloudSessionRecord>(activeSessionRecord);
  activeSessionRecordRef.current = activeSessionRecord;
  const [dashboardOpen, setDashboardOpen] = useState<boolean>(() => {
    try {
      return !shouldAttemptRecoveryRestore();
    } catch {
      return true;
    }
  });
  const [dashboardTab, setDashboardTab] = useState<DashboardTab>('create');
  const [dashboardError, setDashboardError] = useState<string | null>(null);
  const [recentSessionsList, setRecentSessionsList] = useState<RecentSessionEntry[]>(() => listRecentCloudSessions());
  const [saveModalMode, setSaveModalMode] = useState<null | 'save_blank' | 'save_as'>(null);
  const [prefsModalOpen, setPrefsModalOpen] = useState<boolean>(false);
  const [shortcutsModalOpen, setShortcutsModalOpen] = useState<boolean>(false);
  const [folderInspectorOpen, setFolderInspectorOpen] = useState<boolean>(false);
  const [globalSaveToast, setGlobalSaveToast] = useState<string | null>(null);
  const globalToastTimerRef = useRef<number | null>(null);
  const [autoSaveEnabled, setAutoSaveEnabled] = useState<boolean>(() => getSessionPreferences().autoSaveEnabled);
  const [lastSaveRootPref, setLastSaveRootPref] = useState<string>(() => getSessionPreferences().lastSaveRoot);
  const [syllableCounterEnabled, setSyllableCounterEnabled] = useState<boolean>(false);
  const [rhymeHelperEnabled, setRhymeHelperEnabled] = useState<boolean>(true);
  const [findReplaceOpen, setFindReplaceOpen] = useState<boolean>(false);
  const [fontSizeMode, setFontSizeMode] = useState<LyricsFontSizeMode>('large');
  const [sessionLoadToken, setSessionLoadToken] = useState<number>(0);
  const [loadedDawSession, setLoadedDawSession] = useState<Partial<DawSessionState> | null>(null);
  const dawStateSnapshotRef = useRef<DawSessionState | null>(null);
  const [dawDirtyTick, setDawDirtyTick] = useState<number>(0);

  const refreshInstalledOsPlugins = useCallback(() => {
    fetch('/api/audio-plugins/installed')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!data || !Array.isArray(data.plugins)) return;
        const engineMap: Record<string, BuiltInPluginEngineId> = {
          eq3: 'eq3',
          dyn3: 'dyn3',
          dverb: 'dverb',
          mod_delay: 'moddelay',
          saturation: 'saturation',
          pitch_tune: 'pitchtune',
          maxim_limiter: 'maxim',
          gain_util: 'eq3',
        };
        const mapped: AudioPluginDescriptor[] = data.plugins.map((p: Record<string, any>) => ({
          id: String(p.id || `os_${Math.random()}`),
          name: String(p.name || 'Plugin'),
          vendor: String(p.vendor || 'Installed'),
          format: (['VST3', 'AAX', 'AU', 'VST2', 'CLAP', 'BuiltIn'].includes(String(p.format))
            ? p.format
            : 'VST3') as AudioPluginDescriptor['format'],
          category: String(p.category || 'Studio Effect'),
          engine: engineMap[String(p.dspEngine || '')] || 'eq3',
          path: typeof p.location === 'string' ? p.location : undefined,
          source: 'os-scan',
        }));
        setOsInstalledPlugins(mapped);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    refreshInstalledOsPlugins();
  }, [refreshInstalledOsPlugins]);

  const handleImportPluginFolderFiles = useCallback((files: FileList) => {
    const parsed = extractPluginsFromFileList(files);
    if (parsed.length === 0) return;
    setBrowserLoadedPlugins((prev) => {
      const merged = new Map<string, AudioPluginDescriptor>();
      for (const p of prev) merged.set(`${p.format}:${p.name.toLowerCase()}`, p);
      for (const p of parsed) merged.set(`${p.format}:${p.name.toLowerCase()}`, p);
      const next = Array.from(merged.values()).sort((a, b) => a.name.localeCompare(b.name));
      try {
        localStorage.setItem('songwriter_browser_plugins_v1', JSON.stringify(next.slice(0, 250)));
      } catch {}
      return next;
    });
  }, []);
  const [editingMainInstVibe, setEditingMainInstVibe] = useState<boolean>(false);
  const [mainInstVibeDraft, setMainInstVibeDraft] = useState<string>('');
  const [editingRefVibeId, setEditingRefVibeId] = useState<string | null>(null);
  const [refVibeDraft, setRefVibeDraft] = useState<string>('');
  const [imageRefs, setImageRefs] = useState<PreviewImageRef[]>([]);
  const [activeImageIndex, setActiveImageIndex] = useState<number>(0);
  const [imageRefError, setImageRefError] = useState<string | null>(null);
  const safeImageIndex = imageRefs.length > 0 ? Math.max(0, Math.min(imageRefs.length - 1, activeImageIndex)) : 0;
  const activeImageIndexRef = useRef<number>(0);
  activeImageIndexRef.current = safeImageIndex;
  const imageRef: PreviewImageRef | null = imageRefs[safeImageIndex] || null;
  const artworkCrop = imageRef?.crop ?? { zoom: 1, panX: 0, panY: 0 };
  const setArtworkCrop = (
    nextCrop:
      | { zoom: number; panX: number; panY: number }
      | ((prev: { zoom: number; panX: number; panY: number }) => { zoom: number; panX: number; panY: number })
  ) => {
    const targetIdx = activeImageIndexRef.current;
    setImageRefs((prev) =>
      prev.map((img, i) => {
        if (i !== targetIdx) return img;
        const resolved = typeof nextCrop === 'function' ? nextCrop(img.crop) : nextCrop;
        artworkCropRef.current = resolved;
        return { ...img, crop: resolved };
      })
    );
  };
  const cycleActiveImage = (delta: number) => {
    const count = imageRefs.length;
    if (count <= 1) return;
    pushLyricsHistory();
    setActiveImageIndex((idx) => {
      const clamped = Math.max(0, Math.min(count - 1, idx));
      return (clamped + delta + count) % count;
    });
    setArtworkModalEditingField(null);
  };
  const [artworkModalOpen, setArtworkModalOpen] = useState<boolean>(false);
  const [isDraggingArtwork, setIsDraggingArtwork] = useState<boolean>(false);
  const [artworkModalEditingField, setArtworkModalEditingField] = useState<'title' | 'description' | null>(null);
  const [modalTitleDraft, setModalTitleDraft] = useState<string>('');
  const [modalDescDraft, setModalDescDraft] = useState<string>('');
  type ArtworkMetaKey = 'title' | 'filename' | 'description';
  interface ArtworkModalLayout {
    above: ArtworkMetaKey[];
    below: ArtworkMetaKey[];
  }
  const ALL_ARTWORK_META_KEYS: ArtworkMetaKey[] = ['title', 'filename', 'description'];
  const normalizeArtworkModalLayout = (raw: unknown): ArtworkModalLayout => {
    const seen = new Set<ArtworkMetaKey>();
    const pick = (arr: unknown): ArtworkMetaKey[] => {
      const out: ArtworkMetaKey[] = [];
      if (Array.isArray(arr)) {
        for (const item of arr) {
          const k = String(item || '').trim().toLowerCase() as ArtworkMetaKey;
          if ((k === 'title' || k === 'filename' || k === 'description') && !seen.has(k)) {
            seen.add(k);
            out.push(k);
          }
        }
      }
      return out;
    };
    const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    const above = pick(obj.above);
    const below = pick(obj.below);
    for (const k of ALL_ARTWORK_META_KEYS) {
      if (!seen.has(k)) {
        seen.add(k);
        below.push(k);
      }
    }
    return { above, below };
  };

  const [artworkModalLayout, setArtworkModalLayout] = useState<ArtworkModalLayout>(() => {
    try {
      const rawLayout = window.localStorage.getItem('songwriter_preview_art_layout');
      if (rawLayout) {
        return normalizeArtworkModalLayout(JSON.parse(rawLayout));
      }
      const legacy = window.localStorage.getItem('songwriter_preview_artmeta_order');
      if (legacy) {
        const parsed = JSON.parse(legacy);
        if (Array.isArray(parsed)) {
          return normalizeArtworkModalLayout({ above: [], below: ['title', ...parsed] });
        }
      }
    } catch {}
    return { above: [], below: ['title', 'filename', 'description'] };
  });
  const [draggingMetaKey, setDraggingMetaKey] = useState<ArtworkMetaKey | null>(null);
  const [sidebarImgHoverZone, setSidebarImgHoverZone] = useState<'none' | 'left' | 'right' | 'corner'>('none');
  const [fullImgHoverZone, setFullImgHoverZone] = useState<'none' | 'left' | 'right' | 'corner'>('none');
  const fullscreenImageInputRef = useRef<HTMLInputElement | null>(null);
  const artworkThumbRef = useRef<HTMLDivElement | null>(null);
  const artworkFullStageRef = useRef<HTMLDivElement | null>(null);
  const metaRowRefs = useRef<Partial<Record<ArtworkMetaKey, HTMLDivElement | null>>>({});
  const artworkHoverTargetRef = useRef<'thumb' | 'full' | null>(null);
  const artworkBackdropDownRef = useRef<EventTarget | null>(null);
  const suppressModalMetaClickRef = useRef<boolean>(false);
  const artworkModalEditingRef = useRef<'title' | 'description' | null>(null);
  artworkModalEditingRef.current = artworkModalEditingField;
  const artworkModalLayoutRef = useRef<ArtworkModalLayout>(artworkModalLayout);
  artworkModalLayoutRef.current = artworkModalLayout;
  const metaReorderRef = useRef<{
    dragging: boolean;
    moved: boolean;
    key: ArtworkMetaKey | null;
    startY: number;
    startAbove: ArtworkMetaKey[];
    startBelow: ArtworkMetaKey[];
    startSnap: PreviewHistorySnapshot | null;
  }>({
    dragging: false,
    moved: false,
    key: null,
    startY: 0,
    startAbove: [],
    startBelow: ['title', 'filename', 'description'],
    startSnap: null,
  });
  const artworkCropRef = useRef<{ zoom: number; panX: number; panY: number }>({ zoom: 1, panX: 0, panY: 0 });
  artworkCropRef.current = artworkCrop;
  const artworkDragRef = useRef<{
    dragging: boolean;
    moved: boolean;
    suppressClick: boolean;
    startX: number;
    startY: number;
    startPanX: number;
    startPanY: number;
    boxWidth: number;
    boxHeight: number;
    startSnap: PreviewHistorySnapshot | null;
  }>({
    dragging: false,
    moved: false,
    suppressClick: false,
    startX: 0,
    startY: 0,
    startPanX: 0,
    startPanY: 0,
    boxWidth: 240,
    boxHeight: 240,
    startSnap: null,
  });

  const clampArtworkCrop = (zoom: number, panX: number, panY = 0) => {
    const z = Math.max(1, Math.min(4, Number(zoom) || 1));
    if (z <= 1.001) return { zoom: 1, panX: 0, panY: 0 };
    const maxPan = Math.max(0, (z - 1) / 2);
    return {
      zoom: Number(z.toFixed(4)),
      panX: Math.max(-maxPan, Math.min(maxPan, Number(panX) || 0)),
      panY: Math.max(-maxPan, Math.min(maxPan, Number(panY) || 0)),
    };
  };

  const describePreviewArtworkCrop = (crop: { zoom: number; panX: number; panY: number }) => {
    const c = clampArtworkCrop(crop.zoom, crop.panX, crop.panY);
    if (c.zoom <= 1.001) return 'Full uncropped image (1.0x)';
    const maxPan = Math.max(0.001, (c.zoom - 1) / 2);
    const horiz = c.panX > maxPan * 0.25 ? 'left edge' : c.panX < -maxPan * 0.25 ? 'right edge' : 'horizontal center';
    const vert = c.panY > maxPan * 0.25 ? 'top area' : c.panY < -maxPan * 0.25 ? 'bottom area' : 'vertical center';
    const region = vert !== 'vertical center' || horiz !== 'horizontal center' ? `${vert}, ${horiz}` : 'center';
    return `Zoomed ${c.zoom.toFixed(2)}x focused on ${region} (panX=${c.panX >= 0 ? '+' : ''}${c.panX.toFixed(3)}, panY=${c.panY >= 0 ? '+' : ''}${c.panY.toFixed(3)})`;
  };

  const latestLyricsRef = useRef<{
    sheets: PreviewLyricSheet[];
    activeSheetId: string;
    sharedSheetHeight: number | null;
    fullscreenSheetWidths: Record<string, number>;
    fullscreenSheetHeight: number | null;
    preview: typeof INITIAL_PREVIEW;
    titleDraft: string;
    manualBpmDraft: string;
    manualKeyDraft: string;
    bpmSource: 'auto' | 'manual' | null;
    keySource: 'auto' | 'manual' | null;
    defaultAiButtons: DefaultAiButtonState[];
    customButtons: PreviewCustomButton[];
    activeMode: CoWriterMode;
    lyricists: PreviewLyricist[];
    activeLyricistIds: string[];
    mainAudioFile: File | null;
    audioUrl: string | null;
    audioName: string;
    duration: number;
    detectedBpm: number | null;
    detectedKey: string;
    detectedInstVibe: string;
    mainInstUserLockedVibe: boolean;
    mainInstNotes: string;
    mainInstMeta: AudioFilenameMetadata | null;
    mainInstDetectedLyrics: string;
    mainInstWaveformPeaks: number[];
    mainInstWaveformData: DetailedWaveformData | null;
    mainInstGridOriginSec: number;
    isManualGridOrigin: boolean;
    mainAudioCompact: { audioBase64: string; audioMimeType: string } | null;
    mainMarkers: MainInstrumentalMarker[];
    bpmGridActive: boolean;
    bpmGridDivision: BpmGridDivision;
    loopActive: boolean;
    audioRefs: PreviewAudioRef[];
    refRecorderSessions: Record<string, RecorderSessionState>;
    audioRefPluginSlotsMap: Record<string, AudioPluginSlotState[]>;
    imageRefs: PreviewImageRef[];
    activeImageIndex: number;
    artworkModalLayout: ArtworkModalLayout;
    activeTab: string;
    refRecorderOpen: boolean;
    ignoredSpellingWords: string[];
  }>({
    sheets,
    activeSheetId,
    sharedSheetHeight,
    fullscreenSheetWidths,
    fullscreenSheetHeight,
    preview,
    titleDraft,
    manualBpmDraft,
    manualKeyDraft,
    bpmSource,
    keySource,
    defaultAiButtons,
    customButtons,
    activeMode,
    lyricists,
    activeLyricistIds,
    mainAudioFile,
    audioUrl,
    audioName,
    duration,
    detectedBpm,
    detectedKey,
    detectedInstVibe,
    mainInstUserLockedVibe,
    mainInstNotes,
    mainInstMeta,
    mainInstDetectedLyrics,
    mainInstWaveformPeaks,
    mainInstWaveformData,
    mainInstGridOriginSec,
    isManualGridOrigin: isManualGridOriginRef.current,
    mainAudioCompact: mainAudioCompactRef.current,
    mainMarkers,
    bpmGridActive,
    bpmGridDivision,
    loopActive,
    audioRefs,
    refRecorderSessions: refRecorderSessionsRef.current,
    audioRefPluginSlotsMap,
    imageRefs,
    activeImageIndex: safeImageIndex,
    artworkModalLayout,
    activeTab,
    refRecorderOpen,
    ignoredSpellingWords,
  });

  latestLyricsRef.current = {
    sheets,
    activeSheetId,
    sharedSheetHeight,
    fullscreenSheetWidths,
    fullscreenSheetHeight,
    preview,
    titleDraft,
    manualBpmDraft,
    manualKeyDraft,
    bpmSource,
    keySource,
    defaultAiButtons,
    customButtons,
    activeMode,
    lyricists,
    activeLyricistIds,
    mainAudioFile,
    audioUrl,
    audioName,
    duration,
    detectedBpm,
    detectedKey,
    detectedInstVibe,
    mainInstUserLockedVibe,
    mainInstNotes,
    mainInstMeta,
    mainInstDetectedLyrics,
    mainInstWaveformPeaks,
    mainInstWaveformData,
    mainInstGridOriginSec,
    isManualGridOrigin: isManualGridOriginRef.current,
    mainAudioCompact: mainAudioCompactRef.current,
    mainMarkers,
    bpmGridActive,
    bpmGridDivision,
    loopActive,
    audioRefs,
    refRecorderSessions: refRecorderSessionsRef.current,
    audioRefPluginSlotsMap,
    imageRefs,
    activeImageIndex: safeImageIndex,
    artworkModalLayout,
    activeTab,
    refRecorderOpen,
    ignoredSpellingWords,
  };

  const captureLyricsSnapshot = (
    overrides?: Partial<PreviewHistorySnapshot>
  ): PreviewHistorySnapshot => {
    const s = latestLyricsRef.current;
    return {
      sheets: clonePreviewSheets(overrides?.sheets ?? s.sheets),
      activeSheetId: overrides?.activeSheetId ?? s.activeSheetId,
      sharedSheetHeight: overrides?.sharedSheetHeight !== undefined ? overrides.sharedSheetHeight : s.sharedSheetHeight,
      fullscreenSheetWidths: { ...(overrides?.fullscreenSheetWidths ?? s.fullscreenSheetWidths) },
      fullscreenSheetHeight:
        overrides?.fullscreenSheetHeight !== undefined ? overrides.fullscreenSheetHeight : s.fullscreenSheetHeight,
      preview: { ...(overrides?.preview ?? s.preview), lockedLines: [...(overrides?.preview ?? s.preview).lockedLines] },
      titleDraft: overrides?.titleDraft !== undefined ? overrides.titleDraft : s.titleDraft,
      manualBpmDraft: overrides?.manualBpmDraft !== undefined ? overrides.manualBpmDraft : s.manualBpmDraft,
      manualKeyDraft: overrides?.manualKeyDraft !== undefined ? overrides.manualKeyDraft : s.manualKeyDraft,
      bpmSource: overrides?.bpmSource !== undefined ? overrides.bpmSource : s.bpmSource,
      keySource: overrides?.keySource !== undefined ? overrides.keySource : s.keySource,
      defaultAiButtons: cloneDefaultAiButtonsList(overrides?.defaultAiButtons ?? s.defaultAiButtons),
      customButtons: cloneCustomButtonsList(overrides?.customButtons ?? s.customButtons),
      activeMode: overrides?.activeMode ?? s.activeMode,
      lyricists: cloneLyricistsList(overrides?.lyricists ?? s.lyricists),
      activeLyricistIds: [...(overrides?.activeLyricistIds ?? s.activeLyricistIds)],
      mainAudioFile: overrides?.mainAudioFile !== undefined ? overrides.mainAudioFile : s.mainAudioFile,
      audioUrl: overrides?.audioUrl !== undefined ? overrides.audioUrl : s.audioUrl,
      audioName: overrides?.audioName ?? s.audioName,
      duration: overrides?.duration ?? s.duration,
      detectedBpm: overrides?.detectedBpm !== undefined ? overrides.detectedBpm : s.detectedBpm,
      detectedKey: overrides?.detectedKey ?? s.detectedKey,
      detectedInstVibe: overrides?.detectedInstVibe ?? s.detectedInstVibe,
      mainInstUserLockedVibe: overrides?.mainInstUserLockedVibe ?? s.mainInstUserLockedVibe,
      mainInstNotes: overrides?.mainInstNotes ?? s.mainInstNotes,
      mainInstMeta: overrides?.mainInstMeta !== undefined ? (overrides.mainInstMeta ? { ...overrides.mainInstMeta } : null) : s.mainInstMeta ? { ...s.mainInstMeta } : null,
      mainInstDetectedLyrics: overrides?.mainInstDetectedLyrics ?? s.mainInstDetectedLyrics,
      mainInstWaveformPeaks: overrides?.mainInstWaveformPeaks ?? s.mainInstWaveformPeaks,
      mainInstWaveformData:
        overrides?.mainInstWaveformData !== undefined ? overrides.mainInstWaveformData : s.mainInstWaveformData,
      mainInstGridOriginSec: overrides?.mainInstGridOriginSec ?? s.mainInstGridOriginSec,
      isManualGridOrigin: overrides?.isManualGridOrigin ?? s.isManualGridOrigin,
      mainAudioCompact:
        overrides?.mainAudioCompact !== undefined
          ? overrides.mainAudioCompact
            ? { ...overrides.mainAudioCompact }
            : null
          : s.mainAudioCompact
          ? { ...s.mainAudioCompact }
          : null,
      mainMarkers: cloneMainMarkersList(overrides?.mainMarkers ?? s.mainMarkers),
      bpmGridActive: overrides?.bpmGridActive ?? s.bpmGridActive,
      bpmGridDivision: overrides?.bpmGridDivision ?? s.bpmGridDivision,
      loopActive: overrides?.loopActive ?? s.loopActive,
      audioRefs: cloneAudioRefsList(overrides?.audioRefs ?? s.audioRefs),
      refRecorderSessions: { ...(overrides?.refRecorderSessions ?? s.refRecorderSessions) },
      audioRefPluginSlotsMap: clonePluginSlotsMap(overrides?.audioRefPluginSlotsMap ?? s.audioRefPluginSlotsMap),
      imageRefs: cloneImageRefsList(overrides?.imageRefs ?? s.imageRefs),
      activeImageIndex: overrides?.activeImageIndex ?? s.activeImageIndex,
      artworkModalLayout: {
        above: [...(overrides?.artworkModalLayout?.above ?? s.artworkModalLayout.above)],
        below: [...(overrides?.artworkModalLayout?.below ?? s.artworkModalLayout.below)],
      },
    };
  };

  const artworkGestureBaselineRef = useRef<{ timer: number | null; snap: PreviewHistorySnapshot | null }>({
    timer: null,
    snap: null,
  });
  const markerGestureBaselineRef = useRef<{ timer: number | null; snap: PreviewHistorySnapshot | null }>({
    timer: null,
    snap: null,
  });

  const cancelPendingGestureBaselines = () => {
    if (artworkGestureBaselineRef.current.timer !== null) {
      window.clearTimeout(artworkGestureBaselineRef.current.timer);
      artworkGestureBaselineRef.current.timer = null;
    }
    artworkGestureBaselineRef.current.snap = null;
    if (markerGestureBaselineRef.current.timer !== null) {
      window.clearTimeout(markerGestureBaselineRef.current.timer);
      markerGestureBaselineRef.current.timer = null;
    }
    markerGestureBaselineRef.current.snap = null;
  };

  const commitPendingGestureBaselines = () => {
    const out: PreviewHistorySnapshot[] = [];
    if (artworkGestureBaselineRef.current.timer !== null) {
      window.clearTimeout(artworkGestureBaselineRef.current.timer);
      artworkGestureBaselineRef.current.timer = null;
    }
    if (artworkGestureBaselineRef.current.snap) {
      out.push(artworkGestureBaselineRef.current.snap);
      artworkGestureBaselineRef.current.snap = null;
    }
    if (markerGestureBaselineRef.current.timer !== null) {
      window.clearTimeout(markerGestureBaselineRef.current.timer);
      markerGestureBaselineRef.current.timer = null;
    }
    if (markerGestureBaselineRef.current.snap) {
      out.push(markerGestureBaselineRef.current.snap);
      markerGestureBaselineRef.current.snap = null;
    }
    return out;
  };

  const pushLyricsHistory = (baselineSnap?: PreviewHistorySnapshot) => {
    const flushed = commitPendingGestureBaselines();
    const targetSnap = baselineSnap ?? captureLyricsSnapshot();
    setUndoStack((prev) => {
      const merged = [...prev, ...flushed, targetSnap].slice(-50);
      undoStackRef.current = merged;
      return merged;
    });
    redoStackRef.current = [];
    setRedoStack([]);
  };

  const pushLyricsHistoryRef = useRef(pushLyricsHistory);
  pushLyricsHistoryRef.current = pushLyricsHistory;
  const captureLyricsSnapshotRef = useRef(captureLyricsSnapshot);
  captureLyricsSnapshotRef.current = captureLyricsSnapshot;

  const scheduleArtworkGestureUndo = (prevSnap?: PreviewHistorySnapshot) => {
    if (!artworkGestureBaselineRef.current.snap) {
      artworkGestureBaselineRef.current.snap = prevSnap ?? captureLyricsSnapshot();
    }
    if (artworkGestureBaselineRef.current.timer !== null) {
      window.clearTimeout(artworkGestureBaselineRef.current.timer);
    }
    artworkGestureBaselineRef.current.timer = window.setTimeout(() => {
      const snap = artworkGestureBaselineRef.current.snap;
      artworkGestureBaselineRef.current.timer = null;
      artworkGestureBaselineRef.current.snap = null;
      if (snap) {
        setUndoStack((prev) => {
          const next = [...prev, snap].slice(-50);
          undoStackRef.current = next;
          return next;
        });
        redoStackRef.current = [];
        setRedoStack([]);
      }
    }, 450);
  };
  const scheduleArtworkGestureUndoRef = useRef(scheduleArtworkGestureUndo);
  scheduleArtworkGestureUndoRef.current = scheduleArtworkGestureUndo;

  const scheduleMarkerGestureUndo = (prevSnap?: PreviewHistorySnapshot) => {
    if (!markerGestureBaselineRef.current.snap) {
      markerGestureBaselineRef.current.snap = prevSnap ?? captureLyricsSnapshot();
    }
    if (markerGestureBaselineRef.current.timer !== null) {
      window.clearTimeout(markerGestureBaselineRef.current.timer);
    }
    markerGestureBaselineRef.current.timer = window.setTimeout(() => {
      const snap = markerGestureBaselineRef.current.snap;
      markerGestureBaselineRef.current.timer = null;
      markerGestureBaselineRef.current.snap = null;
      if (snap) {
        setUndoStack((prev) => {
          const next = [...prev, snap].slice(-50);
          undoStackRef.current = next;
          return next;
        });
        redoStackRef.current = [];
        setRedoStack([]);
      }
    }, 380);
  };

  const applyArtworkWheelZoom = (deltaY: number) => {
    if (!Number.isFinite(deltaY) || deltaY === 0) return;
    const cur = artworkCropRef.current;
    const step = Math.min(0.35, Math.max(0.08, Math.abs(deltaY) * 0.0015));
    const candidateZoom = deltaY < 0 ? cur.zoom * (1 + step) : cur.zoom / (1 + step);
    const nextZoom = deltaY > 0 && candidateZoom <= 1.03 ? 1 : candidateZoom;
    const clamped = clampArtworkCrop(nextZoom, cur.panX, cur.panY);
    if (clamped.zoom === cur.zoom && clamped.panX === cur.panX && clamped.panY === cur.panY) return;
    scheduleArtworkGestureUndoRef.current();
    setArtworkCrop(clamped);
  };

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const refAudioMapRef = useRef<Record<string, HTMLAudioElement | null>>({});
  const lyricsRef = useRef<HTMLTextAreaElement | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const manualBpmInputRef = useRef<HTMLInputElement | null>(null);
  const manualKeyInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    fetch('/api/bundle-manifest')
      .then((r) => r.json())
      .then((data) => {
        if (Array.isArray(data.files)) setBundleFiles(data.files);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (activeTab !== 'files' || !selectedFile) return;
    setFileLoading(true);
    fetch(`/api/file?path=${encodeURIComponent(selectedFile)}`)
      .then((r) => r.json())
      .then((data) => setSelectedContent(data.content || ''))
      .catch(() => setSelectedContent('Unable to load file content.'))
      .finally(() => setFileLoading(false));
  }, [activeTab, selectedFile]);

  useEffect(() => {
    return () => {
      cancelPendingGestureBaselines();
      for (const blobUrl of mediaBlobUrlsRef.current) {
        try {
          URL.revokeObjectURL(blobUrl);
        } catch {}
      }
      mediaBlobUrlsRef.current.clear();
    };
  }, []);

  useEffect(() => {
    if (!isPlaying || gaplessLoopRef.current.playing) return;
    let rafId: number | null = null;
    const syncFrame = () => {
      const a = audioRef.current;
      if (a && !a.paused) {
        const dur = a.duration || durationRef.current || 0;
        const evalRes = evaluateSelectionPlaybackBoundary({
          currentTimeSec: a.currentTime,
          durationSec: dur,
          selection: mainSelectionRef.current,
          loopActive: loopActiveRef.current,
          seeking: a.seeking,
          seekGuard: selectionSeekGuardRef.current,
        });
        selectionSeekGuardRef.current = evalRes.nextSeekGuard;
        if (evalRes.action === 'loop_to_start') {
          currentTimeRef.current = evalRes.targetSec;
          try {
            a.currentTime = evalRes.targetSec;
          } catch {}
          setCurrentTime(evalRes.targetSec);
        } else if (evalRes.action === 'stop_at_end') {
          mainPlayRequestSeqRef.current += 1;
          currentTimeRef.current = evalRes.targetSec;
          a.pause();
          try {
            a.currentTime = evalRes.targetSec;
          } catch {}
          setCurrentTime(evalRes.targetSec);
          setIsPlaying(false);
          return;
        } else if (!a.seeking && evalRes.nextSeekGuard === null) {
          const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
          if (now - lastUiTimeCommitMsRef.current >= 95) {
            lastUiTimeCommitMsRef.current = now;
            currentTimeRef.current = a.currentTime;
            setCurrentTime(a.currentTime);
          }
        }
      }
      rafId = requestAnimationFrame(syncFrame);
    };
    rafId = requestAnimationFrame(syncFrame);
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [isPlaying]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const winAny = window as unknown as {
      __songwriterCaptureMix?: () => MediaStream | null;
    };
    winAny.__songwriterCaptureMix = () => {
      const g = gaplessLoopRef.current;
      if (!g.playing || !g.ctx || !g.gainNode) return null;
      try {
        if (!g.tapDest && typeof g.ctx.createMediaStreamDestination === 'function') {
          g.tapDest = g.ctx.createMediaStreamDestination();
          g.gainNode.connect(g.tapDest);
        }
        return g.tapDest?.stream || null;
      } catch {
        return null;
      }
    };
    return () => {
      delete winAny.__songwriterCaptureMix;
    };
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem('songwriter_default_ai_buttons', JSON.stringify(defaultAiButtons));
    } catch {}
  }, [defaultAiButtons]);

  useEffect(() => {
    try {
      window.localStorage.setItem('songwriter_custom_buttons', JSON.stringify(customButtons));
    } catch {}
  }, [customButtons]);

  useEffect(() => {
    if (!aiBtnHoldMenu) return;
    const handleOutside = (ev: MouseEvent) => {
      const target = ev.target as Node | null;
      if (aiBtnHoldMenuRef.current && target && aiBtnHoldMenuRef.current.contains(target)) {
        return;
      }
      setAiBtnHoldMenu(null);
    };
    const handleKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setAiBtnHoldMenu(null);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [aiBtnHoldMenu]);

  useEffect(() => {
    return () => {
      if (aiBtnHoldTimerRef.current !== null) {
        window.clearTimeout(aiBtnHoldTimerRef.current);
        aiBtnHoldTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem('songwriter_preview_setup_width', String(setupWidth));
    } catch {}
  }, [setupWidth]);

  useEffect(() => {
    try {
      window.localStorage.setItem('songwriter_preview_fs_sheet_widths', JSON.stringify(fullscreenSheetWidths));
    } catch {}
  }, [fullscreenSheetWidths]);

  useEffect(() => {
    try {
      if (fullscreenSheetHeight === null) {
        window.localStorage.removeItem('songwriter_preview_fs_sheet_height');
      } else {
        window.localStorage.setItem('songwriter_preview_fs_sheet_height', String(fullscreenSheetHeight));
      }
    } catch {}
  }, [fullscreenSheetHeight]);


  useEffect(() => {
    try {
      const titlesMap: Record<string, string | null> = {};
      for (const s of sheets) {
        titlesMap[s.id] = s.title === undefined ? null : s.title;
      }
      window.localStorage.setItem('songwriter_preview_sheet_titles', JSON.stringify(titlesMap));
    } catch {}
  }, [sheets]);

  useEffect(() => {
    if (!setupOpen) return;
    const raf = requestAnimationFrame(() => {
      if (setupAsideRef.current && setupScrollTopRef.current > 0) {
        setupAsideRef.current.scrollTop = setupScrollTopRef.current;
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [setupOpen]);

  const setupOpenRef = useRef<boolean>(setupOpen);
  setupOpenRef.current = setupOpen;

  const isConstrainedMemoryBrowser = () => {
    if (typeof navigator === 'undefined') return false;
    const ua = navigator.userAgent || '';
    const dm = (navigator as unknown as { deviceMemory?: number }).deviceMemory;
    return /Android|Mobile|Samsung/i.test(ua) || (typeof dm === 'number' && dm > 0 && dm <= 4);
  };

  const flushCloudRecoveryDraft = useCallback(async () => {
    try {
      const snap = latestLyricsRef.current;
      await saveCloudSessionDraft({
        savedAt: Date.now(),
        sessionId: sessionIdRef.current,
        ignoredWords: snap.ignoredSpellingWords,
        titleDraft: snap.titleDraft,
        preview: {
          title: snap.preview.title,
          subject: snap.preview.subject,
          perspective: snap.preview.perspective,
          emotionalDirection: snap.preview.emotionalDirection,
          manualBpm: snap.preview.manualBpm,
          manualKey: snap.preview.manualKey,
        },
        manualBpmDraft: snap.manualBpmDraft,
        manualKeyDraft: snap.manualKeyDraft,
        bpmSource: snap.bpmSource,
        keySource: snap.keySource,
        setupOpen: setupOpenRef.current,
        activeTab: snap.activeTab,
        sheets: snap.sheets,
        activeSheetId: snap.activeSheetId,
        mainAudioBlob: snap.mainAudioFile,
        mainAudioName: snap.mainAudioFile ? snap.audioName : '',
        mainAudioType: snap.mainAudioFile?.type || '',
        mainInstNotes: snap.mainInstNotes,
        mainInstVibe: snap.detectedInstVibe,
        mainInstUserLockedVibe: snap.mainInstUserLockedVibe,
        mainInstGridOriginSec: snap.mainInstGridOriginSec,
        bpmGridActive: snap.bpmGridActive,
        bpmGridDivision: snap.bpmGridDivision,
        mainMarkers: snap.mainMarkers,
        audioRefs: snap.audioRefs.map((r) => ({
          id: r.id,
          name: r.name,
          blob: r.file || null,
          type: r.file?.type || '',
          vibeSummary: r.vibeSummary,
          userLockedVibe: r.userLockedVibe,
          userClearedVibe: r.userClearedVibe,
          estimatedBpm: r.estimatedBpm ?? null,
          estimatedKey: r.estimatedKey || '',
          lyricsText: r.lyricsText || '',
          detectedLyrics: r.detectedLyrics,
        })),
        imageRefs: snap.imageRefs.map((im) => ({
          id: im.id,
          name: im.name,
          blob: im.file || null,
          type: im.file?.type || im.mimeType || '',
          description: im.description,
          dimensionsText: im.dimensionsText,
          width: im.width,
          height: im.height,
          regionNotes: im.regionNotes,
          vibeSummary: im.vibeSummary,
          userLockedDescription: im.userLockedDescription,
          crop: im.crop,
        })),
        activeImageIndex: snap.activeImageIndex,
      });
    } catch {}
  }, []);

  useEffect(() => {
    if (recoveryCheckedRef.current) return;
    recoveryCheckedRef.current = true;
    const shouldRestore = shouldAttemptRecoveryRestore();
    markCloudTabAlive();
    if (!shouldRestore) return;
    let cancelled = false;
    (async () => {
      try {
        const draft = await loadCloudSessionDraft();
        clearFilePickerPending();
        if (cancelled || !draft) return;
        const cur = latestLyricsRef.current;
        const isFreshSession =
          !cur.mainAudioFile &&
          cur.audioRefs.length === 0 &&
          cur.imageRefs.length === 0 &&
          !cur.titleDraft &&
          cur.sheets.length <= 2 &&
          (cur.sheets[0]?.lyricsText || '') === INITIAL_PREVIEW.lyricsText;
        if (!isFreshSession) return;

        if (typeof draft.setupOpen === 'boolean') setSetupOpen(draft.setupOpen);
        if (typeof draft.activeTab === 'string' && ['preview', 'studio', 'ai', 'setup', 'tests', 'files'].includes(draft.activeTab)) {
          setActiveTab(draft.activeTab as MainTab);
        }
        if (draft.preview) {
          setPreview((prev) => ({
            ...prev,
            title: draft.preview.title ?? prev.title,
            subject: draft.preview.subject ?? prev.subject,
            perspective: draft.preview.perspective ?? prev.perspective,
            emotionalDirection: draft.preview.emotionalDirection ?? prev.emotionalDirection,
            manualBpm: draft.preview.manualBpm ?? prev.manualBpm,
            manualKey: draft.preview.manualKey ?? prev.manualKey,
          }));
        }
        if (typeof draft.titleDraft === 'string') setTitleDraft(draft.titleDraft);
        if (typeof draft.manualBpmDraft === 'string') setManualBpmDraft(draft.manualBpmDraft);
        if (typeof draft.manualKeyDraft === 'string') setManualKeyDraft(draft.manualKeyDraft);
        if (draft.bpmSource === 'auto' || draft.bpmSource === 'manual' || draft.bpmSource === null) setBpmSource(draft.bpmSource);
        if (draft.keySource === 'auto' || draft.keySource === 'manual' || draft.keySource === null) setKeySource(draft.keySource);
        if (Array.isArray(draft.sheets) && draft.sheets.length > 0) {
          setSheets(draft.sheets as PreviewLyricSheet[]);
          if (draft.activeSheetId) setActiveSheetId(draft.activeSheetId);
        }
        if (
          Array.isArray(draft.ignoredWords) &&
          draft.ignoredWords.length > 0 &&
          (!draft.sessionId || draft.sessionId === sessionIdRef.current)
        ) {
          const mergedIgnored = Array.from(
            new Set([
              ...loadSessionIgnoredWordsFromSessionStorage(),
              ...draft.ignoredWords.map((w) => normalizeDictionaryKey(w)).filter(Boolean),
            ])
          );
          setIgnoredSpellingWords(mergedIgnored);
          saveSessionIgnoredWordsToSessionStorage(mergedIgnored);
        }

        if (draft.mainAudioBlob && draft.mainAudioName) {
          const restoredFile =
            draft.mainAudioBlob instanceof File
              ? draft.mainAudioBlob
              : new File([draft.mainAudioBlob], draft.mainAudioName, { type: draft.mainAudioType || 'audio/mpeg' });
          const nextUrl = trackMediaBlobUrl(URL.createObjectURL(restoredFile)) || URL.createObjectURL(restoredFile);
          const fnMeta = parseAudioFilenameMetadata(restoredFile.name);
          setMainAudioFile(restoredFile);
          setAudioUrl(nextUrl);
          setAudioName(restoredFile.name);
          setMainInstMeta(fnMeta);
          if (typeof draft.mainInstNotes === 'string') setMainInstNotes(draft.mainInstNotes);
          if (typeof draft.mainInstVibe === 'string') setDetectedInstVibe(draft.mainInstVibe);
          if (typeof draft.mainInstUserLockedVibe === 'boolean') setMainInstUserLockedVibe(draft.mainInstUserLockedVibe);
          if (typeof draft.mainInstGridOriginSec === 'number') setMainInstGridOriginSec(draft.mainInstGridOriginSec);
          if (typeof draft.bpmGridActive === 'boolean') setBpmGridActive(draft.bpmGridActive);
          if (draft.bpmGridDivision) setBpmGridDivision(draft.bpmGridDivision as BpmGridDivision);
          if (Array.isArray(draft.mainMarkers)) setMainMarkers(draft.mainMarkers as MainInstrumentalMarker[]);
          const maxChCap = isConstrainedMemoryBrowser() ? 4_000_000 : 12_000_000;
          decodeAudioFileOnce(restoredFile).then((dec) => {
            if (cancelled || !dec) return;
            const dw = extractDetailedWaveformFromAudioBuffer(dec, 480, fnMeta.bpm, {
              skipOnsetGrid: false,
              maxChannelSamples: maxChCap,
            });
            setMainInstWaveformData(dw);
            setMainInstWaveformPeaks(toMonoFallbackPeaks(dw));
            if (dw.durationSec > 0) setDuration((d) => (d > 0 ? d : dw.durationSec));
          });
        }

        if (Array.isArray(draft.audioRefs) && draft.audioRefs.length > 0) {
          const restoredRefs: PreviewAudioRef[] = [];
          for (const ar of draft.audioRefs) {
            if (!ar.blob) continue;
            const rf = ar.blob instanceof File ? ar.blob : new File([ar.blob], ar.name, { type: ar.type || 'audio/mpeg' });
            const rUrl = trackMediaBlobUrl(URL.createObjectURL(rf)) || URL.createObjectURL(rf);
            restoredRefs.push({
              id: ar.id,
              name: ar.name,
              url: rUrl,
              file: rf,
              vibeSummary: ar.vibeSummary || '',
              userLockedVibe: ar.userLockedVibe,
              userClearedVibe: ar.userClearedVibe,
              estimatedBpm: ar.estimatedBpm ?? null,
              estimatedKey: ar.estimatedKey || '',
              lyricsText: ar.lyricsText || '',
              detectedLyrics: ar.detectedLyrics || '',
              aiAnalyzing: false,
              waveformPeaks: [],
              waveformData: null,
              currentTime: 0,
              duration: 0,
            });
          }
          if (restoredRefs.length > 0 && !cancelled) {
            setAudioRefs(restoredRefs);
            const refChCap = isConstrainedMemoryBrowser() ? 1_800_000 : 6_000_000;
            for (const rr of restoredRefs) {
              if (cancelled || !rr.file) continue;
              const dec = await decodeAudioFileOnce(rr.file);
              if (cancelled || !dec) continue;
              const dw = extractDetailedWaveformFromAudioBuffer(dec, 200, rr.estimatedBpm, {
                skipOnsetGrid: true,
                maxChannelSamples: refChCap,
              });
              setAudioRefs((prev) =>
                prev.map((item) =>
                  item.id === rr.id
                    ? { ...item, waveformPeaks: toMonoFallbackPeaks(dw), waveformData: dw, duration: dw.durationSec || item.duration }
                    : item
                )
              );
            }
          }
        }

        if (Array.isArray(draft.imageRefs) && draft.imageRefs.length > 0 && !cancelled) {
          const restoredImgs: PreviewImageRef[] = [];
          for (const ir of draft.imageRefs) {
            if (!ir.blob) continue;
            const imf = ir.blob instanceof File ? ir.blob : new File([ir.blob], ir.name, { type: ir.type || 'image/jpeg' });
            const imUrl = trackMediaBlobUrl(URL.createObjectURL(imf)) || URL.createObjectURL(imf);
            restoredImgs.push({
              id: ir.id,
              name: ir.name,
              url: imUrl,
              file: imf,
              description: ir.description || '',
              dimensionsText: ir.dimensionsText || '',
              width: ir.width || 0,
              height: ir.height || 0,
              regionNotes: ir.regionNotes || {},
              vibeSummary: ir.vibeSummary || '',
              userLockedDescription: Boolean(ir.userLockedDescription),
              crop: ir.crop || { zoom: 1, panX: 0, panY: 0 },
              aiAnalyzing: false,
            });
          }
          if (restoredImgs.length > 0 && !cancelled) {
            setImageRefs(restoredImgs);
            if (typeof draft.activeImageIndex === 'number') setActiveImageIndex(draft.activeImageIndex);
          }
        }
      } catch {}
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void flushCloudRecoveryDraft();
    }, 650);
    return () => window.clearTimeout(timer);
  }, [
    flushCloudRecoveryDraft,
    titleDraft,
    preview,
    manualBpmDraft,
    manualKeyDraft,
    sheets,
    activeSheetId,
    mainAudioFile,
    mainInstNotes,
    mainMarkers,
    audioRefs,
    imageRefs,
    activeImageIndex,
    setupOpen,
    activeTab,
    ignoredSpellingWords,
  ]);

  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden') {
        void flushCloudRecoveryDraft();
      }
    };
    const onPageHide = () => {
      void flushCloudRecoveryDraft();
    };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onPageHide);
    };
  }, [flushCloudRecoveryDraft]);

  const showGlobalSaveToastMsg = useCallback((msg: string) => {
    setGlobalSaveToast(msg);
    if (globalToastTimerRef.current !== null) {
      window.clearTimeout(globalToastTimerRef.current);
    }
    globalToastTimerRef.current = window.setTimeout(() => {
      setGlobalSaveToast(null);
    }, 3200);
  }, []);

  const buildCurrentSessionPayload = useCallback((): SessionSavePayload => {
    const snap = latestLyricsRef.current;
    const rawBpmText = String(snap.manualBpmDraft || snap.preview.manualBpm || '').trim();
    return {
      songSetup: {
        title: snap.titleDraft || snap.preview.title || '',
        subject: snap.preview.subject || '',
        perspective: snap.preview.perspective || 'First person (I)',
        emotionalDirection: snap.preview.emotionalDirection || '',
        emotionalIntensity: snap.preview.emotionalIntensity || 'Medium',
        syllableTarget: snap.preview.syllableTarget || 8,
        acceptedReferences: snap.preview.acceptedReferences || '',
        manualBpm: rawBpmText,
        manualKey: String(snap.manualKeyDraft || snap.preview.manualKey || '').trim(),
        detectedBpm: snap.detectedBpm,
        detectedKey: snap.detectedKey || '',
        bpmSource: snap.bpmSource,
        keySource: snap.keySource,
      },
      sheets: snap.sheets.map((sh) => {
        const ta = sheetTextareaRefs.current[sh.id];
        return {
          ...sh,
          title: sh.title ?? null,
          lyricsText: ta ? ta.value || '' : sh.lyricsText || '',
        };
      }),
      activeSheetId: snap.activeSheetId,
      sharedSheetHeight: snap.sharedSheetHeight,
      fullscreenSheetWidths: snap.fullscreenSheetWidths,
      fullscreenSheetHeight: snap.fullscreenSheetHeight,
      ignoredSpellingWords: [...snap.ignoredSpellingWords],
      mainInstrumental: {
        name: snap.audioName || 'No instrumental loaded',
        blob: snap.mainAudioFile,
        mimeType: snap.mainAudioFile?.type || '',
        notes: snap.mainInstNotes || '',
        vibe: snap.detectedInstVibe || '',
        userLockedVibe: Boolean(snap.mainInstUserLockedVibe),
        detectedLyrics: snap.mainInstDetectedLyrics || '',
        gridOriginSec: Number(snap.mainInstGridOriginSec) || 0,
        bpmGridActive: Boolean(snap.bpmGridActive),
        bpmGridDivision: snap.bpmGridDivision || '1/4',
        markers: snap.mainMarkers as unknown as Array<Record<string, unknown>>,
        metadata: snap.mainInstMeta as unknown as Record<string, unknown> | null,
      },
      audioReferences: snap.audioRefs.map((r) => ({
        id: r.id,
        name: r.name,
        blob: r.file || null,
        mimeType: r.file?.type || '',
        vibeSummary: r.vibeSummary || '',
        userLockedVibe: r.userLockedVibe,
        userClearedVibe: r.userClearedVibe,
        estimatedBpm: r.estimatedBpm ?? null,
        estimatedKey: r.estimatedKey || '',
        lyricsText: r.lyricsText || '',
        detectedLyrics: r.detectedLyrics || '',
      })),
      imageReferences: snap.imageRefs.map((im) => ({
        id: im.id,
        name: im.name,
        blob: im.file || null,
        mimeType: im.mimeType || im.file?.type || '',
        description: im.description || '',
        dimensionsText: im.dimensionsText || '',
        width: im.width || 0,
        height: im.height || 0,
        regionNotes: im.regionNotes || {},
        vibeSummary: im.vibeSummary || '',
        userLockedDescription: im.userLockedDescription,
        crop: im.crop || { zoom: 1, panX: 0, panY: 0 },
      })),
      aiData: {
        activeMode: snap.activeMode,
        defaultAiButtons: snap.defaultAiButtons as unknown as Array<Record<string, unknown>>,
        customButtons: snap.customButtons as unknown as Array<Record<string, unknown>>,
        lyricists: snap.lyricists as unknown as Array<Record<string, unknown>>,
        activeLyricistIds: [...snap.activeLyricistIds],
        savedLibraryRefs: savedLibraryRefs as unknown as Array<Record<string, unknown>>,
        aiThreads: aiWorkspaceThreadsRef.current as unknown as Array<Record<string, unknown>>,
        activeAiThreadId: aiWorkspaceActiveThreadIdRef.current,
        aiLibraryItems: aiWorkspaceLibraryItemsRef.current as unknown as Array<Record<string, unknown>>,
        aiBots: aiWorkspaceBotsRef.current as unknown as Array<Record<string, unknown>>,
        aiProjects: aiWorkspaceProjectsRef.current as unknown as Array<Record<string, unknown>>,
        aiModelSettings: aiWorkspaceModelSettingsRef.current as unknown as Record<string, unknown>,
        proToolsCompanion: proToolsCompanionRef.current as unknown as Record<string, unknown>,
      },
      dawSession: dawStateSnapshotRef.current
        ? (dawStateSnapshotRef.current as unknown as Record<string, unknown>)
        : null,
    };
  }, [savedLibraryRefs]);

  const applySessionRecordToApp = useCallback(async (record: CloudSessionRecord, hydrateBlobs = true) => {
    const m = record.manifest;
    setActiveSessionRecord(record);
    activeSessionRecordRef.current = record;
    sessionIdRef.current = record.sessionId;
    setRecentSessionsList(listRecentCloudSessions());

    // Clear audio playback before swapping assets
    try {
      if (gaplessLoopRef.current.source) {
        gaplessLoopRef.current.source.stop();
      }
    } catch {}
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setUndoStack([]);
    setRedoStack([]);
    setContextMenu(null);
    setEditingSheetTitleId(null);

    const setup = m.songSetup || INITIAL_PREVIEW;
    const nextTitle = setup.title || '';
    setTitleDraft(nextTitle);
    setManualBpmDraft(setup.manualBpm || '');
    setManualKeyDraft(setup.manualKey || '');
    setBpmSource(setup.bpmSource || null);
    setKeySource(setup.keySource || null);
    setDetectedBpm(setup.detectedBpm ?? null);
    setDetectedKey(setup.detectedKey || '');
    setPreview({
      ...INITIAL_PREVIEW,
      title: nextTitle,
      subject: setup.subject || '',
      perspective: setup.perspective || 'First person (I)',
      emotionalDirection: setup.emotionalDirection || '',
      emotionalIntensity: setup.emotionalIntensity || 'Medium',
      syllableTarget: setup.syllableTarget || 8,
      acceptedReferences: setup.acceptedReferences || '',
      manualBpm: setup.manualBpm || '',
      manualKey: setup.manualKey || '',
      lyricsText: m.lyrics?.sheets?.[0]?.lyricsText || '',
      lockedLines: m.lyrics?.sheets?.[0]?.lockedLines || [],
    });

    const loadedSheets: PreviewLyricSheet[] =
      Array.isArray(m.lyrics?.sheets) && m.lyrics.sheets.length > 0
        ? m.lyrics.sheets.map((s, idx) => ({
            id: s.id || `sheet-${idx + 1}`,
            sheetNumber: s.sheetNumber || idx + 1,
            title: s.title ?? null,
            lyricsText: s.lyricsText || '',
            lockedLines: Array.isArray(s.lockedLines) ? [...s.lockedLines] : [],
            width: typeof s.width === 'number' ? s.width : null,
            minimized: Boolean(s.minimized),
            minimizedAt: s.minimizedAt ?? null,
            lastSelection: s.lastSelection || { selStart: 0, selEnd: 0 },
          }))
        : [
            {
              id: 'sheet-1',
              sheetNumber: 1,
              title: null,
              lyricsText: '',
              lockedLines: [],
              width: null,
              minimized: false,
              minimizedAt: null,
              lastSelection: { selStart: 0, selEnd: 0 },
            },
            {
              id: 'sheet-2',
              sheetNumber: 2,
              title: null,
              lyricsText: '',
              lockedLines: [],
              width: null,
              minimized: false,
              minimizedAt: null,
              lastSelection: { selStart: 0, selEnd: 0 },
            },
          ];
    setSheets(loadedSheets);
    setActiveSheetId(m.lyrics?.activeSheetId || loadedSheets[0]?.id || 'sheet-1');
    setSharedSheetHeight(m.lyrics?.sharedSheetHeight ?? null);
    setFullscreenSheetWidths(m.lyrics?.fullscreenSheetWidths || {});
    setFullscreenSheetHeight(m.lyrics?.fullscreenSheetHeight ?? null);

    // Strictly isolate ignored spelling words per session
    const nextIgnored = Array.isArray(m.lyrics?.ignoredSpellingWords)
      ? m.lyrics.ignoredSpellingWords.map((w) => normalizeDictionaryKey(w)).filter(Boolean)
      : [];
    setIgnoredSpellingWords(nextIgnored);
    saveSessionIgnoredWordsToSessionStorage(nextIgnored);
    requestAnimationFrame(() => spellCheckerRef.current?.refreshUnderlines());

    // Hydrate isolated AI Data (safely resets if AI Data was deleted)
    const ai = record.aiData;
    setActiveMode(((ai?.activeMode as CoWriterMode) || 'continue'));
    setLyricists(Array.isArray(ai?.lyricists) ? (ai.lyricists as unknown as PreviewLyricist[]) : []);
    setActiveLyricistIds(Array.isArray(ai?.activeLyricistIds) ? [...ai.activeLyricistIds] : []);
    if (Array.isArray(ai?.defaultAiButtons) && ai.defaultAiButtons.length > 0) {
      setDefaultAiButtons(ai.defaultAiButtons as unknown as DefaultAiButtonState[]);
    } else {
      setDefaultAiButtons(createInitialDefaultAiButtons());
    }
    setCustomButtons(Array.isArray(ai?.customButtons) ? (ai.customButtons as unknown as PreviewCustomButton[]) : []);
    if (Array.isArray(ai?.savedLibraryRefs)) {
      setSavedLibraryRefs(ai.savedLibraryRefs as unknown as PreviewBrowseCandidate[]);
    }
    setAiWorkspaceThreads(Array.isArray(ai?.aiThreads) ? (ai.aiThreads as unknown as AiChatThread[]) : []);
    setAiWorkspaceActiveThreadId(typeof ai?.activeAiThreadId === 'string' ? ai.activeAiThreadId : null);
    setAiWorkspaceLibraryItems(Array.isArray(ai?.aiLibraryItems) ? (ai.aiLibraryItems as unknown as AiLibraryItem[]) : []);
    setAiWorkspaceBots(Array.isArray(ai?.aiBots) ? (ai.aiBots as unknown as AiBotDefinition[]) : []);
    setAiWorkspaceProjects(Array.isArray(ai?.aiProjects) ? (ai.aiProjects as unknown as AiProjectItem[]) : []);
    setAiWorkspaceModelSettings(
      normalizeAiSessionModelSettings((ai?.aiModelSettings as Partial<AiSessionModelSettings> | null) || null)
    );
    const ptRaw = ai?.proToolsCompanion as Partial<ProToolsCompanionState> | null | undefined;
    setProToolsCompanion(
      ptRaw && typeof ptRaw === 'object'
        ? {
            panelOpen: Boolean(ptRaw.panelOpen),
            minimized: Boolean(ptRaw.minimized),
            windowMode: ptRaw.windowMode === 'float' ? 'float' : 'side_by_side',
            geometry: {
              x: Number.isFinite(Number(ptRaw.geometry?.x)) ? Number(ptRaw.geometry?.x) : DEFAULT_PROTOOLS_COMPANION_STATE.geometry.x,
              y: Number.isFinite(Number(ptRaw.geometry?.y)) ? Number(ptRaw.geometry?.y) : DEFAULT_PROTOOLS_COMPANION_STATE.geometry.y,
              width: Number.isFinite(Number(ptRaw.geometry?.width)) ? Math.max(340, Number(ptRaw.geometry?.width)) : DEFAULT_PROTOOLS_COMPANION_STATE.geometry.width,
              height: Number.isFinite(Number(ptRaw.geometry?.height)) ? Math.max(420, Number(ptRaw.geometry?.height)) : DEFAULT_PROTOOLS_COMPANION_STATE.geometry.height,
            },
            magicWandPos: {
              x: Number.isFinite(Number(ptRaw.magicWandPos?.x)) ? Number(ptRaw.magicWandPos?.x) : DEFAULT_PROTOOLS_COMPANION_STATE.magicWandPos.x,
              y: Number.isFinite(Number(ptRaw.magicWandPos?.y)) ? Number(ptRaw.magicWandPos?.y) : DEFAULT_PROTOOLS_COMPANION_STATE.magicWandPos.y,
            },
            loopbackSource: ptRaw.loopbackSource === 'apollo_virtual' ? 'apollo_virtual' : 'wasapi_loopback',
          }
        : {
            ...DEFAULT_PROTOOLS_COMPANION_STATE,
            geometry: { ...DEFAULT_PROTOOLS_COMPANION_STATE.geometry },
            magicWandPos: { ...DEFAULT_PROTOOLS_COMPANION_STATE.magicWandPos },
          }
    );

    // Hydrate DAW session strictly isolated per session
    setLoadedDawSession(m.dawSession ? (m.dawSession as unknown as Partial<DawSessionState>) : null);
    setSessionLoadToken((t) => t + 1);

    // Clear & optionally hydrate Main Instrumental / Audio References / Image References Blobs
    const mi = m.mainInstrumental;
    setMainAudioFile(null);
    setAudioUrl(null);
    setAudioName(mi?.name || 'No instrumental loaded');
    setMainInstNotes(mi?.notes || '');
    setDetectedInstVibe(mi?.vibe || '');
    setMainInstUserLockedVibe(Boolean(mi?.userLockedVibe));
    setMainInstDetectedLyrics(mi?.detectedLyrics || '');
    setMainInstGridOriginSec(Number(mi?.gridOriginSec) || 0);
    setBpmGridActive(Boolean(mi?.bpmGridActive));
    setBpmGridDivision((mi?.bpmGridDivision as BpmGridDivision) || '1/4');
    setMainMarkers(Array.isArray(mi?.markers) ? (mi.markers as unknown as MainInstrumentalMarker[]) : []);
    setMainInstWaveformData(null);
    setMainInstWaveformPeaks([]);

    if (hydrateBlobs && record.mode === 'saved' && mi?.relativePath) {
      const mainBlob = await readCloudSessionBlob(record.sessionId, mi.relativePath);
      if (mainBlob) {
        const mf = mainBlob instanceof File ? mainBlob : new File([mainBlob], mi.name || 'instrumental.wav', { type: mi.mimeType || 'audio/wav' });
        const mUrl = trackMediaBlobUrl(URL.createObjectURL(mf)) || URL.createObjectURL(mf);
        setMainAudioFile(mf);
        setAudioUrl(mUrl);
        setAudioName(mf.name);
        const maxChCap = isConstrainedMemoryBrowser() ? 4_000_000 : 12_000_000;
        decodeAudioFileOnce(mf).then((dec) => {
          if (!dec) return;
          const dw = extractDetailedWaveformFromAudioBuffer(dec, 480, setup.detectedBpm, {
            skipOnsetGrid: false,
            maxChannelSamples: maxChCap,
          });
          setMainInstWaveformData(dw);
          setMainInstWaveformPeaks(toMonoFallbackPeaks(dw));
          if (dw.durationSec > 0) setDuration(dw.durationSec);
        });
      }
    }

    const nextAudioRefs: PreviewAudioRef[] = [];
    for (const ar of m.audioReferences || []) {
      let rf: File | undefined;
      let rUrl = '';
      if (hydrateBlobs && record.mode === 'saved' && ar.relativePath) {
        const b = await readCloudSessionBlob(record.sessionId, ar.relativePath);
        if (b) {
          rf = b instanceof File ? b : new File([b], ar.name, { type: ar.mimeType || 'audio/wav' });
          rUrl = trackMediaBlobUrl(URL.createObjectURL(rf)) || URL.createObjectURL(rf);
        }
      }
      nextAudioRefs.push({
        id: ar.id,
        name: ar.name,
        url: rUrl,
        file: rf,
        vibeSummary: ar.vibeSummary || '',
        userLockedVibe: ar.userLockedVibe,
        userClearedVibe: ar.userClearedVibe,
        estimatedBpm: ar.estimatedBpm ?? null,
        estimatedKey: ar.estimatedKey || '',
        lyricsText: ar.lyricsText || '',
        detectedLyrics: ar.detectedLyrics || '',
        waveformPeaks: [],
        waveformData: null,
        currentTime: 0,
        duration: 0,
      });
    }
    setAudioRefs(nextAudioRefs);

    const nextImages: PreviewImageRef[] = [];
    for (const ir of m.imageReferences || []) {
      let imf: File | undefined;
      let imUrl = '';
      if (hydrateBlobs && record.mode === 'saved' && ir.relativePath) {
        const b = await readCloudSessionBlob(record.sessionId, ir.relativePath);
        if (b) {
          imf = b instanceof File ? b : new File([b], ir.name, { type: ir.mimeType || 'image/png' });
          imUrl = trackMediaBlobUrl(URL.createObjectURL(imf)) || URL.createObjectURL(imf);
        }
      }
      nextImages.push({
        id: ir.id,
        name: ir.name,
        url: imUrl,
        file: imf,
        description: ir.description || '',
        dimensionsText: ir.dimensionsText || '',
        width: ir.width || 0,
        height: ir.height || 0,
        regionNotes:
          ir.regionNotes && !Array.isArray(ir.regionNotes)
            ? (ir.regionNotes as Record<string, string>)
            : {},
        vibeSummary: ir.vibeSummary || '',
        userLockedDescription: Boolean(ir.userLockedDescription),
        crop: ir.crop || { zoom: 1, panX: 0, panY: 0 },
      });
    }
    setImageRefs(nextImages);
    setActiveImageIndex(0);
  }, []);

  const triggerGlobalSave = useCallback(async () => {
    const cur = activeSessionRecordRef.current;
    if (cur.mode === 'blank') {
      setSaveModalMode('save_blank');
      return;
    }
    try {
      const updated = await flushCloudSession(cur, buildCurrentSessionPayload(), { createBackup: true });
      setActiveSessionRecord(updated);
      activeSessionRecordRef.current = updated;
      setRecentSessionsList(listRecentCloudSessions());
      showGlobalSaveToastMsg(`Saved "${updated.sessionName}" (${updated.folderPath})`);
    } catch (err) {
      showGlobalSaveToastMsg(err instanceof Error ? err.message : 'Save failed');
    }
  }, [buildCurrentSessionPayload, showGlobalSaveToastMsg]);

  const triggerGlobalSaveRef = useRef(triggerGlobalSave);
  triggerGlobalSaveRef.current = triggerGlobalSave;

  // Real-Time Auto-Save when inside a saved session
  useEffect(() => {
    if (!autoSaveEnabled || activeSessionRecord.mode !== 'saved') return;
    const t = window.setTimeout(() => {
      void (async () => {
        try {
          const updated = await flushCloudSession(
            activeSessionRecordRef.current,
            buildCurrentSessionPayload(),
            { createBackup: false }
          );
          setActiveSessionRecord(updated);
          activeSessionRecordRef.current = updated;
          setRecentSessionsList(listRecentCloudSessions());
        } catch {}
      })();
    }, 1100);
    return () => window.clearTimeout(t);
  }, [
    autoSaveEnabled,
    activeSessionRecord.mode,
    activeSessionRecord.sessionId,
    buildCurrentSessionPayload,
    titleDraft,
    preview,
    manualBpmDraft,
    manualKeyDraft,
    sheets,
    activeSheetId,
    mainAudioFile,
    mainInstNotes,
    mainMarkers,
    audioRefs,
    imageRefs,
    ignoredSpellingWords,
    lyricists,
    activeLyricistIds,
    customButtons,
    defaultAiButtons,
    aiWorkspaceThreads,
    aiWorkspaceActiveThreadId,
    aiWorkspaceLibraryItems,
    aiWorkspaceBots,
    aiWorkspaceProjects,
    aiWorkspaceModelSettings,
    dawDirtyTick,
  ]);

  // Global Ctrl+S / Ctrl+Shift+S / Ctrl+N / Ctrl+O capture listener across EVERY tab
  useEffect(() => {
    const onGlobalKeyCapture = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const key = String(e.key || '').toLowerCase();
      if (key === 's') {
        e.preventDefault();
        e.stopPropagation();
        if (e.shiftKey) {
          setSaveModalMode('save_as');
        } else {
          void triggerGlobalSaveRef.current();
        }
        return;
      }
      if (key === 'n' && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        setDashboardTab('create');
        setDashboardOpen(true);
        return;
      }
      if (key === 'o' && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        setRecentSessionsList(listRecentCloudSessions());
        setDashboardTab('open');
        setDashboardOpen(true);
        return;
      }
      if (key === 'h' && !e.shiftKey && latestLyricsRef.current.activeTab === 'preview') {
        e.preventDefault();
        e.stopPropagation();
        setFindReplaceOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onGlobalKeyCapture, true);
    return () => window.removeEventListener('keydown', onGlobalKeyCapture, true);
  }, []);

  const syncDockScroll = () => {
    const row = dockChipsRowRef.current;
    if (!row) return;
    const sw = row.scrollWidth || 0;
    const cw = row.clientWidth || 0;
    if (sw <= cw + 1) {
      setDockScrollMetrics((prev) =>
        Math.abs(prev.widthPct - 100) < 0.01 && Math.abs(prev.leftPct) < 0.01
          ? prev
          : { widthPct: 100, leftPct: 0 }
      );
      return;
    }
    const visibleRatio = Math.max(0.18, Math.min(1, cw / sw));
    const maxScroll = Math.max(1, sw - cw);
    const scrollRatio = Math.max(0, Math.min(1, (row.scrollLeft || 0) / maxScroll));
    const widthPct = visibleRatio * 100;
    const leftPct = scrollRatio * (100 - widthPct);
    setDockScrollMetrics((prev) =>
      Math.abs(prev.widthPct - widthPct) < 0.01 && Math.abs(prev.leftPct - leftPct) < 0.01
        ? prev
        : { widthPct, leftPct }
    );
  };

  useEffect(() => {
    const raf = requestAnimationFrame(syncDockScroll);
    return () => cancelAnimationFrame(raf);
  }, [
    defaultAiButtons,
    customButtons,
    activeLyricistIds,
    lyricists,
    activeTab,
    setupOpen,
    setupWidth,
    dockWidth,
    viewportWidth,
    dockMinimized,
    lyricsPreviewFullscreen,
  ]);

  useEffect(() => {
    const buttonsEl = dockButtonsAreaRef.current;
    const trackEl = dockScrollTrackRef.current;
    if (!buttonsEl && !trackEl) return;

    const handleDockWheel = (e: WheelEvent) => {
      // Never scroll the AI Songwriter Studio screen up/down when wheeling inside the AI buttons area or its scrollbar
      e.preventDefault();
      e.stopPropagation();
      const row = dockChipsRowRef.current;
      if (!row) return;
      const sw = row.scrollWidth || 0;
      const cw = row.clientWidth || 0;
      const maxScroll = Math.max(0, sw - cw);
      if (maxScroll <= 0) return;

      const pageW = Math.max(240, cw || 400);
      const modeScale = e.deltaMode === 1 ? 28 : e.deltaMode === 2 ? pageW * 0.85 : 1;
      const dx = (e.deltaX || 0) * modeScale;
      const dy = (e.deltaY || 0) * modeScale;
      const rawDelta = Math.abs(dx) > Math.abs(dy) ? dx : dy;
      if (!Number.isFinite(rawDelta) || Math.abs(rawDelta) < 0.01) return;

      const anim = dockWheelAnimRef.current;
      if (anim.rafId === null) {
        anim.currentScrollLeft = row.scrollLeft || 0;
        anim.targetScrollLeft = row.scrollLeft || 0;
        anim.lastTs = typeof performance !== 'undefined' ? performance.now() : Date.now();
      }
      anim.targetScrollLeft = Math.max(0, Math.min(maxScroll, anim.targetScrollLeft + rawDelta));

      if (anim.rafId === null) {
        const tick = (now: number) => {
          const liveRow = dockChipsRowRef.current;
          if (!liveRow || dockDragRef.current.dragging) {
            anim.rafId = null;
            return;
          }
          const liveMax = Math.max(0, (liveRow.scrollWidth || 0) - (liveRow.clientWidth || 0));
          anim.targetScrollLeft = Math.max(0, Math.min(liveMax, anim.targetScrollLeft));
          const dt = Math.max(0.001, Math.min(0.05, (now - anim.lastTs) / 1000));
          anim.lastTs = now;
          const diff = anim.targetScrollLeft - anim.currentScrollLeft;
          if (Math.abs(diff) <= 0.35) {
            anim.currentScrollLeft = anim.targetScrollLeft;
            liveRow.scrollLeft = anim.targetScrollLeft;
            syncDockScroll();
            anim.rafId = null;
            return;
          }
          const alpha = 1 - Math.exp(-dt * 15);
          anim.currentScrollLeft += diff * alpha;
          liveRow.scrollLeft = anim.currentScrollLeft;
          syncDockScroll();
          anim.rafId = requestAnimationFrame(tick);
        };
        anim.rafId = requestAnimationFrame(tick);
      }
    };

    if (buttonsEl) {
      buttonsEl.addEventListener('wheel', handleDockWheel, { passive: false });
    }
    if (trackEl) {
      trackEl.addEventListener('wheel', handleDockWheel, { passive: false });
    }
    return () => {
      if (buttonsEl) {
        buttonsEl.removeEventListener('wheel', handleDockWheel);
      }
      if (trackEl) {
        trackEl.removeEventListener('wheel', handleDockWheel);
      }
      if (dockWheelAnimRef.current.rafId !== null) {
        cancelAnimationFrame(dockWheelAnimRef.current.rafId);
        dockWheelAnimRef.current.rafId = null;
      }
    };
  }, [activeTab, dockMinimized, lyricsPreviewFullscreen]);

  useEffect(() => {
    if (!isResizingSetup) return;
    const prevCursor = document.body.style.cursor;
    const prevSelect = document.body.style.userSelect;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    return () => {
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevSelect;
    };
  }, [isResizingSetup]);

  const closePreviewModalRef = useRef<() => void>(() => {});
  const toggleMainAudioPlayRef = useRef<() => void>(() => {});
  const spaceGuardRef = useRef<{
    dashboardOpen: boolean;
    saveModalMode: null | 'save_blank' | 'save_as';
    editingMarkerId: string | null;
    audioRefFullscreenId: string | null;
    refRecorderOpen: boolean;
    exportModalOpen: boolean;
    refActionChooserOpen: boolean;
  }>({
    dashboardOpen: false,
    saveModalMode: null,
    editingMarkerId: null,
    audioRefFullscreenId: null,
    refRecorderOpen: false,
    exportModalOpen: false,
    refActionChooserOpen: false,
  });
  spaceGuardRef.current = {
    dashboardOpen,
    saveModalMode,
    editingMarkerId,
    audioRefFullscreenId,
    refRecorderOpen,
    exportModalOpen,
    refActionChooserOpen,
  };

  useEffect(() => {
    const closeMenu = () => {
      setContextMenu(null);
      spellCheckerRef.current?.closeAllMenus();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (avatarViewerOpenRef.current) {
          e.preventDefault();
          e.stopPropagation();
          avatarHoverTargetRef.current = null;
          setAvatarViewerTarget(null);
          return;
        }
        if (editingMarkerId) {
          setEditingMarkerId(null);
          return;
        }
        if (refActionChooserOpen && !refRecorderOpen) {
          setRefActionChooserOpen(false);
          return;
        }
        if (mainInstFullscreenRef.current) {
          setMainInstFullscreenOpen(false);
          return;
        }
        if (audioRefActionModalRef.current) {
          setAudioRefActionModalRefId(null);
          return;
        }
        if (exportModalOpenRef.current) {
          setExportModalOpen(false);
          return;
        }
        if (artworkModalEditingRef.current) {
          setArtworkModalEditingField(null);
          return;
        }
        if (lyricsPreviewFullscreenRef.current && !artworkModalOpen) {
          setLyricsPreviewFullscreen(false);
        }
        setContextMenu(null);
        spellCheckerRef.current?.closeAllMenus();
        setArtworkModalOpen(false);
        closePreviewModalRef.current();
        return;
      }
      if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        if (avatarViewerOpenRef.current && avatarViewerHasImageRef.current) {
          const active = document.activeElement as HTMLElement | null;
          const actionKind = active?.getAttribute('data-avatar-action');
          if (actionKind !== 'reset' && actionKind !== 'remove') {
            e.preventDefault();
            e.stopPropagation();
            avatarHoverTargetRef.current = null;
            setAvatarViewerTarget(null);
            return;
          }
        }
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        const lowerKey = String(e.key || '').toLowerCase();
        if (lowerKey === 'z' || lowerKey === 'y') {
          if (latestLyricsRef.current.activeTab === 'preview' && !latestLyricsRef.current.refRecorderOpen) {
            const active = document.activeElement as HTMLElement | null;
            const tag = String(active?.tagName || '').toUpperCase();
            const isSheetEditor =
              tag === 'TEXTAREA' &&
              Object.values(sheetTextareaRefs.current).some((node) => node === active);
            if ((tag !== 'INPUT' && tag !== 'TEXTAREA' && !active?.isContentEditable) || isSheetEditor) {
              e.preventDefault();
              e.stopPropagation();
              if (lowerKey === 'y' || e.shiftKey) {
                handleRedoRef.current();
              } else {
                handleUndoRef.current();
              }
              return;
            }
          }
        }
      }
      const guard = spaceGuardRef.current;
      const blockedByModal = Boolean(
        guard.dashboardOpen ||
          guard.saveModalMode ||
          guard.editingMarkerId ||
          guard.audioRefFullscreenId ||
          guard.refRecorderOpen ||
          guard.exportModalOpen ||
          guard.refActionChooserOpen
      );
      if (
        shouldToggleMainPlaybackOnSpace({
          key: e.key,
          code: e.code,
          ctrlKey: e.ctrlKey,
          metaKey: e.metaKey,
          altKey: e.altKey,
          repeat: e.repeat,
          inLyricsSection: latestLyricsRef.current.activeTab === 'preview',
          hasMainAudio: Boolean(latestLyricsRef.current.audioUrl),
          mainInstFullscreenOpen: mainInstFullscreenRef.current,
          blockedByModal,
          target: e.target,
          activeElement: document.activeElement,
          isElementInsideMainInstModal: (node) =>
            Boolean(mainInstModalContainerRef.current && node && mainInstModalContainerRef.current.contains(node as Node)),
        })
      ) {
        e.preventDefault();
        e.stopPropagation();
        toggleMainAudioPlayRef.current();
        return;
      }
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        const active = document.activeElement as HTMLElement | null;
        const tag = String(active?.tagName || '').toUpperCase();
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || active?.isContentEditable) {
          return;
        }
        if (artworkHoverTargetRef.current === 'thumb' || artworkHoverTargetRef.current === 'full') {
          const cur = artworkCropRef.current;
          if (cur.zoom > 1) {
            e.preventDefault();
            const step = 0.06;
            const dx = e.key === 'ArrowLeft' ? step : e.key === 'ArrowRight' ? -step : 0;
            const dy = e.key === 'ArrowUp' ? step : e.key === 'ArrowDown' ? -step : 0;
            const clamped = clampArtworkCrop(cur.zoom, cur.panX + dx, cur.panY + dy);
            if (clamped.panX !== cur.panX || clamped.panY !== cur.panY) {
              scheduleArtworkGestureUndoRef.current();
              setArtworkCrop(clamped);
            }
          }
        } else if (avatarHoverTargetRef.current === 'form' || avatarHoverTargetRef.current === 'full') {
          const cur = avatarCropRef.current;
          if (cur.zoom > 1) {
            e.preventDefault();
            const step = 0.06;
            const dx = e.key === 'ArrowLeft' ? step : e.key === 'ArrowRight' ? -step : 0;
            const dy = e.key === 'ArrowUp' ? step : e.key === 'ArrowDown' ? -step : 0;
            const clamped = normalizeLyricistAvatarCrop({
              zoom: cur.zoom,
              panX: cur.panX + dx,
              panY: cur.panY + dy,
            });
            if (clamped.panX !== cur.panX || clamped.panY !== cur.panY) {
              applyAvatarCropRef.current(clamped);
            }
          }
        }
      }
    };
    const onWindowResize = () => {
      const vw = Number(window.innerWidth) || 1280;
      const vh = Number(window.innerHeight) || 720;
      setViewportWidth(vw);
      setIsPreviewViewportLocked(computePreviewViewportLocked());
      const minW = Math.min(260, Math.max(195, Math.floor(vw * 0.34)));
      const maxW = Math.max(minW + 40, Math.min(680, Math.floor(vw * 0.56)));
      setSetupWidth((prev) => Math.max(minW, Math.min(maxW, prev)));
      setMagicCirclePos((prev) =>
        prev
          ? {
              left: Math.round(Math.max(8, Math.min(vw - 52, prev.left))),
              top: Math.round(Math.max(8, Math.min(vh - 52, prev.top))),
            }
          : prev
      );
      syncDockScroll();
    };
    const onFullscreenChange = () => {
      setIsPreviewViewportLocked(computePreviewViewportLocked());
    };
    const onMove = (ev: MouseEvent | TouchEvent) => {
      const hasTouch = 'touches' in ev && ev.touches.length > 0;
      const clientX = hasTouch ? ev.touches[0].clientX : (ev as MouseEvent).clientX;
      const clientY = hasTouch ? ev.touches[0].clientY : (ev as MouseEvent).clientY;
      if (metaReorderRef.current.dragging && metaReorderRef.current.key) {
        const k = metaReorderRef.current.key;
        const dy = clientY - metaReorderRef.current.startY;
        if (Math.abs(dy) > 5) {
          metaReorderRef.current.moved = true;
          suppressModalMetaClickRef.current = true;
        }
        if (Math.abs(dy) >= 8) {
          const cur = artworkModalLayoutRef.current;
          const stageRect = artworkFullStageRef.current?.getBoundingClientRect();
          let nextAbove = [...cur.above];
          let nextBelow = [...cur.below];

          if (stageRect && stageRect.height > 40) {
            const stageMidY = stageRect.top + stageRect.height / 2;
            const targetZone: 'above' | 'below' = clientY < stageMidY ? 'above' : 'below';
            const cleanAbove = cur.above.filter((item) => item !== k);
            const cleanBelow = cur.below.filter((item) => item !== k);
            const zoneItems = targetZone === 'above' ? [...cleanAbove] : [...cleanBelow];
            let insertAt = 0;
            for (let i = 0; i < zoneItems.length; i++) {
              const rowEl = metaRowRefs.current[zoneItems[i]];
              const r = rowEl?.getBoundingClientRect();
              if (r && r.height > 0 && clientY > r.top + r.height / 2) {
                insertAt = i + 1;
              }
            }
            zoneItems.splice(insertAt, 0, k);
            nextAbove = targetZone === 'above' ? zoneItems : cleanAbove;
            nextBelow = targetZone === 'below' ? zoneItems : cleanBelow;
          } else {
            const flat: (ArtworkMetaKey | '__IMAGE__')[] = [
              ...metaReorderRef.current.startAbove,
              '__IMAGE__',
              ...metaReorderRef.current.startBelow,
            ];
            const startIdx = flat.indexOf(k);
            if (startIdx !== -1) {
              const steps = Math.trunc(dy / 16);
              if (steps !== 0) {
                const targetIdx = Math.max(0, Math.min(flat.length - 1, startIdx + steps));
                const reordered = flat.filter((x) => x !== k);
                reordered.splice(targetIdx, 0, k);
                const imgSep = reordered.indexOf('__IMAGE__');
                nextAbove = reordered.slice(0, imgSep).filter((x): x is ArtworkMetaKey => x !== '__IMAGE__');
                nextBelow = reordered.slice(imgSep + 1).filter((x): x is ArtworkMetaKey => x !== '__IMAGE__');
              }
            }
          }

          if (
            nextAbove.join(',') !== cur.above.join(',') ||
            nextBelow.join(',') !== cur.below.join(',')
          ) {
            const nextLayout: ArtworkModalLayout = { above: nextAbove, below: nextBelow };
            artworkModalLayoutRef.current = nextLayout;
            setArtworkModalLayout(nextLayout);
            try {
              window.localStorage.setItem('songwriter_preview_art_layout', JSON.stringify(nextLayout));
            } catch {}
          }
        }
        return;
      }
      if (magicDragRef.current.dragging) {
        const dx = clientX - magicDragRef.current.startX;
        const dy = clientY - magicDragRef.current.startY;
        if (Math.hypot(dx, dy) > 4) {
          magicDragRef.current.moved = true;
          magicDragRef.current.suppressClick = true;
        }
        const vw = Number(window.innerWidth) || 1280;
        const vh = Number(window.innerHeight) || 720;
        const nextLeft = Math.round(Math.max(8, Math.min(vw - 52, magicDragRef.current.origLeft + dx)));
        const nextTop = Math.round(Math.max(8, Math.min(vh - 52, magicDragRef.current.origTop + dy)));
        setMagicCirclePos({ left: nextLeft, top: nextTop });
        return;
      }
      if (artworkDragRef.current.dragging) {
        const curZoom = artworkCropRef.current.zoom;
        const dx = clientX - artworkDragRef.current.startX;
        const dy = clientY - artworkDragRef.current.startY;
        if (Math.hypot(dx, dy) > 4) {
          artworkDragRef.current.moved = true;
          artworkDragRef.current.suppressClick = true;
        }
        if (curZoom > 1) {
          const boxW = Math.max(80, artworkDragRef.current.boxWidth || 240);
          const boxH = Math.max(80, artworkDragRef.current.boxHeight || boxW);
          const nextPanX = artworkDragRef.current.startPanX + dx / boxW;
          const nextPanY = artworkDragRef.current.startPanY + dy / boxH;
          setArtworkCrop(clampArtworkCrop(curZoom, nextPanX, nextPanY));
        }
        return;
      }
      if (avatarDragRef.current.dragging) {
        const curZoom = avatarCropRef.current.zoom;
        const dx = clientX - avatarDragRef.current.startX;
        const dy = clientY - avatarDragRef.current.startY;
        if (Math.hypot(dx, dy) > 4) {
          avatarDragRef.current.moved = true;
          avatarDragRef.current.suppressClick = true;
        }
        if (curZoom > 1) {
          const boxW = Math.max(80, avatarDragRef.current.boxWidth || 120);
          const boxH = Math.max(80, avatarDragRef.current.boxHeight || boxW);
          const nextPanX = avatarDragRef.current.startPanX + dx / boxW;
          const nextPanY = avatarDragRef.current.startPanY + dy / boxH;
          applyAvatarCropRef.current(
            normalizeLyricistAvatarCrop({ zoom: curZoom, panX: nextPanX, panY: nextPanY })
          );
        }
        return;
      }
      if (setupResizeRef.current.resizing) {
        const vw = Number(window.innerWidth) || 1280;
        const minW = Math.min(260, Math.max(195, Math.floor(vw * 0.34)));
        const maxW = Math.max(minW + 40, Math.min(680, Math.floor(vw * 0.56)));
        const dx = clientX - setupResizeRef.current.startX;
        const nextW = Math.round(Math.max(minW, Math.min(maxW, setupResizeRef.current.startWidth + dx)));
        setSetupWidth(nextW);
        return;
      }
      if (sheetSwapDragRef.current.dragging && sheetSwapDragRef.current.sheetId) {
        const dragId = sheetSwapDragRef.current.sheetId;
        const currList = sheetsRef.current;
        const visible = currList.filter((s) => !s.minimized);
        const dragIdx = visible.findIndex((s) => s.id === dragId);
        if (dragIdx !== -1 && visible.length >= 2) {
          let targetIdx = -1;
          for (let i = 0; i < visible.length; i++) {
            if (i === dragIdx) continue;
            const elCard = sheetCardRefs.current[visible[i].id];
            if (!elCard) continue;
            const rect = elCard.getBoundingClientRect();
            const midX = rect.left + rect.width / 2;
            if ((i < dragIdx && clientX < midX) || (i > dragIdx && clientX > midX)) {
              targetIdx = i;
              break;
            }
          }
          if (targetIdx !== -1 && targetIdx !== dragIdx) {
            sheetSwapDragRef.current.moved = true;
            const targetId = visible[targetIdx].id;
            setSheets((prev) => {
              const aIdx = prev.findIndex((s) => s.id === dragId);
              const bIdx = prev.findIndex((s) => s.id === targetId);
              if (aIdx === -1 || bIdx === -1) return prev;
              const next = [...prev];
              const tmp = next[aIdx];
              next[aIdx] = next[bIdx];
              next[bIdx] = tmp;
              return next;
            });
          }
        }
        return;
      }
      if (sheetResizeRef.current.resizing && sheetResizeRef.current.sheetId) {
        const targetId = sheetResizeRef.current.sheetId;
        const isFs = lyricsPreviewFullscreenRef.current;
        const stageW = lyricColumnRef.current?.clientWidth || centerStageRef.current?.clientWidth || (isFs ? 1200 : 808);
        const maxSheetW = isFs ? Math.max(200, stageW) : Math.max(200, Math.min(960, stageW));
        const dx = clientX - sheetResizeRef.current.startX;
        const dy = clientY - sheetResizeRef.current.startY;
        if (Math.abs(dx) >= 1) {
          sheetResizeRef.current.moved = true;
          const nextW = Math.round(Math.max(160, Math.min(maxSheetW, sheetResizeRef.current.startWidth + dx)));
          if (isFs) {
            setFullscreenSheetWidths((prev) => ({ ...prev, [targetId]: nextW }));
          } else {
            setSheets((prev) => prev.map((s) => (s.id === targetId ? { ...s, width: nextW } : s)));
          }
        }
        if (Math.abs(dy) >= 2) {
          sheetResizeRef.current.moved = true;
          const nextH = Math.round(Math.max(150, Math.min(1200, sheetResizeRef.current.startHeight + dy)));
          if (isFs) {
            setFullscreenSheetHeight(nextH);
          } else {
            setSharedSheetHeight(nextH);
          }
        }
        return;
      }
      if (dockWidthResizeRef.current.resizing) {
        const stageW = centerStageRef.current?.clientWidth || 808;
        const maxDockW = Math.max(320, Math.min(960, stageW - 48));
        const dx = clientX - dockWidthResizeRef.current.startX;
        const nextW = Math.round(
          Math.max(300, Math.min(maxDockW, dockWidthResizeRef.current.startWidth + dx * 2 * dockWidthResizeRef.current.dir))
        );
        setDockWidth(nextW);
        requestAnimationFrame(syncDockScroll);
        return;
      }
      if (!dockDragRef.current.dragging) return;
      const row = dockChipsRowRef.current;
      const track = dockScrollTrackRef.current;
      if (!row || !track) return;
      const sw = row.scrollWidth || 0;
      const cw = row.clientWidth || 0;
      const maxScroll = Math.max(0, sw - cw);
      if (maxScroll <= 0) return;
      const rect = track.getBoundingClientRect();
      const trackW = Math.max(1, rect.width || cw || 320);
      const thumbPx = Math.max(24, (cw / Math.max(1, sw)) * trackW);
      const usableTrack = Math.max(1, trackW - thumbPx);
      const dx = clientX - dockDragRef.current.startX;
      row.scrollLeft = Math.max(0, Math.min(maxScroll, dockDragRef.current.startScrollLeft + (dx / usableTrack) * maxScroll));
      syncDockScroll();
    };
    const onEnd = () => {
      if (metaReorderRef.current.dragging) {
        const wasMoved = metaReorderRef.current.moved;
        const startSnap = metaReorderRef.current.startSnap;
        metaReorderRef.current = {
          dragging: false,
          moved: false,
          key: null,
          startY: 0,
          startAbove: [],
          startBelow: ['title', 'filename', 'description'],
          startSnap: null,
        };
        setDraggingMetaKey(null);
        if (wasMoved && startSnap) {
          const curLayout = artworkModalLayoutRef.current;
          if (
            curLayout.above.join(',') !== startSnap.artworkModalLayout.above.join(',') ||
            curLayout.below.join(',') !== startSnap.artworkModalLayout.below.join(',')
          ) {
            pushLyricsHistoryRef.current(startSnap);
          }
        }
        if (wasMoved) {
          setTimeout(() => {
            suppressModalMetaClickRef.current = false;
          }, 60);
        } else {
          suppressModalMetaClickRef.current = false;
        }
      }
      if (magicDragRef.current.dragging) {
        const wasMoved = magicDragRef.current.moved;
        magicDragRef.current.dragging = false;
        magicDragRef.current.moved = false;
        setIsDraggingMagic(false);
        if (wasMoved) {
          setTimeout(() => {
            magicDragRef.current.suppressClick = false;
          }, 60);
        }
      }
      if (artworkDragRef.current.dragging) {
        const wasMoved = artworkDragRef.current.moved;
        const startSnap = artworkDragRef.current.startSnap;
        artworkDragRef.current.dragging = false;
        artworkDragRef.current.moved = false;
        artworkDragRef.current.startSnap = null;
        setIsDraggingArtwork(false);
        if (wasMoved && startSnap && artworkCropRef.current.zoom > 1) {
          pushLyricsHistoryRef.current(startSnap);
        }
        if (wasMoved) {
          setTimeout(() => {
            artworkDragRef.current.suppressClick = false;
          }, 60);
        } else {
          artworkDragRef.current.suppressClick = false;
        }
      }
      if (avatarDragRef.current.dragging) {
        const wasMoved = avatarDragRef.current.moved;
        avatarDragRef.current.dragging = false;
        avatarDragRef.current.moved = false;
        setIsDraggingAvatar(false);
        if (wasMoved) {
          setTimeout(() => {
            avatarDragRef.current.suppressClick = false;
          }, 60);
        } else {
          avatarDragRef.current.suppressClick = false;
        }
      }
      if (setupResizeRef.current.resizing) {
        setupResizeRef.current.resizing = false;
        setIsResizingSetup(false);
      }
      if (sheetSwapDragRef.current.dragging) {
        const wasMoved = sheetSwapDragRef.current.moved;
        const startSnap = sheetSwapDragRef.current.startSnap;
        sheetSwapDragRef.current.dragging = false;
        sheetSwapDragRef.current.sheetId = null;
        sheetSwapDragRef.current.startSnap = null;
        sheetSwapDragRef.current.moved = false;
        setDraggingSwapSheetId(null);
        if (wasMoved && startSnap) {
          pushLyricsHistoryRef.current(startSnap);
        }
      }
      if (sheetResizeRef.current.resizing) {
        const wasMoved = sheetResizeRef.current.moved;
        const startSnap = sheetResizeRef.current.startSnap;
        sheetResizeRef.current.resizing = false;
        sheetResizeRef.current.sheetId = null;
        sheetResizeRef.current.startSnap = null;
        sheetResizeRef.current.moved = false;
        setResizingSheetId(null);
        if (wasMoved && startSnap) {
          pushLyricsHistoryRef.current(startSnap);
        }
      }
      if (dockWidthResizeRef.current.resizing) {
        dockWidthResizeRef.current.resizing = false;
        setIsResizingDockWidth(false);
      }
      if (!dockDragRef.current.dragging) return;
      dockDragRef.current.dragging = false;
      setDockTrackDragging(false);
    };
    window.addEventListener('click', closeMenu);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', onWindowResize);
    document.addEventListener('fullscreenchange', onFullscreenChange);
    document.addEventListener('webkitfullscreenchange', onFullscreenChange);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('touchmove', onMove, { passive: false });
    window.addEventListener('mouseup', onEnd);
    window.addEventListener('touchend', onEnd);
    return () => {
      window.removeEventListener('click', closeMenu);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onWindowResize);
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', onFullscreenChange);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('touchmove', onMove);
      window.removeEventListener('mouseup', onEnd);
      window.removeEventListener('touchend', onEnd);
    };
  }, []);

  useEffect(() => {
    const measureStage = () => {
      const colW = lyricColumnRef.current?.clientWidth || 0;
      const centerW = centerStageRef.current?.clientWidth ? centerStageRef.current.clientWidth - 48 : 0;
      const w = colW > 0 ? colW : centerW > 0 ? centerW : 800;
      setStageAvailWidth((prev) => (Math.abs(prev - w) >= 1 ? w : prev));
    };
    measureStage();
    let raf = requestAnimationFrame(measureStage);
    let roRaf: number | null = null;
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => {
        if (roRaf !== null) cancelAnimationFrame(roRaf);
        roRaf = requestAnimationFrame(() => {
          roRaf = null;
          measureStage();
        });
      });
      if (lyricColumnRef.current) ro.observe(lyricColumnRef.current);
      if (centerStageRef.current) ro.observe(centerStageRef.current);
    }
    return () => {
      cancelAnimationFrame(raf);
      if (roRaf !== null) cancelAnimationFrame(roRaf);
      ro?.disconnect();
    };
  }, [setupOpen, setupWidth, viewportWidth, activeTab, sheets.length, lyricsPreviewFullscreen]);

  useEffect(() => {
    const thumb = artworkThumbRef.current;
    const full = artworkFullStageRef.current;
    const onWheel = (ev: WheelEvent) => {
      ev.preventDefault();
      ev.stopPropagation();
      applyArtworkWheelZoom(ev.deltaY);
    };
    if (thumb) thumb.addEventListener('wheel', onWheel, { passive: false });
    if (full) full.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      if (thumb) thumb.removeEventListener('wheel', onWheel);
      if (full) full.removeEventListener('wheel', onWheel);
    };
  }, [imageRefs.length, safeImageIndex, artworkModalOpen, setupOpen, activeTab]);

  useEffect(() => {
    const formAv = avatarFormStageRef.current;
    const fullAv = avatarFullStageRef.current;
    const onAvWheel = (ev: WheelEvent) => {
      ev.preventDefault();
      ev.stopPropagation();
      applyAvatarWheelZoomRef.current(ev.deltaY);
    };
    if (formAv) formAv.addEventListener('wheel', onAvWheel, { passive: false });
    if (fullAv) fullAv.addEventListener('wheel', onAvWheel, { passive: false });
    return () => {
      if (formAv) formAv.removeEventListener('wheel', onAvWheel);
      if (fullAv) fullAv.removeEventListener('wheel', onAvWheel);
    };
  }, [lyricistModalOpen, lyricistModalView, avatarViewerTarget, draftLyricistAvatar]);

  const totalBundleKb = useMemo(() => {
    const sum = bundleFiles.reduce((acc, f) => acc + f.bytes, 0);
    return (sum / 1024).toFixed(1);
  }, [bundleFiles]);

  const visibleSheets = useMemo(() => sheets.filter((s) => !s.minimized), [sheets]);
  const activeVisibleSheet = useMemo(
    () => visibleSheets.find((s) => s.id === activeSheetId) || visibleSheets[0] || sheets[0],
    [visibleSheets, activeSheetId, sheets]
  );

  const pushSheetsHistory = (
    currSheets: PreviewLyricSheet[] = sheetsRef.current,
    currActiveId: string = activeSheetIdRef.current
  ) => {
    const snap = captureLyricsSnapshot({
      sheets: clonePreviewSheets(currSheets),
      activeSheetId: currActiveId,
    });
    pushLyricsHistory(snap);
  };

  const resolveTargetSheetId = (explicitId?: string): string => {
    const visible = sheetsRef.current.filter((s) => !s.minimized);
    if (explicitId && visible.some((s) => s.id === explicitId)) return explicitId;
    if (visible.some((s) => s.id === activeSheetIdRef.current)) return activeSheetIdRef.current;
    return visible[0]?.id || sheetsRef.current[0]?.id || 'sheet-1';
  };

  const applyLyricsSnapshot = (snap: PreviewHistorySnapshot) => {
    cancelPendingGestureBaselines();

    if (snap.audioUrl !== latestLyricsRef.current.audioUrl) {
      mainAudioSeqRef.current += 1;
      stopGaplessMainLoop();
      gaplessLoopRef.current.buffer = null;
      gaplessLoopRef.current.loadedUrl = null;
      if (audioRef.current) {
        try {
          audioRef.current.pause();
        } catch {}
      }
      setIsPlaying(false);
      setCurrentTime(0);
    }

    if (latestLyricsRef.current.audioRefs.length > 0 || snap.audioRefs.length > 0) {
      pauseAllPreviewRefs();
      setPlayingRefId(null);
      setRefPaused(true);
    }

    let restoredSheets = clonePreviewSheets(snap.sheets);
    if (lyricsPreviewFullscreenRef.current) {
      const currentWidths = new Map(sheetsRef.current.map((s) => [s.id, s.width]));
      restoredSheets = restoredSheets.map((s) =>
        currentWidths.has(s.id) ? { ...s, width: currentWidths.get(s.id) ?? null } : s
      );
    }
    setSheets(restoredSheets);
    const firstVis = restoredSheets.find((s) => !s.minimized);
    setActiveSheetId(
      restoredSheets.some((s) => !s.minimized && s.id === snap.activeSheetId)
        ? snap.activeSheetId
        : firstVis?.id || restoredSheets[0]?.id || 'sheet-1'
    );
    setSharedSheetHeight(snap.sharedSheetHeight);
    if (!lyricsPreviewFullscreenRef.current) {
      setFullscreenSheetWidths({ ...snap.fullscreenSheetWidths });
      setFullscreenSheetHeight(snap.fullscreenSheetHeight);
    }

    setPreview({ ...snap.preview, lockedLines: [...snap.preview.lockedLines] });
    setTitleDraft(snap.titleDraft);
    setManualBpmDraft(snap.manualBpmDraft);
    setManualKeyDraft(snap.manualKeyDraft);
    setBpmSource(snap.bpmSource);
    setKeySource(snap.keySource);
    bpmSourceRef.current = snap.bpmSource;
    keySourceRef.current = snap.keySource;

    setDefaultAiButtons(cloneDefaultAiButtonsList(snap.defaultAiButtons));
    setCustomButtons(cloneCustomButtonsList(snap.customButtons));
    setActiveMode(snap.activeMode);
    setAiBtnHoldMenu(null);
    setEditingButtonTarget(null);
    setCowriterDropdownOpen(false);

    setLyricists(cloneLyricistsList(snap.lyricists));
    setActiveLyricistIds([...snap.activeLyricistIds]);

    setMainAudioFile(snap.mainAudioFile);
    setAudioUrl(snap.audioUrl);
    setAudioName(snap.audioName);
    setAudioError(null);
    setDuration(snap.duration);
    setDetectedBpm(snap.detectedBpm);
    setDetectedKey(snap.detectedKey);
    setDetectedInstVibe(snap.detectedInstVibe);
    setMainInstUserLockedVibe(snap.mainInstUserLockedVibe);
    setMainInstNotes(snap.mainInstNotes);
    setMainInstMeta(snap.mainInstMeta ? { ...snap.mainInstMeta } : null);
    setMainInstDetectedLyrics(snap.mainInstDetectedLyrics);
    setMainInstWaveformPeaks(snap.mainInstWaveformPeaks);
    setMainInstWaveformData(snap.mainInstWaveformData);
    setMainInstGridOriginSec(snap.mainInstGridOriginSec);
    isManualGridOriginRef.current = snap.isManualGridOrigin;
    mainAudioCompactRef.current = snap.mainAudioCompact ? { ...snap.mainAudioCompact } : null;
    setMainMarkers(cloneMainMarkersList(snap.mainMarkers));
    setEditingMarkerId(null);
    setBpmGridActive(snap.bpmGridActive);
    setBpmGridDivision(snap.bpmGridDivision);
    setLoopActive(snap.loopActive);
    if (audioRef.current) {
      audioRef.current.loop = snap.loopActive;
    }
    if (!snap.audioUrl) {
      setMainInstFullscreenOpen(false);
    }

    const restoredRefs = cloneAudioRefsList(snap.audioRefs);
    setAudioRefs(restoredRefs);
    refRecorderSessionsRef.current = { ...snap.refRecorderSessions };
    setAudioRefPluginSlotsMap(clonePluginSlotsMap(snap.audioRefPluginSlotsMap));
    if (audioRefFullscreenId && !restoredRefs.some((r) => r.id === audioRefFullscreenId)) {
      setAudioRefFullscreenId(null);
    }
    if (audioRefActionModalRefId && !restoredRefs.some((r) => r.id === audioRefActionModalRefId)) {
      setAudioRefActionModalRefId(null);
    }

    const restoredImgs = cloneImageRefsList(snap.imageRefs);
    setImageRefs(restoredImgs);
    const nextImgIdx =
      restoredImgs.length > 0 ? Math.max(0, Math.min(restoredImgs.length - 1, snap.activeImageIndex)) : 0;
    setActiveImageIndex(nextImgIdx);
    activeImageIndexRef.current = nextImgIdx;
    artworkCropRef.current = restoredImgs[nextImgIdx]?.crop ?? { zoom: 1, panX: 0, panY: 0 };
    if (restoredImgs.length === 0) {
      setArtworkModalOpen(false);
    }
    const restoredLayout = {
      above: [...snap.artworkModalLayout.above],
      below: [...snap.artworkModalLayout.below],
    };
    artworkModalLayoutRef.current = restoredLayout;
    setArtworkModalLayout(restoredLayout);
    try {
      window.localStorage.setItem('songwriter_preview_art_layout', JSON.stringify(restoredLayout));
    } catch {}
    setArtworkModalEditingField(null);
  };

  const handleUndo = () => {
    const flushed = commitPendingGestureBaselines();
    if (flushed.length > 0) {
      const latestFlushed = flushed[flushed.length - 1];
      const prior = flushed.slice(0, -1);
      const currentSnap = captureLyricsSnapshot();
      setRedoStack((r) => {
        const nextRedo = [...r, currentSnap];
        redoStackRef.current = nextRedo;
        return nextRedo;
      });
      if (prior.length > 0) {
        setUndoStack((u) => {
          const nextUndo = [...u, ...prior].slice(-50);
          undoStackRef.current = nextUndo;
          return nextUndo;
        });
      }
      applyLyricsSnapshot(latestFlushed);
      return;
    }
    const stack = undoStackRef.current;
    if (stack.length === 0) return;
    const prevSnap = stack[stack.length - 1];
    const nextUndo = stack.slice(0, -1);
    const currentSnap = captureLyricsSnapshot();
    undoStackRef.current = nextUndo;
    setUndoStack(nextUndo);
    setRedoStack((r) => {
      const nextRedo = [...r, currentSnap];
      redoStackRef.current = nextRedo;
      return nextRedo;
    });
    applyLyricsSnapshot(prevSnap);
  };

  const handleRedo = () => {
    const stack = redoStackRef.current;
    if (stack.length === 0) return;
    const nextSnap = stack[stack.length - 1];
    const nextRedo = stack.slice(0, -1);
    const currentSnap = captureLyricsSnapshot();
    redoStackRef.current = nextRedo;
    setRedoStack(nextRedo);
    setUndoStack((u) => {
      const nextUndo = [...u, currentSnap].slice(-50);
      undoStackRef.current = nextUndo;
      return nextUndo;
    });
    applyLyricsSnapshot(nextSnap);
  };

  const handleUndoRef = useRef(handleUndo);
  handleUndoRef.current = handleUndo;
  const handleRedoRef = useRef(handleRedo);
  handleRedoRef.current = handleRedo;

  const insertSectionTag = (tag: string, explicitPos?: number, explicitSheetId?: string) => {
    const targetId = resolveTargetSheetId(explicitSheetId);
    const sheet = sheetsRef.current.find((s) => s.id === targetId);
    if (!sheet) return;
    const ta = sheetTextareaRefs.current[targetId];
    const text = sheet.lyricsText || '';
    const existingCount = (text.match(new RegExp(`\\[${tag}(?:\\s+\\d+)?\\]`, 'gi')) || []).length;
    const label = tag === 'Verse' || tag === 'Hook' ? `[${tag} ${existingCount + 1}]` : `[${tag}]`;
    const pos = explicitPos ?? ta?.selectionStart ?? text.length;
    const before = text.slice(0, pos);
    const after = text.slice(pos);
    const prefix = before.length === 0 ? '' : before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
    const nextText = `${before}${prefix}${label}\n${after}`;
    pushSheetsHistory();
    setSheets((prev) =>
      prev.map((s) => (s.id === targetId ? { ...s, lyricsText: nextText } : s))
    );
    setActiveSheetId(targetId);
    const nextCaret = (before + prefix + label + '\n').length;
    requestAnimationFrame(() => {
      const node = sheetTextareaRefs.current[targetId];
      if (node) {
        node.focus();
        node.setSelectionRange(nextCaret, nextCaret);
      }
    });
  };

  const insertTextAtActiveSheetCursor = (rawText: string, explicitSheetId?: string) => {
    const clean = String(rawText || '').trim();
    if (!clean) return;
    const targetId = resolveTargetSheetId(explicitSheetId);
    const sheet = sheetsRef.current.find((s) => s.id === targetId);
    if (!sheet) return;
    const ta = sheetTextareaRefs.current[targetId];
    const existing = sheet.lyricsText || '';
    const start = ta?.selectionStart ?? existing.length;
    const end = ta?.selectionEnd ?? start;
    const before = existing.slice(0, start);
    const after = existing.slice(end);
    const sepBefore = before.length > 0 && !/[\s\n]$/.test(before) ? '\n' : '';
    const sepAfter = after.length > 0 && !/^[\s\n]/.test(after) ? '\n' : '';
    const inserted = `${sepBefore}${clean}${sepAfter}`;
    const nextText = `${before}${inserted}${after}`;
    pushSheetsHistory();
    setSheets((prev) =>
      prev.map((s) => (s.id === targetId ? { ...s, lyricsText: nextText } : s))
    );
    setActiveSheetId(targetId);
    const nextCaret = before.length + inserted.length;
    requestAnimationFrame(() => {
      const node = sheetTextareaRefs.current[targetId];
      if (node) {
        node.focus();
        node.setSelectionRange(nextCaret, nextCaret);
      }
    });
  };

  const selectedLyricsAudioInput = useMemo(
    () => selectPreferredAudioInput(lyricsAudioInputs, lyricsSelectedInputId, lyricsAutoInputMode),
    [lyricsAudioInputs, lyricsSelectedInputId, lyricsAutoInputMode]
  );

  const refreshLyricsAudioInputs = useCallback(async () => {
    try {
      const list = await listBrowserAudioInputs();
      setLyricsAudioInputs(list);
      if (lyricsAutoInputMode && list[0]) {
        setLyricsSelectedInputId(list[0].deviceId);
        setLyricsMicLabel(list[0].label);
      }
    } catch {}
  }, [lyricsAutoInputMode]);

  useEffect(() => {
    void refreshLyricsAudioInputs();
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.addEventListener) return;
    const onDevChange = () => {
      void refreshLyricsAudioInputs();
    };
    navigator.mediaDevices.addEventListener('devicechange', onDevChange);
    return () => {
      navigator.mediaDevices.removeEventListener('devicechange', onDevChange);
    };
  }, [refreshLyricsAudioInputs]);

  useEffect(() => {
    let alive = true;
    const syncVoice = async () => {
      try {
        const resp = await fetch('/api/voice/state');
        const data = await resp.json().catch(() => null);
        if (alive && data?.settings) {
          setLyricsVoiceSettings(normalizeAiVoiceBehaviorSettings(data.settings));
        }
      } catch {}
    };
    void syncVoice();
    const onVoiceUpdated = (ev: Event) => {
      const detail = (ev as CustomEvent)?.detail;
      if (detail) {
        setLyricsVoiceSettings(normalizeAiVoiceBehaviorSettings(detail));
      } else {
        void syncVoice();
      }
    };
    window.addEventListener('songwriter-voice-settings-updated', onVoiceUpdated as EventListener);
    return () => {
      alive = false;
      window.removeEventListener('songwriter-voice-settings-updated', onVoiceUpdated as EventListener);
    };
  }, []);

  const stopLyricsMicMeter = () => {
    setLyricsMicLevel(0);
    if (lyricsMicLevelRafRef.current) {
      cancelAnimationFrame(lyricsMicLevelRafRef.current);
      lyricsMicLevelRafRef.current = 0;
    }
    if (lyricsMicAudioCtxRef.current) {
      try {
        void lyricsMicAudioCtxRef.current.close();
      } catch {}
      lyricsMicAudioCtxRef.current = null;
    }
  };

  const startLyricsMicMeter = (stream: MediaStream) => {
    stopLyricsMicMeter();
    try {
      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx();
      lyricsMicAudioCtxRef.current = ctx;
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);
      const tick = () => {
        if (!lyricsMicAudioCtxRef.current) return;
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) {
          const v = (data[i] - 128) / 128;
          sum += v * v;
        }
        const rms = Math.sqrt(sum / Math.max(1, data.length));
        setLyricsMicLevel(Math.min(1, rms * 3.8));
        lyricsMicLevelRafRef.current = requestAnimationFrame(tick);
      };
      lyricsMicLevelRafRef.current = requestAnimationFrame(tick);
    } catch {}
  };

  const openPreferredLyricsMicStream = async (): Promise<MediaStream | null> => {
    if (!navigator.mediaDevices?.getUserMedia) return null;
    const prefId = selectedLyricsAudioInput?.deviceId;
    try {
      if (prefId && prefId !== 'default') {
        return await navigator.mediaDevices.getUserMedia({
          audio: {
            deviceId: { exact: prefId },
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          },
        });
      }
    } catch {
      // Fallback to OS default input
    }
    try {
      return await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      return null;
    }
  };

  const stopLyricsDictation = () => {
    setLyricsDictating(false);
    stopLyricsMicMeter();
    if (lyricsSpeechRecRef.current) {
      try {
        lyricsSpeechRecRef.current.stop();
      } catch {}
      lyricsSpeechRecRef.current = null;
    }
    if (lyricsMediaRecRef.current && lyricsMediaRecRef.current.state !== 'inactive') {
      try {
        lyricsMediaRecRef.current.stop();
      } catch {}
      lyricsMediaRecRef.current = null;
    }
    if (lyricsMicStreamRef.current) {
      lyricsMicStreamRef.current.getTracks().forEach((t) => t.stop());
      lyricsMicStreamRef.current = null;
    }
  };

  const stopLyricsTranscribeRecording = () => {
    setLyricsRecordingTranscribe(false);
    stopLyricsMicMeter();
    if (lyricsTranscribeRecRef.current && lyricsTranscribeRecRef.current.state !== 'inactive') {
      try {
        lyricsTranscribeRecRef.current.stop();
      } catch {}
    }
    if (lyricsTranscribeStreamRef.current) {
      lyricsTranscribeStreamRef.current.getTracks().forEach((t) => t.stop());
      lyricsTranscribeStreamRef.current = null;
    }
  };

  const buildActiveSessionVocab = () =>
    buildSessionVocabularyPrompt({
      songTitle: preview.title || (activeSessionRecord.mode === 'saved' ? activeSessionRecord.sessionName : ''),
      subject: preview.subject || '',
      lyricistNames: lyricists.map((l) => l.name),
      lyricsTexts: sheetsRef.current.map((s) => s.lyricsText || ''),
    });

  const handleLyricsDictateToggle = async () => {
    if (lyricsDictating) {
      stopLyricsDictation();
      return;
    }
    if (lyricsRecordingTranscribe) stopLyricsTranscribeRecording();
    setLyricsPlusMenuOpen(false);
    lyricsDictatePrefixRef.current = aiRequest.trim();
    setLyricsDictating(true);

    let stream: MediaStream | null = null;
    try {
      const inputs = await listBrowserAudioInputs();
      const preferred = selectPreferredAudioInput(inputs, lyricsSelectedInputId, lyricsAutoInputMode);
      if (preferred) setLyricsMicLabel(preferred.label);
    } catch {}

    stream = await openPreferredLyricsMicStream();
    if (stream) {
      lyricsMicStreamRef.current = stream;
      startLyricsMicMeter(stream);
      void refreshLyricsAudioInputs();
    }

    const w = window as unknown as { SpeechRecognition?: any; webkitSpeechRecognition?: any };
    const SR = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (SR) {
      try {
        const rec = new SR();
        rec.lang = 'en-US';
        rec.interimResults = true;
        rec.continuous = true;
        rec.onresult = (ev: any) => {
          const transcript = Array.from(ev.results || [])
            .map((r: any) => r[0]?.transcript || '')
            .join(' ')
            .trim();
          const lastResult = ev.results?.[ev.results.length - 1];
          const isFinal = Boolean(lastResult?.isFinal);
          if (transcript) {
            const spokenOut =
              isFinal && lyricsVoiceSettings.dictationRefinement
                ? refineDictatedTextClient(transcript)
                : transcript;
            const prefix = lyricsDictatePrefixRef.current;
            setAiRequest(prefix ? `${prefix} ${spokenOut}`.trim() : spokenOut);
          }
        };
        rec.onerror = () => stopLyricsDictation();
        rec.onend = () => stopLyricsDictation();
        lyricsSpeechRecRef.current = rec;
        rec.start();
        return;
      } catch {}
    }

    if (stream && typeof MediaRecorder !== 'undefined') {
      try {
        const mr = new MediaRecorder(stream);
        lyricsMediaRecRef.current = mr;
        const blobs: Blob[] = [];
        mr.ondataavailable = (e) => {
          if (e.data.size > 0) blobs.push(e.data);
        };
        mr.onstop = async () => {
          const blob = new Blob(blobs, { type: mr.mimeType || 'audio/webm' });
          if (blob.size <= 0) return;
          setLyricsTranscribing(true);
          try {
            const tx = await transcribeAudioBlob(blob, {
              filename: 'lyrics_dictation.webm',
              sessionVocab: buildActiveSessionVocab(),
              sessionId: activeSessionRecord.sessionId,
              saveToSession: false,
            });
            if (tx.ok && tx.text) {
              const spokenOut = lyricsVoiceSettings.dictationRefinement
                ? refineDictatedTextClient(tx.text)
                : tx.text;
              setAiRequest((prev) => `${prev} ${spokenOut}`.trim());
            }
          } finally {
            setLyricsTranscribing(false);
          }
        };
        mr.start();
      } catch {
        stopLyricsDictation();
      }
    } else {
      stopLyricsDictation();
    }
  };

  const handleLyricsRecordAndTranscribeToggle = async () => {
    if (lyricsRecordingTranscribe) {
      stopLyricsTranscribeRecording();
      return;
    }
    if (lyricsDictating) stopLyricsDictation();
    setLyricsPlusMenuOpen(false);
    const stream = await openPreferredLyricsMicStream();
    if (!stream || typeof MediaRecorder === 'undefined') {
      setPreviewAiError('Microphone capture is unavailable in this browser/sandbox.');
      return;
    }
    lyricsTranscribeStreamRef.current = stream;
    startLyricsMicMeter(stream);
    void refreshLyricsAudioInputs();
    setLyricsRecordingTranscribe(true);
    try {
      const mr = new MediaRecorder(stream);
      lyricsTranscribeRecRef.current = mr;
      const chunks: Blob[] = [];
      mr.ondataavailable = (e) => {
        if (e.data.size > 0) chunks.push(e.data);
      };
      mr.onstop = async () => {
        lyricsTranscribeRecRef.current = null;
        const blob = new Blob(chunks, { type: mr.mimeType || 'audio/webm' });
        if (blob.size <= 0) return;
        setLyricsTranscribing(true);
        try {
          const tx = await transcribeAudioBlob(blob, {
            filename: `lyrics_recording_${Date.now()}.webm`,
            sessionVocab: buildActiveSessionVocab(),
            sessionId: activeSessionRecord.sessionId,
            saveToSession: activeSessionRecord.mode === 'saved',
          });
          if (tx.ok && tx.text) {
            const formattedLines = tx.segments.length
              ? tx.segments.map((s) => `[${formatShortTimestamp(s.start)}] ${s.text}`).join('\n')
              : tx.text;
            setLyricsPendingTranscript({
              id: `ltx_${Date.now().toString(36)}`,
              name: 'Recorded Audio',
              text: tx.text,
              formattedText: formattedLines,
            });
            showGlobalSaveToastMsg('Audio transcribed — send to AI or insert directly into Lyrics sheet');
          } else {
            setPreviewAiError(tx.technicalReason || tx.error || 'Could not transcribe recorded audio.');
          }
        } finally {
          setLyricsTranscribing(false);
        }
      };
      mr.start();
    } catch (err) {
      stopLyricsTranscribeRecording();
      setPreviewAiError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleLyricsTranscribeFile = async (file: File | null) => {
    if (!file) return;
    setLyricsPlusMenuOpen(false);
    setLyricsTranscribing(true);
    try {
      const tx = await transcribeAudioBlob(file, {
        filename: file.name,
        sessionVocab: buildActiveSessionVocab(),
        sessionId: activeSessionRecord.sessionId,
        saveToSession: activeSessionRecord.mode === 'saved',
      });
      if (tx.ok && tx.text) {
        const formattedLines = tx.segments.length
          ? tx.segments.map((s) => `[${formatShortTimestamp(s.start)}] ${s.text}`).join('\n')
          : tx.text;
        setLyricsPendingTranscript({
          id: `ltx_${Date.now().toString(36)}`,
          name: file.name,
          text: tx.text,
          formattedText: formattedLines,
        });
        showGlobalSaveToastMsg(`Transcribed "${file.name}" — send to AI or insert directly into Lyrics sheet`);
      } else {
        setPreviewAiError(tx.technicalReason || tx.error || 'Could not transcribe that audio file.');
      }
    } catch (err) {
      setPreviewAiError(err instanceof Error ? err.message : String(err));
    } finally {
      setLyricsTranscribing(false);
    }
  };

  const lockSelectedLines = (explicitStart?: number, explicitEnd?: number, explicitSheetId?: string) => {
    const targetId = resolveTargetSheetId(explicitSheetId);
    const sheet = sheetsRef.current.find((s) => s.id === targetId);
    if (!sheet) return;
    const ta = sheetTextareaRefs.current[targetId];
    const text = sheet.lyricsText || '';
    const start = explicitStart ?? ta?.selectionStart ?? 0;
    const end = explicitEnd ?? ta?.selectionEnd ?? 0;
    if (!text.trim()) return;
    const lineStart = text.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
    let lineEnd = text.indexOf('\n', end);
    if (lineEnd === -1) lineEnd = text.length;
    const chosen = text
      .slice(lineStart, lineEnd)
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !/^\[.+\]$/.test(l));
    if (!chosen.length) return;
    pushSheetsHistory();
    const merged = Array.from(new Set([...sheet.lockedLines, ...chosen]));
    setSheets((prev) =>
      prev.map((s) => (s.id === targetId ? { ...s, lockedLines: merged } : s))
    );
  };

  const writePreviewClipboard = async (txt: string) => {
    setInternalClipboard(txt);
    const targetId = resolveTargetSheetId();
    const targetNode = sheetTextareaRefs.current[targetId] || null;
    await writeUniversalClipboard(txt, targetNode);
  };

  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;

    const handleGlobalCopyOrCut = () => {
      try {
        const ae = document.activeElement;
        if (ae instanceof HTMLInputElement || ae instanceof HTMLTextAreaElement) {
          const s = ae.selectionStart ?? 0;
          const e = ae.selectionEnd ?? 0;
          if (e > s) {
            const picked = ae.value.slice(s, e);
            setInternalClipboard(picked);
            recordTrackedClipboardText(picked);
            return;
          }
        }
        const sel = window.getSelection()?.toString() || '';
        if (sel) {
          setInternalClipboard(sel);
          recordTrackedClipboardText(sel);
        }
      } catch {}
    };

    const handleGlobalPasteTrack = (e: ClipboardEvent) => {
      try {
        const pasted = e.clipboardData?.getData('text/plain');
        if (typeof pasted === 'string' && pasted.length > 0) {
          recordTrackedClipboardText(pasted);
          setInternalClipboard(pasted);
        }
      } catch {}
    };

    const handleGlobalContextMenu = (e: MouseEvent) => {
      // Allow Shift+Right-Click to open the browser/OS native Copy/Paste menu directly
      if (e.shiftKey) return;
      // Allow specialized menus (Lyrics Sheet, Rhyme Zone, DAW, Electron native) to take precedence
      if (e.defaultPrevented) return;
      const win = window as any;
      if (win?.songwriterDesktop?.isDesktop) return;
      const rawTarget = e.target as HTMLElement | null;
      if (!rawTarget) return;

      const editable =
        rawTarget.closest('textarea, input, [contenteditable="true"]') as HTMLElement | null;
      const isTextInput =
        editable instanceof HTMLTextAreaElement ||
        (editable instanceof HTMLInputElement &&
          !['checkbox', 'radio', 'range', 'file', 'button', 'submit', 'reset', 'color'].includes(
            (editable.type || 'text').toLowerCase()
          ));
      const isContentEditable = Boolean(editable && editable.isContentEditable && !isTextInput);

      let selStart = 0;
      let selEnd = 0;
      let selectedText = '';
      if (isTextInput && (editable instanceof HTMLInputElement || editable instanceof HTMLTextAreaElement)) {
        selStart = editable.selectionStart ?? 0;
        selEnd = editable.selectionEnd ?? 0;
        selectedText = selEnd > selStart ? editable.value.slice(selStart, selEnd) : '';
      } else {
        selectedText = window.getSelection()?.toString() || '';
      }

      if (!isTextInput && !isContentEditable && !selectedText.trim()) return;

      e.preventDefault();
      setContextMenu(null);
      setGlobalContextMenu({
        x: e.clientX,
        y: e.clientY,
        targetEl: editable || rawTarget,
        isEditable: isTextInput || isContentEditable,
        hasSelection: selectedText.length > 0,
        selStart,
        selEnd,
        selectedText,
      });
    };

    const closeGlobalCtx = () => setGlobalContextMenu(null);
    const closeOnEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setGlobalContextMenu(null);
        setQuickPasteModal(null);
      }
    };

    document.addEventListener('copy', handleGlobalCopyOrCut, true);
    document.addEventListener('cut', handleGlobalCopyOrCut, true);
    document.addEventListener('paste', handleGlobalPasteTrack, true);
    document.addEventListener('contextmenu', handleGlobalContextMenu);
    window.addEventListener('click', closeGlobalCtx);
    window.addEventListener('keydown', closeOnEscape);
    window.addEventListener('scroll', closeGlobalCtx, true);
    return () => {
      document.removeEventListener('copy', handleGlobalCopyOrCut, true);
      document.removeEventListener('cut', handleGlobalCopyOrCut, true);
      document.removeEventListener('paste', handleGlobalPasteTrack, true);
      document.removeEventListener('contextmenu', handleGlobalContextMenu);
      window.removeEventListener('click', closeGlobalCtx);
      window.removeEventListener('keydown', closeOnEscape);
      window.removeEventListener('scroll', closeGlobalCtx, true);
    };
  }, []);

  const commitPreviewTitle = () => {
    const clean = (titleDraft || preview.title).trim();
    if (clean !== preview.title.trim()) {
      pushLyricsHistory(
        captureLyricsSnapshot({
          titleDraft: preview.title,
        })
      );
    }
    setTitleDraft(clean);
    setPreview((prev) => ({ ...prev, title: clean }));
  };

  const clearPreviewTitle = () => {
    if (preview.title.trim() || titleDraft.trim()) {
      pushLyricsHistory();
    }
    setTitleDraft('');
    setPreview((prev) => ({ ...prev, title: '' }));
    requestAnimationFrame(() => titleInputRef.current?.focus());
  };

  const activeLyricists = useMemo(
    () =>
      activeLyricistIds
        .map((id) => lyricists.find((l) => l.id === id))
        .filter((item): item is PreviewLyricist => Boolean(item)),
    [lyricists, activeLyricistIds]
  );

  const summarizePreviewPersonality = (lyr: PreviewLyricist): string => {
    const raw = (lyr.personality || lyr.styleNotes || lyr.voiceProfile || '').trim().replace(/\s+/g, ' ');
    if (!raw) return 'Custom lyrics persona';
    return raw.length > 48 ? `${raw.slice(0, 45).trimEnd()}...` : raw;
  };

  const trackSheetSelection = (sheetId: string) => {
    const ta = sheetTextareaRefs.current[sheetId];
    if (!ta) return;
    const selStart = Number.isFinite(ta.selectionStart) ? ta.selectionStart : ta.value.length;
    const selEnd = Number.isFinite(ta.selectionEnd) ? ta.selectionEnd : ta.value.length;
    setSheets((prev) =>
      prev.map((s) => (s.id === sheetId ? { ...s, lastSelection: { selStart, selEnd } } : s))
    );
    if (sheetId === 'sheet-1') {
      setLastPreviewSelection({ selStart, selEnd });
    }
  };

  const handleManifestOrRestoreSheet = () => {
    const curr = sheetsRef.current;
    const minimizedList = curr.filter((s) => s.minimized);
    if (minimizedList.length > 0) {
      const toRestore = [...minimizedList].sort((a, b) => (b.minimizedAt || 0) - (a.minimizedAt || 0))[0];
      pushSheetsHistory(curr, activeSheetIdRef.current);
      setSheets((prev) =>
        prev.map((s) => (s.id === toRestore.id ? { ...s, minimized: false, minimizedAt: null } : s))
      );
      setActiveSheetId(toRestore.id);
      requestAnimationFrame(() => sheetTextareaRefs.current[toRestore.id]?.focus());
      return;
    }
    const visible = curr.filter((s) => !s.minimized);
    if (visible.length >= 3) return;
    const usedNums = new Set(curr.map((s) => s.sheetNumber));
    const nextNum = [1, 2, 3].find((n) => !usedNums.has(n)) ?? curr.length + 1;
    const mainSheet = curr.find((s) => s.id === 'sheet-1') || visible[0];
    const measuredWidth = mainSheet?.width ?? null;
    const newId = `sheet-${nextNum}`;
    const fsMainWidth = mainSheet ? fullscreenSheetWidthsRef.current[mainSheet.id] : undefined;
    if (lyricsPreviewFullscreenRef.current && Number.isFinite(fsMainWidth) && (fsMainWidth as number) > 0) {
      setFullscreenSheetWidths((prev) => ({ ...prev, [newId]: fsMainWidth as number }));
    }
    let savedRestoredTitle: string | null = null;
    try {
      const rawT = window.localStorage.getItem('songwriter_preview_sheet_titles');
      if (rawT) {
        const parsedT = JSON.parse(rawT);
        if (parsedT && typeof parsedT === 'object' && Object.prototype.hasOwnProperty.call(parsedT, newId)) {
          savedRestoredTitle = parsedT[newId];
        }
      }
    } catch {}
    const newSheet: PreviewLyricSheet = {
      id: newId,
      sheetNumber: nextNum,
      title: savedRestoredTitle,
      lyricsText: '',
      lockedLines: [],
      width: measuredWidth,
      minimized: false,
      minimizedAt: null,
      lastSelection: { selStart: 0, selEnd: 0 },
    };
    pushSheetsHistory(curr, activeSheetIdRef.current);
    setSheets((prev) => [...prev, newSheet]);
    setActiveSheetId(newId);
    requestAnimationFrame(() => sheetTextareaRefs.current[newId]?.focus());
  };

  const commitPreviewSheetTitle = (sheetId: string, rawVal: string) => {
    const target = sheetsRef.current.find((s) => s.id === sheetId);
    if (!target) {
      setEditingSheetTitleId(null);
      return;
    }
    const trimmed = String(rawVal || '').trim().slice(0, 80);
    let nextTitle: string | null;
    if (!trimmed) {
      nextTitle = '';
    } else if (trimmed.toLowerCase() === `sheet ${target.sheetNumber}`) {
      nextTitle = null;
    } else {
      nextTitle = trimmed;
    }
    setEditingSheetTitleId(null);
    if ((target.title ?? null) !== nextTitle) {
      pushSheetsHistory(sheetsRef.current, activeSheetIdRef.current);
      setSheets((prev) => prev.map((s) => (s.id === sheetId ? { ...s, title: nextTitle } : s)));
    }
  };

  const handleMinimizeSheet = (sheetId: string) => {
    const curr = sheetsRef.current;
    const visible = curr.filter((s) => !s.minimized);
    if (visible.length <= 1) return;
    pushSheetsHistory(curr, activeSheetIdRef.current);
    const ts = Date.now();
    const nextSheets = curr.map((s) =>
      s.id === sheetId ? { ...s, minimized: true, minimizedAt: ts } : s
    );
    setSheets(nextSheets);
    if (activeSheetIdRef.current === sheetId) {
      const nextVis = nextSheets.find((s) => !s.minimized);
      if (nextVis) setActiveSheetId(nextVis.id);
    }
  };

  const handleDeleteSheet = (sheetId: string) => {
    const curr = sheetsRef.current;
    const visible = curr.filter((s) => !s.minimized);
    if (visible.length <= 1) return;
    pushSheetsHistory(curr, activeSheetIdRef.current);
    const nextSheets = curr.filter((s) => s.id !== sheetId);
    setSheets(nextSheets);
    if (activeSheetIdRef.current === sheetId) {
      const nextVis = nextSheets.find((s) => !s.minimized) || nextSheets[0];
      if (nextVis) setActiveSheetId(nextVis.id);
    }
  };

  const computePreviewAnchor = (explicitSheetId?: string) => {
    const targetId = resolveTargetSheetId(explicitSheetId);
    const sheet = sheetsRef.current.find((s) => s.id === targetId);
    const ta = sheetTextareaRefs.current[targetId] || null;
    const text = sheet?.lyricsText || '';
    const lastSel = sheet?.lastSelection || lastPreviewSelection;
    let selStart = ta && Number.isFinite(ta.selectionStart) ? ta.selectionStart : lastSel.selStart;
    let selEnd = ta && Number.isFinite(ta.selectionEnd) ? ta.selectionEnd : lastSel.selEnd;
    selStart = Math.max(0, Math.min(text.length, Number(selStart) || 0));
    selEnd = Math.max(selStart, Math.min(text.length, Number(selEnd) || selStart));
    if (selStart === 0 && selEnd === 0 && lastSel.selEnd > 0) {
      selStart = Math.min(text.length, lastSel.selStart);
      selEnd = Math.min(text.length, lastSel.selEnd);
    }
    const nextNl = text.indexOf('\n', selEnd);
    const insertPos = nextNl === -1 ? text.length : nextNl;
    const lineStart = text.lastIndexOf('\n', Math.max(0, selEnd - 1)) + 1;
    const cursorLine = text.slice(lineStart, insertPos).trim();
    const priorContext = text.slice(0, insertPos).trim();
    const lineNumber = text.slice(0, insertPos).split(/\r?\n/).length;
    return {
      sheetId: targetId,
      selStart,
      selEnd,
      insertPos,
      cursorLine,
      priorContext,
      lineNumber,
      selectedText: text.slice(selStart, selEnd).trim(),
    };
  };

  const resizeCustomBtnInstrTextarea = (node: HTMLTextAreaElement | null) => {
    if (!node) return;
    node.style.height = 'auto';
    node.style.height = `${Math.max(54, node.scrollHeight)}px`;
  };

  const closePreviewCowriterPopup = () => {
    setCowriterDropdownOpen(false);
    setEditingButtonTarget(null);
    setCustomBtnError(null);
  };

  const togglePreviewCowriterCreatePopup = () => {
    setAiBtnHoldMenu(null);
    if (!cowriterDropdownOpen || editingButtonTarget) {
      if (editingButtonTarget) {
        setEditingButtonTarget(null);
        setCustomBtnLabelDraft('');
        setCustomBtnInstrDraft('');
        if (customBtnInstrRef.current) {
          customBtnInstrRef.current.style.height = '';
        }
      }
      setCustomBtnError(null);
      setCowriterDropdownOpen(true);
    } else {
      closePreviewCowriterPopup();
    }
  };

  const openPreviewButtonEditor = (target: {
    kind: 'default' | 'custom';
    id: string;
    label: string;
    instruction: string;
  }) => {
    setAiBtnHoldMenu(null);
    setEditingButtonTarget({ kind: target.kind, id: target.id });
    setCustomBtnLabelDraft(target.label || '');
    setCustomBtnInstrDraft(target.instruction || '');
    setCustomBtnError(null);
    setCowriterDropdownOpen(true);
    requestAnimationFrame(() => resizeCustomBtnInstrTextarea(customBtnInstrRef.current));
  };

  const openPreviewCustomButtonEditor = (cb: PreviewCustomButton) => {
    openPreviewButtonEditor({
      kind: 'custom',
      id: cb.id,
      label: cb.label || '',
      instruction: cb.instruction || '',
    });
  };

  const cancelAiBtnHoldTimer = () => {
    if (aiBtnHoldTimerRef.current !== null) {
      window.clearTimeout(aiBtnHoldTimerRef.current);
      aiBtnHoldTimerRef.current = null;
    }
    aiBtnHoldOriginRef.current = null;
    if (aiBtnHoldSuppressRef.current && aiBtnHoldSuppressRef.current.releasedAt === 0) {
      aiBtnHoldSuppressRef.current.releasedAt = Date.now();
    }
  };

  const startAiBtnHold = (
    e: React.MouseEvent<HTMLButtonElement>,
    kind: 'default' | 'custom',
    id: string
  ) => {
    if (e.button !== 0) return;
    cancelAiBtnHoldTimer();
    const btnKey = `${kind}:${id}`;
    aiBtnHoldSuppressRef.current = null;
    aiBtnHoldOriginRef.current = { x: e.clientX, y: e.clientY };
    const rect = e.currentTarget.getBoundingClientRect();
    const vw = typeof window !== 'undefined' ? window.innerWidth || 1280 : 1280;
    const menuLeft = Math.max(8, Math.min(vw - 230, rect.left));
    const menuTop = Math.max(46, rect.top - 6);
    aiBtnHoldTimerRef.current = window.setTimeout(() => {
      aiBtnHoldTimerRef.current = null;
      aiBtnHoldOriginRef.current = null;
      aiBtnHoldSuppressRef.current = { key: btnKey, releasedAt: 0 };
      setAiBtnHoldMenu({
        kind,
        id,
        left: menuLeft,
        top: menuTop,
      });
    }, 420);
  };

  const moveAiBtnHold = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (!aiBtnHoldOriginRef.current || aiBtnHoldTimerRef.current === null) return;
    const dx = e.clientX - aiBtnHoldOriginRef.current.x;
    const dy = e.clientY - aiBtnHoldOriginRef.current.y;
    if (Math.hypot(dx, dy) > 8) {
      cancelAiBtnHoldTimer();
    }
  };

  const handleResetHeldAiButton = (kind: 'default' | 'custom', id: string) => {
    pushLyricsHistory();
    if (kind === 'default') {
      setDefaultAiButtons((prev) =>
        prev.map((item) => {
          if (item.id !== id) return item;
          const snapshot: AiButtonHistorySnapshot = {
            label: item.label,
            instruction: item.instruction,
            edited: item.edited,
          };
          return {
            ...item,
            label: item.defaultLabel,
            instruction: item.defaultInstruction,
            edited: false,
            history: [...item.history, snapshot].slice(-40),
          };
        })
      );
    } else {
      setCustomButtons((prev) =>
        prev.map((item) => {
          if (item.id !== id) return item;
          const snapshot: AiButtonHistorySnapshot = {
            label: item.label,
            instruction: item.instruction,
            edited: Boolean(item.edited),
          };
          const resetLabel =
            typeof item.initialLabel === 'string' && item.initialLabel.trim()
              ? item.initialLabel
              : item.label;
          const resetInstr =
            typeof item.initialInstruction === 'string' ? item.initialInstruction : item.instruction;
          return {
            ...item,
            label: resetLabel,
            instruction: resetInstr,
            edited: false,
            history: [...(item.history || []), snapshot].slice(-40),
          };
        })
      );
    }
    setAiBtnHoldMenu(null);
  };

  const handleDeleteHeldAiButton = (kind: 'default' | 'custom', id: string) => {
    pushLyricsHistory();
    if (kind === 'default') {
      setDefaultAiButtons((prev) =>
        prev.map((item) => (item.id === id ? { ...item, deleted: true } : item))
      );
    } else {
      setCustomButtons((prev) => prev.filter((item) => item.id !== id));
    }
    if (editingButtonTarget && editingButtonTarget.kind === kind && editingButtonTarget.id === id) {
      closePreviewCowriterPopup();
    }
    setAiBtnHoldMenu(null);
  };

  const handleUndoHeldAiButton = (kind: 'default' | 'custom', id: string) => {
    const canUndoTarget =
      kind === 'default'
        ? Boolean(defaultAiButtons.find((item) => item.id === id && item.history.length > 0))
        : Boolean(customButtons.find((item) => item.id === id && (item.history || []).length > 0));
    if (canUndoTarget) pushLyricsHistory();
    if (kind === 'default') {
      setDefaultAiButtons((prev) =>
        prev.map((item) => {
          if (item.id !== id || !item.history.length) return item;
          const prevSnap = item.history[item.history.length - 1];
          return {
            ...item,
            label: prevSnap.label,
            instruction: prevSnap.instruction,
            edited: prevSnap.edited,
            history: item.history.slice(0, -1),
          };
        })
      );
    } else {
      setCustomButtons((prev) =>
        prev.map((item) => {
          const hist = item.history || [];
          if (item.id !== id || !hist.length) return item;
          const prevSnap = hist[hist.length - 1];
          return {
            ...item,
            label: prevSnap.label,
            instruction: prevSnap.instruction,
            edited: prevSnap.edited,
            history: hist.slice(0, -1),
          };
        })
      );
    }
    setAiBtnHoldMenu(null);
  };

  const handleAddPreviewCustomButton = () => {
    const label = customBtnLabelDraft.trim().slice(0, 64);
    const instruction = customBtnInstrDraft.trim();
    if (!label) {
      setCustomBtnError('Please enter a Title first.');
      return;
    }
    setCustomBtnError(null);
    pushLyricsHistory();
    if (editingButtonTarget?.kind === 'default') {
      const targetId = editingButtonTarget.id;
      setDefaultAiButtons((prev) =>
        prev.map((item) => {
          if (item.id !== targetId) return item;
          const snapshot: AiButtonHistorySnapshot = {
            label: item.label,
            instruction: item.instruction,
            edited: item.edited,
          };
          return {
            ...item,
            label,
            instruction,
            edited: true,
            history: [...item.history, snapshot].slice(-40),
          };
        })
      );
    } else if (editingButtonTarget?.kind === 'custom') {
      const targetId = editingButtonTarget.id;
      setCustomButtons((prev) =>
        prev.map((item) => {
          if (item.id !== targetId) return item;
          const snapshot: AiButtonHistorySnapshot = {
            label: item.label,
            instruction: item.instruction,
            edited: Boolean(item.edited),
          };
          return {
            ...item,
            label,
            instruction,
            initialLabel:
              typeof item.initialLabel === 'string' && item.initialLabel.trim()
                ? item.initialLabel
                : item.label,
            initialInstruction:
              typeof item.initialInstruction === 'string' ? item.initialInstruction : item.instruction,
            edited: true,
            history: [...(item.history || []), snapshot].slice(-40),
          };
        })
      );
    } else {
      const created: PreviewCustomButton = {
        id: `cbtn_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        label,
        instruction,
        initialLabel: label,
        initialInstruction: instruction,
        edited: false,
        history: [],
      };
      setCustomButtons((prev) => [...prev, created]);
    }
    setEditingButtonTarget(null);
    setCustomBtnLabelDraft('');
    setCustomBtnInstrDraft('');
    if (customBtnInstrRef.current) {
      customBtnInstrRef.current.style.height = '';
    }
    setCowriterDropdownOpen(false);
  };

  const ensureLyricistMediaUrl = useCallback(async (mediaKey?: string, fallbackDataUrl?: string) => {
    if (!mediaKey) return fallbackDataUrl || '';
    if (lyricistMediaPreviewUrls[mediaKey]) return lyricistMediaPreviewUrls[mediaKey];
    const blob = await getLyricistMediaBlob(mediaKey);
    if (blob) {
      const url = URL.createObjectURL(blob);
      setLyricistMediaPreviewUrls((prev) => (prev[mediaKey] ? prev : { ...prev, [mediaKey]: url }));
      return url;
    }
    return fallbackDataUrl || '';
  }, [lyricistMediaPreviewUrls]);

  useEffect(() => {
    let cancelled = false;
    const keysToLoad: Array<{ key: string; fallback?: string }> = [];
    for (const l of lyricists) {
      if (l.profilePicture?.mediaKey && !lyricistMediaPreviewUrls[l.profilePicture.mediaKey]) {
        keysToLoad.push({ key: l.profilePicture.mediaKey, fallback: l.profilePicture.dataUrl });
      }
    }
    if (draftLyricistAvatar?.mediaKey && !lyricistMediaPreviewUrls[draftLyricistAvatar.mediaKey]) {
      keysToLoad.push({ key: draftLyricistAvatar.mediaKey, fallback: draftLyricistAvatar.dataUrl });
    }
    for (const im of draftLyricistImageFiles) {
      if (im.mediaKey && !lyricistMediaPreviewUrls[im.mediaKey]) {
        keysToLoad.push({ key: im.mediaKey, fallback: im.dataUrl });
      }
    }
    for (const v of draftLyricistVideoFiles) {
      if (v.mediaKey && !lyricistMediaPreviewUrls[v.mediaKey]) {
        keysToLoad.push({ key: v.mediaKey, fallback: v.dataUrl });
      }
    }
    for (const a of draftLyricistAudioFiles) {
      if (a.mediaKey && !lyricistMediaPreviewUrls[a.mediaKey]) {
        keysToLoad.push({ key: a.mediaKey, fallback: a.dataUrl });
      }
    }
    if (keysToLoad.length === 0) return;
    (async () => {
      const updates: Record<string, string> = {};
      for (const item of keysToLoad) {
        if (cancelled) return;
        const blob = await getLyricistMediaBlob(item.key);
        if (blob) {
          updates[item.key] = URL.createObjectURL(blob);
        }
      }
      if (!cancelled && Object.keys(updates).length > 0) {
        setLyricistMediaPreviewUrls((prev) => ({ ...prev, ...updates }));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    lyricists,
    draftLyricistAvatar,
    draftLyricistAudioFiles,
    draftLyricistImageFiles,
    draftLyricistVideoFiles,
    lyricistMediaPreviewUrls,
  ]);

  const getLyricistAvatarDisplayUrl = (avatar?: LyricistProfileAvatar | null): string => {
    if (!avatar) return '';
    if (avatar.mediaKey && lyricistMediaPreviewUrls[avatar.mediaKey]) {
      return lyricistMediaPreviewUrls[avatar.mediaKey];
    }
    return avatar.dataUrl || '';
  };

  const getLyricistAvatarTransform = (avatar?: LyricistProfileAvatar | null): string | undefined => {
    const c = normalizeLyricistAvatarCrop(avatar?.crop);
    if (c.zoom <= 1.001) return undefined;
    return `translate(${(c.panX * 100).toFixed(4)}%, ${
      Math.abs(c.panY) < 0.00005 ? '0%' : `${(c.panY * 100).toFixed(4)}%`
    }) scale(${c.zoom})`;
  };

  const activeAvatarObj = avatarViewerTarget ? avatarViewerTarget.avatar : draftLyricistAvatar;
  avatarViewerOpenRef.current = Boolean(avatarViewerTarget);
  avatarViewerHasImageRef.current = Boolean(avatarViewerTarget && getLyricistAvatarDisplayUrl(avatarViewerTarget.avatar));
  avatarCropRef.current = normalizeLyricistAvatarCrop(activeAvatarObj?.crop);
  avatarTargetRef.current = avatarViewerTarget
    ? { lyricistId: avatarViewerTarget.lyricistId, isDraft: avatarViewerTarget.isDraft }
    : { lyricistId: editingLyricistId, isDraft: true };

  const applyAvatarCrop = (nextCrop: LyricistAvatarCrop) => {
    const clamped = normalizeLyricistAvatarCrop(nextCrop);
    avatarCropRef.current = clamped;
    const tgt = avatarTargetRef.current;
    if (tgt.isDraft) {
      setDraftLyricistAvatar((prev) => (prev ? { ...prev, crop: clamped } : prev));
      if (editingLyricistId) {
        setLyricists((prev) =>
          prev.map((l) =>
            l.id === editingLyricistId && l.profilePicture
              ? { ...l, profilePicture: { ...l.profilePicture, crop: clamped } }
              : l
          )
        );
      }
    } else if (tgt.lyricistId) {
      setLyricists((prev) =>
        prev.map((l) =>
          l.id === tgt.lyricistId && l.profilePicture
            ? { ...l, profilePicture: { ...l.profilePicture, crop: clamped } }
            : l
        )
      );
      if (editingLyricistId === tgt.lyricistId) {
        setDraftLyricistAvatar((prev) => (prev ? { ...prev, crop: clamped } : prev));
      }
    }
    setAvatarViewerTarget((prev) =>
      prev && prev.avatar ? { ...prev, avatar: { ...prev.avatar, crop: clamped } } : prev
    );
  };
  const applyAvatarCropRef = useRef(applyAvatarCrop);
  applyAvatarCropRef.current = applyAvatarCrop;

  const applyAvatarWheelZoom = (deltaY: number) => {
    if (!Number.isFinite(deltaY) || deltaY === 0) return;
    if (!activeAvatarObj) return;
    const cur = avatarCropRef.current;
    const step = Math.min(0.35, Math.max(0.08, Math.abs(deltaY) * 0.0015));
    const candidateZoom = deltaY < 0 ? cur.zoom * (1 + step) : cur.zoom / (1 + step);
    const nextZoom = deltaY > 0 && candidateZoom <= 1.03 ? 1 : candidateZoom;
    const clamped = normalizeLyricistAvatarCrop({ zoom: nextZoom, panX: cur.panX, panY: cur.panY });
    if (clamped.zoom === cur.zoom && clamped.panX === cur.panX && clamped.panY === cur.panY) return;
    applyAvatarCrop(clamped);
  };
  const applyAvatarWheelZoomRef = useRef(applyAvatarWheelZoom);
  applyAvatarWheelZoomRef.current = applyAvatarWheelZoom;

  const openPreviewLyricistModal = (view: 'list' | 'form' = 'list', item: PreviewLyricist | null = null) => {
    setLyricistFormError(null);
    setBrowseError(null);
    setNewLyricsError(null);
    setPersonalityHelpOpen(false);
    setAvatarViewerTarget(null);
    setLyricsAddChoiceOpen(false);
    if (view === 'form') {
      setEditingLyricistId(item ? item.id : null);
      setLyricistNameDraft(item?.name ?? '');
      setLyricistPersonalityDraft(item?.personality || item?.styleNotes || '');
      setEditingAudioRefId(null);
      setEditingLibraryRefId(null);
      setNewLyricsReturnView('form');
      setDraftLyricistRefs(item ? [...item.referenceLyrics] : []);
      setDraftLyricistAvatar(item?.profilePicture ? { ...item.profilePicture } : null);
      setDraftLyricistAudioFiles(item?.audioFiles ? item.audioFiles.map((a) => ({ ...a })) : []);
      setDraftLyricistImageFiles(item?.imageFiles ? item.imageFiles.map((im) => ({ ...im })) : []);
      setDraftLyricistVideoFiles(item?.videoFiles ? item.videoFiles.map((v) => ({ ...v })) : []);
      setBrowseCandidates([]);
      setEditingDraftRefIdx(null);
      setLyricistModalView('form');
    } else {
      setEditingLyricistId(null);
      setEditingAudioRefId(null);
      setEditingLibraryRefId(null);
      setEditingDraftRefIdx(null);
      setNewLyricsReturnView('form');
      setLyricistModalView('list');
    }
    setLyricistModalOpen(true);
  };

  const closePreviewLyricistModal = () => {
    if (lyricistModalView === 'new_lyrics' && editingAudioRefId && !newRefTextDraft.trim()) {
      if (editingAudioRefId === '__MAIN_INSTRUMENTAL__') {
        if (mainInstNotes.trim()) {
          pushLyricsHistory();
          setMainInstNotes('');
        }
      } else {
        const targetId = editingAudioRefId;
        const hadNotes = Boolean(audioRefs.find((r) => r.id === targetId)?.lyricsText?.trim());
        if (hadNotes) pushLyricsHistory();
        setAudioRefs((prev) =>
          prev.map((r) => (r.id === targetId ? { ...r, lyricsText: '' } : r))
        );
      }
    }
    setLyricistModalOpen(false);
    setEditingAudioRefId(null);
    setEditingLibraryRefId(null);
    setEditingDraftRefIdx(null);
    setNewLyricsError(null);
  };
  closePreviewModalRef.current = closePreviewLyricistModal;

  const openPreviewBrowseView = () => {
    setBrowseError(null);
    setBrowseTab('lyrics');
    setBrowseSearch('');
    const attachedIds = new Set(draftLyricistRefs.map((r) => r.libraryId || r.id));
    const prevChecked = new Map(browseCandidates.map((c) => [c.id, c.checked]));
    const next: PreviewBrowseCandidate[] = savedLibraryRefs.map((r) => ({
      ...r,
      checked: prevChecked.get(r.id) ?? attachedIds.has(r.id),
    }));
    const currentSheetText = (activeVisibleSheet?.lyricsText || '').trim();
    if (currentSheetText) {
      next.push({
        id: 'ws_preview_current',
        title: preview.title.trim() || 'Current song lyrics',
        source: 'library',
        text: currentSheetText.slice(0, 24000),
        lineCount: countPreviewLines(currentSheetText),
        checked: Boolean(prevChecked.get('ws_preview_current')),
      });
    }
    setBrowseCandidates(next);
    setLyricistModalView('browse');
  };

  const ingestPreviewLyricistFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    setBrowseError(null);
    const rejected: string[] = [];
    const additions: PreviewBrowseCandidate[] = [];
    for (const file of files) {
      if (isPreviewImageCandidate(file)) {
        const url = URL.createObjectURL(file);
        const vibe = await analyzePreviewImageFile(file);
        let embeddedTxt = '';
        if (/\.svg$/i.test(file.name) || file.type === 'image/svg+xml') {
          try {
            const rawSvg = await file.text();
            const matches = Array.from(rawSvg.matchAll(/<(?:text|tspan)[^>]*>([\s\S]*?)<\/(?:text|tspan)>/gi));
            embeddedTxt = matches.map((m) => m[1].replace(/<[^>]+>/g, ' ').trim()).filter(Boolean).join('\n');
          } catch {}
        }
        const combined = embeddedTxt ? `${embeddedTxt}\n\n[Image Vibe: ${vibe}]` : `[Image Vibe: ${vibe}]`;
        additions.push({
          id: `limg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          title: file.name,
          fileName: file.name,
          source: 'image',
          text: combined,
          vibeSummary: vibe,
          ocrText: embeddedTxt,
          imageUrl: url,
          lineCount: countPreviewLines(combined),
          checked: true,
        });
        continue;
      }

      if (/\.(exe|dll|zip|7z|rar|tar|gz|mp3|wav|flac|ogg|m4a|mp4)$/i.test(file.name)) {
        rejected.push(`${file.name} (unsupported binary)`);
        continue;
      }

      try {
        const raw = (await file.text()).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trim();
        if (!raw) {
          rejected.push(`${file.name} (empty file)`);
          continue;
        }
        const cleanTitle =
          file.name.replace(/\.(txt|md|lrc|srt|vtt|rtf|csv|json|log|html|xml)$/i, '').trim() ||
          derivePreviewLyricsTitle(raw, 'Uploaded lyrics');
        additions.push({
          id: `libref_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          title: cleanTitle,
          fileName: file.name,
          source: 'file',
          text: raw,
          lineCount: countPreviewLines(raw),
          checked: true,
        });
      } catch {
        rejected.push(`${file.name} (unreadable)`);
      }
    }
    if (rejected.length > 0) {
      setBrowseError(`Skipped: ${rejected.join(', ')}`);
    }
    if (additions.length > 0) {
      setSavedLibraryRefs((prev) => [...additions, ...prev]);
      setBrowseCandidates((prev) => [...additions, ...prev]);
      setBrowseTab('lyrics');
    }
  };

  const handlePreviewTxtFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (files) await ingestPreviewLyricistFiles(files);
    e.target.value = '';
  };

  const handleDeletePreviewBrowseCandidate = (candId: string) => {
    setSavedLibraryRefs((prev) => prev.filter((r) => r.id !== candId));
    setBrowseCandidates((prev) => prev.filter((c) => c.id !== candId));
    setDraftLyricistRefs((prev) => prev.filter((r) => r.id !== candId && r.libraryId !== candId));
  };

  const handleConfirmPreviewBrowseApply = () => {
    const chosen = browseCandidates.filter((c) => c.checked);
    if (chosen.length === 0) {
      setBrowseError('Please select or upload at least one reference item, then click Apply.');
      return;
    }
    setDraftLyricistRefs((prev) => {
      const next = [...prev];
      for (const c of chosen) {
        const dup = next.some(
          (r) =>
            (r.libraryId && r.libraryId === c.id) ||
            r.id === c.id ||
            (r.title === c.title && r.text === c.text)
        );
        if (!dup) {
          next.push({
            id: `lref_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            libraryId: c.source !== 'library' ? c.id : undefined,
            title: c.title,
            fileName: c.fileName,
            source: c.source,
            text: c.text,
            vibeSummary: c.vibeSummary,
            ocrText: c.ocrText,
            imageUrl: c.imageUrl,
            lineCount: c.lineCount,
          });
        }
      }
      return next;
    });
    setBrowseError(null);
    setLyricistModalView('form');
  };

  const openPreviewNewLyricsView = (
    editIdx: number | null = null,
    returnView: 'form' | 'browse' = 'form',
    libraryId: string | null = null
  ) => {
    setNewLyricsError(null);
    setEditingAudioRefId(null);
    setNewLyricsReturnView(returnView);
    setEditingDraftRefIdx(editIdx);
    setEditingLibraryRefId(libraryId);
    const existing =
      libraryId !== null
        ? browseCandidates.find((c) => c.id === libraryId) || savedLibraryRefs.find((r) => r.id === libraryId) || null
        : editIdx !== null
        ? draftLyricistRefs[editIdx]
        : null;
    setNewRefTitleDraft(existing?.title ?? '');
    setNewRefTextDraft(existing?.text ?? '');
    setLyricsAddChoiceOpen(false);
    setLyricistModalView('new_lyrics');
  };

  const openPreviewMainInstNotesModal = () => {
    setNewLyricsError(null);
    setEditingLyricistId(null);
    setEditingDraftRefIdx(null);
    setEditingLibraryRefId(null);
    setEditingAudioRefId('__MAIN_INSTRUMENTAL__');
    setNewLyricsReturnView('close_audio_ref');
    setNewRefTextDraft(mainInstNotes);
    setLyricistModalView('new_lyrics');
    setLyricistModalOpen(true);
  };

  const openPreviewAudioRefLyricsModal = (ref: PreviewAudioRef) => {
    setNewLyricsError(null);
    setEditingLyricistId(null);
    setEditingDraftRefIdx(null);
    setEditingLibraryRefId(null);
    setEditingAudioRefId(ref.id);
    setNewLyricsReturnView('close_audio_ref');
    setNewRefTextDraft(ref.lyricsText ?? '');
    setLyricistModalView('new_lyrics');
    setLyricistModalOpen(true);
  };

  const handleConfirmPreviewNewLyricsOk = () => {
    const rawDraft = newRefTextDraft;
    const cleanTxt = rawDraft.trim();
    if (editingAudioRefId === '__MAIN_INSTRUMENTAL__') {
      const hadExisting = Boolean(mainInstNotes.trim());
      if (!cleanTxt && !hadExisting) {
        setNewLyricsError('Please write or paste reference lyrics before clicking OK.');
        return;
      }
      const nextNotes = cleanTxt ? rawDraft.slice(0, 24000) : '';
      if (nextNotes !== mainInstNotes) pushLyricsHistory();
      setMainInstNotes(nextNotes);
      closePreviewLyricistModal();
      return;
    }
    if (editingAudioRefId) {
      const targetRef = audioRefs.find((r) => r.id === editingAudioRefId) || null;
      const hadExistingText = Boolean(targetRef?.lyricsText?.trim());
      if (!cleanTxt && !hadExistingText) {
        setNewLyricsError('Please write or paste reference lyrics before clicking OK.');
        return;
      }
      const exactTxt = cleanTxt ? rawDraft.slice(0, 24000) : '';
      if (exactTxt !== (targetRef?.lyricsText || '')) pushLyricsHistory();
      setAudioRefs((prev) =>
        prev.map((r) => (r.id === editingAudioRefId ? { ...r, lyricsText: exactTxt } : r))
      );
      closePreviewLyricistModal();
      return;
    }

    const typedTitle = newRefTitleDraft.trim();
    if (!cleanTxt) {
      setNewLyricsError('Please write or paste reference lyrics before clicking OK.');
      return;
    }
    const autoTitle = typedTitle || derivePreviewLyricsTitle(cleanTxt, 'Untitled lyrics');

    if (editingLibraryRefId) {
      const existingLib =
        browseCandidates.find((c) => c.id === editingLibraryRefId) ||
        savedLibraryRefs.find((r) => r.id === editingLibraryRefId);
      const nextTitle =
        typedTitle ||
        (existingLib?.title ? existingLib.title : '') ||
        (existingLib?.fileName ? existingLib.fileName.replace(/\.[^.]+$/, '') : '') ||
        autoTitle;
      const lc = countPreviewLines(cleanTxt);
      setSavedLibraryRefs((prev) =>
        prev.map((r) => (r.id === editingLibraryRefId ? { ...r, title: nextTitle, text: cleanTxt, lineCount: lc } : r))
      );
      setBrowseCandidates((prev) =>
        prev.map((c) => (c.id === editingLibraryRefId ? { ...c, title: nextTitle, text: cleanTxt, lineCount: lc } : c))
      );
      setDraftLyricistRefs((prev) =>
        prev.map((r) =>
          r.libraryId === editingLibraryRefId || r.id === editingLibraryRefId
            ? { ...r, title: nextTitle, text: cleanTxt, lineCount: lc }
            : r
        )
      );
      setEditingLibraryRefId(null);
      setEditingDraftRefIdx(null);
      setNewLyricsError(null);
      setLyricistModalView(newLyricsReturnView === 'browse' ? 'browse' : 'form');
      return;
    }

    if (editingDraftRefIdx !== null && draftLyricistRefs[editingDraftRefIdx]) {
      const existingDraft = draftLyricistRefs[editingDraftRefIdx];
      const nextTitle =
        typedTitle ||
        (existingDraft.title ? existingDraft.title : '') ||
        (existingDraft.fileName ? existingDraft.fileName.replace(/\.[^.]+$/, '') : '') ||
        autoTitle;
      const lc = countPreviewLines(cleanTxt);
      setDraftLyricistRefs((prev) =>
        prev.map((r, idx) => (idx === editingDraftRefIdx ? { ...r, title: nextTitle, text: cleanTxt, lineCount: lc } : r))
      );
      if (existingDraft.libraryId) {
        setSavedLibraryRefs((prev) =>
          prev.map((r) =>
            r.id === existingDraft.libraryId ? { ...r, title: nextTitle, text: cleanTxt, lineCount: lc } : r
          )
        );
      }
      setEditingDraftRefIdx(null);
      setNewLyricsError(null);
      setLyricistModalView('form');
      return;
    }

    const newLibItem: PreviewBrowseCandidate = {
      id: `libref_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      title: autoTitle,
      source: 'manual',
      text: cleanTxt,
      lineCount: countPreviewLines(cleanTxt),
      checked: true,
    };
    setSavedLibraryRefs((prev) => [newLibItem, ...prev]);

    if (newLyricsReturnView === 'browse') {
      setBrowseCandidates((prev) => [newLibItem, ...prev]);
      setBrowseTab('lyrics');
      setNewLyricsError(null);
      setLyricistModalView('browse');
    } else {
      setDraftLyricistRefs((prev) => [
        ...prev,
        {
          id: `lref_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          libraryId: newLibItem.id,
          title: newLibItem.title,
          source: 'manual',
          text: newLibItem.text,
          lineCount: newLibItem.lineCount,
        },
      ]);
      setNewLyricsError(null);
      setLyricistModalView('form');
    }
  };

  const handleLyricistAvatarUpload = async (file: File | null, targetLyricistId: string | null, isDraft: boolean) => {
    if (!file) return;
    if (!isAnyImageFile(file)) {
      setLyricistFormError('Please select a valid image file for the profile picture.');
      return;
    }
    const mediaKey = `${targetLyricistId || 'draft'}::avatar::${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    await saveLyricistMediaBlob(mediaKey, file);
    const previewUrl = URL.createObjectURL(file);
    setLyricistMediaPreviewUrls((prev) => ({ ...prev, [mediaKey]: previewUrl }));
    const vibe = await analyzePreviewImageFile(file).catch(() => '');
    let thumbDataUrl: string | undefined;
    try {
      if (file.size <= 160_000) {
        thumbDataUrl = await blobToDataUrl(file);
      }
    } catch {}
    const nextAvatar: LyricistProfileAvatar = {
      fileName: file.name,
      mimeType: file.type || 'image/jpeg',
      sizeBytes: file.size,
      mediaKey,
      dataUrl: thumbDataUrl,
      vibeSummary: vibe || undefined,
      updatedAt: new Date().toISOString(),
      crop: { zoom: 1, panX: 0, panY: 0 },
    };
    if (isDraft) {
      setDraftLyricistAvatar(nextAvatar);
      if (editingLyricistId) {
        setLyricists((prev) =>
          prev.map((l) => (l.id === editingLyricistId ? { ...l, profilePicture: nextAvatar } : l))
        );
      }
    } else if (targetLyricistId) {
      pushLyricsHistory();
      setLyricists((prev) =>
        prev.map((l) => (l.id === targetLyricistId ? { ...l, profilePicture: nextAvatar } : l))
      );
      if (editingLyricistId === targetLyricistId) {
        setDraftLyricistAvatar(nextAvatar);
      }
    }
    setAvatarViewerTarget((prev) => (prev ? { ...prev, avatar: nextAvatar } : null));
    if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  };

  const handleRemoveLyricistAvatar = async (targetLyricistId: string | null, isDraft: boolean) => {
    const existing = isDraft
      ? draftLyricistAvatar
      : lyricists.find((l) => l.id === targetLyricistId)?.profilePicture || null;
    if (existing?.mediaKey) {
      await deleteLyricistMediaBlob(existing.mediaKey);
    }
    if (isDraft) {
      setDraftLyricistAvatar(null);
      if (editingLyricistId) {
        setLyricists((prev) =>
          prev.map((l) => (l.id === editingLyricistId ? { ...l, profilePicture: null } : l))
        );
      }
    } else if (targetLyricistId) {
      pushLyricsHistory();
      setLyricists((prev) =>
        prev.map((l) => (l.id === targetLyricistId ? { ...l, profilePicture: null } : l))
      );
      if (editingLyricistId === targetLyricistId) {
        setDraftLyricistAvatar(null);
      }
    }
    setAvatarViewerTarget((prev) => (prev ? { ...prev, avatar: null } : null));
  };

  const ingestLyricistAudioFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList || []).filter((f) => isAnyAudioFile(f) || (f.type || '').startsWith('audio/'));
    if (!files.length) {
      setBrowseError('No valid audio files selected.');
      return;
    }
    setBrowseError(null);
    const created: LyricistAudioItem[] = [];
    for (const file of files) {
      const id = `laud_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const mediaKey = `${editingLyricistId || 'draft'}::audio::${id}`;
      await saveLyricistMediaBlob(mediaKey, file);
      const url = URL.createObjectURL(file);
      setLyricistMediaPreviewUrls((prev) => ({ ...prev, [mediaKey]: url }));
      const durationSec = await probeAudioDurationSec(file).catch(() => null);
      const meta = parseAudioFilenameMetadata(file.name);
      const item: LyricistAudioItem = {
        id,
        title: meta.title || file.name.replace(/\.[^.]+$/, ''),
        fileName: file.name,
        mimeType: file.type || 'audio/mpeg',
        sizeBytes: file.size,
        durationSec,
        bpmHint: null,
        keyHint: '',
        vibeSummary: meta.mainProducer ? `Prod. ${meta.mainProducer}` : '',
        transcript: '',
        notes: '',
        createdAt: new Date().toISOString(),
        mediaKey,
        transcribing: true,
      };
      created.push(item);
      // Async real transcription (offline/API model-agnostic)
      void transcribeAudioBlob(file, {
        sessionVocab: buildSessionVocabularyPrompt({
          songTitle: lyricistNameDraft || preview.title || '',
          lyricistNames: lyricistNameDraft ? [lyricistNameDraft] : lyricists.map((l) => l.name),
        }),
      })
        .then((res) => {
          const text = String(res?.text || '').trim();
          setDraftLyricistAudioFiles((prev) =>
            prev.map((a) => (a.id === id ? { ...a, transcript: text || a.transcript, transcribing: false } : a))
          );
        })
        .catch(() => {
          setDraftLyricistAudioFiles((prev) =>
            prev.map((a) => (a.id === id ? { ...a, transcribing: false } : a))
          );
        });
    }
    setDraftLyricistAudioFiles((prev) => [...created, ...prev]);
  };

  const ingestLyricistImageFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList || []).filter((f) => isAnyImageFile(f));
    if (!files.length) {
      setBrowseError('No valid image files selected.');
      return;
    }
    setBrowseError(null);
    const created: LyricistImageItem[] = [];
    for (const file of files) {
      const id = `limg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const mediaKey = `${editingLyricistId || 'draft'}::image::${id}`;
      await saveLyricistMediaBlob(mediaKey, file);
      const url = URL.createObjectURL(file);
      setLyricistMediaPreviewUrls((prev) => ({ ...prev, [mediaKey]: url }));
      const vibe = await analyzePreviewImageFile(file).catch(() => '');
      let width: number | null = null;
      let height: number | null = null;
      try {
        const dims = await new Promise<{ w: number; h: number } | null>((resolve) => {
          const im = new Image();
          im.onload = () => resolve({ w: im.naturalWidth || 0, h: im.naturalHeight || 0 });
          im.onerror = () => resolve(null);
          im.src = url;
        });
        if (dims && dims.w > 0 && dims.h > 0) {
          width = dims.w;
          height = dims.h;
        }
      } catch {}
      created.push({
        id,
        title: file.name,
        fileName: file.name,
        mimeType: file.type || 'image/png',
        sizeBytes: file.size,
        width,
        height,
        note: '',
        vibeSummary: vibe || '',
        createdAt: new Date().toISOString(),
        mediaKey,
      });
    }
    setDraftLyricistImageFiles((prev) => [...created, ...prev]);
  };

  const ingestLyricistVideoFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList || []).filter((f) => isAnyVideoFile(f));
    if (!files.length) {
      setBrowseError('No valid video files selected.');
      return;
    }
    setBrowseError(null);
    const created: LyricistVideoItem[] = [];
    for (const file of files) {
      const id = `lvid_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const mediaKey = `${editingLyricistId || 'draft'}::video::${id}`;
      await saveLyricistMediaBlob(mediaKey, file);
      const url = URL.createObjectURL(file);
      setLyricistMediaPreviewUrls((prev) => ({ ...prev, [mediaKey]: url }));
      const meta = await probeVideoMetadata(file).catch(() => ({
        durationSec: null,
        width: null,
        height: null,
        hasAudio: true,
      }));
      created.push({
        id,
        title: file.name.replace(/\.[^.]+$/, ''),
        fileName: file.name,
        mimeType: file.type || 'video/mp4',
        sizeBytes: file.size,
        durationSec: meta.durationSec,
        hasAudio: meta.hasAudio,
        transcript: '',
        note: '',
        vibeSummary: meta.width && meta.height ? `${meta.width}x${meta.height}` : '',
        createdAt: new Date().toISOString(),
        mediaKey,
        transcribing: Boolean(meta.hasAudio && file.size <= 25 * 1024 * 1024),
      });
      if (meta.hasAudio && file.size <= 25 * 1024 * 1024) {
        void transcribeAudioBlob(file, {
          sessionVocab: buildSessionVocabularyPrompt({
            songTitle: lyricistNameDraft || preview.title || '',
            lyricistNames: lyricistNameDraft ? [lyricistNameDraft] : lyricists.map((l) => l.name),
          }),
        })
          .then((res) => {
            const text = String(res?.text || '').trim();
            setDraftLyricistVideoFiles((prev) =>
              prev.map((v) => (v.id === id ? { ...v, transcript: text || v.transcript, transcribing: false } : v))
            );
          })
          .catch(() => {
            setDraftLyricistVideoFiles((prev) =>
              prev.map((v) => (v.id === id ? { ...v, transcribing: false } : v))
            );
          });
      }
    }
    setDraftLyricistVideoFiles((prev) => [...created, ...prev]);
  };

  const handleSavePreviewLyricist = () => {
    const name = lyricistNameDraft.trim().slice(0, 120);
    const personality = lyricistPersonalityDraft.trim();
    const refs = draftLyricistRefs;
    const audioFiles = draftLyricistAudioFiles;
    const imageFiles = draftLyricistImageFiles;
    const videoFiles = draftLyricistVideoFiles;
    const profilePicture = draftLyricistAvatar;
    const samples = refs.map((r) => r.text).join('\n\n').trim();
    if (!name) {
      setLyricistFormError('Please enter a Name for your Lyricist.');
      return;
    }
    if (
      !personality &&
      refs.length === 0 &&
      audioFiles.length === 0 &&
      imageFiles.length === 0 &&
      videoFiles.length === 0 &&
      !profilePicture
    ) {
      setLyricistFormError('Please add a Personality, Profile Picture, Lyrics, Audio, Image, or Video.');
      return;
    }
    setLyricistFormError(null);
    pushLyricsHistory();
    const voiceProfile = analyzePreviewLyricistSamples(samples, personality, refs);
    if (editingLyricistId) {
      setLyricists((prev) =>
        prev.map((l) =>
          l.id === editingLyricistId
            ? {
                ...l,
                name,
                personality,
                styleNotes: personality,
                referenceLyrics: refs,
                sampleLyrics: samples,
                voiceProfile,
                profilePicture,
                audioFiles,
                imageFiles,
                videoFiles,
              }
            : l
        )
      );
    } else {
      const created: PreviewLyricist = {
        id: `lyr_${Date.now()}`,
        name,
        personality,
        styleNotes: personality,
        referenceLyrics: refs,
        sampleLyrics: samples,
        voiceProfile,
        profilePicture,
        audioFiles,
        imageFiles,
        videoFiles,
      };
      setLyricists((prev) => [created, ...prev]);
      setActiveLyricistIds((prev) => (prev.includes(created.id) ? prev : [created.id, ...prev]));
    }
    setEditingLyricistId(null);
    setLyricistModalView('list');
  };

  const handleExportPreviewLyricist = async (lyr: PreviewLyricist) => {
    const cleanName = sanitizeExportFilename(lyr.name || 'Lyricist', 'Lyricist');
    const bundle = await buildLyricistExportBundle([lyr], {
      songTitle: preview.title.trim() || '',
      effectiveBpm: (manualBpmDraft.trim() || preview.manualBpm.trim() || (detectedBpm ? String(detectedBpm) : '')).trim(),
      effectiveKey: (manualKeyDraft.trim() || preview.manualKey.trim() || detectedKey.trim()).trim(),
      mainInstTitle: mainInstMeta?.title || '',
      mainInstProducer: mainInstMeta?.mainProducer || '',
      mainInstVibe: detectedInstVibe || '',
    });
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${cleanName}.lyricist.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const openImportLyricistPicker = async () => {
    setLyricistImportStatus(null);
    setImportSessionCandidates([]);
    setImportSessionLoading(true);
    setLyricistModalView('import');
    try {
      const recent = listRecentCloudSessions();
      const found: Array<{
        key: string;
        sessionId: string;
        sessionName: string;
        updatedAt: string;
        lyricist: Record<string, unknown>;
        checked: boolean;
      }> = [];
      for (const s of recent) {
        if (s.sessionId === activeSessionRecord.sessionId) continue;
        const rec = await peekCloudSessionRecordById(s.sessionId);
        const rawList = Array.isArray(rec?.aiData?.lyricists) ? rec!.aiData!.lyricists : [];
        rawList.forEach((lyrRaw, idx) => {
          if (lyrRaw && typeof lyrRaw === 'object' && String((lyrRaw as any).name || '').trim()) {
            found.push({
              key: `${s.sessionId}::${String((lyrRaw as any).id || idx)}`,
              sessionId: s.sessionId,
              sessionName: s.sessionName || 'Saved Session',
              updatedAt: s.updatedAt || '',
              lyricist: lyrRaw as Record<string, unknown>,
              checked: false,
            });
          }
        });
      }
      setImportSessionCandidates(found);
    } catch {
      setImportSessionCandidates([]);
    } finally {
      setImportSessionLoading(false);
    }
  };

  const handleImportSelectedSessionLyricists = async () => {
    const selected = importSessionCandidates.filter((c) => c.checked);
    if (!selected.length) return;
    setLyricistImportStatus(null);
    const imported: PreviewLyricist[] = [];
    for (const cand of selected) {
      const hydrated = await hydrateImportedLyricist(cand.lyricist, {
        newIdPrefix: 'sessimp',
        cloneMediaKeys: true,
      });
      if (!hydrated) continue;
      const refs = (hydrated.referenceLyrics || []).map((r, i) => ({
        id: r.id || `lref_${Date.now()}_${i}`,
        title: r.title || `Reference ${i + 1}`,
        fileName: r.fileName,
        source: (r.source === 'file' || r.source === 'manual' || r.source === 'image' || r.source === 'library'
          ? r.source
          : 'manual') as PreviewLyricistRefItem['source'],
        text: r.text || '',
        vibeSummary: r.vibeSummary,
        ocrText: r.ocrText,
        imageUrl: r.imageUrl,
        lineCount: r.lineCount ?? countPreviewLines(r.text || ''),
      }));
      imported.push({
        id: hydrated.id,
        name: hydrated.name,
        personality: hydrated.personality,
        styleNotes: hydrated.styleNotes || hydrated.personality,
        voiceProfile: hydrated.voiceProfile || analyzePreviewLyricistSamples(hydrated.sampleLyrics || '', hydrated.personality, refs),
        sampleLyrics: hydrated.sampleLyrics || '',
        referenceLyrics: refs,
        profilePicture: hydrated.profilePicture || null,
        audioFiles: hydrated.audioFiles || [],
        imageFiles: hydrated.imageFiles || [],
        videoFiles: hydrated.videoFiles || [],
      });
    }
    if (imported.length > 0) {
      pushLyricsHistory();
      setLyricists((prev) => [...imported, ...prev]);
      setActiveLyricistIds((prev) => [...imported.map((l) => l.id), ...prev]);
      setLyricistImportStatus(
        `Imported ${imported.length} Lyricist${imported.length === 1 ? '' : 's'} with all profile data intact.`
      );
      setLyricistModalView('list');
    }
  };

  const handleImportPreviewLyricistFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (!files.length) return;
    setLyricistImportStatus(null);
    const imported: PreviewLyricist[] = [];
    for (const file of files) {
      try {
        const rawText = await file.text();
        const parsed = JSON.parse(rawText);
        const rawList = extractRawLyricistsFromParsedJson(parsed);
        for (const raw of rawList) {
          const hydrated = await hydrateImportedLyricist(raw, {
            newIdPrefix: 'fileimp',
            cloneMediaKeys: false,
          });
          if (!hydrated) continue;
          const refs = (hydrated.referenceLyrics || []).map((r, i) => ({
            id: r.id || `lref_${Date.now()}_${i}`,
            title: r.title || `Reference ${i + 1}`,
            fileName: r.fileName,
            source: (r.source === 'file' || r.source === 'manual' || r.source === 'image' || r.source === 'library'
              ? r.source
              : 'manual') as PreviewLyricistRefItem['source'],
            text: r.text || '',
            vibeSummary: r.vibeSummary,
            ocrText: r.ocrText,
            imageUrl: r.imageUrl,
            lineCount: r.lineCount ?? countPreviewLines(r.text || ''),
          }));
          imported.push({
            id: hydrated.id,
            name: hydrated.name,
            personality: hydrated.personality,
            styleNotes: hydrated.styleNotes || hydrated.personality,
            voiceProfile:
              hydrated.voiceProfile ||
              analyzePreviewLyricistSamples(hydrated.sampleLyrics || '', hydrated.personality, refs),
            sampleLyrics: hydrated.sampleLyrics || '',
            referenceLyrics: refs,
            profilePicture: hydrated.profilePicture || null,
            audioFiles: hydrated.audioFiles || [],
            imageFiles: hydrated.imageFiles || [],
            videoFiles: hydrated.videoFiles || [],
          });
        }
      } catch {
        // skip unreadable file, keep importing valid ones
      }
    }
    if (imported.length === 0) {
      setLyricistImportStatus('No valid Lyricist profiles found in selected file(s).');
      return;
    }
    pushLyricsHistory();
    setLyricists((prev) => [...imported, ...prev]);
    setActiveLyricistIds((prev) => [...imported.map((l) => l.id), ...prev]);
    setLyricistImportStatus(
      `Imported ${imported.length} Lyricist${imported.length === 1 ? '' : 's'} into this session — all data preserved.`
    );
    setLyricistModalView('list');
  };

  const commitPreviewTempoKey = (overrideBpm?: string, overrideKey?: string) => {
    const hasBpmArg = typeof overrideBpm === 'string';
    const hasKeyArg = typeof overrideKey === 'string';
    const cleanBpm = (hasBpmArg ? overrideBpm : (manualBpmDraft || preview.manualBpm)).trim().replace(/\s*bpm$/i, '');
    const cleanKey = (hasKeyArg ? overrideKey : (manualKeyDraft || preview.manualKey)).trim();
    const bpmChanging = (hasBpmArg || !hasKeyArg) && cleanBpm !== preview.manualBpm.trim();
    const keyChanging = (hasKeyArg || !hasBpmArg) && cleanKey !== preview.manualKey.trim();
    if (bpmChanging || keyChanging) {
      pushLyricsHistory(
        captureLyricsSnapshot({
          manualBpmDraft: bpmChanging ? preview.manualBpm : manualBpmDraft,
          manualKeyDraft: keyChanging ? preview.manualKey : manualKeyDraft,
          bpmSource: bpmChanging ? (preview.manualBpm ? bpmSource : null) : bpmSource,
          keySource: keyChanging ? (preview.manualKey ? keySource : null) : keySource,
        })
      );
    }
    if (hasBpmArg || !hasKeyArg) {
      setManualBpmDraft(cleanBpm);
      if (cleanBpm) setBpmSource('manual');
    }
    if (hasKeyArg || !hasBpmArg) {
      setManualKeyDraft(cleanKey);
      if (cleanKey) setKeySource('manual');
    }
    setPreview((prev) => ({
      ...prev,
      manualBpm: hasBpmArg || !hasKeyArg ? cleanBpm : prev.manualBpm,
      manualKey: hasKeyArg || !hasBpmArg ? cleanKey : prev.manualKey,
    }));
    const parsedBpm = Number(cleanBpm);
    if (
      (hasBpmArg || !hasKeyArg) &&
      Number.isFinite(parsedBpm) &&
      parsedBpm >= 30 &&
      parsedBpm <= 260
    ) {
      let nextOrigin = mainInstGridOriginSec || 0;
      if (mainInstWaveformData && !isManualGridOriginRef.current) {
        nextOrigin = computeBpmGridOriginFromOnsets(
          mainInstWaveformData.kickOnsetEnv,
          mainInstWaveformData.snareOnsetEnv,
          mainInstWaveformData.onsetRateHz,
          parsedBpm,
          mainInstWaveformData.durationSec || duration || 100
        );
        setMainInstGridOriginSec(nextOrigin);
      }
      if (bpmGridActive) {
        const durMax = Math.max(duration || mainInstWaveformData?.durationSec || 0, 0.1);
        setMainMarkers((prev) =>
          prev.map((m) => ({
            ...m,
            timeSec: snapTimeToBpmGrid(m.timeSec, Math.max(durMax, m.timeSec), parsedBpm, bpmGridDivision, nextOrigin),
          }))
        );
      }
    }
  };

  const clearPreviewBpm = () => {
    if (preview.manualBpm.trim() || manualBpmDraft.trim()) {
      pushLyricsHistory();
    }
    setBpmSource('manual');
    setManualBpmDraft('');
    setPreview((prev) => ({ ...prev, manualBpm: '' }));
    requestAnimationFrame(() => manualBpmInputRef.current?.focus());
  };

  const clearPreviewKey = () => {
    if (preview.manualKey.trim() || manualKeyDraft.trim()) {
      pushLyricsHistory();
    }
    setKeySource('manual');
    setManualKeyDraft('');
    setPreview((prev) => ({ ...prev, manualKey: '' }));
    requestAnimationFrame(() => manualKeyInputRef.current?.focus());
  };

  const runPreviewAiGeneration = async (
    modeInput: string,
    opts?: {
      customButton?: PreviewCustomButton;
      label?: string;
      sheetId?: string;
      anchorOverride?: { selStart: number; selEnd: number; insertPos: number; priorContext?: string };
    }
  ) => {
    const isCustom = Boolean(opts?.customButton);
    const isPromptMode = modeInput === 'prompt';
    const isDefaultButton = !isPromptMode && !isCustom;
    const apiMode =
      modeInput === 'next_line' ||
      modeInput === 'continue' ||
      modeInput === 'rewrite' ||
      modeInput === 'rhymes' ||
      modeInput === 'hook' ||
      modeInput === 'shorten' ||
      modeInput === 'emotion' ||
      modeInput === 'custom' ||
      modeInput === 'prompt'
        ? modeInput
        : isCustom
        ? 'custom'
        : activeMode;

    const labelMap: Record<string, string> = {
      continue: 'Continue',
      rewrite: 'Rewrite Selection',
      rhymes: 'Suggest Rhymes',
      hook: 'Write Hook',
      shorten: 'Shorten',
      emotion: 'Adjust Emotion',
      next_line: 'Generate next line',
    };
    const defaultLabel = labelMap[apiMode] || opts?.label || 'Continue';
    const buttonLabelToSend = isDefaultButton
      ? (opts?.label || defaultLabel)
      : (opts?.customButton?.label || (apiMode === 'custom' ? opts?.label || '' : ''));

    const instructionToSend = isPromptMode
      ? (opts?.label || aiRequest.trim())
      : isCustom
      ? (opts?.customButton?.instruction || '')
      : (opts?.label || defaultLabel);

    if (previewAiLoadingRef.current) return;
    previewAiLoadingRef.current = true;
    setPreviewAiError(null);
    setPreviewAiLoading(true);
    const targetSheetId = resolveTargetSheetId(opts?.sheetId);
    const baseAnchor = computePreviewAnchor(targetSheetId);
    const targetSheet =
      sheetsRef.current.find((s) => s.id === targetSheetId) ||
      sheetsRef.current.find((s) => !s.minimized) ||
      sheetsRef.current[0];
    const sheetTextForAnchor = targetSheet?.lyricsText || '';
    const anchor = opts?.anchorOverride
      ? {
          ...baseAnchor,
          selStart: opts.anchorOverride.selStart,
          selEnd: opts.anchorOverride.selEnd,
          insertPos: opts.anchorOverride.insertPos,
          priorContext:
            opts.anchorOverride.priorContext !== undefined
              ? opts.anchorOverride.priorContext
              : sheetTextForAnchor.slice(0, opts.anchorOverride.insertPos).trim(),
          selectedText: sheetTextForAnchor
            .slice(opts.anchorOverride.selStart, opts.anchorOverride.selEnd)
            .trim(),
        }
      : baseAnchor;
    const currentVisibleSheets = sheetsRef.current.filter((s) => !s.minimized);
    const lockedTitle = preview.title.trim();
    const liveManualBpm = (manualBpmDraft.trim() || preview.manualBpm.trim()).replace(/\s*bpm$/i, '').trim();
    const liveManualKey = manualKeyDraft.trim() || preview.manualKey.trim();
    const cleanDetKey = detectedKey.trim();
    const effBpm = liveManualBpm || (detectedBpm ? String(detectedBpm) : '');
    const effKey = liveManualKey || cleanDetKey;

    try {
      let croppedImageBase64: string | null = null;
      const curCrop = artworkCropRef.current;
      if (imageRef && curCrop.zoom > 1.01) {
        croppedImageBase64 = await renderCroppedImageBase64(imageRef.url, curCrop);
      }

      const lyricistMultimodalCtx = await buildLyricistMultimodalContext(activeLyricists, {
        includeInlineMedia: true,
        maxTotalInlineBase64Chars: 8_500_000,
        maxSingleItemBase64Chars: 3_500_000,
      });

      const mappedActiveLyricists = activeLyricists.map((l) => ({
        id: l.id,
        name: l.name,
        personality: l.personality,
        styleNotes: l.styleNotes,
        voiceProfile: l.voiceProfile,
        sampleLyrics: l.sampleLyrics,
        referenceLyrics: l.referenceLyrics.map((r) => ({
          title: r.title,
          source: r.source,
          text: r.text,
          vibeSummary: r.vibeSummary,
          ocrText: r.ocrText,
        })),
        audioFiles: (l.audioFiles || []).map((a) => ({
          title: a.title,
          fileName: a.fileName,
          mimeType: a.mimeType,
          durationSec: a.durationSec,
          bpmHint: a.bpmHint,
          keyHint: a.keyHint,
          transcript: a.transcript,
          vibeSummary: a.vibeSummary,
          notes: a.notes,
        })),
        imageFiles: (l.imageFiles || []).map((im) => ({
          title: im.title,
          fileName: im.fileName,
          width: im.width,
          height: im.height,
          note: im.note,
          vibeSummary: im.vibeSummary,
          ocrText: im.ocrText,
        })),
        videoFiles: (l.videoFiles || []).map((v) => ({
          title: v.title,
          fileName: v.fileName,
          mimeType: v.mimeType,
          durationSec: v.durationSec,
          hasAudio: v.hasAudio,
          transcript: v.transcript,
          note: v.note,
          vibeSummary: v.vibeSummary,
        })),
        hasProfilePicture: Boolean(l.profilePicture),
        profilePictureVibe: l.profilePicture?.vibeSummary || '',
      }));

      const mappedAllLyricists = lyricists.map((l) => ({
        id: l.id,
        name: l.name,
        isActive: activeLyricistIds.includes(l.id),
        personality: l.personality,
        styleNotes: l.styleNotes,
        voiceProfile: l.voiceProfile,
        sampleLyrics: l.sampleLyrics,
        referenceLyrics: l.referenceLyrics.map((r) => ({
          title: r.title,
          source: r.source,
          text: r.text,
          vibeSummary: r.vibeSummary,
          ocrText: r.ocrText,
        })),
        audioFiles: (l.audioFiles || []).map((a) => ({
          title: a.title,
          transcript: a.transcript,
          vibeSummary: a.vibeSummary,
          notes: a.notes,
        })),
        imageFiles: (l.imageFiles || []).map((im) => ({
          title: im.title,
          note: im.note,
          vibeSummary: im.vibeSummary,
        })),
        videoFiles: (l.videoFiles || []).map((v) => ({
          title: v.title,
          transcript: v.transcript,
          note: v.note,
        })),
      }));

      const visibleSheetsPayload = currentVisibleSheets.map((s) => {
        const sAnchor = computePreviewAnchor(s.id);
        return {
          id: s.id,
          sheetNumber: s.sheetNumber,
          lyricsText: s.lyricsText,
          lockedLines: s.lockedLines,
          selectedText: sAnchor.selectedText,
          priorContext: sAnchor.priorContext,
          minimized: false,
        };
      });

      const effBpmNum = (() => {
        const n = Number(effBpm);
        return Number.isFinite(n) && n >= 30 && n <= 260 ? n : null;
      })();
      const gridOriginVal = Number((mainInstGridOriginSec || 0).toFixed(5));
      const fmtClockPrecise = (sec: number) => {
        const s = Math.max(0, Number(sec) || 0);
        const mins = Math.floor(s / 60);
        const rem = s - mins * 60;
        const secs = Math.floor(rem);
        const ms = Math.floor((rem - secs) * 1000);
        return `${mins}:${String(secs).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
      };

      const sortedMarkersPayload = [...mainMarkersRef.current]
        .sort((a, b) => a.timeSec - b.timeSec)
        .map((m) => ({
          id: m.id,
          timeSec: Number(m.timeSec.toFixed(4)),
          timeClock: formatClock(m.timeSec),
          timeClockPrecise: fmtClockPrecise(m.timeSec),
          barBeat: effBpmNum ? formatBarBeatLabel(m.timeSec, effBpmNum, gridOriginVal) : '',
          title: m.title.trim(),
          promptText: m.promptText.trim(),
        }));

      // Keep total inline base64 attachments safely within Cloud Run / Gemini request caps across desktop & mobile
      const MAX_CLIENT_INLINE_MEDIA_B64 = 10_000_000;
      let totalInlineMediaB64 = 0;

      let attachMainImgBase64: string | undefined;
      if (imageRef?.imageBase64 && totalInlineMediaB64 + imageRef.imageBase64.length <= MAX_CLIENT_INLINE_MEDIA_B64) {
        attachMainImgBase64 = imageRef.imageBase64;
        totalInlineMediaB64 += imageRef.imageBase64.length;
      }
      let attachCroppedImgBase64: string | null = null;
      if (croppedImageBase64 && totalInlineMediaB64 + croppedImageBase64.length <= MAX_CLIENT_INLINE_MEDIA_B64) {
        attachCroppedImgBase64 = croppedImageBase64;
        totalInlineMediaB64 += croppedImageBase64.length;
      }

      const liveMainCompact = mainAudioCompactRef.current;
      let attachMainAudioBase64: string | undefined;
      if (
        audioUrl &&
        liveMainCompact?.audioBase64 &&
        totalInlineMediaB64 + liveMainCompact.audioBase64.length <= MAX_CLIENT_INLINE_MEDIA_B64
      ) {
        attachMainAudioBase64 = liveMainCompact.audioBase64;
        totalInlineMediaB64 += liveMainCompact.audioBase64.length;
      }

      const audioReferencesPayload = audioRefs.slice(0, MAX_AUDIO_REFERENCES).map((r) => {
        const activePlugins = (audioRefPluginSlotsMap[r.id] || [])
          .filter((s) => s.plugin && !s.bypassed)
          .map((s) => `${s.slotLabel}: ${s.plugin!.name} (${s.plugin!.format})`);
        let attachRefAudio: string | undefined;
        if (r.audioBase64 && totalInlineMediaB64 + r.audioBase64.length <= MAX_CLIENT_INLINE_MEDIA_B64) {
          attachRefAudio = r.audioBase64;
          totalInlineMediaB64 += r.audioBase64.length;
        }
        return {
          id: r.id,
          name: r.name,
          vibeSummary: r.vibeSummary,
          userLockedVibe: Boolean(r.userLockedVibe),
          userClearedVibe: Boolean(r.userClearedVibe),
          estimatedBpm: r.estimatedBpm ?? null,
          estimatedKey: r.estimatedKey ?? '',
          detectedLyrics: r.detectedLyrics || '',
          lyricsText: r.lyricsText || '',
          ...(activePlugins.length > 0 ? { activePlugins } : {}),
          ...(attachRefAudio ? { audioBase64: attachRefAudio, audioMimeType: r.audioMimeType || 'audio/wav' } : {}),
        };
      });

      const allImagesPayload = imageRefs.map((imgItem, idx) => {
        const isCurrent = idx === safeImageIndex;
        let attachBase64: string | undefined;
        if (!isCurrent && imgItem.imageBase64 && totalInlineMediaB64 + imgItem.imageBase64.length <= MAX_CLIENT_INLINE_MEDIA_B64) {
          attachBase64 = imgItem.imageBase64;
          totalInlineMediaB64 += imgItem.imageBase64.length;
        }
        return {
          index1Based: idx + 1,
          id: imgItem.id,
          name: imgItem.name,
          dimensionsText: imgItem.dimensionsText,
          description: imgItem.description,
          vibeSummary: imgItem.vibeSummary,
          userLockedDescription: imgItem.userLockedDescription,
          isCurrentlyDisplayed: isCurrent,
          ...(isCurrent ? { cropSummary: describePreviewArtworkCrop(curCrop) } : {}),
          ...(attachBase64 ? { imageBase64: attachBase64, mimeType: imgItem.mimeType || 'image/jpeg' } : {}),
        };
      });

      const waveformContourSummary = summarizeWaveformContour(
        mainInstWaveformData,
        duration || mainInstWaveformData?.durationSec || 0,
        effBpmNum,
        gridOriginVal
      );

      const payload = {
        mode: apiMode,
        buttonLabel: buttonLabelToSend,
        buttonInstruction: isCustom ? (opts?.customButton?.instruction || '') : '',
        activeSheetId: targetSheetId,
        visibleSheets: visibleSheetsPayload,
        brief: {
          title: lockedTitle,
          subject: preview.subject,
          perspective: preview.perspective,
          emotionalDirection: preview.emotionalDirection,
          emotionalIntensity: preview.emotionalIntensity,
          syllableTarget: preview.syllableTarget,
          acceptedReferences: preview.acceptedReferences,
        },
        lyricsText: targetSheet?.lyricsText || '',
        priorContext: anchor.priorContext,
        selectedText: anchor.selectedText,
        lockedLines: targetSheet?.lockedLines || [],
        numAlternatives: apiMode === 'next_line' ? 1 : numAlternatives,
        instruction: instructionToSend,
        lyricists: mappedActiveLyricists,
        activeLyricists: mappedActiveLyricists,
        allSavedLyricists: mappedAllLyricists,
        lyricistMultimodalPrompt: lyricistMultimodalCtx.promptText,
        lyricistInlineParts: lyricistMultimodalCtx.inlineParts,
        instrumental: {
          displayName: audioUrl ? audioName : 'None uploaded',
          status: audioUrl ? 'ready' : 'none',
          filenameTitle: mainInstMeta?.title || '',
          filenameProducer: mainInstMeta?.mainProducer || '',
          filenameCollaborators: mainInstMeta?.collaborators || [],
          detectedLyrics: mainInstDetectedLyrics || '',
          vibeSummary: detectedInstVibe,
          userLockedVibe: mainInstUserLockedVibe,
          lyricsText: mainInstNotes,
          manualBpm: liveManualBpm,
          manualKey: liveManualKey,
          estimatedBpm: detectedBpm,
          estimatedKey: cleanDetKey,
          effectiveBpm: effBpm,
          effectiveKey: effKey,
          currentTimeSec: Number((currentTime || 0).toFixed(3)),
          durationSec: Number((duration || 0).toFixed(3)),
          gridActive: bpmGridActive,
          gridManuallySynced: isManualGridOriginRef.current,
          gridOriginSec: gridOriginVal,
          gridDivision: bpmGridDivision,
          playheadBarBeat: effBpmNum ? formatBarBeatLabel(currentTime || 0, effBpmNum, gridOriginVal) : '',
          waveformChannelMode: mainInstWaveformData ? (mainInstWaveformData.isStereo ? 'Stereo' : 'Mono') : '',
          waveformContour: waveformContourSummary,
          ...(attachMainAudioBase64
            ? { audioBase64: attachMainAudioBase64, audioMimeType: liveMainCompact?.audioMimeType || 'audio/wav' }
            : {}),
          markers: sortedMarkersPayload,
        },
        audioReferences: audioReferencesPayload,
        imageReference: imageRef
          ? {
              index1Based: safeImageIndex + 1,
              totalUploadedImages: imageRefs.length,
              name: imageRef.name,
              dimensionsText: imageRef.dimensionsText,
              description: imageRef.description,
              vibeSummary: imageRef.vibeSummary,
              userLockedDescription: imageRef.userLockedDescription,
              regionNotes: imageRef.regionNotes,
              ...(attachMainImgBase64 ? { imageBase64: attachMainImgBase64 } : {}),
              mimeType: imageRef.mimeType || 'image/jpeg',
              croppedImageBase64: attachCroppedImgBase64,
              cropSummary: describePreviewArtworkCrop(curCrop),
              crop: {
                ...curCrop,
                summary: describePreviewArtworkCrop(curCrop),
              },
            }
          : null,
        allImages: allImagesPayload,
      };

      const reqAbort = new AbortController();
      const reqTimeoutId = window.setTimeout(() => reqAbort.abort(), 95_000);
      let resp: Response;
      try {
        resp = await fetch('/api/preview/lyrics-generate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: reqAbort.signal,
        });
      } finally {
        window.clearTimeout(reqTimeoutId);
      }
      const rawRespText = await resp.text();
      let data: any = {};
      if (rawRespText) {
        try {
          data = JSON.parse(rawRespText);
        } catch {
          data = { rawText: rawRespText };
        }
      }
      if (!resp.ok) {
        const snippet =
          typeof data?.rawText === 'string'
            ? data.rawText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 180)
            : '';
        throw new Error(data?.error || snippet || `AI request failed (${resp.status})`);
      }

      const applyTextToSheet = (
        s: PreviewLyricSheet,
        genTxt: string,
        aMode: string,
        sAnchor: ReturnType<typeof computePreviewAnchor>
      ): { nextText: string; nextCaret: number } => {
        const cur = s.lyricsText || '';
        let nextText = cur;
        let nextCaret = cur.length;
        if (aMode === 'replace_selection' && sAnchor.selEnd > sAnchor.selStart) {
          nextText = `${cur.slice(0, sAnchor.selStart)}${genTxt}${cur.slice(sAnchor.selEnd)}`;
          nextCaret = sAnchor.selStart + genTxt.length;
        } else if (aMode === 'replace_all') {
          nextText = genTxt;
          nextCaret = nextText.length;
        } else if (
          sAnchor.insertPos < cur.length &&
          (apiMode === 'next_line' || apiMode === 'continue')
        ) {
          const pos = Math.max(0, Math.min(cur.length, sAnchor.insertPos));
          const before = cur.slice(0, pos);
          const after = cur.slice(pos);
          const sep = before.length === 0 || before.endsWith('\n') ? '' : '\n';
          const trail = after && !after.startsWith('\n') && !genTxt.endsWith('\n') ? '\n' : '';
          nextText = `${before}${sep}${genTxt}${trail}${after}`;
          nextCaret = `${before}${sep}${genTxt}`.length;
        } else {
          const baseTrimmed = cur.replace(/\s+$/, '');
          nextText = baseTrimmed ? `${baseTrimmed}\n${genTxt}` : genTxt;
          nextCaret = nextText.length;
        }
        return { nextText, nextCaret };
      };

      const focusTextareaPreservingScroll = (node: HTMLTextAreaElement, caretPos: number) => {
        try {
          node.focus({ preventScroll: true });
        } catch {
          node.focus();
        }
        try {
          node.setSelectionRange(caretPos, caretPos);
        } catch {}
      };

      const visibleIds = new Set(sheetsRef.current.filter((s) => !s.minimized).map((s) => s.id));
      const rawSheetUpdates: Array<{ sheetId: string; applyMode: string; lyrics: string }> =
        Array.isArray(data.sheetUpdates)
          ? data.sheetUpdates
              .filter(
                (u: any) =>
                  u &&
                  typeof u.sheetId === 'string' &&
                  visibleIds.has(u.sheetId) &&
                  typeof u.lyrics === 'string' &&
                  u.lyrics.trim()
              )
              .map((u: any) => ({
                sheetId: u.sheetId,
                applyMode: String(u.applyMode || 'append').toLowerCase(),
                lyrics: u.lyrics.trim(),
              }))
          : [];

      if (rawSheetUpdates.length > 0) {
        const anchorsById = new Map<string, ReturnType<typeof computePreviewAnchor>>();
        for (const u of rawSheetUpdates) {
          const sh = sheetsRef.current.find((s) => s.id === u.sheetId);
          if (!sh || sh.minimized) continue;
          const sAnchor = computePreviewAnchor(u.sheetId);
          anchorsById.set(u.sheetId, sAnchor);
          if (u.applyMode === 'replace_selection' && sAnchor.selEnd > sAnchor.selStart) {
            const slice = (sh.lyricsText || '').slice(sAnchor.selStart, sAnchor.selEnd);
            const hit = sh.lockedLines.find((lk) => lk && slice.includes(lk));
            if (hit) {
              setPreviewAiError(`Protected locked line cannot be replaced: "${hit}"`);
              return;
            }
          }
        }
        pushSheetsHistory();
        const updatesById = new Map(rawSheetUpdates.map((u) => [u.sheetId, u]));
        const focusCarets = new Map<string, number>();
        setSheets((prev) =>
          prev.map((s) => {
            if (s.minimized) return s;
            const u = updatesById.get(s.id);
            if (!u) return s;
            const sAnchor = anchorsById.get(s.id) || computePreviewAnchor(s.id);
            const { nextText, nextCaret } = applyTextToSheet(s, u.lyrics, u.applyMode, sAnchor);
            focusCarets.set(s.id, nextCaret);
            return {
              ...s,
              lyricsText: nextText,
              lastSelection: { selStart: nextCaret, selEnd: nextCaret },
            };
          })
        );
        const primaryUpdated = rawSheetUpdates[0].sheetId;
        setActiveSheetId(primaryUpdated);
        const caret = focusCarets.get(primaryUpdated);
        requestAnimationFrame(() => {
          const node = sheetTextareaRefs.current[primaryUpdated];
          if (node && typeof caret === 'number') {
            focusTextareaPreservingScroll(node, caret);
          }
          spellCheckerRef.current?.refreshUnderlines();
        });
        return;
      }

      const generatedText = String(
        data.text || (Array.isArray(data.suggestions) && data.suggestions[0]) || ''
      ).trim();
      if (!generatedText) {
        throw new Error('AI did not return lyrics. Please try again.');
      }

      const applyMode = String(data.applyMode || 'append').toLowerCase();
      const currentSheet =
        sheetsRef.current.find((s) => s.id === targetSheetId && !s.minimized) ||
        sheetsRef.current.find((s) => !s.minimized) ||
        sheetsRef.current.find((s) => s.id === targetSheetId) ||
        sheetsRef.current[0];
      if (!currentSheet) {
        throw new Error('No lyric sheet available for generated lyrics.');
      }
      const destinationSheetId = currentSheet.id;
      const effectiveAnchor =
        destinationSheetId === targetSheetId ? anchor : computePreviewAnchor(destinationSheetId);
      const cur = currentSheet.lyricsText || '';
      if (applyMode === 'replace_selection' && effectiveAnchor.selEnd > effectiveAnchor.selStart) {
        const targetSlice = cur.slice(effectiveAnchor.selStart, effectiveAnchor.selEnd);
        const hit = currentSheet.lockedLines.find((lk) => lk && targetSlice.includes(lk));
        if (hit) {
          setPreviewAiError(`Protected locked line cannot be replaced: "${hit}"`);
          return;
        }
      }
      pushSheetsHistory();
      const { nextText, nextCaret } = applyTextToSheet(currentSheet, generatedText, applyMode, effectiveAnchor);
      setSheets((prev) =>
        prev.map((s) =>
          s.id === destinationSheetId
            ? { ...s, lyricsText: nextText, lastSelection: { selStart: nextCaret, selEnd: nextCaret } }
            : s
        )
      );
      setActiveSheetId(destinationSheetId);
      requestAnimationFrame(() => {
        const node = sheetTextareaRefs.current[destinationSheetId];
        if (node) {
          focusTextareaPreservingScroll(node, nextCaret);
        }
        spellCheckerRef.current?.refreshUnderlines();
      });
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.name === 'AbortError'
            ? 'AI request timed out. Please try again.'
            : err.message
          : String(err);
      setPreviewAiError(msg);
    } finally {
      previewAiLoadingRef.current = false;
      setPreviewAiLoading(false);
    }
  };

  const pauseAllPreviewRefs = (exceptId?: string) => {
    for (const [id, elAudio] of Object.entries(refAudioMapRef.current)) {
      if (id !== exceptId && elAudio && !elAudio.paused) {
        elAudio.pause();
      }
    }
  };

  const ingestAudioReferenceFiles = async (rawFiles: File[], initialRecorderSession?: RecorderSessionState | null) => {
    if (rawFiles.length === 0) return;
    setRefError(null);
    const remainingSlots = Math.max(0, MAX_AUDIO_REFERENCES - audioRefs.length);
    if (remainingSlots <= 0) {
      setRefError(`Maximum ${MAX_AUDIO_REFERENCES} audio references allowed.`);
      return;
    }
    const validFiles = rawFiles.filter((f) => isPreviewAudioFile(f));
    if (validFiles.length === 0) {
      setRefError('Please upload an audio file.');
      return;
    }
    const filesToAdd = validFiles.slice(0, remainingSlots);
    const skippedExtra = validFiles.length - filesToAdd.length;
    const baseTs = Date.now();
    pushLyricsHistory();

    // Step 1 (<2ms): Display uploaded Audio Reference cards IMMEDIATELY without blocking on AudioBuffer decode
    const stagedItems = filesToAdd.map((file, i) => {
      const id = `ref_${baseTs}_${i}`;
      const url = trackMediaBlobUrl(URL.createObjectURL(file)) || URL.createObjectURL(file);
      const fnMeta = parseAudioFilenameMetadata(file.name);
      if (initialRecorderSession && i === 0) {
        refRecorderSessionsRef.current[id] = initialRecorderSession;
      }
      const placeholder: PreviewAudioRef = {
        id,
        name: file.name,
        url,
        file,
        vibeSummary: [fnMeta.bpm ? `${fnMeta.bpm} BPM` : '', fnMeta.key || ''].filter(Boolean).join(' · ') || 'Loading audio...',
        estimatedBpm: fnMeta.bpm ?? null,
        estimatedKey: fnMeta.key || '',
        lyricsText: '',
        detectedLyrics: '',
        aiAnalyzing: true,
        waveformPeaks: [],
        waveformData: null,
        currentTime: 0,
        duration: 0,
      };
      return { id, file, fnMeta, placeholder };
    });

    setAudioRefs((prev) => [...prev, ...stagedItems.map((s) => s.placeholder)].slice(0, MAX_AUDIO_REFERENCES));
    if (skippedExtra > 0) {
      setRefError(`Maximum ${MAX_AUDIO_REFERENCES} audio references allowed (${skippedExtra} extra skipped).`);
    } else if (validFiles.length < rawFiles.length) {
      setRefError('Some non-audio files were skipped.');
    }

    // Yield briefly so mobile/DeX browsers finish resuming Activity & painting UI before heavy WebAudio decode
    await new Promise<void>((resolve) => window.setTimeout(resolve, 20));
    void flushCloudRecoveryDraft();

    const refChanCap = isConstrainedMemoryBrowser() ? 1_800_000 : 6_000_000;
    // Step 2: Decode sequentially one file at a time (prevents N-way RAM spikes & OOM tab reloads on 4GB Android/DeX)
    for (const { id, file, fnMeta } of stagedItems) {
      const decoded = await decodeAudioFileOnce(file);
      const analysis = analyzeAudioBufferFast(decoded, file);
      const detailedWave = decoded
        ? extractDetailedWaveformFromAudioBuffer(decoded, 200, fnMeta.bpm, {
            skipOnsetGrid: true,
            maxChannelSamples: refChanCap,
          })
        : null;
      const compact = await buildCompactAiAudioPayloadFromBuffer(file, decoded);

      setAudioRefs((prev) =>
        prev.map((r) => {
          if (r.id !== id) return r;
          return {
            ...r,
            vibeSummary: r.userLockedVibe || r.userClearedVibe ? r.vibeSummary : analysis.vibeSummary,
            estimatedBpm: fnMeta.bpm ?? analysis.estimatedBpm,
            estimatedKey: fnMeta.key || analysis.estimatedKey,
            audioBase64: compact?.audioBase64 ?? r.audioBase64,
            audioMimeType: compact?.audioMimeType ?? r.audioMimeType,
            aiAnalyzing: Boolean(compact?.audioBase64),
            waveformPeaks: detailedWave ? toMonoFallbackPeaks(detailedWave) : r.waveformPeaks,
            waveformData: detailedWave ?? r.waveformData,
            duration: detailedWave?.durationSec || r.duration,
          };
        })
      );

      if (compact?.audioBase64) {
        fetch('/api/preview/analyze-audio', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            audioBase64: compact.audioBase64,
            mimeType: compact.audioMimeType || 'audio/wav',
            fileName: file.name,
            localTelemetry: analysis.vibeSummary,
            filenameHints: fnMeta,
          }),
        })
          .then(async (resp) => (resp.ok ? resp.json() : null))
          .then((aiData) => {
            setAudioRefs((prev) =>
              prev.map((r) => {
                if (r.id !== id) return r;
                const detLyric = typeof aiData?.detectedLyrics === 'string' ? aiData.detectedLyrics.trim() : '';
                if (!aiData || typeof aiData.vibeSummary !== 'string' || !aiData.vibeSummary.trim() || r.userLockedVibe || r.userClearedVibe) {
                  return { ...r, detectedLyrics: detLyric || r.detectedLyrics, aiAnalyzing: false };
                }
                return {
                  ...r,
                  vibeSummary: aiData.vibeSummary.trim(),
                  estimatedBpm: fnMeta.bpm ?? (aiData.estimatedBpm !== undefined ? aiData.estimatedBpm : r.estimatedBpm),
                  estimatedKey: fnMeta.key || (typeof aiData.estimatedKey === 'string' && aiData.estimatedKey ? aiData.estimatedKey : r.estimatedKey),
                  detectedLyrics: detLyric || r.detectedLyrics,
                  aiAnalyzing: false,
                };
              })
            );
          })
          .catch(() => {
            setAudioRefs((prev) => prev.map((r) => (r.id === id ? { ...r, aiAnalyzing: false } : r)));
          });
      }
      await new Promise<void>((resolve) => window.setTimeout(resolve, 10));
    }
  };

  const replaceEditedAudioReference = async (
    targetRefId: string,
    editedFile: File,
    sessionState: RecorderSessionState
  ) => {
    setRefError(null);
    const preSnap = captureLyricsSnapshot();
    const oldEl = refAudioMapRef.current[targetRefId];
    if (oldEl && !oldEl.paused) oldEl.pause();
    const newUrl = trackMediaBlobUrl(URL.createObjectURL(editedFile)) || URL.createObjectURL(editedFile);
    const fnMetaEdit = parseAudioFilenameMetadata(editedFile.name);
    const decoded = await decodeAudioFileOnce(editedFile);
    const analysis = analyzeAudioBufferFast(decoded, editedFile);
    const detailedWave = decoded
      ? extractDetailedWaveformFromAudioBuffer(decoded, 200, fnMetaEdit.bpm, { skipOnsetGrid: true })
      : null;
    const compact = await buildCompactAiAudioPayloadFromBuffer(editedFile, decoded);
    pushLyricsHistory(preSnap);
    refRecorderSessionsRef.current[targetRefId] = sessionState;
    setAudioRefs((prev) =>
      prev.map((r) => {
        if (r.id !== targetRefId) return r;
        if (r.url) trackMediaBlobUrl(r.url);
        return {
          ...r,
          name: editedFile.name,
          url: newUrl,
          file: editedFile,
          vibeSummary: r.userLockedVibe || r.userClearedVibe ? r.vibeSummary : analysis.vibeSummary,
          estimatedBpm: r.userLockedVibe ? r.estimatedBpm : analysis.estimatedBpm,
          estimatedKey: r.userLockedVibe ? r.estimatedKey : analysis.estimatedKey,
          audioBase64: compact?.audioBase64 ?? r.audioBase64,
          audioMimeType: compact?.audioMimeType ?? r.audioMimeType,
          aiAnalyzing: Boolean(compact?.audioBase64),
          waveformPeaks: detailedWave ? toMonoFallbackPeaks(detailedWave) : r.waveformPeaks,
          waveformData: detailedWave ?? r.waveformData,
          duration: detailedWave?.durationSec || r.duration,
          currentTime: 0,
        };
      })
    );
    if (compact?.audioBase64) {
      fetch('/api/preview/analyze-audio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          audioBase64: compact.audioBase64,
          mimeType: compact.audioMimeType || 'audio/wav',
          fileName: editedFile.name,
          localTelemetry: analysis.vibeSummary,
          filenameHints: fnMetaEdit,
        }),
      })
        .then(async (r) => (r.ok ? r.json() : null))
        .then((aiData) => {
          setAudioRefs((prev) =>
            prev.map((r) => {
              if (r.id !== targetRefId) return r;
              const detLyric = typeof aiData?.detectedLyrics === 'string' ? aiData.detectedLyrics.trim() : '';
              if (!aiData || typeof aiData.vibeSummary !== 'string' || !aiData.vibeSummary.trim() || r.userLockedVibe || r.userClearedVibe) {
                return { ...r, detectedLyrics: detLyric || r.detectedLyrics, aiAnalyzing: false };
              }
              return {
                ...r,
                vibeSummary: aiData.vibeSummary.trim(),
                estimatedBpm: fnMetaEdit.bpm ?? (aiData.estimatedBpm !== undefined ? aiData.estimatedBpm : r.estimatedBpm),
                estimatedKey: fnMetaEdit.key || (typeof aiData.estimatedKey === 'string' && aiData.estimatedKey ? aiData.estimatedKey : r.estimatedKey),
                detectedLyrics: detLyric || r.detectedLyrics,
                aiAnalyzing: false,
              };
            })
          );
        })
        .catch(() => {
          setAudioRefs((prev) =>
            prev.map((r) => (r.id === targetRefId ? { ...r, aiAnalyzing: false } : r))
          );
        });
    }
  };

  const openAudioRefInRecorderForEdit = async (ref: PreviewAudioRef) => {
    setAudioRefActionModalRefId(null);
    setRefActionChooserOpen(false);
    setRefError(null);
    const savedSession = refRecorderSessionsRef.current[ref.id] || null;
    if (savedSession) {
      setEditingRecorderRefId(ref.id);
      setEditingRecorderInitSession(savedSession);
      setEditingRecorderInitClip(null);
      setRefRecorderOpen(true);
      return;
    }
    try {
      const blob = ref.file || (await (await fetch(ref.url)).blob());
      const clip = await decodeAudioFileToTimelineClip(blob);
      setEditingRecorderRefId(ref.id);
      setEditingRecorderInitSession(null);
      setEditingRecorderInitClip(clip);
      setRefRecorderOpen(true);
    } catch (err) {
      setRefError(err instanceof Error ? err.message : 'Unable to open audio in editor.');
    }
  };

  const handleReferencePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    clearFilePickerPending();
    const inputEl = e.currentTarget;
    const picked = Array.from(inputEl.files || []);
    window.setTimeout(() => {
      try {
        inputEl.value = '';
      } catch {}
    }, 0);
    setRefActionChooserOpen(false);
    await ingestAudioReferenceFiles(picked);
  };

  const stopGaplessMainLoop = () => {
    const g = gaplessLoopRef.current;
    if (g.rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(g.rafId);
      g.rafId = null;
    }
    if (g.source) {
      try {
        g.source.stop();
      } catch {}
      try {
        g.source.disconnect();
      } catch {}
      g.source = null;
    }
    g.playing = false;
  };

  const ensureAndResumeGaplessCtx = () => {
    const g = gaplessLoopRef.current;
    const AudioCtx =
      typeof window !== 'undefined'
        ? window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
        : undefined;
    if (!AudioCtx) return null;
    try {
      if (!g.ctx) g.ctx = new AudioCtx();
      if (g.ctx.state === 'suspended' && typeof g.ctx.resume === 'function') {
        void g.ctx.resume().catch(() => {});
      }
      return g.ctx;
    } catch {
      return null;
    }
  };

  const startGaplessMainLoop = async (
    offsetSec = 0,
    selectionOverride?: MainInstrumentalRangeSelection | null,
    reqSeq?: number
  ): Promise<boolean> => {
    const g = gaplessLoopRef.current;
    const srcUrl = audioUrl;
    const ctx = ensureAndResumeGaplessCtx();
    if (!ctx || !srcUrl || !loopActiveRef.current) return false;
    try {
      if (!g.buffer || g.loadedUrl !== srcUrl) {
        const arr = mainAudioFile ? await mainAudioFile.arrayBuffer() : await (await fetch(srcUrl)).arrayBuffer();
        const cloned = typeof arr.slice === 'function' ? arr.slice(0) : arr;
        g.buffer = await ctx.decodeAudioData(cloned);
        g.loadedUrl = srcUrl;
      }
      if (reqSeq !== undefined && reqSeq !== mainPlayRequestSeqRef.current) return false;
      if (!loopActiveRef.current) return false;
      const decoded = g.buffer;
      if (!decoded || !g.ctx) return false;
      if (g.ctx.state === 'suspended' && typeof g.ctx.resume === 'function') {
        await Promise.race([
          g.ctx.resume().catch(() => {}),
          new Promise<void>((resolve) => window.setTimeout(resolve, 350)),
        ]);
      }
      if (reqSeq !== undefined && reqSeq !== mainPlayRequestSeqRef.current) return false;
      if (!loopActiveRef.current) return false;
      // CRITICAL: Never claim gapless succeeded when AudioContext stayed suspended;
      // fall back cleanly to HTML <audio> playback + rAF selection boundary loop!
      if (g.ctx.state !== 'running') return false;
      stopGaplessMainLoop();
      if (!g.gainNode) {
        g.gainNode = g.ctx.createGain();
        g.gainNode.connect(g.ctx.destination);
      }
      g.gainNode.gain.value = Number.isFinite(volume) ? volume : 1;
      const dur = Math.max(0.001, decoded.duration);
      const effectiveSel = normalizeMainSelection(
        selectionOverride !== undefined ? selectionOverride : mainSelectionRef.current,
        dur
      );
      const loopStart = effectiveSel ? effectiveSel.startSec : 0;
      const loopEnd = effectiveSel ? Math.min(dur, Math.max(loopStart + 0.001, effectiveSel.endSec)) : dur;
      const loopLen = Math.max(0.001, loopEnd - loopStart);
      const rawOffset = Number(offsetSec) || 0;
      const startAt =
        effectiveSel && rawOffset >= loopStart - 0.001 && rawOffset < loopEnd - 0.005
          ? Math.max(loopStart, Math.min(loopEnd - 0.001, rawOffset))
          : effectiveSel
          ? loopStart
          : ((rawOffset % dur) + dur) % dur;

      const srcNode = g.ctx.createBufferSource();
      srcNode.buffer = decoded;
      srcNode.loop = true;
      srcNode.loopStart = loopStart;
      srcNode.loopEnd = Math.min(dur, Math.max(loopStart + 0.001, loopEnd));
      srcNode.connect(g.gainNode);
      g.startOffset = startAt;
      g.loopStart = loopStart;
      g.loopEnd = loopStart + loopLen;
      g.startedAtCtxTime = g.ctx.currentTime;
      g.playing = true;
      g.source = srcNode;
      currentTimeRef.current = startAt;
      selectionSeekGuardRef.current = null;
      srcNode.start(0, startAt);
      setCurrentTime(startAt);
      setIsPlaying(true);

      const tick = () => {
        if (!g.playing || !g.ctx || !g.buffer) return;
        if (g.ctx.state !== 'running') {
          const fallbackPos = currentTimeRef.current || g.startOffset || 0;
          stopGaplessMainLoop();
          const el = audioRef.current;
          if (el) {
            try {
              el.currentTime = fallbackPos;
            } catch {}
            applyBitTransparentAudio(el);
            el.play().catch(() => setIsPlaying(false));
          } else {
            setIsPlaying(false);
          }
          return;
        }
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
        if (now - lastUiTimeCommitMsRef.current >= 95) {
          lastUiTimeCommitMsRef.current = now;
          const ctxAny = g.ctx as AudioContext & { outputLatency?: number; baseLatency?: number };
          const latency = Math.max(0, (ctxAny.outputLatency || 0) + (ctxAny.baseLatency || 0));
          const elapsed = Math.max(0, g.ctx.currentTime - g.startedAtCtxTime - latency);
          const pos = computeGaplessLivePosition(g.startOffset, elapsed, g.loopStart, g.loopEnd || g.buffer.duration);
          currentTimeRef.current = pos;
          setCurrentTime(pos);
        }
        g.rafId = requestAnimationFrame(tick);
      };
      g.rafId = requestAnimationFrame(tick);
      return true;
    } catch {
      return false;
    }
  };

  const toggleMainAudioPlay = async () => {
    if (!audioUrl) return;
    const g = gaplessLoopRef.current;
    if (g.playing) {
      mainPlayRequestSeqRef.current += 1;
      const pos = getMainLivePlaybackTime();
      selectionSeekGuardRef.current = null;
      currentTimeRef.current = pos;
      if (audioRef.current) {
        try {
          audioRef.current.currentTime = pos;
        } catch {}
      }
      setCurrentTime(pos);
      stopGaplessMainLoop();
      setIsPlaying(false);
      return;
    }
    const a = audioRef.current;
    if (!a) return;
    if (a.paused || a.ended) {
      const reqSeq = ++mainPlayRequestSeqRef.current;
      pauseAllPreviewRefs();
      setPlayingRefId(null);
      setRefPaused(true);
      const safeDur = a.duration || durationRef.current || 0;
      const liveSel = normalizeMainSelection(mainSelectionRef.current, safeDur);
      const curPos = Number.isFinite(a.currentTime) ? a.currentTime : currentTimeRef.current || 0;
      const startAt = computePlaybackStartTime(
        curPos,
        safeDur,
        liveSel,
        loopActiveRef.current
      );
      selectionSeekGuardRef.current = createSelectionSeekGuard(startAt, liveSel, safeDur);
      currentTimeRef.current = startAt;
      setCurrentTime(startAt);
      try {
        a.loop = loopActiveRef.current && !liveSel;
      } catch {}
      if (a.ended || Math.abs((a.currentTime || 0) - startAt) > 0.005) {
        try {
          a.currentTime = startAt;
        } catch {}
      }
      // Synchronously unlock Web Audio inside the click/Spacebar user gesture BEFORE any await
      if (loopActiveRef.current) {
        ensureAndResumeGaplessCtx();
      }
      // Start HTML <audio> immediately inside the synchronous user gesture so Loop On + selection ALWAYS plays right away
      applyBitTransparentAudio(a);
      const htmlPlayPromise = a.play();
      if (loopActiveRef.current) {
        htmlPlayPromise.catch(() => {});
        const ok = await startGaplessMainLoop(startAt, liveSel, reqSeq);
        if (ok && reqSeq === mainPlayRequestSeqRef.current && loopActiveRef.current) {
          try {
            a.pause();
          } catch {}
          return;
        }
        if (reqSeq !== mainPlayRequestSeqRef.current) return;
        if (a.paused) {
          a.play().catch(() => {
            if (reqSeq === mainPlayRequestSeqRef.current) {
              selectionSeekGuardRef.current = null;
              setIsPlaying(false);
            }
          });
        }
        return;
      }
      htmlPlayPromise.catch(() => {
        if (reqSeq === mainPlayRequestSeqRef.current) {
          selectionSeekGuardRef.current = null;
          setIsPlaying(false);
        }
      });
    } else {
      mainPlayRequestSeqRef.current += 1;
      selectionSeekGuardRef.current = null;
      const pos = Number.isFinite(a.currentTime) ? a.currentTime : currentTimeRef.current || 0;
      currentTimeRef.current = pos;
      a.pause();
      setCurrentTime(pos);
    }
  };
  toggleMainAudioPlayRef.current = () => {
    void toggleMainAudioPlay();
  };

  const handleToggleMainLoop = async () => {
    pushLyricsHistory();
    const reqSeq = ++mainPlayRequestSeqRef.current;
    const next = !loopActiveRef.current;
    loopActiveRef.current = next;
    setLoopActive(next);
    const a = audioRef.current;
    const g = gaplessLoopRef.current;
    const safeDur = a?.duration || durationRef.current || 0;
    const liveSel = normalizeMainSelection(mainSelectionRef.current, safeDur);
    if (a) {
      applyBitTransparentAudio(a);
      a.loop = next && !liveSel;
    }
    if (next) {
      ensureAndResumeGaplessCtx();
    }
    if (next && a && !a.paused && !a.ended) {
      const rawCur = Number.isFinite(a.currentTime) ? a.currentTime : currentTimeRef.current || 0;
      const startAt = computePlaybackStartTime(rawCur, safeDur, liveSel, true);
      if (liveSel && Math.abs(rawCur - startAt) > 0.01) {
        selectionSeekGuardRef.current = createSelectionSeekGuard(startAt, liveSel, safeDur);
        currentTimeRef.current = startAt;
        setCurrentTime(startAt);
        try {
          a.currentTime = startAt;
        } catch {}
      }
      const ok = await startGaplessMainLoop(startAt, liveSel, reqSeq);
      if (ok && reqSeq === mainPlayRequestSeqRef.current && loopActiveRef.current) {
        try {
          a.pause();
        } catch {}
      }
    } else if (!next && g.playing) {
      const rawCur = getMainLivePlaybackTime();
      const resumeAt = computePlaybackStartTime(rawCur, safeDur, liveSel, false);
      stopGaplessMainLoop();
      if (a) {
        selectionSeekGuardRef.current = createSelectionSeekGuard(resumeAt, liveSel, safeDur);
        currentTimeRef.current = resumeAt;
        setCurrentTime(resumeAt);
        try {
          a.currentTime = resumeAt;
        } catch {}
        applyBitTransparentAudio(a);
        a.play().catch(() => {
          selectionSeekGuardRef.current = null;
          setIsPlaying(false);
        });
      }
    }
  };

  const handleToggleRefPlay = (item: PreviewAudioRef) => {
    const rAudio = refAudioMapRef.current[item.id];
    if (!rAudio) return;
    if (!rAudio.paused) {
      rAudio.pause();
      return;
    }
    pauseAllPreviewRefs(item.id);
    if (gaplessLoopRef.current.playing) {
      stopGaplessMainLoop();
      setIsPlaying(false);
    }
    if (audioRef.current && !audioRef.current.paused) {
      audioRef.current.pause();
    }
    rAudio.volume = volume;
    applyBitTransparentAudio(rAudio);
    rAudio.loop = false;
    setPlayingRefId(item.id);
    rAudio.play().catch(() => setPlayingRefId(null));
  };

  const handleRemoveRef = (item: PreviewAudioRef) => {
    pushLyricsHistory();
    const rAudio = refAudioMapRef.current[item.id];
    if (rAudio) {
      rAudio.pause();
      rAudio.removeAttribute('src');
      delete refAudioMapRef.current[item.id];
    }
    delete refRecorderSessionsRef.current[item.id];
    if (audioRefActionModalRefId === item.id) setAudioRefActionModalRefId(null);
    if (audioRefFullscreenId === item.id) setAudioRefFullscreenId(null);
    setAudioRefPluginSlotsMap((prev) => {
      if (!(item.id in prev)) return prev;
      const copy = { ...prev };
      delete copy[item.id];
      return copy;
    });
    if (playingRefId === item.id) {
      setPlayingRefId(null);
      setRefPaused(true);
    }
    trackMediaBlobUrl(item.url);
    setAudioRefs((prev) => prev.filter((r) => r.id !== item.id));
  };

  const handleImagePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    clearFilePickerPending();
    const inputEl = e.currentTarget;
    const picked = Array.from(inputEl.files || []);
    window.setTimeout(() => {
      try {
        inputEl.value = '';
      } catch {}
    }, 0);
    if (picked.length === 0) return;
    setImageRefError(null);
    const validFiles = picked.filter((f) => isPreviewImageCandidate(f));
    if (validFiles.length === 0) {
      setImageRefError('Please select image files.');
      return;
    }
    const remainingSlots = Math.max(0, MAX_IMAGE_REFERENCES - imageRefs.length);
    if (remainingSlots <= 0) {
      setImageRefError(`Maximum ${MAX_IMAGE_REFERENCES} images allowed.`);
      return;
    }
    const preSnap = captureLyricsSnapshot();
    const filesToAdd = validFiles.slice(0, remainingSlots);
    const skippedExtra = validFiles.length - filesToAdd.length;
    const baseTs = Date.now();
    const added: PreviewImageRef[] = filesToAdd.map((file, i) => {
      const url = trackMediaBlobUrl(URL.createObjectURL(file)) || URL.createObjectURL(file);
      return {
        id: `img_${baseTs}_${i}_${Math.random().toString(36).slice(2, 6)}`,
        name: file.name,
        url,
        file,
        description: `Uploaded Artwork (${file.name})`,
        dimensionsText: '',
        width: 0,
        height: 0,
        regionNotes: {},
        vibeSummary: `Uploaded Artwork (${file.name})`,
        userLockedDescription: false,
        crop: { zoom: 1, panX: 0, panY: 0 },
        imageBase64: undefined,
        mimeType: file.type || 'image/jpeg',
        aiAnalyzing: true,
      };
    });
    pushLyricsHistory(preSnap);
    const startIdx = imageRefs.length;
    setImageRefs((prev) => [...prev, ...added].slice(0, MAX_IMAGE_REFERENCES));
    setActiveImageIndex(startIdx);
    setArtworkModalEditingField(null);
    if (skippedExtra > 0) {
      setImageRefError(`Maximum ${MAX_IMAGE_REFERENCES} images allowed (${skippedExtra} extra skipped).`);
    }

    for (const imgItem of added) {
      if (!imgItem.file) continue;
      void analyzePreviewImageFileDetailed(imgItem.file)
        .then((localDetails) => {
          setImageRefs((prev) =>
            prev.map((curr) => {
              if (curr.id !== imgItem.id) return curr;
              const nextDesc = curr.userLockedDescription ? curr.description : localDetails.description;
              const nextVibe = curr.userLockedDescription
                ? `${curr.description}${localDetails.dimensionsText ? ` ${localDetails.dimensionsText}` : ''}`.trim()
                : localDetails.vibeSummary;
              return {
                ...curr,
                description: nextDesc,
                dimensionsText: localDetails.dimensionsText,
                width: localDetails.width,
                height: localDetails.height,
                regionNotes: localDetails.regionNotes,
                vibeSummary: nextVibe,
                imageBase64: localDetails.imageBase64,
                mimeType: localDetails.mimeType || curr.mimeType,
                aiAnalyzing: Boolean(localDetails.imageBase64),
              };
            })
          );
          if (!localDetails.imageBase64) return null;
          return fetch('/api/preview/analyze-image', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              imageBase64: localDetails.imageBase64,
              mimeType: localDetails.mimeType || 'image/jpeg',
              fileName: imgItem.name,
              width: localDetails.width,
              height: localDetails.height,
            }),
          })
            .then(async (r) => (r.ok ? r.json() : null))
            .then((vision) => {
              setImageRefs((prev) =>
                prev.map((curr) => {
                  if (curr.id !== imgItem.id) return curr;
                  if (!vision || typeof vision.description !== 'string' || !vision.description.trim() || curr.userLockedDescription) {
                    return { ...curr, aiAnalyzing: false };
                  }
                  const aiDesc = vision.description.trim();
                  const mergedRegions =
                    vision.regionNotes && typeof vision.regionNotes === 'object'
                      ? { ...curr.regionNotes, ...vision.regionNotes }
                      : curr.regionNotes;
                  const dims = curr.dimensionsText;
                  return {
                    ...curr,
                    description: aiDesc,
                    regionNotes: mergedRegions,
                    vibeSummary: `${aiDesc}${dims ? ` ${dims}` : ''}`,
                    aiAnalyzing: false,
                  };
                })
              );
            });
        })
        .catch(() => {
          setImageRefs((prev) =>
            prev.map((curr) => (curr.id === imgItem.id ? { ...curr, aiAnalyzing: false } : curr))
          );
        });
    }
  };

  const computeArtworkHoverZone = (
    clientX: number,
    clientY: number,
    rect: DOMRect | undefined | null,
    cornerSize: number,
    canCycle: boolean
  ): 'none' | 'left' | 'right' | 'corner' => {
    if (!rect || rect.width <= 0 || rect.height <= 0) return 'none';
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    if (x < 0 || y < 0 || x > rect.width || y > rect.height) return 'none';
    if (x >= rect.width - cornerSize && y <= cornerSize) return 'corner';
    if (canCycle && x <= rect.width * 0.28) return 'left';
    if (canCycle && x >= rect.width * 0.72) return 'right';
    return 'none';
  };

  const handleRemoveImage = () => {
    setImageRefError(null);
    const target = imageRefs[safeImageIndex];
    if (!target) return;
    pushLyricsHistory();
    trackMediaBlobUrl(target.url);
    const next = imageRefs.filter((_, i) => i !== safeImageIndex);
    setImageRefs(next);
    setArtworkModalEditingField(null);
    setSidebarImgHoverZone('none');
    setFullImgHoverZone('none');
    if (next.length === 0) {
      setActiveImageIndex(0);
      setArtworkModalOpen(false);
      artworkHoverTargetRef.current = null;
    } else {
      setActiveImageIndex(Math.min(safeImageIndex, next.length - 1));
    }
  };

  const handleAudioPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    clearFilePickerPending();
    const inputEl = e.currentTarget;
    const file = inputEl.files?.[0];
    window.setTimeout(() => {
      try {
        inputEl.value = '';
      } catch {}
    }, 0);
    if (!file) return;
    setAudioError(null);
    if (!isPreviewAudioFile(file)) {
      setAudioError('Please upload an audio file.');
      return;
    }
    pushLyricsHistory();
    const seq = ++mainAudioSeqRef.current;
    if (audioUrl) trackMediaBlobUrl(audioUrl);
    stopGaplessMainLoop();
    gaplessLoopRef.current.buffer = null;
    gaplessLoopRef.current.loadedUrl = null;
    const nextAudioUrl = trackMediaBlobUrl(URL.createObjectURL(file)) || URL.createObjectURL(file);
    setMainAudioFile(file);
    setAudioUrl(nextAudioUrl);
    setAudioName(file.name);
    setIsPlaying(false);
    setCurrentTime(0);
    setMainInstUserLockedVibe(false);
    setEditingMainInstVibe(false);
    setMainInstDetectedLyrics('');
    setMainInstWaveformPeaks([]);
    setMainInstWaveformData(null);
    setMainInstGridOriginSec(0);
    isManualGridOriginRef.current = false;
    mainAudioCompactRef.current = null;

    const fnMeta = parseAudioFilenameMetadata(file.name);
    setMainInstMeta(fnMeta);
    if (fnMeta.bpm !== null) {
      setDetectedBpm(fnMeta.bpm);
      if (bpmSourceRef.current !== 'manual') {
        const bpmStr = String(fnMeta.bpm);
        setBpmSource('auto');
        setManualBpmDraft(bpmStr);
        setPreview((prev) => ({ ...prev, manualBpm: bpmStr }));
      }
    }
    if (fnMeta.key) {
      setDetectedKey(fnMeta.key);
      if (keySourceRef.current !== 'manual') {
        setKeySource('auto');
        setManualKeyDraft(fnMeta.key);
        setPreview((prev) => ({ ...prev, manualKey: fnMeta.key }));
      }
    }

    // Yield 24ms so Android/Brave Beta finishes resuming the Activity & saves draft checkpoint BEFORE heavy decode
    await new Promise<void>((resolve) => window.setTimeout(resolve, 24));
    if (mainAudioSeqRef.current !== seq) return;
    void flushCloudRecoveryDraft();

    const decoded = await decodeAudioFileOnce(file);
    if (mainAudioSeqRef.current !== seq) return;
    const analysis = analyzeAudioBufferFast(decoded, file);
    const mainChanCap = isConstrainedMemoryBrowser() ? 4_000_000 : 12_000_000;
    const detailedWaveform = decoded
      ? extractDetailedWaveformFromAudioBuffer(decoded, 480, fnMeta.bpm, {
          skipOnsetGrid: false,
          maxChannelSamples: mainChanCap,
        })
      : null;
    await new Promise<void>((resolve) => window.setTimeout(resolve, 12));
    if (mainAudioSeqRef.current !== seq) return;
    const compact = await buildCompactAiAudioPayloadFromBuffer(file, decoded);
    if (mainAudioSeqRef.current !== seq) return;
    mainAudioCompactRef.current = compact;
    if (detailedWaveform) {
      setMainInstWaveformData(detailedWaveform);
      setMainInstWaveformPeaks(toMonoFallbackPeaks(detailedWaveform));
      if (detailedWaveform.durationSec > 0) setDuration((d) => (d > 0 ? d : detailedWaveform.durationSec));
    }

    const resolvedLocalBpm = fnMeta.bpm ?? analysis.estimatedBpm;
    const resolvedLocalKey = fnMeta.key || analysis.estimatedKey;
    setDetectedBpm(resolvedLocalBpm);
    setDetectedKey(resolvedLocalKey);
    if (detailedWaveform && resolvedLocalBpm && resolvedLocalBpm > 0) {
      setMainInstGridOriginSec(
        computeBpmGridOriginFromOnsets(
          detailedWaveform.kickOnsetEnv,
          detailedWaveform.snareOnsetEnv,
          detailedWaveform.onsetRateHz,
          resolvedLocalBpm,
          detailedWaveform.durationSec || duration || 100
        )
      );
    }
    const metaDescBits = [
      fnMeta.title ? `Title: ${fnMeta.title}` : '',
      fnMeta.mainProducer ? `prod. ${fnMeta.mainProducer}` : '',
    ].filter(Boolean);
    setDetectedInstVibe(
      metaDescBits.length ? `${metaDescBits.join(' · ')} · ${analysis.vibeSummary}` : analysis.vibeSummary
    );

    if (resolvedLocalBpm !== null && bpmSourceRef.current !== 'manual') {
      const bpmText = String(resolvedLocalBpm);
      setBpmSource('auto');
      setManualBpmDraft(bpmText);
      setPreview((prev) => ({ ...prev, manualBpm: bpmText }));
    }
    if (resolvedLocalKey && keySourceRef.current !== 'manual') {
      setKeySource('auto');
      setManualKeyDraft(resolvedLocalKey);
      setPreview((prev) => ({ ...prev, manualKey: resolvedLocalKey }));
    }

    if (compact?.audioBase64) {
      const telemetryHint = [
        analysis.vibeSummary,
        analysis.bpmCandidates?.length ? `DSP BPM candidates: [${analysis.bpmCandidates.join(', ')}]` : '',
        analysis.bpmConfidence ? `DSP BPM conf=${analysis.bpmConfidence}` : '',
        analysis.keyConfidence ? `DSP Key conf=${analysis.keyConfidence}` : '',
        fnMeta.bpm ? `Filename explicit BPM: ${fnMeta.bpm}` : '',
        fnMeta.key ? `Filename explicit Key: ${fnMeta.key}` : '',
        fnMeta.title ? `Filename Title: ${fnMeta.title}` : '',
        fnMeta.mainProducer ? `Filename Main Producer: ${fnMeta.mainProducer}` : '',
      ]
        .filter(Boolean)
        .join(' | ');
      fetch('/api/preview/analyze-audio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          audioBase64: compact.audioBase64,
          mimeType: compact.audioMimeType || 'audio/wav',
          fileName: file.name,
          localTelemetry: telemetryHint,
          filenameHints: fnMeta,
          isMainInstrumental: true,
        }),
      })
        .then(async (r) => (r.ok ? r.json() : null))
        .then((aiData) => {
          if (mainAudioSeqRef.current !== seq || !aiData) return;
          const aiBpm =
            typeof aiData.estimatedBpm === 'number' && aiData.estimatedBpm >= 40 && aiData.estimatedBpm <= 240
              ? Math.round(aiData.estimatedBpm)
              : null;
          const aiKey = typeof aiData.estimatedKey === 'string' ? aiData.estimatedKey.trim() : '';

          // Filename explicit BPM/Key wins 100%; otherwise fuse high-confidence DSP with Gemini listening
          const finalBpm =
            fnMeta.bpm !== null
              ? fnMeta.bpm
              : analysis.estimatedBpm !== null && analysis.bpmConfidence >= 0.45
              ? analysis.estimatedBpm
              : aiBpm ?? analysis.estimatedBpm;
          const finalKey =
            fnMeta.key
              ? fnMeta.key
              : analysis.estimatedKey && analysis.keyConfidence >= 0.55
              ? analysis.estimatedKey
              : aiKey || analysis.estimatedKey;

          if (finalBpm !== null) {
            setDetectedBpm(finalBpm);
            if (bpmSourceRef.current !== 'manual') {
              const bpmStr = String(finalBpm);
              setBpmSource('auto');
              setManualBpmDraft(bpmStr);
              setPreview((prev) => ({ ...prev, manualBpm: bpmStr }));
            }
            if (detailedWaveform && !isManualGridOriginRef.current) {
              const alignedOrigin = computeBpmGridOriginFromOnsets(
                detailedWaveform.kickOnsetEnv,
                detailedWaveform.snareOnsetEnv,
                detailedWaveform.onsetRateHz,
                finalBpm,
                detailedWaveform.durationSec || 100
              );
              const aiOrigin =
                typeof aiData.downbeatOffsetSec === 'number' && Number.isFinite(aiData.downbeatOffsetSec) && aiData.downbeatOffsetSec >= 0
                  ? aiData.downbeatOffsetSec
                  : null;
              setMainInstGridOriginSec(
                aiOrigin !== null && Math.abs(aiOrigin - alignedOrigin) <= 0.05 ? aiOrigin : alignedOrigin
              );
            }
          }
          if (finalKey) {
            setDetectedKey(finalKey);
            if (keySourceRef.current !== 'manual') {
              setKeySource('auto');
              setManualKeyDraft(finalKey);
              setPreview((prev) => ({ ...prev, manualKey: finalKey }));
            }
          }
          if (typeof aiData.detectedLyrics === 'string' && aiData.detectedLyrics.trim()) {
            setMainInstDetectedLyrics(aiData.detectedLyrics.trim());
          }
          if (typeof aiData.vibeSummary === 'string' && aiData.vibeSummary.trim()) {
            setDetectedInstVibe((prev) => (mainInstUserLockedVibe ? prev : aiData.vibeSummary.trim()));
          }
        })
        .catch(() => {});
    }
  };

  const handleRemoveAudio = () => {
    pushLyricsHistory();
    mainAudioSeqRef.current += 1;
    stopGaplessMainLoop();
    gaplessLoopRef.current.buffer = null;
    gaplessLoopRef.current.loadedUrl = null;
    gaplessLoopRef.current.tapDest = null;
    if (audioRef.current) audioRef.current.pause();
    if (audioUrl) trackMediaBlobUrl(audioUrl);
    setMainAudioFile(null);
    setAudioUrl(null);
    setAudioName('No instrumental loaded');
    setAudioError(null);
    setDetectedBpm(null);
    setDetectedKey('');
    setMainInstMeta(null);
    setMainInstDetectedLyrics('');
    setMainInstWaveformPeaks([]);
    setMainInstWaveformData(null);
    setMainInstGridOriginSec(0);
    isManualGridOriginRef.current = false;
    mainAudioCompactRef.current = null;
    setMainMarkers([]);
    setEditingMarkerId(null);
    setMainInstFullscreenOpen(false);
    if (bpmSourceRef.current === 'auto') {
      setBpmSource(null);
      setManualBpmDraft('');
      setPreview((prev) => ({ ...prev, manualBpm: '' }));
    }
    if (keySourceRef.current === 'auto') {
      setKeySource(null);
      setManualKeyDraft('');
      setPreview((prev) => ({ ...prev, manualKey: '' }));
    }
    setDetectedInstVibe('');
    setMainInstUserLockedVibe(false);
    setMainInstNotes('');
    setEditingMainInstVibe(false);
    setMainInstVibeDraft('');
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setLoopActive(false);
    setMainSelection(null);
    mainSelectionRef.current = null;
  };

  const seekMainAudioTo = (tSec: number, selectionOverride?: MainInstrumentalRangeSelection | null) => {
    const safeMax = durationRef.current > 0 ? durationRef.current : 100;
    const t = Math.max(0, Math.min(safeMax, Number(tSec) || 0));
    const activeSel = normalizeMainSelection(
      selectionOverride !== undefined ? selectionOverride : mainSelectionRef.current,
      safeMax
    );
    selectionSeekGuardRef.current = createSelectionSeekGuard(t, activeSel, safeMax);
    currentTimeRef.current = t;
    if (audioRef.current) {
      try {
        audioRef.current.currentTime = t;
      } catch {}
    }
    setCurrentTime(t);
    if (gaplessLoopRef.current.playing) {
      const reqSeq = ++mainPlayRequestSeqRef.current;
      startGaplessMainLoop(t, activeSel, reqSeq).catch(() => {});
    }
  };

  const handleMainSelectionChange = (nextSel: MainInstrumentalRangeSelection | null) => {
    const norm = normalizeMainSelection(nextSel, durationRef.current || 0);
    mainSelectionRef.current = norm;
    setMainSelection(norm);
  };

  const handleMainSelectionCommit = (
    nextSel: MainInstrumentalRangeSelection | null,
    clickTimeSec?: number
  ) => {
    const dur = durationRef.current || audioRef.current?.duration || 0;
    const norm = normalizeMainSelection(nextSel, dur);
    mainSelectionRef.current = norm;
    setMainSelection(norm);
    if (audioRef.current) {
      audioRef.current.loop = loopActiveRef.current && !norm;
    }

    const g = gaplessLoopRef.current;
    if (norm) {
      // Newly highlighted range: place playhead at selection start and immediately loop/play from there if currently playing
      seekMainAudioTo(norm.startSec, norm);
    } else {
      // Simple click on waveform clears highlight; seek to clicked position and seamlessly loop full track if Loop On
      selectionSeekGuardRef.current = null;
      const targetT = clickTimeSec !== undefined ? clickTimeSec : currentTimeRef.current;
      const safeMax = dur > 0 ? dur : 100;
      const clampedT = Math.max(0, Math.min(safeMax, Number(targetT) || 0));
      currentTimeRef.current = clampedT;
      if (audioRef.current) {
        try {
          audioRef.current.currentTime = clampedT;
        } catch {}
      }
      setCurrentTime(clampedT);
      if (g.playing) {
        const reqSeq = ++mainPlayRequestSeqRef.current;
        startGaplessMainLoop(clampedT, null, reqSeq).catch(() => {});
      }
    }
  };

  const getEffectiveGridBpm = (): number | null => {
    const raw = (manualBpmDraft.trim() || preview.manualBpm.trim() || (detectedBpm ? String(detectedBpm) : ''))
      .replace(/\s*bpm$/i, '')
      .trim();
    const num = Number(raw);
    return Number.isFinite(num) && num >= 30 && num <= 260 ? num : detectedBpm || null;
  };

  const computeOriginForBpm = (bpmVal: number): number => {
    const dw = mainInstWaveformData;
    if (!dw || !Number.isFinite(bpmVal) || bpmVal <= 0) return mainInstGridOriginSec || 0;
    return computeBpmGridOriginFromOnsets(
      dw.kickOnsetEnv,
      dw.snareOnsetEnv,
      dw.onsetRateHz,
      bpmVal,
      dw.durationSec || duration || 100
    );
  };

  const getMainLivePlaybackTime = useCallback((): number => {
    const g = gaplessLoopRef.current;
    if (g.playing && g.ctx && g.buffer) {
      const ctxAny = g.ctx as AudioContext & { outputLatency?: number; baseLatency?: number };
      const latency = Math.max(0, (ctxAny.outputLatency || 0) + (ctxAny.baseLatency || 0));
      const elapsed = Math.max(0, g.ctx.currentTime - g.startedAtCtxTime - latency);
      return computeGaplessLivePosition(g.startOffset, elapsed, g.loopStart, g.loopEnd || g.buffer.duration);
    }
    if (audioRef.current) {
      return audioRef.current.currentTime || 0;
    }
    return currentTimeRef.current;
  }, []);

  const handleAddMarkerAtPlayhead = () => {
    if (!audioUrl) return;
    pushLyricsHistory();
    const effBpm = getEffectiveGridBpm() || 120;
    const curPos = getMainLivePlaybackTime();
    const pos = bpmGridActive
      ? snapTimeToBpmGrid(curPos, duration || 100, effBpm, bpmGridDivision, mainInstGridOriginSec)
      : Math.max(0, Math.min(duration || curPos, curPos));
    const created: MainInstrumentalMarker = {
      id: `mkr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      timeSec: pos,
      title: '',
      promptText: '',
    };
    setMainMarkers((prev) => [...prev, created]);
  };

  const handleSnapGridToWhiteLine = () => {
    if (!audioUrl) return;
    pushLyricsHistory();
    const rawPos = getMainLivePlaybackTime();
    const maxSec = duration > 0 ? duration : rawPos;
    const pos = Math.max(0, Math.min(maxSec, rawPos));
    const nextOrigin = Number(pos.toFixed(5));
    const effBpm = getEffectiveGridBpm() || 120;
    const durMax = Math.max(maxSec, mainInstWaveformData?.durationSec || 0, 100);
    isManualGridOriginRef.current = true;
    setMainInstGridOriginSec(nextOrigin);
    setBpmGridActive(true);
    setMainMarkers((prev) =>
      prev.length === 0
        ? prev
        : prev.map((m) => ({
            ...m,
            timeSec: snapTimeToBpmGrid(m.timeSec, durMax, effBpm, bpmGridDivision, nextOrigin),
          }))
    );
  };

  const handleToggleBpmGrid = async () => {
    pushLyricsHistory();
    const nextActive = !bpmGridActive;
    setBpmGridActive(nextActive);
    if (!nextActive) return;

    const effBpm = getEffectiveGridBpm() || 120;
    const durMax = Math.max(duration || mainInstWaveformData?.durationSec || 0, 100);
    if (isManualGridOriginRef.current) {
      const originSnap = mainInstGridOriginSec || 0;
      setMainMarkers((prev) =>
        prev.length === 0
          ? prev
          : prev.map((m) => ({
              ...m,
              timeSec: snapTimeToBpmGrid(m.timeSec, durMax, effBpm, bpmGridDivision, originSnap),
            }))
      );
      return;
    }

    const localOrigin = computeOriginForBpm(effBpm);
    setMainInstGridOriginSec(localOrigin);
    setMainMarkers((prev) =>
      prev.length === 0
        ? prev
        : prev.map((m) => ({
            ...m,
            timeSec: snapTimeToBpmGrid(m.timeSec, durMax, effBpm, bpmGridDivision, localOrigin),
          }))
    );

    const compact = mainAudioCompactRef.current;
    const seqSnap = mainAudioSeqRef.current;
    if (compact?.audioBase64 && mainAudioFile) {
      setIsSyncingGrid(true);
      try {
        const res = await fetch('/api/preview/grid-bpm', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            audioBase64: compact.audioBase64,
            mimeType: compact.audioMimeType || 'audio/wav',
            fileName: mainAudioFile.name,
            enteredBpm: effBpm,
            localBpm: detectedBpm,
            localDownbeatOffsetSec: localOrigin,
            durationSec: duration || mainInstWaveformData?.durationSec || 0,
          }),
        });
        if (res.ok && mainAudioSeqRef.current === seqSnap && !isManualGridOriginRef.current) {
          const aiGrid = await res.json();
          if (typeof aiGrid?.downbeatOffsetSec === 'number' && Number.isFinite(aiGrid.downbeatOffsetSec) && aiGrid.downbeatOffsetSec >= 0) {
            const barSec = 240 / effBpm;
            const aiMod = aiGrid.downbeatOffsetSec % barSec;
            if (Math.abs(aiMod - localOrigin) <= 0.05) {
              setMainInstGridOriginSec(aiMod);
              setMainMarkers((prev) =>
                prev.length === 0
                  ? prev
                  : prev.map((m) => ({
                      ...m,
                      timeSec: snapTimeToBpmGrid(m.timeSec, durMax, effBpm, bpmGridDivision, aiMod),
                    }))
              );
            }
          }
        }
      } catch {
        // Non-fatal: DSP kick/snare peak phase lock remains active
      } finally {
        setIsSyncingGrid(false);
      }
    }
  };

  const handleChangeBpmGridDivision = (div: BpmGridDivision) => {
    if (div !== bpmGridDivision) pushLyricsHistory();
    setBpmGridDivision(div);
    if (bpmGridActive && !isManualGridOriginRef.current && mainInstWaveformData) {
      const effBpm = getEffectiveGridBpm() || 120;
      const origin = computeOriginForBpm(effBpm);
      setMainInstGridOriginSec(origin);
    }
  };

  const commitMainInstVibe = () => {
    const clean = mainInstVibeDraft.trim();
    if (clean && (clean !== detectedInstVibe || !mainInstUserLockedVibe)) {
      pushLyricsHistory();
      setDetectedInstVibe(clean);
      setMainInstUserLockedVibe(true);
      const parsed = parseBpmAndKeyFromVibeText(clean);
      if (parsed.bpm !== null) {
        setDetectedBpm(parsed.bpm);
        setMainInstGridOriginSec(computeOriginForBpm(parsed.bpm));
      }
      if (parsed.key) setDetectedKey(parsed.key);
    }
    setEditingMainInstVibe(false);
  };

  const commitRefVibe = (refId: string) => {
    const clean = refVibeDraft.trim();
    const targetRef = audioRefs.find((r) => r.id === refId);
    if (targetRef && (clean !== (targetRef.vibeSummary || '') || (clean === '' && !targetRef.userClearedVibe))) {
      pushLyricsHistory();
    }
    const parsed = clean ? parseBpmAndKeyFromVibeText(clean) : { bpm: null, key: '' };
    setAudioRefs((prev) =>
      prev.map((r) =>
        r.id === refId
          ? {
              ...r,
              vibeSummary: clean,
              userLockedVibe: true,
              userClearedVibe: clean === '',
              estimatedBpm: clean ? (parsed.bpm !== null ? parsed.bpm : r.estimatedBpm) : r.estimatedBpm,
              estimatedKey: clean ? (parsed.key || r.estimatedKey) : r.estimatedKey,
            }
          : r
      )
    );
    setEditingRefVibeId(null);
  };

  const getActiveExportTextExt = (fmt = exportTextFormat, custom = exportCustomExt): string => {
    if (fmt === 'custom') {
      const cleaned = String(custom || '').trim().replace(/^\.+/, '').replace(/[^A-Za-z0-9_-]/g, '');
      return cleaned || 'txt';
    }
    return String(fmt || 'txt').replace(/^\.+/, '').replace(/[^A-Za-z0-9_-]/g, '') || 'txt';
  };

  const openExportModal = () => {
    setContextMenu(null);
    if (editingSheetTitleId) {
      commitPreviewSheetTitle(editingSheetTitleId, sheetTitleDraft);
    }
    const liveTitle = (preview.title || titleDraft || '').trim();
    const songStem = sanitizeExportFilename(liveTitle, 'Untitled Song');
    const vis = visibleSheets.length ? visibleSheets : sheetsRef.current;
    const defaultExt = 'txt';
    const nextItems: ExportModalItem[] = [];

    for (const sh of vis) {
      const ta = sheetTextareaRefs.current[sh.id];
      const txt = ta ? ta.value || '' : sh.lyricsText || '';
      const disp = getSheetDisplayTitleText(sh);
      nextItems.push({
        id: `sheet:${sh.id}`,
        label: disp ? `Lyrics — ${disp}` : `Lyrics — Sheet ${sh.sheetNumber} (Blank Title)`,
        isText: true,
        include: true,
        format: defaultExt,
        filename: resolveSheetExportFilename(liveTitle, sh.sheetNumber, sh.title, defaultExt),
        nameEdited: false,
        sizeLabel: `${txt.length} chars`,
      });
    }

    if (audioUrl) {
      const instFilename = sanitizeExportFilename(audioName || 'Instrumental.wav', 'Instrumental.wav');
      nextItems.push({
        id: 'instrumental:audio',
        label: `Main Instrumental — ${instFilename}`,
        isText: false,
        include: true,
        format: '',
        filename: instFilename,
        nameEdited: false,
        sizeLabel: formatBytesLabel(mainAudioFile?.size),
      });
    }

    if (mainInstNotes.trim()) {
      const rawInstName = String(audioName || 'Main Instrumental');
      const dotIdx = rawInstName.lastIndexOf('.');
      const instStem = dotIdx > 0 ? rawInstName.slice(0, dotIdx) : rawInstName;
      nextItems.push({
        id: 'instrumental:notes',
        label: `Main Instrumental Notes (${instStem})`,
        isText: true,
        include: true,
        format: defaultExt,
        filename: `${sanitizeExportFilename(instStem, 'Main Instrumental')} - Notes.${defaultExt}`,
        nameEdited: false,
        sizeLabel: `${mainInstNotes.trim().length} chars`,
      });
    }

    audioRefs.forEach((ref, idx) => {
      const refFilename = sanitizeExportFilename(ref.name || `Reference_${idx + 1}.wav`, `Reference_${idx + 1}.wav`);
      nextItems.push({
        id: `ref:${ref.id}`,
        label: `Audio Reference #${idx + 1} — ${refFilename}`,
        isText: false,
        include: true,
        format: '',
        filename: refFilename,
        nameEdited: false,
        sizeLabel: formatBytesLabel(ref.file?.size),
      });
      if (ref.lyricsText?.trim()) {
        const dotIdx = refFilename.lastIndexOf('.');
        const refStem = dotIdx > 0 ? refFilename.slice(0, dotIdx) : refFilename;
        nextItems.push({
          id: `refnotes:${ref.id}`,
          label: `Reference #${idx + 1} Lyrics/Notes`,
          isText: true,
          include: true,
          format: defaultExt,
          filename: `${sanitizeExportFilename(refStem, `Reference ${idx + 1}`)} - Notes.${defaultExt}`,
          nameEdited: false,
          sizeLabel: `${ref.lyricsText.trim().length} chars`,
        });
      }
    });

    imageRefs.forEach((imgItem, idx) => {
      const imgFilename = sanitizeExportFilename(imgItem.name || `Artwork_${idx + 1}.png`, `Artwork_${idx + 1}.png`);
      const isCropped = Number(imgItem.crop?.zoom || 1) > 1.001;
      const croppedItemId = imageRefs.length === 1 ? 'image:artwork_cropped' : `imagecrop:${imgItem.id}`;
      const origItemId = imageRefs.length === 1 ? 'image:artwork' : `image:${imgItem.id}`;
      const croppedTitle = imageRefs.length > 1 ? `Album Artwork (1:1 Cropped) #${idx + 1}` : 'Album Artwork (1:1 Cropped)';
      const origTitle = imageRefs.length > 1 ? `Album Artwork (Original Uncropped) #${idx + 1}` : 'Album Artwork (Original Uncropped)';
      const baseTitle = imageRefs.length > 1 ? `Album Artwork #${idx + 1}` : 'Album Artwork';
      if (isCropped) {
        const dotIdx = imgFilename.lastIndexOf('.');
        const imgStem = dotIdx > 0 ? imgFilename.slice(0, dotIdx) : imgFilename;
        const croppedFilename = sanitizeExportFilename(`${imgStem} (Cropped).png`, `Artwork_${idx + 1} (Cropped).png`);
        nextItems.push({
          id: croppedItemId,
          label: `${croppedTitle} — ${croppedFilename}`,
          isText: false,
          include: true,
          format: '',
          filename: croppedFilename,
          nameEdited: false,
          sizeLabel: '1:1 PNG Lossless',
        });
        nextItems.push({
          id: origItemId,
          label: `${origTitle} — ${imgFilename}`,
          isText: false,
          include: false,
          format: '',
          filename: imgFilename,
          nameEdited: false,
          sizeLabel: formatBytesLabel(imgItem.file?.size),
        });
      } else {
        nextItems.push({
          id: origItemId,
          label: `${baseTitle} — ${imgFilename}`,
          isText: false,
          include: true,
          format: '',
          filename: imgFilename,
          nameEdited: false,
          sizeLabel: formatBytesLabel(imgItem.file?.size),
        });
      }
    });

    setExportMode('zip');
    setExportArchiveName(`${songStem}.zip`);
    setExportArchiveEdited(false);
    setExportTextFormat('txt');
    setExportCustomExt('');
    setExportItems(nextItems);
    setExportError(null);
    setExportModalOpen(true);
  };

  const saveBlobToDevice = async (
    blob: Blob,
    suggestedName: string,
    mimeType = 'application/octet-stream',
    allowPicker = true
  ) => {
    const winWithPicker = window as unknown as {
      showSaveFilePicker?: (opts: Record<string, unknown>) => Promise<{
        createWritable: () => Promise<{ write: (b: Blob) => Promise<void>; close: () => Promise<void> }>;
      }>;
    };
    if (allowPicker && typeof winWithPicker.showSaveFilePicker === 'function') {
      try {
        const extMatch = String(suggestedName || '').match(/(\.[A-Za-z0-9_-]{1,16})$/);
        const extSuffix = extMatch ? extMatch[1] : '';
        const pickerOpts: Record<string, unknown> = { suggestedName };
        if (extSuffix) {
          pickerOpts.types = [
            {
              description: extSuffix === '.zip' ? 'ZIP Archive' : 'Exported File',
              accept: { [mimeType.split(';')[0] || 'application/octet-stream']: [extSuffix] },
            },
          ];
        }
        const handle = await winWithPicker.showSaveFilePicker(pickerOpts);
        const writable = await handle.createWritable();
        await writable.write(blob);
        await writable.close();
        return;
      } catch (err) {
        if (err && typeof err === 'object' && 'name' in err && (err as { name: string }).name === 'AbortError') {
          throw err;
        }
      }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = suggestedName;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      a.remove();
      URL.revokeObjectURL(url);
    }, 1500);
  };

  const readPreviewAssetBytes = async (file?: File, url?: string | null): Promise<Uint8Array> => {
    if (file) {
      return new Uint8Array(await file.arrayBuffer());
    }
    if (url) {
      const resp = await fetch(url);
      if (resp.ok) return new Uint8Array(await resp.arrayBuffer());
    }
    return new Uint8Array(0);
  };

  const handleConfirmExportSession = async () => {
    const chosen = exportItems.filter((it) => it.include);
    if (chosen.length === 0) {
      setExportError('Please select at least one file to export.');
      return;
    }
    setExportError(null);
    const liveTitle = (preview.title || titleDraft || '').trim();
    const activeExt = getActiveExportTextExt();

    try {
      const builtFiles: { name: string; bytes: Uint8Array; mimeType: string }[] = [];
      for (const item of chosen) {
        if (item.id.startsWith('sheet:')) {
          const sid = item.id.slice('sheet:'.length);
          const sh = sheetsRef.current.find((s) => s.id === sid);
          if (!sh) continue;
          const ta = sheetTextareaRefs.current[sid];
          const txt = ta ? ta.value || '' : sh.lyricsText || '';
          const sheetExt = (item.filename.includes('.') ? item.filename.split('.').pop() : '') || item.format || activeExt;
          const labelTitle = isDefaultOrBlankSheetTitle(sh.title, sh.sheetNumber)
            ? liveTitle || `Sheet ${sh.sheetNumber}`
            : String(sh.title || '');
          const formatted = formatTextExportBytes(txt, sheetExt, labelTitle, liveTitle);
          builtFiles.push({
            name: sanitizeExportFilename(item.filename, `Sheet ${sh.sheetNumber}.${sheetExt}`),
            bytes: formatted.bytes,
            mimeType: formatted.mimeType,
          });
        } else if (item.id === 'instrumental:audio' && audioUrl) {
          const bytes = await readPreviewAssetBytes(mainAudioFile || undefined, audioUrl);
          builtFiles.push({
            name: sanitizeExportFilename(item.filename || audioName, 'Instrumental.wav'),
            bytes,
            mimeType: mainAudioFile?.type || 'application/octet-stream',
          });
        } else if (item.id === 'instrumental:notes' && mainInstNotes.trim()) {
          const nExt = (item.filename.includes('.') ? item.filename.split('.').pop() : '') || item.format || activeExt;
          const formatted = formatTextExportBytes(mainInstNotes, nExt, 'Main Instrumental Notes', liveTitle);
          builtFiles.push({
            name: sanitizeExportFilename(item.filename, `Main Instrumental - Notes.${nExt}`),
            bytes: formatted.bytes,
            mimeType: formatted.mimeType,
          });
        } else if (item.id.startsWith('ref:')) {
          const rid = item.id.slice('ref:'.length);
          const r = audioRefs.find((ref) => ref.id === rid);
          if (r) {
            const bytes = await readPreviewAssetBytes(r.file, r.url);
            builtFiles.push({
              name: sanitizeExportFilename(item.filename || r.name, 'Reference.wav'),
              bytes,
              mimeType: r.file?.type || 'application/octet-stream',
            });
          }
        } else if (item.id.startsWith('refnotes:')) {
          const rid = item.id.slice('refnotes:'.length);
          const r = audioRefs.find((ref) => ref.id === rid);
          if (r?.lyricsText?.trim()) {
            const nExt = (item.filename.includes('.') ? item.filename.split('.').pop() : '') || item.format || activeExt;
            const formatted = formatTextExportBytes(r.lyricsText, nExt, `${r.name} Notes`, liveTitle);
            builtFiles.push({
              name: sanitizeExportFilename(item.filename, `Reference Notes.${nExt}`),
              bytes: formatted.bytes,
              mimeType: formatted.mimeType,
            });
          }
        } else if (item.id === 'image:artwork_cropped' && imageRef) {
          const croppedBytes = await renderLosslessCroppedArtworkPngBytes(imageRef.url, artworkCrop);
          const fallbackBytes = croppedBytes || (await readPreviewAssetBytes(imageRef.file, imageRef.url));
          const fallbackMime = croppedBytes ? 'image/png' : imageRef.mimeType || imageRef.file?.type || 'application/octet-stream';
          builtFiles.push({
            name: sanitizeExportFilename(item.filename || 'Artwork (Cropped).png', 'Artwork (Cropped).png'),
            bytes: fallbackBytes,
            mimeType: fallbackMime,
          });
        } else if (item.id === 'image:artwork' && imageRef) {
          const bytes = await readPreviewAssetBytes(imageRef.file, imageRef.url);
          builtFiles.push({
            name: sanitizeExportFilename(item.filename || imageRef.name, 'Artwork.png'),
            bytes,
            mimeType: imageRef.mimeType || imageRef.file?.type || 'application/octet-stream',
          });
        } else if (item.id.startsWith('imagecrop:')) {
          const iid = item.id.slice('imagecrop:'.length);
          const found = imageRefs.find((im) => im.id === iid);
          if (found) {
            const croppedBytes = await renderLosslessCroppedArtworkPngBytes(found.url, found.crop);
            const fallbackBytes = croppedBytes || (await readPreviewAssetBytes(found.file, found.url));
            const fallbackMime = croppedBytes ? 'image/png' : found.mimeType || found.file?.type || 'application/octet-stream';
            builtFiles.push({
              name: sanitizeExportFilename(item.filename || 'Artwork (Cropped).png', 'Artwork (Cropped).png'),
              bytes: fallbackBytes,
              mimeType: fallbackMime,
            });
          }
        } else if (item.id.startsWith('image:')) {
          const iid = item.id.slice('image:'.length);
          const found = imageRefs.find((im) => im.id === iid);
          if (found) {
            const bytes = await readPreviewAssetBytes(found.file, found.url);
            builtFiles.push({
              name: sanitizeExportFilename(item.filename || found.name, 'Artwork.png'),
              bytes,
              mimeType: found.mimeType || found.file?.type || 'application/octet-stream',
            });
          }
        }
      }

      if (builtFiles.length === 0) {
        setExportError('No exportable data found for the selected items.');
        return;
      }

      if (exportMode === 'separate') {
        if (builtFiles.length === 1) {
          const f = builtFiles[0];
          const ab = f.bytes.slice().buffer;
          await saveBlobToDevice(new Blob([ab], { type: f.mimeType }), f.name, f.mimeType, true);
        } else {
          for (const f of builtFiles) {
            const ab = f.bytes.slice().buffer;
            await saveBlobToDevice(new Blob([ab], { type: f.mimeType }), f.name, f.mimeType, false);
          }
        }
        setExportModalOpen(false);
        return;
      }

      const cleanArchiveBase = sanitizeExportFilename(
        exportArchiveName.trim() || `${liveTitle || 'Untitled Song'}.zip`,
        'Untitled Song.zip'
      );
      const finalZipName = cleanArchiveBase.toLowerCase().endsWith('.zip')
        ? cleanArchiveBase
        : `${cleanArchiveBase}.zip`;
      const zipBytes = buildStandardZip(builtFiles.map((f) => ({ name: f.name, bytes: f.bytes })));
      const zipBlob = new Blob([zipBytes.slice().buffer], { type: 'application/zip' });
      await saveBlobToDevice(zipBlob, finalZipName, 'application/zip', true);
      setExportModalOpen(false);
    } catch (err) {
      if (err && typeof err === 'object' && 'name' in err && (err as { name: string }).name === 'AbortError') {
        return;
      }
      setExportError(err instanceof Error ? err.message : 'Export failed.');
    }
  };

  const cloudDiagnosticReport = useMemo(() => {
    return [
      'SongwriterAI Diagnostic Report (AI Studio Cloud Preview)',
      `Bundle Files: ${bundleFiles.length} (${totalBundleKb} KB)`,
      'Environment : Cloud Linux Sandbox (NOT Windows 11 target PC)',
      'Windows D:\\ : NOT RUN / BLOCKED in cloud preview',
      'Local LLM   : NOT RUN (requires Windows 127.0.0.1 + Qwen3-4B-Q4_K_M.gguf)',
      '',
      'Sandbox Checks:',
      ...TEST_LEDGER.map((t) => `  - ${t.category}: [${t.status}] ${t.evidence}`),
      '',
      'Note: Private lyrics and user audio filenames are excluded from this report.',
    ].join('\n');
  }, [bundleFiles.length, totalBundleKb]);

  const copyDiagnosticReport = async () => {
    await navigator.clipboard.writeText(cloudDiagnosticReport);
    setDiagCopied(true);
    setTimeout(() => setDiagCopied(false), 1800);
  };

  const copyFileContent = async () => {
    await navigator.clipboard.writeText(selectedContent);
    setCopiedPath(true);
    setTimeout(() => setCopiedPath(false), 1800);
  };

  const effectiveSetupWidth = Math.min(setupWidth, Math.max(195, Math.floor((viewportWidth || 1280) * 0.44)));

  const buildActiveAiSessionSnapshot = (): AiSessionSnapshotInput => ({
    sessionId: activeSessionRecord.sessionId,
    sessionName: activeSessionRecord.mode === 'saved' ? activeSessionRecord.sessionName : 'Untitled (Unsaved)',
    isSaved: activeSessionRecord.mode === 'saved',
    title: titleDraft || preview.title || '',
    bpm: manualBpmDraft || preview.manualBpm || (detectedBpm ? String(detectedBpm) : ''),
    musicalKey: manualKeyDraft || preview.manualKey || detectedKey || '',
    subject: preview.subject || '',
    perspective: preview.perspective || 'First person (I)',
    emotionalDirection: preview.emotionalDirection || '',
    emotionalIntensity: preview.emotionalIntensity || 'Medium',
    syllableTarget: preview.syllableTarget || 8,
    sheets: sheets.map((s) => ({
      id: s.id,
      sheetNumber: s.sheetNumber,
      title: s.title ?? null,
      lyricsText: s.lyricsText,
      lockedLines: s.lockedLines,
    })),
    mainInstrumental: {
      name: audioName || 'No instrumental loaded',
      vibe: detectedInstVibe || '',
      detectedLyrics: mainInstDetectedLyrics || '',
    },
    audioReferences: audioRefs.map((r) => ({
      id: r.id,
      name: r.name,
      vibeSummary: r.vibeSummary || '',
      estimatedBpm: r.estimatedBpm ?? null,
      estimatedKey: r.estimatedKey || '',
      lyricsText: r.lyricsText || '',
    })),
    imageReferences: imageRefs.map((im) => ({
      id: im.id,
      name: im.name,
      description: im.description || '',
      vibeSummary: im.vibeSummary || '',
    })),
    activeLyricists: activeLyricists.map((l) => ({
      id: l.id,
      name: l.name,
      personality: l.personality || l.styleNotes || '',
      voiceProfile: l.voiceProfile || '',
      referenceLyrics: (l.referenceLyrics || []).map((r) => ({
        title: r.title,
        text: r.text,
      })),
      audioFiles: (l.audioFiles || []).map((a) => ({
        title: a.title,
        fileName: a.fileName,
        durationSec: a.durationSec ?? null,
        transcript: a.transcript || '',
        vibeSummary: a.vibeSummary || '',
        notes: a.notes || '',
      })),
      imageFiles: (l.imageFiles || []).map((im) => ({
        title: im.title,
        fileName: im.fileName,
        note: im.note || '',
        vibeSummary: im.vibeSummary || '',
        ocrText: im.ocrText || '',
      })),
      videoFiles: (l.videoFiles || []).map((v) => ({
        title: v.title,
        fileName: v.fileName,
        durationSec: v.durationSec ?? null,
        hasAudio: v.hasAudio,
        transcript: v.transcript || '',
        note: v.note || '',
        vibeSummary: v.vibeSummary || '',
      })),
      hasProfilePicture: Boolean(l.profilePicture),
      profilePictureVibe: l.profilePicture?.vibeSummary || '',
    })),
    availablePlugins: [...BUILTIN_PRO_TOOLS_PLUGINS, ...osInstalledPlugins, ...browserLoadedPlugins].map((p) => ({
      id: p.id,
      name: p.name,
      category: p.category,
      format: p.format,
    })),
    dawSession: (dawStateSnapshotRef.current as unknown as AiSessionSnapshotInput['dawSession']) || null,
  });

  const executeStudioActionsInApp = async (actions: AiStudioAction[]): Promise<AiExecutedActionSummary[]> => {
    const results: AiExecutedActionSummary[] = [];
    const allPlugins: AudioPluginDescriptor[] = [
      ...BUILTIN_PRO_TOOLS_PLUGINS,
      ...osInstalledPlugins,
      ...browserLoadedPlugins,
    ];
    let dawWorking: DawSessionState | null = dawStateSnapshotRef.current
      ? (JSON.parse(JSON.stringify(dawStateSnapshotRef.current)) as DawSessionState)
      : null;
    let dawChanged = false;

    const ensureDawSession = (): DawSessionState => {
      if (dawWorking) return dawWorking;
      dawWorking = {
        sessionName: activeSessionRecord.mode === 'saved' ? activeSessionRecord.sessionName : 'Untitled',
        bpm: Number(manualBpmDraft || preview.manualBpm || detectedBpm) || 120,
        musicalKey: manualKeyDraft || preview.manualKey || detectedKey || 'C',
        sampleRate: activeSessionRecord.manifest.sampleRate || 48000,
        bitDepth: activeSessionRecord.manifest.bitDepth || 24,
        bufferSize: 512,
        theme: 'dark',
        viewMode: 'edit',
        narrowMix: false,
        showInsertsAE: true,
        showInsertsFJ: false,
        showSendsAE: true,
        showSendsFJ: false,
        showIO: true,
        buses: [{ id: 'bus-reverb', name: 'Bus 1-2 (Reverb)', width: 'stereo' }],
        tracks: [],
        memoryLocations: [],
      };
      return dawWorking;
    };

    const makeEmptyDawInserts = (): DawInsertSlot[] =>
      ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'].map((lbl, idx) => ({
        slotIndex: idx,
        slotLabel: lbl,
        plugin: null,
        format: 'stereo',
        bypassed: false,
        params: { ...DEFAULT_PLUGIN_PARAMS },
      }));

    for (const act of actions) {
      try {
        if (act.type === 'set_lyrics') {
          const targetNum = Number(act.sheetNumber) || 1;
          setSheets((prev) =>
            prev.map((s) => (s.sheetNumber === targetNum ? { ...s, lyricsText: String(act.text || '') } : s))
          );
          results.push({ type: act.type, summary: `Updated Sheet ${targetNum} lyrics`, ok: true });
        } else if (act.type === 'append_lyrics') {
          const targetNum = Number(act.sheetNumber) || 1;
          const addText = String(act.text || '');
          setSheets((prev) =>
            prev.map((s) =>
              s.sheetNumber === targetNum
                ? { ...s, lyricsText: `${s.lyricsText}${s.lyricsText.trim() ? '\n\n' : ''}${addText}` }
                : s
            )
          );
          results.push({ type: act.type, summary: `Appended lyrics to Sheet ${targetNum}`, ok: true });
        } else if (act.type === 'replace_lyrics') {
          const targetNum = Number(act.sheetNumber) || 1;
          setSheets((prev) =>
            prev.map((s) =>
              s.sheetNumber === targetNum
                ? { ...s, lyricsText: s.lyricsText.split(act.find).join(act.replace) }
                : s
            )
          );
          results.push({ type: act.type, summary: `Edited text on Sheet ${targetNum}`, ok: true });
        } else if (act.type === 'update_brief') {
          if (typeof act.title === 'string') setTitleDraft(act.title);
          setPreview((prev) => ({
            ...prev,
            ...(typeof act.title === 'string' ? { title: act.title } : {}),
            ...(typeof act.subject === 'string' ? { subject: act.subject } : {}),
            ...(typeof act.perspective === 'string' ? { perspective: act.perspective } : {}),
            ...(typeof act.emotionalDirection === 'string' ? { emotionalDirection: act.emotionalDirection } : {}),
            ...(act.emotionalIntensity === 'Low' || act.emotionalIntensity === 'Medium' || act.emotionalIntensity === 'High'
              ? { emotionalIntensity: act.emotionalIntensity }
              : {}),
            ...(typeof act.syllableTarget === 'number' ? { syllableTarget: act.syllableTarget } : {}),
          }));
          results.push({ type: act.type, summary: 'Updated Song Setup brief', ok: true });
        } else if (act.type === 'update_bpm_key') {
          if (act.bpm !== undefined && act.bpm !== '') {
            const bpmStr = String(act.bpm);
            setManualBpmDraft(bpmStr);
            setPreview((prev) => ({ ...prev, manualBpm: bpmStr }));
            const bpmNum = Number(bpmStr);
            if (Number.isFinite(bpmNum) && bpmNum > 0) {
              ensureDawSession().bpm = bpmNum;
              dawChanged = true;
            }
          }
          if (typeof act.musicalKey === 'string' && act.musicalKey.trim()) {
            setManualKeyDraft(act.musicalKey.trim());
            setPreview((prev) => ({ ...prev, manualKey: act.musicalKey!.trim() }));
            ensureDawSession().musicalKey = act.musicalKey.trim();
            dawChanged = true;
          }
          results.push({ type: act.type, summary: 'Updated BPM/Key', ok: true });
        } else if (act.type === 'update_main_inst_notes') {
          if (typeof act.notes === 'string') setMainInstNotes(act.notes);
          if (typeof act.vibe === 'string') setDetectedInstVibe(act.vibe);
          results.push({ type: act.type, summary: 'Updated Main Instrumental notes', ok: true });
        } else if (act.type === 'daw_create_track') {
          const daw = ensureDawSession();
          const existing = daw.tracks.find((t) => t.name.toLowerCase() === act.name.toLowerCase());
          if (!existing) {
            const newTrack: DawTrack = {
              id: `trk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
              name: act.name,
              type: act.trackType || 'audio',
              channelFormat: act.channelFormat || 'stereo',
              color: act.color || '#3b82f6',
              heightPx: 92,
              inputSource: act.trackType === 'instrument' ? 'midi:all' : 'mic:1',
              midiInputPort: 'all',
              instrumentPreset: 'piano',
              outputBusId: 'master',
              volumeDb: typeof act.volumeDb === 'number' ? act.volumeDb : 0,
              pan: typeof act.pan === 'number' ? act.pan : 0,
              panRight: 1,
              muted: false,
              solo: false,
              soloSafe: false,
              recordArm: false,
              recordSafe: false,
              inputMonitor: false,
              inserts: makeEmptyDawInserts(),
              sends: [],
              clips: [],
            };
            daw.tracks.push(newTrack);
            dawChanged = true;
            results.push({ type: act.type, summary: `Created DAW track "${act.name}"`, ok: true });
          } else {
            results.push({ type: act.type, summary: `Track "${act.name}" already exists`, ok: true });
          }
        } else if (act.type === 'daw_add_plugin') {
          const daw = ensureDawSession();
          const trk = daw.tracks.find((t) => t.name.toLowerCase() === act.trackName.toLowerCase());
          if (!trk) {
            results.push({ type: act.type, summary: `Track "${act.trackName}" not found`, ok: false });
            continue;
          }
          const query = act.pluginName.toLowerCase();
          const foundPlugin =
            allPlugins.find((p) => p.name.toLowerCase() === query) ||
            allPlugins.find((p) => p.name.toLowerCase().includes(query) || p.category.toLowerCase().includes(query));
          if (!foundPlugin) {
            results.push({ type: act.type, summary: `Plugin "${act.pluginName}" not found`, ok: false });
            continue;
          }
          if (!Array.isArray(trk.inserts) || trk.inserts.length === 0) trk.inserts = makeEmptyDawInserts();
          const targetSlot =
            typeof act.slotIndex === 'number' && act.slotIndex >= 0 && act.slotIndex < trk.inserts.length
              ? trk.inserts[act.slotIndex]
              : trk.inserts.find((sl) => !sl.plugin) || trk.inserts[0];
          targetSlot.plugin = foundPlugin;
          targetSlot.bypassed = Boolean(act.bypassed);
          targetSlot.params = { ...DEFAULT_PLUGIN_PARAMS, ...(targetSlot.params || {}), ...(act.params || {}) };
          dawChanged = true;
          results.push({
            type: act.type,
            summary: `Inserted ${foundPlugin.name} on "${trk.name}" (Slot ${targetSlot.slotLabel})`,
            ok: true,
          });
        } else if (act.type === 'daw_update_plugin') {
          const daw = ensureDawSession();
          const trk = daw.tracks.find((t) => t.name.toLowerCase() === act.trackName.toLowerCase());
          const slot = trk?.inserts.find(
            (sl) =>
              (typeof act.slotIndex === 'number' && sl.slotIndex === act.slotIndex) ||
              (act.pluginName && sl.plugin?.name.toLowerCase().includes(act.pluginName.toLowerCase()))
          );
          if (!slot) {
            results.push({ type: act.type, summary: `Plugin slot not found on "${act.trackName}"`, ok: false });
            continue;
          }
          if (typeof act.bypassed === 'boolean') slot.bypassed = act.bypassed;
          if (act.params) slot.params = { ...slot.params, ...act.params };
          dawChanged = true;
          results.push({ type: act.type, summary: `Updated plugin on "${trk!.name}"`, ok: true });
        } else if (act.type === 'daw_update_track') {
          const daw = ensureDawSession();
          const trk = daw.tracks.find((t) => t.name.toLowerCase() === act.trackName.toLowerCase());
          if (!trk) {
            results.push({ type: act.type, summary: `Track "${act.trackName}" not found`, ok: false });
            continue;
          }
          if (typeof act.newName === 'string' && act.newName.trim()) trk.name = act.newName.trim();
          if (typeof act.volumeDb === 'number') trk.volumeDb = Math.max(-60, Math.min(12, act.volumeDb));
          if (typeof act.pan === 'number') trk.pan = Math.max(-1, Math.min(1, act.pan));
          if (typeof act.muted === 'boolean') trk.muted = act.muted;
          if (typeof act.solo === 'boolean') trk.solo = act.solo;
          dawChanged = true;
          results.push({ type: act.type, summary: `Updated track "${trk.name}"`, ok: true });
        }
      } catch (e) {
        results.push({
          type: act.type,
          summary: `Failed ${act.type}: ${e instanceof Error ? e.message : String(e)}`,
          ok: false,
        });
      }
    }

    if (dawChanged && dawWorking) {
      dawStateSnapshotRef.current = dawWorking;
      setLoadedDawSession(dawWorking);
      setSessionLoadToken((t) => t + 1);
      setDawDirtyTick((t) => t + 1);
    }
    return results;
  };

  const runLyricsVoiceTurn = async (spokenText: string): Promise<string> => {
    const clean = spokenText.trim();
    if (!clean) return '';
    const snap = buildActiveAiSessionSnapshot();
    const effectiveSettings = normalizeAiSessionModelSettings(aiWorkspaceModelSettings);
    const taskHint = detectAiTaskKindFromPrompt(clean, { mode: effectiveSettings.mode });
    const resolvedModel = resolveOptimalAiModelForTask(taskHint, effectiveSettings);
    const sessionMemoryPrompt = formatSessionMemoryForPrompt(loadCloudSessionMemory(snap.sessionId));
    const fullSnapshotText = [buildAiSessionSnapshotText(snap), sessionMemoryPrompt]
      .filter(Boolean)
      .join('\n\n');

    const resp = await fetch('/api/ai/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: clean,
        history: lyricsVoiceHistoryRef.current.slice(-12),
        sessionSnapshotText: fullSnapshotText,
        activeSlots: effectiveSettings,
        modelSettings: effectiveSettings,
        taskHint,
        model: resolvedModel,
        voiceId: lyricsVoiceSettings.voiceId,
        voicePersonality: lyricsVoiceSettings.personalityInstructions,
        voiceCallMode: true,
        availablePlugins: snap.availablePlugins || [],
        temporaryChat: false,
      }),
    });
    const data = await resp.json().catch(() => ({}));
    const assistantText =
      data.assistantText || data.error || 'Could not reach the AI service right now.';
    lyricsVoiceHistoryRef.current = [
      ...lyricsVoiceHistoryRef.current,
      { role: 'user' as const, content: clean },
      { role: 'assistant' as const, content: assistantText },
    ].slice(-16);

    updateCloudSessionMemory(snap.sessionId, clean, assistantText, false);
    if (Array.isArray(data.studioActions) && data.studioActions.length > 0) {
      await executeStudioActionsInApp(data.studioActions as AiStudioAction[]);
    }
    return assistantText;
  };

  return (
    <div
      className={`${
        activeTab === 'studio' || activeTab === 'ai' || (activeTab === 'preview' && isPreviewViewportLocked)
          ? 'h-dvh max-h-dvh overflow-hidden'
          : 'min-h-screen'
      } bg-[#0e0e10] text-zinc-50 flex flex-col`}
    >
      {/* Compact Dark Top Bar — visible ONLY inside AI Studio / Antigravity / dev preview hosts */}
      {isPreviewHost && (
        <header className="h-11 border-b border-zinc-800 bg-[#141417] px-4 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <span className="text-sm font-bold tracking-tight text-zinc-50 whitespace-nowrap">
              AI Songwriter Studio
            </span>
            <nav className="flex items-center gap-1.5 px-1.5 py-1 overflow-x-auto select-none">
              {topbarTabOrder.map((id) => {
                if (id === 'setup') {
                  if (activeTab !== 'preview') return null;
                  return (
                    <button
                      key="setup"
                      ref={(el) => {
                        topbarBtnRefs.current.setup = el;
                      }}
                      data-topbar-reorder-id="setup"
                      type="button"
                      aria-expanded={setupOpen}
                      onPointerDown={(e) => {
                        if (e.button !== 0) return;
                        topbarDragRef.current = { id: 'setup', startX: e.clientX, moved: false };
                        setDraggingTopbarId('setup');
                      }}
                      onClick={(e) => {
                        if (topbarSuppressClickRef.current === 'setup') {
                          e.preventDefault();
                          topbarSuppressClickRef.current = null;
                          return;
                        }
                        if (setupOpen && setupAsideRef.current) {
                          setupScrollTopRef.current = setupAsideRef.current.scrollTop;
                        }
                        setSetupOpen((v) => !v);
                      }}
                      className={`px-2.5 py-1 text-xs font-semibold rounded whitespace-nowrap shrink-0 transition-all duration-150 ${
                        draggingTopbarId === 'setup'
                          ? 'cursor-grabbing scale-[1.03] opacity-90 z-10'
                          : 'cursor-grab active:cursor-grabbing'
                      } ${
                        setupOpen
                          ? 'bg-zinc-800 border border-zinc-700 text-zinc-200 hover:bg-zinc-800 hover:border-zinc-500 hover:text-zinc-50'
                          : 'text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 border border-transparent'
                      }`}
                    >
                      {setupOpen ? 'Hide Setup' : 'Setup'}
                    </button>
                  );
                }
                if (id === 'protools') {
                  return (
                    <button
                      key="protools"
                      ref={(el) => {
                        topbarBtnRefs.current.protools = el;
                      }}
                      data-topbar-reorder-id="protools"
                      type="button"
                      data-testid="header-protools-launch-btn"
                      aria-label="Pro Tools 2021 Side-by-Side Workspace Snap"
                      title="Pro Tools"
                      onPointerDown={(e) => {
                        if (e.button !== 0) return;
                        topbarDragRef.current = { id: 'protools', startX: e.clientX, moved: false };
                        setDraggingTopbarId('protools');
                      }}
                      onClick={(e) => {
                        if (topbarSuppressClickRef.current === 'protools') {
                          e.preventDefault();
                          topbarSuppressClickRef.current = null;
                          return;
                        }
                        setProToolsCompanion((prev) => {
                          if (prev.panelOpen) {
                            return {
                              ...prev,
                              panelOpen: false,
                              minimized: false,
                            };
                          }
                          void fetch('/api/protools/launch', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ sessionId: activeSessionRecord.sessionId }),
                          }).catch(() => {});
                          return {
                            ...prev,
                            panelOpen: true,
                            minimized: false,
                          };
                        });
                      }}
                      className={`inline-flex items-center justify-center px-1.5 py-0.5 rounded shrink-0 transition-all duration-150 focus:outline-none ${
                        draggingTopbarId === 'protools'
                          ? 'cursor-grabbing scale-[1.03] opacity-90 z-10'
                          : 'cursor-grab active:cursor-grabbing'
                      } ${
                        proToolsCompanion.panelOpen
                          ? 'bg-zinc-800 border border-zinc-700 hover:bg-zinc-800 hover:border-zinc-500'
                          : 'bg-transparent border border-transparent hover:bg-zinc-800'
                      }`}
                    >
                      <img
                        src="/assets/magic_wand_icon.svg"
                        alt="Pro Tools"
                        draggable={false}
                        className={`w-6 h-6 object-contain block shrink-0 transition-all duration-150 ${
                          proToolsCompanion.panelOpen
                            ? 'opacity-100 brightness-110'
                            : 'opacity-80 hover:opacity-100'
                        }`}
                      />
                    </button>
                  );
                }
                const label = id === 'preview' ? 'Lyrics' : id === 'studio' ? 'Studio' : 'AI';
                return (
                  <button
                    key={id}
                    ref={(el) => {
                      topbarBtnRefs.current[id] = el;
                    }}
                    data-topbar-reorder-id={id}
                    type="button"
                    onPointerDown={(e) => {
                      if (e.button !== 0) return;
                      topbarDragRef.current = { id, startX: e.clientX, moved: false };
                      setDraggingTopbarId(id);
                    }}
                    onClick={(e) => {
                      if (topbarSuppressClickRef.current === id) {
                        e.preventDefault();
                        topbarSuppressClickRef.current = null;
                        return;
                      }
                      setActiveTab(id);
                    }}
                    className={`px-2.5 py-1 text-xs font-semibold rounded whitespace-nowrap shrink-0 transition-all duration-150 ${
                      draggingTopbarId === id
                        ? 'cursor-grabbing scale-[1.03] opacity-90 z-10'
                        : 'cursor-grab active:cursor-grabbing'
                    } ${
                      activeTab === id
                        ? 'bg-zinc-800 text-zinc-50 border border-zinc-700 hover:bg-zinc-800 hover:border-zinc-500'
                        : 'text-zinc-400 border border-transparent hover:text-zinc-100 hover:bg-zinc-800'
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
              {(
                [
                  ['setup', 'Setup & Downloads'],
                  ['tests', 'Tests & Diagnostics'],
                  ['files', 'Source Files'],
                ] as [MainTab, string][]
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  title={
                    id === 'setup'
                      ? 'Open local Windows setup and downloads'
                      : id === 'tests'
                      ? 'Run app checks and view diagnostics'
                      : 'Browse app source files'
                  }
                  onClick={() => setActiveTab(id)}
                  className={`px-2.5 py-1 text-xs font-semibold rounded whitespace-nowrap shrink-0 cursor-pointer transition-colors duration-150 ${
                    activeTab === id
                      ? 'bg-zinc-800 text-zinc-50 border border-zinc-700 hover:border-zinc-500'
                      : 'text-zinc-400 border border-transparent hover:text-zinc-100 hover:bg-zinc-800'
                  }`}
                >
                  {label}
                </button>
              ))}
            </nav>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              title="Open Sessions Dashboard"
              onClick={() => {
                setRecentSessionsList(listRecentCloudSessions());
                setDashboardTab('recent');
                setDashboardOpen(true);
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold text-zinc-200 bg-[#232329] hover:bg-[#3a6ea5] border border-zinc-700 rounded-sm whitespace-nowrap cursor-pointer"
            >
              <FolderOpen className="w-3.5 h-3.5" />
              <span>Sessions</span>
            </button>
            <a
              href="/api/export-source-review"
              className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1 text-xs font-semibold text-zinc-200 bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 rounded whitespace-nowrap"
            >
              <FileText className="w-3.5 h-3.5" />
              <span>Source Review (.txt)</span>
            </a>
            <a
              href="/api/download-bundle"
              className="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-semibold text-zinc-950 bg-zinc-100 hover:bg-zinc-200 rounded whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Download Bundle (.zip)</span>
            </a>
          </div>
        </header>
      )}

      {/* Honest Cloud Preview Boundary Strip — visible ONLY on Setup & Downloads, Tests & Diagnostics, or Source Files */}
      {shouldShowCloudPreviewStrip(activeTab, isPreviewHost) && (
        <div className="border-b border-zinc-800 bg-[#121215] px-4 py-1.5 text-xs text-zinc-400 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <span>
            <strong className="text-zinc-200">Cloud Preview:</strong> Local Windows{' '}
            <code className="text-zinc-300">127.0.0.1</code> backend and{' '}
            <code className="text-zinc-300">D:\SongwriterAI</code> are disconnected here. Right-click lyrics or use the bottom{' '}
            <code className="text-zinc-300">+ Lyricist</code> bar to preview the workflow.
          </span>
          <span className="font-mono tabular-nums text-[11px] text-zinc-500">
            Target: Win 11 x64 · i7-8700 · 32 GB RAM · D:\SongwriterAI
          </span>
        </div>
      )}

      {/* TAB 1: STUDIO PREVIEW (Suno-inspired centered lyrics + bottom Lyricist dropdown bar + right-click menu) */}
      {activeTab === 'preview' && (
        <div
          className={
            lyricsPreviewFullscreen
              ? 'fixed inset-0 z-50 bg-[#0e0e10] flex flex-col min-h-0 overflow-hidden'
              : `flex-1 flex flex-col min-h-0 ${isPreviewViewportLocked ? 'overflow-hidden' : ''} relative`
          }
        >
          <LyricsTopMenuBar
            activeRecord={activeSessionRecord}
            autoSaveEnabled={autoSaveEnabled}
            syllableCounterEnabled={syllableCounterEnabled}
            rhymeHelperEnabled={rhymeHelperEnabled}
            spellCheckEnabled={spellCheckEnabled}
            fontSizeMode={fontSizeMode}
            activeLyricsText={
              sheets.find((s) => s.id === activeSheetId)?.lyricsText || sheets[0]?.lyricsText || ''
            }
            rhymeSessionContext={{
              brief: {
                title: (preview.title || titleDraft || '').trim(),
                subject: preview.subject,
                perspective: preview.perspective,
                emotionalDirection: preview.emotionalDirection,
                emotionalIntensity: preview.emotionalIntensity,
                syllableTarget: preview.syllableTarget,
              },
              sheets: sheets.map((s) => ({
                sheetNumber: s.sheetNumber,
                title: s.title || undefined,
                lyricsText: s.lyricsText,
                isActive: s.id === activeSheetId,
              })),
              instrumental: {
                displayName: audioUrl ? audioName : 'None uploaded',
                bpm: (manualBpmDraft.trim() || preview.manualBpm.trim() || (detectedBpm ? String(detectedBpm) : '')).trim(),
                musicalKey: (manualKeyDraft.trim() || preview.manualKey.trim() || detectedKey || '').trim(),
                vibeSummary: detectedInstVibe,
                notes: mainInstNotes,
                detectedLyrics: mainInstDetectedLyrics,
                markers: mainMarkers.map((m) => ({
                  title: m.title,
                  promptText: m.promptText,
                })),
              },
              audioReferences: audioRefs.map((r) => ({
                name: r.name,
                vibeSummary: r.vibeSummary,
                bpm: r.estimatedBpm ?? null,
                musicalKey: r.estimatedKey || '',
                detectedLyrics: r.detectedLyrics || '',
                notes: r.lyricsText || '',
              })),
              imageReferences: imageRefs.map((img, idx) => ({
                name: img.name,
                description: img.description,
                vibeSummary: img.vibeSummary,
                regionNotes: img.regionNotes
                  ? Object.entries(img.regionNotes)
                      .filter(([, v]) => Boolean(v && v.trim()))
                      .map(([k, v]) => `${k}: ${v.trim()}`)
                      .join('; ')
                  : '',
                isCurrentlyDisplayed: idx === safeImageIndex,
              })),
              activeLyricists: activeLyricists.map((l) => ({
                name: l.name,
                personality: l.personality,
                voiceProfile: l.voiceProfile,
                sampleLyrics: l.sampleLyrics,
              })),
            }}
            findReplaceOpen={findReplaceOpen}
            onSetFindReplaceOpen={setFindReplaceOpen}
            onOpenDashboard={(tab = 'recent') => {
              setRecentSessionsList(listRecentCloudSessions());
              setDashboardTab(tab);
              setDashboardOpen(true);
            }}
            onSaveSession={() => void triggerGlobalSave()}
            onSaveAsSession={() => setSaveModalMode('save_as')}
            onExportLyricsTxt={openExportModal}
            onExportLyricsPdf={() => {
              const title = (preview.title || titleDraft || '').trim() || activeSessionRecord.sessionName || 'Untitled Song';
              const bytes = buildCloudLyricsPdfBytes({
                songTitle: title,
                bpm: manualBpmDraft || preview.manualBpm || (detectedBpm ? String(detectedBpm) : ''),
                musicalKey: manualKeyDraft || preview.manualKey || detectedKey || '',
                sheets: (visibleSheets.length ? visibleSheets : sheets).map((s) => ({
                  sheetNumber: s.sheetNumber,
                  title: s.title,
                  lyricsText: s.lyricsText,
                })),
              });
              const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
              void saveBlobToDevice(
                new Blob([ab], { type: 'application/pdf' }),
                `${sanitizeFolderName(title, 'Lyrics')}.pdf`,
                'application/pdf'
              );
            }}
            onUndo={handleUndo}
            onRedo={handleRedo}
            onEditAction={(op) => {
              const targetId = resolveTargetSheetId();
              const ta = sheetTextareaRefs.current[targetId];
              const sheet = sheetsRef.current.find((s) => s.id === targetId);
              if (!sheet) return;
              const val = ta ? ta.value : sheet.lyricsText;
              const sStart = ta && Number.isFinite(ta.selectionStart) ? ta.selectionStart : 0;
              const sEnd = ta && Number.isFinite(ta.selectionEnd) ? ta.selectionEnd : val.length;
              if (op === 'select_all') {
                if (ta) {
                  ta.focus();
                  ta.setSelectionRange(0, val.length);
                }
                return;
              }
              if (op === 'copy') {
                const chosen = sEnd > sStart ? val.slice(sStart, sEnd) : val;
                void writePreviewClipboard(chosen);
                return;
              }
              if (op === 'cut') {
                const cutStart = sEnd > sStart ? sStart : 0;
                const cutEnd = sEnd > sStart ? sEnd : val.length;
                const chosen = val.slice(cutStart, cutEnd);
                void writePreviewClipboard(chosen);
                pushSheetsHistory();
                const nextTxt = val.slice(0, cutStart) + val.slice(cutEnd);
                setSheets((prev) => prev.map((s) => (s.id === targetId ? { ...s, lyricsText: nextTxt } : s)));
                return;
              }
              if (op === 'paste') {
                const applyPaste = (pasteTxt: string) => {
                  if (!pasteTxt) return;
                  pushSheetsHistory();
                  const nextTxt = val.slice(0, sStart) + pasteTxt + val.slice(sEnd);
                  setSheets((prev) => prev.map((s) => (s.id === targetId ? { ...s, lyricsText: nextTxt } : s)));
                };
                if (navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
                  navigator.clipboard
                    .readText()
                    .then((txt) => applyPaste(txt || internalClipboard))
                    .catch(() => applyPaste(internalClipboard));
                } else {
                  applyPaste(internalClipboard);
                }
              }
            }}
            onFindReplaceApply={(findTxt, replTxt, replaceAll) => {
              if (!findTxt) return 0;
              const targetId = resolveTargetSheetId();
              const sheet = sheetsRef.current.find((s) => s.id === targetId);
              if (!sheet) return 0;
              const src = sheet.lyricsText || '';
              if (replaceAll) {
                const parts = src.split(findTxt);
                const count = Math.max(0, parts.length - 1);
                if (count > 0) {
                  pushSheetsHistory();
                  setSheets((prev) =>
                    prev.map((s) => (s.id === targetId ? { ...s, lyricsText: parts.join(replTxt) } : s))
                  );
                }
                return count;
              }
              const idx = src.indexOf(findTxt);
              if (idx === -1) return 0;
              pushSheetsHistory();
              const nextTxt = src.slice(0, idx) + replTxt + src.slice(idx + findTxt.length);
              setSheets((prev) =>
                prev.map((s) => (s.id === targetId ? { ...s, lyricsText: nextTxt } : s))
              );
              return 1;
            }}
            onSaveLyricSnapshot={() => void triggerGlobalSave()}
            onToggleAutoSave={() => {
              const next = !autoSaveEnabled;
              setAutoSaveEnabled(next);
              updateSessionPreferences({ autoSaveEnabled: next });
            }}
            onToggleSyllableCounter={() => setSyllableCounterEnabled((v) => !v)}
            onToggleRhymeHelper={() => setRhymeHelperEnabled((v) => !v)}
            onToggleSpellCheck={() => handleToggleSpellCheck(!spellCheckEnabled)}
            onSetFontSizeMode={setFontSizeMode}
            onInsertRhymeWord={(word) => {
              const targetId = resolveTargetSheetId();
              const sheet = sheetsRef.current.find((s) => s.id === targetId);
              const ta = sheetTextareaRefs.current[targetId];
              if (!sheet) return;
              const val = ta ? ta.value : sheet.lyricsText || '';
              const pos = ta && Number.isFinite(ta.selectionEnd) ? ta.selectionEnd : val.length;
              const needSpace = pos > 0 && !/[\s\n]$/.test(val.slice(0, pos));
              const insert = `${needSpace ? ' ' : ''}${word}`;
              pushSheetsHistory();
              const nextTxt = val.slice(0, pos) + insert + val.slice(pos);
              setSheets((prev) => prev.map((s) => (s.id === targetId ? { ...s, lyricsText: nextTxt } : s)));
            }}
            onOpenPreferences={() => setPrefsModalOpen(true)}
            onOpenAudioSetup={() => setActiveTab('studio')}
            onOpenAiSetup={() => setCowriterDropdownOpen(true)}
            onOpenShortcutsHelp={() => setShortcutsModalOpen(true)}
            onOpenFolderInspector={() => setFolderInspectorOpen(true)}
            onOpenDiagnostics={() => setActiveTab('tests')}
            rhymeAlignRightPx={setupOpen && !lyricsPreviewFullscreen ? effectiveSetupWidth - 11 : null}
          />
          <div
            className={`flex-1 grid min-h-0 ${
              isPreviewViewportLocked || lyricsPreviewFullscreen ? 'overflow-hidden' : ''
            } relative`}
            style={{
              gridTemplateColumns:
                setupOpen && !lyricsPreviewFullscreen ? `${effectiveSetupWidth}px minmax(0, 1fr)` : 'minmax(0, 1fr)',
              gridTemplateRows: isPreviewViewportLocked || lyricsPreviewFullscreen ? 'minmax(0, 1fr)' : undefined,
            }}
          >
            {/* Collapsible Left Song Setup */}
            {setupOpen && !lyricsPreviewFullscreen && (
              <aside
                ref={setupAsideRef}
                onScroll={(e) => {
                  setupScrollTopRef.current = e.currentTarget.scrollTop;
                }}
                className="bg-[#141417] border-r border-zinc-800 px-2.5 pt-2 pb-2 flex flex-col gap-1.5 min-h-0 overflow-y-auto"
              >
                <div className="flex items-center justify-between shrink-0">
                  <span className="text-xs font-semibold text-zinc-100">Setup</span>
                  <button
                    type="button"
                    title="Hide"
                    aria-label="Hide Setup sidebar"
                    onClick={() => {
                      if (setupAsideRef.current) {
                        setupScrollTopRef.current = setupAsideRef.current.scrollTop;
                      }
                      setSetupOpen(false);
                    }}
                    className="text-zinc-400 hover:text-zinc-100 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className="shrink-0">
                  {preview.title.trim() ? (
                    <div className="studio-hover-box transition w-full min-h-[26px] bg-[#0e0e10] border border-zinc-800 rounded px-2 py-1 flex items-center justify-between gap-1.5 text-xs text-zinc-100">
                      <span className="truncate">{preview.title.trim()}</span>
                      <button
                        type="button"
                        onClick={clearPreviewTitle}
                        aria-label="Unlock and clear Song Title"
                        className="w-4 h-4 rounded-full border border-zinc-600 bg-[#202024] text-zinc-300 hover:bg-zinc-100 hover:text-zinc-950 hover:border-zinc-100 inline-flex items-center justify-center cursor-pointer shrink-0"
                      >
                        <X className="w-2.5 h-2.5" />
                      </button>
                    </div>
                  ) : (
                    <input
                      id="previewSongTitle"
                      ref={titleInputRef}
                      key="preview-song-title"
                      type="text"
                      placeholder="Song title"
                      aria-label="Song title"
                      value={titleDraft ?? ''}
                      onChange={(e) => setTitleDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          commitPreviewTitle();
                          e.currentTarget.blur();
                        }
                      }}
                      className="studio-hover-box transition w-full bg-[#0e0e10] border border-zinc-800 rounded px-2 py-1 text-xs text-zinc-100 placeholder-zinc-500 focus:outline-none"
                    />
                  )}
                </div>

                <details open={setupSections.mainInst} className="pt-1 border-t border-zinc-800 text-xs shrink-0">
                  <summary
                    onClick={(e) => {
                      e.preventDefault();
                      setSetupSections((prev) => ({ ...prev, mainInst: !prev.mainInst }));
                    }}
                    className="cursor-pointer font-semibold text-zinc-300"
                  >
                    <span className="inline-flex items-center justify-between gap-2 w-[calc(100%-14px)] align-middle">
                      <span>Main Instrumental</span>
                    </span>
                  </summary>
                  <div className="pt-1.5 space-y-1">
                    {!audioUrl && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            markFilePickerPending('main');
                            void flushCloudRecoveryDraft();
                            mainAudioFileInputRef.current?.click();
                          }}
                          className="studio-hover-box transition w-full flex items-center justify-center gap-1.5 px-2 py-1.5 text-xs font-semibold border border-dashed border-zinc-700 rounded bg-[#0e0e10] hover:border-zinc-500 cursor-pointer"
                        >
                          <FolderOpen className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                          <span className="flex flex-col items-center text-center leading-tight">
                            <span>Upload Audio</span>
                            <span className="text-[7px] font-sans font-normal text-zinc-500 leading-tight">(Any File)</span>
                          </span>
                        </button>
                        {audioError && <div className="text-[11px] text-red-400">{audioError}</div>}
                        <div className="text-[11px] text-zinc-400 truncate">{audioName}</div>
                      </>
                    )}
                    {audioUrl && (
                      <div className="studio-hover-box transition bg-[#0e0e10] border border-zinc-800 rounded px-1.5 py-1 space-y-0.5">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <button
                            type="button"
                            aria-label={isPlaying ? `Pause ${audioName}` : `Play ${audioName}`}
                            onClick={toggleMainAudioPlay}
                            className={`w-5 h-5 shrink-0 rounded-full border flex items-center justify-center cursor-pointer ${
                              isPlaying
                                ? 'bg-[#6e6e70] text-[#101012] border-[#6e6e70]'
                                : 'bg-[#202024] text-zinc-100 border-zinc-700 hover:bg-[#6e6e70] hover:text-[#101012] hover:border-[#6e6e70]'
                            }`}
                          >
                            {isPlaying ? (
                              <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                <rect x="6" y="4" width="4" height="16" />
                                <rect x="14" y="4" width="4" height="16" />
                              </svg>
                            ) : (
                              <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                <polygon points="7,4 20,12 7,20" />
                              </svg>
                            )}
                          </button>
                          <span className="text-[11px] text-zinc-200 font-medium truncate flex-1">
                            {audioName}
                          </span>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              aria-label={
                                mainInstNotes.trim()
                                  ? `Edit locked text & notes for ${audioName}`
                                  : `Add text & notes for ${audioName}`
                              }
                              title="Add text"
                              onClick={openPreviewMainInstNotesModal}
                              className={`w-5 h-5 rounded flex items-center justify-center border cursor-pointer ${
                                mainInstNotes.trim()
                                  ? 'text-[#f4f3ef] border-[rgba(244,243,239,0.35)] bg-[rgba(244,243,239,0.08)]'
                                  : 'text-zinc-400 border-transparent hover:text-zinc-100 hover:bg-zinc-800 hover:border-zinc-700'
                              }`}
                            >
                              <SquarePen className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={handleRemoveAudio}
                              title="Remove"
                              aria-label={`Remove ${audioName}`}
                              className="w-4 h-4 rounded-full border border-zinc-600 bg-[#202024] text-zinc-300 hover:bg-zinc-100 hover:text-zinc-950 hover:border-zinc-100 inline-flex items-center justify-center cursor-pointer shrink-0"
                            >
                              <X className="w-2.5 h-2.5" />
                            </button>
                          </div>
                        </div>
                        <div className="flex items-center gap-1 w-full">
                          <span className="font-mono tabular-nums text-[10px] text-zinc-400 shrink-0">
                            {formatClock(currentTime)}
                          </span>
                          <BeatStarsWaveformBar
                            peaks={mainInstWaveformPeaks}
                            waveformData={mainInstWaveformData}
                            duration={duration}
                            currentTime={currentTime}
                            isPlaying={isPlaying}
                            getLivePlaybackTime={getMainLivePlaybackTime}
                            disabled={!audioUrl}
                            markers={[]}
                            compact={true}
                            hideMarkers={true}
                            compactHeightPx={20}
                            onSeek={seekMainAudioTo}
                            selection={mainSelection}
                            enableRangeSelection={true}
                            onSelectionChange={handleMainSelectionChange}
                            onSelectionCommit={handleMainSelectionCommit}
                            onUpdateMarkerTime={() => {}}
                            onOpenMarkerModal={() => {}}
                          />
                          <span className="font-mono tabular-nums text-[10px] text-zinc-400 shrink-0">
                            {formatClock(duration)}
                          </span>
                        </div>
                        {editingMainInstVibe ? (
                          <textarea
                            rows={1}
                            autoFocus
                            ref={(el) => {
                              if (el) {
                                el.style.height = 'auto';
                                el.style.height = `${Math.max(24, el.scrollHeight)}px`;
                              }
                            }}
                            value={mainInstVibeDraft}
                            onChange={(e) => {
                              setMainInstVibeDraft(e.target.value);
                              e.currentTarget.style.height = 'auto';
                              e.currentTarget.style.height = `${Math.max(24, e.currentTarget.scrollHeight)}px`;
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && !e.shiftKey) {
                                e.preventDefault();
                                commitMainInstVibe();
                              } else if (e.key === 'Escape') {
                                e.preventDefault();
                                setEditingMainInstVibe(false);
                              }
                            }}
                            onBlur={commitMainInstVibe}
                            aria-label="Edit Main Instrumental BPM, Key, and description"
                            className="w-full bg-[#141417] border border-zinc-500 rounded px-1.5 py-1 text-[10px] leading-snug text-zinc-100 focus:outline-none resize-none overflow-hidden whitespace-pre-wrap break-words"
                          />
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setMainInstVibeDraft(detectedInstVibe || '');
                              setEditingMainInstVibe(true);
                            }}
                            title="Click to edit description"
                            className="w-full text-left text-[10px] text-zinc-400 hover:text-zinc-100 leading-tight truncate cursor-text rounded px-0.5 hover:bg-white/5"
                          >
                            {detectedInstVibe || 'Click to customize BPM, Key & feel...'}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </details>

                {(() => {
                  const hasBpmLock = Boolean(preview.manualBpm.trim());
                  const hasKeyLock = Boolean(preview.manualKey.trim());
                  return (
                    <div className="pt-1 border-t border-zinc-800 shrink-0">
                      <div className="grid grid-cols-2 gap-1.5">
                        <div>
                          <label htmlFor="previewManualBpmInput" className="block text-xs text-zinc-200 font-semibold">
                            BPM
                          </label>
                          {hasBpmLock ? (
                            <div className="studio-hover-box transition mt-0.5 w-full min-h-[26px] bg-[#0e0e10] border border-zinc-800 rounded px-1.5 py-1 flex items-center justify-between gap-1 text-[11px] text-zinc-100">
                              <span className="font-mono truncate">{`${preview.manualBpm.trim()} BPM`}</span>
                              <button
                                type="button"
                                onClick={clearPreviewBpm}
                                aria-label="Unlock and clear BPM"
                                className="w-4 h-4 rounded-full border border-zinc-600 bg-[#202024] text-zinc-300 hover:bg-zinc-100 hover:text-zinc-950 hover:border-zinc-100 inline-flex items-center justify-center cursor-pointer shrink-0"
                              >
                                <X className="w-2.5 h-2.5" />
                              </button>
                            </div>
                          ) : (
                            <input
                              id="previewManualBpmInput"
                              ref={manualBpmInputRef}
                              type="text"
                              placeholder="93"
                              value={manualBpmDraft}
                              onChange={(e) => {
                                setBpmSource('manual');
                                setManualBpmDraft(e.target.value);
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  commitPreviewTempoKey();
                                  e.currentTarget.blur();
                                }
                              }}
                              className="studio-hover-box transition mt-0.5 w-full bg-[#0e0e10] border border-zinc-800 rounded px-2 py-1 text-xs text-zinc-100 placeholder-zinc-500"
                            />
                          )}
                        </div>
                        <div>
                          <label htmlFor="previewManualKeyInput" className="block text-xs text-zinc-200 font-semibold">
                            Key
                          </label>
                          {hasKeyLock ? (
                            <div className="studio-hover-box transition mt-0.5 w-full min-h-[26px] bg-[#0e0e10] border border-zinc-800 rounded px-1.5 py-1 flex items-center justify-between gap-1 text-[11px] text-zinc-100">
                              <span className="font-mono truncate">{preview.manualKey.trim()}</span>
                              <button
                                type="button"
                                onClick={clearPreviewKey}
                                aria-label="Unlock and clear Key"
                                className="w-4 h-4 rounded-full border border-zinc-600 bg-[#202024] text-zinc-300 hover:bg-zinc-100 hover:text-zinc-950 hover:border-zinc-100 inline-flex items-center justify-center cursor-pointer shrink-0"
                              >
                                <X className="w-2.5 h-2.5" />
                              </button>
                            </div>
                          ) : (
                            <input
                              id="previewManualKeyInput"
                              ref={manualKeyInputRef}
                              type="text"
                              placeholder="C"
                              value={manualKeyDraft}
                              onChange={(e) => {
                                setKeySource('manual');
                                setManualKeyDraft(e.target.value);
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  commitPreviewTempoKey();
                                  e.currentTarget.blur();
                                }
                              }}
                              className="studio-hover-box transition mt-0.5 w-full bg-[#0e0e10] border border-zinc-800 rounded px-2 py-1 text-xs text-zinc-100 placeholder-zinc-500"
                            />
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })()}

                <details open={setupSections.audioRefs} className="pt-1.5 border-t border-zinc-800 text-xs shrink-0">
                  <summary
                    onClick={(e) => {
                      e.preventDefault();
                      setSetupSections((prev) => ({ ...prev, audioRefs: !prev.audioRefs }));
                    }}
                    className="cursor-pointer font-semibold text-zinc-300"
                  >
                    <span className="inline-flex items-center justify-between gap-2 w-[calc(100%-14px)] align-middle">
                      <span>Audio References</span>
                      {audioRefs.length > 0 && (
                        <span className="inline-flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={audioRefs.length >= MAX_AUDIO_REFERENCES}
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              if (audioRefs.length >= MAX_AUDIO_REFERENCES) return;
                              setRefRecorderOpen(false);
                              setRefActionChooserOpen(true);
                            }}
                            title={
                              audioRefs.length >= MAX_AUDIO_REFERENCES
                                ? `Max ${MAX_AUDIO_REFERENCES} audio reached`
                                : `Add audio (${audioRefs.length}/${MAX_AUDIO_REFERENCES})`
                            }
                            aria-label={
                              audioRefs.length >= MAX_AUDIO_REFERENCES
                                ? `Max ${MAX_AUDIO_REFERENCES} audio references reached`
                                : 'Add audio reference'
                            }
                            className={
                              audioRefs.length >= MAX_AUDIO_REFERENCES
                                ? 'w-[9px] h-[9px] p-0 rounded-full border border-zinc-800 bg-[#141417] text-zinc-600 opacity-45 inline-flex items-center justify-center cursor-not-allowed leading-none'
                                : 'w-[9px] h-[9px] p-0 rounded-full border border-zinc-600 bg-[#202024] text-zinc-100 hover:bg-zinc-100 hover:text-zinc-950 hover:border-zinc-100 inline-flex items-center justify-center cursor-pointer leading-none'
                            }
                          >
                            <svg width="5" height="5" viewBox="0 0 10 10" fill="none" aria-hidden="true" className="block">
                              <path d="M5 1.5V8.5M1.5 5H8.5" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
                            </svg>
                          </button>
                          <span className="text-[11px] font-mono tabular-nums font-medium text-zinc-400">
                            {audioRefs.length}/{MAX_AUDIO_REFERENCES}
                          </span>
                        </span>
                      )}
                    </span>
                  </summary>
                  <div ref={refUploadLabelContainerRef} className="pt-1.5 space-y-1">
                    {audioRefs.length === 0 && !refRecorderOpen && (
                      <label
                        onClick={(e) => {
                          if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
                          e.preventDefault();
                          setRefActionChooserOpen(true);
                        }}
                        className="studio-hover-box transition flex items-center justify-center gap-1.5 px-2 py-1 text-xs font-semibold border border-dashed border-zinc-700 rounded bg-[#0e0e10] hover:border-zinc-500 cursor-pointer"
                      >
                        <FolderOpen className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                        <span className="flex flex-col items-center text-center leading-tight">
                          <span>Upload Audio</span>
                          <span className="text-[7px] font-sans font-normal text-zinc-500 leading-tight">(MP3, WAV, M4A)</span>
                        </span>
                        <input type="file" accept="audio/*" multiple className="hidden" onChange={handleReferencePick} />
                      </label>
                    )}
                    {refRecorderOpen && (audioRefs.length < MAX_AUDIO_REFERENCES || editingRecorderRefId !== null) && (
                      <AudioRefRecorderPlayer
                        nextIndexNumber={audioRefs.length + 1}
                        volume={volume}
                        initialSession={editingRecorderInitSession}
                        initialClip={editingRecorderInitClip}
                        initialFileName={
                          editingRecorderRefId
                            ? audioRefs.find((r) => r.id === editingRecorderRefId)?.name || null
                            : null
                        }
                        onCancel={() => {
                          setRefRecorderOpen(false);
                          setRefActionChooserOpen(false);
                          setEditingRecorderRefId(null);
                          setEditingRecorderInitSession(null);
                          setEditingRecorderInitClip(null);
                        }}
                        onDone={async (recordedFile, sessionState) => {
                          const targetId = editingRecorderRefId;
                          setRefRecorderOpen(false);
                          setRefActionChooserOpen(false);
                          setEditingRecorderRefId(null);
                          setEditingRecorderInitSession(null);
                          setEditingRecorderInitClip(null);
                          if (targetId) {
                            await replaceEditedAudioReference(targetId, recordedFile, sessionState);
                          } else {
                            await ingestAudioReferenceFiles([recordedFile], sessionState);
                          }
                        }}
                      />
                    )}
                    {refError && <div className="text-[11px] text-red-400">{refError}</div>}
                    {audioRefs.length === 0 ? (
                      <div className="text-[11px] text-zinc-500">No audio references uploaded.</div>
                    ) : (
                      <div className="space-y-1">
                        {audioRefs.map((ref) => {
                          const isRefPlaying = playingRefId === ref.id && !refPaused;
                          return (
                            <div
                              key={ref.id}
                              onDoubleClick={(e) => {
                                if ((e.target as HTMLElement)?.closest('button, input, textarea')) return;
                                const curEl = refAudioMapRef.current[ref.id];
                                if (curEl && !curEl.paused) curEl.pause();
                                setAudioRefFullscreenId(ref.id);
                              }}
                              className="studio-hover-box transition bg-[#0e0e10] border border-zinc-800 rounded px-1.5 py-1 space-y-0.5 cursor-pointer"
                            >
                              <audio
                                ref={(node) => {
                                  refAudioMapRef.current[ref.id] = node;
                                  if (node) {
                                    node.volume = volume;
                                    applyBitTransparentAudio(node);
                                  }
                                }}
                                src={ref.url}
                                preload="metadata"
                                onLoadedMetadata={(e) => {
                                  const dur = e.currentTarget.duration || 0;
                                  setAudioRefs((prev) =>
                                    prev.map((r) => (r.id === ref.id ? { ...r, duration: dur } : r))
                                  );
                                }}
                                onTimeUpdate={(e) => {
                                  const t = e.currentTarget.currentTime || 0;
                                  setAudioRefs((prev) =>
                                    prev.map((r) => (r.id === ref.id ? { ...r, currentTime: t } : r))
                                  );
                                }}
                                onPlay={() => {
                                  setPlayingRefId(ref.id);
                                  setRefPaused(false);
                                }}
                                onPause={() => {
                                  if (playingRefId === ref.id) setRefPaused(true);
                                }}
                                onEnded={() => {
                                  if (playingRefId === ref.id) {
                                    setPlayingRefId(null);
                                    setRefPaused(true);
                                  }
                                  setAudioRefs((prev) =>
                                    prev.map((r) => (r.id === ref.id ? { ...r, currentTime: 0 } : r))
                                  );
                                }}
                              />
                              <div className="flex items-center gap-1.5 min-w-0">
                                <button
                                  type="button"
                                  aria-label={isRefPlaying ? `Pause ${ref.name}` : `Play ${ref.name}`}
                                  onClick={() => handleToggleRefPlay(ref)}
                                  className={`w-5 h-5 shrink-0 rounded-full border flex items-center justify-center cursor-pointer ${
                                    isRefPlaying
                                      ? 'bg-[#6e6e70] text-[#101012] border-[#6e6e70]'
                                      : 'bg-[#202024] text-zinc-100 border-zinc-700 hover:bg-[#6e6e70] hover:text-[#101012] hover:border-[#6e6e70]'
                                  }`}
                                >
                                  {isRefPlaying ? (
                                    <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                      <rect x="6" y="4" width="4" height="16" />
                                      <rect x="14" y="4" width="4" height="16" />
                                    </svg>
                                  ) : (
                                    <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                      <polygon points="7,4 20,12 7,20" />
                                    </svg>
                                  )}
                                </button>
                                <span className="text-[11px] text-zinc-200 font-medium truncate flex-1">
                                  {ref.name}
                                </span>
                                <div className="relative flex items-center gap-1 shrink-0">
                                  <button
                                    type="button"
                                    aria-label={
                                      ref.lyricsText?.trim()
                                        ? `Edit Text or Edit Audio for ${ref.name}`
                                        : `Add Text or Edit Audio for ${ref.name}`
                                    }
                                    title="Add text"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setAudioRefActionModalRefId(ref.id);
                                    }}
                                    className={`w-5 h-5 rounded flex items-center justify-center border cursor-pointer ${
                                      ref.lyricsText?.trim()
                                        ? 'text-[#f4f3ef] border-[rgba(244,243,239,0.35)] bg-[rgba(244,243,239,0.08)]'
                                        : 'text-zinc-400 border-transparent hover:text-zinc-100 hover:bg-zinc-800 hover:border-zinc-700'
                                    }`}
                                  >
                                    <SquarePen className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleRemoveRef(ref)}
                                    title="Remove"
                                    aria-label={`Remove ${ref.name}`}
                                    className="w-4 h-4 rounded-full border border-zinc-600 bg-[#202024] text-zinc-300 hover:bg-zinc-100 hover:text-zinc-950 hover:border-zinc-100 inline-flex items-center justify-center cursor-pointer shrink-0"
                                  >
                                    <X className="w-2.5 h-2.5" />
                                  </button>
                                </div>
                              </div>
                              <div className="flex items-center gap-1 w-full">
                                <span className="font-mono tabular-nums text-[10px] text-zinc-400 shrink-0">
                                  {formatClock(ref.currentTime)}
                                </span>
                                <BeatStarsWaveformBar
                                  peaks={ref.waveformPeaks || []}
                                  waveformData={ref.waveformData || null}
                                  duration={ref.duration || 0}
                                  currentTime={ref.currentTime || 0}
                                  isPlaying={isRefPlaying}
                                  getLivePlaybackTime={() => refAudioMapRef.current[ref.id]?.currentTime ?? ref.currentTime ?? 0}
                                  disabled={!ref.url}
                                  markers={[]}
                                  compact={true}
                                  hideMarkers={true}
                                  compactHeightPx={20}
                                  onSeek={(t) => {
                                    const node = refAudioMapRef.current[ref.id];
                                    if (node) node.currentTime = t;
                                    setAudioRefs((prev) =>
                                      prev.map((r) => (r.id === ref.id ? { ...r, currentTime: t } : r))
                                    );
                                  }}
                                  onUpdateMarkerTime={() => {}}
                                  onOpenMarkerModal={() => {}}
                                />
                                <span className="font-mono tabular-nums text-[10px] text-zinc-400 shrink-0">
                                  {formatClock(ref.duration)}
                                </span>
                              </div>
                              {editingRefVibeId === ref.id ? (
                                <textarea
                                  rows={1}
                                  autoFocus
                                  ref={(el) => {
                                    if (el) {
                                      el.style.height = 'auto';
                                      el.style.height = `${Math.max(24, el.scrollHeight)}px`;
                                    }
                                  }}
                                  value={refVibeDraft}
                                  onChange={(e) => {
                                    setRefVibeDraft(e.target.value);
                                    e.currentTarget.style.height = 'auto';
                                    e.currentTarget.style.height = `${Math.max(24, e.currentTarget.scrollHeight)}px`;
                                  }}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter' && !e.shiftKey) {
                                      e.preventDefault();
                                      commitRefVibe(ref.id);
                                    } else if (e.key === 'Escape') {
                                      e.preventDefault();
                                      setEditingRefVibeId(null);
                                    }
                                  }}
                                  onBlur={() => commitRefVibe(ref.id)}
                                  aria-label={`Edit BPM, Key, and description for ${ref.name}`}
                                  className="w-full bg-[#141417] border border-zinc-500 rounded px-1.5 py-1 text-[10px] leading-snug text-zinc-100 focus:outline-none resize-none overflow-hidden whitespace-pre-wrap break-words"
                                />
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setRefVibeDraft(ref.vibeSummary || '');
                                    setEditingRefVibeId(ref.id);
                                  }}
                                  title="Click to edit description"
                                  aria-label={`Description for ${ref.name}`}
                                  className={`w-full text-left text-[10px] leading-tight truncate cursor-text rounded px-0.5 hover:bg-white/5 ${
                                    ref.vibeSummary
                                      ? 'text-zinc-400 hover:text-zinc-100'
                                      : 'min-h-[14px] border border-dashed border-transparent hover:border-zinc-700 text-zinc-500'
                                  }`}
                                >
                                  {ref.aiAnalyzing && !ref.userLockedVibe && !ref.userClearedVibe
                                    ? `${ref.vibeSummary ? `${ref.vibeSummary} · ` : ''}Analyzing AI audio...`
                                    : ref.vibeSummary}
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </details>

                <details open={setupSections.imageRef} className="pt-1 border-t border-zinc-800 text-xs shrink-0">
                  <summary
                    onClick={(e) => {
                      e.preventDefault();
                      setSetupSections((prev) => ({ ...prev, imageRef: !prev.imageRef }));
                    }}
                    className="cursor-pointer font-semibold text-zinc-300 shrink-0"
                  >
                    <span className="inline-flex items-center justify-between gap-2 w-[calc(100%-14px)] align-middle">
                      <span>Image Reference</span>
                      {imageRefs.length > 0 && (
                        <span className="inline-flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={imageRefs.length >= MAX_IMAGE_REFERENCES}
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              if (imageRefs.length >= MAX_IMAGE_REFERENCES) return;
                              fullscreenImageInputRef.current?.click();
                            }}
                            title={
                              imageRefs.length >= MAX_IMAGE_REFERENCES
                                ? `Max ${MAX_IMAGE_REFERENCES} images reached`
                                : `Add image (${imageRefs.length}/${MAX_IMAGE_REFERENCES})`
                            }
                            aria-label={
                              imageRefs.length >= MAX_IMAGE_REFERENCES
                                ? `Max ${MAX_IMAGE_REFERENCES} images reached`
                                : 'Add image'
                            }
                            className={
                              imageRefs.length >= MAX_IMAGE_REFERENCES
                                ? 'w-[9px] h-[9px] p-0 rounded-full border border-zinc-800 bg-[#141417] text-zinc-600 opacity-45 inline-flex items-center justify-center cursor-not-allowed leading-none'
                                : 'w-[9px] h-[9px] p-0 rounded-full border border-zinc-600 bg-[#202024] text-zinc-100 hover:bg-zinc-100 hover:text-zinc-950 hover:border-zinc-100 inline-flex items-center justify-center cursor-pointer leading-none'
                            }
                          >
                            <svg width="5" height="5" viewBox="0 0 10 10" fill="none" aria-hidden="true" className="block">
                              <path d="M5 1.5V8.5M1.5 5H8.5" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
                            </svg>
                          </button>
                          <span className="text-[11px] font-mono tabular-nums font-medium text-zinc-400">
                            {safeImageIndex + 1}/{imageRefs.length}
                          </span>
                        </span>
                      )}
                    </span>
                  </summary>
                  <div className="pt-1 flex flex-col gap-1">
                    <input
                      ref={fullscreenImageInputRef}
                      type="file"
                      accept="image/*"
                      multiple
                      className="hidden"
                      onChange={handleImagePick}
                    />
                    {imageRefs.length === 0 && (
                      <label
                        className="studio-hover-box transition w-full flex items-center justify-center gap-1.5 px-2 py-1 text-xs font-semibold border border-dashed border-zinc-700 rounded bg-[#0e0e10] hover:border-zinc-500 cursor-pointer shrink-0"
                      >
                        <FolderOpen className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                        <span className="flex flex-col items-center text-center leading-tight">
                          <span>Upload Artwork</span>
                            <span className="text-[7px] font-sans font-normal text-zinc-500 leading-tight">(Any Image)</span>
                        </span>
                        <input type="file" accept="image/*" multiple className="hidden" onChange={handleImagePick} />
                      </label>
                    )}
                    {imageRefError && <div className="text-[11px] text-red-400 shrink-0">{imageRefError}</div>}
                    {!imageRef ? (
                      <div className="text-[11px] text-zinc-500">No image uploaded.</div>
                    ) : (
                      <div className="flex flex-col gap-1">
                        <div className="w-full flex items-end justify-start">
                          <div
                            onMouseMove={(e) => {
                              const z = computeArtworkHoverZone(
                                e.clientX,
                                e.clientY,
                                e.currentTarget.getBoundingClientRect(),
                                38,
                                imageRefs.length > 1
                              );
                              setSidebarImgHoverZone((prev) => (prev === z ? prev : z));
                            }}
                            onMouseLeave={() => {
                              setSidebarImgHoverZone('none');
                            }}
                            className="group relative w-full aspect-square shrink-0"
                          >
                            <div
                              ref={artworkThumbRef}
                              role="button"
                              tabIndex={0}
                              onMouseEnter={() => {
                                artworkHoverTargetRef.current = 'thumb';
                              }}
                              onMouseLeave={() => {
                                if (artworkHoverTargetRef.current === 'thumb') artworkHoverTargetRef.current = null;
                              }}
                              onMouseDown={(e) => {
                                if (e.button !== 0) return;
                                artworkHoverTargetRef.current = 'thumb';
                                const rect = artworkThumbRef.current?.getBoundingClientRect();
                                const bw = rect && rect.width > 0 ? rect.width : 240;
                                const bh = rect && rect.height > 0 ? rect.height : bw;
                                artworkDragRef.current = {
                                  dragging: true,
                                  moved: false,
                                  suppressClick: false,
                                  startX: e.clientX,
                                  startY: e.clientY,
                                  startPanX: artworkCropRef.current.panX,
                                  startPanY: artworkCropRef.current.panY,
                                  boxWidth: bw,
                                  boxHeight: bh,
                                  startSnap: artworkCropRef.current.zoom > 1 ? captureLyricsSnapshot() : null,
                                };
                                if (artworkCropRef.current.zoom > 1) {
                                  setIsDraggingArtwork(true);
                                }
                              }}
                              onTouchStart={(e) => {
                                if (!e.touches.length) return;
                                artworkHoverTargetRef.current = 'thumb';
                                const rect = artworkThumbRef.current?.getBoundingClientRect();
                                const bw = rect && rect.width > 0 ? rect.width : 240;
                                const bh = rect && rect.height > 0 ? rect.height : bw;
                                artworkDragRef.current = {
                                  dragging: true,
                                  moved: false,
                                  suppressClick: false,
                                  startX: e.touches[0].clientX,
                                  startY: e.touches[0].clientY,
                                  startPanX: artworkCropRef.current.panX,
                                  startPanY: artworkCropRef.current.panY,
                                  boxWidth: bw,
                                  boxHeight: bh,
                                  startSnap: artworkCropRef.current.zoom > 1 ? captureLyricsSnapshot() : null,
                                };
                                if (artworkCropRef.current.zoom > 1) {
                                  setIsDraggingArtwork(true);
                                }
                              }}
                              onClick={() => {
                                if (artworkDragRef.current.suppressClick) {
                                  artworkDragRef.current.suppressClick = false;
                                  return;
                                }
                                setSidebarImgHoverZone('none');
                                setFullImgHoverZone('none');
                                setArtworkModalEditingField(null);
                                setArtworkModalOpen(true);
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  setSidebarImgHoverZone('none');
                                  setFullImgHoverZone('none');
                                  setArtworkModalEditingField(null);
                                  setArtworkModalOpen(true);
                                }
                              }}
                              className={`studio-hover-box transition relative aspect-square w-full h-full rounded-lg overflow-hidden border border-zinc-700 hover:border-zinc-200 bg-[#09090b] select-none touch-none ${
                                artworkCrop.zoom > 1
                                  ? isDraggingArtwork
                                    ? 'cursor-grabbing'
                                    : 'cursor-grab'
                                  : 'cursor-pointer'
                              }`}
                            >
                              <img
                                src={imageRef.url}
                                alt={imageRef.name || 'Song Album Artwork'}
                                draggable={false}
                                style={{
                                  transform:
                                    artworkCrop.zoom > 1
                                      ? `translate(${(artworkCrop.panX * 100).toFixed(4)}%, ${
                                          Math.abs(artworkCrop.panY) < 0.00005
                                            ? '0%'
                                            : `${(artworkCrop.panY * 100).toFixed(4)}%`
                                        }) scale(${artworkCrop.zoom})`
                                      : undefined,
                                  transformOrigin: 'center center',
                                }}
                                className="w-full h-full object-contain object-center block pointer-events-none select-none"
                              />
                            </div>
                            <button
                              type="button"
                              aria-label="Delete displayed image"
                              title="Delete"
                              onMouseDown={(e) => e.stopPropagation()}
                              onTouchStart={(e) => e.stopPropagation()}
                              onClick={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                handleRemoveImage();
                              }}
                              className={`transition-opacity absolute top-1.5 right-1.5 w-3 h-3 p-0 rounded-full bg-black/85 border border-zinc-600 text-zinc-100 hover:bg-zinc-100 hover:text-zinc-950 flex items-center justify-center cursor-pointer z-20 ${
                                sidebarImgHoverZone === 'corner'
                                  ? 'opacity-100 pointer-events-auto'
                                  : 'opacity-0 pointer-events-none'
                              }`}
                            >
                              <svg width="6" height="6" viewBox="0 0 10 10" fill="none" aria-hidden="true" className="block">
                                <path d="M2 2L8 8M8 2L2 8" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
                              </svg>
                            </button>
                            {imageRefs.length > 1 && (
                              <>
                                <button
                                  type="button"
                                  aria-label="Previous image"
                                  onMouseDown={(e) => e.stopPropagation()}
                                  onTouchStart={(e) => e.stopPropagation()}
                                  onClick={(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    cycleActiveImage(-1);
                                  }}
                                  className={`transition-opacity absolute left-1.5 top-1/2 -translate-y-1/2 w-6 h-6 rounded-full bg-black/75 border border-zinc-600 text-zinc-100 hover:bg-zinc-100 hover:text-zinc-950 flex items-center justify-center cursor-pointer z-10 ${
                                    sidebarImgHoverZone === 'left'
                                      ? 'opacity-100 pointer-events-auto'
                                      : 'opacity-0 pointer-events-none'
                                  }`}
                                >
                                  <ChevronLeft className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  aria-label="Next image"
                                  onMouseDown={(e) => e.stopPropagation()}
                                  onTouchStart={(e) => e.stopPropagation()}
                                  onClick={(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    cycleActiveImage(1);
                                  }}
                                  className={`transition-opacity absolute right-1.5 top-1/2 -translate-y-1/2 w-6 h-6 rounded-full bg-black/75 border border-zinc-600 text-zinc-100 hover:bg-zinc-100 hover:text-zinc-950 flex items-center justify-center cursor-pointer z-10 ${
                                    sidebarImgHoverZone === 'right'
                                      ? 'opacity-100 pointer-events-auto'
                                      : 'opacity-0 pointer-events-none'
                                  }`}
                                >
                                  <ChevronRight className="w-3.5 h-3.5" />
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                </details>
              </aside>
            )}
            {setupOpen && !lyricsPreviewFullscreen && (
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize Setup sidebar"
                data-resizing={isResizingSetup ? 'true' : 'false'}
                onMouseDown={(e) => {
                  e.preventDefault();
                  setupResizeRef.current = { resizing: true, startX: e.clientX, startWidth: effectiveSetupWidth };
                  setIsResizingSetup(true);
                }}
                onTouchStart={(e) => {
                  if (!e.touches.length) return;
                  setupResizeRef.current = {
                    resizing: true,
                    startX: e.touches[0].clientX,
                    startWidth: effectiveSetupWidth,
                  };
                  setIsResizingSetup(true);
                }}
                style={{ left: `${effectiveSetupWidth - 5}px` }}
                className="sidebar-resize-handle block absolute top-0 bottom-0 w-2.5 cursor-col-resize z-20 select-none group touch-none"
              >
                <div className="sidebar-resize-indicator mx-auto h-full" />
              </div>
            )}

            {/* CENTER STAGE: SUNO-INSPIRED CENTERED LYRICS (1..3 SHEETS) + BOTTOM FLOATING CO-WRITER BAR */}
            <section
              ref={centerStageRef}
              className={`flex flex-col min-w-0 min-h-0 ${
                isPreviewViewportLocked || lyricsPreviewFullscreen ? 'overflow-hidden' : ''
              } px-4 sm:px-6 pt-3 pb-2.5 gap-2 bg-[#0e0e10] ${
                resizingSheetId ? 'cursor-nwse-resize select-none' : isResizingDockWidth ? 'cursor-ew-resize select-none' : ''
              } ${draggingSwapSheetId ? 'select-none' : ''}`}
            >
              {/* 3-zone corner-to-corner header: Left (Saved lyrics + Undo/Redo), Dead Center (+ [Verse]..+ [Bridge]), Right (1/3 + Lock Line + Preview + Export .txt) */}
              <div className="w-full flex flex-col gap-1.5 shrink-0">
                <div className="w-full grid grid-cols-[1fr_auto_1fr] items-center gap-2 px-1 py-0.5 overflow-x-auto">
                  <div className="justify-self-start flex items-center gap-2 flex-nowrap shrink-0">
                    <span className="text-sm font-bold text-zinc-100 mr-1 whitespace-nowrap">Saved lyrics</span>
                    <button
                      type="button"
                      disabled={undoStack.length === 0}
                      onClick={handleUndo}
                      title="Undo"
                      aria-label="Undo"
                      className="w-7 h-7 rounded-full border border-zinc-800 bg-[#141417] text-zinc-400 enabled:hover:bg-zinc-800 enabled:hover:border-zinc-600 enabled:hover:text-zinc-100 disabled:opacity-40 flex items-center justify-center cursor-pointer shrink-0 transition-colors"
                    >
                      <Redo2 className="w-3.5 h-3.5 -scale-x-100" />
                    </button>
                    <button
                      type="button"
                      disabled={redoStack.length === 0}
                      onClick={handleRedo}
                      title="Redo"
                      aria-label="Redo"
                      className="w-7 h-7 rounded-full border border-zinc-800 bg-[#141417] text-zinc-400 enabled:hover:bg-zinc-800 enabled:hover:border-zinc-600 enabled:hover:text-zinc-100 disabled:opacity-40 flex items-center justify-center cursor-pointer shrink-0 transition-colors"
                    >
                      <Redo2 className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="justify-self-center flex items-center gap-1 flex-nowrap shrink-0">
                    {['Verse', 'Chorus', 'Hook', 'Bridge'].map((tag) => (
                      <button
                        key={tag}
                        type="button"
                        onClick={() => insertSectionTag(tag)}
                        className="px-2 py-1 text-xs text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 rounded cursor-pointer whitespace-nowrap"
                      >
                        + [{tag}]
                      </button>
                    ))}
                  </div>

                  {/* Sheet counter + Preview / Export at far upper-right corner (Lock Line removed in normal & fullscreen) */}
                  <div className="justify-self-end flex items-center gap-2 shrink-0 flex-nowrap pr-0.5">
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={handleManifestOrRestoreSheet}
                        disabled={visibleSheets.length >= 3 && !sheets.some((s) => s.minimized)}
                        title="Add lyrics sheet"
                        aria-label="Add or restore lyrics sheet"
                        className="w-7 h-7 rounded flex items-center justify-center border border-transparent bg-transparent text-zinc-400 enabled:hover:bg-zinc-800 enabled:hover:text-zinc-100 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer shrink-0 transition-colors"
                      >
                        <SquarePen className="w-3.5 h-3.5" />
                      </button>
                      <span
                        aria-label="Displayed lyrics sheets count"
                        className="text-[11px] font-mono tabular-nums font-medium text-zinc-400 select-none whitespace-nowrap"
                      >
                        {visibleSheets.length}/3
                      </span>
                    </div>

                    <button
                      type="button"
                      aria-pressed={lyricsPreviewFullscreen}
                      title="Lyrics fullscreen"
                      onClick={() => setLyricsPreviewFullscreen((v) => !v)}
                      className={`px-2 py-1 text-xs font-normal hover:bg-zinc-800 rounded cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
                        lyricsPreviewFullscreen
                          ? 'text-zinc-200 hover:text-zinc-500'
                          : 'text-zinc-500 hover:text-zinc-200'
                      }`}
                    >
                      Preview
                    </button>
                    <button
                      type="button"
                      onClick={openExportModal}
                      className="px-2 py-1 text-xs font-normal text-zinc-500 hover:text-zinc-200 hover:bg-zinc-800 rounded cursor-pointer whitespace-nowrap shrink-0 transition-colors"
                    >
                      Export
                    </button>
                  </div>
                </div>
                {activeLyricists.length > 0 && (
                  <div
                    className="w-full flex flex-wrap items-center gap-1.5 pt-0.5 px-1"
                    aria-label="Active Lyricists in AI context"
                  >
                    <span className="text-[11px] font-semibold text-zinc-400 whitespace-nowrap">
                      {activeLyricists.length > 1 ? 'Active Lyricists:' : 'Active Lyricist:'}
                    </span>
                    {activeLyricists.map((lyr) => {
                      const chipAvatarUrl = getLyricistAvatarDisplayUrl(lyr.profilePicture);
                      return (
                        <span
                          key={lyr.id}
                          className={`group inline-flex items-center gap-1.5 max-w-full ${
                            chipAvatarUrl ? 'pl-1' : 'pl-2.5'
                          } pr-1 py-0.5 rounded-full bg-[#1a1a1f] border border-zinc-700 hover:border-zinc-500 hover:bg-[#24242b] hover:shadow-[0_0_0_1px_rgba(244,243,239,0.28)] text-[11px] leading-snug text-zinc-200 transition-all`}
                        >
                          {chipAvatarUrl && (
                            <span
                              onClick={() => openPreviewLyricistModal('form', lyr)}
                              className="w-4 h-4 rounded-full overflow-hidden shrink-0 border border-zinc-600/80 bg-[#232328] cursor-pointer block"
                              aria-hidden="true"
                            >
                              <img
                                src={chipAvatarUrl}
                                alt=""
                                draggable={false}
                                style={{
                                  transform: getLyricistAvatarTransform(lyr.profilePicture),
                                  transformOrigin: 'center center',
                                }}
                                className="w-full h-full object-cover pointer-events-none select-none block"
                              />
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => openPreviewLyricistModal('form', lyr)}
                            className="text-only-hover-btn font-bold text-zinc-50 group-hover:text-white whitespace-nowrap cursor-pointer focus:outline-none p-0 leading-none"
                          >
                            {lyr.name}
                          </button>
                          <button
                            type="button"
                            aria-label={`Remove ${lyr.name} from active context`}
                            onClick={() => {
                              pushLyricsHistory();
                              setActiveLyricistIds((prev) => prev.filter((id) => id !== lyr.id));
                            }}
                            className="w-3.5 h-3.5 p-0 rounded-full border border-zinc-700 bg-[#141417] text-zinc-300 hover:bg-[#f4f3ef] hover:text-zinc-950 hover:border-[#f4f3ef] leading-none inline-flex items-center justify-center cursor-pointer shrink-0 transition-colors"
                          >
                            <X className="w-2.5 h-2.5 block" strokeWidth={2.5} />
                          </button>
                        </span>
                      );
                    })}
                  </div>
                )}
              </div>

              {(() => {
                const activeSharedH = lyricsPreviewFullscreen ? fullscreenSheetHeight : sharedSheetHeight;
                return (
              <div
                ref={lyricColumnRef}
                className={`flex-1 min-h-0 ${
                  activeSharedH !== null
                    ? 'overflow-y-auto overflow-x-hidden'
                    : isPreviewViewportLocked || lyricsPreviewFullscreen
                    ? 'overflow-hidden'
                    : ''
                } w-full flex flex-col items-center`}
              >
                <div
                  className={`${
                    activeSharedH !== null ? 'flex-none items-start' : 'flex-1 min-h-0 items-stretch'
                  } w-full min-w-0 flex gap-3 overflow-x-hidden justify-center`}
                >
                  {(() => {
                    const availStageW = Math.max(200, stageAvailWidth - 4);
                    const totalGapW = 12 * Math.max(0, visibleSheets.length - 1);
                    const availCardsW = Math.max(120, availStageW - totalGapW);
                    const fallbackPref = Math.min(
                      lyricsPreviewFullscreen ? 680 : 420,
                      Math.floor(availCardsW / Math.max(1, visibleSheets.length))
                    );
                    const getEffectiveWidth = (s: PreviewLyricSheet) =>
                      lyricsPreviewFullscreen ? fullscreenSheetWidths[s.id] : s.width;
                    const prefWidths = visibleSheets.map((s) => {
                      const w = getEffectiveWidth(s);
                      return typeof w === 'number' && w > 0 ? w : fallbackPref;
                    });
                    const sumPrefW = prefWidths.reduce((a, b) => a + b, 0);
                    const fitScale = visibleSheets.length >= 2 && sumPrefW > availCardsW ? availCardsW / sumPrefW : 1;

                    return visibleSheets.map((sheet, visIdx) => {
                    const isActive = sheet.id === activeSheetId;
                    const showTopWindowControls = visibleSheets.length >= 2;
                    const effectiveW = getEffectiveWidth(sheet);
                    const isExplicitW = typeof effectiveW === 'number' && effectiveW > 0;
                    const heightProps: React.CSSProperties =
                      activeSharedH !== null
                        ? { height: `${activeSharedH}px` }
                        : {};
                    const cardStyle: React.CSSProperties =
                      visibleSheets.length === 1
                        ? isExplicitW
                          ? {
                              width: `${Math.min(effectiveW as number, availStageW)}px`,
                              maxWidth: '100%',
                              minWidth: 0,
                              flex: '0 1 auto',
                              ...heightProps,
                            }
                          : {
                              maxWidth: `${Math.min(lyricsPreviewFullscreen ? 960 : 760, availStageW)}px`,
                              width: '100%',
                              minWidth: 0,
                              ...heightProps,
                            }
                        : {
                            width: `${Math.max(80, Math.floor(prefWidths[visIdx] * fitScale))}px`,
                            flexGrow: 0,
                            flexShrink: 1,
                            flexBasis: `${Math.max(80, Math.floor(prefWidths[visIdx] * fitScale))}px`,
                            minWidth: 0,
                            maxWidth: '100%',
                            ...heightProps,
                          };

                    return (
                      <div
                        key={sheet.id}
                        ref={(node) => {
                          sheetCardRefs.current[sheet.id] = node;
                        }}
                        style={cardStyle}
                        onMouseDown={(e) => {
                          setActiveSheetId(sheet.id);
                          const target = e.target as HTMLElement | null;
                          if (
                            visibleSheets.length >= 2 &&
                            target &&
                            !target.closest('textarea, button, input, select')
                          ) {
                            sheetSwapDragRef.current = {
                              dragging: true,
                              sheetId: sheet.id,
                              startX: e.clientX,
                              startSnap: captureLyricsSnapshot(),
                              moved: false,
                            };
                            setDraggingSwapSheetId(sheet.id);
                          }
                        }}
                        className={`relative flex flex-col min-h-0 rounded-xl transition-colors ${
                          showTopWindowControls
                            ? `bg-[#111114] border ${
                                isActive ? 'border-zinc-600' : 'border-zinc-800'
                              }`
                            : 'bg-transparent border border-transparent'
                        } ${draggingSwapSheetId === sheet.id ? 'opacity-85 ring-1 ring-zinc-500' : ''}`}
                      >
                        {(() => {
                          const dispTitle = getSheetDisplayTitleText(sheet);
                          const isEditingTitle = editingSheetTitleId === sheet.id;
                          return (
                            <div
                              onMouseDown={(e) => {
                                const target = e.target as HTMLElement | null;
                                if (target && target.closest('button, input')) return;
                                if (showTopWindowControls) {
                                  e.preventDefault();
                                  setActiveSheetId(sheet.id);
                                  sheetSwapDragRef.current = {
                                    dragging: true,
                                    sheetId: sheet.id,
                                    startX: e.clientX,
                                    startSnap: captureLyricsSnapshot(),
                                    moved: false,
                                  };
                                  setDraggingSwapSheetId(sheet.id);
                                }
                              }}
                              className={`h-7 px-2.5 flex items-center justify-between gap-2 shrink-0 select-none ${
                                showTopWindowControls
                                  ? 'border-b border-zinc-800/80 cursor-grab active:cursor-grabbing'
                                  : 'border-b border-zinc-800/50'
                              }`}
                            >
                              {isEditingTitle ? (
                                <input
                                  ref={sheetTitleInputRef}
                                  type="text"
                                  autoFocus
                                  maxLength={80}
                                  aria-label={`Edit Sheet ${sheet.sheetNumber} title`}
                                  placeholder={`Sheet ${sheet.sheetNumber} (blank)`}
                                  value={sheetTitleDraft}
                                  onChange={(e) => setSheetTitleDraft(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      e.stopPropagation();
                                      commitPreviewSheetTitle(sheet.id, e.currentTarget.value);
                                    } else if (e.key === 'Escape') {
                                      e.preventDefault();
                                      e.stopPropagation();
                                      setEditingSheetTitleId(null);
                                    }
                                  }}
                                  onBlur={(e) => commitPreviewSheetTitle(sheet.id, e.currentTarget.value)}
                                  className="h-5 min-w-[70px] max-w-[180px] bg-[#0e0e10] border border-zinc-600 rounded px-1.5 text-[11px] font-semibold text-zinc-100 placeholder-zinc-500 focus:outline-none mr-auto"
                                />
                              ) : (
                                <button
                                  type="button"
                                  data-sheet-id={sheet.id}
                                  aria-label={dispTitle ? `Sheet title: ${dispTitle}. Click to edit` : `Blank title for Sheet ${sheet.sheetNumber}. Click to edit`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setActiveSheetId(sheet.id);
                                    setEditingSheetTitleId(sheet.id);
                                    setSheetTitleDraft(dispTitle);
                                    requestAnimationFrame(() => {
                                      sheetTitleInputRef.current?.focus();
                                      sheetTitleInputRef.current?.select();
                                    });
                                  }}
                                  className={`h-5 px-1 rounded text-[11px] font-semibold text-left truncate cursor-pointer hover:bg-white/5 mr-auto ${
                                    dispTitle ? 'text-zinc-400 hover:text-zinc-100' : 'min-w-[64px] text-transparent'
                                  }`}
                                >
                                  {dispTitle}
                                </button>
                              )}
                              {showTopWindowControls && (
                                <div className="flex items-center gap-1">
                                  <button
                                    type="button"
                                    aria-label={`Minimize Sheet ${sheet.sheetNumber}`}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleMinimizeSheet(sheet.id);
                                    }}
                                    className="w-5 h-5 rounded hover:bg-zinc-800 text-zinc-400 hover:text-zinc-100 flex items-center justify-center cursor-pointer"
                                  >
                                    <Minus className="w-3 h-3" />
                                  </button>
                                  <button
                                    type="button"
                                    aria-label={`Delete Sheet ${sheet.sheetNumber}`}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleDeleteSheet(sheet.id);
                                    }}
                                    className="w-5 h-5 rounded hover:bg-zinc-800 text-zinc-400 hover:text-zinc-100 flex items-center justify-center cursor-pointer"
                                  >
                                    <X className="w-3 h-3" />
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        })()}

                        <div className="relative flex-1 min-h-0 flex">
                          <textarea
                            data-lyrics-sheet-id={sheet.id}
                            ref={(node) => {
                              sheetTextareaRefs.current[sheet.id] = node;
                              if (sheet.id === 'sheet-1') {
                                lyricsRef.current = node;
                              }
                            }}
                            value={sheet.lyricsText}
                            onChange={(e) => {
                              const nextVal = e.target.value;
                              pushSheetsHistory();
                              setSheets((prev) =>
                                prev.map((s) => (s.id === sheet.id ? { ...s, lyricsText: nextVal } : s))
                              );
                              trackSheetSelection(sheet.id);
                            }}
                            onSelect={() => trackSheetSelection(sheet.id)}
                            onKeyUp={() => trackSheetSelection(sheet.id)}
                            onMouseUp={() => trackSheetSelection(sheet.id)}
                            onClick={() => {
                              setActiveSheetId(sheet.id);
                              trackSheetSelection(sheet.id);
                            }}
                            onFocus={() => {
                              setActiveSheetId(sheet.id);
                              trackSheetSelection(sheet.id);
                            }}
                            onBlur={() => trackSheetSelection(sheet.id)}
                            onContextMenu={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              spellCheckerRef.current?.closeAllMenus();
                              setActiveSheetId(sheet.id);
                              const ta = sheetTextareaRefs.current[sheet.id] || e.currentTarget;
                              const rect = ta.getBoundingClientRect();
                              const rawX = e.clientX === 0 && e.clientY === 0 ? Math.round(rect.left + Math.min(rect.width * 0.4, 80)) : e.clientX;
                              const rawY = e.clientX === 0 && e.clientY === 0 ? Math.round(rect.top + 32) : e.clientY;
                              const currText = ta ? ta.value || '' : sheet.lyricsText || '';
                              const selStart =
                                ta && Number.isFinite(ta.selectionStart) ? ta.selectionStart : currText.length;
                              const selEnd =
                                ta && Number.isFinite(ta.selectionEnd) ? ta.selectionEnd : selStart;
                              const safeStart = Math.max(0, Math.min(currText.length, selStart));
                              const safeEnd = Math.max(safeStart, Math.min(currText.length, selEnd));
                              const nextNl = currText.indexOf('\n', safeEnd);
                              const insertPos = nextNl === -1 ? currText.length : nextNl;
                              const priorContext = currText.slice(0, insertPos).trim();
                              const hasSelection = safeEnd > safeStart;
                              setSheets((prev) =>
                                prev.map((s) =>
                                  s.id === sheet.id ? { ...s, lastSelection: { selStart: safeStart, selEnd: safeEnd } } : s
                                )
                              );
                              setContextMenu({
                                x: Math.max(8, Math.min(rawX, window.innerWidth - 225)),
                                y: Math.max(8, Math.min(rawY, window.innerHeight - 280)),
                                clientX: rawX,
                                clientY: rawY,
                                sheetId: sheet.id,
                                hasSelection,
                                selStart: safeStart,
                                selEnd: safeEnd,
                                insertPos,
                                priorContext,
                              });
                            }}
                            placeholder={
                              '[Verse]\nWrite your text here one line at a time\nEvery word that you add, AI will rhyme\nTag each part in brackets like you see\nA verse and a bridge, a chorus to repeat\n\n[Chorus]\nRules and moods influence style\nLyricist, guide the AI with a text file\nAdd personality to each, make it rhyme\nUpload or write lyrics it will use all the time\n\n[Outro]\nPaste your own words or start from scratch\nWork with AI and go from where you\'re at'
                            }
                            className={`w-full flex-1 ${
                              isPreviewViewportLocked || lyricsPreviewFullscreen ? 'min-h-0' : 'min-h-[300px]'
                            } resize-none overflow-y-auto bg-transparent border border-transparent focus:border-zinc-800 focus:bg-[#111114] rounded-lg pl-2.5 pr-6 pt-2.5 pb-6 ${
                              fontSizeMode === 'compact'
                                ? 'text-[13px] leading-[1.6]'
                                : fontSizeMode === 'standard'
                                ? 'text-[15px] leading-[1.75]'
                                : fontSizeMode === 'xlarge'
                                ? 'text-[22px] leading-[1.9]'
                                : 'text-[17px] leading-[1.85]'
                            } text-zinc-200 placeholder-zinc-500 focus:outline-none`}
                          />
                          <button
                            type="button"
                            aria-label={`Resize Sheet ${sheet.sheetNumber} width`}
                            onMouseDown={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              const rect = sheetCardRefs.current[sheet.id]?.getBoundingClientRect();
                              const fallbackStartW = lyricsPreviewFullscreen
                                ? fullscreenSheetWidths[sheet.id] || 520
                                : sheet.width || 360;
                              const fallbackStartH = lyricsPreviewFullscreen
                                ? fullscreenSheetHeight || 520
                                : sharedSheetHeight || 420;
                              sheetResizeRef.current = {
                                resizing: true,
                                sheetId: sheet.id,
                                startX: e.clientX,
                                startY: e.clientY,
                                startWidth: rect && rect.width > 0 ? rect.width : fallbackStartW,
                                startHeight: rect && rect.height > 0 ? rect.height : fallbackStartH,
                                startSnap: captureLyricsSnapshot(),
                                moved: false,
                              };
                              setResizingSheetId(sheet.id);
                            }}
                            onTouchStart={(e) => {
                              if (!e.touches.length) return;
                              e.stopPropagation();
                              const rect = sheetCardRefs.current[sheet.id]?.getBoundingClientRect();
                              const fallbackStartW = lyricsPreviewFullscreen
                                ? fullscreenSheetWidths[sheet.id] || 520
                                : sheet.width || 360;
                              const fallbackStartH = lyricsPreviewFullscreen
                                ? fullscreenSheetHeight || 520
                                : sharedSheetHeight || 420;
                              sheetResizeRef.current = {
                                resizing: true,
                                sheetId: sheet.id,
                                startX: e.touches[0].clientX,
                                startY: e.touches[0].clientY,
                                startWidth: rect && rect.width > 0 ? rect.width : fallbackStartW,
                                startHeight: rect && rect.height > 0 ? rect.height : fallbackStartH,
                                startSnap: captureLyricsSnapshot(),
                                moved: false,
                              };
                              setResizingSheetId(sheet.id);
                            }}
                            className="absolute right-1 bottom-1 w-4 h-4 flex items-center justify-center cursor-nwse-resize opacity-80 hover:opacity-100 select-none touch-none z-10"
                          >
                            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                              <line x1="12" y1="4" x2="4" y2="12" stroke="#f4f4f5" strokeWidth="1.35" strokeLinecap="round" />
                              <line x1="12" y1="8.5" x2="8.5" y2="12" stroke="#f4f4f5" strokeWidth="1.35" strokeLinecap="round" />
                            </svg>
                          </button>
                        </div>

                        {sheet.lockedLines.length > 0 && (
                          <div className="px-2 py-1.5 border-t border-zinc-800 flex flex-wrap items-center gap-1.5 shrink-0">
                            <span className="text-[11px] text-zinc-500 mr-1">Locked:</span>
                            {sheet.lockedLines.map((line, i) => (
                              <span
                                key={`${line}-${i}`}
                                className="inline-flex items-center gap-1.5 bg-[#141417] border border-zinc-800 rounded px-2 py-0.5 text-xs text-zinc-300 max-w-xs"
                              >
                                <span className="truncate">{line}</span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    pushSheetsHistory();
                                    setSheets((prev) =>
                                      prev.map((s) =>
                                        s.id === sheet.id
                                          ? {
                                              ...s,
                                              lockedLines: s.lockedLines.filter((_, idx) => idx !== i),
                                            }
                                          : s
                                      )
                                    );
                                  }}
                                  className="text-zinc-500 hover:text-zinc-100 cursor-pointer"
                                >
                                  <Unlock className="w-3 h-3" />
                                </button>
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  });
                  })()}
                </div>
              </div>
                );
              })()}

              {/* BOTTOM FLOATING CO-WRITER DROPDOWN DOCK (independent resize width, hidden during fullscreen Preview) */}
              {!lyricsPreviewFullscreen && (
              <div
                style={{ maxWidth: dockWidth ? `${dockWidth}px` : '816px' }}
                className="w-full mx-auto space-y-2 shrink-0"
              >
                {cowriterDropdownOpen && !dockMinimized && (
                  <div className="relative bg-[#19191d] border border-zinc-700 rounded-2xl p-3.5 space-y-3 max-h-[min(58vh,520px)] overflow-y-auto">
                    <button
                      type="button"
                      aria-label="Close"
                      title="Close"
                      onClick={closePreviewCowriterPopup}
                      className="absolute top-2.5 right-2.5 w-[18px] h-[18px] rounded-full border border-zinc-700 bg-[#202024] text-zinc-300 hover:bg-zinc-100 hover:text-zinc-950 hover:border-zinc-100 flex items-center justify-center cursor-pointer z-10"
                    >
                      <X className="w-2.5 h-2.5" />
                    </button>

                    <details open className="text-xs">
                      <summary className="cursor-pointer font-semibold text-zinc-200 hover:text-white pr-6">
                        Make your own button
                      </summary>
                      <div className="pt-2.5 space-y-2">
                        <input
                          type="text"
                          maxLength={64}
                          value={customBtnLabelDraft ?? ''}
                          onChange={(e) => setCustomBtnLabelDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              handleAddPreviewCustomButton();
                            }
                          }}
                          placeholder="Title"
                          className="w-full bg-[#0e0e10] border border-zinc-800 rounded px-2.5 py-1.5 text-xs text-zinc-100 placeholder-zinc-500 focus:outline-none focus:border-zinc-600"
                        />
                        <textarea
                          ref={customBtnInstrRef}
                          rows={2}
                          value={customBtnInstrDraft ?? ''}
                          onChange={(e) => {
                            setCustomBtnInstrDraft(e.target.value);
                            resizeCustomBtnInstrTextarea(e.currentTarget);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && !e.shiftKey) {
                              e.preventDefault();
                              handleAddPreviewCustomButton();
                            }
                          }}
                          placeholder="AI directions for the button"
                          className="w-full min-h-[54px] resize-none overflow-hidden bg-[#0e0e10] border border-zinc-800 rounded px-2.5 py-1.5 text-xs leading-relaxed text-zinc-100 placeholder-zinc-500 focus:outline-none focus:border-zinc-600"
                        />
                        {customBtnError && (
                          <div className="p-2 rounded border border-red-900 bg-red-950/40 text-xs text-red-300">
                            {customBtnError}
                          </div>
                        )}
                        {!editingButtonTarget && customButtons.length > 0 && (
                          <div className="flex flex-wrap gap-1.5">
                            {customButtons.map((cb) => (
                              <span
                                key={cb.id}
                                className="inline-flex items-center gap-1.5 bg-[#0e0e10] border border-zinc-800 rounded-full pl-2.5 pr-1.5 py-0.5 text-[11px] text-zinc-200"
                              >
                                <span>{cb.label}</span>
                                <button
                                  type="button"
                                  aria-label={`Remove ${cb.label}`}
                                  title="Remove custom button"
                                  onClick={() => {
                                    pushLyricsHistory();
                                    setCustomButtons((prev) => prev.filter((item) => item.id !== cb.id));
                                  }}
                                  className="w-4 h-4 rounded-full text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 flex items-center justify-center text-xs leading-none cursor-pointer"
                                >
                                  &times;
                                </button>
                              </span>
                            ))}
                          </div>
                        )}
                        <div className="flex justify-center pt-1">
                          <button
                            type="button"
                            onClick={handleAddPreviewCustomButton}
                            className="px-4 py-1.5 text-xs font-semibold rounded bg-zinc-100 text-zinc-950 hover:bg-zinc-200 cursor-pointer whitespace-nowrap"
                          >
                            {editingButtonTarget ? 'OK' : '+ Add Button'}
                          </button>
                        </div>
                      </div>
                    </details>
                  </div>
                )}

                {previewAiError && !dockMinimized && (
                  <div className="p-2.5 rounded-xl border border-red-900/70 bg-red-950/35 text-xs text-red-300 leading-relaxed flex items-center justify-between gap-2">
                    <span>{previewAiError}</span>
                    <button
                      type="button"
                      aria-label="Dismiss error"
                      onClick={() => setPreviewAiError(null)}
                      className="text-red-300 hover:text-white cursor-pointer shrink-0"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                {aiBtnHoldMenu && !dockMinimized && (() => {
                  const heldTarget =
                    aiBtnHoldMenu.kind === 'default'
                      ? defaultAiButtons.find((b) => b.id === aiBtnHoldMenu.id && !b.deleted)
                      : customButtons.find((b) => b.id === aiBtnHoldMenu.id);
                  if (!heldTarget) return null;
                  const canReset = Boolean(heldTarget.edited);
                  const canUndo = Array.isArray(heldTarget.history) && heldTarget.history.length > 0;
                  return (
                    <div
                      ref={aiBtnHoldMenuRef}
                      role="menu"
                      aria-label="AI button options"
                      data-testid="ai-button-hold-menu"
                      style={{ left: `${aiBtnHoldMenu.left}px`, top: `${aiBtnHoldMenu.top}px` }}
                      onMouseDown={(e) => e.stopPropagation()}
                      onClick={(e) => e.stopPropagation()}
                      className="fixed -translate-y-full z-[95] bg-[#19191d] border border-zinc-700 rounded-lg shadow-xl px-1 py-1 inline-flex items-center gap-0.5 text-xs"
                    >
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() =>
                          openPreviewButtonEditor({
                            kind: aiBtnHoldMenu.kind,
                            id: heldTarget.id,
                            label: heldTarget.label,
                            instruction: heldTarget.instruction,
                          })
                        }
                        className="px-2.5 py-1 rounded text-zinc-200 hover:bg-zinc-800 hover:text-white cursor-pointer whitespace-nowrap"
                      >
                        Edit
                      </button>
                      {canReset && (
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => handleResetHeldAiButton(aiBtnHoldMenu.kind, heldTarget.id)}
                          className="px-2.5 py-1 rounded text-zinc-200 hover:bg-zinc-800 hover:text-white cursor-pointer whitespace-nowrap"
                        >
                          Reset
                        </button>
                      )}
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => handleDeleteHeldAiButton(aiBtnHoldMenu.kind, heldTarget.id)}
                        className="px-2.5 py-1 rounded text-red-300 hover:bg-red-950/60 hover:text-red-200 cursor-pointer whitespace-nowrap"
                      >
                        Delete
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        disabled={!canUndo}
                        onClick={() => handleUndoHeldAiButton(aiBtnHoldMenu.kind, heldTarget.id)}
                        className="px-2.5 py-1 rounded text-zinc-200 hover:bg-zinc-800 hover:text-white disabled:text-zinc-500 disabled:opacity-45 disabled:hover:bg-transparent disabled:cursor-not-allowed cursor-pointer whitespace-nowrap"
                      >
                        Undo
                      </button>
                    </div>
                  );
                })()}

                {!dockMinimized && (
                  <div
                    ref={dockCardRef}
                    onMouseDown={(e) => {
                      const target = e.target as HTMLElement | null;
                      if (target && target.closest('button, input, textarea, [role="scrollbar"], details, summary')) {
                        return;
                      }
                      const rect = dockCardRef.current?.getBoundingClientRect();
                      if (!rect || rect.width <= 0) return;
                      e.preventDefault();
                      const dir: 1 | -1 = e.clientX < rect.left + rect.width / 2 ? -1 : 1;
                      dockWidthResizeRef.current = {
                        resizing: true,
                        startX: e.clientX,
                        startWidth: rect.width,
                        dir,
                      };
                      setIsResizingDockWidth(true);
                    }}
                    className="relative bg-[#19191d] border border-zinc-800 rounded-2xl px-3.5 pt-2 pb-2.5 cursor-ew-resize"
                  >
                    <button
                      type="button"
                      aria-label="Minimize"
                      title="Minimize"
                      onClick={() => {
                        setMagicCirclePos((prev) => {
                          const vw = Number(window.innerWidth) || 1280;
                          const vh = Number(window.innerHeight) || 720;
                          if (prev) {
                            return {
                              left: Math.round(Math.max(8, Math.min(vw - 52, prev.left))),
                              top: Math.round(Math.max(8, Math.min(vh - 52, prev.top))),
                            };
                          }
                          const rect = dockCardRef.current?.getBoundingClientRect();
                          const initLeft =
                            rect && rect.width > 0
                              ? Math.round(rect.left + rect.width / 2 - 22)
                              : Math.round(vw / 2 - 22);
                          const initTop =
                            rect && rect.height > 0
                              ? Math.round(rect.bottom - 52)
                              : Math.round(vh - 106);
                          return {
                            left: Math.max(8, Math.min(vw - 52, initLeft)),
                            top: Math.max(8, Math.min(vh - 52, initTop)),
                          };
                        });
                        setCowriterDropdownOpen(false);
                        setDockMinimized(true);
                      }}
                      className="absolute top-1.5 right-2 w-[18px] h-[18px] rounded-full text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 flex items-center justify-center cursor-pointer z-10"
                    >
                      <X className="w-3 h-3" />
                    </button>
                    <div ref={dockButtonsAreaRef} className="flex items-center gap-2 pb-0 pr-4 mb-1.5">
                    <div
                      ref={dockChipsRowRef}
                      onScroll={syncDockScroll}
                      className="flex-1 min-w-0 flex items-center gap-1.5 overflow-x-auto px-1 py-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                    >
                      <button
                        type="button"
                        onClick={() => openPreviewLyricistModal('list')}
                        className={`px-3 py-1 text-xs font-semibold rounded-full whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                          activeLyricists.length > 0
                            ? 'bg-zinc-100 text-zinc-950 border border-zinc-100 hover:bg-white'
                            : 'text-zinc-100 border border-dashed border-zinc-600 hover:border-zinc-400 hover:bg-zinc-800/60'
                        }`}
                      >
                        {activeLyricists.length === 1
                          ? `+ Lyricist · ${activeLyricists[0].name}`
                          : activeLyricists.length > 1
                          ? `+ Lyricist · ${activeLyricists[0].name} (+${activeLyricists.length - 1})`
                          : '+ Lyricist'}
                      </button>
                      {defaultAiButtons
                        .filter((db) => !db.deleted)
                        .map((db) => (
                          <button
                            key={db.id}
                            type="button"
                            disabled={previewAiLoading}
                            onMouseDown={(e) => startAiBtnHold(e, 'default', db.id)}
                            onMouseMove={moveAiBtnHold}
                            onMouseUp={cancelAiBtnHoldTimer}
                            onMouseLeave={cancelAiBtnHoldTimer}
                            onBlur={cancelAiBtnHoldTimer}
                            onClick={(e) => {
                              const sup = aiBtnHoldSuppressRef.current;
                              if (sup) {
                                aiBtnHoldSuppressRef.current = null;
                                if (
                                  sup.key === `default:${db.id}` &&
                                  (sup.releasedAt === 0 || Date.now() - sup.releasedAt < 300)
                                ) {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  return;
                                }
                              }
                              setAiBtnHoldMenu(null);
                              if (db.edited) {
                                setActiveMode('custom');
                                runPreviewAiGeneration('custom', {
                                  customButton: {
                                    id: db.id,
                                    label: db.label,
                                    instruction: db.instruction,
                                  },
                                  label: db.label,
                                });
                              } else {
                                setActiveMode(db.id);
                                runPreviewAiGeneration(db.id, { label: db.label });
                              }
                            }}
                            className="px-3 py-1 text-xs font-medium text-zinc-200 bg-[#202024] border border-zinc-800 hover:border-zinc-600 disabled:opacity-50 rounded-full whitespace-nowrap cursor-pointer select-none"
                          >
                            {db.label}
                          </button>
                        ))}
                      {customButtons.map((cb) => (
                        <button
                          key={cb.id}
                          type="button"
                          disabled={previewAiLoading}
                          onMouseDown={(e) => startAiBtnHold(e, 'custom', cb.id)}
                          onMouseMove={moveAiBtnHold}
                          onMouseUp={cancelAiBtnHoldTimer}
                          onMouseLeave={cancelAiBtnHoldTimer}
                          onBlur={cancelAiBtnHoldTimer}
                          onClick={(e) => {
                            const sup = aiBtnHoldSuppressRef.current;
                            if (sup) {
                              aiBtnHoldSuppressRef.current = null;
                              if (
                                sup.key === `custom:${cb.id}` &&
                                (sup.releasedAt === 0 || Date.now() - sup.releasedAt < 300)
                              ) {
                                e.preventDefault();
                                e.stopPropagation();
                                return;
                              }
                            }
                            setAiBtnHoldMenu(null);
                            setActiveMode('custom');
                            runPreviewAiGeneration('custom', { customButton: cb, label: cb.label });
                          }}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            openPreviewCustomButtonEditor(cb);
                          }}
                          className="px-3 py-1 text-xs font-medium text-zinc-200 bg-[#202024] border border-zinc-800 hover:border-zinc-600 disabled:opacity-50 rounded-full whitespace-nowrap cursor-pointer select-none"
                        >
                          {cb.label}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      onClick={togglePreviewCowriterCreatePopup}
                      title="Create AI button"
                      aria-label="Create AI button"
                      aria-expanded={cowriterDropdownOpen}
                      className="w-[26px] h-[26px] shrink-0 rounded-full border border-zinc-700 bg-[#202024] text-zinc-400 hover:text-zinc-100 hover:border-zinc-500 flex items-center justify-center text-base leading-none cursor-pointer"
                    >
                      &rsaquo;
                    </button>
                  </div>

                  {/* Interactive Horizontal Draggable Gray Line Above Prompt Input */}
                  <div
                    ref={dockScrollTrackRef}
                    role="scrollbar"
                    aria-orientation="horizontal"
                    aria-label="Drag left or right to browse all AI buttons"
                    onMouseDown={(ev) => {
                      const row = dockChipsRowRef.current;
                      const track = dockScrollTrackRef.current;
                      if (!row || !track) return;
                      if (dockWheelAnimRef.current.rafId !== null) {
                        cancelAnimationFrame(dockWheelAnimRef.current.rafId);
                        dockWheelAnimRef.current.rafId = null;
                      }
                      const sw = row.scrollWidth || 0;
                      const cw = row.clientWidth || 0;
                      if (sw <= cw) return;
                      ev.preventDefault();
                      const rect = track.getBoundingClientRect();
                      const trackW = Math.max(1, rect.width || cw || 320);
                      if (ev.target === track) {
                        const ratio = Math.max(0, Math.min(1, (ev.clientX - rect.left) / trackW));
                        row.scrollLeft = ratio * Math.max(0, sw - cw);
                        syncDockScroll();
                      }
                      dockWheelAnimRef.current.currentScrollLeft = row.scrollLeft || 0;
                      dockWheelAnimRef.current.targetScrollLeft = row.scrollLeft || 0;
                      dockDragRef.current = {
                        dragging: true,
                        startX: ev.clientX,
                        startScrollLeft: row.scrollLeft || 0,
                      };
                      setDockTrackDragging(true);
                    }}
                    onTouchStart={(ev) => {
                      const row = dockChipsRowRef.current;
                      const track = dockScrollTrackRef.current;
                      if (!row || !track || !ev.touches.length) return;
                      if (dockWheelAnimRef.current.rafId !== null) {
                        cancelAnimationFrame(dockWheelAnimRef.current.rafId);
                        dockWheelAnimRef.current.rafId = null;
                      }
                      const sw = row.scrollWidth || 0;
                      const cw = row.clientWidth || 0;
                      if (sw <= cw) return;
                      const clientX = ev.touches[0].clientX;
                      const rect = track.getBoundingClientRect();
                      const trackW = Math.max(1, rect.width || cw || 320);
                      if (ev.target === track) {
                        const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / trackW));
                        row.scrollLeft = ratio * Math.max(0, sw - cw);
                        syncDockScroll();
                      }
                      dockWheelAnimRef.current.currentScrollLeft = row.scrollLeft || 0;
                      dockWheelAnimRef.current.targetScrollLeft = row.scrollLeft || 0;
                      dockDragRef.current = {
                        dragging: true,
                        startX: clientX,
                        startScrollLeft: row.scrollLeft || 0,
                      };
                      setDockTrackDragging(true);
                    }}
                    className={`relative w-full h-3.5 mb-2 flex items-center select-none touch-none ${
                      dockTrackDragging ? 'cursor-grabbing' : 'cursor-grab'
                    }`}
                  >
                    <div className="w-full h-[3px] rounded-full bg-[#2b2b33]" />
                    <div
                      style={{
                        width: `${dockScrollMetrics.widthPct.toFixed(2)}%`,
                        left: `${dockScrollMetrics.leftPct.toFixed(2)}%`,
                      }}
                      className={`absolute top-1/2 -translate-y-1/2 h-1 rounded-full transition-colors ${
                        dockTrackDragging ? 'bg-zinc-500' : 'bg-zinc-600 hover:bg-zinc-500'
                      }`}
                    />
                  </div>

                  <div className="relative space-y-1.5">
                    {lyricsPlusMenuOpen && (
                      <div className="absolute bottom-full mb-2 left-0 w-72 bg-[#18181c] border border-zinc-700 rounded-xl shadow-2xl p-1.5 z-50 space-y-0.5">
                        <button
                          type="button"
                          disabled={lyricsTranscribing}
                          onClick={() => {
                            setLyricsPlusMenuOpen(false);
                            lyricsAudioFileInputRef.current?.click();
                          }}
                          className="w-full flex items-center gap-2 text-left px-2.5 py-1.5 rounded-md hover:bg-zinc-800 text-xs text-zinc-100 cursor-pointer disabled:opacity-50"
                        >
                          <Upload className="w-3.5 h-3.5 text-zinc-300" />
                          <span>Transcribe audio file (WAV, MP3, FLAC, M4A)</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleLyricsRecordAndTranscribeToggle()}
                          className="w-full flex items-center gap-2 text-left px-2.5 py-1.5 rounded-md hover:bg-zinc-800 text-xs text-zinc-100 cursor-pointer"
                        >
                          <Mic className="w-3.5 h-3.5 text-zinc-300" />
                          <span>
                            {lyricsRecordingTranscribe
                              ? 'Stop & transcribe recording'
                              : 'Record & transcribe real-time audio'}
                          </span>
                        </button>
                        <div className="border-t border-zinc-800 mt-1 pt-1.5 px-2 pb-1 space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[10px] font-semibold uppercase tracking-wide text-zinc-400">
                              Microphone Input
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                setLyricsAutoInputMode((v) => !v);
                                void refreshLyricsAudioInputs();
                              }}
                              className={`px-2 py-0.5 rounded-full text-[10px] font-bold border cursor-pointer ${
                                lyricsAutoInputMode
                                  ? 'bg-zinc-100 text-zinc-950 border-zinc-100'
                                  : 'bg-zinc-900 text-zinc-300 border-zinc-700 hover:border-zinc-500'
                              }`}
                              title="Auto-detects Apollo Twin USB first, then pro interfaces, USB mics, and built-in mic"
                            >
                              Auto {lyricsAutoInputMode ? 'ON' : 'OFF'}
                            </button>
                          </div>
                          <select
                            value={selectedLyricsAudioInput?.deviceId || ''}
                            onChange={(e) => {
                              setLyricsAutoInputMode(false);
                              setLyricsSelectedInputId(e.target.value);
                            }}
                            aria-label="Lyrics microphone or audio interface"
                            className="w-full bg-[#101013] border border-zinc-700 rounded-md px-2 py-1 text-[11px] text-zinc-200"
                          >
                            {lyricsAudioInputs.length === 0 ? (
                              <option value="">Default System Mic (auto)</option>
                            ) : (
                              lyricsAudioInputs.map((d) => (
                                <option key={d.deviceId} value={d.deviceId}>
                                  {d.isApollo ? `★ ${d.label}` : d.label}
                                </option>
                              ))
                            )}
                          </select>
                          {selectedLyricsAudioInput?.isProInterface && (
                            <select
                              value={lyricsSelectedChannel}
                              onChange={(e) =>
                                setLyricsSelectedChannel(
                                  e.target.value as 'Input 1' | 'Input 2' | 'Stereo (1+2)'
                                )
                              }
                              aria-label="Lyrics interface input channel"
                              className="w-full bg-[#101013] border border-zinc-700 rounded-md px-2 py-1 text-[11px] text-zinc-200"
                            >
                              {selectedLyricsAudioInput.channels.map((ch) => (
                                <option key={ch} value={ch}>
                                  {ch}
                                </option>
                              ))}
                            </select>
                          )}
                        </div>
                      </div>
                    )}

                    {(lyricsDictating || lyricsRecordingTranscribe || lyricsTranscribing) && (
                      <div
                        className="px-3 py-1.5 rounded-lg border border-zinc-700 bg-[#141417] flex items-center justify-between gap-3 text-xs text-zinc-200"
                        role="status"
                        aria-live="polite"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className={`w-2 h-2 rounded-full shrink-0 ${
                              lyricsDictating || lyricsRecordingTranscribe
                                ? 'bg-red-500 animate-pulse'
                                : 'bg-amber-400 animate-pulse'
                            }`}
                          />
                          <span className="truncate font-medium">
                            {lyricsTranscribing
                              ? 'Transcribing audio...'
                              : lyricsRecordingTranscribe
                              ? `Recording to transcribe · ${
                                  selectedLyricsAudioInput?.label || lyricsMicLabel || 'Default Mic'
                                }${
                                  selectedLyricsAudioInput?.isProInterface
                                    ? ` (${lyricsSelectedChannel})`
                                    : ''
                                }`
                              : `Listening · ${
                                  selectedLyricsAudioInput?.label || lyricsMicLabel || 'Default Mic'
                                }${
                                  selectedLyricsAudioInput?.isProInterface
                                    ? ` (${lyricsSelectedChannel})`
                                    : ''
                                }`}
                          </span>
                        </div>
                        {(lyricsDictating || lyricsRecordingTranscribe) && (
                          <div className="flex items-center gap-2 shrink-0">
                            <div
                              className="w-20 h-1.5 rounded-full bg-zinc-800 overflow-hidden"
                              aria-label="Live microphone input level"
                            >
                              <div
                                className="h-full bg-emerald-400 transition-[width] duration-75"
                                style={{ width: `${Math.round(lyricsMicLevel * 100)}%` }}
                              />
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                if (lyricsRecordingTranscribe) stopLyricsTranscribeRecording();
                                else stopLyricsDictation();
                              }}
                              className="px-2 py-0.5 rounded bg-zinc-800 hover:bg-red-900/70 border border-zinc-600 text-[11px] font-semibold text-zinc-100 cursor-pointer"
                            >
                              {lyricsRecordingTranscribe ? 'Stop & Transcribe' : 'Stop'}
                            </button>
                          </div>
                        )}
                      </div>
                    )}

                    <input
                      ref={lyricsAudioFileInputRef}
                      type="file"
                      accept="audio/*,.wav,.mp3,.flac,.m4a,.ogg,.opus,.aac,.webm"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0] || null;
                        e.target.value = '';
                        void handleLyricsTranscribeFile(f);
                      }}
                    />

                    <div className="ai-composer-glow bg-[#141417] border border-zinc-700/90 rounded-[24px] py-1 px-2 shadow-lg">
                      {lyricsPendingTranscript && (
                        <div className="flex flex-wrap items-center gap-1.5 px-1.5 pb-1.5 pt-0.5">
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-zinc-800 border border-zinc-700 text-[11px] text-zinc-100">
                            <span className="truncate max-w-[180px]">
                              Transcript: {lyricsPendingTranscript.name}
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                insertTextAtActiveSheetCursor(lyricsPendingTranscript.text);
                                setLyricsPendingTranscript(null);
                              }}
                              title="Insert transcribed lines at active Lyrics sheet cursor"
                              className="px-1.5 py-0.5 rounded bg-zinc-100 hover:bg-white text-zinc-950 font-semibold text-[10px] cursor-pointer"
                            >
                              Insert to Sheet
                            </button>
                            <button
                              type="button"
                              onClick={() => setLyricsPendingTranscript(null)}
                              aria-label="Remove transcript attachment"
                              className="text-zinc-400 hover:text-zinc-100 cursor-pointer"
                            >
                              ×
                            </button>
                          </span>
                        </div>
                      )}

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setLyricsPlusMenuOpen((v) => !v)}
                          aria-label="Transcribe audio or attach"
                          className="w-8 h-8 shrink-0 rounded-full bg-[#202024] hover:bg-zinc-700 text-zinc-200 flex items-center justify-center cursor-pointer"
                        >
                          <Plus className="w-4 h-4" />
                        </button>

                        <input
                          type="text"
                          value={aiRequest}
                          onChange={(e) => setAiRequest(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && !e.shiftKey) {
                              e.preventDefault();
                              if (previewAiLoadingRef.current) return;
                              const trimmedPrompt = aiRequest.trim();
                              const txSuffix = lyricsPendingTranscript
                                ? `\n\n[Audio Transcript — ${lyricsPendingTranscript.name}]:\n${lyricsPendingTranscript.formattedText}`
                                : '';
                              if (trimmedPrompt || lyricsPendingTranscript) {
                                const fullPrompt = `${trimmedPrompt}${txSuffix}`.trim();
                                runPreviewAiGeneration('prompt', { label: fullPrompt });
                                setAiRequest('');
                                setLyricsPendingTranscript(null);
                              } else {
                                runPreviewAiGeneration(activeMode);
                              }
                            }
                          }}
                          placeholder="Ask AI to write or change lyrics..."
                          className="flex-1 min-w-0 bg-transparent border-none text-xs text-zinc-100 placeholder-zinc-400 focus:outline-none px-1 py-1"
                        />

                        <button
                          type="button"
                          onClick={() => void handleLyricsDictateToggle()}
                          title="Dictate"
                          aria-label="Microphone dictation"
                          aria-pressed={lyricsDictating}
                          className={`w-8 h-8 shrink-0 rounded-full flex items-center justify-center cursor-pointer ${
                            lyricsDictating
                              ? 'bg-red-950/70 border border-red-500 text-red-300'
                              : 'text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100'
                          }`}
                        >
                          {lyricsDictating ? (
                            <Square className="w-3.5 h-3.5 fill-current" />
                          ) : (
                            <Mic className="w-4 h-4" />
                          )}
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            if (lyricsDictating) stopLyricsDictation();
                            if (lyricsRecordingTranscribe) stopLyricsTranscribeRecording();
                            setLyricsPlusMenuOpen(false);
                            setLyricsVoiceOpen(true);
                          }}
                          aria-label="Start Voice"
                          title="Start Voice"
                          className="w-8 h-8 shrink-0 rounded-full bg-[#e4e4e7] hover:bg-white text-[#09090b] flex items-center justify-center cursor-pointer"
                        >
                          <AudioWaveform className="w-4 h-4" />
                        </button>

                        <button
                          type="button"
                          disabled={previewAiLoading}
                          onClick={() => {
                            const trimmedPrompt = aiRequest.trim();
                            const txSuffix = lyricsPendingTranscript
                              ? `\n\n[Audio Transcript — ${lyricsPendingTranscript.name}]:\n${lyricsPendingTranscript.formattedText}`
                              : '';
                            if (trimmedPrompt || lyricsPendingTranscript) {
                              const fullPrompt = `${trimmedPrompt}${txSuffix}`.trim();
                              runPreviewAiGeneration('prompt', { label: fullPrompt });
                              setAiRequest('');
                              setLyricsPendingTranscript(null);
                            } else {
                              runPreviewAiGeneration(activeMode);
                            }
                          }}
                          title="Generate"
                          aria-label="Send lyrics prompt"
                          className={`w-8 h-8 shrink-0 rounded-full border border-zinc-700 bg-[#202024] hover:bg-zinc-100 hover:text-zinc-950 text-zinc-200 flex items-center justify-center cursor-pointer disabled:opacity-60 ${
                            previewAiLoading ? 'animate-pulse' : ''
                          }`}
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
                )}

                {dockMinimized && (
                  <button
                    type="button"
                    aria-label="Open AI Lyrics bar"
                    title="Click to open AI Lyrics bar (or drag to move)"
                    onMouseDown={(ev) => {
                      ev.preventDefault();
                      const rect = ev.currentTarget.getBoundingClientRect();
                      const fallbackLeft = magicCirclePos?.left ?? Math.round((window.innerWidth || 1280) / 2 - 22);
                      const fallbackTop = magicCirclePos?.top ?? Math.round((window.innerHeight || 720) - 106);
                      const origLeft = rect && rect.width > 0 ? rect.left : fallbackLeft;
                      const origTop = rect && rect.height > 0 ? rect.top : fallbackTop;
                      magicDragRef.current = {
                        dragging: true,
                        moved: false,
                        startX: ev.clientX,
                        startY: ev.clientY,
                        origLeft,
                        origTop,
                        suppressClick: false,
                      };
                      setIsDraggingMagic(true);
                    }}
                    onTouchStart={(ev) => {
                      if (!ev.touches.length) return;
                      const rect = ev.currentTarget.getBoundingClientRect();
                      const fallbackLeft = magicCirclePos?.left ?? Math.round((window.innerWidth || 1280) / 2 - 22);
                      const fallbackTop = magicCirclePos?.top ?? Math.round((window.innerHeight || 720) - 106);
                      const origLeft = rect && rect.width > 0 ? rect.left : fallbackLeft;
                      const origTop = rect && rect.height > 0 ? rect.top : fallbackTop;
                      magicDragRef.current = {
                        dragging: true,
                        moved: false,
                        startX: ev.touches[0].clientX,
                        startY: ev.touches[0].clientY,
                        origLeft,
                        origTop,
                        suppressClick: false,
                      };
                      setIsDraggingMagic(true);
                    }}
                    onClick={() => {
                      if (magicDragRef.current.suppressClick) {
                        magicDragRef.current.suppressClick = false;
                        return;
                      }
                      setDockMinimized(false);
                    }}
                    style={{
                      left: `${magicCirclePos?.left ?? 618}px`,
                      top: `${magicCirclePos?.top ?? 560}px`,
                    }}
                    className={`fixed z-[65] w-11 h-11 rounded-full bg-[#242429] border border-[#383842] shadow-[0_8px_22px_rgba(0,0,0,0.65)] hover:border-zinc-400 flex items-center justify-center select-none touch-none transition-transform duration-150 ${
                      isDraggingMagic ? 'cursor-grabbing scale-105' : 'cursor-grab hover:scale-105'
                    }`}
                  >
                    <svg width="24" height="24" viewBox="0 0 48 48" fill="none" aria-hidden="true">
                      <rect x="13" y="21.5" width="21" height="5" rx="2.2" transform="rotate(-45 24 24)" fill="#ffffff" />
                      <rect x="27.8" y="22.35" width="4.2" height="3.3" rx="0.9" transform="rotate(-45 24 24)" fill="#242429" />
                      <path d="M16.5 11.5 Q17.2 15.8 21.5 16.5 Q17.2 17.2 16.5 21.5 Q15.8 17.2 11.5 16.5 Q15.8 15.8 16.5 11.5 Z" fill="#ffffff" />
                      <path d="M33.5 9.5 Q34.2 13.8 38.5 14.5 Q34.2 15.2 33.5 19.5 Q32.8 15.2 28.5 14.5 Q32.8 13.8 33.5 9.5 Z" fill="#ffffff" />
                      <path d="M33 25.5 Q33.7 29.8 38 30.5 Q33.7 31.2 33 35.5 Q32.3 31.2 28 30.5 Q32.3 29.8 33 25.5 Z" fill="#ffffff" />
                    </svg>
                  </button>
                )}
              </div>
              )}
              {previewAiLoading && (dockMinimized || lyricsPreviewFullscreen) && (
                <div
                  role="status"
                  className="fixed bottom-16 left-1/2 -translate-x-1/2 z-[80] px-3 py-1.5 rounded-xl border border-zinc-700 bg-[#19191d] text-xs text-zinc-200 shadow-2xl animate-pulse"
                >
                  Generating lyrics...
                </div>
              )}
              {previewAiError && (dockMinimized || lyricsPreviewFullscreen) && (
                <div
                  role="alert"
                  className="fixed bottom-16 left-1/2 -translate-x-1/2 z-[80] max-w-[min(720px,92vw)] px-3 py-2 rounded-xl border border-red-900/70 bg-[#241013] text-xs text-red-300 shadow-2xl flex items-center gap-2"
                >
                  <span>{previewAiError}</span>
                  <button
                    type="button"
                    aria-label="Dismiss floating error"
                    onClick={() => setPreviewAiError(null)}
                    className="text-red-300 hover:text-white cursor-pointer shrink-0"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </section>
          </div>

          {/* RIGHT-CLICK CONTEXT MENU */}
          {contextMenu && (
            <div
              onClick={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
              onTouchStart={(e) => e.stopPropagation()}
              onContextMenu={(e) => e.preventDefault()}
              style={{
                left: typeof window !== 'undefined' ? Math.max(8, Math.min(contextMenu.x, window.innerWidth - 224)) : contextMenu.x,
                top: typeof window !== 'undefined' ? Math.max(8, Math.min(contextMenu.y, window.innerHeight - 280)) : contextMenu.y,
              }}
              className="fixed z-[144] min-w-[210px] max-h-[calc(100dvh-16px)] overflow-y-auto bg-[#19191d] border border-zinc-700 rounded-xl p-1.5 shadow-2xl flex flex-col gap-0.5"
            >
              <button
                type="button"
                disabled={!contextMenu.hasSelection}
                onClick={async () => {
                  const { selStart, selEnd, hasSelection, sheetId } = contextMenu;
                  setContextMenu(null);
                  if (!hasSelection) return;
                  const targetSheet = sheetsRef.current.find((s) => s.id === sheetId);
                  if (!targetSheet) return;
                  const currText = targetSheet.lyricsText || '';
                  const selected = currText.slice(selStart, selEnd);
                  pushSheetsHistory();
                  await writePreviewClipboard(selected);
                  const updated = currText.slice(0, selStart) + currText.slice(selEnd);
                  setSheets((prev) => prev.map((s) => (s.id === sheetId ? { ...s, lyricsText: updated } : s)));
                  requestAnimationFrame(() => {
                    const node = sheetTextareaRefs.current[sheetId];
                    if (node) {
                      node.focus();
                      node.setSelectionRange(selStart, selStart);
                    }
                  });
                }}
                className="text-left px-2.5 py-1.5 rounded text-xs text-zinc-200 hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
              >
                Cut
              </button>
              <button
                type="button"
                disabled={!contextMenu.hasSelection}
                onClick={async () => {
                  const { selStart, selEnd, hasSelection, sheetId } = contextMenu;
                  setContextMenu(null);
                  if (!hasSelection) return;
                  const targetSheet = sheetsRef.current.find((s) => s.id === sheetId);
                  if (!targetSheet) return;
                  const selected = (targetSheet.lyricsText || '').slice(selStart, selEnd);
                  const node = sheetTextareaRefs.current[sheetId];
                  if (node) {
                    node.focus();
                    node.setSelectionRange(selStart, selEnd);
                  }
                  await writePreviewClipboard(selected);
                }}
                className="text-left px-2.5 py-1.5 rounded text-xs text-zinc-200 hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
              >
                Copy
              </button>
              <button
                type="button"
                onClick={async () => {
                  const { selStart, selEnd, sheetId } = contextMenu;
                  setContextMenu(null);
                  const targetSheet = sheetsRef.current.find((s) => s.id === sheetId);
                  if (!targetSheet) return;
                  const currText = targetSheet.lyricsText || '';
                  const applyLyricsPaste = (txt: string) => {
                    if (!txt) return;
                    setInternalClipboard(txt);
                    recordTrackedClipboardText(txt);
                    pushSheetsHistory();
                    const updated = currText.slice(0, selStart) + txt + currText.slice(selEnd);
                    const nextCaret = selStart + txt.length;
                    setSheets((prev) => prev.map((s) => (s.id === sheetId ? { ...s, lyricsText: updated } : s)));
                    requestAnimationFrame(() => {
                      const node = sheetTextareaRefs.current[sheetId];
                      if (node) {
                        node.focus();
                        node.setSelectionRange(nextCaret, nextCaret);
                      }
                    });
                  };
                  const clipRes = await readUniversalClipboard(internalClipboard);
                  if ((clipRes.source === 'desktop' || clipRes.source === 'browser') && clipRes.text) {
                    applyLyricsPaste(clipRes.text);
                    return;
                  }
                  if (clipRes.source === 'blocked') {
                    setQuickPasteModal({
                      label: `Paste into Sheet ${targetSheet.sheetNumber || ''}`.trim(),
                      onApply: applyLyricsPaste,
                    });
                    return;
                  }
                  if (clipRes.text) {
                    applyLyricsPaste(clipRes.text);
                    return;
                  }
                  const node = sheetTextareaRefs.current[sheetId];
                  if (node) {
                    node.focus();
                    node.setSelectionRange(selStart, selEnd);
                  }
                }}
                className="text-left px-2.5 py-1.5 rounded text-xs text-zinc-200 hover:bg-zinc-800 cursor-pointer"
              >
                Paste
              </button>
              <button
                type="button"
                onClick={() => {
                  const { sheetId } = contextMenu;
                  setContextMenu(null);
                  requestAnimationFrame(() => {
                    const node = sheetTextareaRefs.current[sheetId];
                    if (node) {
                      node.focus();
                      node.setSelectionRange(0, node.value.length);
                    }
                  });
                }}
                className="text-left px-2.5 py-1.5 rounded text-xs text-zinc-200 hover:bg-zinc-800 cursor-pointer"
              >
                Select all
              </button>
              <button
                type="button"
                disabled={previewAiLoading}
                onClick={() => {
                  const { sheetId, selStart, selEnd, insertPos, priorContext } = contextMenu;
                  setContextMenu(null);
                  runPreviewAiGeneration('next_line', {
                    label: 'Generate next line',
                    sheetId,
                    anchorOverride: { selStart, selEnd, insertPos, priorContext },
                  });
                }}
                className="text-left px-2.5 py-1.5 rounded text-xs font-bold text-white hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
              >
                Generate next line
              </button>
              <div className="h-px bg-zinc-800 my-1" />
              <button
                type="button"
                disabled={!contextMenu.hasSelection || previewAiLoading}
                onClick={() => {
                  const { sheetId, selStart, selEnd, insertPos, priorContext } = contextMenu;
                  setContextMenu(null);
                  runPreviewAiGeneration('rewrite', {
                    label: 'Rewrite selection',
                    sheetId,
                    anchorOverride: { selStart, selEnd, insertPos, priorContext },
                  });
                }}
                className="text-left px-2.5 py-1.5 rounded text-xs text-zinc-200 hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
              >
                Rewrite selection
              </button>
              <button
                type="button"
                disabled={previewAiLoading}
                onClick={() => {
                  const { sheetId, selStart, selEnd, insertPos, priorContext } = contextMenu;
                  setContextMenu(null);
                  runPreviewAiGeneration('rhymes', {
                    label: 'Suggest rhymes',
                    sheetId,
                    anchorOverride: { selStart, selEnd, insertPos, priorContext },
                  });
                }}
                className="text-left px-2.5 py-1.5 rounded text-xs text-zinc-200 hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
              >
                Suggest rhymes
              </button>
              <button
                type="button"
                onClick={() => {
                  const { selStart, selEnd, sheetId } = contextMenu;
                  setContextMenu(null);
                  lockSelectedLines(selStart, selEnd, sheetId);
                }}
                className="text-left px-2.5 py-1.5 rounded text-xs text-zinc-200 hover:bg-zinc-800 cursor-pointer"
              >
                Lock line
              </button>
              <div className="h-px bg-zinc-800 my-1" />
              {['Verse', 'Bridge', 'Chorus'].map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => {
                    const { insertPos, sheetId } = contextMenu;
                    setContextMenu(null);
                    insertSectionTag(tag, insertPos, sheetId);
                  }}
                  className="text-left px-2.5 py-1.5 rounded text-xs text-zinc-300 hover:bg-zinc-800 cursor-pointer"
                >
                  [{tag}] Insert
                </button>
              ))}
              <div className="h-px bg-zinc-800 my-1" />
              <button
                type="button"
                onMouseEnter={(e) => {
                  const node = sheetTextareaRefs.current[contextMenu.sheetId];
                  if (!node) return;
                  spellCheckerRef.current?.openSubmenuFromTrigger(
                    e.currentTarget.getBoundingClientRect(),
                    node,
                    contextMenu.clientX,
                    contextMenu.clientY
                  );
                }}
                onTouchStart={(e) => {
                  spellCheckerRef.current?.cancelHideSubmenu();
                  const node = sheetTextareaRefs.current[contextMenu.sheetId];
                  if (!node) return;
                  spellCheckerRef.current?.openSubmenuFromTrigger(
                    e.currentTarget.getBoundingClientRect(),
                    node,
                    contextMenu.clientX,
                    contextMenu.clientY
                  );
                }}
                onMouseLeave={() => spellCheckerRef.current?.scheduleHideSubmenu()}
                onClick={(e) => {
                  e.stopPropagation();
                  const node = sheetTextareaRefs.current[contextMenu.sheetId];
                  if (!node) return;
                  spellCheckerRef.current?.openSubmenuFromTrigger(
                    e.currentTarget.getBoundingClientRect(),
                    node,
                    contextMenu.clientX,
                    contextMenu.clientY
                  );
                }}
                className="w-full text-left px-2.5 py-1.5 rounded text-xs text-zinc-200 hover:bg-zinc-800 flex items-center justify-between cursor-pointer"
              >
                <span>Spelling</span>
                <ChevronRight className="w-3.5 h-3.5 text-zinc-400" />
              </button>
            </div>
          )}

          {/* COMPACT BOTTOM INSTRUMENTAL PLAYER */}
          <footer
            onMouseDown={(e) => {
              const el = e.target as HTMLElement | null;
              footerPointerDownBlockedRef.current = Boolean(
                el?.closest('button, input, label, [role="slider"], [data-no-footer-fs="true"]')
              );
            }}
            onTouchStart={(e) => {
              const el = e.target as HTMLElement | null;
              footerPointerDownBlockedRef.current = Boolean(
                el?.closest('button, input, label, [role="slider"], [data-no-footer-fs="true"]')
              );
            }}
            onClick={(e) => {
              if (footerPointerDownBlockedRef.current) {
                footerPointerDownBlockedRef.current = false;
                return;
              }
              const el = e.target as HTMLElement | null;
              if (el?.closest('button, input, label, [role="slider"], [data-no-footer-fs="true"]')) {
                return;
              }
              setMainInstFullscreenOpen(true);
            }}
            className="relative min-h-[54px] border-t border-zinc-800 bg-[#141417] pl-5 sm:pl-9 pr-8 sm:pr-11 py-1.5 flex flex-nowrap items-center justify-between gap-2 sm:gap-4 shrink-0 overflow-hidden cursor-pointer"
          >
            {/* Far Top-Right Corner Fullscreen Square Icon Logo */}
            <button
              type="button"
              aria-label="Fullscreen"
              title="Fullscreen"
              onMouseDown={(e) => {
                e.stopPropagation();
                footerPointerDownBlockedRef.current = true;
              }}
              onClick={(e) => {
                e.stopPropagation();
                footerPointerDownBlockedRef.current = false;
                setMainInstFullscreenOpen(true);
              }}
              className="absolute top-1 right-1.5 w-4 h-4 rounded text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 flex items-center justify-center cursor-pointer z-10"
            >
              <Maximize2 className="w-3 h-3" />
            </button>

            <audio
              ref={audioRef}
              src={audioUrl || undefined}
              preload="auto"
              loop={loopActive && !mainSelection}
              onLoadedMetadata={() => {
                if (audioRef.current) {
                  audioRef.current.volume = volume;
                  applyBitTransparentAudio(audioRef.current);
                  const dur = audioRef.current.duration || 0;
                  const liveSel = normalizeMainSelection(mainSelectionRef.current, dur);
                  audioRef.current.loop = loopActiveRef.current && !liveSel;
                  setDuration(dur);
                }
              }}
              onSeeked={() => {
                const a = audioRef.current;
                if (!a || gaplessLoopRef.current.playing) return;
                const dur = a.duration || durationRef.current || 0;
                const evalRes = evaluateSelectionPlaybackBoundary({
                  currentTimeSec: a.currentTime,
                  durationSec: dur,
                  selection: mainSelectionRef.current,
                  loopActive: loopActiveRef.current,
                  seeking: false,
                  seekGuard: selectionSeekGuardRef.current,
                });
                selectionSeekGuardRef.current = evalRes.nextSeekGuard;
                currentTimeRef.current = a.currentTime;
                setCurrentTime(a.currentTime);
              }}
              onTimeUpdate={() => {
                if (gaplessLoopRef.current.playing) return;
                const a = audioRef.current;
                if (!a) return;
                const dur = a.duration || durationRef.current || 0;
                const evalRes = evaluateSelectionPlaybackBoundary({
                  currentTimeSec: a.currentTime,
                  durationSec: dur,
                  selection: mainSelectionRef.current,
                  loopActive: loopActiveRef.current,
                  seeking: a.seeking,
                  seekGuard: selectionSeekGuardRef.current,
                });
                selectionSeekGuardRef.current = evalRes.nextSeekGuard;
                if (evalRes.action === 'loop_to_start') {
                  currentTimeRef.current = evalRes.targetSec;
                  try {
                    a.currentTime = evalRes.targetSec;
                  } catch {}
                  setCurrentTime(evalRes.targetSec);
                  return;
                }
                if (evalRes.action === 'stop_at_end') {
                  mainPlayRequestSeqRef.current += 1;
                  currentTimeRef.current = evalRes.targetSec;
                  a.pause();
                  try {
                    a.currentTime = evalRes.targetSec;
                  } catch {}
                  setCurrentTime(evalRes.targetSec);
                  setIsPlaying(false);
                  return;
                }
                if (a.seeking || evalRes.nextSeekGuard !== null) return;
                const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
                if (a.paused || now - lastUiTimeCommitMsRef.current >= 95) {
                  lastUiTimeCommitMsRef.current = now;
                  currentTimeRef.current = a.currentTime;
                  setCurrentTime(a.currentTime);
                }
              }}
              onPlay={() => setIsPlaying(true)}
              onPause={() => {
                if (!gaplessLoopRef.current.playing) {
                  if (audioRef.current) {
                    const pos = Number.isFinite(audioRef.current.currentTime)
                      ? audioRef.current.currentTime
                      : currentTimeRef.current;
                    currentTimeRef.current = pos;
                    setCurrentTime(pos);
                  }
                  setIsPlaying(false);
                }
              }}
              onEnded={() => {
                const a = audioRef.current;
                const dur = a?.duration || durationRef.current || 0;
                const sel = normalizeMainSelection(mainSelectionRef.current, dur);
                if (a && loopActiveRef.current) {
                  const targetSec = sel ? sel.startSec : 0;
                  selectionSeekGuardRef.current = createSelectionSeekGuard(targetSec, sel, dur);
                  currentTimeRef.current = targetSec;
                  setCurrentTime(targetSec);
                  try {
                    a.currentTime = targetSec;
                  } catch {}
                  a.play().catch(() => {
                    selectionSeekGuardRef.current = null;
                    setIsPlaying(false);
                  });
                } else {
                  selectionSeekGuardRef.current = null;
                  setIsPlaying(false);
                }
              }}
            />

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={!audioUrl}
                onMouseDown={(e) => {
                  e.stopPropagation();
                  footerPointerDownBlockedRef.current = true;
                }}
                onTouchStart={(e) => {
                  e.stopPropagation();
                  footerPointerDownBlockedRef.current = true;
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  footerPointerDownBlockedRef.current = false;
                  toggleMainAudioPlay();
                }}
                className="inline-flex items-center gap-1 px-2.5 sm:px-3 py-1 text-xs font-semibold rounded bg-[#6e6e70] border border-[#6e6e70] text-[#101012] cursor-pointer disabled:cursor-not-allowed shrink-0"
              >
                {isPlaying ? <Pause className="w-3.5 h-3.5 fill-[#101012] text-[#101012]" fill="#101012" stroke="#101012" /> : <Play className="w-3.5 h-3.5 fill-[#101012] text-[#101012]" fill="#101012" stroke="#101012" />}
                <span>{isPlaying ? 'Pause' : 'Play'}</span>
              </button>
              <span className="text-xs text-zinc-400 whitespace-nowrap ml-2 sm:ml-6">{audioName}</span>
            </div>

            <div
              data-no-footer-fs="true"
              onMouseDown={(e) => {
                e.stopPropagation();
                footerPointerDownBlockedRef.current = true;
              }}
              onTouchStart={(e) => {
                e.stopPropagation();
                footerPointerDownBlockedRef.current = true;
              }}
              onClick={(e) => e.stopPropagation()}
              className="flex-1 flex items-end gap-1.5 sm:gap-2.5 min-w-[70px] max-w-2xl"
            >
              <span className="font-mono tabular-nums text-[11px] text-zinc-400 shrink-0 pb-0.5">{formatClock(currentTime)}</span>
              <BeatStarsWaveformBar
                peaks={mainInstWaveformPeaks}
                waveformData={mainInstWaveformData}
                duration={duration}
                currentTime={currentTime}
                isPlaying={isPlaying}
                getLivePlaybackTime={getMainLivePlaybackTime}
                disabled={!audioUrl}
                markers={mainMarkers}
                compact={true}
                allowCompactWheelZoom={true}
                zoom={mainCompactZoom}
                viewStartSec={mainCompactViewStartSec}
                onZoomChange={(nextZoom, nextStart) => {
                  setMainCompactZoom(nextZoom);
                  setMainCompactViewStartSec(nextStart);
                }}
                bpm={getEffectiveGridBpm()}
                gridActive={bpmGridActive}
                gridDivision={bpmGridDivision}
                gridOriginSec={mainInstGridOriginSec}
                onSeek={seekMainAudioTo}
                selection={mainSelection}
                enableRangeSelection={true}
                onSelectionChange={handleMainSelectionChange}
                onSelectionCommit={handleMainSelectionCommit}
                onUpdateMarkerTime={(markerId, nextT) => {
                  scheduleMarkerGestureUndo();
                  setMainMarkers((prev) => prev.map((m) => (m.id === markerId ? { ...m, timeSec: nextT } : m)));
                }}
                onUpdateMarkerTitle={(markerId, nextTitle) => {
                  scheduleMarkerGestureUndo();
                  setMainMarkers((prev) => prev.map((m) => (m.id === markerId ? { ...m, title: nextTitle } : m)));
                }}
                onOpenMarkerModal={(markerId) => setEditingMarkerId(markerId)}
              />
              <span className="font-mono tabular-nums text-[11px] text-zinc-400 shrink-0 pb-0.5">{formatClock(duration)}</span>
            </div>

            <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
              <label
                onMouseDown={(e) => {
                  e.stopPropagation();
                  footerPointerDownBlockedRef.current = true;
                }}
                onTouchStart={(e) => {
                  e.stopPropagation();
                  footerPointerDownBlockedRef.current = true;
                }}
                onClick={(e) => e.stopPropagation()}
                className="flex items-center gap-1.5 text-[11px] text-zinc-400 mr-2 sm:mr-6"
              >
                <span>Vol</span>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={volume}
                  onMouseDown={(e) => {
                    e.stopPropagation();
                    footerPointerDownBlockedRef.current = true;
                  }}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    setVolume(v);
                    if (audioRef.current) audioRef.current.volume = v;
                    if (gaplessLoopRef.current.gainNode) {
                      gaplessLoopRef.current.gainNode.gain.value = Number.isFinite(v) ? v : 1;
                    }
                    for (const node of Object.values(refAudioMapRef.current)) {
                      if (node) node.volume = v;
                    }
                  }}
                  className="w-12 sm:w-16 accent-zinc-200"
                />
              </label>

              <button
                type="button"
                disabled={!audioUrl}
                onMouseDown={(e) => {
                  e.stopPropagation();
                  footerPointerDownBlockedRef.current = true;
                }}
                onTouchStart={(e) => {
                  e.stopPropagation();
                  footerPointerDownBlockedRef.current = true;
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  footerPointerDownBlockedRef.current = false;
                  handleAddMarkerAtPlayhead();
                }}
                aria-label="Add Section Marker at playhead"
                className="w-7 h-7 mr-2 sm:mr-4 rounded border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 hover:border-zinc-500 text-zinc-200 disabled:opacity-40 flex items-center justify-center cursor-pointer disabled:cursor-not-allowed shrink-0"
              >
                <Flag className="w-3.5 h-3.5" />
              </button>

              <button
                type="button"
                disabled={!audioUrl}
                aria-pressed={loopActive}
                onMouseDown={(e) => {
                  e.stopPropagation();
                  footerPointerDownBlockedRef.current = true;
                }}
                onTouchStart={(e) => {
                  e.stopPropagation();
                  footerPointerDownBlockedRef.current = true;
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  footerPointerDownBlockedRef.current = false;
                  void handleToggleMainLoop();
                }}
                className={`px-2 sm:px-2.5 py-1 rounded border disabled:opacity-40 cursor-pointer whitespace-nowrap ${
                  loopActive
                    ? 'text-xs font-bold bg-[#6e6e70] border-[#6e6e70] text-[#101012]'
                    : 'text-[11px] font-semibold bg-zinc-800 border-zinc-700 text-zinc-200'
                }`}
              >
                {loopActive ? 'Loop On' : 'Loop Off'}
              </button>
            </div>
          </footer>

          {/* FULLSCREEN CENTERED AUDIO SOURCE CHOOSER MODAL (Record Audio | Upload Audio + X above Upload Audio) */}
          {refActionChooserOpen && !refRecorderOpen && audioRefs.length < MAX_AUDIO_REFERENCES && (
            <div
              onClick={() => setRefActionChooserOpen(false)}
              className="fixed inset-0 z-[95] bg-black/75 flex items-center justify-center p-4"
              role="dialog"
              aria-modal="true"
              aria-label="Audio Source Chooser"
            >
              <div
                onClick={(e) => e.stopPropagation()}
                className="relative w-full max-w-[380px] bg-[#17171a] border border-[#2e2e34] rounded-2xl p-6 shadow-2xl flex flex-col gap-4"
              >
                {/* X Close button directly above Upload Audio button in the upper far right corner */}
                <button
                  type="button"
                  onClick={() => setRefActionChooserOpen(false)}
                  aria-label="Close audio source chooser"
                  title="Close"
                  className="absolute top-3.5 right-3.5 w-7 h-7 rounded-full border border-zinc-600 bg-[#202024] text-zinc-100 hover:bg-zinc-100 hover:text-zinc-950 hover:border-zinc-100 flex items-center justify-center cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>

                <div className="pr-8">
                  <h2 className="text-[15px] font-bold text-zinc-50">Audio Reference</h2>
                  <p className="text-xs text-zinc-400 mt-0.5">Record live audio or upload audio files ({audioRefs.length}/{MAX_AUDIO_REFERENCES}).</p>
                </div>

                <div className="grid grid-cols-2 gap-3 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setRefActionChooserOpen(false);
                      setEditingRecorderRefId(null);
                      setEditingRecorderInitSession(null);
                      setEditingRecorderInitClip(null);
                      setRefRecorderOpen(true);
                    }}
                    className="flex flex-col items-center justify-center gap-1.5 px-3 py-4 text-xs font-semibold border border-zinc-700 rounded-xl bg-[#1f1f24] text-zinc-100 hover:border-red-400 hover:bg-[#26262c] cursor-pointer text-center"
                  >
                    <Mic className="w-4 h-4 text-red-400 shrink-0" />
                    <span>Record Audio</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      markFilePickerPending('ref');
                      void flushCloudRecoveryDraft();
                      const inp = refAudioPickerWrapRef.current?.querySelector('input[type="file"]') as HTMLInputElement | null;
                      inp?.click();
                    }}
                    className="studio-hover-box transition flex flex-col items-center justify-center gap-1.5 px-3 py-4 text-xs font-semibold border border-zinc-700 rounded-xl bg-[#1f1f24] text-zinc-100 hover:border-zinc-400 hover:bg-[#26262c] cursor-pointer text-center"
                  >
                    <FolderOpen className="w-4 h-4 text-zinc-300 shrink-0" />
                    <span>Upload Audio</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* MAIN INSTRUMENTAL FULLSCREEN WAVEFORM EDITOR & PRO TOOLS 2021 BPM GRID */}
          <MainInstrumentalFullscreenModal
            open={mainInstFullscreenOpen}
            audioName={audioName}
            audioUrl={audioUrl}
            isPlaying={isPlaying}
            currentTime={currentTime}
            getLivePlaybackTime={getMainLivePlaybackTime}
            duration={duration}
            volume={volume}
            loopActive={loopActive}
            peaks={mainInstWaveformPeaks}
            waveformData={mainInstWaveformData}
            effectiveBpm={getEffectiveGridBpm()}
            effectiveKey={manualKeyDraft.trim() || preview.manualKey.trim() || detectedKey}
            producerName={mainInstMeta?.mainProducer || ''}
            markers={mainMarkers}
            gridActive={bpmGridActive}
            gridDivision={bpmGridDivision}
            gridOriginSec={mainInstGridOriginSec}
            isSyncingGrid={isSyncingGrid}
            onClose={() => setMainInstFullscreenOpen(false)}
            onTogglePlay={toggleMainAudioPlay}
            onSeek={seekMainAudioTo}
            selection={mainSelection}
            onSelectionChange={handleMainSelectionChange}
            onSelectionCommit={handleMainSelectionCommit}
            modalContainerRef={mainInstModalContainerRef}
            onChangeVolume={(v) => {
              setVolume(v);
              if (audioRef.current) audioRef.current.volume = v;
              if (gaplessLoopRef.current.gainNode) {
                gaplessLoopRef.current.gainNode.gain.value = Number.isFinite(v) ? v : 1;
              }
              for (const node of Object.values(refAudioMapRef.current)) {
                if (node) node.volume = v;
              }
            }}
            onToggleLoop={() => {
              void handleToggleMainLoop();
            }}
            onAddMarkerAtPlayhead={handleAddMarkerAtPlayhead}
            onSnapGridToPlayhead={handleSnapGridToWhiteLine}
            onCommitBpm={(nextBpm) => commitPreviewTempoKey(nextBpm, undefined)}
            onCommitKey={(nextKey) => commitPreviewTempoKey(undefined, nextKey)}
            onUpdateMarkerTime={(markerId, nextT) => {
              scheduleMarkerGestureUndo();
              setMainMarkers((prev) => prev.map((m) => (m.id === markerId ? { ...m, timeSec: nextT } : m)));
            }}
            onUpdateMarkerTitle={(markerId, nextTitle) => {
              scheduleMarkerGestureUndo();
              setMainMarkers((prev) => prev.map((m) => (m.id === markerId ? { ...m, title: nextTitle } : m)));
            }}
            onOpenMarkerModal={(markerId) => setEditingMarkerId(markerId)}
            onToggleGrid={handleToggleBpmGrid}
            onChangeGridDivision={handleChangeBpmGridDivision}
          />

          {/* AUDIO REFERENCE FULLSCREEN WAVEFORM PREVIEW + PRO TOOLS 2021 PLUGIN INSERTS RACK */}
          {(() => {
            const activeFsRef = audioRefFullscreenId
              ? audioRefs.find((r) => r.id === audioRefFullscreenId) || null
              : null;
            return (
              <AudioReferenceFullscreenModal
                open={Boolean(activeFsRef)}
                audioName={activeFsRef?.name || ''}
                audioUrl={activeFsRef?.url || null}
                initialDuration={activeFsRef?.duration || 0}
                peaks={activeFsRef?.waveformPeaks || []}
                waveformData={activeFsRef?.waveformData || null}
                estimatedBpm={activeFsRef?.estimatedBpm ?? null}
                estimatedKey={activeFsRef?.estimatedKey || ''}
                pluginSlots={
                  activeFsRef
                    ? audioRefPluginSlotsMap[activeFsRef.id] || createEmptyInsertSlots()
                    : createEmptyInsertSlots()
                }
                installedPlugins={osInstalledPlugins}
                browserPlugins={browserLoadedPlugins}
                onChangePluginSlots={(nextSlots) => {
                  if (!activeFsRef) return;
                  pushLyricsHistory();
                  setAudioRefPluginSlotsMap((prev) => ({
                    ...prev,
                    [activeFsRef.id]: nextSlots,
                  }));
                }}
                onImportPluginFolderFiles={handleImportPluginFolderFiles}
                onRefreshInstalledPlugins={refreshInstalledOsPlugins}
                onClose={() => setAudioRefFullscreenId(null)}
              />
            );
          })()}

          {/* SECTION MARKER EDITOR MODAL (Optional Title + Unrestricted Single AI Prompt Square; OK Always Clickable) */}
          <MarkerEditorModal
            open={Boolean(editingMarkerId)}
            marker={mainMarkers.find((m) => m.id === editingMarkerId) || null}
            onSave={(nextTitle, nextPrompt) => {
              if (!editingMarkerId) return;
              pushLyricsHistory();
              setMainMarkers((prev) =>
                prev.map((m) =>
                  m.id === editingMarkerId ? { ...m, title: nextTitle, promptText: nextPrompt } : m
                )
              );
              setEditingMarkerId(null);
            }}
            onDelete={(markerId) => {
              pushLyricsHistory();
              setMainMarkers((prev) => prev.filter((m) => m.id !== markerId));
              setEditingMarkerId(null);
            }}
            onCancel={() => setEditingMarkerId(null)}
          />

          {/* FULLSCREEN SPOTIFY-STYLE ALBUM ARTWORK MODAL (ONLY WHEN ARTWORK IS CLICKED) */}
          {artworkModalOpen && imageRef && (
            <div
              onMouseDown={(e) => {
                artworkBackdropDownRef.current = e.target;
              }}
              onClick={(e) => {
                const sameBackdrop = e.target === e.currentTarget && artworkBackdropDownRef.current === e.currentTarget;
                artworkBackdropDownRef.current = null;
                if (sameBackdrop) {
                  setArtworkModalEditingField(null);
                  setArtworkModalOpen(false);
                  if (artworkHoverTargetRef.current === 'full') artworkHoverTargetRef.current = null;
                }
              }}
              className="fixed inset-0 z-[10015] bg-black/95 flex items-center justify-center p-6"
            >
              <div className="fixed top-4 right-5 flex items-center gap-2 z-20">
                <button
                  type="button"
                  disabled={imageRefs.length >= MAX_IMAGE_REFERENCES}
                  aria-label={
                    imageRefs.length >= MAX_IMAGE_REFERENCES
                      ? `Max ${MAX_IMAGE_REFERENCES} images reached`
                      : 'Add more images'
                  }
                  title={
                    imageRefs.length >= MAX_IMAGE_REFERENCES
                      ? `Max ${MAX_IMAGE_REFERENCES} images reached`
                      : `Add image (${imageRefs.length}/${MAX_IMAGE_REFERENCES})`
                  }
                  onClick={(e) => {
                    e.stopPropagation();
                    if (imageRefs.length >= MAX_IMAGE_REFERENCES) return;
                    fullscreenImageInputRef.current?.click();
                  }}
                  className={
                    imageRefs.length >= MAX_IMAGE_REFERENCES
                      ? 'w-9 h-9 rounded-full border border-zinc-800 bg-zinc-950 text-zinc-600 opacity-40 flex items-center justify-center cursor-not-allowed'
                      : 'w-9 h-9 rounded-full border border-zinc-700 bg-zinc-900 text-zinc-100 hover:bg-zinc-100 hover:text-zinc-950 flex items-center justify-center cursor-pointer'
                  }
                >
                  <Plus className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  aria-label="Exit Full Screen Artwork"
                  title="Exit"
                  onClick={() => {
                    setArtworkModalEditingField(null);
                    setFullImgHoverZone('none');
                    setArtworkModalOpen(false);
                    if (artworkHoverTargetRef.current === 'full') artworkHoverTargetRef.current = null;
                  }}
                  className="w-9 h-9 rounded-full border border-zinc-700 bg-zinc-900 text-zinc-100 hover:bg-zinc-100 hover:text-zinc-950 flex items-center justify-center cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <div
                onClick={(e) => e.stopPropagation()}
                className="flex flex-col items-center gap-3 max-w-[92vw] max-h-[92vh] overflow-y-auto py-2 px-1"
              >
                {(() => {
                  const startDragMeta = (metaKey: ArtworkMetaKey, clientY: number) => {
                    metaReorderRef.current = {
                      dragging: true,
                      moved: false,
                      key: metaKey,
                      startY: clientY,
                      startAbove: [...artworkModalLayoutRef.current.above],
                      startBelow: [...artworkModalLayoutRef.current.below],
                      startSnap: captureLyricsSnapshot(),
                    };
                    setDraggingMetaKey(metaKey);
                  };
                  const renderModalMetaItem = (metaKey: ArtworkMetaKey) => {
                    if (metaKey === 'title') {
                      if (artworkModalEditingField !== 'title' && !preview.title.trim()) return null;
                      return (
                        <div
                          key="title"
                          ref={(el) => {
                            metaRowRefs.current.title = el;
                          }}
                          onMouseDown={(e) => {
                            if (e.button !== 0 || artworkModalEditingField === 'title') return;
                            startDragMeta('title', e.clientY);
                          }}
                          onTouchStart={(e) => {
                            if (!e.touches.length || artworkModalEditingField === 'title') return;
                            startDragMeta('title', e.touches[0].clientY);
                          }}
                          title="Click Song Title to edit (Enter to lock) — drag above or below image to reorder"
                          className={`px-2 py-0.5 rounded-md cursor-ns-resize select-none touch-none hover:bg-white/5 ${
                            draggingMetaKey === 'title' ? 'opacity-65 bg-white/10' : ''
                          }`}
                        >
                          {artworkModalEditingField === 'title' ? (
                            <input
                              type="text"
                              autoFocus
                              value={modalTitleDraft}
                              onChange={(e) => setModalTitleDraft(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  const clean = modalTitleDraft.trim().slice(0, 120);
                                  if (clean !== preview.title.trim()) {
                                    pushLyricsHistory();
                                  }
                                  setTitleDraft(clean);
                                  setPreview((prev) => ({ ...prev, title: clean }));
                                  setArtworkModalEditingField(null);
                                } else if (e.key === 'Escape') {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  setArtworkModalEditingField(null);
                                }
                              }}
                              placeholder="Song title"
                              aria-label="Edit Song Title"
                              className="w-[min(440px,80vw)] bg-[#09090b] border border-zinc-500 rounded-md px-2.5 py-1 text-center text-sm font-bold text-zinc-100 focus:outline-none focus:border-[#f4f3ef]"
                            />
                          ) : (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                if (suppressModalMetaClickRef.current) {
                                  suppressModalMetaClickRef.current = false;
                                  return;
                                }
                                setModalTitleDraft(preview.title.trim());
                                setArtworkModalEditingField('title');
                              }}
                              title="Click to edit Song Title (press Enter to lock) — drag to reorder"
                              className="text-sm font-bold text-zinc-100 px-2 py-0.5 rounded-md border border-transparent hover:border-zinc-700 hover:bg-white/5 cursor-pointer"
                            >
                              {preview.title.trim()}
                            </button>
                          )}
                        </div>
                      );
                    }
                    if (metaKey === 'filename') {
                      return (
                        <div
                          key="filename"
                          ref={(el) => {
                            metaRowRefs.current.filename = el;
                          }}
                          onMouseDown={(e) => {
                            if (e.button !== 0) return;
                            startDragMeta('filename', e.clientY);
                          }}
                          onTouchStart={(e) => {
                            if (!e.touches.length) return;
                            startDragMeta('filename', e.touches[0].clientY);
                          }}
                          className={`px-2 py-0.5 rounded-md cursor-ns-resize select-none touch-none hover:bg-white/5 ${
                            draggingMetaKey === 'filename' ? 'opacity-65 bg-white/10' : ''
                          }`}
                        >
                          <div className="text-xs font-medium text-zinc-300">
                            {imageRef.name}
                            {imageRefs.length > 1 && (
                              <span className="ml-2 text-[11px] font-mono text-zinc-400">
                                ({safeImageIndex + 1}/{imageRefs.length})
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    }
                    return (
                      <div
                        key="description"
                        ref={(el) => {
                          metaRowRefs.current.description = el;
                        }}
                        onMouseDown={(e) => {
                          if (e.button !== 0 || artworkModalEditingField === 'description') return;
                          startDragMeta('description', e.clientY);
                        }}
                        onTouchStart={(e) => {
                          if (!e.touches.length || artworkModalEditingField === 'description') return;
                          startDragMeta('description', e.touches[0].clientY);
                        }}
                        className={`px-2 py-0.5 rounded-md cursor-ns-resize select-none touch-none hover:bg-white/5 ${
                          draggingMetaKey === 'description' ? 'opacity-65 bg-white/10' : ''
                        }`}
                      >
                        <div className="inline-flex flex-wrap items-center justify-center gap-1 text-xs text-zinc-400">
                          {artworkModalEditingField === 'description' ? (
                            <textarea
                              rows={1}
                              autoFocus
                              ref={(el) => {
                                if (el) {
                                  el.style.height = 'auto';
                                  el.style.height = `${Math.max(28, el.scrollHeight)}px`;
                                }
                              }}
                              value={modalDescDraft}
                              onChange={(e) => {
                                setModalDescDraft(e.target.value);
                                e.currentTarget.style.height = 'auto';
                                e.currentTarget.style.height = `${Math.max(28, e.currentTarget.scrollHeight)}px`;
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' && !e.shiftKey) {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  const cleanDesc = modalDescDraft.trim().slice(0, 1500);
                                  const locked = Boolean(cleanDesc);
                                  const targetImgId = imageRef.id;
                                  if (cleanDesc !== (imageRef.description || '') || locked !== Boolean(imageRef.userLockedDescription)) {
                                    pushLyricsHistory();
                                  }
                                  setImageRefs((prev) =>
                                    prev.map((curr) => {
                                      if (curr.id !== targetImgId) return curr;
                                      const dims = curr.dimensionsText;
                                      return {
                                        ...curr,
                                        description: cleanDesc,
                                        userLockedDescription: locked,
                                        vibeSummary: `${cleanDesc}${dims ? ` ${dims}` : ''}`.trim(),
                                      };
                                    })
                                  );
                                  setArtworkModalEditingField(null);
                                } else if (e.key === 'Escape') {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  setArtworkModalEditingField(null);
                                }
                              }}
                              placeholder="Describe the artwork visuals..."
                              aria-label="Edit artwork description"
                              className="w-[min(560px,82vw)] bg-[#09090b] border border-zinc-500 rounded-md px-3 py-1.5 text-center text-xs leading-relaxed text-zinc-100 focus:outline-none focus:border-[#f4f3ef] resize-none overflow-hidden whitespace-pre-wrap break-words"
                            />
                          ) : (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                if (suppressModalMetaClickRef.current) {
                                  suppressModalMetaClickRef.current = false;
                                  return;
                                }
                                setModalDescDraft(imageRef.description || '');
                                setArtworkModalEditingField('description');
                              }}
                              className="px-2 py-0.5 rounded border border-transparent hover:border-zinc-700 hover:text-zinc-100 hover:bg-white/5 cursor-text text-zinc-400 whitespace-pre-wrap break-words max-w-[min(560px,82vw)] text-center leading-relaxed"
                            >
                              {imageRef.aiAnalyzing && !imageRef.userLockedDescription
                                ? `${imageRef.description || 'Analyzing visual details...'} (refining...)`
                                : imageRef.description || 'Click to describe artwork'}
                            </button>
                          )}
                          {imageRef.dimensionsText && (
                            <span className="text-[11px] text-zinc-500 select-text cursor-default">
                              {imageRef.dimensionsText}
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  };

                  const hasAboveVisible = artworkModalLayout.above.some(
                    (k) => k !== 'title' || artworkModalEditingField === 'title' || Boolean(preview.title.trim())
                  );
                  const hasBelowVisible = artworkModalLayout.below.some(
                    (k) => k !== 'title' || artworkModalEditingField === 'title' || Boolean(preview.title.trim())
                  );

                  return (
                    <>
                      {hasAboveVisible && (
                        <div className="text-center w-[min(640px,86vw)] flex flex-col items-center gap-1 shrink-0">
                          {artworkModalLayout.above.map((metaKey) => renderModalMetaItem(metaKey))}
                        </div>
                      )}
                      <div
                        ref={artworkFullStageRef}
                        onMouseEnter={() => {
                          artworkHoverTargetRef.current = 'full';
                        }}
                        onMouseMove={(e) => {
                          const z = computeArtworkHoverZone(
                            e.clientX,
                            e.clientY,
                            e.currentTarget.getBoundingClientRect(),
                            56,
                            imageRefs.length > 1
                          );
                          setFullImgHoverZone((prev) => (prev === z ? prev : z));
                        }}
                        onMouseLeave={() => {
                          setFullImgHoverZone('none');
                          if (artworkHoverTargetRef.current === 'full') artworkHoverTargetRef.current = null;
                        }}
                        onMouseDown={(e) => {
                          if (e.button !== 0) return;
                          e.stopPropagation();
                          artworkHoverTargetRef.current = 'full';
                          artworkBackdropDownRef.current = artworkFullStageRef.current;
                          const rect = artworkFullStageRef.current?.getBoundingClientRect();
                          const bw = rect && rect.width > 0 ? rect.width : 520;
                          const bh = rect && rect.height > 0 ? rect.height : bw;
                          artworkDragRef.current = {
                            dragging: true,
                            moved: false,
                            suppressClick: false,
                            startX: e.clientX,
                            startY: e.clientY,
                            startPanX: artworkCropRef.current.panX,
                            startPanY: artworkCropRef.current.panY,
                            boxWidth: bw,
                            boxHeight: bh,
                            startSnap: artworkCropRef.current.zoom > 1 ? captureLyricsSnapshot() : null,
                          };
                          if (artworkCropRef.current.zoom > 1) {
                            setIsDraggingArtwork(true);
                          }
                        }}
                        onTouchStart={(e) => {
                          if (!e.touches.length) return;
                          e.stopPropagation();
                          artworkHoverTargetRef.current = 'full';
                          const rect = artworkFullStageRef.current?.getBoundingClientRect();
                          const bw = rect && rect.width > 0 ? rect.width : 520;
                          const bh = rect && rect.height > 0 ? rect.height : bw;
                          artworkDragRef.current = {
                            dragging: true,
                            moved: false,
                            suppressClick: false,
                            startX: e.touches[0].clientX,
                            startY: e.touches[0].clientY,
                            startPanX: artworkCropRef.current.panX,
                            startPanY: artworkCropRef.current.panY,
                            boxWidth: bw,
                            boxHeight: bh,
                            startSnap: artworkCropRef.current.zoom > 1 ? captureLyricsSnapshot() : null,
                          };
                          if (artworkCropRef.current.zoom > 1) {
                            setIsDraggingArtwork(true);
                          }
                        }}
                        className={`group relative aspect-square w-[min(74vh,82vw)] h-[min(74vh,82vw)] shrink-0 rounded-xl overflow-hidden border border-zinc-800 bg-zinc-950 select-none touch-none ${
                          artworkCrop.zoom > 1
                            ? isDraggingArtwork
                              ? 'cursor-grabbing'
                              : 'cursor-grab'
                            : 'cursor-zoom-in'
                        }`}
                      >
                        <img
                          src={imageRef.url}
                          alt="Full Screen Album Artwork"
                          draggable={false}
                          style={{
                            transform:
                              artworkCrop.zoom > 1
                                ? `translate(${(artworkCrop.panX * 100).toFixed(4)}%, ${
                                    Math.abs(artworkCrop.panY) < 0.00005
                                      ? '0%'
                                      : `${(artworkCrop.panY * 100).toFixed(4)}%`
                                  }) scale(${artworkCrop.zoom})`
                                : undefined,
                            transformOrigin: 'center center',
                          }}
                          className="w-full h-full object-contain object-center block pointer-events-none select-none"
                        />
                        <button
                          type="button"
                          aria-label="Delete displayed image"
                          title="Delete"
                          onMouseDown={(e) => e.stopPropagation()}
                          onTouchStart={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            handleRemoveImage();
                          }}
                          className={`transition-opacity absolute top-3 right-3 w-7 h-7 rounded-full bg-black/85 border border-zinc-600 text-zinc-100 hover:bg-zinc-100 hover:text-zinc-950 flex items-center justify-center cursor-pointer z-20 ${
                            fullImgHoverZone === 'corner'
                              ? 'opacity-100 pointer-events-auto'
                              : 'opacity-0 pointer-events-none'
                          }`}
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                        {imageRefs.length > 1 && (
                          <>
                            <button
                              type="button"
                              aria-label="Previous image"
                              onMouseDown={(e) => e.stopPropagation()}
                              onTouchStart={(e) => e.stopPropagation()}
                              onClick={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                cycleActiveImage(-1);
                              }}
                              className={`transition-opacity absolute left-3 top-1/2 -translate-y-1/2 w-9 h-9 rounded-full bg-black/75 border border-zinc-600 text-zinc-100 hover:bg-zinc-100 hover:text-zinc-950 flex items-center justify-center cursor-pointer z-10 ${
                                fullImgHoverZone === 'left'
                                  ? 'opacity-100 pointer-events-auto'
                                  : 'opacity-0 pointer-events-none'
                              }`}
                            >
                              <ChevronLeft className="w-5 h-5" />
                            </button>
                            <button
                              type="button"
                              aria-label="Next image"
                              onMouseDown={(e) => e.stopPropagation()}
                              onTouchStart={(e) => e.stopPropagation()}
                              onClick={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                cycleActiveImage(1);
                              }}
                              className={`transition-opacity absolute right-3 top-1/2 -translate-y-1/2 w-9 h-9 rounded-full bg-black/75 border border-zinc-600 text-zinc-100 hover:bg-zinc-100 hover:text-zinc-950 flex items-center justify-center cursor-pointer z-10 ${
                                fullImgHoverZone === 'right'
                                  ? 'opacity-100 pointer-events-auto'
                                  : 'opacity-0 pointer-events-none'
                              }`}
                            >
                              <ChevronRight className="w-5 h-5" />
                            </button>
                          </>
                        )}
                      </div>
                      {hasBelowVisible && (
                        <div className="text-center w-[min(640px,86vw)] flex flex-col items-center gap-1 shrink-0">
                          {artworkModalLayout.below.map((metaKey) => renderModalMetaItem(metaKey))}
                        </div>
                      )}
                    </>
                  );
                })()}
              </div>
            </div>
          )}

          {/* AUDIO REFERENCE PENCIL ACTION MODAL ("Edit lyrics" / "Edit audio") */}
          {(() => {
            const actionRef = audioRefActionModalRefId
              ? audioRefs.find((r) => r.id === audioRefActionModalRefId) || null
              : null;
            if (!actionRef) return null;
            return (
              <div
                onClick={() => setAudioRefActionModalRefId(null)}
                className="fixed inset-0 z-[90] bg-black/75 flex items-center justify-center p-4"
                role="dialog"
                aria-modal="true"
                aria-label="Edit Audio Reference"
              >
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="relative w-full max-w-[360px] bg-[#17171a] border border-[#2e2e34] rounded-2xl px-6 py-6 shadow-2xl flex flex-col gap-4"
                >
                  <button
                    type="button"
                    aria-label="Close Edit Reference modal"
                    onClick={() => setAudioRefActionModalRefId(null)}
                    className="absolute top-3.5 right-3.5 w-7 h-7 rounded-full border border-zinc-700 text-zinc-100 hover:bg-zinc-800 hover:border-zinc-500 flex items-center justify-center cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                  <div className="pr-8">
                    <h2 className="text-[15px] font-bold text-zinc-50">Edit Reference</h2>
                    <p className="text-xs text-zinc-400 mt-1 truncate" title={actionRef.name}>
                      {actionRef.name}
                    </p>
                  </div>
                  <div className="grid grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onMouseDown={() => setPressedEditRefBtn('lyrics')}
                      onMouseUp={() => setPressedEditRefBtn(null)}
                      onMouseLeave={() => setPressedEditRefBtn(null)}
                      onClick={() => {
                        setPressedEditRefBtn(null);
                        setAudioRefActionModalRefId(null);
                        openPreviewAudioRefLyricsModal(actionRef);
                      }}
                      style={
                        pressedEditRefBtn === 'lyrics'
                          ? { backgroundColor: '#6e6e70', color: '#101012', borderColor: '#6e6e70' }
                          : undefined
                      }
                      className="h-10 rounded-full border border-[#35353c] bg-[#1f1f24] hover:border-zinc-300 hover:bg-[#32323a] hover:text-white active:bg-[#6e6e70] active:text-[#101012] active:border-[#6e6e70] transition-colors text-xs font-semibold text-zinc-50 cursor-pointer"
                    >
                      Edit Lyrics
                    </button>
                    <button
                      type="button"
                      onMouseDown={() => setPressedEditRefBtn('audio')}
                      onMouseUp={() => setPressedEditRefBtn(null)}
                      onMouseLeave={() => setPressedEditRefBtn(null)}
                      onClick={() => {
                        setPressedEditRefBtn(null);
                        openAudioRefInRecorderForEdit(actionRef);
                      }}
                      style={
                        pressedEditRefBtn === 'audio'
                          ? { backgroundColor: '#6e6e70', color: '#101012', borderColor: '#6e6e70' }
                          : undefined
                      }
                      className="h-10 rounded-full border border-[#35353c] bg-[#1f1f24] hover:border-zinc-300 hover:bg-[#32323a] hover:text-white active:bg-[#6e6e70] active:text-[#101012] active:border-[#6e6e70] transition-colors text-xs font-semibold text-zinc-50 cursor-pointer"
                    >
                      Edit Audio
                    </button>
                  </div>
                </div>
              </div>
            );
          })()}
          {/* LYRICIST PROFILE MODAL (FULL MULTIMODAL) */}
          {lyricistModalOpen && (
            <div
              onClick={closePreviewLyricistModal}
              className="fixed inset-0 z-[10020] bg-black/75 flex items-center justify-center p-3"
              role="dialog"
              aria-modal="true"
              aria-label="Lyricist"
            >
              <div
                onClick={(e) => e.stopPropagation()}
                className={`relative w-full ${
                  lyricistModalView === 'browse'
                    ? 'max-w-[660px]'
                    : lyricistModalView === 'import'
                    ? 'max-w-[540px]'
                    : 'max-w-[490px]'
                } max-h-[calc(100dvh-24px)] overflow-y-auto bg-[#17171a] border border-[#2e2e34] rounded-2xl px-[22px] pt-5 pb-5 shadow-2xl ${
                  avatarViewerTarget ? 'invisible pointer-events-none' : ''
                }`}
              >
                <button
                  type="button"
                  aria-label="Close Lyricist modal"
                  onClick={closePreviewLyricistModal}
                  className={
                    lyricistModalView === 'list'
                      ? 'absolute z-20 top-4 right-4 w-[18px] h-[18px] p-0 leading-none rounded-full border border-zinc-600 text-zinc-200 hover:text-white hover:bg-zinc-800 hover:border-zinc-400 flex items-center justify-center cursor-pointer transition-colors'
                      : 'absolute z-20 top-[22px] right-[22px] w-7 h-7 p-0 leading-none rounded-full text-zinc-200 hover:text-white hover:bg-zinc-800 flex items-center justify-center cursor-pointer transition-colors'
                  }
                >
                  <X className={lyricistModalView === 'list' ? 'w-2.5 h-2.5 block shrink-0' : 'w-4 h-4 block shrink-0'} />
                </button>

                {/* Hidden profile picture file picker shared by list & form */}
                <input
                  ref={lyricistAvatarInputRef}
                  type="file"
                  accept="image/*,.*"
                  className="hidden"
                  onChange={async (e) => {
                    const file = e.target.files?.[0] || null;
                    e.target.value = '';
                    if (!file) return;
                    const tgt = avatarViewerTarget;
                    await handleLyricistAvatarUpload(
                      file,
                      tgt ? tgt.lyricistId : editingLyricistId,
                      tgt ? tgt.isDraft : lyricistModalView === 'form'
                    );
                  }}
                />
                {/* Hidden multi-file Lyricist JSON picker shared across modal views */}
                <input
                  ref={lyricistImportInputRef}
                  type="file"
                  accept=".json,application/json"
                  multiple
                  className="hidden"
                  onChange={handleImportPreviewLyricistFile}
                />

                {lyricistModalView === 'list' ? (
                  <div key="lyricist-view-list" className="flex flex-col gap-4">
                    <div className="text-center px-8">
                      <h2 className="text-[17px] font-bold text-zinc-50">Lyricist</h2>
                      <p className="text-xs text-zinc-400 mt-2">Save a multimodal Lyricist profile to guide how AI writes.</p>
                    </div>

                    <button
                      type="button"
                      onClick={() => openPreviewLyricistModal('form', null)}
                      style={{
                        background:
                          'linear-gradient(135deg, rgba(145, 62, 42, 0.30) 0%, rgba(56, 30, 25, 0.34) 55%, rgba(150, 66, 42, 0.32) 100%)',
                      }}
                      className="group w-full flex items-center gap-3 px-3.5 py-[13px] rounded-xl border border-[rgba(196,102,72,0.38)] hover:border-[rgba(220,125,92,0.65)] text-left cursor-pointer transition-colors"
                    >
                      <span
                        aria-hidden="true"
                        className="lyricist-create-plus-circle w-[30px] h-[30px] shrink-0 rounded-full border border-zinc-600 text-zinc-200 flex items-center justify-center"
                      >
                        <Plus className="w-[14px] h-[14px] block shrink-0" />
                      </span>
                      <span className="flex-1 min-w-0 flex flex-col gap-0.5">
                        <span className="text-[13px] font-bold text-zinc-50">Create a Lyricist</span>
                        <span className="text-xs text-[#b4b4bc]">
                          Build a profile with personality, lyrics, audio, images &amp; videos
                        </span>
                      </span>
                      <span className="text-xl text-zinc-400 leading-none">&rsaquo;</span>
                    </button>

                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] text-zinc-400">Add from another session</span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void openImportLyricistPicker()}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full border border-zinc-700 bg-[#1f1f24] hover:border-zinc-500 hover:bg-zinc-800 hover:text-white text-[11px] font-semibold text-zinc-200 cursor-pointer transition-colors"
                        >
                          <Upload className="w-3 h-3" />
                          <span>Import Lyricist</span>
                        </button>
                      </div>
                    </div>

                    {lyricistImportStatus && (
                      <div className="px-3 py-1.5 rounded-lg border border-zinc-700 bg-[#1c1c22] text-[11px] text-zinc-200">
                        {lyricistImportStatus}
                      </div>
                    )}

                    {lyricists.length === 0 ? (
                      <div className="text-center py-7 text-[13px] text-zinc-400">No Lyricists yet</div>
                    ) : (
                      <div className="space-y-2">
                        <div className="flex flex-col gap-2 max-h-[300px] overflow-y-auto pr-0.5">
                          {lyricists.map((lyr) => {
                            const isApplied = activeLyricistIds.includes(lyr.id);
                            const avatarUrl = getLyricistAvatarDisplayUrl(lyr.profilePicture);
                            const audioCount = lyr.audioFiles?.length || 0;
                            const imageCount = lyr.imageFiles?.length || 0;
                            const videoCount = lyr.videoFiles?.length || 0;
                            const lyricsCount = lyr.referenceLyrics?.length || 0;
                            const hasAnyCounts = lyricsCount > 0 || audioCount > 0 || imageCount > 0 || videoCount > 0;
                            return (
                              <div
                                key={lyr.id}
                                className={`rounded-[10px] border p-3 flex flex-col gap-1.5 ${
                                  isApplied
                                    ? 'border-zinc-200 bg-[#1a1a1f]'
                                    : 'border-zinc-800 bg-[#111114]'
                                }`}
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                                    <button
                                      type="button"
                                      aria-label={`${lyr.name} profile picture`}
                                      title="View or change profile picture"
                                      onClick={(ev) => {
                                        ev.stopPropagation();
                                        setAvatarViewerTarget({
                                          lyricistId: lyr.id,
                                          name: lyr.name,
                                          avatar: lyr.profilePicture || null,
                                          isDraft: false,
                                        });
                                      }}
                                      className="w-8 h-8 rounded-full shrink-0 border border-zinc-700 bg-[#1e1e24] hover:border-zinc-400 overflow-hidden flex items-center justify-center cursor-pointer transition-colors"
                                    >
                                      {avatarUrl ? (
                                        <img
                                          src={avatarUrl}
                                          alt={lyr.name}
                                          draggable={false}
                                          style={{
                                            transform: getLyricistAvatarTransform(lyr.profilePicture),
                                            transformOrigin: 'center center',
                                          }}
                                          className="w-full h-full object-cover pointer-events-none select-none"
                                        />
                                      ) : (
                                        <User className="w-4 h-4 text-zinc-400" />
                                      )}
                                    </button>
                                    <span className="text-[13px] font-bold text-zinc-50 truncate">{lyr.name}</span>
                                  </div>
                                  <div className="flex items-center gap-1 shrink-0">
                                    <button
                                      type="button"
                                      onClick={() => {
                                        pushLyricsHistory();
                                        setActiveLyricistIds((prev) =>
                                          isApplied ? prev.filter((id) => id !== lyr.id) : [...prev, lyr.id]
                                        );
                                      }}
                                      className={`px-2 py-1 text-[11px] font-semibold rounded cursor-pointer ${
                                        isApplied
                                          ? 'bg-zinc-100 text-zinc-950'
                                          : 'bg-zinc-800 text-zinc-200 border border-zinc-700 hover:border-zinc-500'
                                      }`}
                                    >
                                      {isApplied ? 'Applied' : 'Apply'}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => openPreviewLyricistModal('form', lyr)}
                                      className="px-2 py-1 text-[11px] text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 rounded cursor-pointer"
                                    >
                                      Edit
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void handleExportPreviewLyricist(lyr)}
                                      title="Export full Lyricist profile bundle (all media & personality)"
                                      className="px-2 py-1 text-[11px] text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 rounded cursor-pointer"
                                    >
                                      Export
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        pushLyricsHistory();
                                        void deleteAllMediaForLyricist(lyr);
                                        setLyricists((prev) => prev.filter((item) => item.id !== lyr.id));
                                        setActiveLyricistIds((prev) => prev.filter((id) => id !== lyr.id));
                                      }}
                                      className="px-2 py-1 text-[11px] text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 rounded cursor-pointer"
                                    >
                                      Delete
                                    </button>
                                  </div>
                                </div>
                                {lyr.personality?.trim() && (
                                  <div className="text-[11px] text-zinc-400 leading-snug whitespace-pre-wrap line-clamp-3">
                                    {lyr.personality}
                                  </div>
                                )}
                                {hasAnyCounts && (
                                  <div className="flex flex-wrap items-center gap-2 text-[10px] text-zinc-500 pt-0.5">
                                    {lyricsCount > 0 && <span>{lyricsCount} lyrics</span>}
                                    {audioCount > 0 && <span>{audioCount} audio</span>}
                                    {imageCount > 0 && <span>{imageCount} image{imageCount === 1 ? '' : 's'}</span>}
                                    {videoCount > 0 && <span>{videoCount} video{videoCount === 1 ? '' : 's'}</span>}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                        <div className="text-center text-[11px] text-zinc-500">
                          Apply 1 or multiple Lyricist profiles at once (unlimited saved in library).
                        </div>
                      </div>
                    )}
                  </div>
                ) : lyricistModalView === 'import' ? (
                  <div key="lyricist-view-import" className="flex flex-col gap-4">
                    <div className="flex items-center justify-between pr-9">
                      <button
                        type="button"
                        aria-label="Back"
                        onClick={() => setLyricistModalView('list')}
                        className="w-7 h-7 p-0 leading-none rounded-full text-zinc-200 hover:text-white hover:bg-zinc-800 flex items-center justify-center cursor-pointer transition-colors"
                      >
                        <ChevronLeft className="w-4 h-4 block shrink-0" />
                      </button>
                      <h2 className="text-[16px] font-bold text-zinc-50">Import Lyricist</h2>
                      <span className="w-7" />
                    </div>

                    <div className="rounded-xl border border-zinc-800 bg-[#121216] p-3.5 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-zinc-100">From PC / Device</div>
                        <div className="text-[11px] text-zinc-400">
                          Select one or multiple exported Lyricist or session .json files
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => lyricistImportInputRef.current?.click()}
                        className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-zinc-100 text-zinc-950 hover:bg-white text-xs font-semibold cursor-pointer"
                      >
                        <Upload className="w-3.5 h-3.5" />
                        <span>Choose Files</span>
                      </button>
                    </div>

                    <div className="flex flex-col gap-2">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-zinc-200">Add from another session</span>
                        {importSessionCandidates.length > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              const allChecked = importSessionCandidates.every((c) => c.checked);
                              setImportSessionCandidates((prev) => prev.map((c) => ({ ...c, checked: !allChecked })));
                            }}
                            className="text-[11px] text-zinc-400 hover:text-zinc-100 cursor-pointer"
                          >
                            {importSessionCandidates.every((c) => c.checked) ? 'Clear all' : 'Select all'}
                          </button>
                        )}
                      </div>

                      {importSessionLoading ? (
                        <div className="py-6 text-center text-xs text-zinc-400">Scanning saved sessions...</div>
                      ) : importSessionCandidates.length === 0 ? (
                        <div className="py-6 text-center text-xs text-zinc-500 rounded-xl border border-zinc-800/80 bg-[#111114]">
                          No Lyricists found in other saved sessions yet.
                        </div>
                      ) : (
                        <div className="flex flex-col gap-1.5 max-h-[260px] overflow-y-auto pr-0.5">
                          {importSessionCandidates.map((cand) => {
                            const lyr = cand.lyricist;
                            const name = String(lyr.name || 'Lyricist');
                            const pers = String(lyr.personality || lyr.styleNotes || '').trim();
                            const counts = [
                              Array.isArray(lyr.referenceLyrics) && lyr.referenceLyrics.length
                                ? `${lyr.referenceLyrics.length} lyrics`
                                : '',
                              Array.isArray(lyr.audioFiles) && lyr.audioFiles.length
                                ? `${lyr.audioFiles.length} audio`
                                : '',
                              Array.isArray(lyr.imageFiles) && lyr.imageFiles.length
                                ? `${lyr.imageFiles.length} img`
                                : '',
                              Array.isArray(lyr.videoFiles) && lyr.videoFiles.length
                                ? `${lyr.videoFiles.length} vid`
                                : '',
                            ].filter(Boolean);
                            return (
                              <label
                                key={cand.key}
                                className={`flex items-start gap-2.5 p-2.5 rounded-lg border cursor-pointer transition-colors ${
                                  cand.checked
                                    ? 'border-zinc-200 bg-[#202026]'
                                    : 'border-zinc-800 bg-[#111114] hover:border-zinc-600'
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  checked={cand.checked}
                                  onChange={() =>
                                    setImportSessionCandidates((prev) =>
                                      prev.map((c) => (c.key === cand.key ? { ...c, checked: !c.checked } : c))
                                    )
                                  }
                                  className="mt-0.5 accent-zinc-100 cursor-pointer"
                                />
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="text-xs font-bold text-zinc-100 truncate">{name}</span>
                                    <span className="text-[10px] text-zinc-500 shrink-0 truncate max-w-[140px]">
                                      {cand.sessionName}
                                    </span>
                                  </div>
                                  {pers && <div className="text-[11px] text-zinc-400 truncate mt-0.5">{pers}</div>}
                                  {counts.length > 0 && (
                                    <div className="text-[10px] text-zinc-500 mt-0.5">{counts.join(' · ')}</div>
                                  )}
                                </div>
                              </label>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {lyricistImportStatus && (
                      <div className="px-3 py-1.5 rounded-lg border border-zinc-700 bg-[#1c1c22] text-[11px] text-zinc-200">
                        {lyricistImportStatus}
                      </div>
                    )}

                    {(() => {
                      const selCount = importSessionCandidates.filter((c) => c.checked).length;
                      return (
                        <button
                          type="button"
                          disabled={selCount === 0}
                          onClick={() => void handleImportSelectedSessionLyricists()}
                          className={`w-full h-10 rounded-full text-xs font-bold transition-colors ${
                            selCount > 0
                              ? 'bg-[#f4f3ef] text-[#09090b] hover:bg-white cursor-pointer'
                              : 'bg-[#27272c] text-[#71717a] cursor-not-allowed'
                          }`}
                        >
                          {selCount > 0
                            ? `Import ${selCount} Selected Lyricist${selCount === 1 ? '' : 's'}`
                            : 'Select Lyricists to Import'}
                        </button>
                      );
                    })()}
                  </div>
                ) : lyricistModalView === 'form' ? (
                  <div key="lyricist-view-form" className="flex flex-col gap-3.5">
                    {/* Centered Large Zoomable Profile Picture Circle + Borderless Name */}
                    <div className="relative flex flex-col items-center gap-2 pt-0.5">
                      <button
                        type="button"
                        aria-label="Back"
                        onClick={() => setLyricistModalView('list')}
                        className="absolute top-[2px] left-0 w-7 h-7 p-0 leading-none rounded-full text-zinc-200 hover:text-white hover:bg-zinc-800 flex items-center justify-center cursor-pointer transition-colors"
                      >
                        <ChevronLeft className="w-4 h-4 block shrink-0" />
                      </button>
                      <div
                        ref={avatarFormStageRef}
                        role="button"
                        tabIndex={0}
                        aria-label="Upload or change Lyricist profile picture"
                        onMouseEnter={() => {
                          avatarHoverTargetRef.current = 'form';
                        }}
                        onMouseLeave={() => {
                          if (avatarHoverTargetRef.current === 'form') avatarHoverTargetRef.current = null;
                        }}
                        onMouseDown={(e) => {
                          if (e.button !== 0 || !getLyricistAvatarDisplayUrl(draftLyricistAvatar)) return;
                          e.stopPropagation();
                          avatarHoverTargetRef.current = 'form';
                          const rect = avatarFormStageRef.current?.getBoundingClientRect();
                          const bw = rect && rect.width > 0 ? rect.width : 128;
                          const bh = rect && rect.height > 0 ? rect.height : bw;
                          avatarDragRef.current = {
                            dragging: true,
                            moved: false,
                            suppressClick: false,
                            startX: e.clientX,
                            startY: e.clientY,
                            startPanX: avatarCropRef.current.panX,
                            startPanY: avatarCropRef.current.panY,
                            boxWidth: bw,
                            boxHeight: bh,
                          };
                          if (avatarCropRef.current.zoom > 1) {
                            setIsDraggingAvatar(true);
                          }
                        }}
                        onTouchStart={(e) => {
                          if (!e.touches.length || !getLyricistAvatarDisplayUrl(draftLyricistAvatar)) return;
                          e.stopPropagation();
                          avatarHoverTargetRef.current = 'form';
                          const rect = avatarFormStageRef.current?.getBoundingClientRect();
                          const bw = rect && rect.width > 0 ? rect.width : 128;
                          const bh = rect && rect.height > 0 ? rect.height : bw;
                          avatarDragRef.current = {
                            dragging: true,
                            moved: false,
                            suppressClick: false,
                            startX: e.touches[0].clientX,
                            startY: e.touches[0].clientY,
                            startPanX: avatarCropRef.current.panX,
                            startPanY: avatarCropRef.current.panY,
                            boxWidth: bw,
                            boxHeight: bh,
                          };
                          if (avatarCropRef.current.zoom > 1) {
                            setIsDraggingAvatar(true);
                          }
                        }}
                        onClick={() => {
                          if (avatarDragRef.current.suppressClick) return;
                          setAvatarViewerTarget({
                            lyricistId: editingLyricistId,
                            name: lyricistNameDraft.trim() || 'Lyricist',
                            avatar: draftLyricistAvatar,
                            isDraft: true,
                          });
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setAvatarViewerTarget({
                              lyricistId: editingLyricistId,
                              name: lyricistNameDraft.trim() || 'Lyricist',
                              avatar: draftLyricistAvatar,
                              isDraft: true,
                            });
                          }
                        }}
                        className={`w-32 h-32 rounded-full border border-zinc-600 bg-[#27272c] hover:border-zinc-300 overflow-hidden flex items-center justify-center transition-colors select-none touch-none ${
                          getLyricistAvatarDisplayUrl(draftLyricistAvatar)
                            ? normalizeLyricistAvatarCrop(draftLyricistAvatar?.crop).zoom > 1
                              ? isDraggingAvatar
                                ? 'cursor-grabbing'
                                : 'cursor-grab'
                              : 'cursor-zoom-in'
                            : 'cursor-pointer'
                        }`}
                      >
                        {getLyricistAvatarDisplayUrl(draftLyricistAvatar) ? (
                          <img
                            src={getLyricistAvatarDisplayUrl(draftLyricistAvatar)}
                            alt={lyricistNameDraft || 'Profile'}
                            draggable={false}
                            style={{
                              transform: getLyricistAvatarTransform(draftLyricistAvatar),
                              transformOrigin: 'center center',
                            }}
                            className="w-full h-full object-cover pointer-events-none select-none block"
                          />
                        ) : (
                          <User className="w-12 h-12 text-zinc-400" />
                        )}
                      </div>
                      <input
                        id="previewLyricistName"
                        key="preview-lyricist-name"
                        type="text"
                        maxLength={120}
                        aria-label="Lyricist name"
                        value={lyricistNameDraft ?? ''}
                        onChange={(e) => setLyricistNameDraft(e.target.value)}
                        placeholder="Name"
                        className="w-full max-w-[320px] bg-transparent border-0 border-b border-transparent hover:border-zinc-700 focus:border-zinc-500 px-2 py-1 text-center text-[19px] font-bold text-zinc-50 placeholder-zinc-500 focus:outline-none transition-colors"
                      />
                    </div>

                    <div className="flex flex-col gap-2">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-1.5">
                          <label htmlFor="previewLyricistPersonality" className="text-xs font-semibold text-zinc-200">
                            Personality
                          </label>
                          <button
                            type="button"
                            aria-label="Personality help"
                            title="Personality tips"
                            onClick={() => setPersonalityHelpOpen((v) => !v)}
                            className="w-4 h-4 rounded-full bg-zinc-300 text-[#17171a] hover:bg-white text-[10px] font-extrabold flex items-center justify-center cursor-pointer"
                          >
                            ?
                          </button>
                        </div>
                        <span
                          data-testid="lyricist-personality-count"
                          className="text-[11px] text-zinc-400 tabular-nums"
                        >
                          {formatPersonalityCharCount(lyricistPersonalityDraft)}
                        </span>
                      </div>
                      {personalityHelpOpen && (
                        <div className="bg-[#111114] border border-zinc-800 rounded-lg px-2.5 py-2 text-[11px] text-zinc-400 leading-snug">
                          Describe themes, tone, imagery rules, perspective, gender, age, tastes, style, and references (no character limit).
                        </div>
                      )}
                      <textarea
                        id="previewLyricistPersonality"
                        key="preview-lyricist-personality"
                        rows={4}
                        value={lyricistPersonalityDraft ?? ''}
                        onChange={(e) => setLyricistPersonalityDraft(e.target.value)}
                        placeholder="Describe how this Lyricist thinks, speaks, writes etc..."
                        className="w-full bg-[#27272c] border border-[#323238] focus:border-zinc-500 rounded-[10px] px-3.5 py-2.5 text-[13px] leading-relaxed text-zinc-50 placeholder-zinc-400 resize-y min-h-[104px] focus:outline-none"
                      />
                    </div>

                    <div className="flex flex-col gap-2">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-zinc-200">Media &amp; References</span>
                      </div>
                      <div className="grid grid-cols-2 gap-2.5">
                        <button
                          type="button"
                          onClick={openPreviewBrowseView}
                          className="inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-full border border-[#35353c] bg-[#18181c] hover:border-zinc-500 hover:bg-[#222228] text-xs font-semibold text-zinc-50 cursor-pointer transition-colors"
                        >
                          <Search className="w-3.5 h-3.5" />
                          <span>Browse</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => openPreviewNewLyricsView(null)}
                          className="inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-full border border-[#35353c] bg-[#18181c] hover:border-zinc-500 hover:bg-[#222228] text-xs font-semibold text-zinc-50 cursor-pointer transition-colors"
                        >
                          <SquarePen className="w-3.5 h-3.5" />
                          <span>New lyrics</span>
                        </button>
                      </div>

                      {draftLyricistRefs.length > 0 && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-[140px] overflow-y-auto pt-1">
                          {draftLyricistRefs.map((ref, idx) => {
                            const refLines = ref.text
                              .split(/\r?\n/)
                              .map((s) => s.trim())
                              .filter(Boolean);
                            const titleClean = (ref.title || '').trim();
                            const previewLine =
                              refLines.find(
                                (ln) => ln.toLowerCase() !== titleClean.toLowerCase() && !titleClean.toLowerCase().startsWith(ln.toLowerCase())
                              ) || (refLines[0] && refLines[0].toLowerCase() !== titleClean.toLowerCase() ? refLines[0] : '');
                            return (
                              <div
                                key={ref.id}
                                className="relative flex items-center justify-between gap-2 pl-2.5 pr-7 py-2 rounded-[10px] bg-[#111114] border border-zinc-800"
                              >
                                <button
                                  type="button"
                                  aria-label={`Delete ${ref.title}`}
                                  title="Delete file from Lyricist"
                                  onClick={() =>
                                    setDraftLyricistRefs((prev) => prev.filter((_, i) => i !== idx))
                                  }
                                  className="absolute top-1 right-1 w-[18px] h-[18px] p-0 rounded-full border border-zinc-700 bg-[#18181c] text-zinc-300 hover:bg-[#f4f3ef] hover:text-zinc-950 leading-none flex items-center justify-center cursor-pointer"
                                >
                                  <X className="w-2.5 h-2.5 block" strokeWidth={2.5} />
                                </button>
                                <div className="min-w-0 flex-1">
                                  <div className="text-xs font-semibold text-zinc-100 truncate">
                                    {ref.title}
                                  </div>
                                  {previewLine ? (
                                    <div className="text-[11px] text-zinc-400 truncate">
                                      {previewLine}
                                    </div>
                                  ) : (
                                    <div className="text-[10px] text-zinc-500">
                                      {ref.lineCount} line{ref.lineCount === 1 ? '' : 's'}
                                    </div>
                                  )}
                                </div>
                                <button
                                  type="button"
                                  onClick={() => openPreviewNewLyricsView(idx, 'form', null)}
                                  className="px-2 py-0.5 text-[10px] font-semibold rounded-full border border-zinc-700 bg-[#17171a] text-zinc-100 hover:bg-[#f4f3ef] hover:text-zinc-950 cursor-pointer shrink-0"
                                >
                                  Edit
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {lyricistFormError && (
                      <div className="p-2 rounded border border-red-900 bg-red-950/40 text-xs text-red-300">
                        {lyricistFormError}
                      </div>
                    )}

                    {(() => {
                      const isFormReady = Boolean(
                        lyricistNameDraft.trim() &&
                          (lyricistPersonalityDraft.trim() ||
                            draftLyricistRefs.length > 0 ||
                            draftLyricistAudioFiles.length > 0 ||
                            draftLyricistImageFiles.length > 0 ||
                            draftLyricistVideoFiles.length > 0 ||
                            Boolean(draftLyricistAvatar))
                      );
                      return (
                        <button
                          type="button"
                          onClick={handleSavePreviewLyricist}
                          style={
                            isFormReady
                              ? {
                                  backgroundColor: '#f4f3ef',
                                  color: '#09090b',
                                  colorScheme: 'only light',
                                  forcedColorAdjust: 'none',
                                }
                              : {
                                  backgroundColor: '#27272c',
                                  color: '#71717a',
                                  colorScheme: 'dark',
                                  forcedColorAdjust: 'none',
                                }
                          }
                          className={`w-full h-11 mt-1 rounded-full text-[13px] font-bold ${
                            isFormReady
                              ? 'bg-[#f4f3ef] text-[#09090b] cursor-pointer'
                              : 'bg-[#27272c] text-[#71717a] cursor-default'
                          }`}
                        >
                          {editingLyricistId ? 'Save Lyricist' : 'Create Lyricist'}
                        </button>
                      );
                    })()}
                  </div>
                ) : lyricistModalView === 'browse' ? (
                  <div
                    key="lyricist-view-browse"
                    className="flex flex-col gap-4"
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={async (e) => {
                      e.preventDefault();
                      const files = Array.from(e.dataTransfer.files || []);
                      if (!files.length) return;
                      if (browseTab === 'audio') {
                        await ingestLyricistAudioFiles(files);
                      } else if (browseTab === 'images') {
                        await ingestLyricistImageFiles(files);
                      } else if (browseTab === 'videos') {
                        await ingestLyricistVideoFiles(files);
                      } else {
                        await ingestPreviewLyricistFiles(files);
                      }
                    }}
                  >
                    <div className="flex items-center justify-between pr-9">
                      <button
                        type="button"
                        aria-label="Back to Lyricist Profile"
                        onClick={() => setLyricistModalView('form')}
                        className="w-7 h-7 p-0 leading-none rounded-full text-zinc-200 hover:text-white hover:bg-zinc-800 flex items-center justify-center cursor-pointer transition-colors"
                      >
                        <ChevronLeft className="w-4 h-4 block shrink-0" />
                      </button>
                      <h2 className="text-[16px] font-bold text-zinc-50">Media &amp; References</h2>
                      <span className="w-7" />
                    </div>

                    {/* 4 dedicated tabs: Lyrics | Audio | Images | Videos */}
                    <div className="grid grid-cols-4 p-1 rounded-full bg-[#222227] gap-1" role="tablist">
                      {(
                        [
                          ['lyrics', 'Lyrics'],
                          ['audio', 'Audio'],
                          ['images', 'Images'],
                          ['videos', 'Videos'],
                        ] as const
                      ).map(([tabKey, tabLabel]) => (
                        <button
                          key={tabKey}
                          type="button"
                          role="tab"
                          aria-selected={browseTab === tabKey}
                          onClick={() => setBrowseTab(tabKey)}
                          className={`h-8 rounded-full text-[12px] font-semibold cursor-pointer transition-colors ${
                            browseTab === tabKey
                              ? 'bg-[#17171a] text-zinc-50'
                              : 'text-zinc-400 hover:text-zinc-200'
                          }`}
                        >
                          {tabLabel}
                        </button>
                      ))}
                    </div>

                    {/* Search bar (= upload button removed completely) */}
                    <div className="flex items-center gap-2 h-9 px-3.5 rounded-full bg-[#25252b]">
                      <Search className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                      <input
                        key="browse-search-input"
                        type="text"
                        value={browseSearch ?? ''}
                        onChange={(e) => setBrowseSearch(e.target.value)}
                        placeholder={
                          browseTab === 'audio'
                            ? 'Search audio'
                            : browseTab === 'images'
                            ? 'Search images'
                            : browseTab === 'videos'
                            ? 'Search videos'
                            : 'Search lyrics'
                        }
                        aria-label="Search Lyricist profile media"
                        className="w-full bg-transparent text-[13px] text-zinc-50 placeholder-zinc-400 focus:outline-none"
                      />
                    </div>

                    {/* Dedicated hidden inputs per column */}
                    <input
                      ref={browseFileInputRef}
                      type="file"
                      accept=".txt,.md,.lrc,.srt,.vtt,.rtf,.csv,.json,.log,.html,.xml,text/*"
                      multiple
                      onChange={handlePreviewTxtFiles}
                      className="hidden"
                    />
                    <input
                      ref={browseAudioInputRef}
                      type="file"
                      accept="audio/*,.*"
                      multiple
                      onChange={async (e) => {
                        if (e.target.files?.length) await ingestLyricistAudioFiles(e.target.files);
                        e.target.value = '';
                      }}
                      className="hidden"
                    />
                    <input
                      ref={browseImageInputRef}
                      type="file"
                      accept="image/*,.*"
                      multiple
                      onChange={async (e) => {
                        if (e.target.files?.length) await ingestLyricistImageFiles(e.target.files);
                        e.target.value = '';
                      }}
                      className="hidden"
                    />
                    <input
                      ref={browseVideoInputRef}
                      type="file"
                      accept="video/*,.*"
                      multiple
                      onChange={async (e) => {
                        if (e.target.files?.length) await ingestLyricistVideoFiles(e.target.files);
                        e.target.value = '';
                      }}
                      className="hidden"
                    />

                    {browseError && (
                      <div className="p-2 rounded border border-red-900 bg-red-950/40 text-xs text-red-300">
                        {browseError}
                      </div>
                    )}

                    {(() => {
                      const q = browseSearch.trim().toLowerCase();

                      if (browseTab === 'audio') {
                        const items = draftLyricistAudioFiles.filter(
                          (a) => !q || `${a.title} ${a.fileName} ${a.transcript || ''} ${a.notes || ''}`.toLowerCase().includes(q)
                        );
                        return (
                          <div className="min-h-[215px] max-h-[310px] overflow-y-auto pr-0.5">
                            <div className={items.length === 0 ? 'flex justify-center py-2' : 'grid grid-cols-2 gap-2.5'}>
                              <button
                                type="button"
                                onClick={() => browseAudioInputRef.current?.click()}
                                className={`${
                                  items.length === 0 ? 'w-[180px] min-h-[175px]' : 'w-full min-h-[150px]'
                                } p-4 rounded-[14px] border border-dashed border-[#3a3a42] bg-[#141417] hover:border-zinc-500 hover:bg-[#1c1c21] flex flex-col items-center justify-center gap-2.5 text-center cursor-pointer transition-colors`}
                              >
                                <Music className="w-5 h-5 text-zinc-300" />
                                <span className="text-xs font-medium text-zinc-200 leading-snug">
                                  + Add any audio file(s)
                                </span>
                              </button>

                              {items.map((a) => (
                                <div
                                  key={a.id}
                                  className="relative p-3 rounded-[14px] border border-[#2e2e36] bg-[#1f1f24] flex flex-col gap-2"
                                >
                                  <button
                                    type="button"
                                    aria-label={`Delete ${a.title}`}
                                    onClick={() => {
                                      if (a.mediaKey) void deleteLyricistMediaBlob(a.mediaKey);
                                      setDraftLyricistAudioFiles((prev) => prev.filter((x) => x.id !== a.id));
                                    }}
                                    className="absolute top-2 right-2 w-5 h-5 rounded-full border border-zinc-700 bg-[#18181c] text-zinc-300 hover:bg-[#f4f3ef] hover:text-zinc-950 text-xs flex items-center justify-center cursor-pointer"
                                  >
                                    &times;
                                  </button>
                                  <div className="pr-6">
                                    <div className="text-xs font-bold text-zinc-50 truncate">{a.title}</div>
                                    <div className="text-[10px] text-zinc-400">
                                      {[formatMediaDuration(a.durationSec), formatFileSize(a.sizeBytes)].filter(Boolean).join(' · ') || 'Audio'}
                                    </div>
                                  </div>
                                  {(a.mediaKey && lyricistMediaPreviewUrls[a.mediaKey]) || a.dataUrl ? (
                                    <audio
                                      controls
                                      preload="metadata"
                                      src={(a.mediaKey && lyricistMediaPreviewUrls[a.mediaKey]) || a.dataUrl}
                                      className="w-full h-7"
                                    />
                                  ) : null}
                                  <input
                                    type="text"
                                    value={a.notes || ''}
                                    onChange={(e) =>
                                      setDraftLyricistAudioFiles((prev) =>
                                        prev.map((x) => (x.id === a.id ? { ...x, notes: e.target.value } : x))
                                      )
                                    }
                                    placeholder="Optional note for AI (mood, vocals, flow...)"
                                    className="w-full bg-[#141417] border border-zinc-800 focus:border-zinc-500 rounded-md px-2 py-1 text-[11px] text-zinc-200 placeholder-zinc-500 focus:outline-none"
                                  />
                                  <div className="text-[10px] text-zinc-400 line-clamp-2">
                                    {a.transcribing
                                      ? 'Transcribing audio for AI...'
                                      : a.transcript
                                      ? `Transcript: ${a.transcript}`
                                      : 'Attached for AI analysis'}
                                  </div>
                                </div>
                              ))}
                            </div>
                          </div>
                        );
                      }

                      if (browseTab === 'images') {
                        const items = draftLyricistImageFiles.filter(
                          (im) => !q || `${im.title} ${im.fileName} ${im.note || ''} ${im.vibeSummary || ''}`.toLowerCase().includes(q)
                        );
                        return (
                          <div className="min-h-[215px] max-h-[310px] overflow-y-auto pr-0.5">
                            <div className={items.length === 0 ? 'flex justify-center py-2' : 'grid grid-cols-2 gap-2.5'}>
                              <button
                                type="button"
                                onClick={() => browseImageInputRef.current?.click()}
                                className={`${
                                  items.length === 0 ? 'w-[180px] min-h-[175px]' : 'w-full min-h-[180px]'
                                } p-4 rounded-[14px] border border-dashed border-[#3a3a42] bg-[#141417] hover:border-zinc-500 hover:bg-[#1c1c21] flex flex-col items-center justify-center gap-2.5 text-center cursor-pointer transition-colors`}
                              >
                                <ImageIcon className="w-5 h-5 text-zinc-300" />
                                <span className="text-xs font-medium text-zinc-200 leading-snug">
                                  + Add any image(s)
                                </span>
                              </button>

                              {items.map((im) => {
                                const src = (im.mediaKey && lyricistMediaPreviewUrls[im.mediaKey]) || im.dataUrl || '';
                                return (
                                  <div
                                    key={im.id}
                                    className="relative p-2.5 rounded-[14px] border border-[#2e2e36] bg-[#1f1f24] flex flex-col gap-2"
                                  >
                                    <button
                                      type="button"
                                      aria-label={`Delete ${im.title}`}
                                      onClick={() => {
                                        if (im.mediaKey) void deleteLyricistMediaBlob(im.mediaKey);
                                        setDraftLyricistImageFiles((prev) => prev.filter((x) => x.id !== im.id));
                                      }}
                                      className="absolute top-2 right-2 z-10 w-5 h-5 rounded-full border border-zinc-700 bg-[#18181c]/90 text-zinc-300 hover:bg-[#f4f3ef] hover:text-zinc-950 text-xs flex items-center justify-center cursor-pointer"
                                    >
                                      &times;
                                    </button>
                                    {src && (
                                      <img
                                        src={src}
                                        alt={im.title}
                                        className="w-full h-24 rounded-lg object-cover border border-zinc-800"
                                      />
                                    )}
                                    <div className="flex items-center justify-between gap-1.5">
                                      <span className="text-[11px] font-semibold text-zinc-100 truncate">{im.title}</span>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setDraftLyricistAvatar({
                                            fileName: im.fileName,
                                            mimeType: im.mimeType,
                                            sizeBytes: im.sizeBytes,
                                            mediaKey: im.mediaKey,
                                            dataUrl: im.dataUrl,
                                            vibeSummary: im.vibeSummary,
                                            updatedAt: new Date().toISOString(),
                                          });
                                        }}
                                        className="shrink-0 text-[10px] px-1.5 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
                                      >
                                        Use as Pic
                                      </button>
                                    </div>
                                    <textarea
                                      rows={2}
                                      value={im.note || ''}
                                      onChange={(e) =>
                                        setDraftLyricistImageFiles((prev) =>
                                          prev.map((x) => (x.id === im.id ? { ...x, note: e.target.value } : x))
                                        )
                                      }
                                      placeholder="Notes for AI about this image (style, vibe, who this is...)"
                                      className="w-full bg-[#141417] border border-zinc-800 focus:border-zinc-500 rounded-md px-2 py-1 text-[11px] text-zinc-200 placeholder-zinc-500 resize-none focus:outline-none"
                                    />
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        );
                      }

                      if (browseTab === 'videos') {
                        const items = draftLyricistVideoFiles.filter(
                          (v) => !q || `${v.title} ${v.fileName} ${v.transcript || ''} ${v.note || ''}`.toLowerCase().includes(q)
                        );
                        return (
                          <div className="min-h-[215px] max-h-[310px] overflow-y-auto pr-0.5">
                            <div className={items.length === 0 ? 'flex justify-center py-2' : 'grid grid-cols-2 gap-2.5'}>
                              <button
                                type="button"
                                onClick={() => browseVideoInputRef.current?.click()}
                                className={`${
                                  items.length === 0 ? 'w-[180px] min-h-[175px]' : 'w-full min-h-[180px]'
                                } p-4 rounded-[14px] border border-dashed border-[#3a3a42] bg-[#141417] hover:border-zinc-500 hover:bg-[#1c1c21] flex flex-col items-center justify-center gap-2.5 text-center cursor-pointer transition-colors`}
                              >
                                <VideoIcon className="w-5 h-5 text-zinc-300" />
                                <span className="text-xs font-medium text-zinc-200 leading-snug">
                                  + Add any video(s)
                                </span>
                              </button>

                              {items.map((v) => {
                                const src = (v.mediaKey && lyricistMediaPreviewUrls[v.mediaKey]) || v.dataUrl || '';
                                return (
                                  <div
                                    key={v.id}
                                    className="relative p-2.5 rounded-[14px] border border-[#2e2e36] bg-[#1f1f24] flex flex-col gap-2"
                                  >
                                    <button
                                      type="button"
                                      aria-label={`Delete ${v.title}`}
                                      onClick={() => {
                                        if (v.mediaKey) void deleteLyricistMediaBlob(v.mediaKey);
                                        setDraftLyricistVideoFiles((prev) => prev.filter((x) => x.id !== v.id));
                                      }}
                                      className="absolute top-2 right-2 z-10 w-5 h-5 rounded-full border border-zinc-700 bg-[#18181c]/90 text-zinc-300 hover:bg-[#f4f3ef] hover:text-zinc-950 text-xs flex items-center justify-center cursor-pointer"
                                    >
                                      &times;
                                    </button>
                                    {src && (
                                      <video
                                        controls
                                        preload="metadata"
                                        src={src}
                                        className="w-full h-24 rounded-lg object-cover bg-black border border-zinc-800"
                                      />
                                    )}
                                    <div className="pr-5">
                                      <div className="text-[11px] font-semibold text-zinc-100 truncate">{v.title}</div>
                                      <div className="text-[10px] text-zinc-400">
                                        {[
                                          formatMediaDuration(v.durationSec),
                                          formatFileSize(v.sizeBytes),
                                          v.hasAudio === false ? 'Silent' : 'With audio',
                                        ]
                                          .filter(Boolean)
                                          .join(' · ')}
                                      </div>
                                    </div>
                                    <textarea
                                      rows={2}
                                      value={v.note || ''}
                                      onChange={(e) =>
                                        setDraftLyricistVideoFiles((prev) =>
                                          prev.map((x) => (x.id === v.id ? { ...x, note: e.target.value } : x))
                                        )
                                      }
                                      placeholder="Notes for AI about this video..."
                                      className="w-full bg-[#141417] border border-zinc-800 focus:border-zinc-500 rounded-md px-2 py-1 text-[11px] text-zinc-200 placeholder-zinc-500 resize-none focus:outline-none"
                                    />
                                    <div className="text-[10px] text-zinc-400 line-clamp-2">
                                      {v.transcribing
                                        ? 'Transcribing video audio...'
                                        : v.transcript
                                        ? `Transcript: ${v.transcript}`
                                        : 'Attached for AI analysis'}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        );
                      }

                      // Default: Lyrics tab
                      const matchQ = (c: PreviewBrowseCandidate) =>
                        !q || `${c.title} ${c.text} ${c.vibeSummary || ''}`.toLowerCase().includes(q);
                      const lyricItems = browseCandidates.filter((c) => c.source !== 'image' && matchQ(c));
                      return (
                        <div className="min-h-[215px] max-h-[310px] overflow-y-auto pr-0.5">
                          <div
                            className={
                              lyricItems.length === 0
                                ? 'flex justify-center py-2'
                                : 'grid grid-cols-3 gap-2.5'
                            }
                          >
                            {lyricsAddChoiceOpen ? (
                              <div
                                className={`${
                                  lyricItems.length === 0 ? 'w-[220px] min-h-[175px]' : 'w-full min-h-[140px]'
                                } p-3 rounded-[14px] border border-zinc-600 bg-[#18181d] flex flex-col items-stretch justify-center gap-2`}
                              >
                                <button
                                  type="button"
                                  onClick={() => {
                                    setLyricsAddChoiceOpen(false);
                                    openPreviewNewLyricsView(null, 'browse', null);
                                  }}
                                  className="w-full py-2 px-3 rounded-lg bg-[#23232a] hover:bg-zinc-700 text-xs font-semibold text-zinc-100 inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                                >
                                  <SquarePen className="w-3.5 h-3.5" />
                                  <span>Add lyrics</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setLyricsAddChoiceOpen(false);
                                    browseFileInputRef.current?.click();
                                  }}
                                  className="w-full py-2 px-3 rounded-lg bg-[#23232a] hover:bg-zinc-700 text-xs font-semibold text-zinc-100 inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                                >
                                  <Upload className="w-3.5 h-3.5" />
                                  <span>Upload .txt file(s)</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setLyricsAddChoiceOpen(false)}
                                  className="text-only-hover-btn text-[11px] text-zinc-400 hover:text-zinc-200 cursor-pointer pt-0.5"
                                >
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setLyricsAddChoiceOpen(true)}
                                className={`${
                                  lyricItems.length === 0 ? 'w-[180px] min-h-[175px]' : 'w-full min-h-[140px]'
                                } p-4 rounded-[14px] border border-dashed border-[#3a3a42] bg-[#141417] hover:border-zinc-500 hover:bg-[#1c1c21] flex flex-col items-center justify-center gap-2.5 text-center cursor-pointer transition-colors`}
                              >
                                <span className="text-xl font-normal text-zinc-200 leading-none">+</span>
                                <span className="text-xs font-medium text-zinc-200 leading-snug">
                                  Add or write new lyrics
                                </span>
                              </button>
                            )}

                            {lyricItems.map((cand) => {
                              const bodyLines = cand.text
                                .split(/\r?\n/)
                                .map((s) => s.trim())
                                .filter(Boolean);
                              const titleClean = (cand.title || '').trim();
                              const distinctBody = bodyLines
                                .filter((ln) => ln.toLowerCase() !== titleClean.toLowerCase())
                                .join('\n');
                              const isTitleSameAsBody = !distinctBody && titleClean.toLowerCase() === (bodyLines[0] || '').toLowerCase();
                              return (
                                <div
                                  key={cand.id}
                                  onClick={() =>
                                    setBrowseCandidates((prev) =>
                                      prev.map((c) => (c.id === cand.id ? { ...c, checked: !c.checked } : c))
                                    )
                                  }
                                  className={`relative min-h-[140px] pl-3 pr-6 py-2.5 rounded-[14px] border flex flex-col justify-between gap-1.5 cursor-pointer ${
                                    cand.checked
                                      ? 'border-[#f4f3ef] bg-[#27272d]'
                                      : 'border-[#2e2e36] bg-[#1f1f24] hover:border-zinc-600'
                                  }`}
                                >
                                  <button
                                    type="button"
                                    aria-label={`Delete ${cand.title}`}
                                    title="Delete file"
                                    onClick={(ev) => {
                                      ev.stopPropagation();
                                      handleDeletePreviewBrowseCandidate(cand.id);
                                    }}
                                    className="absolute top-1.5 right-1.5 w-[18px] h-[18px] p-0 rounded-full border border-zinc-700 bg-[#18181c] text-zinc-300 hover:bg-[#f4f3ef] hover:text-zinc-950 leading-none flex items-center justify-center cursor-pointer"
                                  >
                                    <X className="w-2.5 h-2.5 block" strokeWidth={2.5} />
                                  </button>
                                  <div className="text-xs font-bold text-zinc-50 truncate">{cand.title}</div>
                                  {!isTitleSameAsBody && (
                                    <div className="text-[11px] text-zinc-400 line-clamp-3 whitespace-pre-wrap">
                                      {distinctBody || cand.text}
                                    </div>
                                  )}
                                  <div className="flex items-center justify-between gap-1.5 mt-auto text-[10px] text-zinc-400">
                                    <span>
                                      {cand.lineCount} line{cand.lineCount === 1 ? '' : 's'}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={(ev) => {
                                        ev.stopPropagation();
                                        openPreviewNewLyricsView(null, 'browse', cand.id);
                                      }}
                                      className="px-2 py-0.5 text-[10px] font-semibold rounded-full border border-zinc-700 bg-[#17171a] text-zinc-100 hover:bg-[#f4f3ef] hover:text-zinc-950 cursor-pointer"
                                    >
                                      Edit
                                    </button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })()}

                    <div className="flex items-center gap-2">
                      {browseTab === 'lyrics' ? (
                        (() => {
                          const hasSelection = browseCandidates.some((c) => c.checked);
                          return (
                            <button
                              type="button"
                              onClick={handleConfirmPreviewBrowseApply}
                              style={
                                hasSelection
                                  ? {
                                      backgroundColor: '#f4f3ef',
                                      color: '#09090b',
                                      colorScheme: 'only light',
                                      forcedColorAdjust: 'none',
                                    }
                                  : {
                                      backgroundColor: '#27272c',
                                      color: '#71717a',
                                      colorScheme: 'dark',
                                      forcedColorAdjust: 'none',
                                    }
                              }
                              className={`w-full h-11 rounded-full text-sm font-bold ${
                                hasSelection
                                  ? 'bg-[#f4f3ef] text-[#09090b] cursor-pointer'
                                  : 'bg-[#27272c] text-[#71717a] cursor-default'
                              }`}
                            >
                              Apply
                            </button>
                          );
                        })()
                      ) : (
                        <button
                          type="button"
                          onClick={() => setLyricistModalView('form')}
                          className="w-full h-11 rounded-full bg-[#f4f3ef] text-[#09090b] hover:bg-white text-sm font-bold cursor-pointer"
                        >
                          Done
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  <div
                    key="lyricist-view-new-lyrics"
                    className="flex flex-col gap-4"
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={async (e) => {
                      e.preventDefault();
                      if (e.dataTransfer.files?.length) {
                        await ingestPreviewLyricistFiles(e.dataTransfer.files);
                        setLyricistModalView('browse');
                      }
                    }}
                  >
                    <div className="flex items-center justify-between pr-9">
                      <button
                        type="button"
                        aria-label="Back"
                        onClick={() => {
                          if (editingAudioRefId || newLyricsReturnView === 'close_audio_ref') {
                            closePreviewLyricistModal();
                          } else {
                            setLyricistModalView(newLyricsReturnView);
                          }
                        }}
                        className="w-7 h-7 p-0 leading-none rounded-full text-zinc-200 hover:text-white hover:bg-zinc-800 flex items-center justify-center cursor-pointer transition-colors"
                      >
                        <ChevronLeft className="w-4 h-4 block shrink-0" />
                      </button>
                      <h2 className="text-[16px] font-bold text-zinc-50">Add lyrics</h2>
                      <span className="w-7" />
                    </div>

                    {!editingAudioRefId && (
                      <input
                        key="add-lyrics-title-input"
                        type="text"
                        aria-label="Lyrics title"
                        value={newRefTitleDraft ?? ''}
                        onChange={(e) => setNewRefTitleDraft(e.target.value)}
                        placeholder="Song title"
                        className="w-full bg-[#232328] border border-[#323238] focus:border-zinc-500 rounded-xl px-4 py-2.5 text-[13px] font-semibold text-zinc-50 placeholder-zinc-400 focus:outline-none"
                      />
                    )}

                    <textarea
                      key="add-lyrics-textarea"
                      rows={9}
                      value={newRefTextDraft ?? ''}
                      onChange={(e) => setNewRefTextDraft(e.target.value)}
                      placeholder="Paste a piece of lyrics that captures the voice..."
                      className="w-full bg-[#232328] border border-[#323238] focus:border-zinc-500 rounded-xl px-4 py-3.5 text-[13px] leading-relaxed text-zinc-100 placeholder-zinc-400 resize-y min-h-[220px] focus:outline-none"
                    />

                    {newLyricsError && (
                      <div className="p-2 rounded border border-red-900 bg-red-950/40 text-xs text-red-300">
                        {newLyricsError}
                      </div>
                    )}

                    {(() => {
                      const hasDraftText = Boolean(newRefTextDraft.trim());
                      const isRefOrMainInstModal = Boolean(editingAudioRefId);
                      const readyStyle = isRefOrMainInstModal
                        ? {
                            backgroundColor: '#6e6e70',
                            color: '#101012',
                            border: '1px solid #6e6e70',
                            colorScheme: 'dark',
                            forcedColorAdjust: 'none' as const,
                          }
                        : {
                            backgroundColor: '#f4f3ef',
                            color: '#09090b',
                            colorScheme: 'only light',
                            forcedColorAdjust: 'none' as const,
                          };
                      return (
                        <button
                          type="button"
                          disabled={!hasDraftText}
                          onClick={handleConfirmPreviewNewLyricsOk}
                          style={
                            hasDraftText
                              ? readyStyle
                              : {
                                  backgroundColor: '#27272c',
                                  color: '#71717a',
                                  colorScheme: 'dark',
                                  forcedColorAdjust: 'none',
                                }
                          }
                          className={`w-full h-11 rounded-full text-[13px] font-bold ${
                            hasDraftText
                              ? isRefOrMainInstModal
                                ? 'bg-[#6e6e70] text-[#101012] cursor-pointer'
                                : 'bg-[#f4f3ef] text-[#09090b] cursor-pointer'
                              : 'bg-[#27272c] text-[#71717a] cursor-not-allowed'
                          }`}
                        >
                          OK
                        </button>
                      );
                    })()}
                  </div>
                )}
              </div>

              {/* Fullscreen Circle Crop Profile Picture Viewer / Upload / Change / Remove Overlay */}
              {avatarViewerTarget && (() => {
                const viewerUrl = getLyricistAvatarDisplayUrl(avatarViewerTarget.avatar);
                const viewerCrop = normalizeLyricistAvatarCrop(avatarViewerTarget.avatar?.crop);
                const viewerDisplayName =
                  (avatarViewerTarget.isDraft ? lyricistNameDraft.trim() : avatarViewerTarget.name.trim()) ||
                  'Lyricist';
                return (
                  <div
                    onClick={(e) => {
                      e.stopPropagation();
                      avatarHoverTargetRef.current = null;
                      setAvatarViewerTarget(null);
                    }}
                    className="fixed inset-0 z-[10030] bg-black flex flex-col items-center justify-between px-6 py-6 sm:py-9"
                    role="dialog"
                    aria-modal="true"
                    aria-label="Profile Picture Circle Crop Preview"
                  >
                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="w-full max-w-[min(64vh,84vw)] shrink-0 flex items-center justify-between gap-3"
                    >
                      <span className="text-sm font-bold text-zinc-50 truncate">{viewerDisplayName}</span>
                      <div className="flex items-center gap-2 shrink-0">
                        {viewerUrl && (
                          <span className="text-[11px] font-medium text-zinc-300 tabular-nums">
                            {viewerCrop.zoom.toFixed(2)}x
                          </span>
                        )}
                        {viewerUrl && viewerCrop.zoom > 1.001 && (
                          <button
                            type="button"
                            data-avatar-action="reset"
                            onClick={() => applyAvatarCrop({ zoom: 1, panX: 0, panY: 0 })}
                            className="h-7 px-3 leading-none rounded-full border border-zinc-700 bg-[#1f1f24] hover:border-zinc-500 text-[11px] font-semibold text-zinc-200 inline-flex items-center justify-center cursor-pointer"
                          >
                            Reset
                          </button>
                        )}
                        <button
                          type="button"
                          aria-label="Close profile picture viewer"
                          onClick={() => {
                            avatarHoverTargetRef.current = null;
                            setAvatarViewerTarget(null);
                          }}
                          className="w-7 h-7 p-0 leading-none rounded-full text-zinc-200 hover:text-white hover:bg-zinc-800 flex items-center justify-center cursor-pointer transition-colors"
                        >
                          <X className="w-4 h-4 block shrink-0" />
                        </button>
                      </div>
                    </div>

                    <div className="flex-1 min-h-0 flex items-center justify-center w-full py-6">
                      <div
                        ref={avatarFullStageRef}
                      role={!viewerUrl ? 'button' : undefined}
                      tabIndex={!viewerUrl ? 0 : undefined}
                      aria-label={!viewerUrl ? 'Upload Image' : undefined}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (!viewerUrl) {
                          lyricistAvatarInputRef.current?.click();
                        }
                      }}
                      onKeyDown={(e) => {
                        if (!viewerUrl && (e.key === 'Enter' || e.key === ' ')) {
                          e.preventDefault();
                          e.stopPropagation();
                          lyricistAvatarInputRef.current?.click();
                        }
                      }}
                      onMouseEnter={() => {
                        avatarHoverTargetRef.current = 'full';
                      }}
                      onMouseLeave={() => {
                        if (avatarHoverTargetRef.current === 'full') avatarHoverTargetRef.current = null;
                      }}
                      onMouseDown={(e) => {
                        if (e.button !== 0 || !viewerUrl) return;
                        e.stopPropagation();
                        avatarHoverTargetRef.current = 'full';
                        const rect = avatarFullStageRef.current?.getBoundingClientRect();
                        const bw = rect && rect.width > 0 ? rect.width : 520;
                        const bh = rect && rect.height > 0 ? rect.height : bw;
                        avatarDragRef.current = {
                          dragging: true,
                          moved: false,
                          suppressClick: false,
                          startX: e.clientX,
                          startY: e.clientY,
                          startPanX: avatarCropRef.current.panX,
                          startPanY: avatarCropRef.current.panY,
                          boxWidth: bw,
                          boxHeight: bh,
                        };
                        if (avatarCropRef.current.zoom > 1) {
                          setIsDraggingAvatar(true);
                        }
                      }}
                      onTouchStart={(e) => {
                        if (!e.touches.length || !viewerUrl) return;
                        e.stopPropagation();
                        avatarHoverTargetRef.current = 'full';
                        const rect = avatarFullStageRef.current?.getBoundingClientRect();
                        const bw = rect && rect.width > 0 ? rect.width : 520;
                        const bh = rect && rect.height > 0 ? rect.height : bw;
                        avatarDragRef.current = {
                          dragging: true,
                          moved: false,
                          suppressClick: false,
                          startX: e.touches[0].clientX,
                          startY: e.touches[0].clientY,
                          startPanX: avatarCropRef.current.panX,
                          startPanY: avatarCropRef.current.panY,
                          boxWidth: bw,
                          boxHeight: bh,
                        };
                        if (avatarCropRef.current.zoom > 1) {
                          setIsDraggingAvatar(true);
                        }
                      }}
                        className={`avatar-circle-stage relative aspect-square w-[min(50vh,60vw)] h-[min(50vh,60vw)] shrink-0 rounded-full border-2 border-zinc-500/70 bg-zinc-950 overflow-hidden shadow-[0_0_0_1px_rgba(255,255,255,0.12),0_20px_60px_rgba(0,0,0,0.75)] flex items-center justify-center select-none touch-none transition-colors ${
                          viewerUrl
                            ? viewerCrop.zoom > 1
                              ? isDraggingAvatar
                                ? 'cursor-grabbing'
                                : 'cursor-grab'
                              : 'cursor-zoom-in'
                            : 'cursor-pointer hover:border-zinc-300'
                        }`}
                      >
                        {viewerUrl ? (
                          <img
                            src={viewerUrl}
                            alt={viewerDisplayName}
                            draggable={false}
                            style={{
                              transform: getLyricistAvatarTransform(avatarViewerTarget.avatar),
                              transformOrigin: 'center center',
                            }}
                            className="w-full h-full object-cover pointer-events-none select-none block"
                          />
                        ) : (
                          <User className="w-20 h-20 text-zinc-500" />
                        )}
                      </div>
                    </div>

                    <div
                      onClick={(e) => e.stopPropagation()}
                      className={`w-full max-w-[360px] shrink-0 ${
                        avatarViewerTarget.avatar ? 'grid grid-cols-2 gap-2.5' : 'flex items-center'
                      }`}
                    >
                      <button
                        type="button"
                        data-avatar-action={avatarViewerTarget.avatar ? 'change' : 'upload'}
                        onClick={() => lyricistAvatarInputRef.current?.click()}
                        className={
                          avatarViewerTarget.avatar
                            ? 'w-full h-10 rounded-full border border-zinc-700 bg-[#222228] text-zinc-200 hover:border-zinc-400 hover:text-white text-xs font-semibold inline-flex items-center justify-center cursor-pointer transition-colors'
                            : 'w-full h-10 rounded-full bg-[#f4f3ef] text-[#09090b] hover:bg-white text-xs font-bold inline-flex items-center justify-center cursor-pointer'
                        }
                      >
                        {avatarViewerTarget.avatar ? 'Change Image' : 'Upload Image'}
                      </button>
                      {avatarViewerTarget.avatar && (
                        <button
                          type="button"
                          data-avatar-action="remove"
                          onClick={() =>
                            void handleRemoveLyricistAvatar(avatarViewerTarget.lyricistId, avatarViewerTarget.isDraft)
                          }
                          className="w-full h-10 rounded-full border border-zinc-700 bg-[#222228] text-zinc-200 hover:border-red-500/60 hover:text-red-300 text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Remove</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })()}
            </div>
          )}

          {/* MULTI-FILE & FORMAT EXPORT MODAL */}
          {exportModalOpen && (
            <div
              onClick={() => setExportModalOpen(false)}
              className="fixed inset-0 z-[110] bg-black/75 flex items-center justify-center p-4"
              role="dialog"
              aria-modal="true"
              aria-label="Export Session Files"
            >
              <div
                onClick={(e) => e.stopPropagation()}
                className="relative w-full max-w-[540px] max-h-[88vh] overflow-y-auto bg-[#17171a] border border-[#2e2e34] rounded-2xl p-6 shadow-2xl flex flex-col gap-3.5"
              >
                <button
                  type="button"
                  aria-label="Close Export modal"
                  onClick={() => setExportModalOpen(false)}
                  className="absolute top-4 right-4 w-8 h-8 rounded-full border border-zinc-700 text-zinc-200 hover:bg-zinc-800 flex items-center justify-center cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>

                <div className="pr-8">
                  <h2 className="text-[17px] font-bold text-zinc-50">Export Session</h2>
                  <p className="text-xs text-zinc-400 mt-1">
                    Choose .zip archive (default) or separate files, rename any, click OK to export.
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-2" role="group" aria-label="Export bundle type">
                  <button
                    type="button"
                    onClick={() => setExportMode('zip')}
                    className={`px-3 py-2 rounded-xl border text-xs font-semibold cursor-pointer ${
                      exportMode === 'zip'
                        ? 'border-zinc-200 bg-zinc-800 text-zinc-50'
                        : 'border-zinc-800 bg-[#111114] text-zinc-400 hover:border-zinc-600'
                    }`}
                  >
                    .zip (Default)
                  </button>
                  <button
                    type="button"
                    onClick={() => setExportMode('separate')}
                    className={`px-3 py-2 rounded-xl border text-xs font-semibold cursor-pointer ${
                      exportMode === 'separate'
                        ? 'border-zinc-200 bg-zinc-800 text-zinc-50'
                        : 'border-zinc-800 bg-[#111114] text-zinc-400 hover:border-zinc-600'
                    }`}
                  >
                    Separate Files (Any Format)
                  </button>
                </div>

                <div className={`grid gap-2.5 ${exportMode === 'zip' ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1'}`}>
                  {exportMode === 'zip' && (
                    <div className="flex flex-col gap-1">
                      <label htmlFor="previewExportArchiveName" className="text-[11px] font-semibold text-zinc-300">
                        File Name (.zip)
                      </label>
                      <input
                        id="previewExportArchiveName"
                        type="text"
                        value={exportArchiveName}
                        onChange={(e) => {
                          setExportArchiveName(e.target.value);
                          setExportArchiveEdited(true);
                        }}
                        placeholder="Song Title.zip"
                        className="w-full bg-[#232328] border border-zinc-700 rounded-lg px-3 py-1.5 text-xs text-zinc-100 focus:outline-none focus:border-zinc-500"
                      />
                    </div>
                  )}
                  <div className="flex flex-col gap-1">
                    <label htmlFor="previewExportTextFormat" className="text-[11px] font-semibold text-zinc-300">
                      Lyrics / Text File Type
                    </label>
                    <div className="flex flex-col gap-1.5">
                      <select
                        id="previewExportTextFormat"
                        value={exportTextFormat}
                        onChange={(e) => {
                          const val = e.target.value;
                          setExportTextFormat(val);
                          const nextExt = getActiveExportTextExt(val, exportCustomExt);
                          setExportItems((prev) =>
                            prev.map((it) =>
                              it.isText
                                ? { ...it, format: nextExt, filename: replaceFileExtension(it.filename, nextExt) }
                                : it
                            )
                          );
                        }}
                        className="w-full bg-[#232328] border border-zinc-700 rounded-lg px-2.5 py-1.5 text-xs text-zinc-100 focus:outline-none focus:border-zinc-500"
                      >
                        <option value="txt">.txt (Plain Text)</option>
                        <option value="md">.md (Markdown)</option>
                        <option value="lrc">.lrc (Timed Lyrics)</option>
                        <option value="json">.json (Structured Data)</option>
                        <option value="rtf">.rtf (Rich Text)</option>
                        <option value="custom">Custom Extension...</option>
                      </select>
                      {exportTextFormat === 'custom' && (
                        <input
                          type="text"
                          maxLength={20}
                          value={exportCustomExt}
                          onChange={(e) => {
                            const raw = e.target.value;
                            setExportCustomExt(raw);
                            const nextExt = getActiveExportTextExt('custom', raw);
                            setExportItems((prev) =>
                              prev.map((it) =>
                                it.isText
                                  ? { ...it, format: nextExt, filename: replaceFileExtension(it.filename, nextExt) }
                                  : it
                              )
                            );
                          }}
                          placeholder="Custom ext (e.g. doc, srt, log)"
                          aria-label="Custom file extension"
                          className="w-full bg-[#232328] border border-zinc-700 rounded-lg px-3 py-1.5 text-xs text-zinc-100 focus:outline-none focus:border-zinc-500"
                        />
                      )}
                    </div>
                  </div>
                </div>

                {(() => {
                  const selectedCount = exportItems.filter((it) => it.include).length;
                  const allSelected = exportItems.length > 0 && selectedCount === exportItems.length;
                  return (
                    <>
                      <div className="flex items-center justify-between gap-2 pt-1 border-t border-zinc-800">
                        <label className="inline-flex items-center gap-2 text-xs font-semibold text-zinc-200 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={allSelected}
                            onChange={(e) => {
                              const checked = e.target.checked;
                              setExportItems((prev) => prev.map((it) => ({ ...it, include: checked })));
                            }}
                            className="accent-zinc-100 cursor-pointer"
                          />
                          <span>Select All Files</span>
                        </label>
                        <span className="text-[11px] font-mono tabular-nums text-zinc-400">
                          {selectedCount} / {exportItems.length} selected
                        </span>
                      </div>

                      <div className="flex flex-col gap-2 max-h-[250px] overflow-y-auto pr-0.5">
                        {exportItems.map((it, idx) => (
                          <div
                            key={it.id}
                            className="rounded-xl border border-zinc-800 bg-[#111114] px-3 py-2 flex flex-col gap-1.5"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <label className="inline-flex items-center gap-2 text-xs font-semibold text-zinc-100 min-w-0 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={it.include}
                                  onChange={(e) => {
                                    const checked = e.target.checked;
                                    setExportItems((prev) =>
                                      prev.map((row, rIdx) => (rIdx === idx ? { ...row, include: checked } : row))
                                    );
                                  }}
                                  className="accent-zinc-100 shrink-0 cursor-pointer"
                                />
                                <span className="truncate">{it.label}</span>
                              </label>
                              <span className="text-[10px] font-mono tabular-nums text-zinc-400 shrink-0">
                                {it.sizeLabel}
                              </span>
                            </div>
                            <input
                              type="text"
                              value={it.filename}
                              aria-label={`Export filename for ${it.label}`}
                              onChange={(e) => {
                                const val = e.target.value;
                                setExportItems((prev) =>
                                  prev.map((row, rIdx) =>
                                    rIdx === idx ? { ...row, filename: val, nameEdited: true } : row
                                  )
                                );
                              }}
                              className="w-full bg-[#1a1a1f] border border-zinc-800 focus:border-zinc-600 rounded-lg px-2.5 py-1 text-xs text-zinc-200 focus:outline-none"
                            />
                          </div>
                        ))}
                      </div>

                      {exportError && (
                        <div className="p-2 rounded border border-red-900 bg-red-950/40 text-xs text-red-300">
                          {exportError}
                        </div>
                      )}

                      <div className="flex items-center justify-between gap-3 pt-2 border-t border-zinc-800">
                        <button
                          type="button"
                          onClick={() => setExportModalOpen(false)}
                          className="px-4 py-2 rounded-full border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 text-xs font-semibold text-zinc-200 cursor-pointer"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={selectedCount === 0}
                          onClick={handleConfirmExportSession}
                          className={`px-6 py-2 rounded-full text-xs font-bold ${
                            selectedCount > 0
                              ? 'bg-[#6e6e70] border border-[#6e6e70] text-[#101012] cursor-pointer'
                              : 'bg-zinc-800 text-zinc-500 cursor-not-allowed'
                          }`}
                        >
                          Ok
                        </button>
                      </div>
                    </>
                  );
                })()}
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 1B: ISOLATED PRO TOOLS 2021 STUDIO DAW */}
      {activeTab === 'studio' && (
        <StudioDawWorkspace
          songTitle={preview.title || (activeSessionRecord.mode === 'saved' ? activeSessionRecord.sessionName : '')}
          bpmText={manualBpmDraft || preview.manualBpm || (detectedBpm ? String(detectedBpm) : '120')}
          musicalKey={manualKeyDraft || preview.manualKey || detectedKey || 'C'}
          lyricsSheets={sheets.map((s) => ({
            id: s.id,
            sheetNumber: s.sheetNumber,
            title: s.title,
            lyricsText: s.lyricsText,
          }))}
          mainInstrumentalUrl={audioUrl}
          mainInstrumentalFile={mainAudioFile}
          mainInstrumentalName={audioName}
          audioReferences={audioRefs.map((r) => ({
            id: r.id,
            name: r.name,
            url: r.url,
            file: r.file,
          }))}
          availablePlugins={[...osInstalledPlugins, ...browserLoadedPlugins]}
          sessionLoadToken={sessionLoadToken}
          initialDawSession={loadedDawSession}
          sessionBitDepth={activeSessionRecord.bitDepth}
          sessionSampleRate={activeSessionRecord.sampleRate}
          onDawStateChange={(snap) => {
            dawStateSnapshotRef.current = snap;
            setDawDirtyTick((v) => v + 1);
          }}
          onRequestSaveSession={() => void triggerGlobalSave()}
          onRequestSaveAsSession={() => setSaveModalMode('save_as')}
          onRequestOpenDashboard={(tab = 'recent') => {
            setRecentSessionsList(listRecentCloudSessions());
            setDashboardTab(tab);
            setDashboardOpen(true);
          }}
          sessionId={activeSessionRecord.sessionId}
          sessionVocab={buildActiveSessionVocab()}
          onSendTranscriptToLyrics={(text) => {
            insertTextAtActiveSheetCursor(text);
            setActiveTab('preview');
          }}
        />
      )}

      {/* TAB 1C: SESSION-ISOLATED CHATGPT/GROK-STYLE AI WORKSPACE */}
      {activeTab === 'ai' && (
        <AiWorkspace
          sessionSnapshot={buildActiveAiSessionSnapshot()}
          threads={aiWorkspaceThreads}
          activeThreadId={aiWorkspaceActiveThreadId}
          libraryItems={aiWorkspaceLibraryItems}
          bots={aiWorkspaceBots}
          projects={aiWorkspaceProjects}
          modelSettings={aiWorkspaceModelSettings}
          onUpdateThreads={(nextThreads, nextActiveId) => {
            setAiWorkspaceThreads(nextThreads);
            setAiWorkspaceActiveThreadId(nextActiveId);
          }}
          onAddLibraryItems={(newItems) => {
            setAiWorkspaceLibraryItems((prev) => [...newItems, ...prev]);
          }}
          onUpdateBots={(nextBots) => setAiWorkspaceBots(nextBots)}
          onUpdateProjects={(nextProjects) => setAiWorkspaceProjects(nextProjects)}
          onUpdateModelSettings={(nextSettings) => setAiWorkspaceModelSettings(nextSettings)}
          onResolveMentionMedia={async (mention: AiMentionRef) => {
            const blobToB64 = (blob: Blob) =>
              new Promise<string>((resolve) => {
                const rd = new FileReader();
                rd.onload = () => {
                  const res = String(rd.result || '');
                  resolve(res.includes(',') ? res.split(',')[1] : res);
                };
                rd.readAsDataURL(blob);
              });
            if (mention.type === 'Main Instrumental' && mainAudioFile) {
              if (mainAudioFile.size <= 18 * 1024 * 1024) {
                return {
                  name: mainAudioFile.name,
                  mimeType: mainAudioFile.type || 'audio/wav',
                  base64: await blobToB64(mainAudioFile),
                };
              }
            }
            if (mention.type === 'Audio Reference') {
              const refId = mention.key.replace(/^audio_ref:/, '');
              const found = audioRefs.find((r) => r.id === refId || r.name === mention.label);
              if (found?.file && found.file.size <= 18 * 1024 * 1024) {
                return {
                  name: found.name,
                  mimeType: found.file.type || 'audio/wav',
                  base64: await blobToB64(found.file),
                };
              }
            }
            if (mention.type === 'Image Reference') {
              const imgId = mention.key.replace(/^image_ref:/, '');
              const found = imageRefs.find((im) => im.id === imgId || im.name === mention.label);
              if (found?.file && found.file.size <= 12 * 1024 * 1024) {
                return {
                  name: found.name,
                  mimeType: found.file.type || found.mimeType || 'image/png',
                  base64: await blobToB64(found.file),
                };
              }
            }
            return null;
          }}
          onExecuteStudioActions={async (actions: AiStudioAction[]) => executeStudioActionsInApp(actions)}
          sessionAudioCandidates={[
            ...(mainAudioFile
              ? [{ id: 'main_instrumental', name: audioName || mainAudioFile.name, folder: 'Audio Files', sizeBytes: mainAudioFile.size }]
              : []),
            ...audioRefs
              .filter((r) => Boolean(r.file))
              .map((r) => ({ id: `audio_ref:${r.id}`, name: r.name, folder: 'Audio References', sizeBytes: r.file?.size || 0 })),
          ]}
          onLoadSessionAudio={async (candidateId: string) => {
            if (candidateId === 'main_instrumental' && mainAudioFile) {
              return { name: audioName || mainAudioFile.name, blob: mainAudioFile };
            }
            if (candidateId.startsWith('audio_ref:')) {
              const refId = candidateId.slice('audio_ref:'.length);
              const found = audioRefs.find((r) => r.id === refId);
              if (found?.file) {
                return { name: found.name, blob: found.file };
              }
            }
            return null;
          }}
          onUseLibraryImageAsReference={async (item, blob) => {
            const file = blob instanceof File
              ? blob
              : blob
              ? new File([blob], item.filename, { type: item.mimeType || 'image/png' })
              : undefined;
            const url = file ? trackMediaBlobUrl(URL.createObjectURL(file)) || URL.createObjectURL(file) : item.url || '';
            const nextImg: PreviewImageRef = {
              id: `img-${Date.now().toString(36)}`,
              name: item.filename,
              url,
              file,
              mimeType: item.mimeType || 'image/png',
              description: 'Added from session AI Library',
              userLockedDescription: false,
              dimensionsText: '',
              width: 0,
              height: 0,
              regionNotes: {},
              vibeSummary: '',
              crop: { zoom: 1, panX: 0, panY: 0 },
            };
            setImageRefs((prev) => [...prev, nextImg].slice(0, MAX_IMAGE_REFERENCES));
            showGlobalSaveToastMsg(`Added "${item.filename}" to Image References`);
          }}
        />
      )}

      {/* TAB 2: SETUP & DOWNLOADS */}
      {activeTab === 'setup' && (
        <main className="max-w-6xl w-full mx-auto px-6 py-8 space-y-6">
          <section className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="lg:col-span-2 bg-[#141417] border border-zinc-800 rounded-lg p-6 space-y-4">
              <div className="text-xs text-zinc-400">
                Milestone 1 · {bundleFiles.length} files ({totalBundleKb} KB) · Pinned llama.cpp b12628
              </div>
              <h1 className="text-xl font-bold text-zinc-50">
                Offline Windows Setup on D:\SongwriterAI
              </h1>
              <p className="text-sm text-zinc-300 leading-relaxed">
                Keep any already-downloaded <code className="text-zinc-100">Qwen3-4B-Q4_K_M.gguf</code> and{' '}
                <code className="text-zinc-100">cpython-3.12...x86_64-pc-windows-msvc-install_only.tar.gz</code> files in{' '}
                <code className="text-zinc-100">D:\SongwriterAI\downloads\</code>—no repeat download is needed.
              </p>
              <div className="flex flex-wrap gap-3">
                <a
                  href="/api/download-bundle"
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-zinc-950 bg-zinc-100 hover:bg-zinc-200 rounded"
                >
                  <Download className="w-4 h-4" />
                  <span>Download Updated Milestone 1 (.zip)</span>
                </a>
                <a
                  href="/api/export-source-review"
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-zinc-200 bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 rounded"
                >
                  <FileText className="w-4 h-4" />
                  <span>Export Plain-Text Source Review (.txt)</span>
                </a>
              </div>
            </div>

            <div className="bg-[#141417] border border-zinc-800 rounded-lg p-6 space-y-3 text-xs">
              <h2 className="text-sm font-semibold text-zinc-100">Storage &amp; C: Honesty</h2>
              <div className="flex justify-between py-1 border-b border-zinc-800">
                <span className="text-zinc-400">Downloads (3 files)</span>
                <span className="font-mono tabular-nums">~2.56 GB</span>
              </div>
              <div className="flex justify-between py-1 border-b border-zinc-800">
                <span className="text-zinc-400">Installed on D:</span>
                <span className="font-mono tabular-nums">~2.68 GB</span>
              </div>
              <div className="flex justify-between py-1 border-b border-zinc-800">
                <span className="text-zinc-400">Minimum free space checked</span>
                <span className="font-mono tabular-nums text-zinc-100">8.00 GB</span>
              </div>
              <p className="text-zinc-400 leading-relaxed">
                Windows OS pagefile, browser profile/media cache, USB MTP transfer buffers, and hardware drivers still
                touch <code className="text-zinc-200">C:</code>. All application-managed files, caches, and temp directories stay on{' '}
                <code className="text-zinc-200">D:\SongwriterAI</code>.
              </p>
            </div>
          </section>

          <section className="bg-[#141417] border border-zinc-800 rounded-lg p-6 space-y-4">
            <h2 className="text-sm font-semibold text-zinc-100">
              Pinned Official Phone-to-PC Downloads
            </h2>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-zinc-800 text-zinc-400">
                    <th className="py-2 pr-4">Component</th>
                    <th className="py-2 pr-4">Exact Filename / Pattern</th>
                    <th className="py-2 pr-4">Size</th>
                    <th className="py-2 pr-4">License</th>
                    <th className="py-2">Official Link</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800">
                  {DOWNLOAD_ITEMS.map((item) => (
                    <tr key={item.name}>
                      <td className="py-2.5 pr-4 font-medium text-zinc-100">
                        {item.name}
                        <div className="text-[11px] text-zinc-400 font-normal">{item.purpose}</div>
                      </td>
                      <td className="py-2.5 pr-4 font-mono text-zinc-300">{item.pattern}</td>
                      <td className="py-2.5 pr-4 font-mono tabular-nums text-zinc-300">{item.downloadSize}</td>
                      <td className="py-2.5 pr-4 text-zinc-300">{item.license}</td>
                      <td className="py-2.5">
                        <a
                          href={item.url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-zinc-200 hover:underline whitespace-nowrap"
                        >
                          <span>Open</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </main>
      )}

      {/* TAB 3: TESTS & DIAGNOSTICS */}
      {activeTab === 'tests' && (
        <main className="max-w-6xl w-full mx-auto px-6 py-8 space-y-6">
          <div className="bg-[#141417] border border-zinc-800 rounded-lg p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h1 className="text-lg font-bold text-zinc-100">Verification Ledger &amp; Diagnostic Report</h1>
                <p className="text-xs text-zinc-400">
                  Unrun Windows checks are marked NOT RUN or BLOCKED. Private lyrics and audio filenames are excluded.
                </p>
              </div>
              <button
                type="button"
                onClick={copyDiagnosticReport}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded bg-zinc-100 text-zinc-950 hover:bg-zinc-200 cursor-pointer"
              >
                {diagCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{diagCopied ? 'Copied Report' : 'Copy Diagnostic Report'}</span>
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-zinc-800 text-zinc-400">
                    <th className="py-2 pr-4">Test Tier</th>
                    <th className="py-2 pr-4">Coverage</th>
                    <th className="py-2 pr-4">Status</th>
                    <th className="py-2">Observed Evidence</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800">
                  {TEST_LEDGER.map((row) => (
                    <tr key={row.category}>
                      <td className="py-2.5 pr-4 font-semibold text-zinc-100 whitespace-nowrap">{row.category}</td>
                      <td className="py-2.5 pr-4 text-zinc-300 max-w-md">{row.scope}</td>
                      <td className="py-2.5 pr-4 font-mono font-semibold text-zinc-200 whitespace-nowrap">
                        {row.status}
                      </td>
                      <td className="py-2.5 text-zinc-300">{row.evidence}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="bg-[#141417] border border-zinc-800 rounded-lg p-6 space-y-2">
            <h2 className="text-sm font-semibold text-zinc-100">Redacted Cloud Diagnostic Preview</h2>
            <pre className="bg-[#0e0e10] border border-zinc-800 rounded p-4 font-mono text-xs text-zinc-300 whitespace-pre-wrap">
              {cloudDiagnosticReport}
            </pre>
          </div>
        </main>
      )}

      {/* TAB 4: SOURCE FILES */}
      {activeTab === 'files' && (
        <main className="max-w-6xl w-full mx-auto px-6 py-8 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <aside className="lg:col-span-4 bg-[#141417] border border-zinc-800 rounded-lg p-4 space-y-2">
            <div className="flex items-center justify-between pb-2 border-b border-zinc-800">
              <span className="text-xs font-semibold text-zinc-200">Bundle Files ({bundleFiles.length})</span>
              <a href="/api/export-source-review" className="text-xs text-zinc-300 hover:underline">
                Export All (.txt)
              </a>
            </div>
            <div className="space-y-1 max-h-[540px] overflow-y-auto">
              {bundleFiles.map((f) => (
                <button
                  key={f.path}
                  type="button"
                  onClick={() => setSelectedFile(f.path)}
                  className={`w-full text-left px-2.5 py-1.5 rounded text-xs flex items-center justify-between gap-2 cursor-pointer ${
                    selectedFile === f.path
                      ? 'bg-zinc-800 text-zinc-50 font-semibold'
                      : 'text-zinc-400 hover:bg-zinc-800/50 hover:text-zinc-200'
                  }`}
                >
                  <span className="inline-flex items-center gap-1.5 truncate">
                    <FileCode2 className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate font-mono">{f.path}</span>
                  </span>
                  <span className="font-mono tabular-nums text-[11px] text-zinc-500 shrink-0">
                    {(f.bytes / 1024).toFixed(1)}K
                  </span>
                </button>
              ))}
            </div>
          </aside>

          <section className="lg:col-span-8 bg-[#141417] border border-zinc-800 rounded-lg p-4 space-y-3">
            <div className="flex items-center justify-between gap-3 pb-2 border-b border-zinc-800">
              <span className="font-mono text-xs font-semibold text-zinc-200">{selectedFile}</span>
              <button
                type="button"
                onClick={copyFileContent}
                className="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-semibold rounded bg-zinc-800 border border-zinc-700 hover:border-zinc-500 cursor-pointer"
              >
                {copiedPath ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedPath ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
            <pre className="bg-[#0e0e10] border border-zinc-800 rounded p-4 text-xs font-mono text-zinc-200 overflow-x-auto max-h-[540px] leading-relaxed">
              {fileLoading ? 'Loading file...' : selectedContent}
            </pre>
          </section>
        </main>
      )}

      <input
        ref={mainAudioFileInputRef}
        type="file"
        accept="audio/*,.mp3,.wav,.m4a,.flac,.aac,.ogg,.oga,.opus,.aiff,.aif,.wma,.alac,.webm"
        className="sr-only"
        aria-hidden="true"
        tabIndex={-1}
        onChange={handleAudioPick}
      />
      <span ref={refAudioPickerWrapRef} className="sr-only" aria-hidden="true">
        <input type="file" accept="audio/*" multiple className="hidden" onChange={handleReferencePick} />
      </span>

      <GlobalSpellChecker
        ref={spellCheckerRef}
        spellEnabled={spellCheckEnabled}
        onToggleSpellEnabled={handleToggleSpellCheck}
        ignoredWords={ignoredSpellingWords}
        onIgnoreWord={(normalizedWord) => {
          const clean = normalizeDictionaryKey(normalizedWord);
          if (!clean) return;
          setIgnoredSpellingWords((prev) => {
            if (prev.includes(clean)) return prev;
            const next = [...prev, clean];
            saveSessionIgnoredWordsToSessionStorage(next);
            latestLyricsRef.current = { ...latestLyricsRef.current, ignoredSpellingWords: next };
            void flushCloudRecoveryDraft();
            return next;
          });
        }}
        onAddDictionaryWord={() => {
          spellCheckerRef.current?.refreshUnderlines();
        }}
        onBeforeMutateElement={(el) => {
          if (el.dataset.lyricsSheetId) {
            pushSheetsHistory();
          }
        }}
        onCloseExternalMenus={() => setContextMenu(null)}
      />

      <StartupDashboardModal
        open={dashboardOpen}
        initialTab={dashboardTab}
        recentSessions={recentSessionsList}
        activeRecord={activeSessionRecord}
        errorMessage={dashboardError}
        onDismissToBlank={() => {
          setDashboardError(null);
          setDashboardOpen(false);
        }}
        onCreateSession={async ({ sessionName, saveRoot, bitDepth, sampleRate }) => {
          setDashboardError(null);
          const created = await createFolderCloudSession({ sessionName, saveRoot, bitDepth, sampleRate });
          setLastSaveRootPref(created.saveRoot);
          await applySessionRecordToApp(created, false);
          setDashboardOpen(false);
          showGlobalSaveToastMsg(`Created "${created.sessionName}" (${created.folderPath})`);
        }}
        onOpenRecent={async (sid) => {
          setDashboardError(null);
          const opened = await openCloudSessionById(sid);
          await applySessionRecordToApp(opened, true);
          setDashboardOpen(false);
          showGlobalSaveToastMsg(`Opened "${opened.sessionName}"`);
        }}
        onRemoveRecent={(sid) => {
          setRecentSessionsList(removeRecentCloudSessionEntry(sid));
        }}
        onRefreshRecent={() => {
          setRecentSessionsList(listRecentCloudSessions());
        }}
        onImportAisongFile={async (file) => {
          const text = await file.text();
          const imported = await importAisongManifestText(text);
          await applySessionRecordToApp(imported, false);
          setDashboardOpen(false);
          showGlobalSaveToastMsg(`Imported "${imported.sessionName}"`);
        }}
        onOpenBlankSession={() => {
          const blank = createBlankCloudSession();
          void applySessionRecordToApp(blank, false);
          setDashboardError(null);
          setDashboardOpen(false);
        }}
      />

      <SaveSessionModal
        open={saveModalMode !== null}
        mode={saveModalMode || 'save_blank'}
        defaultTitle={titleDraft || preview.title || activeSessionRecord.sessionName}
        defaultSaveRoot={lastSaveRootPref}
        defaultBitDepth={activeSessionRecord.bitDepth}
        defaultSampleRate={activeSessionRecord.sampleRate}
        onClose={() => setSaveModalMode(null)}
        onConfirmSave={async ({ sessionName, saveRoot, bitDepth, sampleRate }) => {
          const migrated = await migrateOrSaveAsCloudSession({
            sourceRecord: activeSessionRecordRef.current,
            targetName: sessionName,
            targetSaveRoot: saveRoot,
            bitDepth,
            sampleRate,
            asCopy: saveModalMode === 'save_as',
            payload: buildCurrentSessionPayload(),
          });
          setLastSaveRootPref(migrated.saveRoot);
          setActiveSessionRecord(migrated);
          activeSessionRecordRef.current = migrated;
          sessionIdRef.current = migrated.sessionId;
          setTitleDraft(migrated.manifest.songSetup.title || migrated.sessionName);
          setPreview((prev) => ({
            ...prev,
            title: migrated.manifest.songSetup.title || migrated.sessionName,
          }));
          setRecentSessionsList(listRecentCloudSessions());
          setSaveModalMode(null);
          showGlobalSaveToastMsg(`Saved "${migrated.sessionName}" -> ${migrated.folderPath}`);
        }}
      />

      <LiveVoiceCallOverlay
        open={lyricsVoiceOpen}
        onClose={() => {
          setLyricsVoiceOpen(false);
          void lyricsSpeechQueueRef.current.stop();
        }}
        voiceSettings={lyricsVoiceSettings}
        selectedAudioInput={selectedLyricsAudioInput}
        selectedInputChannel={lyricsSelectedChannel}
        sessionVocabPrompt={buildActiveSessionVocab()}
        sessionId={activeSessionRecord.sessionId}
        contextLabel="Lyrics Co-Writer · Voice Call"
        speechQueue={lyricsSpeechQueueRef.current}
        onSubmitVoiceTurn={runLyricsVoiceTurn}
        onOpenVoiceSettings={() => {
          setLyricsVoiceOpen(false);
          setActiveTab('ai');
        }}
      />

      <VirtualFolderInspectorModal
        open={folderInspectorOpen}
        record={activeSessionRecord}
        onClose={() => setFolderInspectorOpen(false)}
        onDeleteAiDataTest={async () => {
          if (activeSessionRecord.mode !== 'saved') return;
          const updated = await deleteAiDataInCloudSession(activeSessionRecord.sessionId);
          setActiveSessionRecord(updated);
          setAiWorkspaceThreads([]);
          setAiWorkspaceActiveThreadId(null);
          setAiWorkspaceLibraryItems((prev) => prev.filter((item) => item.subfolder === 'Images'));
          setAiWorkspaceBots([]);
          setAiWorkspaceProjects([]);
          setAiWorkspaceModelSettings({ ...DEFAULT_AI_SESSION_MODEL_SETTINGS });
          showGlobalSaveToastMsg('Deleted AI Data/ in virtual folder. Song Setup, Lyrics, and DAW preserved.');
        }}
        onDownloadAisong={() => {
          const json = JSON.stringify(activeSessionRecord.manifest, null, 2);
          void saveBlobToDevice(
            new Blob([json], { type: 'application/json' }),
            activeSessionRecord.manifest.manifestFilename,
            'application/json'
          );
        }}
      />

      <SessionPrefsModal
        open={prefsModalOpen}
        defaultSaveRoot={lastSaveRootPref}
        autoSaveEnabled={autoSaveEnabled}
        onClose={() => setPrefsModalOpen(false)}
        onSavePrefs={({ lastSaveRoot, autoSaveEnabled: nextAuto }) => {
          const saved = updateSessionPreferences({ lastSaveRoot, autoSaveEnabled: nextAuto });
          setLastSaveRootPref(saved.lastSaveRoot);
          setAutoSaveEnabled(saved.autoSaveEnabled);
          showGlobalSaveToastMsg(`Preferences saved (Root: ${saved.lastSaveRoot})`);
        }}
      />

      <ShortcutsHelpModal open={shortcutsModalOpen} onClose={() => setShortcutsModalOpen(false)} />

      {globalContextMenu && (
        <div
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
          role="menu"
          aria-label="Clipboard context menu"
          style={{
            left: typeof window !== 'undefined' ? Math.max(8, Math.min(globalContextMenu.x, window.innerWidth - 180)) : globalContextMenu.x,
            top: typeof window !== 'undefined' ? Math.max(8, Math.min(globalContextMenu.y, window.innerHeight - 170)) : globalContextMenu.y,
          }}
          className="fixed z-[10060] min-w-[168px] bg-[#19191d] border border-zinc-700 rounded-lg p-1 shadow-2xl flex flex-col gap-0.5"
        >
          {globalContextMenu.isEditable && (
            <button
              type="button"
              disabled={!globalContextMenu.hasSelection}
              onClick={async () => {
                const ctx = globalContextMenu;
                setGlobalContextMenu(null);
                if (!ctx.hasSelection) return;
                setInternalClipboard(ctx.selectedText);
                await writeUniversalClipboard(
                  ctx.selectedText,
                  ctx.targetEl instanceof HTMLInputElement || ctx.targetEl instanceof HTMLTextAreaElement
                    ? ctx.targetEl
                    : null
                );
                const el = ctx.targetEl;
                if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
                  const nextVal = el.value.slice(0, ctx.selStart) + el.value.slice(ctx.selEnd);
                  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
                  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, nextVal);
                  el.dispatchEvent(new Event('input', { bubbles: true }));
                  requestAnimationFrame(() => {
                    el.focus();
                    el.setSelectionRange(ctx.selStart, ctx.selStart);
                  });
                } else if (el?.isContentEditable) {
                  el.focus();
                  try {
                    document.execCommand('delete');
                  } catch {}
                }
              }}
              className="text-left px-2.5 py-1.5 rounded text-xs text-zinc-200 hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
            >
              Cut
            </button>
          )}
          <button
            type="button"
            disabled={!globalContextMenu.hasSelection}
            onClick={async () => {
              const ctx = globalContextMenu;
              setGlobalContextMenu(null);
              if (!ctx.hasSelection) return;
              setInternalClipboard(ctx.selectedText);
              await writeUniversalClipboard(
                ctx.selectedText,
                ctx.targetEl instanceof HTMLInputElement || ctx.targetEl instanceof HTMLTextAreaElement
                  ? ctx.targetEl
                  : null
              );
            }}
            className="text-left px-2.5 py-1.5 rounded text-xs text-zinc-200 hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
          >
            Copy
          </button>
          {globalContextMenu.isEditable && (
            <button
              type="button"
              onClick={async () => {
                const ctx = globalContextMenu;
                setGlobalContextMenu(null);
                const el = ctx.targetEl;
                const applyToTarget = (txt: string) => {
                  if (!txt || !el) return;
                  setInternalClipboard(txt);
                  recordTrackedClipboardText(txt);
                  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
                    replaceControlledInputText(el, ctx.selStart, ctx.selEnd, txt);
                  } else if (el.isContentEditable) {
                    el.focus();
                    try {
                      document.execCommand('insertText', false, txt);
                    } catch {}
                  }
                };
                const clipRes = await readUniversalClipboard(internalClipboard);
                if ((clipRes.source === 'desktop' || clipRes.source === 'browser') && clipRes.text) {
                  applyToTarget(clipRes.text);
                  return;
                }
                if (clipRes.source === 'blocked') {
                  setQuickPasteModal({
                    label: 'Paste from PC / Samsung DeX / Another App',
                    onApply: applyToTarget,
                  });
                  return;
                }
                if (clipRes.text) {
                  applyToTarget(clipRes.text);
                  return;
                }
                el?.focus();
              }}
              className="text-left px-2.5 py-1.5 rounded text-xs text-zinc-200 hover:bg-zinc-800 cursor-pointer"
            >
              Paste
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              const ctx = globalContextMenu;
              setGlobalContextMenu(null);
              const el = ctx.targetEl;
              if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
                requestAnimationFrame(() => {
                  el.focus();
                  try {
                    el.setSelectionRange(0, el.value.length);
                  } catch {}
                });
              } else if (el && typeof window !== 'undefined') {
                const range = document.createRange();
                range.selectNodeContents(el);
                const sel = window.getSelection();
                sel?.removeAllRanges();
                sel?.addRange(range);
              }
            }}
            className="text-left px-2.5 py-1.5 rounded text-xs text-zinc-200 hover:bg-zinc-800 cursor-pointer"
          >
            Select all
          </button>
        </div>
      )}

      {quickPasteModal && (
        <div
          className="fixed inset-0 z-[10070] bg-black/65 flex items-center justify-center p-4"
          onMouseDown={() => setQuickPasteModal(null)}
        >
          <div
            className="w-full max-w-md bg-[#19191d] border border-zinc-700 rounded-xl p-4 shadow-2xl space-y-2.5"
            onMouseDown={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label={quickPasteModal.label}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-semibold text-zinc-100">{quickPasteModal.label}</div>
              <button
                type="button"
                onClick={() => setQuickPasteModal(null)}
                className="text-xs text-zinc-400 hover:text-zinc-100 cursor-pointer"
              >
                Close
              </button>
            </div>
            <p className="text-[11px] text-zinc-400 leading-snug">
              Browser clipboard read is restricted inside this preview frame. Press <strong className="text-zinc-200">Ctrl+V</strong> or use your device&apos;s native <strong className="text-zinc-200">Paste</strong> menu below to insert the exact latest text copied from Notepad Free, Samsung DeX, or any PC app.
            </p>
            <textarea
              autoFocus
              rows={3}
              placeholder="Press Ctrl+V or right-click -> Paste here..."
              onPaste={(e) => {
                const txt = e.clipboardData?.getData('text/plain') || '';
                if (txt) {
                  e.preventDefault();
                  const cb = quickPasteModal.onApply;
                  setQuickPasteModal(null);
                  cb(txt);
                }
              }}
              onChange={(e) => {
                const v = e.target.value;
                if (v) {
                  const cb = quickPasteModal.onApply;
                  setQuickPasteModal(null);
                  cb(v);
                }
              }}
              className="w-full rounded-lg border border-zinc-600 bg-[#101013] px-3 py-2 text-xs text-zinc-100 placeholder-zinc-500 focus:outline-none focus:border-sky-500"
            />
          </div>
        </div>
      )}

      <ProToolsCompanionPanel
        sessionId={activeSessionRecord.sessionId}
        sessionName={
          activeSessionRecord.mode === 'saved'
            ? activeSessionRecord.sessionName
            : preview.title || 'Untitled'
        }
        companionState={proToolsCompanion}
        onUpdateCompanionState={(next) => setProToolsCompanion(next)}
        threads={aiWorkspaceThreads}
        activeThreadId={aiWorkspaceActiveThreadId}
        onUpdateThreads={(nextThreads, nextActiveId) => {
          setAiWorkspaceThreads(nextThreads);
          setAiWorkspaceActiveThreadId(nextActiveId);
        }}
        bots={aiWorkspaceBots}
        onUpdateBots={(nextBots) => setAiWorkspaceBots(nextBots)}
        voiceSettings={lyricsVoiceSettings}
        voiceState={voiceStateSnapshot}
        onUpdateVoiceSettings={async (patch) => {
          const merged = normalizeAiVoiceBehaviorSettings({ ...lyricsVoiceSettings, ...patch });
          setLyricsVoiceSettings(merged);
          try {
            window.localStorage.setItem('songwriter_ai_voice_settings', JSON.stringify(merged));
          } catch {}
          try {
            const resp = await fetch('/api/voice/settings', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ ...patch, sessionId: activeSessionRecord.sessionId }),
            });
            const data = await resp.json().catch(() => null);
            if (data) setVoiceStateSnapshot(data);
          } catch {}
        }}
        onRefreshVoiceState={async () => {
          try {
            const resp = await fetch(
              `/api/voice/state?sessionId=${encodeURIComponent(activeSessionRecord.sessionId)}`
            );
            const data = await resp.json().catch(() => null);
            if (data) {
              setVoiceStateSnapshot(data);
              if (data.settings) setLyricsVoiceSettings(normalizeAiVoiceBehaviorSettings(data.settings));
            }
          } catch {}
        }}
        modelSettings={aiWorkspaceModelSettings}
        sessionSnapshot={buildActiveAiSessionSnapshot()}
        sessionSnapshotText={buildAiSessionSnapshotText(buildActiveAiSessionSnapshot())}
        onNavigateTab={(t) => setActiveTab(t)}
        isInLyricsView={activeTab === 'preview'}
      />

      <GlobalSaveToastBanner message={globalSaveToast} />
      <StudioTooltipLayer />
    </div>
  );
}
