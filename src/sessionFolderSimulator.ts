export const AISONG_SCHEMA_VERSION = 3 as const;

export const SESSION_SUBFOLDERS = [
  'Audio Files',
  'Main Instrumental',
  'Audio References',
  'Images',
  'Image References',
  'Text',
  'BPM & Key',
  'AI Data',
  'Session Backups',
] as const;

export type SessionSubfolder = (typeof SESSION_SUBFOLDERS)[number];

export type CloudSessionMode = 'blank' | 'saved';

export interface VirtualFileEntry {
  relativePath: string;
  subfolder: SessionSubfolder | '';
  name: string;
  mimeType: string;
  sizeBytes: number;
  updatedAt: string;
  textContent?: string;
  blobKey?: string;
}

export interface SessionBackupEntry {
  id: string;
  filename: string;
  relativePath: string;
  createdAt: string;
  manifestJson: string;
}

export interface CloudSongSetupPayload {
  title: string;
  subject: string;
  perspective: string;
  emotionalDirection: string;
  emotionalIntensity: 'Low' | 'Medium' | 'High';
  syllableTarget: number;
  acceptedReferences: string;
  manualBpm: string;
  manualKey: string;
  detectedBpm: number | null;
  detectedKey: string;
  bpmSource: 'auto' | 'manual' | null;
  keySource: 'auto' | 'manual' | null;
}

export interface CloudSheetManifestItem {
  id: string;
  sheetNumber: number;
  title: string | null;
  lyricsText: string;
  lockedLines: string[];
  width: number | null;
  minimized?: boolean;
  minimizedAt?: number | null;
  lastSelection?: { selStart: number; selEnd: number };
  relativeTextPath: string;
}

export interface CloudMainInstrumentalManifest {
  name: string;
  relativePath: string | null;
  mimeType: string;
  sizeBytes: number;
  notes: string;
  vibe: string;
  userLockedVibe: boolean;
  detectedLyrics: string;
  gridOriginSec: number;
  bpmGridActive: boolean;
  bpmGridDivision: string;
  markers: Array<Record<string, unknown>>;
  metadata: Record<string, unknown> | null;
}

export interface CloudAudioRefManifestItem {
  id: string;
  name: string;
  relativePath: string | null;
  mimeType: string;
  sizeBytes: number;
  vibeSummary: string;
  userLockedVibe?: boolean;
  userClearedVibe?: boolean;
  estimatedBpm?: number | null;
  estimatedKey?: string;
  lyricsText?: string;
  detectedLyrics?: string;
}

export interface CloudImageRefManifestItem {
  id: string;
  name: string;
  relativePath: string | null;
  mimeType: string;
  sizeBytes: number;
  description: string;
  dimensionsText: string;
  width: number;
  height: number;
  regionNotes: Record<string, string> | Array<Record<string, unknown>>;
  vibeSummary: string;
  userLockedDescription?: boolean;
  crop: { zoom: number; panX: number; panY: number };
}

export interface CloudAiDataPayload {
  activeMode: string;
  defaultAiButtons: Array<Record<string, unknown>>;
  customButtons: Array<Record<string, unknown>>;
  lyricists: Array<Record<string, unknown>>;
  activeLyricistIds: string[];
  savedLibraryRefs?: Array<Record<string, unknown>>;
  aiNotes?: string[];
  aiThreads?: Array<Record<string, unknown>>;
  activeAiThreadId?: string | null;
  aiLibraryItems?: Array<Record<string, unknown>>;
  aiBots?: Array<Record<string, unknown>>;
  aiProjects?: Array<Record<string, unknown>>;
  aiModelSettings?: Record<string, unknown> | null;
  proToolsCompanion?: Record<string, unknown> | null;
}

export interface CloudAisongManifest {
  schema_version: 3;
  app: 'AI Songwriter Studio';
  sessionId: string;
  sessionName: string;
  saveRoot: string;
  folderPath: string;
  manifestFilename: string;
  bitDepth: 16 | 24 | 32;
  sampleRate: 44100 | 48000 | 88200 | 96000 | 192000;
  createdAt: string;
  updatedAt: string;
  songSetup: CloudSongSetupPayload;
  lyrics: {
    sheets: CloudSheetManifestItem[];
    activeSheetId: string;
    sharedSheetHeight: number | null;
    fullscreenSheetWidths: Record<string, number>;
    fullscreenSheetHeight: number | null;
    ignoredSpellingWords: string[];
    syncedTextFiles: Record<string, string>;
  };
  mainInstrumental: CloudMainInstrumentalManifest;
  audioReferences: CloudAudioRefManifestItem[];
  imageReferences: CloudImageRefManifestItem[];
  bpmAndKey: {
    bpm: number | null;
    key: string;
    bpmSource: 'auto' | 'manual' | null;
    keySource: 'auto' | 'manual' | null;
    relativeJsonPath: 'BPM & Key/bpm_key.json';
    relativeTxtPath: 'BPM & Key/bpm_key.txt';
  };
  aiDataRef: 'AI Data/ai_data.json';
  dawSession: Record<string, unknown> | null;
  subfolders: Record<SessionSubfolder, VirtualFileEntry[]>;
}

export interface CloudSessionRecord {
  sessionId: string;
  mode: CloudSessionMode;
  sessionName: string;
  saveRoot: string;
  folderPath: string;
  bitDepth: 16 | 24 | 32;
  sampleRate: 44100 | 48000 | 88200 | 96000 | 192000;
  createdAt: string;
  updatedAt: string;
  manifest: CloudAisongManifest;
  aiData: CloudAiDataPayload;
  aiDataDeleted?: boolean;
  backups: SessionBackupEntry[];
}

export interface RecentSessionEntry {
  sessionId: string;
  sessionName: string;
  folderPath: string;
  saveRoot: string;
  bitDepth: 16 | 24 | 32;
  sampleRate: 44100 | 48000 | 88200 | 96000 | 192000;
  createdAt: string;
  updatedAt: string;
  driveLetter: string;
  status: 'Ready' | string;
}

export interface CloudDriveStatus {
  driveLetter: string;
  connected: boolean;
  label: string;
}

export interface SessionSavePayload {
  songSetup: CloudSongSetupPayload;
  sheets: Array<{
    id: string;
    sheetNumber: number;
    title: string | null;
    lyricsText: string;
    lockedLines: string[];
    width: number | null;
    minimized?: boolean;
    minimizedAt?: number | null;
    lastSelection?: { selStart: number; selEnd: number };
  }>;
  activeSheetId: string;
  sharedSheetHeight: number | null;
  fullscreenSheetWidths: Record<string, number>;
  fullscreenSheetHeight: number | null;
  ignoredSpellingWords: string[];
  mainInstrumental: {
    name: string;
    blob: Blob | File | null;
    mimeType: string;
    notes: string;
    vibe: string;
    userLockedVibe: boolean;
    detectedLyrics: string;
    gridOriginSec: number;
    bpmGridActive: boolean;
    bpmGridDivision: string;
    markers: Array<Record<string, unknown>>;
    metadata: Record<string, unknown> | null;
  };
  audioReferences: Array<{
    id: string;
    name: string;
    blob: Blob | File | null;
    mimeType: string;
    vibeSummary: string;
    userLockedVibe?: boolean;
    userClearedVibe?: boolean;
    estimatedBpm?: number | null;
    estimatedKey?: string;
    lyricsText?: string;
    detectedLyrics?: string;
  }>;
  imageReferences: Array<{
    id: string;
    name: string;
    blob: Blob | File | null;
    mimeType: string;
    description: string;
    dimensionsText: string;
    width: number;
    height: number;
    regionNotes: Record<string, string> | Array<Record<string, unknown>>;
    vibeSummary: string;
    userLockedDescription?: boolean;
    crop: { zoom: number; panX: number; panY: number };
  }>;
  aiData: CloudAiDataPayload;
  dawSession: Record<string, unknown> | null;
}

const REGISTRY_STORAGE_KEY = 'songwriter_cloud_session_registry_v3';
const IDB_NAME = 'ai_songwriter_session_folders_v3';
const IDB_STORE_RECORDS = 'records';
const IDB_STORE_BLOBS = 'blobs';
const MAX_BACKUPS = 10;

interface RegistryState {
  lastSaveRoot: string;
  autoSaveEnabled: boolean;
  recent: RecentSessionEntry[];
  disconnectedDrives: string[];
}

const memoryRecords = new Map<string, CloudSessionRecord>();
const memoryBlobs = new Map<string, Blob>();
let memoryRegistry: RegistryState | null = null;

function hasStorage(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
  } catch {
    return false;
  }
}

function hasIndexedDb(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.indexedDB !== 'undefined';
  } catch {
    return false;
  }
}

export function sanitizeFolderName(name: string, fallback = 'Untitled Session'): string {
  const cleaned = String(name || '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.+$/, '');
  return cleaned || fallback;
}

export function extractDriveLetter(folderPath: string): string {
  const m = String(folderPath || '').trim().match(/^([A-Za-z]):/);
  return m ? `${m[1].toUpperCase()}:` : '';
}

export function normalizeSaveRoot(root: string): string {
  const raw = String(root || '').trim().replace(/\//g, '\\');
  if (!raw) return 'E:\\';
  if (/^[A-Za-z]:$/.test(raw)) return `${raw.toUpperCase()}\\`;
  if (/^[A-Za-z]:\\$/.test(raw)) return `${raw[0].toUpperCase()}:\\`;
  const normalized = raw.replace(/\\+$/, '');
  return normalized.match(/^[A-Za-z]:/) ? normalized[0].toUpperCase() + normalized.slice(1) : normalized;
}

export function joinSessionFolderPath(saveRoot: string, sessionName: string): string {
  const root = normalizeSaveRoot(saveRoot);
  const safeName = sanitizeFolderName(sessionName);
  if (root.endsWith('\\')) return `${root}${safeName}`;
  return `${root}\\${safeName}`;
}

export function createEmptySubfoldersMap(): Record<SessionSubfolder, VirtualFileEntry[]> {
  const out = {} as Record<SessionSubfolder, VirtualFileEntry[]>;
  for (const sf of SESSION_SUBFOLDERS) {
    out[sf] = [];
  }
  return out;
}

function loadRegistry(): RegistryState {
  if (memoryRegistry) {
    return {
      ...memoryRegistry,
      recent: [...memoryRegistry.recent],
      disconnectedDrives: [...memoryRegistry.disconnectedDrives],
    };
  }
  if (hasStorage()) {
    try {
      const raw = window.localStorage.getItem(REGISTRY_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          const state: RegistryState = {
            lastSaveRoot: normalizeSaveRoot(String(parsed.lastSaveRoot || 'E:\\')),
            autoSaveEnabled: parsed.autoSaveEnabled !== false,
            recent: Array.isArray(parsed.recent) ? parsed.recent : [],
            disconnectedDrives: Array.isArray(parsed.disconnectedDrives)
              ? parsed.disconnectedDrives.map((d: unknown) => String(d || '').toUpperCase()).filter(Boolean)
              : [],
          };
          memoryRegistry = state;
          return state;
        }
      }
    } catch {}
  }
  memoryRegistry = {
    lastSaveRoot: 'E:\\',
    autoSaveEnabled: true,
    recent: [],
    disconnectedDrives: [],
  };
  return memoryRegistry;
}

function saveRegistry(state: RegistryState): void {
  memoryRegistry = {
    lastSaveRoot: normalizeSaveRoot(state.lastSaveRoot || 'E:\\'),
    autoSaveEnabled: Boolean(state.autoSaveEnabled),
    recent: [...state.recent],
    disconnectedDrives: Array.from(new Set(state.disconnectedDrives.map((d) => d.toUpperCase()))),
  };
  if (hasStorage()) {
    try {
      window.localStorage.setItem(REGISTRY_STORAGE_KEY, JSON.stringify(memoryRegistry));
    } catch {}
  }
}

export function resetCloudSessionEngineMemoryForTests(): void {
  memoryRecords.clear();
  memoryBlobs.clear();
  memoryRegistry = {
    lastSaveRoot: 'E:\\',
    autoSaveEnabled: true,
    recent: [],
    disconnectedDrives: [],
  };
  if (hasStorage()) {
    try {
      window.localStorage.removeItem(REGISTRY_STORAGE_KEY);
    } catch {}
  }
}

function openSessionDb(): Promise<IDBDatabase | null> {
  if (!hasIndexedDb()) return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE_RECORDS)) {
          db.createObjectStore(IDB_STORE_RECORDS, { keyPath: 'sessionId' });
        }
        if (!db.objectStoreNames.contains(IDB_STORE_BLOBS)) {
          db.createObjectStore(IDB_STORE_BLOBS);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function persistRecord(record: CloudSessionRecord): Promise<void> {
  const clone = structuredCloneSafe(record);
  memoryRecords.set(clone.sessionId, clone);
  const db = await openSessionDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE_RECORDS, 'readwrite');
      tx.objectStore(IDB_STORE_RECORDS).put(clone);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

async function readRecord(sessionId: string): Promise<CloudSessionRecord | null> {
  const cached = memoryRecords.get(sessionId);
  if (cached) return structuredCloneSafe(cached);
  const db = await openSessionDb();
  if (!db) return null;
  return new Promise<CloudSessionRecord | null>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE_RECORDS, 'readonly');
      const req = tx.objectStore(IDB_STORE_RECORDS).get(sessionId);
      req.onsuccess = () => {
        const val = (req.result as CloudSessionRecord) || null;
        if (val) memoryRecords.set(sessionId, structuredCloneSafe(val));
        db.close();
        resolve(val);
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

async function persistBlob(sessionId: string, relPath: string, blob: Blob): Promise<string> {
  const key = `${sessionId}::${relPath}`;
  memoryBlobs.set(key, blob);
  const db = await openSessionDb();
  if (!db) return key;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE_BLOBS, 'readwrite');
      tx.objectStore(IDB_STORE_BLOBS).put(blob, key);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
  return key;
}

export async function readCloudSessionBlob(sessionId: string, relPath: string): Promise<Blob | null> {
  const key = `${sessionId}::${relPath}`;
  const mem = memoryBlobs.get(key);
  if (mem) return mem;
  const db = await openSessionDb();
  if (!db) return null;
  return new Promise<Blob | null>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE_BLOBS, 'readonly');
      const req = tx.objectStore(IDB_STORE_BLOBS).get(key);
      req.onsuccess = () => {
        const val = (req.result as Blob) || null;
        if (val) memoryBlobs.set(key, val);
        db.close();
        resolve(val);
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

export async function persistCloudSessionBlob(sessionId: string, relPath: string, blob: Blob): Promise<string> {
  return persistBlob(sessionId, relPath, blob);
}

function structuredCloneSafe<T>(val: T): T {
  return JSON.parse(JSON.stringify(val));
}

export function getSessionPreferences(): { lastSaveRoot: string; autoSaveEnabled: boolean } {
  const reg = loadRegistry();
  return {
    lastSaveRoot: reg.lastSaveRoot || 'E:\\',
    autoSaveEnabled: reg.autoSaveEnabled !== false,
  };
}

export function updateSessionPreferences(patch: Partial<{ lastSaveRoot: string; autoSaveEnabled: boolean }>): {
  lastSaveRoot: string;
  autoSaveEnabled: boolean;
} {
  const reg = loadRegistry();
  const next: RegistryState = {
    ...reg,
    lastSaveRoot: patch.lastSaveRoot !== undefined ? normalizeSaveRoot(patch.lastSaveRoot) : reg.lastSaveRoot,
    autoSaveEnabled: patch.autoSaveEnabled !== undefined ? Boolean(patch.autoSaveEnabled) : reg.autoSaveEnabled,
  };
  saveRegistry(next);
  return { lastSaveRoot: next.lastSaveRoot, autoSaveEnabled: next.autoSaveEnabled };
}

export function setSimulatedDriveConnected(driveLetter: string, connected: boolean): void {
  const clean = extractDriveLetter(driveLetter) || `${driveLetter.replace(/[^A-Za-z]/g, '').toUpperCase().slice(0, 1)}:`;
  if (!clean || clean === ':') return;
  const reg = loadRegistry();
  const set = new Set(reg.disconnectedDrives.map((d) => d.toUpperCase()));
  if (connected) {
    set.delete(clean);
  } else {
    set.add(clean);
  }
  saveRegistry({ ...reg, disconnectedDrives: Array.from(set) });
}

export function getDisconnectedSimulatedDrives(): string[] {
  return [...loadRegistry().disconnectedDrives];
}

export function checkCloudDriveStatus(folderPath: string): CloudDriveStatus {
  const driveLetter = extractDriveLetter(folderPath);
  if (!driveLetter) {
    return { driveLetter: '', connected: true, label: 'Ready' };
  }
  const reg = loadRegistry();
  const disconnected = reg.disconnectedDrives.map((d) => d.toUpperCase()).includes(driveLetter.toUpperCase());
  return disconnected
    ? { driveLetter, connected: false, label: `Drive not connected (${driveLetter})` }
    : { driveLetter, connected: true, label: 'Ready' };
}

export function listRecentCloudSessions(): RecentSessionEntry[] {
  const reg = loadRegistry();
  return reg.recent.map((entry) => {
    const st = checkCloudDriveStatus(entry.folderPath);
    return {
      ...entry,
      driveLetter: st.driveLetter,
      status: st.label,
    };
  });
}

export function removeRecentCloudSessionEntry(sessionId: string): RecentSessionEntry[] {
  const reg = loadRegistry();
  const next = reg.recent.filter((r) => r.sessionId !== sessionId);
  saveRegistry({ ...reg, recent: next });
  return listRecentCloudSessions();
}

function upsertRecentEntry(record: CloudSessionRecord): void {
  if (record.mode !== 'saved') return;
  const reg = loadRegistry();
  const st = checkCloudDriveStatus(record.folderPath);
  const entry: RecentSessionEntry = {
    sessionId: record.sessionId,
    sessionName: record.sessionName,
    folderPath: record.folderPath,
    saveRoot: record.saveRoot,
    bitDepth: record.bitDepth,
    sampleRate: record.sampleRate,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    driveLetter: st.driveLetter,
    status: st.label,
  };
  const filtered = reg.recent.filter((r) => r.sessionId !== record.sessionId && r.folderPath !== record.folderPath);
  saveRegistry({
    ...reg,
    lastSaveRoot: record.saveRoot,
    recent: [entry, ...filtered].slice(0, 50),
  });
}

export function isRelativeSessionPath(relPath: string | null | undefined): boolean {
  if (!relPath) return true;
  const s = String(relPath);
  if (s.startsWith('/') || s.startsWith('\\')) return false;
  if (/^[A-Za-z]:/.test(s)) return false;
  if (/^(blob:|https?:|file:|data:)/i.test(s)) return false;
  if (s.includes('..')) return false;
  return true;
}

export function sanitizeMediaFilename(filename: string, fallback: string): string {
  const base = String(filename || '').split(/[/\\]/).pop() || fallback;
  const cleaned = base.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
  return cleaned || fallback;
}

function emptyAiData(): CloudAiDataPayload {
  return {
    activeMode: 'generate_verse',
    defaultAiButtons: [],
    customButtons: [],
    lyricists: [],
    activeLyricistIds: [],
    savedLibraryRefs: [],
    aiNotes: [],
    aiThreads: [],
    activeAiThreadId: null,
    aiLibraryItems: [],
    aiBots: [],
    aiProjects: [],
    aiModelSettings: null,
    proToolsCompanion: null,
  };
}

function emptyPayload(): SessionSavePayload {
  return {
    songSetup: {
      title: '',
      subject: '',
      perspective: 'First person (I)',
      emotionalDirection: '',
      emotionalIntensity: 'Medium',
      syllableTarget: 8,
      acceptedReferences: '',
      manualBpm: '',
      manualKey: '',
      detectedBpm: null,
      detectedKey: '',
      bpmSource: null,
      keySource: null,
    },
    sheets: [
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
    ],
    activeSheetId: 'sheet-1',
    sharedSheetHeight: null,
    fullscreenSheetWidths: {},
    fullscreenSheetHeight: null,
    ignoredSpellingWords: [],
    mainInstrumental: {
      name: 'No instrumental loaded',
      blob: null,
      mimeType: '',
      notes: '',
      vibe: '',
      userLockedVibe: false,
      detectedLyrics: '',
      gridOriginSec: 0,
      bpmGridActive: false,
      bpmGridDivision: '1/4',
      markers: [],
      metadata: null,
    },
    audioReferences: [],
    imageReferences: [],
    aiData: emptyAiData(),
    dawSession: null,
  };
}

export function createBlankCloudSession(defaults?: {
  bitDepth?: 16 | 24 | 32;
  sampleRate?: 44100 | 48000 | 88200 | 96000 | 192000;
}): CloudSessionRecord {
  const now = new Date().toISOString();
  const sessionId = `blank-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const bitDepth = defaults?.bitDepth || 24;
  const sampleRate = defaults?.sampleRate || 48000;
  const seed = emptyPayload();

  const manifest: CloudAisongManifest = {
    schema_version: AISONG_SCHEMA_VERSION,
    app: 'AI Songwriter Studio',
    sessionId,
    sessionName: 'Untitled (Unsaved)',
    saveRoot: '',
    folderPath: '',
    manifestFilename: 'Untitled (Unsaved).aisong',
    bitDepth,
    sampleRate,
    createdAt: now,
    updatedAt: now,
    songSetup: seed.songSetup,
    lyrics: {
      sheets: seed.sheets.map((s) => ({
        ...s,
        relativeTextPath: `Text/Sheet_${s.sheetNumber}.txt`,
      })),
      activeSheetId: seed.activeSheetId,
      sharedSheetHeight: null,
      fullscreenSheetWidths: {},
      fullscreenSheetHeight: null,
      ignoredSpellingWords: [],
      syncedTextFiles: {},
    },
    mainInstrumental: {
      name: 'No instrumental loaded',
      relativePath: null,
      mimeType: '',
      sizeBytes: 0,
      notes: '',
      vibe: '',
      userLockedVibe: false,
      detectedLyrics: '',
      gridOriginSec: 0,
      bpmGridActive: false,
      bpmGridDivision: '1/4',
      markers: [],
      metadata: null,
    },
    audioReferences: [],
    imageReferences: [],
    bpmAndKey: {
      bpm: null,
      key: '',
      bpmSource: null,
      keySource: null,
      relativeJsonPath: 'BPM & Key/bpm_key.json',
      relativeTxtPath: 'BPM & Key/bpm_key.txt',
    },
    aiDataRef: 'AI Data/ai_data.json',
    dawSession: null,
    subfolders: createEmptySubfoldersMap(),
  };

  return {
    sessionId,
    mode: 'blank',
    sessionName: 'Untitled (Unsaved)',
    saveRoot: '',
    folderPath: '',
    bitDepth,
    sampleRate,
    createdAt: now,
    updatedAt: now,
    manifest,
    aiData: emptyAiData(),
    backups: [],
  };
}

function scrubDawSessionForManifest(
  dawSession: Record<string, unknown> | null,
  sessionName: string,
  bitDepth: 16 | 24 | 32,
  sampleRate: number,
  mainRelPath: string | null,
  extraAudioEntries: VirtualFileEntry[],
  sessionId: string
): Record<string, unknown> | null {
  if (!dawSession || typeof dawSession !== 'object') return null;
  const copy = structuredCloneSafe(dawSession);
  copy.sessionName = sessionName;
  copy.bitDepth = bitDepth;
  copy.sampleRate = sampleRate;
  if (Array.isArray(copy.tracks)) {
    copy.tracks = (copy.tracks as Array<Record<string, unknown>>).map((trk) => {
      if (!Array.isArray(trk.clips)) return trk;
      const nextClips = (trk.clips as Array<Record<string, unknown>>).map((clip) => {
        const nextClip = { ...clip };
        if (typeof nextClip.audioUrl === 'string' && nextClip.audioUrl.startsWith('blob:')) {
          const clipFileName = sanitizeMediaFilename(String(nextClip.name || 'clip.wav'), 'clip.wav');
          const relPath = mainRelPath && clipFileName === mainRelPath.split('/').pop()
            ? mainRelPath
            : `Audio Files/${clipFileName}`;
          nextClip.relativePath = relPath;
          delete nextClip.audioUrl;
          if (!extraAudioEntries.some((e) => e.relativePath === relPath)) {
            extraAudioEntries.push({
              relativePath: relPath,
              subfolder: 'Audio Files',
              name: clipFileName,
              mimeType: 'audio/wav',
              sizeBytes: 0,
              updatedAt: new Date().toISOString(),
              blobKey: `${sessionId}::${relPath}`,
            });
          }
        }
        if (typeof nextClip.relativePath === 'string' && !isRelativeSessionPath(nextClip.relativePath)) {
          nextClip.relativePath = `Audio Files/${sanitizeMediaFilename(String(nextClip.name || 'clip.wav'), 'clip.wav')}`;
        }
        return nextClip;
      });
      return { ...trk, clips: nextClips };
    });
  }
  return copy;
}

async function buildUpdatedRecord(
  base: CloudSessionRecord,
  payload: SessionSavePayload,
  options?: { createBackup?: boolean }
): Promise<CloudSessionRecord> {
  const now = new Date().toISOString();
  const isSaved = base.mode === 'saved';
  const sessionId = base.sessionId;
  const subfolders = createEmptySubfoldersMap();

  // 1. Text/ — live per-sheet .txt files
  const syncedTextFiles: Record<string, string> = {};
  const sheetItems: CloudSheetManifestItem[] = payload.sheets.map((s) => {
    const stem = s.title && s.title.trim() ? sanitizeFolderName(s.title.trim(), `Sheet_${s.sheetNumber}`) : `Sheet_${s.sheetNumber}`;
    const fname = `${stem}.txt`;
    const relPath = `Text/${fname}`;
    syncedTextFiles[relPath] = s.lyricsText || '';
    subfolders['Text'].push({
      relativePath: relPath,
      subfolder: 'Text',
      name: fname,
      mimeType: 'text/plain',
      sizeBytes: (s.lyricsText || '').length,
      updatedAt: now,
      textContent: s.lyricsText || '',
    });
    return {
      ...s,
      relativeTextPath: relPath,
    };
  });

  // 2. BPM & Key/ — bpm_key.json & bpm_key.txt
  const effectiveBpmRaw = payload.songSetup.manualBpm.trim()
    ? Number(payload.songSetup.manualBpm.trim())
    : payload.songSetup.detectedBpm;
  const effectiveBpm = typeof effectiveBpmRaw === 'number' && Number.isFinite(effectiveBpmRaw) ? effectiveBpmRaw : null;
  const effectiveKey = (payload.songSetup.manualKey || payload.songSetup.detectedKey || '').trim();
  const bpmKeyObj = {
    bpm: effectiveBpm,
    key: effectiveKey,
    bpmSource: payload.songSetup.bpmSource,
    keySource: payload.songSetup.keySource,
    updatedAt: now,
  };
  const bpmKeyJsonText = JSON.stringify(bpmKeyObj, null, 2);
  const bpmKeyTxtText = `BPM: ${effectiveBpm ?? 'Unset'}\nKey: ${effectiveKey || 'Unset'}\nBPM Source: ${payload.songSetup.bpmSource || 'none'}\nKey Source: ${payload.songSetup.keySource || 'none'}\nUpdated: ${now}\n`;
  subfolders['BPM & Key'].push(
    {
      relativePath: 'BPM & Key/bpm_key.json',
      subfolder: 'BPM & Key',
      name: 'bpm_key.json',
      mimeType: 'application/json',
      sizeBytes: bpmKeyJsonText.length,
      updatedAt: now,
      textContent: bpmKeyJsonText,
    },
    {
      relativePath: 'BPM & Key/bpm_key.txt',
      subfolder: 'BPM & Key',
      name: 'bpm_key.txt',
      mimeType: 'text/plain',
      sizeBytes: bpmKeyTxtText.length,
      updatedAt: now,
      textContent: bpmKeyTxtText,
    }
  );

  // 3. Main Instrumental/
  let mainRelPath: string | null = null;
  let mainSize = base.manifest.mainInstrumental?.sizeBytes || 0;
  let mainMime = payload.mainInstrumental.mimeType || base.manifest.mainInstrumental?.mimeType || '';
  if (payload.mainInstrumental.name && payload.mainInstrumental.name !== 'No instrumental loaded') {
    const cleanMainName = sanitizeMediaFilename(payload.mainInstrumental.name, 'main_instrumental.wav');
    mainRelPath = `Main Instrumental/${cleanMainName}`;
    if (payload.mainInstrumental.blob) {
      mainSize = payload.mainInstrumental.blob.size;
      mainMime = payload.mainInstrumental.blob.type || mainMime || 'audio/wav';
      if (isSaved) {
        await persistBlob(sessionId, mainRelPath, payload.mainInstrumental.blob);
      }
    }
    subfolders['Main Instrumental'].push({
      relativePath: mainRelPath,
      subfolder: 'Main Instrumental',
      name: cleanMainName,
      mimeType: mainMime || 'audio/wav',
      sizeBytes: mainSize,
      updatedAt: now,
      blobKey: `${sessionId}::${mainRelPath}`,
    });
  }

  // 4. Audio References/
  const audioRefManifests: CloudAudioRefManifestItem[] = [];
  for (let i = 0; i < payload.audioReferences.length; i++) {
    const ref = payload.audioReferences[i];
    const cleanName = sanitizeMediaFilename(ref.name || `reference_${i + 1}.wav`, `reference_${i + 1}.wav`);
    const relPath = `Audio References/${cleanName}`;
    let sz = 0;
    let mime = ref.mimeType || 'audio/wav';
    if (ref.blob) {
      sz = ref.blob.size;
      mime = ref.blob.type || mime;
      if (isSaved) {
        await persistBlob(sessionId, relPath, ref.blob);
      }
    }
    subfolders['Audio References'].push({
      relativePath: relPath,
      subfolder: 'Audio References',
      name: cleanName,
      mimeType: mime,
      sizeBytes: sz,
      updatedAt: now,
      blobKey: `${sessionId}::${relPath}`,
    });
    audioRefManifests.push({
      id: ref.id,
      name: ref.name,
      relativePath: relPath,
      mimeType: mime,
      sizeBytes: sz,
      vibeSummary: ref.vibeSummary || '',
      userLockedVibe: ref.userLockedVibe,
      userClearedVibe: ref.userClearedVibe,
      estimatedBpm: ref.estimatedBpm ?? null,
      estimatedKey: ref.estimatedKey || '',
      lyricsText: ref.lyricsText || '',
      detectedLyrics: ref.detectedLyrics || '',
    });
  }

  // 5. Image References/
  const imageRefManifests: CloudImageRefManifestItem[] = [];
  for (let i = 0; i < payload.imageReferences.length; i++) {
    const img = payload.imageReferences[i];
    const cleanName = sanitizeMediaFilename(img.name || `image_${i + 1}.png`, `image_${i + 1}.png`);
    const relPath = `Image References/${cleanName}`;
    let sz = 0;
    let mime = img.mimeType || 'image/png';
    if (img.blob) {
      sz = img.blob.size;
      mime = img.blob.type || mime;
      if (isSaved) {
        await persistBlob(sessionId, relPath, img.blob);
      }
    }
    subfolders['Image References'].push({
      relativePath: relPath,
      subfolder: 'Image References',
      name: cleanName,
      mimeType: mime,
      sizeBytes: sz,
      updatedAt: now,
      blobKey: `${sessionId}::${relPath}`,
    });
    imageRefManifests.push({
      id: img.id,
      name: img.name,
      relativePath: relPath,
      mimeType: mime,
      sizeBytes: sz,
      description: img.description || '',
      dimensionsText: img.dimensionsText || '',
      width: img.width || 0,
      height: img.height || 0,
      regionNotes: img.regionNotes || [],
      vibeSummary: img.vibeSummary || '',
      userLockedDescription: img.userLockedDescription,
      crop: img.crop || { zoom: 1, panX: 0, panY: 0 },
    });
  }

  // 6. AI Data/ & Images/ — completely isolated per session!
  const aiDataClean = structuredCloneSafe(payload.aiData || emptyAiData());
  const aiJson = JSON.stringify(aiDataClean, null, 2);
  subfolders['AI Data'].push({
    relativePath: 'AI Data/ai_data.json',
    subfolder: 'AI Data',
    name: 'ai_data.json',
    mimeType: 'application/json',
    sizeBytes: aiJson.length,
    updatedAt: now,
    textContent: aiJson,
  });

  if (Array.isArray(aiDataClean.aiLibraryItems)) {
    for (const item of aiDataClean.aiLibraryItems) {
      if (!item || typeof item !== 'object') continue;
      const rel = String(item.relativePath || '');
      const fname = String(item.filename || '');
      if (!rel || !fname) continue;
      const targetSub = item.subfolder === 'Images' ? 'Images' : 'AI Data';
      subfolders[targetSub].push({
        relativePath: rel,
        subfolder: targetSub,
        name: fname,
        mimeType: String(item.mimeType || 'image/png'),
        sizeBytes: Number(item.sizeBytes || 0),
        updatedAt: String(item.createdAt || now),
        blobKey: `${sessionId}::${rel}`,
      });
    }
  }

  // 7. Audio Files/ + scrubbed DAW session
  const scrubbedDaw = scrubDawSessionForManifest(
    payload.dawSession,
    base.sessionName,
    base.bitDepth,
    base.sampleRate,
    mainRelPath,
    subfolders['Audio Files'],
    sessionId
  );

  // 8. Backups (max 10 rolling)
  const manifest: CloudAisongManifest = {
    schema_version: AISONG_SCHEMA_VERSION,
    app: 'AI Songwriter Studio',
    sessionId,
    sessionName: base.sessionName,
    saveRoot: base.saveRoot,
    folderPath: base.folderPath,
    manifestFilename: `${base.sessionName}.aisong`,
    bitDepth: base.bitDepth,
    sampleRate: base.sampleRate,
    createdAt: base.createdAt,
    updatedAt: now,
    songSetup: structuredCloneSafe(payload.songSetup),
    lyrics: {
      sheets: sheetItems,
      activeSheetId: payload.activeSheetId,
      sharedSheetHeight: payload.sharedSheetHeight,
      fullscreenSheetWidths: structuredCloneSafe(payload.fullscreenSheetWidths || {}),
      fullscreenSheetHeight: payload.fullscreenSheetHeight,
      ignoredSpellingWords: [...(payload.ignoredSpellingWords || [])],
      syncedTextFiles,
    },
    mainInstrumental: {
      name: payload.mainInstrumental.name || 'No instrumental loaded',
      relativePath: mainRelPath,
      mimeType: mainMime,
      sizeBytes: mainSize,
      notes: payload.mainInstrumental.notes || '',
      vibe: payload.mainInstrumental.vibe || '',
      userLockedVibe: Boolean(payload.mainInstrumental.userLockedVibe),
      detectedLyrics: payload.mainInstrumental.detectedLyrics || '',
      gridOriginSec: Number(payload.mainInstrumental.gridOriginSec) || 0,
      bpmGridActive: Boolean(payload.mainInstrumental.bpmGridActive),
      bpmGridDivision: payload.mainInstrumental.bpmGridDivision || '1/4',
      markers: structuredCloneSafe(payload.mainInstrumental.markers || []),
      metadata: payload.mainInstrumental.metadata ? structuredCloneSafe(payload.mainInstrumental.metadata) : null,
    },
    audioReferences: audioRefManifests,
    imageReferences: imageRefManifests,
    bpmAndKey: {
      bpm: effectiveBpm,
      key: effectiveKey,
      bpmSource: payload.songSetup.bpmSource,
      keySource: payload.songSetup.keySource,
      relativeJsonPath: 'BPM & Key/bpm_key.json',
      relativeTxtPath: 'BPM & Key/bpm_key.txt',
    },
    aiDataRef: 'AI Data/ai_data.json',
    dawSession: scrubbedDaw,
    subfolders,
  };

  let backups = [...(base.backups || [])];
  if (isSaved && options?.createBackup !== false) {
    const stamp = now.replace(/[:.]/g, '-');
    const bName = `${base.sessionName}_backup_${stamp}.aisong`;
    const bRel = `Session Backups/${bName}`;
    const mJson = JSON.stringify(manifest, null, 2);
    backups.push({
      id: `bkp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      filename: bName,
      relativePath: bRel,
      createdAt: now,
      manifestJson: mJson,
    });
    if (backups.length > MAX_BACKUPS) {
      backups = backups.slice(backups.length - MAX_BACKUPS);
    }
  }
  for (const b of backups) {
    manifest.subfolders['Session Backups'].push({
      relativePath: b.relativePath,
      subfolder: 'Session Backups',
      name: b.filename,
      mimeType: 'application/json',
      sizeBytes: b.manifestJson.length,
      updatedAt: b.createdAt,
      textContent: b.manifestJson,
    });
  }

  return {
    ...base,
    updatedAt: now,
    aiData: aiDataClean,
    aiDataDeleted: false,
    manifest,
    backups,
  };
}

export async function createFolderCloudSession(params: {
  sessionName: string;
  saveRoot?: string;
  bitDepth?: 16 | 24 | 32;
  sampleRate?: 44100 | 48000 | 88200 | 96000 | 192000;
  seedPayload?: SessionSavePayload;
}): Promise<CloudSessionRecord> {
  const safeName = sanitizeFolderName(params.sessionName, 'New Session');
  const prefs = getSessionPreferences();
  const root = normalizeSaveRoot(params.saveRoot || prefs.lastSaveRoot || 'E:\\');
  const driveStatus = checkCloudDriveStatus(root);
  if (!driveStatus.connected) {
    throw new Error(`Drive not connected (${driveStatus.driveLetter}). Reconnect drive or pick another Save Location.`);
  }
  const folderPath = joinSessionFolderPath(root, safeName);
  const now = new Date().toISOString();
  const sessionId = `sess-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const bitDepth = params.bitDepth || 24;
  const sampleRate = params.sampleRate || 48000;

  const blank = createBlankCloudSession({ bitDepth, sampleRate });
  const initialRecord: CloudSessionRecord = {
    ...blank,
    sessionId,
    mode: 'saved',
    sessionName: safeName,
    saveRoot: root,
    folderPath,
    createdAt: now,
    updatedAt: now,
  };

  const payload = params.seedPayload || emptyPayload();
  if (!payload.songSetup.title.trim()) {
    payload.songSetup = { ...payload.songSetup, title: safeName };
  }
  const built = await buildUpdatedRecord(initialRecord, payload, { createBackup: true });
  await persistRecord(built);
  upsertRecentEntry(built);
  return built;
}

export async function flushCloudSession(
  record: CloudSessionRecord,
  payload: SessionSavePayload,
  options?: { createBackup?: boolean }
): Promise<CloudSessionRecord> {
  if (record.mode === 'saved') {
    const st = checkCloudDriveStatus(record.folderPath);
    if (!st.connected) {
      throw new Error(`Drive not connected (${st.driveLetter})`);
    }
  }
  const next = await buildUpdatedRecord(record, payload, options);
  if (next.mode === 'saved') {
    await persistRecord(next);
    upsertRecentEntry(next);
  }
  return next;
}

export async function migrateOrSaveAsCloudSession(params: {
  sourceRecord: CloudSessionRecord;
  targetName: string;
  targetSaveRoot: string;
  bitDepth?: 16 | 24 | 32;
  sampleRate?: 44100 | 48000 | 88200 | 96000 | 192000;
  asCopy?: boolean;
  payload: SessionSavePayload;
}): Promise<CloudSessionRecord> {
  const created = await createFolderCloudSession({
    sessionName: params.targetName,
    saveRoot: params.targetSaveRoot,
    bitDepth: params.bitDepth || params.sourceRecord.bitDepth,
    sampleRate: params.sampleRate || params.sourceRecord.sampleRate,
    seedPayload: params.payload,
  });

  // Ensure any pre-existing blobs from sourceRecord are also copied to new sessionId namespace cleanly
  if (params.sourceRecord.mode === 'saved') {
    for (const [k, b] of Array.from(memoryBlobs.entries())) {
      const prefix = `${params.sourceRecord.sessionId}::`;
      if (k.startsWith(prefix)) {
        const rel = k.slice(prefix.length);
        if (!memoryBlobs.has(`${created.sessionId}::${rel}`)) {
          await persistBlob(created.sessionId, rel, b);
        }
      }
    }
  }
  return created;
}

export async function peekCloudSessionRecordById(sessionId: string): Promise<CloudSessionRecord | null> {
  if (!sessionId) return null;
  try {
    return await readRecord(sessionId);
  } catch {
    return null;
  }
}

export async function openCloudSessionById(sessionId: string): Promise<CloudSessionRecord> {
  const found = await readRecord(sessionId);
  if (!found) {
    throw new Error(`Session "${sessionId}" could not be found in virtual storage.`);
  }
  const st = checkCloudDriveStatus(found.folderPath);
  if (!st.connected) {
    throw new Error(`Drive not connected (${st.driveLetter})`);
  }
  // If AI Data/ was deleted on disk/inspector, recreate empty cleanly while keeping Song Setup, Lyrics, and DAW 100% intact
  if (found.aiDataDeleted || !found.manifest.subfolders['AI Data']?.length) {
    const now = new Date().toISOString();
    const emptyAi = emptyAiData();
    const aiJson = JSON.stringify(emptyAi, null, 2);
    found.aiData = emptyAi;
    found.aiDataDeleted = false;
    found.manifest.subfolders['AI Data'] = [
      {
        relativePath: 'AI Data/ai_data.json',
        subfolder: 'AI Data',
        name: 'ai_data.json',
        mimeType: 'application/json',
        sizeBytes: aiJson.length,
        updatedAt: now,
        textContent: aiJson,
      },
    ];
    await persistRecord(found);
  }
  upsertRecentEntry(found);
  return found;
}

export async function deleteAiDataInCloudSession(sessionId: string): Promise<CloudSessionRecord> {
  const found = await readRecord(sessionId);
  if (!found) {
    throw new Error(`Session "${sessionId}" not found.`);
  }
  found.aiDataDeleted = true;
  found.aiData = emptyAiData();
  found.manifest.subfolders['AI Data'] = [];
  await persistRecord(found);
  return found;
}

export async function copyVirtualSessionFolder(
  sourceSessionId: string,
  newSaveRoot: string,
  newFolderName?: string
): Promise<CloudSessionRecord> {
  const src = await readRecord(sourceSessionId);
  if (!src) throw new Error('Source session not found.');
  const targetRoot = normalizeSaveRoot(newSaveRoot);
  const st = checkCloudDriveStatus(targetRoot);
  if (!st.connected) throw new Error(`Drive not connected (${st.driveLetter})`);
  const targetName = sanitizeFolderName(newFolderName || src.sessionName, src.sessionName);
  const newSessionId = `sess-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const folderPath = joinSessionFolderPath(targetRoot, targetName);
  const copied: CloudSessionRecord = structuredCloneSafe(src);
  copied.sessionId = newSessionId;
  copied.sessionName = targetName;
  copied.saveRoot = targetRoot;
  copied.folderPath = folderPath;
  copied.manifest.sessionId = newSessionId;
  copied.manifest.sessionName = targetName;
  copied.manifest.saveRoot = targetRoot;
  copied.manifest.folderPath = folderPath;
  copied.manifest.manifestFilename = `${targetName}.aisong`;

  for (const sf of SESSION_SUBFOLDERS) {
    for (const entry of copied.manifest.subfolders[sf] || []) {
      if (entry.blobKey) {
        const oldBlob = await readCloudSessionBlob(src.sessionId, entry.relativePath);
        if (oldBlob) {
          entry.blobKey = await persistBlob(newSessionId, entry.relativePath, oldBlob);
        }
      }
    }
  }
  await persistRecord(copied);
  upsertRecentEntry(copied);
  return copied;
}

export async function importAisongManifestText(jsonText: string, overrideRoot?: string): Promise<CloudSessionRecord> {
  const parsed = JSON.parse(jsonText) as Partial<CloudAisongManifest>;
  if (!parsed || typeof parsed !== 'object' || Number(parsed.schema_version) < 1) {
    throw new Error('Invalid .aisong file format.');
  }
  const sessionName = sanitizeFolderName(String(parsed.sessionName || 'Imported Session'), 'Imported Session');
  const saveRoot = normalizeSaveRoot(overrideRoot || parsed.saveRoot || 'E:\\');
  const folderPath = joinSessionFolderPath(saveRoot, sessionName);
  const now = new Date().toISOString();
  const sessionId = String(parsed.sessionId || `imp-${Date.now().toString(36)}`);
  const subfolders = createEmptySubfoldersMap();
  if (parsed.subfolders) {
    for (const sf of SESSION_SUBFOLDERS) {
      subfolders[sf] = Array.isArray(parsed.subfolders[sf]) ? parsed.subfolders[sf] : [];
    }
  }
  const manifest: CloudAisongManifest = {
    schema_version: AISONG_SCHEMA_VERSION,
    app: 'AI Songwriter Studio',
    sessionId,
    sessionName,
    saveRoot,
    folderPath,
    manifestFilename: `${sessionName}.aisong`,
    bitDepth: parsed.bitDepth === 16 || parsed.bitDepth === 32 ? parsed.bitDepth : 24,
    sampleRate:
      parsed.sampleRate === 44100 ||
      parsed.sampleRate === 48000 ||
      parsed.sampleRate === 88200 ||
      parsed.sampleRate === 96000 ||
      parsed.sampleRate === 192000
        ? parsed.sampleRate
        : 48000,
    createdAt: parsed.createdAt || now,
    updatedAt: parsed.updatedAt || now,
    songSetup: parsed.songSetup || emptyPayload().songSetup,
    lyrics: parsed.lyrics || {
      sheets: [],
      activeSheetId: 'sheet-1',
      sharedSheetHeight: null,
      fullscreenSheetWidths: {},
      fullscreenSheetHeight: null,
      ignoredSpellingWords: [],
      syncedTextFiles: {},
    },
    mainInstrumental: parsed.mainInstrumental || emptyPayload().mainInstrumental as unknown as CloudMainInstrumentalManifest,
    audioReferences: Array.isArray(parsed.audioReferences) ? parsed.audioReferences : [],
    imageReferences: Array.isArray(parsed.imageReferences) ? parsed.imageReferences : [],
    bpmAndKey: parsed.bpmAndKey || {
      bpm: null,
      key: '',
      bpmSource: null,
      keySource: null,
      relativeJsonPath: 'BPM & Key/bpm_key.json',
      relativeTxtPath: 'BPM & Key/bpm_key.txt',
    },
    aiDataRef: 'AI Data/ai_data.json',
    dawSession: parsed.dawSession || null,
    subfolders,
  };

  let aiData = emptyAiData();
  const aiEntry = subfolders['AI Data']?.find((e) => e.name === 'ai_data.json');
  if (aiEntry?.textContent) {
    try {
      aiData = JSON.parse(aiEntry.textContent) as CloudAiDataPayload;
    } catch {}
  }

  const record: CloudSessionRecord = {
    sessionId,
    mode: 'saved',
    sessionName,
    saveRoot,
    folderPath,
    bitDepth: manifest.bitDepth,
    sampleRate: manifest.sampleRate,
    createdAt: manifest.createdAt,
    updatedAt: manifest.updatedAt,
    manifest,
    aiData,
    backups: [],
  };
  await persistRecord(record);
  upsertRecentEntry(record);
  return record;
}

export function assertRelativePathsOnly(manifest: CloudAisongManifest): { ok: boolean; violations: string[] } {
  const violations: string[] = [];
  if (!isRelativeSessionPath(manifest.mainInstrumental?.relativePath)) {
    violations.push(`mainInstrumental.relativePath: ${manifest.mainInstrumental?.relativePath}`);
  }
  for (const ar of manifest.audioReferences || []) {
    if (!isRelativeSessionPath(ar.relativePath)) {
      violations.push(`audioReferences: ${ar.relativePath}`);
    }
  }
  for (const ir of manifest.imageReferences || []) {
    if (!isRelativeSessionPath(ir.relativePath)) {
      violations.push(`imageReferences: ${ir.relativePath}`);
    }
  }
  for (const sh of manifest.lyrics?.sheets || []) {
    if (!isRelativeSessionPath(sh.relativeTextPath)) {
      violations.push(`sheet.relativeTextPath: ${sh.relativeTextPath}`);
    }
  }
  const daw = manifest.dawSession as { tracks?: Array<{ clips?: Array<Record<string, unknown>> }> } | null;
  if (daw && Array.isArray(daw.tracks)) {
    for (const trk of daw.tracks) {
      for (const clip of trk.clips || []) {
        if (typeof clip.audioUrl === 'string' && clip.audioUrl.startsWith('blob:')) {
          violations.push(`daw clip still holds blob URL: ${clip.audioUrl}`);
        }
        if (typeof clip.relativePath === 'string' && !isRelativeSessionPath(clip.relativePath)) {
          violations.push(`daw clip non-relative path: ${clip.relativePath}`);
        }
      }
    }
  }
  return { ok: violations.length === 0, violations };
}

/**
 * Pure-TS PDF 1.4 generator matching the Windows export-lyrics-pdf output cleanly (no window.open).
 */
export function buildCloudLyricsPdfBytes(params: {
  songTitle: string;
  bpm?: string;
  musicalKey?: string;
  sheets: Array<{ sheetNumber: number; title?: string | null; lyricsText: string }>;
}): Uint8Array {
  const safeAscii = (txt: string) =>
    String(txt || '')
      .replace(/[^\x20-\x7e\n]/g, '?')
      .replace(/\\/g, '\\\\')
      .replace(/\(/g, '\\(')
      .replace(/\)/g, '\\)');

  const title = (params.songTitle || '').trim() || 'Untitled Song';
  const metaParts: string[] = [];
  if (params.bpm?.trim()) metaParts.push(`BPM: ${params.bpm.trim()}`);
  if (params.musicalKey?.trim()) metaParts.push(`Key: ${params.musicalKey.trim()}`);
  metaParts.push(`Exported: ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`);

  const lines: Array<{ text: string; bold?: boolean; size?: number }> = [
    { text: title, bold: true, size: 16 },
    { text: metaParts.join('  |  '), size: 9 },
    { text: '', size: 10 },
  ];

  for (const sh of params.sheets) {
    const header = sh.title && sh.title.trim() ? `Sheet ${sh.sheetNumber}: ${sh.title.trim()}` : `Sheet ${sh.sheetNumber}`;
    lines.push({ text: header, bold: true, size: 12 });
    const rawLines = String(sh.lyricsText || '').split(/\r?\n/);
    for (const raw of rawLines) {
      if (!raw.length) {
        lines.push({ text: '', size: 10 });
        continue;
      }
      // Simple word wrap at ~86 chars
      let rem = raw;
      while (rem.length > 86) {
        let cut = rem.lastIndexOf(' ', 86);
        if (cut < 20) cut = 86;
        lines.push({ text: rem.slice(0, cut), size: 10 });
        rem = rem.slice(cut).trimStart();
      }
      lines.push({ text: rem, size: 10 });
    }
    lines.push({ text: '', size: 10 });
  }

  // Paginate lines (52 lines per page)
  const linesPerPage = 52;
  const pages: Array<typeof lines> = [];
  for (let i = 0; i < lines.length; i += linesPerPage) {
    pages.push(lines.slice(i, i + linesPerPage));
  }
  if (pages.length === 0) pages.push([{ text: title, bold: true, size: 16 }]);

  const objects: string[] = [];
  // 1: Catalog, 2: Pages, 3: Font F1 (Helvetica), 4: Font F2 (Helvetica-Bold)
  objects.push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  const pageObjIds: number[] = [];
  let nextObjId = 5;
  const pageEntries: Array<{ pageId: number; contentId: number; stream: string }> = [];

  for (const pg of pages) {
    const pageId = nextObjId++;
    const contentId = nextObjId++;
    pageObjIds.push(pageId);
    const cmds: string[] = ['BT'];
    let y = 748;
    for (const ln of pg) {
      const sz = ln.size || 10;
      const font = ln.bold ? '/F2' : '/F1';
      cmds.push(`${font} ${sz} Tf`);
      cmds.push(`1 0 0 1 54 ${y} Tm`);
      cmds.push(`(${safeAscii(ln.text)}) Tj`);
      y -= sz + 4;
    }
    cmds.push('ET');
    const stream = cmds.join('\n');
    pageEntries.push({ pageId, contentId, stream });
  }

  objects.push(`2 0 obj\n<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageObjIds.length} >>\nendobj\n`);
  objects.push('3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n');
  objects.push('4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n');

  for (const pe of pageEntries) {
    objects.push(
      `${pe.pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${pe.contentId} 0 R >>\nendobj\n`
    );
    objects.push(
      `${pe.contentId} 0 obj\n<< /Length ${pe.stream.length} >>\nstream\n${pe.stream}\nendstream\nendobj\n`
    );
  }

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(pdf.length);
    pdf += obj;
  }
  const xrefOffset = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

export function countSyllablesInWord(rawWord: string): number {
  const clean = rawWord.toLowerCase().replace(/[^a-z]/g, '');
  if (!clean) return 0;
  if (clean.length <= 3) return 1;
  let w = clean.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, '');
  w = w.replace(/^y/, '');
  const matches = w.match(/[aeiouy]{1,2}/g);
  return Math.max(1, matches ? matches.length : 1);
}

export function analyzeLyricsSyllables(text: string): Array<{ lineNumber: number; text: string; syllables: number; words: number; isTag: boolean }> {
  const lines = String(text || '').split(/\r?\n/);
  return lines.map((line, idx) => {
    const trimmed = line.trim();
    const isTag = /^\[.+\]$/.test(trimmed);
    if (!trimmed || isTag) {
      return { lineNumber: idx + 1, text: line, syllables: 0, words: 0, isTag };
    }
    const tokens = trimmed.split(/\s+/).filter(Boolean);
    let syllables = 0;
    for (const tk of tokens) {
      syllables += countSyllablesInWord(tk);
    }
    return { lineNumber: idx + 1, text: line, syllables, words: tokens.length, isTag: false };
  });
}

const RHYME_FAMILIES: Array<{ tail: RegExp; words: string[] }> = [
  { tail: /(ight|ite)$/, words: ['night', 'light', 'bright', 'sight', 'fight', 'flight', 'tight', 'right', 'midnight', 'ignite'] },
  { tail: /(ame|aim)$/, words: ['flame', 'name', 'same', 'frame', 'claim', 'blame', 'game', 'fame', 'tame', 'aim'] },
  { tail: /(ire|yer)$/, words: ['fire', 'wire', 'higher', 'desire', 'choir', 'tire', 'inspire', 'admire'] },
  { tail: /(one|own)$/, words: ['alone', 'stone', 'bone', 'throne', 'home', 'known', 'shown', 'crown', 'down', 'tone'] },
  { tail: /(ove|uv)$/, words: ['love', 'above', 'dove', 'glove', 'shove'] },
  { tail: /(ay|ey|eigh)$/, words: ['day', 'way', 'stay', 'say', 'play', 'fade', 'gray', 'away', 'today', 'pray'] },
  { tail: /(ee|ea)$/, words: ['free', 'see', 'me', 'be', 'key', 'sea', 'tree', 'believe', 'deep'] },
  { tail: /(ain|ane)$/, words: ['rain', 'pain', 'chain', 'vein', 'brain', 'train', 'stain', 'remain', 'sustain'] },
  { tail: /(art|eart)$/, words: ['heart', 'start', 'part', 'apart', 'art', 'chart', 'smart', 'dark'] },
  { tail: /(ime|yme)$/, words: ['time', 'rhyme', 'climb', 'crime', 'prime', 'chime', 'sublime'] },
  { tail: /(ow|oe|o)$/, words: ['glow', 'flow', 'know', 'slow', 'show', 'low', 'shadow', 'echo', 'go', 'soul'] },
  { tail: /(ear|ere)$/, words: ['fear', 'near', 'clear', 'here', 'tear', 'year', 'hear', 'disappear'] },
  { tail: /(ake)$/, words: ['break', 'make', 'wake', 'take', 'ache', 'shake', 'sake', 'mistake'] },
  { tail: /(ool|ule)$/, words: ['cool', 'fool', 'rule', 'fuel', 'cruel', 'pool', 'school'] },
  { tail: /(ue|ew|oo)$/, words: ['true', 'blue', 'through', 'you', 'new', 'knew', 'view', 'flew'] },
  { tail: /(ind)$/, words: ['mind', 'find', 'behind', 'blind', 'kind', 'wind', 'rewind', 'remind'] },
  { tail: /(ust)$/, words: ['trust', 'dust', 'rust', 'just', 'must', 'adjust'] },
];

export function suggestRhymesForWord(rawWord: string): string[] {
  const clean = rawWord.toLowerCase().replace(/[^a-z]/g, '');
  if (!clean) return [];
  for (const fam of RHYME_FAMILIES) {
    if (fam.tail.test(clean)) {
      return fam.words.filter((w) => w !== clean);
    }
  }
  const suffix = clean.slice(-2);
  const allWords = RHYME_FAMILIES.flatMap((f) => f.words);
  const matches = allWords.filter((w) => w !== clean && (w.endsWith(suffix) || w.slice(-1) === clean.slice(-1)));
  return Array.from(new Set(matches)).slice(0, 12);
}
