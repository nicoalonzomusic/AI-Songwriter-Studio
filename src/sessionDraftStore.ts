/**
 * Lightweight IndexedDB session checkpoint store for resilient upload & tab-discard recovery
 * on memory-constrained mobile browsers (e.g., Samsung Galaxy S9 / DeX / Brave Beta).
 * Restores ONLY when `sessionStorage` indicates an active session or file-picker transition
 * was interrupted by a browser/OS refresh.
 */

export interface PersistedSessionDraft {
  savedAt: number;
  sessionId?: string;
  ignoredWords?: string[];
  titleDraft: string;
  preview: {
    title: string;
    subject: string;
    perspective: string;
    emotionalDirection: string;
    manualBpm: string;
    manualKey: string;
  };
  manualBpmDraft: string;
  manualKeyDraft: string;
  bpmSource: 'auto' | 'manual' | null;
  keySource: 'auto' | 'manual' | null;
  setupOpen: boolean;
  activeTab: string;
  sheets: any[];
  activeSheetId: string;
  mainAudioBlob?: Blob | null;
  mainAudioName?: string;
  mainAudioType?: string;
  mainInstNotes?: string;
  mainInstVibe?: string;
  mainInstUserLockedVibe?: boolean;
  mainInstGridOriginSec?: number;
  bpmGridActive?: boolean;
  bpmGridDivision?: string;
  mainMarkers?: any[];
  audioRefs?: Array<{
    id: string;
    name: string;
    blob?: Blob | null;
    type?: string;
    vibeSummary: string;
    userLockedVibe?: boolean;
    userClearedVibe?: boolean;
    estimatedBpm: number | null;
    estimatedKey: string;
    lyricsText: string;
    detectedLyrics?: string;
  }>;
  imageRefs?: Array<{
    id: string;
    name: string;
    blob?: Blob | null;
    type?: string;
    description: string;
    dimensionsText: string;
    width: number;
    height: number;
    regionNotes: Record<string, string>;
    vibeSummary: string;
    userLockedDescription: boolean;
    crop: { zoom: number; panX: number; panY: number };
  }>;
  activeImageIndex?: number;
}

const DB_NAME = 'ai_songwriter_studio_recovery_v1';
const STORE_NAME = 'session_draft';
const DRAFT_KEY = 'active_draft';
const TAB_ALIVE_KEY = 'sw_cloud_tab_alive_v1';
const PICKER_PENDING_KEY = 'sw_cloud_picker_pending_v1';
const SESSION_ID_KEY = 'ai_songwriter_session_id_v1';
const SESSION_IGNORED_WORDS_KEY = 'ai_songwriter_ignored_words_session_v1';

function openRecoveryDb(): Promise<IDBDatabase | null> {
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

export function getOrCreateCloudSessionId(): string {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      const existing = window.sessionStorage.getItem(SESSION_ID_KEY);
      if (existing) return existing;
      const next = `sess_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
      window.sessionStorage.setItem(SESSION_ID_KEY, next);
      return next;
    }
  } catch {}
  return `sess_${Date.now().toString(36)}`;
}

export function loadSessionIgnoredWordsFromSessionStorage(): string[] {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      const raw = window.sessionStorage.getItem(SESSION_IGNORED_WORDS_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return Array.from(
          new Set(
            parsed
              .map((w) => String(w || '').trim().replace(/’/g, "'").toLowerCase())
              .filter(Boolean)
          )
        );
      }
    }
  } catch {}
  return [];
}

export function saveSessionIgnoredWordsToSessionStorage(words: string[]): void {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      const clean = Array.from(
        new Set(words.map((w) => String(w || '').trim().replace(/’/g, "'").toLowerCase()).filter(Boolean))
      );
      window.sessionStorage.setItem(SESSION_IGNORED_WORDS_KEY, JSON.stringify(clean));
    }
  } catch {}
}

export function markCloudTabAlive(): void {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      window.sessionStorage.setItem(TAB_ALIVE_KEY, String(Date.now()));
      getOrCreateCloudSessionId();
    }
  } catch {}
}

export function markFilePickerPending(kind: string): void {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      window.sessionStorage.setItem(TAB_ALIVE_KEY, String(Date.now()));
      window.sessionStorage.setItem(PICKER_PENDING_KEY, JSON.stringify({ kind, ts: Date.now() }));
      getOrCreateCloudSessionId();
    }
  } catch {}
}

export function clearFilePickerPending(): void {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      window.sessionStorage.removeItem(PICKER_PENDING_KEY);
    }
  } catch {}
}

export function shouldAttemptRecoveryRestore(): boolean {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return false;
    const alive = window.sessionStorage.getItem(TAB_ALIVE_KEY);
    const picker = window.sessionStorage.getItem(PICKER_PENDING_KEY);
    return Boolean(alive || picker);
  } catch {
    return false;
  }
}

export async function saveCloudSessionDraft(draft: PersistedSessionDraft): Promise<void> {
  const db = await openRecoveryDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(draft, DRAFT_KEY);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
      tx.onabort = () => {
        db.close();
        resolve();
      };
    } catch {
      try {
        db.close();
      } catch {}
      resolve();
    }
  });
}

export async function loadCloudSessionDraft(): Promise<PersistedSessionDraft | null> {
  const db = await openRecoveryDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(DRAFT_KEY);
      req.onsuccess = () => {
        const res = req.result as PersistedSessionDraft | undefined;
        db.close();
        if (!res || typeof res !== 'object' || Date.now() - (res.savedAt || 0) > 6 * 60 * 60 * 1000) {
          resolve(null);
          return;
        }
        resolve(res);
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      try {
        db.close();
      } catch {}
      resolve(null);
    }
  });
}

export async function clearCloudSessionDraft(): Promise<void> {
  const db = await openRecoveryDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(DRAFT_KEY);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      try {
        db.close();
      } catch {}
      resolve();
    }
  });
}
