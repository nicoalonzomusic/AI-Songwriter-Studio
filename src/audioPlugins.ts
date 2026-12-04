export type AudioPluginFormat = 'VST3' | 'AAX' | 'AU' | 'VST2' | 'CLAP' | 'BuiltIn';

export type BuiltInPluginEngineId =
  | 'eq3'
  | 'dyn3'
  | 'dverb'
  | 'moddelay'
  | 'saturation'
  | 'pitchtune'
  | 'maxim';

export interface AudioPluginDescriptor {
  id: string;
  name: string;
  vendor: string;
  format: AudioPluginFormat;
  category: string;
  engine: BuiltInPluginEngineId;
  path?: string;
  source: 'os-scan' | 'browser-folder' | 'builtin';
}

export interface AudioPluginSlotParams {
  mix: number; // 0..100 (%)
  outputGainDb: number; // -12..+12 dB
  eqLowDb: number; // -12..+12
  eqMidDb: number; // -12..+12
  eqHighDb: number; // -12..+12
  compThreshDb: number; // -40..0
  compRatio: number; // 1..20
  reverbDecay: number; // 0.3..4.5s
  delayTimeMs: number; // 20..650ms
  delayFeedback: number; // 0..75%
  drive: number; // 0..100%
  tuneCents: number; // -100..+100 cents
}

export interface AudioPluginSlotState {
  slotIndex: number; // 0..4 (Inserts A..E)
  slotLabel: string; // 'A'..'E'
  plugin: AudioPluginDescriptor | null;
  bypassed: boolean;
  params: AudioPluginSlotParams;
}

export const INSERT_SLOT_LABELS = ['A', 'B', 'C', 'D', 'E'] as const;

export const DEFAULT_PLUGIN_PARAMS: AudioPluginSlotParams = {
  mix: 65,
  outputGainDb: 0,
  eqLowDb: 1.5,
  eqMidDb: 0,
  eqHighDb: 2.0,
  compThreshDb: -16,
  compRatio: 4,
  reverbDecay: 1.6,
  delayTimeMs: 185,
  delayFeedback: 28,
  drive: 25,
  tuneCents: 0,
};

export const BUILTIN_PRO_TOOLS_PLUGINS: AudioPluginDescriptor[] = [
  {
    id: 'pt-eq3-7band',
    name: 'EQ3 7-Band',
    vendor: 'Avid Pro Tools',
    format: 'BuiltIn',
    category: 'EQ',
    engine: 'eq3',
    source: 'builtin',
  },
  {
    id: 'pt-dyn3-comp',
    name: 'Dyn3 Compressor/Limiter',
    vendor: 'Avid Pro Tools',
    format: 'BuiltIn',
    category: 'Dynamics',
    engine: 'dyn3',
    source: 'builtin',
  },
  {
    id: 'pt-dverb',
    name: 'D-Verb',
    vendor: 'Avid Pro Tools',
    format: 'BuiltIn',
    category: 'Reverb',
    engine: 'dverb',
    source: 'builtin',
  },
  {
    id: 'pt-mod-delay-iii',
    name: 'Mod Delay III',
    vendor: 'Avid Pro Tools',
    format: 'BuiltIn',
    category: 'Delay',
    engine: 'moddelay',
    source: 'builtin',
  },
  {
    id: 'pt-lofi-sat',
    name: 'Lo-Fi / Tape Saturator',
    vendor: 'Avid Pro Tools',
    format: 'BuiltIn',
    category: 'Harmonic',
    engine: 'saturation',
    source: 'builtin',
  },
  {
    id: 'pt-pitch-tune',
    name: 'Vocal Doubler / Fine Tune',
    vendor: 'Studio DSP',
    format: 'BuiltIn',
    category: 'Pitch / Modulation',
    engine: 'pitchtune',
    source: 'builtin',
  },
  {
    id: 'pt-maxim',
    name: 'Maxim Limiter',
    vendor: 'Avid Pro Tools',
    format: 'BuiltIn',
    category: 'Mastering',
    engine: 'maxim',
    source: 'builtin',
  },
];

export function createEmptyInsertSlots(): AudioPluginSlotState[] {
  return INSERT_SLOT_LABELS.map((label, idx) => ({
    slotIndex: idx,
    slotLabel: label,
    plugin: null,
    bypassed: false,
    params: { ...DEFAULT_PLUGIN_PARAMS },
  }));
}

export function inferPluginCategoryAndEngine(rawName: string): {
  category: string;
  engine: BuiltInPluginEngineId;
} {
  const n = String(rawName || '').toLowerCase();
  if (/auto[-\s]?tune|melodyne|pitch|waves tune|metatune|little alterboy|formant|vocoder/.test(n)) {
    return { category: 'Pitch / Vocal Tune', engine: 'pitchtune' };
  }
  if (/reverb|verb|valhalla|room|hall|plate|shimmer|altiverb|pure plate|rverb/.test(n)) {
    return { category: 'Reverb', engine: 'dverb' };
  }
  if (/delay|echo|echoboy|h-delay|repeater|timeless/.test(n)) {
    return { category: 'Delay', engine: 'moddelay' };
  }
  if (/eq|pro-q|q10|req|pultec|api 550|ssl g-eq|kirchhoff|maag|air eq/.test(n)) {
    return { category: 'EQ', engine: 'eq3' };
  }
  if (/limit|maxim|pro-l|l1|l2|l3|ozone|fg-x|stealth/.test(n)) {
    return { category: 'Limiter / Mastering', engine: 'maxim' };
  }
  if (/satur|decapitator|saturn|j37|kramer|tape|tube|thermal|rc-20|distort|crush|camel/.test(n)) {
    return { category: 'Saturation / Analog', engine: 'saturation' };
  }
  if (/comp|cla-2a|cla-76|cla-3a|1176|la-2a|pro-c|rcomp|rvox|c4|c6|multiband|dyn|gate|transient|smack/.test(n)) {
    return { category: 'Dynamics / Compression', engine: 'dyn3' };
  }
  return { category: 'Studio Effect', engine: 'eq3' };
}

export function detectPluginFormatFromFilename(fileName: string): AudioPluginFormat | null {
  const lower = String(fileName || '').toLowerCase();
  if (lower.endsWith('.vst3')) return 'VST3';
  if (lower.endsWith('.aaxplugin') || lower.endsWith('.aax')) return 'AAX';
  if (lower.endsWith('.component')) return 'AU';
  if (lower.endsWith('.clap')) return 'CLAP';
  if (lower.endsWith('.dll') || lower.endsWith('.vst')) return 'VST2';
  return null;
}

export function extractPluginsFromFileList(files: FileList | File[]): AudioPluginDescriptor[] {
  const list = Array.from(files || []);
  const byKey = new Map<string, AudioPluginDescriptor>();

  for (const f of list) {
    const rel = ((f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name || '').replace(/\\/g, '/');
    const segments = rel.split('/').filter(Boolean);

    // Check either filename itself OR bundle folder segment (e.g. "Pro-Q 3.vst3/Contents/x86_64-win/Pro-Q 3.vst3")
    let matchedSegment = '';
    let fmt: AudioPluginFormat | null = null;
    for (const seg of segments) {
      const detected = detectPluginFormatFromFilename(seg);
      if (detected) {
        matchedSegment = seg;
        fmt = detected;
        break;
      }
    }
    if (!fmt || !matchedSegment) {
      const fallbackFmt = detectPluginFormatFromFilename(f.name);
      if (!fallbackFmt) continue;
      matchedSegment = f.name;
      fmt = fallbackFmt;
    }

    const cleanName = matchedSegment.replace(/\.(vst3|aaxplugin|aax|component|clap|dll|vst)$/i, '').trim();
    if (!cleanName || cleanName.length < 2) continue;
    const dedupKey = `${fmt}:${cleanName.toLowerCase()}`;
    if (byKey.has(dedupKey)) continue;

    const { category, engine } = inferPluginCategoryAndEngine(cleanName);
    byKey.set(dedupKey, {
      id: `local_${fmt.toLowerCase()}_${cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`,
      name: cleanName,
      vendor: segments.length > 2 ? segments[0] : 'Installed on Computer',
      format: fmt,
      category,
      engine,
      path: rel,
      source: 'browser-folder',
    });
  }

  return Array.from(byKey.values()).sort((a, b) => a.name.localeCompare(b.name));
}

export function defaultParamsForEngine(engine: BuiltInPluginEngineId): AudioPluginSlotParams {
  switch (engine) {
    case 'eq3':
      return { ...DEFAULT_PLUGIN_PARAMS, mix: 100, eqLowDb: 1.5, eqMidDb: -1.0, eqHighDb: 2.5 };
    case 'dyn3':
      return { ...DEFAULT_PLUGIN_PARAMS, mix: 100, compThreshDb: -18, compRatio: 4, outputGainDb: 1.5 };
    case 'dverb':
      return { ...DEFAULT_PLUGIN_PARAMS, mix: 32, reverbDecay: 1.8 };
    case 'moddelay':
      return { ...DEFAULT_PLUGIN_PARAMS, mix: 28, delayTimeMs: 210, delayFeedback: 30 };
    case 'saturation':
      return { ...DEFAULT_PLUGIN_PARAMS, mix: 45, drive: 38 };
    case 'pitchtune':
      return { ...DEFAULT_PLUGIN_PARAMS, mix: 55, tuneCents: 12 };
    case 'maxim':
      return { ...DEFAULT_PLUGIN_PARAMS, mix: 100, compThreshDb: -8, compRatio: 16, outputGainDb: 2.0 };
    default:
      return { ...DEFAULT_PLUGIN_PARAMS };
  }
}

function createImpulseResponseBuffer(ctx: BaseAudioContext, decaySec: number): AudioBuffer {
  const sr = ctx.sampleRate || 48000;
  const clampedDecay = Math.max(0.25, Math.min(5.0, decaySec || 1.6));
  const length = Math.max(1024, Math.floor(sr * clampedDecay));
  const buf = ctx.createBuffer(2, length, sr);
  for (let ch = 0; ch < 2; ch++) {
    const data = buf.getChannelData(ch);
    let seed = (ch + 1) * 1337;
    for (let i = 0; i < length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const white = (seed / 0xffffffff) * 2 - 1;
      const env = Math.pow(1 - i / length, 2.4);
      data[i] = white * env * 0.45;
    }
  }
  return buf;
}

function makeSoftClipCurve(drivePct: number): Float32Array<ArrayBuffer> {
  const n = 1024;
  const buf = new ArrayBuffer(n * 4);
  const curve = new Float32Array(buf);
  const amount = 1 + (Math.max(0, Math.min(100, drivePct)) / 100) * 14;
  const norm = Math.tanh(amount);
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / (n - 1) - 1;
    curve[i] = Math.tanh(x * amount) / norm;
  }
  return curve;
}

export interface BuiltPluginGraph {
  input: AudioNode;
  output: AudioNode;
  cleanup: () => void;
}

/**
 * Construct a real-time Web Audio DSP chain from the ordered Pro Tools Inserts A-E rack slots.
 * Runs sample-accurate parallel dry/wet routing per active unbypassed slot.
 */
export function buildWebAudioInsertChain(
  ctx: AudioContext,
  slots: AudioPluginSlotState[],
  destination: AudioNode
): BuiltPluginGraph {
  const masterIn = ctx.createGain();
  masterIn.gain.value = 1;
  const masterOut = ctx.createGain();
  masterOut.gain.value = 1;

  const nodesToDisconnect: AudioNode[] = [masterIn, masterOut];
  const activeSlots = (slots || []).filter((s) => s.plugin && !s.bypassed);

  if (activeSlots.length === 0) {
    masterIn.connect(masterOut);
    masterOut.connect(destination);
    return {
      input: masterIn,
      output: masterOut,
      cleanup: () => {
        nodesToDisconnect.forEach((n) => {
          try {
            n.disconnect();
          } catch {}
        });
      },
    };
  }

  let cursor: AudioNode = masterIn;

  for (const slot of activeSlots) {
    const plugin = slot.plugin!;
    const p = slot.params || DEFAULT_PLUGIN_PARAMS;
    const wetRatio = Math.max(0, Math.min(1, (Number(p.mix) ?? 65) / 100));
    const outGainLin = Math.pow(10, Math.max(-18, Math.min(18, Number(p.outputGainDb) || 0)) / 20);

    const slotSum = ctx.createGain();
    slotSum.gain.value = outGainLin;
    const dryGain = ctx.createGain();
    const wetGain = ctx.createGain();
    nodesToDisconnect.push(slotSum, dryGain, wetGain);

    if (plugin.engine === 'eq3') {
      dryGain.gain.value = 0;
      wetGain.gain.value = 1;

      const low = ctx.createBiquadFilter();
      low.type = 'lowshelf';
      low.frequency.value = 110;
      low.gain.value = Math.max(-14, Math.min(14, p.eqLowDb)) * wetRatio;

      const mid = ctx.createBiquadFilter();
      mid.type = 'peaking';
      mid.frequency.value = 1200;
      mid.Q.value = 1.0;
      mid.gain.value = Math.max(-14, Math.min(14, p.eqMidDb)) * wetRatio;

      const high = ctx.createBiquadFilter();
      high.type = 'highshelf';
      high.frequency.value = 6800;
      high.gain.value = Math.max(-14, Math.min(14, p.eqHighDb)) * wetRatio;

      cursor.connect(low);
      low.connect(mid);
      mid.connect(high);
      high.connect(wetGain);
      wetGain.connect(slotSum);
      nodesToDisconnect.push(low, mid, high);
    } else if (plugin.engine === 'dyn3' || plugin.engine === 'maxim') {
      dryGain.gain.value = 1 - wetRatio;
      wetGain.gain.value = wetRatio;

      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = Math.max(-50, Math.min(-0.2, p.compThreshDb));
      comp.ratio.value = Math.max(1, Math.min(20, plugin.engine === 'maxim' ? Math.max(10, p.compRatio) : p.compRatio));
      comp.knee.value = plugin.engine === 'maxim' ? 0.5 : 4.0;
      comp.attack.value = plugin.engine === 'maxim' ? 0.001 : 0.006;
      comp.release.value = plugin.engine === 'maxim' ? 0.08 : 0.14;

      cursor.connect(dryGain);
      cursor.connect(comp);
      comp.connect(wetGain);
      dryGain.connect(slotSum);
      wetGain.connect(slotSum);
      nodesToDisconnect.push(comp);
    } else if (plugin.engine === 'dverb') {
      dryGain.gain.value = 1 - wetRatio * 0.5;
      wetGain.gain.value = wetRatio * 0.85;

      const convolver = ctx.createConvolver();
      convolver.buffer = createImpulseResponseBuffer(ctx, p.reverbDecay);
      const damp = ctx.createBiquadFilter();
      damp.type = 'lowpass';
      damp.frequency.value = 7200;

      cursor.connect(dryGain);
      cursor.connect(convolver);
      convolver.connect(damp);
      damp.connect(wetGain);
      dryGain.connect(slotSum);
      wetGain.connect(slotSum);
      nodesToDisconnect.push(convolver, damp);
    } else if (plugin.engine === 'moddelay') {
      dryGain.gain.value = 1;
      wetGain.gain.value = wetRatio * 0.7;

      const delay = ctx.createDelay(1.0);
      delay.delayTime.value = Math.max(0.01, Math.min(0.9, (p.delayTimeMs || 185) / 1000));
      const fb = ctx.createGain();
      fb.gain.value = Math.max(0, Math.min(0.82, (p.delayFeedback || 28) / 100));
      const damp = ctx.createBiquadFilter();
      damp.type = 'lowpass';
      damp.frequency.value = 4600;

      cursor.connect(dryGain);
      cursor.connect(delay);
      delay.connect(damp);
      damp.connect(fb);
      fb.connect(delay);
      damp.connect(wetGain);
      dryGain.connect(slotSum);
      wetGain.connect(slotSum);
      nodesToDisconnect.push(delay, fb, damp);
    } else if (plugin.engine === 'saturation') {
      dryGain.gain.value = 1 - wetRatio;
      wetGain.gain.value = wetRatio;

      const shaper = ctx.createWaveShaper();
      shaper.curve = makeSoftClipCurve(p.drive);
      shaper.oversample = '2x';
      const tone = ctx.createBiquadFilter();
      tone.type = 'lowshelf';
      tone.frequency.value = 200;
      tone.gain.value = 2.0;

      cursor.connect(dryGain);
      cursor.connect(shaper);
      shaper.connect(tone);
      tone.connect(wetGain);
      dryGain.connect(slotSum);
      wetGain.connect(slotSum);
      nodesToDisconnect.push(shaper, tone);
    } else {
      // pitchtune / doubling / presence vocal clarity chain
      dryGain.gain.value = 1 - wetRatio * 0.45;
      wetGain.gain.value = wetRatio * 0.65;

      const delay = ctx.createDelay(0.1);
      delay.delayTime.value = 0.014 + Math.abs(p.tuneCents || 0) * 0.00018;
      const formantPeak = ctx.createBiquadFilter();
      formantPeak.type = 'peaking';
      formantPeak.frequency.value = 2800 + (p.tuneCents || 0) * 6;
      formantPeak.Q.value = 1.4;
      formantPeak.gain.value = 3.5;

      cursor.connect(dryGain);
      cursor.connect(delay);
      delay.connect(formantPeak);
      formantPeak.connect(wetGain);
      dryGain.connect(slotSum);
      wetGain.connect(slotSum);
      nodesToDisconnect.push(delay, formantPeak);
    }

    cursor = slotSum;
  }

  cursor.connect(masterOut);
  masterOut.connect(destination);

  return {
    input: masterIn,
    output: masterOut,
    cleanup: () => {
      nodesToDisconnect.forEach((n) => {
        try {
          n.disconnect();
        } catch {}
      });
    },
  };
}
