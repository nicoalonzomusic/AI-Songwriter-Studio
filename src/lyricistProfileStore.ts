/**
 * Shared Multimodal Lyricist Profile Storage, Import/Export & Model-Agnostic AI Context Builder.
 *
 * - Keeps large binary assets (audio, images, videos, profile pictures) in IndexedDB so
 *   session JSON / localStorage never overflows.
 * - Falls back cleanly to an in-memory Map in Node/SSR/test environments.
 * - Preserves ALL Lyricist data across sessions and local file imports/exports with zero
 *   truncation of personality text or media metadata.
 */

export interface LyricistAvatarCrop {
  zoom: number;
  panX: number;
  panY: number;
}

export function normalizeLyricistAvatarCrop(raw?: unknown): LyricistAvatarCrop {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const z = Math.max(1, Math.min(4, Number(obj.zoom) || 1));
  if (z <= 1.001) return { zoom: 1, panX: 0, panY: 0 };
  const maxPan = Math.max(0, (z - 1) / 2);
  return {
    zoom: Number(z.toFixed(4)),
    panX: Math.max(-maxPan, Math.min(maxPan, Number(obj.panX) || 0)),
    panY: Math.max(-maxPan, Math.min(maxPan, Number(obj.panY) || 0)),
  };
}

export interface LyricistProfileAvatar {
  fileName?: string;
  mimeType?: string;
  sizeBytes?: number;
  mediaKey?: string;
  dataUrl?: string;
  vibeSummary?: string;
  updatedAt?: string;
  crop?: LyricistAvatarCrop;
}

export interface LyricistAudioItem {
  id: string;
  title: string;
  fileName: string;
  mimeType: string;
  sizeBytes?: number;
  durationSec?: number | null;
  bpmHint?: number | null;
  keyHint?: string;
  transcript?: string;
  vibeSummary?: string;
  notes?: string;
  createdAt?: string;
  mediaKey?: string;
  dataUrl?: string;
  transcribing?: boolean;
}

export interface LyricistImageItem {
  id: string;
  title: string;
  fileName: string;
  mimeType: string;
  sizeBytes?: number;
  width?: number | null;
  height?: number | null;
  note?: string;
  vibeSummary?: string;
  ocrText?: string;
  createdAt?: string;
  mediaKey?: string;
  dataUrl?: string;
}

export interface LyricistVideoItem {
  id: string;
  title: string;
  fileName: string;
  mimeType: string;
  sizeBytes?: number;
  durationSec?: number | null;
  hasAudio?: boolean;
  transcript?: string;
  note?: string;
  vibeSummary?: string;
  createdAt?: string;
  mediaKey?: string;
  dataUrl?: string;
  transcribing?: boolean;
}

export interface LyricistRefLike {
  id?: string;
  title?: string;
  fileName?: string;
  source?: string;
  text?: string;
  vibeSummary?: string;
  ocrText?: string;
  imageUrl?: string;
  lineCount?: number;
}

export interface LyricistProfileLike {
  id: string;
  name: string;
  personality: string;
  styleNotes?: string;
  voiceProfile?: string;
  sampleLyrics?: string;
  referenceLyrics?: LyricistRefLike[];
  profilePicture?: LyricistProfileAvatar | null;
  audioFiles?: LyricistAudioItem[];
  imageFiles?: LyricistImageItem[];
  videoFiles?: LyricistVideoItem[];
}

export interface LyricistMultimodalInlinePart {
  kind: 'image' | 'audio' | 'video';
  lyricistName: string;
  label: string;
  mimeType: string;
  base64: string;
  note?: string;
}

export interface LyricistMultimodalContextResult {
  promptText: string;
  inlineParts: LyricistMultimodalInlinePart[];
  stats: {
    lyricistCount: number;
    lyricsRefCount: number;
    audioCount: number;
    imageCount: number;
    videoCount: number;
    avatarCount: number;
  };
}

export const LYRICIST_EXPORT_FORMAT_V2 = 'ai-songwriter-studio-lyricist-v2';

const DB_NAME = 'ai_songwriter_lyricist_media_v1';
const STORE_NAME = 'media_blobs';
const memoryBlobMap = new Map<string, Blob>();

function openMediaDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        try {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME);
          }
        } catch {}
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveLyricistMediaBlob(key: string, blob: Blob): Promise<void> {
  if (!key || !blob) return;
  memoryBlobMap.set(key, blob);
  const db = await openMediaDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(blob, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function getLyricistMediaBlob(key: string): Promise<Blob | null> {
  if (!key) return null;
  const cached = memoryBlobMap.get(key);
  if (cached) return cached;
  const db = await openMediaDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => {
        const val = req.result;
        if (val instanceof Blob) {
          memoryBlobMap.set(key, val);
          resolve(val);
        } else {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function deleteLyricistMediaBlob(key: string): Promise<void> {
  if (!key) return;
  memoryBlobMap.delete(key);
  const db = await openMediaDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function deleteAllMediaForLyricist(lyr: LyricistProfileLike): Promise<void> {
  const keys: string[] = [];
  if (lyr.profilePicture?.mediaKey) keys.push(lyr.profilePicture.mediaKey);
  for (const a of lyr.audioFiles || []) {
    if (a.mediaKey) keys.push(a.mediaKey);
  }
  for (const im of lyr.imageFiles || []) {
    if (im.mediaKey) keys.push(im.mediaKey);
  }
  for (const v of lyr.videoFiles || []) {
    if (v.mediaKey) keys.push(v.mediaKey);
  }
  await Promise.all(keys.map((k) => deleteLyricistMediaBlob(k)));
}

export async function blobToDataUrl(blob: Blob): Promise<string> {
  if (typeof FileReader !== 'undefined') {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
      reader.onerror = () => reject(reader.error || new Error('Failed to read blob'));
      reader.readAsDataURL(blob);
    });
  }
  const ab = await blob.arrayBuffer();
  const buf = Buffer.from(ab);
  const mime = blob.type || 'application/octet-stream';
  return `data:${mime};base64,${buf.toString('base64')}`;
}

export function dataUrlToBlob(dataUrl: string): Blob | null {
  if (!dataUrl || typeof dataUrl !== 'string' || !dataUrl.startsWith('data:')) return null;
  const comma = dataUrl.indexOf(',');
  if (comma === -1) return null;
  const meta = dataUrl.slice(5, comma);
  const payload = dataUrl.slice(comma + 1);
  const isBase64 = /;base64/i.test(meta);
  const mime = meta.split(';')[0] || 'application/octet-stream';
  try {
    if (isBase64) {
      if (typeof atob === 'function') {
        const bin = atob(payload);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return new Blob([bytes], { type: mime });
      }
      return new Blob([Buffer.from(payload, 'base64')], { type: mime });
    }
    return new Blob([decodeURIComponent(payload)], { type: mime });
  } catch {
    return null;
  }
}

export function extractBase64FromDataUrl(dataUrl: string): { mimeType: string; base64: string } | null {
  if (!dataUrl || !dataUrl.startsWith('data:')) return null;
  const comma = dataUrl.indexOf(',');
  if (comma === -1) return null;
  const meta = dataUrl.slice(5, comma);
  const data = dataUrl.slice(comma + 1);
  if (!/;base64/i.test(meta) || !data) return null;
  const mimeType = (meta.split(';')[0] || 'application/octet-stream').toLowerCase().trim();
  return { mimeType, base64: data };
}

export async function getLyricistMediaDataUrl(
  mediaKey?: string,
  fallbackDataUrl?: string
): Promise<string | null> {
  if (mediaKey) {
    const blob = await getLyricistMediaBlob(mediaKey);
    if (blob) {
      try {
        return await blobToDataUrl(blob);
      } catch {}
    }
  }
  return fallbackDataUrl || null;
}

const AUDIO_EXT_RE =
  /\.(mp3|wav|wave|flac|ogg|oga|opus|m4a|m4b|m4p|m4r|aac|wma|aiff?|aifc|alac|amr|awb|caf|mid|midi|weba|3ga|ac3|eac3|dts|ape|mka|mpc|ra|ram|wv|spx|au|snd|voc|pcm|raw|dsf|dff|gsm|tta|tak)$/i;
const IMAGE_EXT_RE =
  /\.(png|jpe?g|jfif|pjpeg|pjp|webp|gif|bmp|dib|svg|avif|ico|tiff?|heic|heif|jxl|psd|raw|cr2|cr3|nef|nrw|arw|dng|orf|rw2|pef|srw|tga|exr|hdr|ppm|pgm|pbm|pcx)$/i;
const VIDEO_EXT_RE =
  /\.(mp4|m4v|mov|qt|mkv|webm|avi|wmv|flv|f4v|mpg|mpeg|mpe|mpv|m2v|3gp|3g2|ts|mts|m2ts|ogv|oggv|vob|divx|xvid|rm|rmvb|asf|swf|dv|mxf|roq|nsv|yuv)$/i;

export function isAnyAudioFile(file: { name?: string; type?: string }): boolean {
  const t = String(file.type || '').toLowerCase();
  const n = String(file.name || '').toLowerCase();
  return t.startsWith('audio/') || AUDIO_EXT_RE.test(n);
}

export function isAnyImageFile(file: { name?: string; type?: string }): boolean {
  const t = String(file.type || '').toLowerCase();
  const n = String(file.name || '').toLowerCase();
  return t.startsWith('image/') || IMAGE_EXT_RE.test(n);
}

export function isAnyVideoFile(file: { name?: string; type?: string }): boolean {
  const t = String(file.type || '').toLowerCase();
  const n = String(file.name || '').toLowerCase();
  return t.startsWith('video/') || VIDEO_EXT_RE.test(n);
}

export function formatFileSize(bytes?: number | null): string {
  const b = Number(bytes || 0);
  if (!Number.isFinite(b) || b <= 0) return '';
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  if (b < 1024 * 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(1)} MB`;
  return `${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatMediaDuration(sec?: number | null): string {
  const s = Number(sec || 0);
  if (!Number.isFinite(s) || s <= 0) return '';
  const total = Math.round(s);
  const mins = Math.floor(total / 60);
  const rem = total % 60;
  return `${mins}:${String(rem).padStart(2, '0')}`;
}

export function formatPersonalityCharCount(text: string): string {
  const len = String(text || '').length;
  return `${len.toLocaleString()} ${len === 1 ? 'char' : 'chars'}`;
}

export async function probeAudioDurationSec(file: Blob): Promise<number | null> {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) {
    return null;
  }
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const el = document.createElement('audio');
    el.preload = 'metadata';
    const done = (val: number | null) => {
      try {
        URL.revokeObjectURL(url);
      } catch {}
      resolve(val);
    };
    const timer = setTimeout(() => done(null), 4000);
    el.onloadedmetadata = () => {
      clearTimeout(timer);
      const d = Number(el.duration);
      done(Number.isFinite(d) && d > 0 ? d : null);
    };
    el.onerror = () => {
      clearTimeout(timer);
      done(null);
    };
    el.src = url;
  });
}

export async function probeVideoMetadata(
  file: Blob
): Promise<{ durationSec: number | null; width: number | null; height: number | null; hasAudio: boolean }> {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) {
    return { durationSec: null, width: null, height: null, hasAudio: true };
  }
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const el = document.createElement('video');
    el.preload = 'metadata';
    el.muted = true;
    const done = (val: { durationSec: number | null; width: number | null; height: number | null; hasAudio: boolean }) => {
      try {
        URL.revokeObjectURL(url);
      } catch {}
      resolve(val);
    };
    const timer = setTimeout(() => done({ durationSec: null, width: null, height: null, hasAudio: true }), 4500);
    el.onloadedmetadata = () => {
      clearTimeout(timer);
      const d = Number(el.duration);
      const anyEl = el as any;
      const hasAudio =
        typeof anyEl.mozHasAudio === 'boolean'
          ? anyEl.mozHasAudio
          : typeof anyEl.webkitAudioDecodedByteCount === 'number'
          ? anyEl.webkitAudioDecodedByteCount > 0 || true
          : Boolean(anyEl.audioTracks?.length ?? true);
      done({
        durationSec: Number.isFinite(d) && d > 0 ? d : null,
        width: el.videoWidth || null,
        height: el.videoHeight || null,
        hasAudio,
      });
    };
    el.onerror = () => {
      clearTimeout(timer);
      done({ durationSec: null, width: null, height: null, hasAudio: true });
    };
    el.src = url;
  });
}

export async function buildLyricistExportBundle(
  lyricists: LyricistProfileLike[],
  sessionTrainingContext?: Record<string, unknown>,
  options?: { embedMediaMaxBytes?: number }
): Promise<Record<string, unknown>> {
  const maxEmbed = options?.embedMediaMaxBytes ?? 28 * 1024 * 1024;
  let embeddedBytes = 0;

  const maybeEmbed = async (
    mediaKey?: string,
    fallbackDataUrl?: string,
    sizeHint?: number
  ): Promise<string | undefined> => {
    const existing = fallbackDataUrl && fallbackDataUrl.startsWith('data:') ? fallbackDataUrl : undefined;
    if (existing) {
      const approx = Math.ceil((existing.length * 3) / 4);
      if (embeddedBytes + approx <= maxEmbed) {
        embeddedBytes += approx;
        return existing;
      }
      return undefined;
    }
    if (!mediaKey) return undefined;
    const blob = await getLyricistMediaBlob(mediaKey);
    if (!blob) return undefined;
    const sz = blob.size || sizeHint || 0;
    if (sz > 0 && embeddedBytes + sz > maxEmbed) return undefined;
    try {
      const dataUrl = await blobToDataUrl(blob);
      embeddedBytes += sz || Math.ceil((dataUrl.length * 3) / 4);
      return dataUrl;
    } catch {
      return undefined;
    }
  };

  const serializedLyricists = [];
  for (const lyr of lyricists) {
    const profilePicture = lyr.profilePicture
      ? {
          fileName: lyr.profilePicture.fileName,
          mimeType: lyr.profilePicture.mimeType,
          sizeBytes: lyr.profilePicture.sizeBytes,
          vibeSummary: lyr.profilePicture.vibeSummary,
          updatedAt: lyr.profilePicture.updatedAt,
          crop: normalizeLyricistAvatarCrop(lyr.profilePicture.crop),
          dataUrl: await maybeEmbed(
            lyr.profilePicture.mediaKey,
            lyr.profilePicture.dataUrl,
            lyr.profilePicture.sizeBytes
          ),
        }
      : null;

    const audioFiles = [];
    for (const a of lyr.audioFiles || []) {
      audioFiles.push({
        id: a.id,
        title: a.title,
        fileName: a.fileName,
        mimeType: a.mimeType,
        sizeBytes: a.sizeBytes,
        durationSec: a.durationSec ?? null,
        bpmHint: a.bpmHint ?? null,
        keyHint: a.keyHint,
        transcript: a.transcript,
        vibeSummary: a.vibeSummary,
        notes: a.notes,
        createdAt: a.createdAt,
        dataUrl: await maybeEmbed(a.mediaKey, a.dataUrl, a.sizeBytes),
      });
    }

    const imageFiles = [];
    for (const im of lyr.imageFiles || []) {
      imageFiles.push({
        id: im.id,
        title: im.title,
        fileName: im.fileName,
        mimeType: im.mimeType,
        sizeBytes: im.sizeBytes,
        width: im.width ?? null,
        height: im.height ?? null,
        note: im.note || '',
        vibeSummary: im.vibeSummary,
        ocrText: im.ocrText,
        createdAt: im.createdAt,
        dataUrl: await maybeEmbed(im.mediaKey, im.dataUrl, im.sizeBytes),
      });
    }

    const videoFiles = [];
    for (const v of lyr.videoFiles || []) {
      videoFiles.push({
        id: v.id,
        title: v.title,
        fileName: v.fileName,
        mimeType: v.mimeType,
        sizeBytes: v.sizeBytes,
        durationSec: v.durationSec ?? null,
        hasAudio: v.hasAudio,
        transcript: v.transcript,
        note: v.note || '',
        vibeSummary: v.vibeSummary,
        createdAt: v.createdAt,
        dataUrl: await maybeEmbed(v.mediaKey, v.dataUrl, v.sizeBytes),
      });
    }

    serializedLyricists.push({
      id: lyr.id,
      name: lyr.name,
      personality: lyr.personality,
      styleNotes: lyr.styleNotes ?? lyr.personality,
      voiceProfile: lyr.voiceProfile || '',
      sampleLyrics: lyr.sampleLyrics || '',
      referenceLyrics: (lyr.referenceLyrics || []).map((r) => ({
        id: r.id,
        title: r.title,
        fileName: r.fileName,
        source: r.source,
        text: r.text,
        vibeSummary: r.vibeSummary,
        ocrText: r.ocrText,
        lineCount: r.lineCount,
      })),
      profilePicture,
      audioFiles,
      imageFiles,
      videoFiles,
    });
  }

  return {
    format: LYRICIST_EXPORT_FORMAT_V2,
    exportedAt: new Date().toISOString(),
    lyricists: serializedLyricists,
    ...(serializedLyricists.length === 1 ? { lyricist: serializedLyricists[0] } : {}),
    ...(sessionTrainingContext ? { sessionTrainingContext } : {}),
  };
}

export function extractRawLyricistsFromParsedJson(parsed: unknown): Record<string, unknown>[] {
  if (!parsed) return [];
  if (Array.isArray(parsed)) {
    return parsed.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'));
  }
  if (typeof parsed !== 'object') return [];
  const obj = parsed as Record<string, unknown>;
  if (Array.isArray(obj.lyricists)) {
    return obj.lyricists.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'));
  }
  if (obj.lyricist && typeof obj.lyricist === 'object') {
    return [obj.lyricist as Record<string, unknown>];
  }
  if (obj.aiData && typeof obj.aiData === 'object') {
    const ai = obj.aiData as Record<string, unknown>;
    if (Array.isArray(ai.lyricists)) {
      return ai.lyricists.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'));
    }
  }
  if (typeof obj.name === 'string' && obj.name.trim()) {
    return [obj];
  }
  return [];
}

export async function hydrateImportedLyricist(
  raw: Record<string, unknown>,
  options?: { newIdPrefix?: string; cloneMediaKeys?: boolean }
): Promise<LyricistProfileLike | null> {
  const name = String(raw?.name || '').trim().slice(0, 120);
  if (!name) return null;
  const uid = () =>
    `${options?.newIdPrefix || 'imp'}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const newLyricistId = `lyr_${uid()}`;
  const personality = String(raw?.personality ?? raw?.styleNotes ?? '').trim();

  const referenceLyrics: LyricistRefLike[] = Array.isArray(raw?.referenceLyrics)
    ? raw.referenceLyrics
        .filter((r: any) => r && (typeof r.text === 'string' || typeof r.vibeSummary === 'string'))
        .map((r: any, idx: number) => ({
          id: `lref_${uid()}_${idx}`,
          title: String(r.title || `Reference ${idx + 1}`),
          fileName: typeof r.fileName === 'string' ? r.fileName : undefined,
          source:
            r.source === 'file' || r.source === 'manual' || r.source === 'image' || r.source === 'library'
              ? r.source
              : 'manual',
          text: String(r.text || ''),
          vibeSummary: typeof r.vibeSummary === 'string' ? r.vibeSummary : undefined,
          ocrText: typeof r.ocrText === 'string' ? r.ocrText : undefined,
          imageUrl: typeof r.imageUrl === 'string' && r.imageUrl.startsWith('data:') ? r.imageUrl : undefined,
          lineCount: String(r.text || '')
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean).length,
        }))
    : [];

  let profilePicture: LyricistProfileAvatar | null = null;
  if (raw.profilePicture && typeof raw.profilePicture === 'object') {
    const pp = raw.profilePicture as Record<string, unknown>;
    let mediaKey = typeof pp.mediaKey === 'string' ? pp.mediaKey : undefined;
    const dataUrl = typeof pp.dataUrl === 'string' ? pp.dataUrl : undefined;
    if (dataUrl) {
      const blob = dataUrlToBlob(dataUrl);
      if (blob) {
        mediaKey = `${newLyricistId}::avatar::${uid()}`;
        await saveLyricistMediaBlob(mediaKey, blob);
      }
    } else if (mediaKey && options?.cloneMediaKeys) {
      const existing = await getLyricistMediaBlob(mediaKey);
      if (existing) {
        mediaKey = `${newLyricistId}::avatar::${uid()}`;
        await saveLyricistMediaBlob(mediaKey, existing);
      }
    }
    profilePicture = {
      fileName: typeof pp.fileName === 'string' ? pp.fileName : 'profile.png',
      mimeType: typeof pp.mimeType === 'string' ? pp.mimeType : 'image/png',
      sizeBytes: typeof pp.sizeBytes === 'number' ? pp.sizeBytes : undefined,
      mediaKey,
      dataUrl: dataUrl && dataUrl.length <= 220_000 ? dataUrl : undefined,
      vibeSummary: typeof pp.vibeSummary === 'string' ? pp.vibeSummary : undefined,
      updatedAt: typeof pp.updatedAt === 'string' ? pp.updatedAt : new Date().toISOString(),
      crop: normalizeLyricistAvatarCrop(pp.crop),
    };
  }

  const audioFiles: LyricistAudioItem[] = [];
  if (Array.isArray(raw.audioFiles)) {
    for (let i = 0; i < raw.audioFiles.length; i++) {
      const a = raw.audioFiles[i] as Record<string, unknown>;
      if (!a || typeof a !== 'object') continue;
      let mediaKey = typeof a.mediaKey === 'string' ? a.mediaKey : undefined;
      const dataUrl = typeof a.dataUrl === 'string' ? a.dataUrl : undefined;
      if (dataUrl) {
        const blob = dataUrlToBlob(dataUrl);
        if (blob) {
          mediaKey = `${newLyricistId}::audio::${uid()}_${i}`;
          await saveLyricistMediaBlob(mediaKey, blob);
        }
      } else if (mediaKey && options?.cloneMediaKeys) {
        const existing = await getLyricistMediaBlob(mediaKey);
        if (existing) {
          mediaKey = `${newLyricistId}::audio::${uid()}_${i}`;
          await saveLyricistMediaBlob(mediaKey, existing);
        }
      }
      audioFiles.push({
        id: `laud_${uid()}_${i}`,
        title: String(a.title || a.fileName || `Audio ${i + 1}`),
        fileName: String(a.fileName || a.title || `audio_${i + 1}`),
        mimeType: String(a.mimeType || 'audio/mpeg'),
        sizeBytes: typeof a.sizeBytes === 'number' ? a.sizeBytes : undefined,
        durationSec: typeof a.durationSec === 'number' ? a.durationSec : null,
        bpmHint: typeof a.bpmHint === 'number' ? a.bpmHint : null,
        keyHint: typeof a.keyHint === 'string' ? a.keyHint : undefined,
        transcript: typeof a.transcript === 'string' ? a.transcript : undefined,
        vibeSummary: typeof a.vibeSummary === 'string' ? a.vibeSummary : undefined,
        notes: typeof a.notes === 'string' ? a.notes : undefined,
        createdAt: typeof a.createdAt === 'string' ? a.createdAt : new Date().toISOString(),
        mediaKey,
      });
    }
  }

  const imageFiles: LyricistImageItem[] = [];
  if (Array.isArray(raw.imageFiles)) {
    for (let i = 0; i < raw.imageFiles.length; i++) {
      const im = raw.imageFiles[i] as Record<string, unknown>;
      if (!im || typeof im !== 'object') continue;
      let mediaKey = typeof im.mediaKey === 'string' ? im.mediaKey : undefined;
      const dataUrl = typeof im.dataUrl === 'string' ? im.dataUrl : undefined;
      if (dataUrl) {
        const blob = dataUrlToBlob(dataUrl);
        if (blob) {
          mediaKey = `${newLyricistId}::image::${uid()}_${i}`;
          await saveLyricistMediaBlob(mediaKey, blob);
        }
      } else if (mediaKey && options?.cloneMediaKeys) {
        const existing = await getLyricistMediaBlob(mediaKey);
        if (existing) {
          mediaKey = `${newLyricistId}::image::${uid()}_${i}`;
          await saveLyricistMediaBlob(mediaKey, existing);
        }
      }
      imageFiles.push({
        id: `limg_${uid()}_${i}`,
        title: String(im.title || im.fileName || `Image ${i + 1}`),
        fileName: String(im.fileName || im.title || `image_${i + 1}`),
        mimeType: String(im.mimeType || 'image/png'),
        sizeBytes: typeof im.sizeBytes === 'number' ? im.sizeBytes : undefined,
        width: typeof im.width === 'number' ? im.width : null,
        height: typeof im.height === 'number' ? im.height : null,
        note: typeof im.note === 'string' ? im.note : '',
        vibeSummary: typeof im.vibeSummary === 'string' ? im.vibeSummary : undefined,
        ocrText: typeof im.ocrText === 'string' ? im.ocrText : undefined,
        createdAt: typeof im.createdAt === 'string' ? im.createdAt : new Date().toISOString(),
        mediaKey,
      });
    }
  }

  const videoFiles: LyricistVideoItem[] = [];
  if (Array.isArray(raw.videoFiles)) {
    for (let i = 0; i < raw.videoFiles.length; i++) {
      const v = raw.videoFiles[i] as Record<string, unknown>;
      if (!v || typeof v !== 'object') continue;
      let mediaKey = typeof v.mediaKey === 'string' ? v.mediaKey : undefined;
      const dataUrl = typeof v.dataUrl === 'string' ? v.dataUrl : undefined;
      if (dataUrl) {
        const blob = dataUrlToBlob(dataUrl);
        if (blob) {
          mediaKey = `${newLyricistId}::video::${uid()}_${i}`;
          await saveLyricistMediaBlob(mediaKey, blob);
        }
      } else if (mediaKey && options?.cloneMediaKeys) {
        const existing = await getLyricistMediaBlob(mediaKey);
        if (existing) {
          mediaKey = `${newLyricistId}::video::${uid()}_${i}`;
          await saveLyricistMediaBlob(mediaKey, existing);
        }
      }
      videoFiles.push({
        id: `lvid_${uid()}_${i}`,
        title: String(v.title || v.fileName || `Video ${i + 1}`),
        fileName: String(v.fileName || v.title || `video_${i + 1}`),
        mimeType: String(v.mimeType || 'video/mp4'),
        sizeBytes: typeof v.sizeBytes === 'number' ? v.sizeBytes : undefined,
        durationSec: typeof v.durationSec === 'number' ? v.durationSec : null,
        hasAudio: typeof v.hasAudio === 'boolean' ? v.hasAudio : undefined,
        transcript: typeof v.transcript === 'string' ? v.transcript : undefined,
        note: typeof v.note === 'string' ? v.note : '',
        vibeSummary: typeof v.vibeSummary === 'string' ? v.vibeSummary : undefined,
        createdAt: typeof v.createdAt === 'string' ? v.createdAt : new Date().toISOString(),
        mediaKey,
      });
    }
  }

  const sampleLyrics =
    String(raw?.sampleLyrics || '').trim() ||
    referenceLyrics
      .map((r) => String(r.text || '').trim())
      .filter(Boolean)
      .join('\n\n')
      .trim();

  return {
    id: newLyricistId,
    name,
    personality,
    styleNotes: personality,
    voiceProfile: String(raw?.voiceProfile || '').trim(),
    sampleLyrics,
    referenceLyrics,
    profilePicture,
    audioFiles,
    imageFiles,
    videoFiles,
  };
}

/**
 * Builds a complete, model-agnostic multimodal Lyricist Profile context for ALL active Lyricists.
 * Works identically with any current or future AI model (cloud or local).
 */
export async function buildLyricistMultimodalContext(
  activeLyricists: LyricistProfileLike[],
  options?: {
    includeInlineMedia?: boolean;
    maxTotalInlineBase64Chars?: number;
    maxSingleItemBase64Chars?: number;
  }
): Promise<LyricistMultimodalContextResult> {
  const includeInline = options?.includeInlineMedia !== false;
  const maxTotalChars = options?.maxTotalInlineBase64Chars ?? 9_000_000;
  const maxSingleChars = options?.maxSingleItemBase64Chars ?? 3_800_000;
  const inlineParts: LyricistMultimodalInlinePart[] = [];
  let usedChars = 0;

  let lyricsRefCount = 0;
  let audioCount = 0;
  let imageCount = 0;
  let videoCount = 0;
  let avatarCount = 0;

  const tryPushInline = async (
    kind: 'image' | 'audio' | 'video',
    lyricistName: string,
    label: string,
    mediaKey?: string,
    fallbackDataUrl?: string,
    fallbackMime?: string,
    note?: string
  ): Promise<boolean> => {
    if (!includeInline || usedChars >= maxTotalChars) return false;
    const dataUrl = await getLyricistMediaDataUrl(mediaKey, fallbackDataUrl);
    if (!dataUrl) return false;
    const parsed = extractBase64FromDataUrl(dataUrl);
    if (!parsed) return false;
    const mime = parsed.mimeType || fallbackMime || (kind === 'image' ? 'image/jpeg' : kind === 'audio' ? 'audio/mpeg' : 'video/mp4');
    if (parsed.base64.length > maxSingleChars) return false;
    if (usedChars + parsed.base64.length > maxTotalChars) return false;
    inlineParts.push({
      kind,
      lyricistName,
      label,
      mimeType: mime,
      base64: parsed.base64,
      note,
    });
    usedChars += parsed.base64.length;
    return true;
  };

  if (!activeLyricists.length) {
    return {
      promptText: '',
      inlineParts: [],
      stats: { lyricistCount: 0, lyricsRefCount: 0, audioCount: 0, imageCount: 0, videoCount: 0, avatarCount: 0 },
    };
  }

  const sections: string[] = [
    `MULTIMODAL LYRICIST PROFILE SYNTHESIS DIRECTIVE (${activeLyricists.length} ACTIVE LYRICIST${activeLyricists.length === 1 ? '' : 'S'}):`,
    'Carefully synthesize EVERYTHING attached for every active Lyricist profile — Name, full Personality, Profile Picture appearance (face, style, gender/age presentation, visual identity), Reference Lyrics, Audio files (sound, vocals, tempo, mood, transcripts), Images + per-image user Notes, and Videos (visual theme, audio transcript, notes). Understand who each Lyricist is completely and collaborate in 100% accurate alignment with the current session.',
  ];

  for (let idx = 0; idx < activeLyricists.length; idx++) {
    const lyr = activeLyricists[idx];
    const lines: string[] = [
      `=== ACTIVE LYRICIST ${idx + 1} OF ${activeLyricists.length}: ${lyr.name} ===`,
    ];

    if (lyr.personality?.trim()) {
      lines.push(`PERSONALITY, RULES & IDENTITY (FULL):\n${lyr.personality.trim()}`);
    }

    if (lyr.profilePicture) {
      avatarCount++;
      const attached = await tryPushInline(
        'image',
        lyr.name,
        `${lyr.name} Profile Picture`,
        lyr.profilePicture.mediaKey,
        lyr.profilePicture.dataUrl,
        lyr.profilePicture.mimeType || 'image/jpeg',
        `Profile picture representing what ${lyr.name} looks like`
      );
      const normCrop = normalizeLyricistAvatarCrop(lyr.profilePicture.crop);
      const cropNote =
        normCrop.zoom > 1.001
          ? ` | Crop: ${normCrop.zoom.toFixed(2)}x (panX=${normCrop.panX.toFixed(3)}, panY=${normCrop.panY.toFixed(3)})`
          : '';
      lines.push(
        `PROFILE PICTURE: ${lyr.profilePicture.fileName || 'avatar'}${lyr.profilePicture.vibeSummary ? ` | Vibe: ${lyr.profilePicture.vibeSummary}` : ''}${cropNote}${attached ? ' [Inline image attached for visual identity]' : ''}`
      );
    }

    const refs = lyr.referenceLyrics || [];
    if (refs.length > 0) {
      lyricsRefCount += refs.length;
      const refBlocks = refs
        .map((r, rIdx) => {
          const text = String(r.text || r.ocrText || '').trim();
          return `  [Lyrics #${rIdx + 1}: ${r.title || 'Reference'}]\n${text}`;
        })
        .join('\n\n');
      lines.push(`REFERENCE LYRICS (${refs.length}):\n${refBlocks}`);
    } else if (lyr.sampleLyrics?.trim()) {
      lines.push(`REFERENCE LYRICS:\n${lyr.sampleLyrics.trim()}`);
    }

    const audios = lyr.audioFiles || [];
    if (audios.length > 0) {
      audioCount += audios.length;
      const audioLines: string[] = [];
      for (let aIdx = 0; aIdx < audios.length; aIdx++) {
        const a = audios[aIdx];
        const attached = await tryPushInline(
          'audio',
          lyr.name,
          `${lyr.name} Audio #${aIdx + 1}: ${a.title || a.fileName}`,
          a.mediaKey,
          a.dataUrl,
          a.mimeType || 'audio/mpeg',
          a.notes || a.transcript
        );
        const meta = [
          a.mimeType || '',
          a.durationSec ? formatMediaDuration(a.durationSec) : '',
          a.bpmHint ? `${a.bpmHint} BPM` : '',
          a.keyHint || '',
          a.vibeSummary ? `Vibe: ${a.vibeSummary}` : '',
        ]
          .filter(Boolean)
          .join(' | ');
        audioLines.push(
          [
            `  - Audio #${aIdx + 1}: "${a.title || a.fileName}" (${meta || 'audio'})${attached ? ' [Inline audio attached]' : ''}`,
            a.transcript?.trim() ? `    Transcript / Sung Words:\n    ${a.transcript.trim()}` : '',
            a.notes?.trim() ? `    Notes: ${a.notes.trim()}` : '',
          ]
            .filter(Boolean)
            .join('\n')
        );
      }
      lines.push(`AUDIO FILES (${audios.length}):\n${audioLines.join('\n')}`);
    }

    const images = lyr.imageFiles || [];
    if (images.length > 0) {
      imageCount += images.length;
      const imgLines: string[] = [];
      for (let iIdx = 0; iIdx < images.length; iIdx++) {
        const im = images[iIdx];
        const attached = await tryPushInline(
          'image',
          lyr.name,
          `${lyr.name} Image #${iIdx + 1}: ${im.title || im.fileName}`,
          im.mediaKey,
          im.dataUrl,
          im.mimeType || 'image/jpeg',
          im.note || im.vibeSummary
        );
        const dims = im.width && im.height ? `${im.width}x${im.height}` : '';
        imgLines.push(
          [
            `  - Image #${iIdx + 1}: "${im.title || im.fileName}"${dims ? ` (${dims})` : ''}${attached ? ' [Inline image attached]' : ''}`,
            im.note?.trim() ? `    User Note for AI: ${im.note.trim()}` : '',
            im.vibeSummary?.trim() ? `    Visual Vibe: ${im.vibeSummary.trim()}` : '',
            im.ocrText?.trim() ? `    Detected Text: ${im.ocrText.trim()}` : '',
          ]
            .filter(Boolean)
            .join('\n')
        );
      }
      lines.push(`IMAGES (${images.length}):\n${imgLines.join('\n')}`);
    }

    const videos = lyr.videoFiles || [];
    if (videos.length > 0) {
      videoCount += videos.length;
      const vidLines: string[] = [];
      for (let vIdx = 0; vIdx < videos.length; vIdx++) {
        const v = videos[vIdx];
        const attached = await tryPushInline(
          'video',
          lyr.name,
          `${lyr.name} Video #${vIdx + 1}: ${v.title || v.fileName}`,
          v.mediaKey,
          v.dataUrl,
          v.mimeType || 'video/mp4',
          v.note || v.transcript
        );
        const meta = [
          v.mimeType || '',
          v.durationSec ? formatMediaDuration(v.durationSec) : '',
          v.hasAudio === false ? 'Silent video' : 'Includes audio',
          v.vibeSummary ? `Vibe: ${v.vibeSummary}` : '',
        ]
          .filter(Boolean)
          .join(' | ');
        vidLines.push(
          [
            `  - Video #${vIdx + 1}: "${v.title || v.fileName}" (${meta || 'video'})${attached ? ' [Inline video attached]' : ''}`,
            v.transcript?.trim() ? `    Video Audio Transcript:\n    ${v.transcript.trim()}` : '',
            v.note?.trim() ? `    User Note for AI: ${v.note.trim()}` : '',
          ]
            .filter(Boolean)
            .join('\n')
        );
      }
      lines.push(`VIDEOS (${videos.length}):\n${vidLines.join('\n')}`);
    }

    if (lyr.voiceProfile?.trim() && lyr.voiceProfile.trim() !== lyr.personality?.trim()) {
      lines.push(`DERIVED STYLE SNAPSHOT: ${lyr.voiceProfile.trim()}`);
    }

    sections.push(lines.join('\n'));
  }

  return {
    promptText: sections.join('\n\n'),
    inlineParts,
    stats: {
      lyricistCount: activeLyricists.length,
      lyricsRefCount,
      audioCount,
      imageCount,
      videoCount,
      avatarCount,
    },
  };
}
