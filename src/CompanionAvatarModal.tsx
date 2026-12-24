import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AudioWaveform, Palette, Trash2, User, X } from 'lucide-react';

export interface CompanionAvatarCrop {
  zoom: number;
  panX: number;
  panY: number;
}

export interface CompanionAvatarData {
  dataUrl: string | null;
  /** Persistent IndexedDB blob key for full-quality instant display across reloads */
  mediaKey?: string;
  /** Runtime-only object URL (never persisted to localStorage) */
  previewUrl?: string | null;
  fileName?: string;
  crop: CompanionAvatarCrop;
  /** Only for AI avatar: custom background hex color (null = default white #e4e4e7 matching Start Voice) */
  color?: string | null;
  /** Only for AI avatar: custom center waveform icon hex color (null = smart contrast against background) */
  iconColor?: string | null;
}

export interface CompanionAvatarsConfig {
  user: CompanionAvatarData;
  ai: CompanionAvatarData;
}

export const COMPANION_AVATARS_STORAGE_KEY = 'songwriter_companion_avatars_v1';
const COMPANION_AVATAR_IDB_NAME = 'songwriter_companion_avatar_media_v1';
const COMPANION_AVATAR_IDB_STORE = 'avatars';

export const DEFAULT_COMPANION_AVATARS: CompanionAvatarsConfig = {
  user: {
    dataUrl: null,
    crop: { zoom: 1, panX: 0, panY: 0 },
  },
  ai: {
    dataUrl: null,
    crop: { zoom: 1, panX: 0, panY: 0 },
    color: null, // null => default white (#e4e4e7) matching Start Voice circle button
    iconColor: null, // null => dark (#09090b) on light bg / white on dark bg
  },
};

// Runtime blob URL cache so re-renders & modal open/close stay 100% instant
const blobUrlCache = new Map<string, string>();

function openAvatarIdb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') {
        resolve(null);
        return;
      }
      const req = indexedDB.open(COMPANION_AVATAR_IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(COMPANION_AVATAR_IDB_STORE)) {
          db.createObjectStore(COMPANION_AVATAR_IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function saveCompanionAvatarBlob(mediaKey: string, blob: Blob): Promise<void> {
  const db = await openAvatarIdb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(COMPANION_AVATAR_IDB_STORE, 'readwrite');
      tx.objectStore(COMPANION_AVATAR_IDB_STORE).put(blob, mediaKey);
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

async function loadCompanionAvatarBlobUrl(mediaKey?: string): Promise<string | null> {
  if (!mediaKey) return null;
  const cached = blobUrlCache.get(mediaKey);
  if (cached) return cached;
  const db = await openAvatarIdb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(COMPANION_AVATAR_IDB_STORE, 'readonly');
      const req = tx.objectStore(COMPANION_AVATAR_IDB_STORE).get(mediaKey);
      req.onsuccess = () => {
        db.close();
        const blob = req.result;
        if (blob instanceof Blob && blob.size > 0) {
          const url = URL.createObjectURL(blob);
          blobUrlCache.set(mediaKey, url);
          resolve(url);
        } else {
          resolve(null);
        }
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

async function deleteCompanionAvatarBlob(mediaKey?: string): Promise<void> {
  if (!mediaKey) return;
  const cached = blobUrlCache.get(mediaKey);
  if (cached) {
    blobUrlCache.delete(mediaKey);
    setTimeout(() => {
      try {
        URL.revokeObjectURL(cached);
      } catch {}
    }, 400);
  }
  const db = await openAvatarIdb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(COMPANION_AVATAR_IDB_STORE, 'readwrite');
      tx.objectStore(COMPANION_AVATAR_IDB_STORE).delete(mediaKey);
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

export async function hydrateCompanionAvatarUrls(
  cfg: CompanionAvatarsConfig
): Promise<CompanionAvatarsConfig> {
  const [userUrl, aiUrl] = await Promise.all([
    cfg.user.mediaKey ? loadCompanionAvatarBlobUrl(cfg.user.mediaKey) : Promise.resolve(null),
    cfg.ai.mediaKey ? loadCompanionAvatarBlobUrl(cfg.ai.mediaKey) : Promise.resolve(null),
  ]);
  const nextUser = userUrl ? { ...cfg.user, previewUrl: userUrl } : cfg.user;
  const nextAi = aiUrl ? { ...cfg.ai, previewUrl: aiUrl } : cfg.ai;
  return { user: nextUser, ai: nextAi };
}

export function getCompanionAvatarDisplayUrl(avatar?: CompanionAvatarData | null): string | null {
  if (!avatar) return null;
  if (avatar.previewUrl) return avatar.previewUrl;
  if (avatar.mediaKey) {
    const cached = blobUrlCache.get(avatar.mediaKey);
    if (cached) return cached;
  }
  if (avatar.dataUrl) return avatar.dataUrl;
  return null;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function normalizeCompanionCrop(raw?: Partial<CompanionAvatarCrop> | null): CompanionAvatarCrop {
  const zoom = clamp(Number.isFinite(Number(raw?.zoom)) ? Number(raw?.zoom) : 1, 1, 5);
  const maxPan = Math.max(0, (zoom - 1) * 50);
  const panX = clamp(Number.isFinite(Number(raw?.panX)) ? Number(raw?.panX) : 0, -maxPan, maxPan) || 0;
  const panY = clamp(Number.isFinite(Number(raw?.panY)) ? Number(raw?.panY) : 0, -maxPan, maxPan) || 0;
  return { zoom, panX, panY };
}

export function getCompanionAvatarTransform(crop?: CompanionAvatarCrop | null): string | undefined {
  const c = normalizeCompanionCrop(crop);
  if (c.zoom <= 1.001) return undefined;
  return `translate(${c.panX.toFixed(4)}%, ${c.panY.toFixed(4)}%) scale(${c.zoom})`;
}

function normalizeHex(raw: unknown): string | null {
  return typeof raw === 'string' && /^#[0-9a-f]{6}$/i.test(raw) ? raw : null;
}

export function loadCompanionAvatars(): CompanionAvatarsConfig {
  try {
    const raw = window.localStorage.getItem(COMPANION_AVATARS_STORAGE_KEY);
    if (!raw) return DEFAULT_COMPANION_AVATARS;
    const parsed = JSON.parse(raw);
    const userMediaKey = typeof parsed?.user?.mediaKey === 'string' && parsed.user.mediaKey ? parsed.user.mediaKey : undefined;
    const aiMediaKey = typeof parsed?.ai?.mediaKey === 'string' && parsed.ai.mediaKey ? parsed.ai.mediaKey : undefined;
    return {
      user: {
        dataUrl: typeof parsed?.user?.dataUrl === 'string' && parsed.user.dataUrl ? parsed.user.dataUrl : null,
        mediaKey: userMediaKey,
        previewUrl: userMediaKey ? blobUrlCache.get(userMediaKey) || null : null,
        fileName: typeof parsed?.user?.fileName === 'string' ? parsed.user.fileName : undefined,
        crop: normalizeCompanionCrop(parsed?.user?.crop),
      },
      ai: {
        dataUrl: typeof parsed?.ai?.dataUrl === 'string' && parsed.ai.dataUrl ? parsed.ai.dataUrl : null,
        mediaKey: aiMediaKey,
        previewUrl: aiMediaKey ? blobUrlCache.get(aiMediaKey) || null : null,
        fileName: typeof parsed?.ai?.fileName === 'string' ? parsed.ai.fileName : undefined,
        crop: normalizeCompanionCrop(parsed?.ai?.crop),
        color: normalizeHex(parsed?.ai?.color),
        iconColor: normalizeHex(parsed?.ai?.iconColor),
      },
    };
  } catch {
    return DEFAULT_COMPANION_AVATARS;
  }
}

function stripRuntimeFields(item: CompanionAvatarData): Omit<CompanionAvatarData, 'previewUrl'> {
  const { previewUrl: _omit, ...rest } = item;
  return rest;
}

const COMPANION_AVATAR_BC_NAME = 'songwriter_companion_avatars_sync_v1';

function broadcastCompanionAvatarUpdate(): void {
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const bc = new BroadcastChannel(COMPANION_AVATAR_BC_NAME);
      bc.postMessage({ ts: Date.now() });
      bc.close();
    }
  } catch {
    // ignore
  }
}

export function saveCompanionAvatars(cfg: CompanionAvatarsConfig): void {
  const persistable = {
    user: stripRuntimeFields(cfg.user),
    ai: stripRuntimeFields(cfg.ai),
  };
  try {
    window.localStorage.setItem(COMPANION_AVATARS_STORAGE_KEY, JSON.stringify(persistable));
  } catch {
    // If localStorage is tight, drop bulky inline dataUrl ONLY when IndexedDB mediaKey backs it
    try {
      const compact = {
        user: {
          ...persistable.user,
          dataUrl:
            persistable.user.mediaKey && persistable.user.dataUrl && persistable.user.dataUrl.length > 60_000
              ? null
              : persistable.user.dataUrl,
        },
        ai: {
          ...persistable.ai,
          dataUrl:
            persistable.ai.mediaKey && persistable.ai.dataUrl && persistable.ai.dataUrl.length > 60_000
              ? null
              : persistable.ai.dataUrl,
        },
      };
      window.localStorage.setItem(COMPANION_AVATARS_STORAGE_KEY, JSON.stringify(compact));
    } catch {
      // IndexedDB + React state still keep the avatar live
    }
  }
  try {
    window.dispatchEvent(new CustomEvent('songwriter:companion-avatars-updated', { detail: cfg }));
  } catch {
    // ignore
  }
  broadcastCompanionAvatarUpdate();
}

export function useCompanionAvatars() {
  const [avatars, setAvatars] = useState<CompanionAvatarsConfig>(() => loadCompanionAvatars());
  const avatarsRef = useRef<CompanionAvatarsConfig>(avatars);
  avatarsRef.current = avatars;

  useEffect(() => {
    let cancelled = false;
    const syncAndHydrate = async (seed?: CompanionAvatarsConfig) => {
      const base = seed || loadCompanionAvatars();
      const hydrated = await hydrateCompanionAvatarUrls(base);
      if (cancelled) return;
      avatarsRef.current = hydrated;
      setAvatars(hydrated);
    };

    void syncAndHydrate(avatarsRef.current);

    const onUpdated = (ev: Event) => {
      const detail = (ev as CustomEvent<CompanionAvatarsConfig>).detail;
      if (detail) {
        avatarsRef.current = detail;
        setAvatars(detail);
        if ((detail.user.mediaKey && !detail.user.previewUrl) || (detail.ai.mediaKey && !detail.ai.previewUrl)) {
          void syncAndHydrate(detail);
        }
      } else {
        void syncAndHydrate();
      }
    };

    const onStorage = (ev: StorageEvent) => {
      if (!ev.key || ev.key === COMPANION_AVATARS_STORAGE_KEY) {
        void syncAndHydrate();
      }
    };

    let bc: BroadcastChannel | null = null;
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        bc = new BroadcastChannel(COMPANION_AVATAR_BC_NAME);
        bc.onmessage = () => {
          void syncAndHydrate();
        };
      }
    } catch {
      bc = null;
    }

    window.addEventListener('songwriter:companion-avatars-updated', onUpdated);
    window.addEventListener('storage', onStorage);
    return () => {
      cancelled = true;
      window.removeEventListener('songwriter:companion-avatars-updated', onUpdated);
      window.removeEventListener('storage', onStorage);
      try {
        bc?.close();
      } catch {}
    };
  }, []);

  const updateAvatar = useCallback((role: 'user' | 'ai', next: CompanionAvatarData) => {
    const updated: CompanionAvatarsConfig = { ...avatarsRef.current, [role]: next };
    avatarsRef.current = updated;
    setAvatars(updated);
    saveCompanionAvatars(updated);
  }, []);

  return { avatars, updateAvatar };
}

export function isLightHexColor(hex?: string | null): boolean {
  if (!hex || !/^#[0-9a-f]{6}$/i.test(hex)) return true; // default white is light
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum >= 0.58;
}

export function resolveAiIconStroke(bgHex?: string | null, iconHex?: string | null): string {
  if (iconHex && /^#[0-9a-f]{6}$/i.test(iconHex)) return iconHex;
  return isLightHexColor(bgHex) ? '#09090b' : '#ffffff';
}

/**
 * Generates a compact thumbnail dataUrl (<= 256px) for reliable localStorage fallback
 * alongside the full-quality IndexedDB blob + instant blob: object URL.
 */
async function buildCompactAvatarDataUrl(file: File, previewObjectUrl?: string): Promise<string | null> {
  const mime = String(file.type || '').toLowerCase();
  if ((mime.includes('svg') || mime.includes('gif')) && file.size <= 140_000) {
    try {
      return await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => (typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('empty')));
        reader.onerror = () => reject(reader.error || new Error('read failed'));
        reader.readAsDataURL(file);
      });
    } catch {
      return null;
    }
  }

  const drawAndEncode = (src: CanvasImageSource, natW: number, natH: number, maxDim: number, quality: number): string | null => {
    try {
      const scale = Math.min(1, maxDim / Math.max(1, natW, natH));
      const w = Math.max(1, Math.round(Math.max(1, natW) * scale));
      const h = Math.max(1, Math.round(Math.max(1, natH) * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(src, 0, 0, w, h);
      const hasAlpha = mime.includes('png') || mime.includes('webp') || mime.includes('avif');
      if (hasAlpha) {
        const webp = canvas.toDataURL('image/webp', quality);
        if (webp.startsWith('data:image/webp') && webp.length <= 75_000) return webp;
      }
      return canvas.toDataURL('image/jpeg', quality);
    } catch {
      return null;
    }
  };

  try {
    const srcUrl = previewObjectUrl || URL.createObjectURL(file);
    const shouldRevoke = !previewObjectUrl;
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('img decode failed'));
        el.src = srcUrl;
      });
      const natW = img.naturalWidth || img.width || 256;
      const natH = img.naturalHeight || img.height || 256;
      const out1 = drawAndEncode(img, natW, natH, 256, 0.84);
      if (out1 && out1.length <= 75_000) return out1;
      return drawAndEncode(img, natW, natH, 160, 0.72);
    } finally {
      if (shouldRevoke) {
        try {
          URL.revokeObjectURL(srcUrl);
        } catch {}
      }
    }
  } catch {
    try {
      if (typeof createImageBitmap === 'function') {
        const bmp = await createImageBitmap(file);
        const out = drawAndEncode(bmp, bmp.width, bmp.height, 256, 0.8);
        bmp.close?.();
        if (out) return out;
      }
    } catch {}
    if (file.size <= 160_000) {
      try {
        return await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => (typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('empty')));
          reader.onerror = () => reject(reader.error || new Error('read failed'));
          reader.readAsDataURL(file);
        });
      } catch {}
    }
    return null;
  }
}

function isAnyImageFileLike(file: File): boolean {
  const mime = String(file.type || '').toLowerCase();
  if (mime.startsWith('image/')) return true;
  return /\.(png|jpe?g|webp|gif|svg|bmp|avif|ico|tiff?|heic|heif)$/i.test(file.name || '');
}

function hsvToRgb(h: number, s: number, v: number): [number, number, number] {
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  let r = 0;
  let g = 0;
  let b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

function rgbToHex(r: number, g: number, b: number): string {
  return (
    '#' +
    [r, g, b]
      .map((n) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0'))
      .join('')
  );
}

function hexToHsv(hex: string): { h: number; s: number; v: number } {
  const clean = /^#[0-9a-f]{6}$/i.test(hex) ? hex : '#e4e4e7';
  const r = parseInt(clean.slice(1, 3), 16) / 255;
  const g = parseInt(clean.slice(3, 5), 16) / 255;
  const b = parseInt(clean.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
    else if (max === g) h = ((b - r) / d + 2) * 60;
    else h = ((r - g) / d + 4) * 60;
  }
  const s = max === 0 ? 0 : d / max;
  return { h, s, v: max };
}

export interface CompanionAvatarCircleProps {
  role: 'user' | 'ai';
  avatar: CompanionAvatarData;
  sizeClass?: string;
  onClick?: () => void;
  title?: string;
  overrideColor?: string | null;
  overrideIconColor?: string | null;
  hideImage?: boolean;
}

export const CompanionAvatarCircle: React.FC<CompanionAvatarCircleProps> = ({
  role,
  avatar,
  sizeClass = 'w-7 h-7',
  onClick,
  title,
  overrideColor,
  overrideIconColor,
  hideImage = false,
}) => {
  const [imgFailedUrl, setImgFailedUrl] = useState<string | null>(null);
  useEffect(() => {
    setImgFailedUrl(null);
  }, [avatar?.mediaKey, avatar?.previewUrl, avatar?.dataUrl]);

  const primaryUrl = !hideImage ? getCompanionAvatarDisplayUrl(avatar) : null;
  const displayUrl =
    primaryUrl && primaryUrl === imgFailedUrl
      ? avatar?.dataUrl && avatar.dataUrl !== imgFailedUrl
        ? avatar.dataUrl
        : null
      : primaryUrl;

  const showImg = Boolean(displayUrl);
  const aiBg = role === 'ai' ? (overrideColor !== undefined ? overrideColor : avatar?.color) || '#e4e4e7' : undefined;
  const aiIcon =
    role === 'ai'
      ? resolveAiIconStroke(aiBg, overrideIconColor !== undefined ? overrideIconColor : avatar?.iconColor)
      : undefined;

  const content = showImg ? (
    <img
      src={displayUrl || ''}
      alt={role === 'ai' ? 'AI profile picture' : 'Profile picture'}
      draggable={false}
      onError={() => setImgFailedUrl(displayUrl)}
      style={{
        transform: getCompanionAvatarTransform(avatar.crop),
        transformOrigin: 'center center',
      }}
      className="w-full h-full min-w-0 min-h-0 object-cover block pointer-events-none select-none"
    />
  ) : role === 'user' ? (
    <User className="w-3.5 h-3.5 text-zinc-200" />
  ) : (
    <AudioWaveform className="w-3.5 h-3.5" style={{ color: aiIcon }} />
  );

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        title={title}
        aria-label={role === 'ai' ? 'Customize AI profile picture or color' : 'Customize profile picture'}
        style={role === 'ai' && !showImg ? { backgroundColor: aiBg } : undefined}
        className={`relative p-0 ${sizeClass} rounded-full shrink-0 flex items-center justify-center overflow-hidden cursor-pointer transition-transform hover:scale-105 ${
          role === 'user' && !showImg ? 'bg-zinc-700/90 border border-zinc-500/50' : ''
        } ${role === 'ai' && !showImg ? 'shadow-[0_2px_10px_rgba(0,0,0,0.45)]' : 'border border-zinc-600/70'}`}
      >
        {content}
      </button>
    );
  }

  return (
    <div
      style={role === 'ai' && !showImg ? { backgroundColor: aiBg } : undefined}
      className={`${sizeClass} rounded-full shrink-0 flex items-center justify-center overflow-hidden ${
        role === 'user' && !showImg ? 'bg-zinc-700/90 border border-zinc-500/50' : ''
      } ${role === 'ai' && !showImg ? 'shadow-[0_2px_10px_rgba(0,0,0,0.45)]' : 'border border-zinc-600/70'}`}
    >
      {content}
    </div>
  );
};

interface CompanionAvatarModalProps {
  role: 'user' | 'ai';
  avatar: CompanionAvatarData;
  onSave: (next: CompanionAvatarData) => void;
  onClose: () => void;
}

export const CompanionAvatarModal: React.FC<CompanionAvatarModalProps> = ({
  role,
  avatar,
  onSave,
  onClose,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const wheelCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [draft, setDraft] = useState<CompanionAvatarData>(() => ({
    ...avatar,
    crop: normalizeCompanionCrop(avatar.crop),
  }));
  const draftRef = useRef<CompanionAvatarData>(draft);
  draftRef.current = draft;
  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);
  const [imgFailedUrl, setImgFailedUrl] = useState<string | null>(null);
  useEffect(() => {
    setImgFailedUrl(null);
  }, [draft?.mediaKey, draft?.previewUrl, draft?.dataUrl]);

  const [uploadError, setUploadError] = useState<string>('');
  const [colorWheelOpen, setColorWheelOpen] = useState(false);
  const [colorTarget, setColorTarget] = useState<'bg' | 'icon'>('bg');

  const initialBgRef = useRef<string>(avatar.color || '#e4e4e7');
  const initialIconRef = useRef<string>(resolveAiIconStroke(avatar.color || '#e4e4e7', avatar.iconColor));
  const [previewBgHex, setPreviewBgHex] = useState<string>(avatar.color || '#e4e4e7');
  const [previewIconHex, setPreviewIconHex] = useState<string>(
    resolveAiIconStroke(avatar.color || '#e4e4e7', avatar.iconColor)
  );
  const [wheelHsv, setWheelHsv] = useState<{ h: number; s: number; v: number }>(() =>
    hexToHsv(avatar.color || '#e4e4e7')
  );
  const [draggingWheel, setDraggingWheel] = useState(false);
  const [isDraggingImg, setIsDraggingImg] = useState(false);
  const dragMovedJustNowRef = useRef(false);

  const dragRef = useRef<{
    active: boolean;
    moved: boolean;
    startX: number;
    startY: number;
    startPanX: number;
    startPanY: number;
    bw: number;
    bh: number;
  }>({ active: false, moved: false, startX: 0, startY: 0, startPanX: 0, startPanY: 0, bw: 400, bh: 400 });

  // Hydrate persisted IndexedDB image URL immediately when modal opens
  useEffect(() => {
    let cancelled = false;
    if (draftRef.current.mediaKey && !draftRef.current.previewUrl) {
      void loadCompanionAvatarBlobUrl(draftRef.current.mediaKey).then((url) => {
        if (!cancelled && url && draftRef.current.mediaKey) {
          const next = { ...draftRef.current, previewUrl: url };
          draftRef.current = next;
          setDraft(next);
        }
      });
    }
    return () => {
      cancelled = true;
    };
  }, []);

  const primaryDraftUrl = getCompanionAvatarDisplayUrl(draft);
  const draftDisplayUrl =
    primaryDraftUrl && primaryDraftUrl === imgFailedUrl
      ? draft.dataUrl && draft.dataUrl !== imgFailedUrl
        ? draft.dataUrl
        : null
      : primaryDraftUrl;
  const hasImage = Boolean(draftDisplayUrl);

  const switchColorTarget = useCallback(
    (nextTarget: 'bg' | 'icon') => {
      setColorTarget(nextTarget);
      const targetHex = nextTarget === 'icon' ? previewIconHex : previewBgHex;
      setWheelHsv(hexToHsv(targetHex));
    },
    [previewBgHex, previewIconHex]
  );

  // Draw full-spectrum continuous HSV Color Wheel whenever open or brightness changes
  useEffect(() => {
    if (!colorWheelOpen) return;
    const canvas = wheelCanvasRef.current;
    if (!canvas) return;
    const size = 240;
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const img = ctx.createImageData(size, size);
    const radius = size / 2;
    const data = img.data;
    const val = wheelHsv.v;

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const dx = x - radius;
        const dy = y - radius;
        const dist = Math.sqrt(dx * dx + dy * dy);
        const idx = (y * size + x) * 4;
        if (dist <= radius) {
          const sat = dist / radius;
          let angle = (Math.atan2(dy, dx) * 180) / Math.PI;
          if (angle < 0) angle += 360;
          const [r, g, b] = hsvToRgb(angle, sat, val);
          data[idx] = r;
          data[idx + 1] = g;
          data[idx + 2] = b;
          data[idx + 3] = 255;
        } else {
          data[idx + 3] = 0;
        }
      }
    }
    ctx.putImageData(img, 0, 0);
  }, [colorWheelOpen, wheelHsv.v]);

  const applyWheelHexToActiveTarget = useCallback(
    (hex: string) => {
      if (colorTarget === 'icon') {
        setPreviewIconHex(hex);
      } else {
        setPreviewBgHex(hex);
      }
    },
    [colorTarget]
  );

  const pickColorFromPointer = useCallback(
    (clientX: number, clientY: number) => {
      const canvas = wheelCanvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const radius = rect.width / 2;
      let dx = clientX - cx;
      let dy = clientY - cy;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist > radius) {
        dx = (dx / dist) * radius;
        dy = (dy / dist) * radius;
      }
      const s = clamp(dist / radius, 0, 1);
      let h = (Math.atan2(dy, dx) * 180) / Math.PI;
      if (h < 0) h += 360;
      const [r, g, b] = hsvToRgb(h, s, wheelHsv.v);
      const hex = rgbToHex(r, g, b);
      setWheelHsv((prev) => ({ ...prev, h, s }));
      applyWheelHexToActiveTarget(hex);
    },
    [wheelHsv.v, applyWheelHexToActiveTarget]
  );

  // Global drag listeners for both color wheel and image pan (persists crop even on release outside circle!)
  useEffect(() => {
    const onMove = (ev: MouseEvent) => {
      if (draggingWheel) {
        pickColorFromPointer(ev.clientX, ev.clientY);
        return;
      }
      const d = dragRef.current;
      if (d.active && getCompanionAvatarDisplayUrl(draftRef.current) && draftRef.current.crop.zoom > 1) {
        const dx = ev.clientX - d.startX;
        const dy = ev.clientY - d.startY;
        if (Math.hypot(dx, dy) > 3) {
          d.moved = true;
          dragMovedJustNowRef.current = true;
        }
        const dxPct = (dx / Math.max(1, d.bw)) * 100;
        const dyPct = (dy / Math.max(1, d.bh)) * 100;
        const nextCrop = normalizeCompanionCrop({
          zoom: draftRef.current.crop.zoom,
          panX: d.startPanX + dxPct,
          panY: d.startPanY + dyPct,
        });
        const next = { ...draftRef.current, crop: nextCrop };
        draftRef.current = next;
        setDraft(next);
      }
    };
    const onTouchMove = (ev: TouchEvent) => {
      const d = dragRef.current;
      if (!d.active || !ev.touches.length || !getCompanionAvatarDisplayUrl(draftRef.current) || draftRef.current.crop.zoom <= 1) return;
      ev.preventDefault();
      const t = ev.touches[0];
      const dx = t.clientX - d.startX;
      const dy = t.clientY - d.startY;
      if (Math.hypot(dx, dy) > 3) {
        d.moved = true;
        dragMovedJustNowRef.current = true;
      }
      const dxPct = (dx / Math.max(1, d.bw)) * 100;
      const dyPct = (dy / Math.max(1, d.bh)) * 100;
      const nextCrop = normalizeCompanionCrop({
        zoom: draftRef.current.crop.zoom,
        panX: d.startPanX + dxPct,
        panY: d.startPanY + dyPct,
      });
      const next = { ...draftRef.current, crop: nextCrop };
      draftRef.current = next;
      setDraft(next);
    };
    const onUp = () => {
      if (draggingWheel) setDraggingWheel(false);
      if (dragRef.current.active) {
        const didMove = dragRef.current.moved;
        dragRef.current.active = false;
        dragRef.current.moved = false;
        setIsDraggingImg(false);
        if (didMove) {
          setTimeout(() => {
            dragMovedJustNowRef.current = false;
          }, 80);
        }
        if (getCompanionAvatarDisplayUrl(draftRef.current)) {
          onSave(draftRef.current);
        }
      }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('touchmove', onTouchMove, { passive: false });
    window.addEventListener('touchend', onUp);
    window.addEventListener('touchcancel', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('touchmove', onTouchMove);
      window.removeEventListener('touchend', onUp);
      window.removeEventListener('touchcancel', onUp);
    };
  }, [draggingWheel, pickColorFromPointer, onSave]);

  const handleConfirmColor = useCallback(() => {
    const oldMediaKey = draftRef.current.mediaKey;
    if (oldMediaKey) void deleteCompanionAvatarBlob(oldMediaKey);
    const next: CompanionAvatarData = {
      dataUrl: null,
      mediaKey: undefined,
      previewUrl: null,
      fileName: undefined,
      color: previewBgHex,
      iconColor: previewIconHex,
      crop: { zoom: 1, panX: 0, panY: 0 },
    };
    draftRef.current = next;
    setDraft(next);
    onSave(next);
    setColorWheelOpen(false);
  }, [previewBgHex, previewIconHex, onSave]);

  const handleCancelColor = useCallback(() => {
    setPreviewBgHex(initialBgRef.current);
    setPreviewIconHex(initialIconRef.current);
    setWheelHsv(hexToHsv(initialBgRef.current));
    setColorWheelOpen(false);
  }, []);

  const handleLockAndClose = useCallback(() => {
    if (getCompanionAvatarDisplayUrl(draftRef.current)) {
      onSave(draftRef.current);
    }
    onClose();
  }, [onSave, onClose]);

  // Keyboard Enter locks in crop (exact Create a Lyricist parity!) or confirms color wheel; Escape closes
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        if (colorWheelOpen) handleCancelColor();
        else handleLockAndClose();
      } else if (ev.key === 'Enter') {
        if (colorWheelOpen) {
          ev.preventDefault();
          handleConfirmColor();
        } else if (getCompanionAvatarDisplayUrl(draftRef.current)) {
          ev.preventDefault();
          handleLockAndClose();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [colorWheelOpen, handleConfirmColor, handleCancelColor, handleLockAndClose]);

  const handleFileChange = async (file: File | null) => {
    if (!file) return;
    if (!isAnyImageFileLike(file)) {
      setUploadError('Please select a valid image file.');
      return;
    }
    setUploadError('');
    setImgFailedUrl(null);
    const oldMediaKey = draftRef.current.mediaKey;
    const mediaKey = `companion_${role}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    const previewUrl = URL.createObjectURL(file);
    blobUrlCache.set(mediaKey, previewUrl);

    // 1. Display immediately at 0ms — exact same instant UX as Create a Lyricist!
    const immediateNext: CompanionAvatarData = {
      dataUrl: null,
      mediaKey,
      previewUrl,
      fileName: file.name,
      crop: { zoom: 1, panX: 0, panY: 0 },
      color: role === 'ai' ? draftRef.current.color ?? null : undefined,
      iconColor: role === 'ai' ? draftRef.current.iconColor ?? null : undefined,
    };
    draftRef.current = immediateNext;
    setDraft(immediateNext);
    onSave(immediateNext);

    if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }

    // 2. Persist full raw blob in IndexedDB + compact thumbnail in localStorage in background
    void saveCompanionAvatarBlob(mediaKey, file);
    if (oldMediaKey && oldMediaKey !== mediaKey) {
      void deleteCompanionAvatarBlob(oldMediaKey);
    }
    try {
      const thumbDataUrl = await buildCompactAvatarDataUrl(file, previewUrl);
      if (thumbDataUrl) {
        if (isMountedRef.current && draftRef.current.mediaKey === mediaKey) {
          const enriched: CompanionAvatarData = {
            ...draftRef.current,
            dataUrl: thumbDataUrl,
          };
          draftRef.current = enriched;
          setDraft(enriched);
          onSave(enriched);
        } else {
          const latest = loadCompanionAvatars();
          if (latest[role]?.mediaKey === mediaKey && !latest[role].dataUrl) {
            saveCompanionAvatars({
              ...latest,
              [role]: { ...latest[role], dataUrl: thumbDataUrl },
            });
          }
        }
      }
    } catch {
      // IndexedDB blob + live blob URL already keep the image displayed
    }
  };

  const handleRemoveImage = () => {
    const oldMediaKey = draftRef.current.mediaKey;
    if (oldMediaKey) {
      void deleteCompanionAvatarBlob(oldMediaKey);
    }
    setImgFailedUrl(null);
    const next: CompanionAvatarData = {
      dataUrl: null,
      mediaKey: undefined,
      previewUrl: null,
      fileName: undefined,
      crop: { zoom: 1, panX: 0, panY: 0 },
      color: role === 'ai' ? draftRef.current.color ?? null : undefined,
      iconColor: role === 'ai' ? draftRef.current.iconColor ?? null : undefined,
    };
    draftRef.current = next;
    setDraft(next);
    onSave(next);
  };

  const handleResetCrop = () => {
    const next: CompanionAvatarData = {
      ...draftRef.current,
      crop: { zoom: 1, panX: 0, panY: 0 },
    };
    draftRef.current = next;
    setDraft(next);
    onSave(next);
  };

  const applyWheelZoom = useCallback(
    (deltaY: number) => {
      if (!Number.isFinite(deltaY) || deltaY === 0) return;
      if (!getCompanionAvatarDisplayUrl(draftRef.current) || colorWheelOpen) return;
      const cur = draftRef.current.crop;
      const step = Math.min(0.35, Math.max(0.08, Math.abs(deltaY) * 0.0015));
      const candidateZoom = deltaY < 0 ? cur.zoom * (1 + step) : cur.zoom / (1 + step);
      const nextZoom = deltaY > 0 && candidateZoom <= 1.03 ? 1 : candidateZoom;
      const nextCrop = normalizeCompanionCrop({
        zoom: nextZoom,
        panX: cur.panX,
        panY: cur.panY,
      });
      const next = { ...draftRef.current, crop: nextCrop };
      draftRef.current = next;
      setDraft(next);
      onSave(next);
    },
    [colorWheelOpen, onSave]
  );
  const applyWheelZoomRef = useRef(applyWheelZoom);
  applyWheelZoomRef.current = applyWheelZoom;

  // Non-passive wheel listener matching Create a Lyricist for crisp mouse-wheel zoom without passive warnings
  useEffect(() => {
    const stageEl = stageRef.current;
    if (!stageEl) return;
    const onWheel = (ev: WheelEvent) => {
      if (!getCompanionAvatarDisplayUrl(draftRef.current) || colorWheelOpen) return;
      ev.preventDefault();
      ev.stopPropagation();
      applyWheelZoomRef.current(ev.deltaY);
    };
    stageEl.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      stageEl.removeEventListener('wheel', onWheel);
    };
  }, [colorWheelOpen, hasImage]);

  const effectivePreviewBg = role === 'ai' ? (colorWheelOpen ? previewBgHex : draft.color || '#e4e4e7') : undefined;
  const effectivePreviewIcon =
    role === 'ai'
      ? colorWheelOpen
        ? previewIconHex
        : resolveAiIconStroke(effectivePreviewBg, draft.iconColor)
      : undefined;

  // Color wheel indicator coordinates
  const wheelAngleRad = (wheelHsv.h * Math.PI) / 180;
  const dotX = 50 + Math.cos(wheelAngleRad) * wheelHsv.s * 50;
  const dotY = 50 + Math.sin(wheelAngleRad) * wheelHsv.s * 50;
  const activeHex = colorTarget === 'icon' ? previewIconHex : previewBgHex;

  return createPortal(
    <div
      onClick={(e) => {
        e.stopPropagation();
        if (dragMovedJustNowRef.current) return;
        if (colorWheelOpen) handleCancelColor();
        else handleLockAndClose();
      }}
      className="fixed inset-0 z-[10080] bg-black flex flex-col items-center justify-between px-6 py-6 sm:py-9 select-none"
      role="dialog"
      aria-modal="true"
      aria-label={role === 'ai' ? 'AI Profile Picture & Color Wheel' : 'Profile Picture Circle Crop Preview'}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*,.*"
        className="hidden"
        data-testid={`companion-avatar-file-${role}`}
        onChange={(e) => {
          const f = e.target.files?.[0] || null;
          void handleFileChange(f);
          e.target.value = '';
        }}
      />

      {/* Top header matching Lyricist fullscreen avatar modal */}
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[min(64vh,84vw)] shrink-0 flex items-center justify-between gap-3"
      >
        <span className="text-sm font-bold text-zinc-50 truncate">
          {role === 'ai' ? 'AI Profile Picture' : 'Profile Picture'}
        </span>
        <div className="flex items-center gap-2 shrink-0">
          {hasImage && !colorWheelOpen && (
            <span className="text-[11px] font-medium text-zinc-300 tabular-nums">
              {draft.crop.zoom.toFixed(2)}x
            </span>
          )}
          {hasImage && !colorWheelOpen && draft.crop.zoom > 1.001 && (
            <button
              type="button"
              data-avatar-action="reset"
              onClick={handleResetCrop}
              className="h-7 px-3 leading-none rounded-full border border-zinc-700 bg-[#1f1f24] hover:border-zinc-500 text-[11px] font-semibold text-zinc-200 inline-flex items-center justify-center cursor-pointer"
            >
              Reset
            </button>
          )}
          <button
            type="button"
            aria-label="Close profile picture viewer"
            onClick={() => {
              if (colorWheelOpen) handleCancelColor();
              else handleLockAndClose();
            }}
            className="w-7 h-7 p-0 leading-none rounded-full text-zinc-200 hover:text-white hover:bg-zinc-800 flex items-center justify-center cursor-pointer transition-colors"
          >
            <X className="w-4 h-4 block shrink-0" />
          </button>
        </div>
      </div>

      {/* Center stage: Live Circle Avatar + optional Advanced Dual-Target Color Wheel (clicking OUTSIDE circle locks & closes) */}
      <div className="flex-1 min-h-0 flex flex-col md:flex-row items-center justify-center gap-8 w-full py-6">
        <div className="flex flex-col items-center gap-3">
          <div
            ref={stageRef}
            role={!hasImage && !colorWheelOpen ? 'button' : undefined}
            tabIndex={!hasImage && !colorWheelOpen ? 0 : undefined}
            aria-label={!hasImage && !colorWheelOpen ? 'Upload Image' : colorWheelOpen ? 'Select Circle Background Color' : undefined}
            data-testid="ai-avatar-circle-bg-target"
            onClick={(e) => {
              e.stopPropagation();
              if (colorWheelOpen && role === 'ai') {
                switchColorTarget('bg');
                return;
              }
              if (!hasImage && !colorWheelOpen) {
                fileInputRef.current?.click();
              }
            }}
            onKeyDown={(e) => {
              if (!hasImage && !colorWheelOpen && (e.key === 'Enter' || e.key === ' ')) {
                e.preventDefault();
                e.stopPropagation();
                fileInputRef.current?.click();
              }
            }}
            onMouseDown={(e) => {
              if (e.button !== 0 || !hasImage || colorWheelOpen) return;
              e.stopPropagation();
              const rect = stageRef.current?.getBoundingClientRect();
              dragRef.current = {
                active: true,
                moved: false,
                startX: e.clientX,
                startY: e.clientY,
                startPanX: draftRef.current.crop.panX,
                startPanY: draftRef.current.crop.panY,
                bw: rect && rect.width > 0 ? rect.width : 400,
                bh: rect && rect.height > 0 ? rect.height : 400,
              };
              if (draftRef.current.crop.zoom > 1) setIsDraggingImg(true);
            }}
            onMouseUp={() => {
              if (dragRef.current.active && getCompanionAvatarDisplayUrl(draftRef.current)) {
                onSave(draftRef.current);
              }
            }}
            onTouchStart={(e) => {
              if (!e.touches.length || !hasImage || colorWheelOpen) return;
              e.stopPropagation();
              const rect = stageRef.current?.getBoundingClientRect();
              dragRef.current = {
                active: true,
                moved: false,
                startX: e.touches[0].clientX,
                startY: e.touches[0].clientY,
                startPanX: draftRef.current.crop.panX,
                startPanY: draftRef.current.crop.panY,
                bw: rect && rect.width > 0 ? rect.width : 400,
                bh: rect && rect.height > 0 ? rect.height : 400,
              };
              if (draftRef.current.crop.zoom > 1) setIsDraggingImg(true);
            }}
            style={
              role === 'ai' && (colorWheelOpen || !hasImage)
                ? { backgroundColor: effectivePreviewBg }
                : undefined
            }
            className={`avatar-circle-stage relative aspect-square ${
              colorWheelOpen ? 'w-[min(36vh,46vw)] h-[min(36vh,46vw)]' : 'w-[min(50vh,60vw)] h-[min(50vh,60vw)]'
            } shrink-0 rounded-full border-2 ${
              colorWheelOpen && role === 'ai' && colorTarget === 'bg'
                ? 'border-zinc-400'
                : 'border-zinc-500/70'
            } ${
              role === 'user' || (hasImage && !colorWheelOpen) ? 'bg-zinc-950' : ''
            } overflow-hidden shadow-[0_0_0_1px_rgba(255,255,255,0.12),0_20px_60px_rgba(0,0,0,0.75)] flex items-center justify-center touch-none transition-colors ${
              hasImage && !colorWheelOpen
                ? draft.crop.zoom > 1
                  ? isDraggingImg
                    ? 'cursor-grabbing'
                    : 'cursor-grab'
                  : 'cursor-zoom-in'
                : 'cursor-pointer hover:border-zinc-300'
            }`}
          >
            {hasImage && !colorWheelOpen ? (
              <img
                src={draftDisplayUrl || ''}
                alt={role === 'ai' ? 'AI Profile Picture' : 'Profile Picture'}
                draggable={false}
                onError={() => setImgFailedUrl(draftDisplayUrl)}
                style={{
                  transform: getCompanionAvatarTransform(draft.crop),
                  transformOrigin: 'center center',
                }}
                className="w-full h-full object-cover pointer-events-none select-none block"
              />
            ) : role === 'user' ? (
              <User className="w-20 h-20 text-zinc-500" />
            ) : (
              <button
                type="button"
                data-testid="ai-avatar-center-icon-target"
                aria-label="Select Center Icon Color"
                onClick={(e) => {
                  e.stopPropagation();
                  if (colorWheelOpen) switchColorTarget('icon');
                }}
                className={`no-btn-box-hover focus:outline-none focus-visible:outline-none p-5 rounded-full border-2 transition-colors flex items-center justify-center ${
                  colorWheelOpen
                    ? colorTarget === 'icon'
                      ? 'border-zinc-500/70 bg-black/10 cursor-pointer'
                      : 'border-transparent hover:border-zinc-500/40 cursor-pointer'
                    : 'border-transparent pointer-events-none'
                }`}
              >
                <AudioWaveform
                  className="w-20 h-20"
                  style={{ color: effectivePreviewIcon }}
                />
              </button>
            )}
          </div>

          {role === 'ai' && colorWheelOpen && (
            <div onClick={(e) => e.stopPropagation()} className="flex items-center gap-2 text-[11px]">
              <button
                type="button"
                data-testid="ai-target-bg-btn"
                onClick={() => switchColorTarget('bg')}
                className={`px-3 py-1 rounded-full border cursor-pointer font-semibold transition-colors ${
                  colorTarget === 'bg'
                    ? 'bg-zinc-700/70 border-zinc-500 text-zinc-100'
                    : 'bg-[#181a22] border-zinc-700 text-zinc-400 hover:text-zinc-200'
                }`}
              >
                Circle Background
              </button>
              <button
                type="button"
                data-testid="ai-target-icon-btn"
                onClick={() => switchColorTarget('icon')}
                className={`px-3 py-1 rounded-full border cursor-pointer font-semibold transition-colors ${
                  colorTarget === 'icon'
                    ? 'bg-zinc-700/70 border-zinc-500 text-zinc-100'
                    : 'bg-[#181a22] border-zinc-700 text-zinc-400 hover:text-zinc-200'
                }`}
              >
                Center Icon
              </button>
            </div>
          )}

          {uploadError && (
            <div className="text-xs text-red-400">{uploadError}</div>
          )}
        </div>

        {/* Advanced Full-Spectrum HSV Color Wheel (for AI avatar: edits Circle Background OR Center Icon separately!) */}
        {role === 'ai' && colorWheelOpen && (
          <div
            onClick={(e) => e.stopPropagation()}
            data-testid="ai-avatar-color-wheel-panel"
            className="relative rounded-2xl bg-[#181a22] border border-zinc-700 p-5 shadow-2xl flex flex-col items-center gap-4 w-[310px]"
          >
            <button
              type="button"
              data-testid="ai-color-wheel-close"
              title="Close"
              aria-label="Close"
              onClick={handleCancelColor}
              className="absolute right-2.5 top-2.5 w-7 h-7 rounded-full text-zinc-300 hover:text-white hover:bg-zinc-800 flex items-center justify-center cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
            <div className="self-start space-y-0.5 pr-6">
              <div className="text-xs font-semibold text-zinc-100">Advanced Color Wheel</div>
              <div className="text-[10px] text-zinc-400">
                Editing: <span className="text-zinc-200 font-semibold">{colorTarget === 'icon' ? 'Center Icon' : 'Circle Background'}</span>
              </div>
            </div>

            <div
              className="relative w-[240px] h-[240px] rounded-full cursor-crosshair shrink-0 touch-none"
              onMouseDown={(e) => {
                e.preventDefault();
                setDraggingWheel(true);
                pickColorFromPointer(e.clientX, e.clientY);
              }}
            >
              <canvas
                ref={wheelCanvasRef}
                width={240}
                height={240}
                className="w-[240px] h-[240px] rounded-full block"
              />
              <div
                style={{
                  left: `${dotX}%`,
                  top: `${dotY}%`,
                  backgroundColor: activeHex,
                }}
                className="absolute w-5 h-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_6px_rgba(0,0,0,0.8)] pointer-events-none"
              />
            </div>

            <div className="w-full space-y-2">
              <div className="flex items-center justify-between text-[11px] text-zinc-300">
                <span>Brightness</span>
                <span className="font-mono uppercase">{activeHex}</span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                value={Math.round(wheelHsv.v * 100)}
                onChange={(e) => {
                  const v = clamp(Number(e.target.value) / 100, 0, 1);
                  setWheelHsv((prev) => {
                    const [r, g, b] = hsvToRgb(prev.h, prev.s, v);
                    const hex = rgbToHex(r, g, b);
                    applyWheelHexToActiveTarget(hex);
                    return { ...prev, v };
                  });
                }}
                aria-label="Color brightness"
                className="w-full accent-white cursor-pointer"
              />
            </div>

            <div className="flex items-center gap-2 w-full">
              <button
                type="button"
                data-testid="ai-color-wheel-cancel"
                onClick={handleCancelColor}
                className="flex-1 h-9 rounded-full border border-zinc-700 bg-[#22242e] hover:border-zinc-400 text-zinc-200 text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="ai-color-wheel-enter"
                onClick={handleConfirmColor}
                className="flex-1 h-9 rounded-full bg-white hover:bg-zinc-200 text-zinc-950 text-xs font-bold cursor-pointer"
              >
                Enter
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Bottom Action Buttons — EXACT Lyricist parity + Color Wheel button for AI */}
      {!colorWheelOpen && (
        <div
          onClick={(e) => e.stopPropagation()}
          className={`w-full ${
            role === 'ai' ? 'max-w-[440px]' : 'max-w-[360px]'
          } shrink-0 ${
            hasImage
              ? role === 'ai'
                ? 'grid grid-cols-3 gap-2.5'
                : 'grid grid-cols-2 gap-2.5'
              : role === 'ai'
                ? 'grid grid-cols-2 gap-2.5'
                : 'flex items-center'
          }`}
        >
          <button
            type="button"
            data-avatar-action={hasImage ? 'change' : 'upload'}
            onClick={() => fileInputRef.current?.click()}
            className={
              hasImage
                ? 'w-full h-10 rounded-full border border-zinc-700 bg-[#222228] text-zinc-200 hover:border-zinc-400 hover:text-white text-xs font-semibold inline-flex items-center justify-center cursor-pointer transition-colors'
                : 'w-full h-10 rounded-full bg-[#f4f3ef] text-[#09090b] hover:bg-white text-xs font-bold inline-flex items-center justify-center cursor-pointer'
            }
          >
            {hasImage ? 'Change Image' : 'Upload Image'}
          </button>

          {role === 'ai' && (
            <button
              type="button"
              data-testid="ai-open-color-wheel-btn"
              onClick={() => {
                const startBg = draft.color || '#e4e4e7';
                const startIcon = resolveAiIconStroke(startBg, draft.iconColor);
                initialBgRef.current = startBg;
                initialIconRef.current = startIcon;
                setPreviewBgHex(startBg);
                setPreviewIconHex(startIcon);
                setColorTarget('bg');
                setWheelHsv(hexToHsv(startBg));
                setColorWheelOpen(true);
              }}
              className="w-full h-10 rounded-full border border-zinc-700 bg-[#222228] text-zinc-100 hover:border-zinc-400 text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
            >
              <Palette className="w-3.5 h-3.5" />
              <span>Color Wheel</span>
            </button>
          )}

          {hasImage && (
            <button
              type="button"
              data-avatar-action="remove"
              onClick={handleRemoveImage}
              className="w-full h-10 rounded-full border border-zinc-700 bg-[#222228] text-zinc-200 hover:border-red-500/60 hover:text-red-300 text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Remove</span>
            </button>
          )}
        </div>
      )}
    </div>,
    document.body
  );
};
