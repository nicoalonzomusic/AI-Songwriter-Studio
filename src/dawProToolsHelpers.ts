export type DawMidiInstrumentPreset = 'piano' | 'rhodes' | 'pad' | 'bass808' | 'lead' | 'pluck';

export interface DawMidiNote {
  id: string;
  pitch: number; // 0..127 (60 = C4)
  startSec: number; // relative to clip start (after clip offset)
  durationSec: number;
  velocity: number; // 1..127
}

export type DawGridDivision = '1/1' | '1/2' | '1/4' | '1/8' | '1/16' | '1/32' | '1/64' | '1/4T' | '1/8T' | '1/16T';

export const DAW_MIN_TRACK_HEIGHT = 24;
export const DAW_DEFAULT_TRACK_HEIGHT = 86;
export const DAW_MAX_TRACK_HEIGHT = 480;

export const DAW_TRACK_HEIGHT_PRESETS: Array<{ label: string; heightPx: number; isFitToWindow?: boolean }> = [
  { label: 'Micro', heightPx: 24 },
  { label: 'Mini', heightPx: 42 },
  { label: 'Small', heightPx: 62 },
  { label: 'Medium', heightPx: 86 },
  { label: 'Large', heightPx: 132 },
  { label: 'Jumbo', heightPx: 210 },
  { label: 'Extreme', heightPx: 340 },
  { label: 'Fit to Window', heightPx: -1, isFitToWindow: true },
];

export const DAW_INSTRUMENT_PRESETS: Array<{ id: DawMidiInstrumentPreset; name: string }> = [
  { id: 'piano', name: 'Mini Grand Piano' },
  { id: 'rhodes', name: 'Velvet Electric Piano' },
  { id: 'pad', name: 'Xpand!2 Warm Pad' },
  { id: 'bass808', name: 'Boom Sub / 808 Bass' },
  { id: 'lead', name: 'Vacuum Analog Lead' },
  { id: 'pluck', name: 'Synth Pluck Keys' },
];

/**
 * Exact 64-color Pro Tools 2021 Track Color Palette (16 Hue Columns x 4 Brightness/Saturation Rows).
 */
export const PRO_TOOLS_2021_COLORS_64: string[] = [
  // Row 1 (Dark / Deep Studio Tones - 16 columns)
  '#3f3f46', '#7f1d1d', '#7c2d12', '#78350f', '#713f12', '#4d7c0f', '#14532d', '#064e3b',
  '#134e4a', '#164e63', '#0c4a6e', '#1e3a8a', '#312e81', '#4c1d95', '#701a75', '#831843',
  // Row 2 (Classic Saturated Pro Tools Track Colors - 16 columns)
  '#64748b', '#b91c1c', '#c2410c', '#b45309', '#a16207', '#65a30d', '#15803d', '#047857',
  '#0f766e', '#0e7490', '#0369a1', '#1d4ed8', '#4338ca', '#6d28d9', '#a21caf', '#be185d',
  // Row 3 (Vibrant Mid-Bright Pro Tools Tones - 16 columns)
  '#94a3b8', '#ef4444', '#f97316', '#f59e0b', '#eab308', '#84cc16', '#22c55e', '#10b981',
  '#14b8a6', '#06b6d4', '#0ea5e9', '#3b82f6', '#6366f1', '#8b5cf6', '#d946ef', '#ec4899',
  // Row 4 (Light / Pastel Highlight Tones - 16 columns)
  '#cbd5e1', '#fca5a5', '#fdba74', '#fcd34d', '#fde047', '#bef264', '#86efac', '#6ee7b7',
  '#5eead4', '#67e8f9', '#7dd3fc', '#93c5fd', '#a5b4fc', '#c4b5fd', '#f0abfc', '#f9a8d4',
];

export const CUSTOM_DAW_COLORS_STORAGE_KEY = 'ai_songwriter_daw_custom_colors_v1';

export function normalizeHexColor(input: string): string | null {
  const s = String(input || '').trim();
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(s)) {
    const r = s[1];
    const g = s[2];
    const b = s[3];
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return null;
}

export function loadCustomDawColors(): string[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    const raw = window.localStorage.getItem(CUSTOM_DAW_COLORS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: string[] = [];
    for (const item of parsed) {
      const hex = normalizeHexColor(String(item || ''));
      if (hex && !out.includes(hex)) out.push(hex);
    }
    return out;
  } catch {
    return [];
  }
}

export function saveCustomDawColors(colors: string[]): string[] {
  const deduped: string[] = [];
  for (const c of colors) {
    const hex = normalizeHexColor(c);
    if (hex && !deduped.includes(hex)) deduped.push(hex);
  }
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(CUSTOM_DAW_COLORS_STORAGE_KEY, JSON.stringify(deduped));
    }
  } catch {}
  return deduped;
}

export function addCustomDawColor(existing: string[], candidate: string): string[] {
  const hex = normalizeHexColor(candidate);
  if (!hex) return existing;
  if (existing.includes(hex)) return existing;
  return saveCustomDawColors([...existing, hex]);
}

/**
 * Pro Tools 2021 track multi-selection rules:
 * - Click: select single track [clickedId]
 * - Shift+Click: contiguous range selection between anchorId and clickedId
 * - Ctrl/Cmd+Click: toggle clickedId in/out of selection
 * - Alt+Click: select all tracks
 */
export function computeProToolsTrackSelection(
  orderedTrackIds: string[],
  currentSelected: string[],
  clickedId: string,
  anchorId: string | null,
  mods: { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean }
): { nextSelected: string[]; nextAnchor: string } {
  if (!orderedTrackIds.includes(clickedId)) {
    return { nextSelected: currentSelected, nextAnchor: anchorId || clickedId };
  }
  if (mods.altKey && !mods.shiftKey && !mods.ctrlKey && !mods.metaKey) {
    const allSelected = orderedTrackIds.every((id) => currentSelected.includes(id));
    return {
      nextSelected: allSelected ? [clickedId] : [...orderedTrackIds],
      nextAnchor: clickedId,
    };
  }
  if (mods.shiftKey) {
    const anchor = anchorId && orderedTrackIds.includes(anchorId) ? anchorId : currentSelected[0] || clickedId;
    const i0 = orderedTrackIds.indexOf(anchor);
    const i1 = orderedTrackIds.indexOf(clickedId);
    const lo = Math.min(i0, i1);
    const hi = Math.max(i0, i1);
    const range = orderedTrackIds.slice(lo, hi + 1);
    if (mods.ctrlKey || mods.metaKey) {
      const merged = Array.from(new Set([...currentSelected, ...range]));
      return { nextSelected: merged, nextAnchor: anchor };
    }
    return { nextSelected: range, nextAnchor: anchor };
  }
  if (mods.ctrlKey || mods.metaKey) {
    const exists = currentSelected.includes(clickedId);
    const next = exists ? currentSelected.filter((id) => id !== clickedId) : [...currentSelected, clickedId];
    return {
      nextSelected: next.length > 0 ? next : [clickedId],
      nextAnchor: clickedId,
    };
  }
  return { nextSelected: [clickedId], nextAnchor: clickedId };
}

/**
 * Determine which tracks should be recolored when picking a color in the Pro Tools 2021 Color Palette:
 * - If multiple tracks are selected/highlighted and the target track is among them (or invoked from Track menu),
 *   recolors ALL highlighted tracks simultaneously, matching Pro Tools 2021 identically.
 */
export function resolveColorTargetTrackIds(
  selectedTrackIds: string[],
  paletteTargetTrackId: string
): string[] {
  if (selectedTrackIds.length > 1 && selectedTrackIds.includes(paletteTargetTrackId)) {
    return [...selectedTrackIds];
  }
  if (selectedTrackIds.length >= 1 && !paletteTargetTrackId) {
    return [...selectedTrackIds];
  }
  return paletteTargetTrackId ? [paletteTargetTrackId] : [];
}

/**
 * Variable-height track virtualization offsets & visible slice for Edit Window & Track Headers.
 */
export function computeTrackLayoutMetrics(
  tracks: Array<{ heightPx?: number }>,
  scrollTopPx: number,
  viewportHeight: number
): {
  heights: number[];
  offsets: number[];
  totalHeight: number;
  startIdx: number;
  endIdx: number;
  topSpacerPx: number;
} {
  const n = tracks.length;
  const heights = new Array<number>(n);
  const offsets = new Array<number>(n);
  let y = 0;
  for (let i = 0; i < n; i++) {
    const h = Math.max(DAW_MIN_TRACK_HEIGHT, Math.min(DAW_MAX_TRACK_HEIGHT, Math.round(tracks[i]?.heightPx || DAW_DEFAULT_TRACK_HEIGHT)));
    heights[i] = h;
    offsets[i] = y;
    y += h;
  }
  const totalHeight = y;
  if (n === 0) {
    return { heights, offsets, totalHeight: 0, startIdx: 0, endIdx: 0, topSpacerPx: 0 };
  }
  const topBound = Math.max(0, scrollTopPx - 140);
  const botBound = Math.max(topBound + 200, scrollTopPx + Math.max(200, viewportHeight) + 180);

  let startIdx = 0;
  while (startIdx < n - 1 && offsets[startIdx] + heights[startIdx] < topBound) {
    startIdx++;
  }
  let endIdx = startIdx;
  while (endIdx < n && offsets[endIdx] < botBound) {
    endIdx++;
  }
  endIdx = Math.min(n, Math.max(startIdx + 1, endIdx));
  return {
    heights,
    offsets,
    totalHeight,
    startIdx,
    endIdx,
    topSpacerPx: offsets[startIdx] || 0,
  };
}

export function getGridDivisionStepSec(bpm: number, division: DawGridDivision): number {
  const safeBpm = Math.max(30, Math.min(300, Number(bpm) || 120));
  const quarter = 60 / safeBpm;
  const map: Record<DawGridDivision, number> = {
    '1/1': quarter * 4,
    '1/2': quarter * 2,
    '1/4': quarter,
    '1/8': quarter * 0.5,
    '1/16': quarter * 0.25,
    '1/32': quarter * 0.125,
    '1/64': quarter * 0.0625,
    '1/4T': (quarter * 2) / 3,
    '1/8T': quarter / 3,
    '1/16T': quarter / 6,
  };
  return map[division] || quarter;
}

export interface DawGridLine {
  timeSec: number;
  kind: 'bar' | 'beat' | 'sub';
  barNumber: number;
  beatNumber: number;
}

export function computeDawGridLines(
  startSec: number,
  endSec: number,
  bpm: number,
  division: DawGridDivision,
  pixelsPerSec: number,
  explicitStepSec?: number
): DawGridLine[] {
  const safeStart = Math.max(0, startSec);
  const safeEnd = Math.max(safeStart + 0.01, endSec);
  const safeBpm = Math.max(30, Math.min(300, Number(bpm) || 120));
  const beatSec = 60 / safeBpm;
  const barSec = beatSec * 4;
  let stepSec = explicitStepSec && explicitStepSec > 0 ? explicitStepSec : getGridDivisionStepSec(safeBpm, division);

  // Adaptive decimation so high-BPM / zoomed-out views never overwhelm the canvas while staying exact
  while (stepSec * pixelsPerSec < 8 && stepSec < barSec * 8) {
    stepSec *= 2;
  }

  const lines: DawGridLine[] = [];
  const firstIdx = Math.max(0, Math.floor(safeStart / stepSec));
  const maxLines = 1200;
  for (let idx = firstIdx; idx < firstIdx + maxLines; idx++) {
    const t = idx * stepSec;
    if (t > safeEnd + stepSec * 0.5) break;
    const totalBeats = t / beatSec;
    const nearestBar = Math.round(totalBeats / 4);
    const isBar = Math.abs(t - nearestBar * barSec) < 1e-4;
    const nearestBeat = Math.round(totalBeats);
    const isBeat = !isBar && Math.abs(t - nearestBeat * beatSec) < 1e-4;
    const barNumber = Math.floor((totalBeats + 1e-4) / 4) + 1;
    const beatNumber = (Math.floor(totalBeats + 1e-4) % 4) + 1;
    lines.push({
      timeSec: t,
      kind: isBar ? 'bar' : isBeat ? 'beat' : 'sub',
      barNumber,
      beatNumber,
    });
  }
  return lines;
}

export function snapDawTime(
  targetSec: number,
  origSec: number,
  editMode: 'shuffle' | 'slip' | 'spot' | 'grid',
  relativeGrid: boolean,
  gridStepSec: number
): number {
  const clamped = Math.max(0, targetSec);
  if (editMode !== 'grid' || gridStepSec <= 0) return clamped;
  if (relativeGrid) {
    const delta = clamped - origSec;
    const snappedDelta = Math.round(delta / gridStepSec) * gridStepSec;
    return Math.max(0, origSec + snappedDelta);
  }
  return Math.max(0, Math.round(clamped / gridStepSec) * gridStepSec);
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function midiNoteToName(pitch: number): string {
  const p = Math.max(0, Math.min(127, Math.round(pitch)));
  const octave = Math.floor(p / 12) - 1;
  return `${NOTE_NAMES[p % 12]}${octave}`;
}

export function midiNoteToFreq(pitch: number): number {
  const p = Math.max(0, Math.min(127, pitch));
  return 440 * Math.pow(2, (p - 69) / 12);
}

export function quantizeMidiNotes(
  notes: DawMidiNote[],
  gridStepSec: number,
  strength = 1.0
): DawMidiNote[] {
  if (gridStepSec <= 0) return notes;
  const k = Math.max(0, Math.min(1, strength));
  return notes.map((n) => {
    const snapped = Math.max(0, Math.round(n.startSec / gridStepSec) * gridStepSec);
    const nextStart = n.startSec + (snapped - n.startSec) * k;
    return {
      ...n,
      startSec: Number(nextStart.toFixed(6)),
    };
  });
}

export function scheduleMidiVoiceOnContext(
  ctx: BaseAudioContext,
  dest: AudioNode,
  pitch: number,
  velocity: number,
  whenSec: number,
  durationSec: number,
  preset: DawMidiInstrumentPreset
): () => void {
  const freq = midiNoteToFreq(pitch);
  const velGain = Math.max(0.05, Math.min(1, (velocity || 96) / 127));
  const safeDur = Math.max(0.03, durationSec);
  const startAt = Math.max(ctx.currentTime, whenSec);
  const stopAt = startAt + safeDur + (preset === 'pad' ? 0.35 : preset === 'piano' || preset === 'rhodes' ? 0.16 : 0.08);

  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  const amp = ctx.createGain();
  amp.gain.setValueAtTime(0.0001, startAt);

  const osc1 = ctx.createOscillator();
  const osc2 = ctx.createOscillator();
  const osc2Gain = ctx.createGain();

  if (preset === 'bass808') {
    osc1.type = 'sine';
    osc2.type = 'triangle';
    osc1.frequency.setValueAtTime(freq * 1.4, startAt);
    osc1.frequency.exponentialRampToValueAtTime(Math.max(24, freq), startAt + 0.035);
    osc2.frequency.setValueAtTime(freq, startAt);
    osc2Gain.gain.value = 0.32;
    filter.frequency.setValueAtTime(900, startAt);
    filter.frequency.exponentialRampToValueAtTime(220, startAt + Math.min(0.3, safeDur));
    amp.gain.linearRampToValueAtTime(0.55 * velGain, startAt + 0.005);
    amp.gain.setTargetAtTime(0.0001, startAt + safeDur, 0.04);
  } else if (preset === 'pad') {
    osc1.type = 'sawtooth';
    osc2.type = 'triangle';
    osc1.frequency.setValueAtTime(freq, startAt);
    osc2.frequency.setValueAtTime(freq * 1.004, startAt);
    osc2Gain.gain.value = 0.65;
    filter.frequency.setValueAtTime(1600, startAt);
    const atk = Math.min(0.18, safeDur * 0.4);
    amp.gain.linearRampToValueAtTime(0.24 * velGain, startAt + atk);
    amp.gain.setValueAtTime(0.22 * velGain, startAt + safeDur);
    amp.gain.exponentialRampToValueAtTime(0.0001, stopAt);
  } else if (preset === 'rhodes') {
    osc1.type = 'sine';
    osc2.type = 'triangle';
    osc1.frequency.setValueAtTime(freq, startAt);
    osc2.frequency.setValueAtTime(freq * 2, startAt);
    osc2Gain.gain.setValueAtTime(0.28, startAt);
    osc2Gain.gain.exponentialRampToValueAtTime(0.03, startAt + 0.14);
    filter.frequency.setValueAtTime(2600, startAt);
    amp.gain.linearRampToValueAtTime(0.36 * velGain, startAt + 0.006);
    amp.gain.exponentialRampToValueAtTime(0.0001, stopAt);
  } else if (preset === 'lead') {
    osc1.type = 'sawtooth';
    osc2.type = 'square';
    osc1.frequency.setValueAtTime(freq, startAt);
    osc2.frequency.setValueAtTime(freq * 0.996, startAt);
    osc2Gain.gain.value = 0.35;
    filter.frequency.setValueAtTime(3400, startAt);
    filter.Q.value = 2.5;
    amp.gain.linearRampToValueAtTime(0.26 * velGain, startAt + 0.008);
    amp.gain.setValueAtTime(0.24 * velGain, startAt + safeDur);
    amp.gain.exponentialRampToValueAtTime(0.0001, stopAt);
  } else if (preset === 'pluck') {
    osc1.type = 'triangle';
    osc2.type = 'sawtooth';
    osc1.frequency.setValueAtTime(freq, startAt);
    osc2.frequency.setValueAtTime(freq * 2, startAt);
    osc2Gain.gain.value = 0.3;
    filter.frequency.setValueAtTime(4200, startAt);
    filter.frequency.exponentialRampToValueAtTime(450, startAt + Math.min(0.22, safeDur));
    amp.gain.linearRampToValueAtTime(0.34 * velGain, startAt + 0.004);
    amp.gain.exponentialRampToValueAtTime(0.0001, stopAt);
  } else {
    // Mini Grand Piano (warm percussive hammer + body harmonic decay)
    osc1.type = 'triangle';
    osc2.type = 'sine';
    osc1.frequency.setValueAtTime(freq, startAt);
    osc2.frequency.setValueAtTime(freq * 2, startAt);
    osc2Gain.gain.setValueAtTime(0.34, startAt);
    osc2Gain.gain.exponentialRampToValueAtTime(0.06, startAt + 0.25);
    filter.frequency.setValueAtTime(3800, startAt);
    filter.frequency.exponentialRampToValueAtTime(1100, startAt + Math.min(0.55, safeDur + 0.15));
    amp.gain.linearRampToValueAtTime(0.38 * velGain, startAt + 0.004);
    amp.gain.exponentialRampToValueAtTime(Math.max(0.02, 0.20 * velGain), startAt + Math.min(0.25, safeDur));
    amp.gain.exponentialRampToValueAtTime(0.0001, stopAt);
  }

  osc1.connect(filter);
  osc2.connect(osc2Gain);
  osc2Gain.connect(filter);
  filter.connect(amp);
  amp.connect(dest);

  osc1.start(startAt);
  osc2.start(startAt);
  osc1.stop(stopAt + 0.02);
  osc2.stop(stopAt + 0.02);

  return () => {
    try {
      osc1.stop();
      osc2.stop();
      osc1.disconnect();
      osc2.disconnect();
      osc2Gain.disconnect();
      filter.disconnect();
      amp.disconnect();
    } catch {}
  };
}

/**
 * Low-latency raw uncompressed mic capture constraints (disables speech-destroying AEC/NS/AGC).
 */
export function buildLowLatencyStudioMicConstraints(
  channels: 1 | 2,
  sampleRate = 48000,
  deviceId?: string
): MediaStreamConstraints {
  const audio: MediaTrackConstraints = {
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    channelCount: { ideal: channels },
    sampleRate: { ideal: sampleRate },
    sampleSize: { ideal: 24 },
  };
  if (deviceId) {
    audio.deviceId = { exact: deviceId };
  }
  return { audio };
}

/**
 * Merge live recorded Float32 PCM chunks into planar Float32Array channels with zero lossy encoding.
 */
export function mergePcmChunksToChannels(
  chunks: Float32Array[][],
  channelCount: number
): Float32Array[] {
  const chNum = Math.max(1, Math.min(2, channelCount));
  let totalFrames = 0;
  for (const block of chunks) {
    if (block[0]) totalFrames += block[0].length;
  }
  const out = Array.from({ length: chNum }, () => new Float32Array(totalFrames));
  let writePos = 0;
  for (const block of chunks) {
    const blockLen = block[0]?.length || 0;
    if (!blockLen) continue;
    for (let ch = 0; ch < chNum; ch++) {
      const src = block[ch] || block[0];
      out[ch].set(src, writePos);
    }
    writePos += blockLen;
  }
  return out;
}

export const QWERTY_PIANO_MAP: Record<string, number> = {
  KeyA: 0,  // C
  KeyW: 1,  // C#
  KeyS: 2,  // D
  KeyE: 3,  // D#
  KeyD: 4,  // E
  KeyF: 5,  // F
  KeyT: 6,  // F#
  KeyG: 7,  // G
  KeyY: 8,  // G#
  KeyH: 9,  // A
  KeyU: 10, // A#
  KeyJ: 11, // B
  KeyK: 12, // C (+1 oct)
  KeyO: 13, // C#
  KeyL: 14, // D
  KeyP: 15, // D#
  Semicolon: 16, // E
};
