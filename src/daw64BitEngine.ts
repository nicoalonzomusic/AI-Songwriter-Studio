import {
  AudioPluginSlotParams,
  DEFAULT_PLUGIN_PARAMS,
} from './audioPlugins';
import {
  DawMidiInstrumentPreset,
  DawMidiNote,
  midiNoteToFreq,
} from './dawProToolsHelpers';

export interface Float64AudioData {
  channels: Float64Array[];
  sampleRate: number;
}

export type AudioSuiteOperation =
  | 'gain'
  | 'normalize'
  | 'reverse'
  | 'invert'
  | 'dcRemove'
  | 'fadeIn'
  | 'fadeOut'
  | 'pitchShift';

export interface AudioSuiteOptions {
  operation: AudioSuiteOperation;
  gainDb?: number; // for 'gain'
  targetPeakDb?: number; // for 'normalize' (default -0.1)
  semitones?: number; // for 'pitchShift' (-12..+12)
  fadeCurve?: 'linear' | 'equalPower';
}

function clamp64(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function dbToLin64(db: number): number {
  if (db <= -60) return 0;
  return Math.pow(10, clamp64(db, -60, 24) / 20);
}

/**
 * Render an AudioBuffer (32-bit float from Web Audio) or planar Float32Arrays
 * through true 64-bit floating-point AudioSuite offline DSP, returning a fresh
 * Float32Array[] buffer without mutating the source audio data.
 */
export function processAudioSuiteFloat64(
  sourceChannels: Float32Array[],
  sampleRate: number,
  options: AudioSuiteOptions
): { channels: Float32Array[]; sampleRate: number; peakLinear: number } {
  const sr = Math.max(8000, Math.round(sampleRate || 48000));
  const chCount = Math.max(1, sourceChannels.length);
  const srcLen = sourceChannels[0]?.length || 0;
  if (srcLen === 0) {
    return {
      channels: sourceChannels.map(() => new Float32Array(0)),
      sampleRate: sr,
      peakLinear: 0,
    };
  }

  // Promote to Float64Array for internal 64-bit headroom
  const work: Float64Array[] = sourceChannels.map((ch) => {
    const f64 = new Float64Array(ch.length);
    for (let i = 0; i < ch.length; i++) f64[i] = ch[i];
    return f64;
  });

  const op = options.operation;
  if (op === 'gain') {
    const lin = dbToLin64(Number(options.gainDb ?? 0));
    for (let c = 0; c < chCount; c++) {
      const w = work[c];
      for (let i = 0; i < w.length; i++) w[i] *= lin;
    }
  } else if (op === 'normalize') {
    let maxAbs = 0;
    for (let c = 0; c < chCount; c++) {
      const w = work[c];
      for (let i = 0; i < w.length; i++) {
        const a = Math.abs(w[i]);
        if (a > maxAbs) maxAbs = a;
      }
    }
    if (maxAbs > 1e-9) {
      const targetLin = dbToLin64(Number(options.targetPeakDb ?? -0.1));
      const scale = targetLin / maxAbs;
      for (let c = 0; c < chCount; c++) {
        const w = work[c];
        for (let i = 0; i < w.length; i++) w[i] *= scale;
      }
    }
  } else if (op === 'reverse') {
    for (let c = 0; c < chCount; c++) {
      work[c].reverse();
    }
  } else if (op === 'invert') {
    for (let c = 0; c < chCount; c++) {
      const w = work[c];
      for (let i = 0; i < w.length; i++) w[i] = -w[i];
    }
  } else if (op === 'dcRemove') {
    for (let c = 0; c < chCount; c++) {
      const w = work[c];
      let sum = 0;
      for (let i = 0; i < w.length; i++) sum += w[i];
      const mean = sum / w.length;
      for (let i = 0; i < w.length; i++) w[i] -= mean;
    }
  } else if (op === 'fadeIn' || op === 'fadeOut') {
    const equalPower = options.fadeCurve !== 'linear';
    for (let c = 0; c < chCount; c++) {
      const w = work[c];
      const n = w.length;
      for (let i = 0; i < n; i++) {
        const t = n > 1 ? i / (n - 1) : 1;
        const p = op === 'fadeIn' ? t : 1 - t;
        const env = equalPower ? Math.sin(p * (Math.PI * 0.5)) : p;
        w[i] *= env;
      }
    }
  } else if (op === 'pitchShift') {
    // High-precision cubic-Hermite resampling varispeed / semitone shift inside 64-bit domain
    const semis = clamp64(Number(options.semitones ?? 0), -24, 24);
    if (Math.abs(semis) > 0.001) {
      const ratio = Math.pow(2, semis / 12);
      const newLen = Math.max(1, Math.round(srcLen / ratio));
      for (let c = 0; c < chCount; c++) {
        const src = work[c];
        const dst = new Float64Array(newLen);
        for (let i = 0; i < newLen; i++) {
          const pos = i * ratio;
          const idx = Math.floor(pos);
          const f = pos - idx;
          const xm1 = src[Math.max(0, idx - 1)] || 0;
          const x0 = src[Math.min(srcLen - 1, idx)] || 0;
          const x1 = src[Math.min(srcLen - 1, idx + 1)] || 0;
          const x2 = src[Math.min(srcLen - 1, idx + 2)] || 0;
          const a = (-xm1 + 3 * x0 - 3 * x1 + x2) * 0.5;
          const b = xm1 - 2.5 * x0 + 2 * x1 - 0.5 * x2;
          const cCoeff = (-xm1 + x1) * 0.5;
          dst[i] = ((a * f + b) * f + cCoeff) * f + x0;
        }
        work[c] = dst;
      }
    }
  }

  let peakLinear = 0;
  const out = work.map((w) => {
    const f32 = new Float32Array(w.length);
    for (let i = 0; i < w.length; i++) {
      const a = Math.abs(w[i]);
      if (a > peakLinear) peakLinear = a;
      f32[i] = clamp64(w[i], -1.0, 1.0);
    }
    return f32;
  });

  return { channels: out, sampleRate: sr, peakLinear };
}

/**
 * Pure 64-bit Float Built-in Insert Chain Processor for Offline 64-bit Bounce.
 */
export function applyBuiltinInsertFloat64(
  channels: Float64Array[],
  sampleRate: number,
  engine: string,
  params: Partial<AudioPluginSlotParams> | undefined
): Float64Array[] {
  const p = { ...DEFAULT_PLUGIN_PARAMS, ...(params || {}) };
  const sr = Math.max(8000, sampleRate);
  const wetRatio = clamp64((Number(p.mix) ?? 65) / 100, 0, 1);
  const outGain = dbToLin64(Number(p.outputGainDb) || 0);
  const len = channels[0]?.length || 0;
  if (len === 0) return channels;

  const out = channels.map((ch) => new Float64Array(ch));

  if (engine === 'eq3') {
    // 3-band biquad shelf/peak filters computed with double precision (IEEE-754 float64)
    const runBiquad = (
      buf: Float64Array,
      type: 'lowshelf' | 'peaking' | 'highshelf',
      freq: number,
      q: number,
      gainDb: number
    ) => {
      if (Math.abs(gainDb) < 0.05) return;
      const A = Math.pow(10, gainDb / 40);
      const w0 = (2 * Math.PI * freq) / sr;
      const cosW = Math.cos(w0);
      const sinW = Math.sin(w0);
      const alpha =
        type === 'peaking'
          ? sinW / (2 * Math.max(0.1, q))
          : (sinW / 2) * Math.sqrt((A + 1 / A) * (1 / 0.707 - 1) + 2);
      let b0 = 1, b1 = 0, b2 = 0, a0 = 1, a1 = 0, a2 = 0;
      if (type === 'lowshelf') {
        const sq = 2 * Math.sqrt(A) * alpha;
        b0 = A * (A + 1 - (A - 1) * cosW + sq);
        b1 = 2 * A * (A - 1 - (A + 1) * cosW);
        b2 = A * (A + 1 - (A - 1) * cosW - sq);
        a0 = A + 1 + (A - 1) * cosW + sq;
        a1 = -2 * (A - 1 + (A + 1) * cosW);
        a2 = A + 1 + (A - 1) * cosW - sq;
      } else if (type === 'highshelf') {
        const sq = 2 * Math.sqrt(A) * alpha;
        b0 = A * (A + 1 + (A - 1) * cosW + sq);
        b1 = -2 * A * (A - 1 + (A + 1) * cosW);
        b2 = A * (A + 1 + (A - 1) * cosW - sq);
        a0 = A + 1 - (A - 1) * cosW + sq;
        a1 = 2 * (A - 1 - (A + 1) * cosW);
        a2 = A + 1 - (A - 1) * cosW - sq;
      } else {
        b0 = 1 + alpha * A;
        b1 = -2 * cosW;
        b2 = 1 - alpha * A;
        a0 = 1 + alpha / A;
        a1 = -2 * cosW;
        a2 = 1 - alpha / A;
      }
      const nb0 = b0 / a0, nb1 = b1 / a0, nb2 = b2 / a0;
      const na1 = a1 / a0, na2 = a2 / a0;
      let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
      for (let i = 0; i < buf.length; i++) {
        const x0 = buf[i];
        const y0 = nb0 * x0 + nb1 * x1 + nb2 * x2 - na1 * y1 - na2 * y2;
        buf[i] = y0;
        x2 = x1; x1 = x0;
        y2 = y1; y1 = y0;
      }
    };

    for (const ch of out) {
      runBiquad(ch, 'lowshelf', 110, 0.707, clamp64(p.eqLowDb, -14, 14) * wetRatio);
      runBiquad(ch, 'peaking', 1200, 1.0, clamp64(p.eqMidDb, -14, 14) * wetRatio);
      runBiquad(ch, 'highshelf', 6800, 0.707, clamp64(p.eqHighDb, -14, 14) * wetRatio);
    }
  } else if (engine === 'dyn3' || engine === 'maxim') {
    const threshLin = dbToLin64(clamp64(p.compThreshDb, -50, -0.2));
    const ratio = Math.max(1, engine === 'maxim' ? Math.max(10, p.compRatio) : p.compRatio);
    const atk = Math.exp(-1 / (sr * (engine === 'maxim' ? 0.001 : 0.006)));
    const rel = Math.exp(-1 / (sr * (engine === 'maxim' ? 0.08 : 0.14)));
    let env = 0;
    for (let i = 0; i < len; i++) {
      let peak = 0;
      for (let c = 0; c < out.length; c++) {
        const a = Math.abs(out[c][i]);
        if (a > peak) peak = a;
      }
      env = peak > env ? atk * env + (1 - atk) * peak : rel * env + (1 - rel) * peak;
      let compGain = 1.0;
      if (env > threshLin && threshLin > 1e-7) {
        const overDb = 20 * Math.log10(env / threshLin);
        const grDb = overDb * (1 - 1 / ratio);
        compGain = Math.pow(10, -grDb / 20);
      }
      for (let c = 0; c < out.length; c++) {
        const dry = out[c][i];
        const wet = dry * compGain;
        out[c][i] = dry * (1 - wetRatio) + wet * wetRatio;
      }
    }
  } else if (engine === 'saturation') {
    const amount = 1 + (clamp64(p.drive, 0, 100) / 100) * 12;
    const norm = Math.tanh(amount);
    for (let c = 0; c < out.length; c++) {
      const ch = out[c];
      for (let i = 0; i < len; i++) {
        const dry = ch[i];
        const wet = Math.tanh(dry * amount) / norm;
        ch[i] = dry * (1 - wetRatio) + wet * wetRatio;
      }
    }
  } else if (engine === 'moddelay') {
    const dSamples = Math.max(1, Math.round((clamp64(p.delayTimeMs, 10, 900) / 1000) * sr));
    const fb = clamp64((p.delayFeedback || 28) / 100, 0, 0.8);
    for (let c = 0; c < out.length; c++) {
      const ch = out[c];
      const delayBuf = new Float64Array(dSamples);
      let dIdx = 0;
      for (let i = 0; i < len; i++) {
        const dry = ch[i];
        const delayed = delayBuf[dIdx];
        delayBuf[dIdx] = dry + delayed * fb;
        dIdx = (dIdx + 1) % dSamples;
        ch[i] = dry + delayed * (wetRatio * 0.7);
      }
    }
  } else if (engine === 'dverb') {
    // 4-tap Schroeder comb feedback diffuser in float64
    const taps = [Math.round(sr * 0.0297), Math.round(sr * 0.0371), Math.round(sr * 0.0411), Math.round(sr * 0.0437)];
    const decay = clamp64(p.reverbDecay || 1.6, 0.25, 5.0);
    const fbGain = clamp64(0.55 + (decay / 5.0) * 0.34, 0.5, 0.89);
    for (let c = 0; c < out.length; c++) {
      const ch = out[c];
      const combs = taps.map((t) => new Float64Array(Math.max(16, t + c * 17)));
      const idxs = taps.map(() => 0);
      for (let i = 0; i < len; i++) {
        const dry = ch[i];
        let verb = 0;
        for (let k = 0; k < combs.length; k++) {
          const buf = combs[k];
          const idx = idxs[k];
          const y = buf[idx];
          buf[idx] = dry + y * fbGain;
          idxs[k] = (idx + 1) % buf.length;
          verb += y;
        }
        verb *= 0.25;
        ch[i] = dry * (1 - wetRatio * 0.4) + verb * (wetRatio * 0.85);
      }
    }
  }

  if (Math.abs(outGain - 1.0) > 1e-6) {
    for (let c = 0; c < out.length; c++) {
      const ch = out[c];
      for (let i = 0; i < len; i++) ch[i] *= outGain;
    }
  }
  return out;
}

/**
 * Pure 64-bit Float MIDI voice synthesis for offline multitrack bounces.
 */
export function synthesizeMidiNotesFloat64(
  notes: DawMidiNote[],
  preset: DawMidiInstrumentPreset,
  clipOffsetSec: number,
  clipDurationSec: number,
  clipStartSample: number,
  destL: Float64Array,
  destR: Float64Array,
  sampleRate: number,
  clipGainLin: number
): void {
  const totalLen = destL.length;
  for (const note of notes || []) {
    const relStart = note.startSec - clipOffsetSec;
    if (relStart + note.durationSec < 0 || relStart > clipDurationSec) continue;
    const freq = midiNoteToFreq(note.pitch);
    const vel = clamp64((note.velocity || 96) / 127, 0.05, 1.0) * clipGainLin;
    const startIdx = Math.max(0, clipStartSample + Math.round(relStart * sampleRate));
    const tailSec = preset === 'pad' ? 0.3 : preset === 'piano' || preset === 'rhodes' ? 0.14 : 0.07;
    const durSamples = Math.max(128, Math.round((Math.min(note.durationSec, clipDurationSec - relStart) + tailSec) * sampleRate));
    const endIdx = Math.min(totalLen, startIdx + durSamples);
    const atkSamples = Math.max(16, Math.round((preset === 'pad' ? 0.12 : 0.005) * sampleRate));
    const twoPiF = (2 * Math.PI * freq) / sampleRate;

    for (let i = startIdx; i < endIdx; i++) {
      const n = i - startIdx;
      const tNorm = n / durSamples;
      const atkEnv = n < atkSamples ? n / atkSamples : 1.0;
      const decEnv = Math.pow(Math.max(0, 1 - tNorm), preset === 'pad' ? 1.1 : 1.8);
      const amp = vel * 0.28 * atkEnv * decEnv;
      let sample = 0;
      if (preset === 'bass808') {
        const pitchDrop = 1 + 0.35 * Math.exp(-n / (0.025 * sampleRate));
        sample = Math.sin(n * twoPiF * pitchDrop) * amp * 1.45;
      } else if (preset === 'pad') {
        const s1 = ((n * freq / sampleRate) % 1) * 2 - 1;
        const s2 = ((n * freq * 1.004 / sampleRate) % 1) * 2 - 1;
        sample = (s1 + s2) * 0.4 * amp;
      } else if (preset === 'lead') {
        const sq = Math.sin(n * twoPiF) >= 0 ? 1 : -1;
        sample = (sq * 0.45 + Math.sin(n * twoPiF) * 0.55) * amp;
      } else {
        sample = (Math.sin(n * twoPiF) * 0.75 + Math.sin(n * twoPiF * 2) * 0.25) * amp;
      }
      destL[i] += sample;
      destR[i] += sample;
    }
  }
}

export interface Float64BounceTrackInput {
  id: string;
  name: string;
  type: 'audio' | 'aux' | 'master' | 'midi' | 'instrument';
  channelFormat: 'mono' | 'stereo';
  instrumentPreset: DawMidiInstrumentPreset;
  inputSource: string;
  outputBusId: string;
  volumeDb: number;
  pan: number;
  muted: boolean;
  solo: boolean;
  soloSafe: boolean;
  inserts: Array<{
    plugin: { id: string; engine: string } | null;
    format: string;
    bypassed: boolean;
    params: AudioPluginSlotParams;
  }>;
  sends: Array<{
    busId: string | null;
    levelDb: number;
    preFader: boolean;
    muted: boolean;
  }>;
  clips: Array<{
    id: string;
    kind?: 'audio' | 'midi';
    bufferKey: string;
    startSec: number;
    offsetSec: number;
    durationSec: number;
    fadeInSec: number;
    fadeOutSec: number;
    gainDb: number;
    muted: boolean;
    midiNotes?: DawMidiNote[];
  }>;
}

export interface Float64BounceResult {
  wavBytes: Uint8Array;
  sampleRate: number;
  bitDepth: 16 | 24 | 32;
  durationSec: number;
  peakLinear: number;
  peakDb: number;
  internalHeadroomOverflowFree: boolean;
  clippedOutputSamples: number;
  leftFloat32: Float32Array;
  rightFloat32: Float32Array;
}

/**
 * Full 64-bit Float Multitrack Summing & Bounce Engine (Pro Tools 64-bit Mixer Architecture).
 * Sums Audio + MIDI/Instrument + Buses + Aux chains + Master Fader post-fader inserts
 * strictly inside Float64Array buffers before final quantization to 16/24-bit PCM or 32-bit float WAV.
 */
export function bounceSessionFloat64(params: {
  tracks: Float64BounceTrackInput[];
  buses: Array<{ id: string }>;
  audioBuffers: Map<string, { channels: Float32Array[]; sampleRate: number }>;
  sampleRate: number;
  bitDepth: 16 | 24 | 32;
  durationSec?: number;
  includeTrackIds?: Set<string> | null;
}): Float64BounceResult {
  const sr = Math.max(8000, Math.round(params.sampleRate || 48000));
  const tracks = params.tracks || [];
  let maxEnd = Number(params.durationSec || 0);
  if (maxEnd <= 0) {
    for (const t of tracks) {
      for (const c of t.clips) {
        if (!c.muted) maxEnd = Math.max(maxEnd, c.startSec + c.durationSec);
      }
    }
  }
  maxEnd = Math.max(1.0, maxEnd);
  const totalFrames = Math.max(1, Math.ceil(maxEnd * sr));

  const anySolo = tracks.some((t) => t.solo && t.type !== 'master');
  const isAudible = (t: Float64BounceTrackInput) => {
    if (params.includeTrackIds && !params.includeTrackIds.has(t.id) && t.type !== 'master' && t.type !== 'aux') {
      return false;
    }
    if (t.muted) return false;
    if (anySolo && !t.solo && !t.soloSafe) return false;
    return true;
  };

  const busL = new Map<string, Float64Array>();
  const busR = new Map<string, Float64Array>();
  for (const b of params.buses || []) {
    busL.set(b.id, new Float64Array(totalFrames));
    busR.set(b.id, new Float64Array(totalFrames));
  }
  const masterL = new Float64Array(totalFrames);
  const masterR = new Float64Array(totalFrames);

  const runInserts64 = (t: Float64BounceTrackInput, l: Float64Array, r: Float64Array): [Float64Array, Float64Array] => {
    let chs: Float64Array[] = t.channelFormat === 'mono' ? [l] : [l, r];
    for (const ins of t.inserts || []) {
      if (!ins.plugin || ins.bypassed) continue;
      if (chs.length === 1 && (ins.format === 'stereo' || ins.format === 'mono-to-stereo')) {
        chs = [new Float64Array(chs[0]), new Float64Array(chs[0])];
      }
      chs = applyBuiltinInsertFloat64(chs, sr, ins.plugin.engine, ins.params);
    }
    return chs.length === 1 ? [chs[0], new Float64Array(chs[0])] : [chs[0], chs[1]];
  };

  const panAndScale64 = (
    srcL: Float64Array,
    srcR: Float64Array,
    volDb: number,
    pan: number,
    isMono: boolean
  ): [Float64Array, Float64Array] => {
    const g = dbToLin64(volDb);
    const p = clamp64(pan, -1, 1);
    const outL = new Float64Array(totalFrames);
    const outR = new Float64Array(totalFrames);
    if (isMono) {
      const ang = (p + 1) * (Math.PI * 0.25);
      const gl = Math.cos(ang) * g;
      const gr = Math.sin(ang) * g;
      for (let i = 0; i < totalFrames; i++) {
        outL[i] = srcL[i] * gl;
        outR[i] = srcL[i] * gr;
      }
    } else {
      const lGain = Math.min(1, 1 - Math.max(0, p)) * g;
      const rGain = Math.min(1, 1 + Math.min(0, p)) * g;
      for (let i = 0; i < totalFrames; i++) {
        outL[i] = srcL[i] * lGain;
        outR[i] = srcR[i] * rGain;
      }
    }
    return [outL, outR];
  };

  const mixInto64 = (dstL: Float64Array, dstR: Float64Array, addL: Float64Array, addR: Float64Array) => {
    for (let i = 0; i < totalFrames; i++) {
      dstL[i] += addL[i];
      dstR[i] += addR[i];
    }
  };

  const routeTrackOutput = (
    trk: Float64BounceTrackInput,
    wetL: Float64Array,
    wetR: Float64Array
  ) => {
    if (!isAudible(trk)) return;
    const isMono = trk.channelFormat === 'mono' && !trk.inserts.some((i) => i.plugin && !i.bypassed && i.format !== 'mono');
    const [postL, postR] = panAndScale64(wetL, wetR, trk.volumeDb, trk.pan, isMono);

    for (const s of trk.sends || []) {
      if (!s.busId || s.muted) continue;
      const bL = busL.get(s.busId);
      const bR = busR.get(s.busId);
      if (!bL || !bR) continue;
      const [sL, sR] = panAndScale64(
        s.preFader ? wetL : postL,
        s.preFader ? wetR : postR,
        s.levelDb,
        0,
        false
      );
      mixInto64(bL, bR, sL, sR);
    }

    const dstL = trk.outputBusId !== 'master' ? busL.get(trk.outputBusId) : null;
    const dstR = trk.outputBusId !== 'master' ? busR.get(trk.outputBusId) : null;
    mixInto64(dstL || masterL, dstR || masterR, postL, postR);
  };

  // 1. Source tracks: Audio, Instrument, MIDI
  for (const trk of tracks) {
    if (trk.type !== 'audio' && trk.type !== 'instrument' && trk.type !== 'midi') continue;
    const rawL = new Float64Array(totalFrames);
    const rawR = new Float64Array(totalFrames);

    for (const clip of trk.clips || []) {
      if (clip.muted) continue;
      const cGain = dbToLin64(clip.gainDb);
      const startSample = Math.max(0, Math.round(clip.startSec * sr));

      if ((trk.type === 'midi' || trk.type === 'instrument' || clip.kind === 'midi') && clip.midiNotes?.length) {
        synthesizeMidiNotesFloat64(
          clip.midiNotes,
          trk.instrumentPreset || 'piano',
          clip.offsetSec || 0,
          clip.durationSec,
          startSample,
          rawL,
          rawR,
          sr,
          cGain
        );
        continue;
      }

      const buf = params.audioBuffers.get(clip.bufferKey);
      if (!buf || !buf.channels.length) continue;
      const srcSr = buf.sampleRate || sr;
      const ratio = srcSr / sr;
      const srcL = buf.channels[0];
      const srcR = buf.channels[Math.min(1, buf.channels.length - 1)];
      const clipFrames = Math.max(0, Math.min(totalFrames - startSample, Math.round(clip.durationSec * sr)));
      const fiFrames = Math.max(Math.round(0.003 * sr), Math.round((clip.fadeInSec || 0.003) * sr));
      const foFrames = Math.max(Math.round(0.003 * sr), Math.round((clip.fadeOutSec || 0.003) * sr));
      const offsetSrc = (clip.offsetSec || 0) * srcSr;

      for (let i = 0; i < clipFrames; i++) {
        const srcPos = offsetSrc + i * ratio;
        const i0 = Math.floor(srcPos);
        if (i0 < 0 || i0 >= srcL.length) continue;
        const i1 = Math.min(srcL.length - 1, i0 + 1);
        const frac = srcPos - i0;
        let vL = srcL[i0] * (1 - frac) + srcL[i1] * frac;
        let vR = srcR[i0] * (1 - frac) + srcR[i1] * frac;

        let env = cGain;
        if (i < fiFrames) {
          env *= Math.sin(((i + 1) / fiFrames) * (Math.PI * 0.5));
        }
        const rem = clipFrames - 1 - i;
        if (rem < foFrames) {
          env *= Math.sin(((rem + 1) / foFrames) * (Math.PI * 0.5));
        }
        rawL[startSample + i] += vL * env;
        rawR[startSample + i] += vR * env;
      }
    }

    const [wetL, wetR] = runInserts64(trk, rawL, rawR);
    routeTrackOutput(trk, wetL, wetR);
  }

  // 2. Topological Aux Input processing (supports cascaded Bus -> Aux -> Bus)
  const auxList = tracks.filter((t) => t.type === 'aux');
  let pending = [...auxList];
  for (let pass = 0; pass < auxList.length + 2 && pending.length > 0; pass++) {
    const nextPending: Float64BounceTrackInput[] = [];
    for (const aux of pending) {
      const inBusId = aux.inputSource.startsWith('bus:') ? aux.inputSource.slice(4) : '';
      const hasUpstreamPending = pending.some(
        (other) =>
          other !== aux &&
          inBusId &&
          (other.outputBusId === inBusId || other.sends.some((s) => s.busId === inBusId && !s.muted))
      );
      if (hasUpstreamPending) {
        nextPending.push(aux);
        continue;
      }
      const inL = inBusId && busL.has(inBusId) ? new Float64Array(busL.get(inBusId)!) : new Float64Array(totalFrames);
      const inR = inBusId && busR.has(inBusId) ? new Float64Array(busR.get(inBusId)!) : new Float64Array(totalFrames);
      const [wetL, wetR] = runInserts64(aux, inL, inR);
      routeTrackOutput(aux, wetL, wetR);
    }
    if (nextPending.length === pending.length) break;
    pending = nextPending;
  }

  // 3. Master Fader (Pro Tools architecture: Master fader trim BEFORE Master Inserts)
  const masterTrack = tracks.find((t) => t.type === 'master');
  let finalL: Float64Array = masterL;
  let finalR: Float64Array = masterR;
  if (masterTrack) {
    if (masterTrack.muted) {
      finalL = new Float64Array(totalFrames);
      finalR = new Float64Array(totalFrames);
    } else {
      const mGain = dbToLin64(masterTrack.volumeDb);
      if (Math.abs(mGain - 1.0) > 1e-6) {
        for (let i = 0; i < totalFrames; i++) {
          finalL[i] *= mGain;
          finalR[i] *= mGain;
        }
      }
      [finalL, finalR] = runInserts64(masterTrack, finalL, finalR);
    }
  }

  let peakLinear = 0;
  let clippedOutputSamples = 0;
  const outL32 = new Float32Array(totalFrames);
  const outR32 = new Float32Array(totalFrames);
  for (let i = 0; i < totalFrames; i++) {
    const al = Math.abs(finalL[i]);
    const ar = Math.abs(finalR[i]);
    if (al > peakLinear) peakLinear = al;
    if (ar > peakLinear) peakLinear = ar;
    if (al > 1.0) clippedOutputSamples++;
    if (ar > 1.0) clippedOutputSamples++;
    outL32[i] = finalL[i];
    outR32[i] = finalR[i];
  }

  const wavBytes = encodeWavFromFloat64(finalL, finalR, sr, params.bitDepth);
  return {
    wavBytes,
    sampleRate: sr,
    bitDepth: params.bitDepth,
    durationSec: totalFrames / sr,
    peakLinear,
    peakDb: peakLinear > 1e-9 ? 20 * Math.log10(peakLinear) : -120,
    internalHeadroomOverflowFree: true,
    clippedOutputSamples,
    leftFloat32: outL32,
    rightFloat32: outR32,
  };
}

export function encodeWavFromFloat64(
  left: Float64Array,
  right: Float64Array,
  sampleRate: number,
  bitDepth: 16 | 24 | 32
): Uint8Array {
  const numFrames = left.length;
  const numChannels = 2;
  const bytesPerSample = bitDepth === 32 ? 4 : bitDepth === 24 ? 3 : 2;
  const dataSize = numFrames * numChannels * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, bitDepth === 32 ? 3 : 1, true); // IEEE float vs PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * bytesPerSample, true);
  view.setUint16(32, numChannels * bytesPerSample, true);
  view.setUint16(34, bitDepth, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  let off = 44;
  if (bitDepth === 32) {
    for (let i = 0; i < numFrames; i++) {
      view.setFloat32(off, left[i], true); off += 4;
      view.setFloat32(off, right[i], true); off += 4;
    }
  } else if (bitDepth === 24) {
    for (let i = 0; i < numFrames; i++) {
      for (const sampleVal of [left[i], right[i]]) {
        const c = clamp64(sampleVal, -1.0, 1.0);
        const iv = Math.max(-8388608, Math.min(8388607, Math.round(c * 8388607)));
        view.setUint8(off, iv & 0xff);
        view.setUint8(off + 1, (iv >> 8) & 0xff);
        view.setUint8(off + 2, (iv >> 16) & 0xff);
        off += 3;
      }
    }
  } else {
    for (let i = 0; i < numFrames; i++) {
      for (const sampleVal of [left[i], right[i]]) {
        const c = clamp64(sampleVal, -1.0, 1.0);
        const iv = c < 0 ? Math.round(c * 0x8000) : Math.round(c * 0x7fff);
        view.setInt16(off, iv, true);
        off += 2;
      }
    }
  }

  return new Uint8Array(buffer);
}

/**
 * Standard MIDI File (.mid) Type-0 Binary Encoder.
 */
export function encodeStandardMidiFile(
  notes: DawMidiNote[],
  bpm = 120,
  trackName = 'SongwriterAI MIDI'
): Uint8Array {
  const ppqn = 480;
  const safeBpm = clamp64(bpm || 120, 30, 300);
  const usPerQuarter = Math.round(60_000_000 / safeBpm);

  const writeVlq = (val: number): number[] => {
    let v = Math.max(0, Math.round(val));
    const bytes: number[] = [v & 0x7f];
    while ((v >>= 7) > 0) bytes.unshift((v & 0x7f) | 0x80);
    return bytes;
  };

  interface MidiEvt { tick: number; bytes: number[] }
  const events: MidiEvt[] = [];

  // Track Name meta event
  const nameBytes = Array.from(new TextEncoder().encode(trackName.slice(0, 80)));
  events.push({ tick: 0, bytes: [0xff, 0x03, nameBytes.length, ...nameBytes] });
  // Tempo meta event
  events.push({
    tick: 0,
    bytes: [0xff, 0x51, 0x03, (usPerQuarter >> 16) & 0xff, (usPerQuarter >> 8) & 0xff, usPerQuarter & 0xff],
  });

  const secToTick = (sec: number) => Math.max(0, Math.round((sec * safeBpm * ppqn) / 60));
  for (const n of notes) {
    const pitch = Math.max(0, Math.min(127, Math.round(n.pitch)));
    const vel = Math.max(1, Math.min(127, Math.round(n.velocity || 96)));
    const t0 = secToTick(n.startSec);
    const t1 = Math.max(t0 + 1, secToTick(n.startSec + Math.max(0.02, n.durationSec)));
    events.push({ tick: t0, bytes: [0x90, pitch, vel] });
    events.push({ tick: t1, bytes: [0x80, pitch, 0x00] });
  }

  events.sort((a, b) => a.tick - b.tick);

  const trkData: number[] = [];
  let prevTick = 0;
  for (const ev of events) {
    const delta = Math.max(0, ev.tick - prevTick);
    prevTick = ev.tick;
    trkData.push(...writeVlq(delta), ...ev.bytes);
  }
  // End of Track
  trkData.push(0x00, 0xff, 0x2f, 0x00);

  const out = new Uint8Array(14 + 8 + trkData.length);
  const view = new DataView(out.buffer);
  const writeAscii = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) out[off + i] = s.charCodeAt(i);
  };
  writeAscii(0, 'MThd');
  view.setUint32(4, 6, false);
  view.setUint16(8, 0, false); // Type 0
  view.setUint16(10, 1, false); // 1 track
  view.setUint16(12, ppqn, false);

  writeAscii(14, 'MTrk');
  view.setUint32(18, trkData.length, false);
  out.set(trkData, 22);
  return out;
}

/**
 * Standard MIDI File (.mid) Type-0 & Type-1 Binary Parser.
 */
export function parseStandardMidiFile(
  buffer: ArrayBuffer,
  fallbackBpm = 120
): { notes: DawMidiNote[]; bpm: number; trackName: string } {
  const data = new Uint8Array(buffer);
  const view = new DataView(buffer);
  if (data.length < 14 || String.fromCharCode(data[0], data[1], data[2], data[3]) !== 'MThd') {
    throw new Error('Invalid Standard MIDI File (missing MThd header).');
  }
  const hdrLen = view.getUint32(4, false);
  const numTracks = view.getUint16(10, false);
  const division = view.getUint16(12, false);
  const ppqn = division > 0 && (division & 0x8000) === 0 ? division : 480;

  let bpm = clamp64(fallbackBpm || 120, 30, 300);
  let trackName = 'Imported MIDI';
  const notes: DawMidiNote[] = [];

  let pos = 8 + hdrLen;
  for (let trkIdx = 0; trkIdx < numTracks && pos + 8 <= data.length; trkIdx++) {
    const chunkId = String.fromCharCode(data[pos], data[pos + 1], data[pos + 2], data[pos + 3]);
    const chunkLen = view.getUint32(pos + 4, false);
    pos += 8;
    const end = Math.min(data.length, pos + chunkLen);
    if (chunkId !== 'MTrk') {
      pos = end;
      continue;
    }

    const readVlq = () => {
      let val = 0;
      while (pos < end) {
        const b = data[pos++];
        val = (val << 7) | (b & 0x7f);
        if ((b & 0x80) === 0) break;
      }
      return val;
    };

    let absTick = 0;
    let runningStatus = 0;
    const active = new Map<string, { tick: number; vel: number }>();

    while (pos < end) {
      absTick += readVlq();
      if (pos >= end) break;
      let status = data[pos];
      if (status < 0x80) {
        status = runningStatus;
      } else {
        pos++;
        if (status < 0xf0) runningStatus = status;
      }

      if (status === 0xff) {
        const metaType = data[pos++] || 0;
        const mLen = readVlq();
        if (metaType === 0x51 && mLen === 3 && pos + 3 <= end) {
          const us = (data[pos] << 16) | (data[pos + 1] << 8) | data[pos + 2];
          if (us > 0) bpm = clamp64(60_000_000 / us, 30, 300);
        } else if (metaType === 0x03 && mLen > 0 && pos + mLen <= end) {
          trackName = new TextDecoder().decode(data.slice(pos, pos + mLen)).trim() || trackName;
        }
        pos = Math.min(end, pos + mLen);
      } else if (status === 0xf0 || status === 0xf7) {
        const sLen = readVlq();
        pos = Math.min(end, pos + sLen);
      } else {
        const cmd = status & 0xf0;
        const ch = status & 0x0f;
        const d1 = data[pos++] ?? 0;
        const d2 = cmd !== 0xc0 && cmd !== 0xd0 ? (data[pos++] ?? 0) : 0;

        if (cmd === 0x90 && d2 > 0) {
          active.set(`${ch}:${d1}`, { tick: absTick, vel: d2 });
        } else if (cmd === 0x80 || (cmd === 0x90 && d2 === 0)) {
          const key = `${ch}:${d1}`;
          const start = active.get(key);
          if (start) {
            active.delete(key);
            const startSec = (start.tick / ppqn) * (60 / bpm);
            const durSec = Math.max(0.03, ((absTick - start.tick) / ppqn) * (60 / bpm));
            notes.push({
              id: `mid-${trkIdx}-${notes.length}-${start.tick}`,
              pitch: d1,
              startSec: Number(startSec.toFixed(5)),
              durationSec: Number(durSec.toFixed(5)),
              velocity: start.vel,
            });
          }
        }
      }
    }
    pos = end;
  }

  notes.sort((a, b) => a.startSec - b.startSec || a.pitch - b.pitch);
  return { notes, bpm: Number(bpm.toFixed(2)), trackName };
}

/**
 * Pure TypeScript Offline Audio-to-MIDI Pitch & Onset Detector (YIN / CMNDF Algorithm).
 * Converts recorded vocals, synths, bass, or melody audio clips into editable DawMidiNote[]
 * cleanly offline without ever mutating the original source WAV.
 */
export function convertAudioBufferToMidiNotes(
  channels: Float32Array[],
  sampleRate: number,
  options?: {
    minFreqHz?: number;
    maxFreqHz?: number;
    rmsGateDb?: number;
    minNoteDurationSec?: number;
    maxDurationSec?: number;
  }
): DawMidiNote[] {
  const sr = Math.max(8000, Math.round(sampleRate || 48000));
  const len = channels[0]?.length || 0;
  if (len < 512) return [];

  // Sum to mono float64 analysis buffer
  const maxFrames = options?.maxDurationSec ? Math.min(len, Math.round(options.maxDurationSec * sr)) : len;
  const mono = new Float64Array(maxFrames);
  const chNum = channels.length;
  for (let i = 0; i < maxFrames; i++) {
    let s = 0;
    for (let c = 0; c < chNum; c++) s += channels[c][i] || 0;
    mono[i] = s / chNum;
  }

  const minFreq = options?.minFreqHz ?? 65; // ~C2
  const maxFreq = options?.maxFreqHz ?? 1100; // ~C#6
  const rmsThresh = dbToLin64(options?.rmsGateDb ?? -38);
  const minDurSec = options?.minNoteDurationSec ?? 0.055;

  const winSize = Math.min(2048, Math.max(512, Math.round(sr * 0.04)));
  const hopSize = Math.max(128, Math.round(sr * 0.01)); // 10ms temporal precision
  const minLag = Math.max(2, Math.floor(sr / maxFreq));
  const maxLag = Math.min(Math.floor(winSize * 0.65), Math.ceil(sr / minFreq));

  interface FrameEst { timeSec: number; midi: number; rms: number; onset: boolean }
  const frames: FrameEst[] = [];
  let prevRms = 0;

  for (let start = 0; start + winSize <= maxFrames; start += hopSize) {
    let sumSq = 0;
    for (let i = 0; i < winSize; i++) {
      const v = mono[start + i];
      sumSq += v * v;
    }
    const rms = Math.sqrt(sumSq / winSize);
    const timeSec = start / sr;
    const onset = rms > rmsThresh && rms > prevRms * 1.65;
    prevRms = rms;

    if (rms < rmsThresh) {
      frames.push({ timeSec, midi: -1, rms, onset: false });
      continue;
    }

    // YIN difference function & cumulative mean normalized difference (CMNDF)
    const halfW = maxLag + 2;
    const diff = new Float64Array(halfW);
    for (let tau = 1; tau < halfW; tau++) {
      let acc = 0;
      for (let j = 0; j < winSize - halfW; j++) {
        const d = mono[start + j] - mono[start + j + tau];
        acc += d * d;
      }
      diff[tau] = acc;
    }

    const cmndf = new Float64Array(halfW);
    cmndf[0] = 1;
    let runningSum = 0;
    for (let tau = 1; tau < halfW; tau++) {
      runningSum += diff[tau];
      cmndf[tau] = runningSum > 0 ? (diff[tau] * tau) / runningSum : 1;
    }

    let bestTau = -1;
    const yinThreshold = 0.22;
    for (let tau = minLag; tau < halfW - 1; tau++) {
      if (cmndf[tau] < yinThreshold) {
        while (tau + 1 < halfW - 1 && cmndf[tau + 1] < cmndf[tau]) tau++;
        bestTau = tau;
        break;
      }
    }
    if (bestTau < 0) {
      let minVal = 1.0;
      for (let tau = minLag; tau < halfW - 1; tau++) {
        if (cmndf[tau] < minVal) {
          minVal = cmndf[tau];
          bestTau = tau;
        }
      }
      if (minVal > 0.45) bestTau = -1;
    }

    if (bestTau > 0) {
      const freq = sr / bestTau;
      const midi = Math.max(21, Math.min(108, Math.round(69 + 12 * Math.log2(freq / 440))));
      frames.push({ timeSec, midi, rms, onset });
    } else {
      frames.push({ timeSec, midi: -1, rms, onset: false });
    }
  }

  // Median 3-frame glitch filter
  const smoothed = frames.map((f, idx) => {
    if (f.midi < 0 || idx === 0 || idx === frames.length - 1) return f.midi;
    const a = frames[idx - 1].midi;
    const b = f.midi;
    const c = frames[idx + 1].midi;
    if (a >= 0 && c >= 0 && a === c && b !== a) return a;
    return b;
  });

  // Segment contiguous pitch & onset regions into clean DawMidiNote[]
  const hopSec = hopSize / sr;
  const outNotes: DawMidiNote[] = [];
  let curPitch = -1;
  let curStart = 0;
  let maxNoteRms = 0;

  const flushNote = (endSec: number) => {
    if (curPitch >= 0) {
      const dur = endSec - curStart;
      if (dur >= minDurSec) {
        const vel = Math.max(36, Math.min(127, Math.round(48 + Math.min(1, maxNoteRms * 2.4) * 79)));
        outNotes.push({
          id: `a2m-${outNotes.length}-${Math.round(curStart * 1000)}`,
          pitch: curPitch,
          startSec: Number(curStart.toFixed(4)),
          durationSec: Number(dur.toFixed(4)),
          velocity: vel,
        });
      }
    }
    curPitch = -1;
    maxNoteRms = 0;
  };

  for (let i = 0; i < frames.length; i++) {
    const pitch = smoothed[i];
    const f = frames[i];
    if (pitch < 0) {
      flushNote(f.timeSec);
      continue;
    }
    if (curPitch < 0) {
      curPitch = pitch;
      curStart = f.timeSec;
      maxNoteRms = f.rms;
    } else if (pitch !== curPitch || (f.onset && f.timeSec - curStart > minDurSec * 1.4)) {
      flushNote(f.timeSec);
      curPitch = pitch;
      curStart = f.timeSec;
      maxNoteRms = f.rms;
    } else if (f.rms > maxNoteRms) {
      maxNoteRms = f.rms;
    }
  }
  if (frames.length > 0) {
    flushNote(frames[frames.length - 1].timeSec + hopSec);
  }

  return outNotes;
}
