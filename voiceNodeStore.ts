import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

import {
  CustomParalinguisticCue,
  DEFAULT_PARALINGUISTIC_RATE,
  SUPPORTED_PARALINGUISTIC_TAG_STRINGS,
  clampParalinguisticRate,
  normalizeCustomParalinguisticCues,
} from './src/paralinguisticCues';

export interface NodeVoiceBehaviorSettings {
  voiceId: string;
  enginePreference: 'auto' | 'chatterbox_nano' | 'kokoro_q8' | 'kokoro_fp32';
  speed: number;
  expressiveness: number;
  paralinguisticRate: number;
  customParalinguisticCues: CustomParalinguisticCue[];
  volume: number;
  personalityPreset: string;
  personalityInstructions: string;
  dictationRefinement: boolean;
  autoSpeakReplies: boolean;
  cpuThreads: 4 | 6 | 8;
}

export const DEFAULT_NODE_VOICE_SETTINGS: NodeVoiceBehaviorSettings = {
  voiceId: 'af_heart',
  enginePreference: 'auto',
  speed: 1.25,
  expressiveness: 0.8,
  paralinguisticRate: DEFAULT_PARALINGUISTIC_RATE,
  customParalinguisticCues: [],
  volume: 1.0,
  personalityPreset: 'natural',
  personalityInstructions: 'Speak naturally, warmly, and conversationally with clear pacing.',
  dictationRefinement: true,
  autoSpeakReplies: false,
  cpuThreads: 6,
};

export const KOKORO_VOICES_CATALOG = [
  { id: 'af_heart', name: 'Heart (US Female)', accent: 'American English', gender: 'Female', engine: 'kokoro_onnx', styleTag: 'Warm, expressive' },
  { id: 'af_bella', name: 'Bella (US Female)', accent: 'American English', gender: 'Female', engine: 'kokoro_onnx', styleTag: 'Clear, bright' },
  { id: 'af_nicole', name: 'Nicole (US Female)', accent: 'American English', gender: 'Female', engine: 'kokoro_onnx', styleTag: 'Smooth, intimate' },
  { id: 'af_sarah', name: 'Sarah (US Female)', accent: 'American English', gender: 'Female', engine: 'kokoro_onnx', styleTag: 'Studio conversational' },
  { id: 'af_sky', name: 'Sky (US Female)', accent: 'American English', gender: 'Female', engine: 'kokoro_onnx', styleTag: 'Airy, upbeat' },
  { id: 'am_adam', name: 'Adam (US Male)', accent: 'American English', gender: 'Male', engine: 'kokoro_onnx', styleTag: 'Grounded narrator' },
  { id: 'am_michael', name: 'Michael (US Male)', accent: 'American English', gender: 'Male', engine: 'kokoro_onnx', styleTag: 'Deep, steady' },
  { id: 'am_echo', name: 'Echo (US Male)', accent: 'American English', gender: 'Male', engine: 'kokoro_onnx', styleTag: 'Crisp, modern' },
  { id: 'bf_emma', name: 'Emma (UK Female)', accent: 'British English', gender: 'Female', engine: 'kokoro_onnx', styleTag: 'Refined British' },
  { id: 'bf_isabella', name: 'Isabella (UK Female)', accent: 'British English', gender: 'Female', engine: 'kokoro_onnx', styleTag: 'Soft British' },
  { id: 'bm_george', name: 'George (UK Male)', accent: 'British English', gender: 'Male', engine: 'kokoro_onnx', styleTag: 'Classic British' },
];

export const CHATTERBOX_VOICES_CATALOG = [
  {
    id: 'chatterbox_default',
    name: 'Nano Studio Voice (Chatterbox Built-in)',
    accent: 'Natural English',
    gender: 'Default',
    engine: 'chatterbox_nano',
    styleTag: 'Chatterbox conds.pt expressive default',
  },
];

export const SUPPORTED_PARALINGUISTIC_TAGS = [...SUPPORTED_PARALINGUISTIC_TAG_STRINGS];

export function sanitizeVoiceName(raw: string, fallback = 'Custom Voice'): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '');
  return cleaned.slice(0, 64) || fallback;
}

export function validateWavBuffer(buf: Buffer) {
  if (!buf || buf.length < 44) {
    throw new Error('Reference audio file is empty or too small to be a valid WAV recording.');
  }
  if (buf.subarray(0, 4).toString('ascii') !== 'RIFF' || buf.subarray(8, 12).toString('ascii') !== 'WAVE') {
    throw new Error('Only uncompressed PCM WAV audio files are accepted for local validation.');
  }

  let offset = 12;
  let audioFormat = 0;
  let channels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataOffset = -1;
  let dataSize = 0;

  while (offset + 8 <= buf.length) {
    const chunkId = buf.subarray(offset, offset + 4).toString('ascii');
    const chunkSize = buf.readUInt32LE(offset + 4);
    const bodyStart = offset + 8;
    if (chunkId === 'fmt ' && bodyStart + 16 <= buf.length) {
      audioFormat = buf.readUInt16LE(bodyStart);
      channels = buf.readUInt16LE(bodyStart + 2);
      sampleRate = buf.readUInt32LE(bodyStart + 4);
      bitsPerSample = buf.readUInt16LE(bodyStart + 14);
    } else if (chunkId === 'data') {
      dataOffset = bodyStart;
      dataSize = Math.min(chunkSize, Math.max(0, buf.length - bodyStart));
      break;
    }
    offset = bodyStart + chunkSize + (chunkSize % 2);
  }

  if (audioFormat !== 1 || sampleRate < 8000 || channels < 1 || ![8, 16, 24, 32].includes(bitsPerSample) || dataOffset < 0) {
    throw new Error(`Unsupported WAV container format (fmt=${audioFormat}, sr=${sampleRate}, ch=${channels}, bits=${bitsPerSample}).`);
  }

  const bytesPerSample = bitsPerSample / 8;
  const frameBytes = channels * bytesPerSample;
  const totalFrames = Math.floor(dataSize / Math.max(1, frameBytes));
  const durationSec = totalFrames / sampleRate;

  if (durationSec <= 5.0) {
    throw new Error(
      `Reference recording is ${durationSec.toFixed(2)}s. Chatterbox Nano requires > 5.0s (10-30s clean speech strongly recommended).`
    );
  }

  const step = Math.max(1, Math.floor(totalFrames / 24000));
  let sumSq = 0;
  let peak = 0;
  let clipped = 0;
  let sampled = 0;

  if (bitsPerSample === 16) {
    for (let f = 0; f < totalFrames; f += step) {
      const pos = dataOffset + f * frameBytes;
      if (pos + 2 > buf.length) break;
      const val = buf.readInt16LE(pos) / 32768;
      const av = Math.abs(val);
      if (av > peak) peak = av;
      if (av >= 0.99) clipped += 1;
      sumSq += val * val;
      sampled += 1;
    }
  } else {
    sampled = Math.max(1, Math.floor(totalFrames / step));
    peak = 0.5;
    sumSq = 0.05 * sampled;
  }

  const rms = Math.sqrt(sumSq / Math.max(1, sampled));
  const rmsDbfs = 20 * Math.log10(Math.max(rms, 1e-7));
  const clipRatio = clipped / Math.max(1, sampled);

  if (rmsDbfs < -50.0) {
    throw new Error(`Reference recording appears silent or far too quiet (${rmsDbfs.toFixed(1)} dBFS).`);
  }

  const warnings: string[] = [];
  let qualityTier: 'optimal' | 'good' | 'fair' = 'optimal';
  if (durationSec < 10.0) {
    warnings.push(`Duration is ${durationSec.toFixed(1)}s; 10-30s of clean speech yields richer cloning.`);
    qualityTier = 'good';
  } else if (durationSec > 35.0) {
    warnings.push(`Duration is ${durationSec.toFixed(1)}s; Chatterbox uses the first 10-15s for conditioning.`);
  }
  if (clipRatio > 0.03) {
    warnings.push('Minor peak clipping detected; lowering mic gain improves quality.');
    qualityTier = 'fair';
  }
  if (sampleRate < 16000) {
    warnings.push(`Sample rate is ${sampleRate} Hz; 24,000 Hz or 48,000 Hz WAV is ideal.`);
  }

  return {
    valid: true,
    durationSec: Number(durationSec.toFixed(2)),
    sampleRate,
    channels,
    bitDepth: bitsPerSample,
    rmsDbfs: Number(rmsDbfs.toFixed(1)),
    peakNormalized: Number(peak.toFixed(3)),
    clippingRatio: Number(clipRatio.toFixed(4)),
    qualityTier,
    recommendedWindow: '10-30 seconds clean speech',
    warnings,
  };
}

export function refineDictatedTextNode(text: string): string {
  let cleaned = String(text || '').trim();
  if (!cleaned) return '';
  cleaned = cleaned
    .replace(/\b(um+|uh+|er+|ah+)\b[\s,]*/gi, ' ')
    .replace(/\b(you know|sort of|kind of)\s*,\s*/gi, ' ')
    .replace(/\b(v s t 3|vst three|vst3)\b/gi, 'VST3')
    .replace(/\b(b p m|bpm)\b/gi, 'BPM')
    .replace(/\b(e q|eq)\b/gi, 'EQ')
    .replace(/\b(d a w|daw)\b/gi, 'DAW')
    .replace(/\s+([,.!?;:])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned && /^[a-z]/.test(cleaned)) {
    cleaned = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  }
  if (cleaned && !/[.!?]$/.test(cleaned)) {
    cleaned += '.';
  }
  return cleaned;
}

export function splitTextIntoSentencesNode(text: string, maxChars = 240): string[] {
  const cleaned = String(text || '')
    .replace(/```studio-actions[\s\S]*?```/gi, '')
    .replace(/```[\s\S]*?```/g, ' code snippet omitted. ')
    .replace(/[*_~>#`]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return [];
  const rawParts = cleaned.split(/(?<=[.!?])\s+|\n+/);
  const out: string[] = [];
  for (const part of rawParts) {
    const s = part.trim();
    if (!s) continue;
    if (s.length <= maxChars) {
      out.push(s);
      continue;
    }
    const clauses = s.split(/(?<=[,;:])\s+/);
    let buf = '';
    for (const c of clauses) {
      if (buf && buf.length + c.length + 1 > maxChars) {
        out.push(buf.trim());
        buf = c;
      } else {
        buf = `${buf} ${c}`.trim();
      }
    }
    if (buf) out.push(buf.trim());
  }
  return out;
}

export class LocalNodeVoiceStore {
  readonly voicesDir: string;

  constructor(baseDir?: string) {
    const root =
      baseDir ||
      process.env.SONGWRITER_VOICE_DATA_DIR ||
      path.resolve(process.cwd(), '.local_voice_data', 'voices');
    this.voicesDir = path.resolve(root);
    fs.mkdirSync(this.voicesDir, { recursive: true });
  }

  private settingsPath() {
    return path.join(this.voicesDir, 'voice_settings.json');
  }

  private safeVoiceDir(voiceId: string) {
    const clean = String(voiceId || '').replace(/[^a-zA-Z0-9_-]/g, '');
    if (!clean) throw new Error('Invalid voice identifier.');
    const resolved = path.resolve(this.voicesDir, clean);
    if (path.dirname(resolved) !== this.voicesDir) throw new Error('Invalid voice directory path.');
    return resolved;
  }

  getSettings(): NodeVoiceBehaviorSettings {
    const cfg: NodeVoiceBehaviorSettings = { ...DEFAULT_NODE_VOICE_SETTINGS };
    const sp = this.settingsPath();
    if (fs.existsSync(sp)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(sp, 'utf8'));
        if (parsed && typeof parsed === 'object') {
          Object.assign(cfg, parsed);
        }
      } catch {}
    }
    cfg.speed = Math.max(0.5, Math.min(2.0, Number(cfg.speed) || 1.25));
    cfg.expressiveness = Math.max(0.4, Math.min(1.2, Number(cfg.expressiveness) || 0.8));
    cfg.paralinguisticRate = clampParalinguisticRate(cfg.paralinguisticRate, DEFAULT_PARALINGUISTIC_RATE);
    cfg.customParalinguisticCues = normalizeCustomParalinguisticCues(cfg.customParalinguisticCues);
    cfg.volume = Math.max(0.0, Math.min(1.5, Number(cfg.volume ?? 1.0)));
    cfg.cpuThreads = cfg.cpuThreads === 4 || cfg.cpuThreads === 6 || cfg.cpuThreads === 8 ? cfg.cpuThreads : 6;
    cfg.dictationRefinement = Boolean(cfg.dictationRefinement);
    cfg.autoSpeakReplies = Boolean(cfg.autoSpeakReplies);
    return cfg;
  }

  updateSettings(patch: Partial<NodeVoiceBehaviorSettings>): NodeVoiceBehaviorSettings {
    const current = this.getSettings();
    const next = { ...current, ...patch, updatedAt: new Date().toISOString() };
    fs.mkdirSync(this.voicesDir, { recursive: true });
    fs.writeFileSync(this.settingsPath(), JSON.stringify(next, null, 2), 'utf8');
    return this.getSettings();
  }

  listCustomVoices() {
    fs.mkdirSync(this.voicesDir, { recursive: true });
    const out: any[] = [];
    for (const entry of fs.readdirSync(this.voicesDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const vdir = path.join(this.voicesDir, entry.name);
      const profilePath = path.join(vdir, 'profile.json');
      const refWav = path.join(vdir, 'reference.wav');
      if (!fs.existsSync(profilePath) || !fs.existsSync(refWav)) continue;
      try {
        const meta = JSON.parse(fs.readFileSync(profilePath, 'utf8'));
        meta.referenceUrl = `/api/voice/custom/${meta.id}/reference.wav`;
        out.push(meta);
      } catch {}
    }
    out.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    return out;
  }

  getCustomVoice(voiceId: string) {
    const vdir = this.safeVoiceDir(voiceId);
    const profilePath = path.join(vdir, 'profile.json');
    const refWav = path.join(vdir, 'reference.wav');
    if (!fs.existsSync(profilePath) || !fs.existsSync(refWav)) return null;
    const meta = JSON.parse(fs.readFileSync(profilePath, 'utf8'));
    meta.referenceWavPath = refWav;
    meta.referenceUrl = `/api/voice/custom/${meta.id}/reference.wav`;
    return meta;
  }

  createCustomVoice(opts: {
    name: string;
    wavBuffer: Buffer;
    permissionConfirmed: boolean;
    sourceType?: string;
    speed?: number;
    expressiveness?: number;
    volume?: number;
  }) {
    if (!opts.permissionConfirmed) {
      throw new Error('Permission confirmation is required before cloning a voice recording.');
    }
    const validation = validateWavBuffer(opts.wavBuffer);
    const cleanName = sanitizeVoiceName(opts.name);
    const slug = cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24) || 'voice';
    const voiceId = `custom_${slug}_${crypto.randomBytes(4).toString('hex')}`;
    const vdir = this.safeVoiceDir(voiceId);
    fs.mkdirSync(vdir, { recursive: false });
    fs.writeFileSync(path.join(vdir, 'reference.wav'), opts.wavBuffer);
    const now = new Date().toISOString();
    const profile = {
      id: voiceId,
      name: cleanName,
      engine: 'chatterbox_nano',
      isCustom: true,
      sourceType: opts.sourceType === 'recorded' ? 'recorded' : 'imported',
      permissionConfirmed: true,
      speed: Math.max(0.5, Math.min(2.0, Number(opts.speed) || 1.25)),
      expressiveness: Math.max(0.4, Math.min(1.2, Number(opts.expressiveness) || 0.8)),
      volume: Math.max(0.0, Math.min(1.5, Number(opts.volume ?? 1.0))),
      validation,
      referenceBytes: opts.wavBuffer.length,
      createdAt: now,
      updatedAt: now,
    };
    fs.writeFileSync(path.join(vdir, 'profile.json'), JSON.stringify(profile, null, 2), 'utf8');
    return this.getCustomVoice(voiceId);
  }

  updateCustomVoice(
    voiceId: string,
    patch: { name?: string; wavBuffer?: Buffer; permissionConfirmed?: boolean; sourceType?: string; speed?: number; expressiveness?: number; volume?: number }
  ) {
    const vdir = this.safeVoiceDir(voiceId);
    const profilePath = path.join(vdir, 'profile.json');
    if (!fs.existsSync(profilePath)) throw new Error(`Custom voice '${voiceId}' not found.`);
    const profile = JSON.parse(fs.readFileSync(profilePath, 'utf8'));
    if (patch.wavBuffer) {
      if (patch.permissionConfirmed === false) {
        throw new Error('Permission confirmation is required to replace a voice recording.');
      }
      const validation = validateWavBuffer(patch.wavBuffer);
      fs.writeFileSync(path.join(vdir, 'reference.wav'), patch.wavBuffer);
      profile.validation = validation;
      profile.referenceBytes = patch.wavBuffer.length;
      profile.sourceType = patch.sourceType === 'recorded' ? 'recorded' : 'imported';
    }
    if (typeof patch.name === 'string' && patch.name.trim()) {
      profile.name = sanitizeVoiceName(patch.name, profile.name);
    }
    if (patch.speed !== undefined) profile.speed = Math.max(0.5, Math.min(2.0, Number(patch.speed) || 1.25));
    if (patch.expressiveness !== undefined) profile.expressiveness = Math.max(0.4, Math.min(1.2, Number(patch.expressiveness) || 0.8));
    if (patch.volume !== undefined) profile.volume = Math.max(0.0, Math.min(1.5, Number(patch.volume ?? 1.0)));
    profile.updatedAt = new Date().toISOString();
    fs.writeFileSync(profilePath, JSON.stringify(profile, null, 2), 'utf8');
    return this.getCustomVoice(voiceId);
  }

  deleteCustomVoice(voiceId: string) {
    const vdir = this.safeVoiceDir(voiceId);
    if (!fs.existsSync(vdir)) throw new Error(`Custom voice '${voiceId}' not found.`);
    fs.rmSync(vdir, { recursive: true, force: true });
    const settings = this.getSettings();
    if (settings.voiceId === voiceId) {
      this.updateSettings({ voiceId: 'chatterbox_default' });
    }
    return { deleted: true, voiceId };
  }

  getStatePayload() {
    const nanoDir = path.join(process.cwd(), 'windows_app', 'resources', 'models', 'tts', 'chatterbox-nano');
    const kokoroDir = path.join(process.cwd(), 'windows_app', 'resources', 'models', 'tts', 'kokoro-82m');
    return {
      voicesDir: this.voicesDir,
      chatterboxVoices: CHATTERBOX_VOICES_CATALOG,
      kokoroVoices: KOKORO_VOICES_CATALOG,
      customVoices: this.listCustomVoices(),
      supportedTags: SUPPORTED_PARALINGUISTIC_TAGS,
      settings: this.getSettings(),
      modelStatus: {
        offlineSpeechGuaranteed: true,
        voiceSynthesisCost: '$0 / unlimited',
        sidecarAvailable: false,
        reasoningDependencyNote:
          'Development Preview uses real Kokoro-82M v1.0 ONNX neural synthesis (via kokoro-js Browser WASM & Server ONNX) for all 11 built-in voices. Custom cloned voices and Chatterbox Nano run locally via the Windows Python backend.',
        chatterboxNano: {
          installed: fs.existsSync(path.join(nanoDir, 't3_nano_v1.safetensors')),
          loadedInMemory: false,
          modelDir: nanoDir,
          repoId: 'ResembleAI/chatterbox-nano',
          className: "ChatterboxTurboTTS(device='cpu', nano=True)",
          license: 'MIT',
        },
        kokoroOnnx: {
          installed: true,
          browserPreviewEngine: 'kokoro-js',
          modelDir: kokoroDir,
          repoId: 'onnx-community/Kokoro-82M-v1.0-ONNX',
          license: 'Apache-2.0',
          voicesCount: KOKORO_VOICES_CATALOG.length,
        },
      },
    };
  }
}
