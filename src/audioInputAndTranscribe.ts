/**
 * Shared smart audio-input detection (Apollo Twin USB priority), offline/cloud
 * transcription helpers, .lrc/.srt formatters, and strict per-session real-time
 * context + adaptive session memory utilities for Cloud Preview & Windows parity.
 */

export interface RankedAudioInputDevice {
  deviceId: string;
  label: string;
  category: 'apollo-interface' | 'pro-interface' | 'usb-mic' | 'builtin-mic' | 'virtual' | 'other-mic';
  priority: number;
  isProInterface: boolean;
  isApollo: boolean;
  channels: string[];
}

export interface TranscriptSegment {
  start: number;
  end: number;
  text: string;
  words?: Array<{ word: string; start: number; end: number; probability?: number }>;
}

export interface TranscriptionResult {
  ok: boolean;
  text: string;
  rawText?: string;
  segments: TranscriptSegment[];
  timestampedText: string;
  lrc: string;
  srt: string;
  engine?: string;
  model?: string;
  device?: string;
  vocalsIsolated?: boolean;
  savedFiles?: string[];
  technicalReason?: string;
  fixSteps?: string[];
  error?: string;
}

const VIRTUAL_PATTERNS = [
  'stereo mix',
  'vb-audio',
  'cable output',
  'virtual audio',
  'loopback',
  'blackhole',
  'voicemeeter',
  'soundflower',
];

const PRO_INTERFACE_BRANDS = [
  'focusrite',
  'scarlett',
  'clarett',
  'audient',
  'evo ',
  'steinberg',
  'presonus',
  'audiobox',
  'revelator',
  'motu',
  'rme ',
  'babyface',
  'fireface',
  'solid state logic',
  'ssl 2',
  'ssl2',
  'antelope',
  'universal audio',
  'volt ',
  'behringer umc',
  'u-phoria',
  'arturia minifuse',
  'apogee',
  'm-audio',
  'tascam',
  'zoom u',
];

const USB_MIC_PATTERNS = [
  'blue yeti',
  'yeti',
  'shure mv',
  'sm7db',
  'rode nt-usb',
  'podmic usb',
  'at2020usb',
  'hyperx',
  'quadcast',
  'solocast',
  'elgato wave',
  'wave:1',
  'wave:3',
  'snowball',
  'fifine',
  'samson g-track',
  'usb mic',
  'usb microphone',
  'usb condenser',
];

const BUILTIN_PATTERNS = [
  'realtek',
  'intel smart sound',
  'microphone array',
  'internal mic',
  'built-in',
  'integrated',
  'webcam',
  'hd audio',
  'conexant',
];

export function classifyAudioInputLabel(label: string): {
  category: RankedAudioInputDevice['category'];
  priority: number;
} {
  const low = String(label || '').trim().toLowerCase();
  if (VIRTUAL_PATTERNS.some((p) => low.includes(p))) {
    return { category: 'virtual', priority: 10 };
  }
  if (low.includes('apollo') && (low.includes('twin') || low.includes('usb') || low.includes('universal audio') || low.includes('solo') || low.includes('x4'))) {
    return { category: 'apollo-interface', priority: low.includes('usb') ? 134 : 126 };
  }
  if (low.includes('universal audio')) {
    return { category: 'pro-interface', priority: 115 };
  }
  if (PRO_INTERFACE_BRANDS.some((b) => low.includes(b))) {
    return { category: 'pro-interface', priority: 95 };
  }
  if (USB_MIC_PATTERNS.some((m) => low.includes(m))) {
    return { category: 'usb-mic', priority: 70 };
  }
  if (low.includes('usb')) {
    return { category: 'usb-mic', priority: 65 };
  }
  if (BUILTIN_PATTERNS.some((b) => low.includes(b))) {
    return { category: 'builtin-mic', priority: 30 };
  }
  return { category: 'other-mic', priority: 45 };
}

export function rankAudioInputDevices(
  devices: Array<{ deviceId: string; label?: string; kind?: string }>
): RankedAudioInputDevice[] {
  const ranked: RankedAudioInputDevice[] = devices
    .filter((d) => !d.kind || d.kind === 'audioinput')
    .map((d, idx) => {
      const label = (d.label || `Microphone ${idx + 1}`).trim();
      const { category, priority } = classifyAudioInputLabel(label);
      const isProInterface = category === 'apollo-interface' || category === 'pro-interface';
      return {
        deviceId: d.deviceId,
        label,
        category,
        priority,
        isProInterface,
        isApollo: category === 'apollo-interface',
        channels: isProInterface ? ['Input 1', 'Input 2', 'Stereo (1+2)'] : ['Input 1'],
      };
    });
  ranked.sort((a, b) => b.priority - a.priority || a.label.localeCompare(b.label));
  return ranked;
}

export function selectPreferredAudioInput(
  devices: RankedAudioInputDevice[],
  savedDeviceId?: string | null,
  autoMode = true
): RankedAudioInputDevice | null {
  if (!devices.length) return null;
  if (!autoMode && savedDeviceId) {
    const manual = devices.find((d) => d.deviceId === savedDeviceId);
    if (manual) return manual;
  }
  return devices[0];
}

export async function listBrowserAudioInputs(): Promise<RankedAudioInputDevice[]> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
    return [];
  }
  const raw = await navigator.mediaDevices.enumerateDevices();
  return rankAudioInputDevices(
    raw
      .filter((d) => d.kind === 'audioinput')
      .map((d) => ({ deviceId: d.deviceId, label: d.label, kind: d.kind }))
  );
}

export function formatShortTimestamp(sec: number): string {
  const s = Math.max(0, Number(sec) || 0);
  const mins = Math.floor(s / 60);
  const secs = Math.floor(s % 60);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatLrcFromSegments(segments: TranscriptSegment[], title = ''): string {
  if (!segments.length) return '';
  const header = title.trim() ? [`[ti:${title.trim()}]`, '[by:AI Songwriter Studio]'] : ['[by:AI Songwriter Studio]'];
  const lines = segments
    .filter((s) => s.text.trim())
    .map((s) => {
      const val = Math.max(0, Number(s.start) || 0);
      const mins = Math.floor(val / 60);
      const rem = (val - mins * 60).toFixed(2).padStart(5, '0');
      return `[${String(mins).padStart(2, '0')}:${rem}]${s.text.trim()}`;
    });
  return [...header, ...lines].join('\n') + '\n';
}

export function formatSrtFromSegments(segments: TranscriptSegment[]): string {
  const fmt = (val: number) => {
    const s = Math.max(0, Number(val) || 0);
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const secs = Math.floor(s % 60);
    const ms = Math.min(999, Math.round((s - Math.floor(s)) * 1000));
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
  };
  return segments
    .filter((s) => s.text.trim())
    .map((s, i) => `${i + 1}\n${fmt(s.start)} --> ${fmt(Math.max(s.start + 0.25, s.end))}\n${s.text.trim()}`)
    .join('\n\n');
}

export function buildSessionVocabularyPrompt(opts: {
  songTitle?: string;
  subject?: string;
  lyricistNames?: string[];
  lyricsTexts?: string[];
  maxChars?: number;
}): string {
  const parts: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string) => {
    const clean = raw.replace(/\s+/g, ' ').trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    parts.push(clean);
  };
  if (opts.songTitle?.trim()) add(`Song title: ${opts.songTitle.trim()}`);
  if (opts.subject?.trim()) add(opts.subject.trim().slice(0, 80));
  for (const name of opts.lyricistNames || []) add(name);

  const stop = new Set(['the', 'and', 'for', 'that', 'with', 'this', 'from', 'your', 'have', 'what', 'when', 'verse', 'chorus', 'hook', 'bridge', 'outro', 'intro']);
  const vocab: string[] = [];
  for (const txt of opts.lyricsTexts || []) {
    const matches = txt.match(/[A-Za-z][A-Za-z'’-]{2,}/g) || [];
    for (const w of matches) {
      const k = w.toLowerCase();
      if (stop.has(k) || seen.has(k)) continue;
      seen.add(k);
      vocab.push(w);
      if (vocab.length >= 48) break;
    }
    if (vocab.length >= 48) break;
  }
  if (vocab.length) add(`Vocabulary: ${vocab.join(', ')}`);

  const maxChars = opts.maxChars ?? 650;
  const joined = parts.join('. ').trim();
  return joined.length > maxChars ? joined.slice(0, maxChars).trim() : joined;
}

export function fileOrBlobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = typeof reader.result === 'string' ? reader.result : '';
      const comma = res.indexOf(',');
      resolve(comma >= 0 ? res.slice(comma + 1) : res);
    };
    reader.onerror = () => reject(reader.error || new Error('Failed to read audio blob'));
    reader.readAsDataURL(blob);
  });
}

export async function transcribeAudioBlob(
  blob: Blob,
  opts?: {
    filename?: string;
    sessionVocab?: string;
    isolateVocals?: boolean;
    sessionId?: string;
    saveToSession?: boolean;
  }
): Promise<TranscriptionResult> {
  const audioBase64 = await fileOrBlobToBase64(blob);
  const resp = await fetch('/api/ai/stt', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      audioBase64,
      mimeType: blob.type || 'audio/wav',
      filename: opts?.filename || 'recording.wav',
      sessionVocab: opts?.sessionVocab || '',
      isolateVocals: Boolean(opts?.isolateVocals),
      sessionId: opts?.sessionId,
      saveToSession: Boolean(opts?.saveToSession),
    }),
  });
  const data = await resp.json().catch(() => ({}));
  const segments: TranscriptSegment[] = Array.isArray(data?.segments) ? data.segments : [];
  const text = String(data?.text || '').trim();
  return {
    ok: Boolean(data?.ok && text),
    text,
    rawText: String(data?.rawText || text),
    segments,
    timestampedText:
      typeof data?.timestampedText === 'string' && data.timestampedText
        ? data.timestampedText
        : segments.map((s) => `[${formatShortTimestamp(s.start)}] ${s.text}`).join('\n'),
    lrc: typeof data?.lrc === 'string' && data.lrc ? data.lrc : formatLrcFromSegments(segments),
    srt: typeof data?.srt === 'string' && data.srt ? data.srt : formatSrtFromSegments(segments),
    engine: data?.engine,
    model: data?.model,
    device: data?.device,
    vocalsIsolated: Boolean(data?.vocalsIsolated),
    savedFiles: Array.isArray(data?.savedFiles) ? data.savedFiles : [],
    technicalReason: data?.technicalReason,
    fixSteps: Array.isArray(data?.fixSteps) ? data.fixSteps : [],
    error: data?.error,
  };
}

// Strict per-session adaptive memory for Cloud Preview (zero cross-session leakage)
export interface CloudSessionMemory {
  sessionId: string;
  updatedAt: string;
  turnCount: number;
  themes: string[];
  flowAndCadence: string[];
  vocalMixGoals: string[];
  likedEdits: string[];
  rejectedEdits: string[];
  recentDigests: string[];
}

const MEMORY_KEY_PREFIX = 'songwriter_session_memory_v1::';

export function loadCloudSessionMemory(sessionId: string): CloudSessionMemory {
  const empty: CloudSessionMemory = {
    sessionId,
    updatedAt: new Date().toISOString(),
    turnCount: 0,
    themes: [],
    flowAndCadence: [],
    vocalMixGoals: [],
    likedEdits: [],
    rejectedEdits: [],
    recentDigests: [],
  };
  if (typeof window === 'undefined' || !sessionId) return empty;
  try {
    const raw = window.localStorage.getItem(MEMORY_KEY_PREFIX + sessionId);
    if (!raw) return empty;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.sessionId === sessionId) return parsed;
  } catch {}
  return empty;
}

const mergeUnique = (prev: string[], add: string[], cap = 14) => {
  const seen = new Set(prev.map((s) => s.toLowerCase()));
  const out = [...prev];
  for (const item of add) {
    const clean = item.trim();
    if (clean && !seen.has(clean.toLowerCase())) {
      out.push(clean);
      seen.add(clean.toLowerCase());
    }
  }
  return out.slice(-cap);
};

export function updateCloudSessionMemory(
  sessionId: string,
  userMessage: string,
  assistantText: string,
  temporaryChat: boolean
): CloudSessionMemory {
  const mem = loadCloudSessionMemory(sessionId);
  if (temporaryChat || !sessionId) return mem;
  const low = userMessage.toLowerCase();
  const themes = [
    'heartbreak', 'love', 'late night', 'hustle', 'money', 'city', 'drive',
    'nostalgia', 'pain', 'hope', 'faith', 'party', 'summer', 'rain', 'dreams',
  ].filter((kw) => low.includes(kw));
  const flow: string[] = [];
  if (/\b(melodic|singing|sung)\b/.test(low)) flow.push('melodic vocal delivery');
  if (/\b(fast|double[- ]?time|rapid)\b/.test(low)) flow.push('fast cadence');
  if (/\b(laid[- ]?back|chill|relaxed|pocket)\b/.test(low)) flow.push('laid-back pocket');
  if (/\b(dark|moody|gritty|raw)\b/.test(low)) flow.push('dark / gritty mood');
  if (/\b(punchline|wordplay|metaphor)\b/.test(low)) flow.push('wordplay & punchlines');
  const mix: string[] = [];
  if (/\b(reverb|delay|space|wet)\b/.test(low)) mix.push('spatial vocal FX');
  if (/\b(compress|punch|dyn3|limit)\b/.test(low)) mix.push('tight compression');
  if (/\b(eq|bright|air|presence)\b/.test(low)) mix.push('bright vocal presence');
  if (/\b(apollo|mic|interface)\b/.test(low)) mix.push('Apollo Twin USB tracking');

  const liked = /\b(love this|keep that|perfect|fire|dope|use this)\b/.test(low)
    ? [`Liked: ${userMessage.slice(0, 100)}`]
    : [];
  const rejected = /\b(don'?t like|hate|avoid|too cheesy|too generic|rewrite)\b/.test(low)
    ? [`Avoid: ${userMessage.slice(0, 100)}`]
    : [];

  const updated: CloudSessionMemory = {
    sessionId,
    updatedAt: new Date().toISOString(),
    turnCount: mem.turnCount + 1,
    themes: mergeUnique(mem.themes, themes),
    flowAndCadence: mergeUnique(mem.flowAndCadence, flow),
    vocalMixGoals: mergeUnique(mem.vocalMixGoals, mix),
    likedEdits: mergeUnique(mem.likedEdits, liked),
    rejectedEdits: mergeUnique(mem.rejectedEdits, rejected),
    recentDigests: [
      ...mem.recentDigests,
      `User: ${userMessage.slice(0, 90)} -> AI: ${assistantText.slice(0, 90)}`,
    ].slice(-8),
  };
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(MEMORY_KEY_PREFIX + sessionId, JSON.stringify(updated));
    } catch {}
  }
  return updated;
}

export function formatSessionMemoryForPrompt(mem: CloudSessionMemory): string {
  if (!mem || mem.turnCount <= 0) return '';
  const bits = [`turns=${mem.turnCount}`];
  if (mem.themes.length) bits.push(`themes=${mem.themes.slice(-6).join(',')}`);
  if (mem.flowAndCadence.length) bits.push(`flow=${mem.flowAndCadence.slice(-5).join(',')}`);
  if (mem.vocalMixGoals.length) bits.push(`mix_goals=${mem.vocalMixGoals.slice(-5).join(',')}`);
  if (mem.likedEdits.length) bits.push(`liked=${mem.likedEdits.slice(-3).join('; ')}`);
  if (mem.rejectedEdits.length) bits.push(`avoid=${mem.rejectedEdits.slice(-3).join('; ')}`);
  return `ADAPTIVE SESSION MEMORY: ${bits.join(' | ')}`;
}
