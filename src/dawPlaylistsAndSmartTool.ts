import {
  DAW_DEFAULT_TRACK_HEIGHT,
  DAW_MAX_TRACK_HEIGHT,
  DAW_MIN_TRACK_HEIGHT,
  DawGridDivision,
  normalizeHexColor,
} from './dawProToolsHelpers';

export type SmartToolZone =
  | 'fade-in'
  | 'fade-out'
  | 'crossfade-left'
  | 'crossfade-right'
  | 'trim-start'
  | 'trim-end'
  | 'selector'
  | 'move';

/**
 * Exact Pro Tools 2021 Smart Tool hover & click zone detector on a clip box:
 * - Top-left corner: Fade-In handle
 * - Top-right corner: Fade-Out handle
 * - Bottom left/right seam adjacent to neighbor clip: Crossfade handle
 * - Left / right lower-mid border: Trimmer bracket
 * - Upper half body: Selector (I-Beam timeline range selection)
 * - Lower half body: Grabber (Move clip / drag audio clip onto MIDI track)
 */
export function detectSmartToolZone(params: {
  relX: number;
  relY: number;
  widthPx: number;
  heightPx: number;
  activeTool: 'zoomer' | 'trimmer' | 'selector' | 'grabber' | 'scrubber' | 'pencil' | 'smart';
  hasTouchingLeftClip?: boolean;
  hasTouchingRightClip?: boolean;
}): { zone: SmartToolZone; cursor: string } {
  const { relX, relY, widthPx, heightPx, activeTool, hasTouchingLeftClip, hasTouchingRightClip } = params;
  const w = Math.max(12, widthPx);
  const h = Math.max(24, heightPx);
  const cornerW = Math.min(18, Math.max(8, w * 0.16));
  const cornerH = Math.min(22, Math.max(10, h * 0.34));
  const trimW = Math.min(10, Math.max(5, w * 0.12));

  if (activeTool === 'trimmer') {
    return relX < w * 0.5
      ? { zone: 'trim-start', cursor: 'ew-resize' }
      : { zone: 'trim-end', cursor: 'ew-resize' };
  }
  if (activeTool === 'selector') {
    return { zone: 'selector', cursor: 'text' };
  }
  if (activeTool === 'grabber') {
    return { zone: 'move', cursor: 'grab' };
  }
  if (activeTool === 'zoomer') {
    return { zone: 'selector', cursor: 'zoom-in' };
  }
  if (activeTool === 'scrubber') {
    return { zone: 'selector', cursor: 'col-resize' };
  }
  if (activeTool === 'pencil') {
    return { zone: 'selector', cursor: 'crosshair' };
  }

  // Smart Tool exact Pro Tools zones:
  if (relX <= cornerW && relY <= cornerH) {
    return { zone: 'fade-in', cursor: 'e-resize' };
  }
  if (relX >= w - cornerW && relY <= cornerH) {
    return { zone: 'fade-out', cursor: 'w-resize' };
  }
  if (relY >= h * 0.66) {
    if (hasTouchingLeftClip && relX <= 14) {
      return { zone: 'crossfade-left', cursor: 'col-resize' };
    }
    if (hasTouchingRightClip && relX >= w - 14) {
      return { zone: 'crossfade-right', cursor: 'col-resize' };
    }
  }
  if (relX <= trimW && relY >= cornerH) {
    return { zone: 'trim-start', cursor: 'ew-resize' };
  }
  if (relX >= w - trimW && relY >= cornerH) {
    return { zone: 'trim-end', cursor: 'ew-resize' };
  }
  if (relY < h * 0.5) {
    return { zone: 'selector', cursor: 'text' };
  }
  return { zone: 'move', cursor: 'grab' };
}

export interface DawTrackPlaylist<TClip = any> {
  id: string;
  name: string;
  clips: TClip[];
}

export function cloneClipList<TClip>(clips: TClip[]): TClip[] {
  return JSON.parse(JSON.stringify(clips || []));
}

/**
 * Create a named or auto-numbered (.01, .02, ...) playlist snapshot on an Audio/MIDI track.
 */
export function buildNextPlaylistName(trackName: string, existingPlaylists: DawTrackPlaylist[]): string {
  const existingNames = new Set(existingPlaylists.map((p) => p.name));
  for (let i = 1; i <= 999; i++) {
    const suffix = String(i).padStart(2, '0');
    const cand = `${trackName}.${suffix}`;
    if (!existingNames.has(cand)) return cand;
  }
  return `${trackName}.${Date.now() % 1000}`;
}

export function syncActivePlaylistClips<TClip>(
  trackName: string,
  clips: TClip[],
  playlists: DawTrackPlaylist<TClip>[] | undefined,
  activePlaylistId: string | undefined
): { playlists: DawTrackPlaylist<TClip>[]; activePlaylistId: string } {
  const list = playlists && playlists.length > 0 ? playlists.map((p) => ({ ...p })) : [
    { id: 'pl-main', name: trackName, clips: cloneClipList(clips) },
  ];
  const actId = activePlaylistId && list.some((p) => p.id === activePlaylistId) ? activePlaylistId : list[0].id;
  const nextList = list.map((p) => (p.id === actId ? { ...p, clips: cloneClipList(clips) } : p));
  return { playlists: nextList, activePlaylistId: actId };
}

/**
 * Promote a time range [rangeStartSec, rangeEndSec] (or an entire take clip) from a playlist lane
 * up to the Main Playlist, cleanly trimming/splitting overlapping main clips and applying 3 ms micro-crossfades.
 */
export function promoteSelectionToMainPlaylist<
  TClip extends {
    id: string;
    startSec: number;
    offsetSec: number;
    durationSec: number;
    sourceDurationSec: number;
    fadeInSec: number;
    fadeOutSec: number;
  },
>(
  mainClips: TClip[],
  sourceClips: TClip[],
  rangeStartSec: number,
  rangeEndSec: number,
  newIdFn: () => string
): TClip[] {
  const r0 = Math.max(0, Math.min(rangeStartSec, rangeEndSec));
  const r1 = Math.max(r0 + 0.01, Math.max(rangeStartSec, rangeEndSec));
  const MICRO_XFADE_SEC = 0.003;

  // 1. Slice source clips to the exact promoted [r0, r1] window
  const promoted: TClip[] = [];
  for (const sc of sourceClips) {
    const s0 = sc.startSec;
    const s1 = sc.startSec + sc.durationSec;
    const o0 = Math.max(r0, s0);
    const o1 = Math.min(r1, s1);
    if (o1 - o0 <= 0.004) continue;
    const deltaOffset = o0 - s0;
    promoted.push({
      ...JSON.parse(JSON.stringify(sc)),
      id: newIdFn(),
      startSec: Number(o0.toFixed(5)),
      offsetSec: Number(((sc.offsetSec || 0) + deltaOffset).toFixed(5)),
      durationSec: Number((o1 - o0).toFixed(5)),
      fadeInSec: Math.max(MICRO_XFADE_SEC, sc.fadeInSec || 0),
      fadeOutSec: Math.max(MICRO_XFADE_SEC, sc.fadeOutSec || 0),
    });
  }

  if (promoted.length === 0) return mainClips;

  // 2. Carve out [r0, r1] on the Main Playlist without damaging anything outside [r0, r1]
  const nextMain: TClip[] = [];
  for (const mc of mainClips) {
    const m0 = mc.startSec;
    const m1 = mc.startSec + mc.durationSec;
    if (m1 <= r0 + 1e-5 || m0 >= r1 - 1e-5) {
      nextMain.push(mc);
      continue;
    }
    // Left remnant
    if (m0 < r0 - 0.004) {
      nextMain.push({
        ...mc,
        durationSec: Number((r0 - m0).toFixed(5)),
        fadeOutSec: Math.max(MICRO_XFADE_SEC, mc.fadeOutSec || 0),
      });
    }
    // Right remnant
    if (m1 > r1 + 0.004) {
      const rightShift = r1 - m0;
      nextMain.push({
        ...JSON.parse(JSON.stringify(mc)),
        id: m0 < r0 - 0.004 ? newIdFn() : mc.id,
        startSec: Number(r1.toFixed(5)),
        offsetSec: Number(((mc.offsetSec || 0) + rightShift).toFixed(5)),
        durationSec: Number((m1 - r1).toFixed(5)),
        fadeInSec: Math.max(MICRO_XFADE_SEC, mc.fadeInSec || 0),
      });
    }
  }

  return [...nextMain, ...promoted].sort((a, b) => a.startSec - b.startSec);
}

export type DawGridUnitMode = 'bars_beats' | 'min_sec' | 'samples';
export type DawMinSecGridStep = '10ms' | '100ms' | '500ms' | '1s';
export type DawSamplesGridStep = '10smp' | '100smp' | '1000smp' | '10000smp';

export interface DawExtendedGridConfig {
  unitMode: DawGridUnitMode;
  division: DawGridDivision; // '1/1'..'1/64'
  dotted: boolean;
  triplet: boolean;
  minSecStep: DawMinSecGridStep;
  samplesStep: DawSamplesGridStep;
}

export function computeExtendedGridStepSec(
  bpm: number,
  sampleRate: number,
  cfg: DawExtendedGridConfig
): number {
  const safeBpm = Math.max(30, Math.min(300, Number(bpm) || 120));
  const sr = Math.max(8000, Math.round(sampleRate || 48000));
  if (cfg.unitMode === 'min_sec') {
    const map: Record<DawMinSecGridStep, number> = {
      '10ms': 0.01,
      '100ms': 0.1,
      '500ms': 0.5,
      '1s': 1.0,
    };
    return map[cfg.minSecStep] || 0.1;
  }
  if (cfg.unitMode === 'samples') {
    const map: Record<DawSamplesGridStep, number> = {
      '10smp': 10 / sr,
      '100smp': 100 / sr,
      '1000smp': 1000 / sr,
      '10000smp': 10000 / sr,
    };
    return map[cfg.samplesStep] || 1000 / sr;
  }
  const quarter = 60 / safeBpm;
  const baseMap: Record<string, number> = {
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
  let step = baseMap[cfg.division] || quarter;
  if (cfg.triplet && !cfg.division.endsWith('T')) {
    step = (step * 2) / 3;
  } else if (cfg.dotted && !cfg.division.endsWith('T')) {
    step = step * 1.5;
  }
  return step;
}

export function formatSamplesCounter(sec: number, sampleRate: number): string {
  const sr = Math.max(8000, Math.round(sampleRate || 48000));
  const samples = Math.max(0, Math.round((Number(sec) || 0) * sr));
  return `${samples.toLocaleString('en-US')} smp`;
}

export function computeFitToWindowTrackHeight(trackCount: number, viewportHeightPx: number): number {
  const n = Math.max(1, trackCount);
  const avail = Math.max(240, viewportHeightPx - 12);
  return Math.max(DAW_MIN_TRACK_HEIGHT, Math.min(DAW_MAX_TRACK_HEIGHT, Math.floor(avail / n)));
}

/**
 * Adjust any hex color using Pro Tools 2021 Color Palette Brightness & Saturation sliders.
 */
export function applyColorBrightnessSaturation(
  hexColor: string,
  brightness = 1.0,
  saturation = 1.0
): string {
  const norm = normalizeHexColor(hexColor) || '#3b82f6';
  const r0 = parseInt(norm.slice(1, 3), 16) / 255;
  const g0 = parseInt(norm.slice(3, 5), 16) / 255;
  const b0 = parseInt(norm.slice(5, 7), 16) / 255;

  const max = Math.max(r0, g0, b0);
  const min = Math.min(r0, g0, b0);
  let h = 0;
  let s = 0;
  let l = (max + min) / 2;

  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r0: h = (g0 - b0) / d + (g0 < b0 ? 6 : 0); break;
      case g0: h = (b0 - r0) / d + 2; break;
      default: h = (r0 - g0) / d + 4; break;
    }
    h /= 6;
  }

  const nextS = Math.max(0, Math.min(1, s * saturation));
  const nextL = Math.max(0.08, Math.min(0.92, l * brightness));

  const hue2rgb = (p: number, q: number, t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };

  let r = nextL, g = nextL, b = nextL;
  if (nextS > 0) {
    const q = nextL < 0.5 ? nextL * (1 + nextS) : nextL + nextS - nextL * nextS;
    const p = 2 * nextL - q;
    r = hue2rgb(p, q, h + 1 / 3);
    g = hue2rgb(p, q, h);
    b = hue2rgb(p, q, h - 1 / 3);
  }
  const toHex = (x: number) => Math.round(Math.max(0, Math.min(255, x * 255))).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export { DAW_DEFAULT_TRACK_HEIGHT };
