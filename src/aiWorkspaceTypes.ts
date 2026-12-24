export interface AiMentionRef {
  key: string;
  type: 'BPM & Key' | 'Lyrics Sheet' | 'Main Instrumental' | 'Audio Reference' | 'Image Reference' | 'DAW Track' | 'Bus / Aux';
  label: string;
  contextText: string;
}

export interface AiMessageAttachment {
  id: string;
  name: string;
  mimeType: string;
  relativePath?: string;
  textContent?: string;
  base64?: string;
  url?: string;
  isImage?: boolean;
  sizeBytes?: number;
}

export interface AiExecutedActionSummary {
  type: string;
  summary: string;
  ok: boolean;
}

export interface AiChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  model?: string;
  botId?: string;
  botName?: string;
  executedActions?: AiExecutedActionSummary[];
  mentions?: AiMentionRef[];
  attachments?: AiMessageAttachment[];
}

export interface AiChatThread {
  id: string;
  title: string;
  pinned: boolean;
  projectId?: string | null;
  botId?: string | null;
  createdAt: string;
  updatedAt: string;
  messages: AiChatMessage[];
}

export interface AiLibraryItem {
  id: string;
  filename: string;
  relativePath: string;
  subfolder: 'Images' | 'AI Data';
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
  isImage: boolean;
  url?: string;
}

export interface AiBotCapabilities {
  editLyrics: boolean;
  editSongSetup: boolean;
  editDaw: boolean;
  generateImages: boolean;
  analyzeMedia: boolean;
}

export interface AiBotDefinition {
  id: string;
  name: string;
  description: string;
  instructions: string;
  capabilities: AiBotCapabilities;
  createdAt: string;
  updatedAt: string;
}

export interface AiProjectItem {
  id: string;
  name: string;
  createdAt: string;
}

export type AiTaskKind =
  | 'chat'
  | 'fast'
  | 'lyrics'
  | 'rhymes'
  | 'image'
  | 'audio_analysis'
  | 'daw_automation'
  | 'expert';

export type AiComposerMode = 'auto' | 'fast' | 'expert';

export interface AiSessionModelSettings {
  mode: AiComposerMode;
  llm: string;
  lyrics: string;
  rhymes: string;
  image: string;
  audioAnalysis: string;
  dawAutomation: string;
  stt: string;
  tts: string;
  music: string;
}

export const DEFAULT_AI_SESSION_MODEL_SETTINGS: AiSessionModelSettings = {
  mode: 'auto',
  llm: 'auto',
  lyrics: 'auto',
  rhymes: 'auto',
  image: 'auto',
  audioAnalysis: 'auto',
  dawAutomation: 'auto',
  stt: 'auto',
  tts: 'auto',
  music: 'auto',
};

export function normalizeAiSessionModelSettings(
  raw?: Partial<AiSessionModelSettings> | null
): AiSessionModelSettings {
  const mode: AiComposerMode =
    raw?.mode === 'fast' || raw?.mode === 'expert' || raw?.mode === 'auto' ? raw.mode : 'auto';
  const pick = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : 'auto');
  return {
    mode,
    llm: pick(raw?.llm),
    lyrics: pick(raw?.lyrics),
    rhymes: pick(raw?.rhymes),
    image: pick(raw?.image),
    audioAnalysis: pick(raw?.audioAnalysis),
    dawAutomation: pick(raw?.dawAutomation),
    stt: pick(raw?.stt),
    tts: pick(raw?.tts),
    music: pick(raw?.music),
  };
}

export function resolveOptimalAiModelForTask(
  task: AiTaskKind,
  settings?: Partial<AiSessionModelSettings> | null,
  fallbackPrimaryModel = 'gemini-4-hydrogen'
): string {
  const s = normalizeAiSessionModelSettings(settings);
  const slotMap: Record<AiTaskKind, string> = {
    chat: s.llm,
    fast: s.llm !== 'auto' ? s.llm : 'auto',
    lyrics: s.lyrics,
    rhymes: s.rhymes,
    image: s.image,
    audio_analysis: s.audioAnalysis,
    daw_automation: s.dawAutomation,
    expert: s.llm,
  };

  const override = slotMap[task];
  if (override && override !== 'auto' && !override.toLowerCase().includes('windows') && !override.toLowerCase().includes('reserved')) {
    return override.split(' ')[0];
  }

  if (s.mode === 'fast' && task !== 'image') {
    return 'gemini-helium';
  }
  if (s.mode === 'expert' && task !== 'image') {
    return fallbackPrimaryModel;
  }

  switch (task) {
    case 'fast':
    case 'rhymes':
      return 'gemini-helium';
    case 'image':
      return 'gemini-nano-banana-3';
    case 'lyrics':
    case 'audio_analysis':
    case 'daw_automation':
    case 'expert':
    case 'chat':
    default:
      return fallbackPrimaryModel;
  }
}

export function detectAiTaskKindFromPrompt(
  prompt: string,
  opts?: { hasAudio?: boolean; hasImage?: boolean; mode?: AiComposerMode }
): AiTaskKind {
  const low = String(prompt || '').toLowerCase();
  if (opts?.mode === 'fast') return 'fast';
  if (opts?.mode === 'expert') return 'expert';
  if (/^\/imagine\b/.test(low) || /\b(generate|create|make|draw|edit|render|combine|merge|blend|restyle|transform|modify|swap)\s+(?:all\s+)?(?:an?\s+|these\s+|those\s+|this\s+|that\s+|the\s+|my\s+|our\s+)?(?:reference\s+)?(images?|cover|artwork|photo|picture|visual|references?)\b/.test(low)) {
    return 'image';
  }
  if (opts?.hasAudio || /\b(listen|hear|analyze audio|mix feedback|bpm|key|tempo|melody|vocal take|waveform|instrumental)\b/.test(low)) {
    return 'audio_analysis';
  }
  if (/\b(daw|track|plugin|vst|aax|eq|comp|compressor|reverb|delay|limiter|d-verb|maxim|insert|aux|bus|pan|mute|solo|fader|volume|mix)\b/.test(low)) {
    return 'daw_automation';
  }
  if (/\b(rhyme|rhymes|syllable)\b/.test(low)) {
    return 'rhymes';
  }
  if (/\b(lyric|lyrics|verse|chorus|hook|bridge|bar|bars|song|write|rewrite|sheet)\b/.test(low)) {
    return 'lyrics';
  }
  return low.length < 90 && !opts?.hasImage ? 'fast' : 'chat';
}

export type AiStudioAction =
  | { type: 'set_lyrics'; sheetNumber?: number; text: string }
  | { type: 'append_lyrics'; sheetNumber?: number; text: string }
  | { type: 'replace_lyrics'; sheetNumber?: number; find: string; replace: string }
  | {
      type: 'update_brief';
      title?: string;
      subject?: string;
      perspective?: string;
      emotionalDirection?: string;
      emotionalIntensity?: string;
      syllableTarget?: number;
    }
  | { type: 'update_bpm_key'; bpm?: string | number; musicalKey?: string }
  | { type: 'update_main_inst_notes'; notes?: string; vibe?: string }
  | {
      type: 'daw_create_track';
      name: string;
      trackType?: 'audio' | 'aux' | 'master' | 'midi' | 'instrument';
      channelFormat?: 'mono' | 'stereo';
      color?: string;
      volumeDb?: number;
      pan?: number;
    }
  | {
      type: 'daw_add_plugin';
      trackName: string;
      pluginName: string;
      slotIndex?: number;
      bypassed?: boolean;
      params?: Record<string, number>;
    }
  | {
      type: 'daw_update_plugin';
      trackName: string;
      pluginName?: string;
      slotIndex?: number;
      bypassed?: boolean;
      params?: Record<string, number>;
    }
  | {
      type: 'daw_update_track';
      trackName: string;
      newName?: string;
      volumeDb?: number;
      pan?: number;
      muted?: boolean;
      solo?: boolean;
    }
  | {
      type: 'generate_image';
      prompt: string;
      aspectRatio?: string;
      addAsReference?: boolean;
    };

export interface AiModelSlotState {
  id: 'llm' | 'lyrics' | 'rhymes' | 'audioAnalysis' | 'dawAutomation' | 'stt' | 'tts' | 'image' | 'music';
  label: string;
  folder: string;
  active: string;
  options: string[];
  status: 'ready' | 'cloud_fallback' | 'not_installed' | 'reserved_not_installed';
  reserved?: boolean;
  note: string;
}

export interface AiSessionSnapshotInput {
  sessionId: string;
  sessionName: string;
  isSaved: boolean;
  title: string;
  bpm: string;
  musicalKey: string;
  subject: string;
  perspective: string;
  emotionalDirection: string;
  emotionalIntensity: string;
  syllableTarget: number;
  sheets: Array<{ id: string; sheetNumber: number; title: string | null; lyricsText: string; lockedLines?: string[] }>;
  mainInstrumental: {
    name: string;
    vibe: string;
    detectedLyrics?: string;
  };
  audioReferences: Array<{ id: string; name: string; vibeSummary: string; estimatedBpm?: number | null; estimatedKey?: string; lyricsText?: string }>;
  imageReferences: Array<{ id: string; name: string; description: string; vibeSummary: string }>;
  activeLyricists?: Array<{
    id?: string;
    name: string;
    personality?: string;
    voiceProfile?: string;
    referenceLyrics?: Array<{ title?: string; text?: string }>;
    audioFiles?: Array<{ title?: string; fileName?: string; durationSec?: number | null; transcript?: string; vibeSummary?: string; notes?: string }>;
    imageFiles?: Array<{ title?: string; fileName?: string; note?: string; vibeSummary?: string; ocrText?: string }>;
    videoFiles?: Array<{ title?: string; fileName?: string; durationSec?: number | null; hasAudio?: boolean; transcript?: string; note?: string; vibeSummary?: string }>;
    hasProfilePicture?: boolean;
    profilePictureVibe?: string;
  }>;
  availablePlugins?: Array<{ id: string; name: string; category: string; format: string }>;
  dawSession?: {
    sampleRate?: number;
    bitDepth?: number;
    bpm?: number;
    musicalKey?: string;
    tracks?: Array<{
      id?: string;
      name?: string;
      type?: string;
      channelFormat?: string;
      volumeDb?: number;
      volume?: number;
      pan?: number;
      muted?: boolean;
      solo?: boolean;
      inserts?: Array<{ plugin?: { name?: string } | null; pluginName?: string; name?: string; slotLabel?: string; bypassed?: boolean }>;
      clips?: Array<{ name?: string }>;
    }>;
  } | null;
}

export function buildAiMentionCandidates(snap: AiSessionSnapshotInput): AiMentionRef[] {
  const items: AiMentionRef[] = [];
  items.push({
    key: 'bpm_key',
    type: 'BPM & Key',
    label: `BPM & Key (${snap.bpm || 'Unset'} BPM / ${snap.musicalKey || 'Unset'})`,
    contextText: `BPM=${snap.bpm || 'Unset'}, Key=${snap.musicalKey || 'Unset'}, Title=${snap.title || 'Untitled'}, Emotion=${snap.emotionalDirection || 'n/a'} (${snap.emotionalIntensity || 'Medium'})`,
  });

  snap.sheets.forEach((sh, idx) => {
    const num = sh.sheetNumber || idx + 1;
    const lbl = sh.title ? `${sh.title} (Sheet ${num})` : `Sheet ${num}`;
    items.push({
      key: `sheet:${sh.id || num}`,
      type: 'Lyrics Sheet',
      label: lbl,
      contextText: `${lbl} lyrics:\n${(sh.lyricsText || '').trim() || '(empty sheet)'}`,
    });
  });

  if (snap.mainInstrumental.name && snap.mainInstrumental.name !== 'No instrumental loaded') {
    items.push({
      key: 'main_instrumental',
      type: 'Main Instrumental',
      label: snap.mainInstrumental.name,
      contextText: `Main Instrumental '${snap.mainInstrumental.name}' | BPM=${snap.bpm || 'Unset'}, Key=${snap.musicalKey || 'Unset'}, Vibe=${snap.mainInstrumental.vibe || 'n/a'}`,
    });
  }

  snap.audioReferences.forEach((r, idx) => {
    items.push({
      key: `audio_ref:${r.id || idx}`,
      type: 'Audio Reference',
      label: r.name,
      contextText: `Audio Reference '${r.name}' | Vibe=${r.vibeSummary || 'n/a'} | BPM=${r.estimatedBpm ?? 'n/a'} | Key=${r.estimatedKey || 'n/a'} | Lyrics=${r.lyricsText || ''}`,
    });
  });

  snap.imageReferences.forEach((im, idx) => {
    const imgNum = idx + 1;
    const rawName = im.name || `Image ${imgNum}`;
    items.push({
      key: `image_ref:${im.id || idx}`,
      type: 'Image Reference',
      label: `Image ${imgNum} (${rawName})`,
      contextText: `Image Reference #${imgNum} ('image ${imgNum}' / '${rawName}') | Description=${im.description || im.vibeSummary || 'uploaded artwork'}`,
    });
  });

  const tracks = snap.dawSession?.tracks || [];
  if (tracks.length > 0) {
    items.push({
      key: 'studio_daw_all',
      type: 'DAW Track',
      label: `Studio DAW (${tracks.length} tracks)`,
      contextText: `Studio DAW Session (${snap.dawSession?.sampleRate || 48000}Hz/${snap.dawSession?.bitDepth || 24}-bit, ${tracks.length} tracks): ${tracks
        .map((t) => `${t.name || 'Track'} [${t.type || 'audio'}] vol=${t.volumeDb ?? 0}dB`)
        .join('; ')}`,
    });
  }
  tracks.forEach((trk, idx) => {
    const tType = String(trk.type || 'audio').toLowerCase();
    const kind: AiMentionRef['type'] = tType === 'aux' || tType === 'master' ? 'Bus / Aux' : 'DAW Track';
    const inserts = (trk.inserts || []).map((i) => i?.plugin?.name || i?.pluginName || i?.name).filter(Boolean);
    const clips = (trk.clips || []).map((c) => c?.name || 'clip');
    items.push({
      key: `daw_track:${trk.id || idx}`,
      type: kind,
      label: trk.name || `Track ${idx + 1}`,
      contextText: `${kind} '${trk.name}' (${tType}/${trk.channelFormat || 'mono'}), volDb=${trk.volumeDb ?? 0}, pan=${trk.pan ?? 0}, mute=${Boolean(trk.muted)}, solo=${Boolean(trk.solo)}, inserts=[${inserts.join(', ') || 'none'}], clips=[${clips.join(', ') || 'none'}]`,
    });
  });

  return items;
}

/**
 * Automatically resolve inline @mentions (e.g. "@image 1", "@MyBeat.wav", "@Studio DAW", "@Pro Tools 2021")
 * directly from raw user text so ANY AI model receives exact referenced asset context even without clicking the popup.
 */
export function resolveInlineAtMentions(
  rawText: string,
  candidates: AiMentionRef[],
  alreadySelected: AiMentionRef[] = []
): AiMentionRef[] {
  const text = String(rawText || '');
  const out: AiMentionRef[] = [...alreadySelected];
  const seen = new Set(out.map((m) => m.key));
  const lower = text.toLowerCase();
  if (!lower.includes('@')) return out;

  // Match "@image 1", "@image1", "@img 2", etc.
  const imgMatches = Array.from(lower.matchAll(/@(?:image|img)\s*(\d+)\b/g));
  for (const m of imgMatches) {
    const n = m[1];
    const hit = candidates.find(
      (c) =>
        c.type === 'Image Reference' &&
        (c.label.toLowerCase().startsWith(`image ${n} `) ||
          c.label.toLowerCase() === `image ${n}` ||
          c.contextText.toLowerCase().includes(`image reference #${n} `))
    );
    if (hit && !seen.has(hit.key)) {
      seen.add(hit.key);
      out.push(hit);
    }
  }

  // Match any candidate by @label or @filename (longest label first)
  const sorted = [...candidates].sort((a, b) => b.label.length - a.label.length);
  for (const c of sorted) {
    if (seen.has(c.key)) continue;
    const lblLower = c.label.toLowerCase();
    const baseNoExt = lblLower.replace(/\.[a-z0-9]{2,5}$/i, '');
    const parenStripped = lblLower.replace(/\s*\([^)]*\)\s*/g, '').trim();
    const probeTerms = Array.from(
      new Set([lblLower, parenStripped, baseNoExt].filter((s) => s.length >= 2))
    );
    if (
      probeTerms.some((term) => lower.includes(`@${term}`)) ||
      (c.type === 'Image Reference' &&
        (() => {
          const m = c.label.match(/\(([^)]+)\)/);
          const fn = m ? m[1].toLowerCase() : '';
          const fnNoExt = fn.replace(/\.[a-z0-9]{2,5}$/i, '');
          return (fn.length >= 2 && lower.includes(`@${fn}`)) || (fnNoExt.length >= 2 && lower.includes(`@${fnNoExt}`));
        })())
    ) {
      seen.add(c.key);
      out.push(c);
    }
  }

  return out;
}

export function buildAiSessionSnapshotText(snap: AiSessionSnapshotInput): string {
  const lines: string[] = [
    `SESSION: ${snap.sessionName || 'Untitled'} (${snap.isSaved ? 'Saved Folder' : 'Blank Draft'})`,
    `SONG TITLE: ${snap.title || 'Untitled'}`,
    `BPM & KEY: ${snap.bpm || 'Unset'} BPM | Key: ${snap.musicalKey || 'Unset'}`,
    `SONG BRIEF: Subject=${snap.subject || 'n/a'} | Perspective=${snap.perspective || 'First person (I)'} | Emotion=${snap.emotionalDirection || 'n/a'} (${snap.emotionalIntensity || 'Medium'}) | SyllableTarget=${snap.syllableTarget || 8}`,
    `MAIN INSTRUMENTAL: ${snap.mainInstrumental.name} | Vibe=${snap.mainInstrumental.vibe || 'n/a'}`,
  ];

  if (snap.sheets.length > 0) {
    lines.push('LYRICS SHEETS:');
    for (const sh of snap.sheets) {
      const lbl = sh.title || `Sheet ${sh.sheetNumber}`;
      lines.push(`  - ${lbl} (locked=${sh.lockedLines?.length || 0}):\n${(sh.lyricsText || '').trim().slice(0, 1500) || '(empty)'}`);
    }
  }
  if (snap.audioReferences.length > 0) {
    lines.push('AUDIO REFERENCES:');
    for (const ar of snap.audioReferences) {
      lines.push(`  - ${ar.name}: vibe=${ar.vibeSummary || 'n/a'}`);
    }
  }
  if (snap.imageReferences.length > 0) {
    lines.push('IMAGE REFERENCES:');
    for (const ir of snap.imageReferences) {
      lines.push(`  - ${ir.name}: desc=${ir.description || ir.vibeSummary || 'n/a'}`);
    }
  }
  if (snap.activeLyricists && snap.activeLyricists.length > 0) {
    lines.push(
      `ACTIVE LYRICIST PROFILES (${snap.activeLyricists.length} — synthesize identity, personality, appearance, voice, mood, tempo, tastes, and style):`
    );
    for (let i = 0; i < snap.activeLyricists.length; i++) {
      const l = snap.activeLyricists[i];
      lines.push(`  [${i + 1}] Lyricist: ${l.name}`);
      if (l.personality?.trim()) lines.push(`      Personality (full): ${l.personality.trim()}`);
      if (l.hasProfilePicture) {
        lines.push(`      Profile Picture: uploaded${l.profilePictureVibe ? ` (${l.profilePictureVibe})` : ''}`);
      }
      if (l.referenceLyrics && l.referenceLyrics.length > 0) {
        lines.push(`      Reference Lyrics (${l.referenceLyrics.length}):`);
        for (const r of l.referenceLyrics) {
          lines.push(`        * ${r.title || 'Ref'}: ${(r.text || '').trim().slice(0, 1200)}`);
        }
      }
      if (l.audioFiles && l.audioFiles.length > 0) {
        lines.push(`      Audio Files (${l.audioFiles.length}):`);
        for (const a of l.audioFiles) {
          lines.push(
            `        * ${a.title || a.fileName || 'Audio'}${a.vibeSummary ? ` | Vibe: ${a.vibeSummary}` : ''}${a.notes ? ` | Notes: ${a.notes}` : ''}${a.transcript ? ` | Transcript: ${a.transcript.slice(0, 1200)}` : ''}`
          );
        }
      }
      if (l.imageFiles && l.imageFiles.length > 0) {
        lines.push(`      Images (${l.imageFiles.length}):`);
        for (const im of l.imageFiles) {
          lines.push(
            `        * ${im.title || im.fileName || 'Image'}${im.note ? ` | Note: ${im.note}` : ''}${im.vibeSummary ? ` | Vibe: ${im.vibeSummary}` : ''}`
          );
        }
      }
      if (l.videoFiles && l.videoFiles.length > 0) {
        lines.push(`      Videos (${l.videoFiles.length}):`);
        for (const v of l.videoFiles) {
          lines.push(
            `        * ${v.title || v.fileName || 'Video'}${v.hasAudio === false ? ' [Silent]' : ''}${v.note ? ` | Note: ${v.note}` : ''}${v.transcript ? ` | Transcript: ${v.transcript.slice(0, 1200)}` : ''}`
          );
        }
      }
    }
  }
  const tracks = snap.dawSession?.tracks || [];
  if (tracks.length > 0) {
    lines.push(`STUDIO DAW (${snap.dawSession?.sampleRate || 48000}Hz/${snap.dawSession?.bitDepth || 24}-bit, ${tracks.length} tracks):`);
    for (const trk of tracks) {
      const inserts = (trk.inserts || []).map((i) => i?.plugin?.name || i?.pluginName || i?.name).filter(Boolean);
      const clips = (trk.clips || []).map((c) => c?.name || 'clip');
      lines.push(
        `  - Track '${trk.name}' (${trk.type || 'audio'}/${trk.channelFormat || 'mono'}) volDb=${trk.volumeDb ?? 0} pan=${trk.pan ?? 0} mute=${Boolean(trk.muted)} solo=${Boolean(trk.solo)} inserts=[${inserts.join(', ') || 'none'}] clips=[${clips.join(', ') || 'none'}]`
      );
    }
  }
  if (snap.availablePlugins && snap.availablePlugins.length > 0) {
    lines.push(
      `AVAILABLE DAW PLUGINS: ${snap.availablePlugins
        .slice(0, 60)
        .map((p) => `${p.name} (${p.category})`)
        .join(', ')}`
    );
  }
  return lines.join('\n');
}

export function searchAiThreadsInSession(
  threads: AiChatThread[],
  query: string
): Array<{ threadId: string; title: string; snippet: string }> {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const hits: Array<{ threadId: string; title: string; snippet: string }> = [];
  for (const t of threads) {
    if ((t.title || '').toLowerCase().includes(q)) {
      hits.push({ threadId: t.id, title: t.title, snippet: t.messages[t.messages.length - 1]?.content?.slice(0, 120) || 'Thread title match' });
      continue;
    }
    const matched = t.messages.find((m) => (m.content || '').toLowerCase().includes(q));
    if (matched) {
      hits.push({ threadId: t.id, title: t.title, snippet: matched.content.slice(0, 120) });
    }
  }
  return hits;
}

export type AiVoiceEnginePreference = 'auto' | 'chatterbox_turbo' | 'kokoro_q8' | 'kokoro_fp32';

export interface AiBuiltinVoiceDef {
  id: string;
  name: string;
  accent: string;
  gender: string;
  engine: 'chatterbox_turbo' | 'kokoro_onnx';
  styleTag: string;
}

export interface AiCustomVoiceProfile {
  id: string;
  name: string;
  engine: 'chatterbox_turbo';
  isCustom: true;
  scope?: 'global' | 'session';
  sessionId?: string;
  sourceType: 'recorded' | 'imported' | 'session';
  originalFilename?: string;
  permissionConfirmed: boolean;
  speed: number;
  expressiveness: number;
  volume: number;
  referenceUrl?: string;
  hasCachedConditioning?: boolean;
  preprocessing?: {
    trimmedMs?: number;
    normalizedRmsDbfs?: number;
    sampleRate?: number;
    channels?: number;
    finalDurationSec?: number;
  };
  validation?: {
    valid: boolean;
    durationSec: number;
    sampleRate: number;
    channels: number;
    bitDepth: number;
    rmsDbfs: number;
    qualityTier: 'optimal' | 'good' | 'fair';
    warnings: string[];
  };
  createdAt: string;
  updatedAt: string;
}

export interface CustomVoicePersonality {
  id: string;
  title: string;
  instructions: string;
  createdAt: string;
  updatedAt?: string;
}

export interface AiVoiceBehaviorSettings {
  voiceId: string;
  enginePreference: AiVoiceEnginePreference;
  speed: number;
  expressiveness: number;
  paralinguisticRate: number;
  customParalinguisticCues: Array<{
    id: string;
    tag: string;
    style: string;
    triggers: string[];
    description?: string;
  }>;
  deletedParalinguisticCues?: string[];
  volume: number;
  personalityPreset: string;
  personalityTitle?: string;
  personalityInstructions: string;
  customPersonalities?: CustomVoicePersonality[];
  dictationRefinement: boolean;
  autoSpeakReplies: boolean;
  saveVoiceAudioFiles?: boolean;
  cpuThreads: 4 | 6 | 8;
}

export interface ProToolsBandEnergy {
  db: number;
  pct: number;
}

export interface ProToolsLiveDspSnapshot {
  timestamp: string;
  source: 'wasapi_loopback' | 'apollo_virtual' | 'simulated' | string;
  sampleRate: number;
  frames: number;
  integratedLufs: number;
  shortTermLufs: number;
  truePeakDbtp: number;
  rmsDbfs: number;
  crestFactorDb: number;
  dynamicRangeDb: number;
  stereoWidth: number;
  phaseCorrelation: number;
  bands: {
    sub: ProToolsBandEnergy;
    bass: ProToolsBandEnergy;
    lowMid: ProToolsBandEnergy;
    mid: ProToolsBandEnergy;
    presence: ProToolsBandEnergy;
    brilliance: ProToolsBandEnergy;
    air: ProToolsBandEnergy;
  };
  warnings: string[];
}

export interface ProToolsCompanionGeometry {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ProToolsCompanionState {
  panelOpen: boolean;
  minimized: boolean;
  windowMode: 'side_by_side' | 'float';
  geometry: ProToolsCompanionGeometry;
  magicWandPos: { x: number; y: number };
  loopbackSource: 'wasapi_loopback' | 'apollo_virtual';
  linkedPtxPath?: string;
}

export const DEFAULT_PROTOOLS_COMPANION_STATE: ProToolsCompanionState = {
  panelOpen: false,
  minimized: false,
  windowMode: 'side_by_side',
  geometry: { x: 760, y: 64, width: 470, height: 610 },
  magicWandPos: { x: 1180, y: 540 },
  loopbackSource: 'wasapi_loopback',
};

export interface AiVoiceSystemState {
  voicesDir?: string;
  chatterboxVoices: AiBuiltinVoiceDef[];
  kokoroVoices: AiBuiltinVoiceDef[];
  customVoices: AiCustomVoiceProfile[];
  supportedTags: string[];
  settings: AiVoiceBehaviorSettings;
  modelStatus?: Record<string, any>;
}

export const CHATTERBOX_BUILTIN_VOICES: AiBuiltinVoiceDef[] = [
  {
    id: 'chatterbox_default',
    name: 'Turbo Studio Voice (Chatterbox-Turbo 350M)',
    accent: 'Natural English',
    gender: 'Default',
    engine: 'chatterbox_turbo',
    styleTag: 'Expressive Chatterbox-Turbo (350M) default',
  },
];

export const KOKORO_BUILTIN_VOICES: AiBuiltinVoiceDef[] = [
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

export const VOICE_PERSONALITY_PRESETS: Array<{ id: string; label: string; instructions: string }> = [
  {
    id: 'natural',
    label: 'Natural',
    instructions: 'Speak naturally, warmly, and conversationally with clear phrasing.',
  },
  {
    id: 'cowriter',
    label: 'Songwriting Co-Writer',
    instructions: 'Collaborate like an intuitive studio lyricist—rhythmic, vivid, encouraging, and focused on hooks and imagery.',
  },
  {
    id: 'producer',
    label: 'Producer & Mix Mentor',
    instructions: 'Speak concisely with studio authority about arrangement, pocket, dynamics, and practical mix moves.',
  },
  {
    id: 'concise',
    label: 'Direct & Concise',
    instructions: 'Keep spoken answers tight, crisp, and straight to the point without filler.',
  },
  {
    id: 'custom',
    label: 'Custom',
    instructions: '',
  },
];

export const DEFAULT_AI_VOICE_BEHAVIOR_SETTINGS: AiVoiceBehaviorSettings = {
  voiceId: 'af_heart',
  enginePreference: 'auto',
  speed: 1.25,
  expressiveness: 0.8,
  paralinguisticRate: 45,
  customParalinguisticCues: [],
  deletedParalinguisticCues: [],
  volume: 1.0,
  personalityPreset: 'natural',
  personalityTitle: 'Natural',
  personalityInstructions: VOICE_PERSONALITY_PRESETS[0].instructions,
  customPersonalities: [],
  dictationRefinement: true,
  autoSpeakReplies: true,
  saveVoiceAudioFiles: false,
  cpuThreads: 6,
};

export function normalizeAiVoiceBehaviorSettings(
  raw?: Partial<AiVoiceBehaviorSettings> | null
): AiVoiceBehaviorSettings {
  const d = DEFAULT_AI_VOICE_BEHAVIOR_SETTINGS;
  const rawEng = String(raw?.enginePreference || '').trim().toLowerCase();
  const eng: AiVoiceEnginePreference = rawEng.startsWith('chatterbox_')
    ? 'chatterbox_turbo'
    : rawEng === 'kokoro_q8' || rawEng === 'kokoro_fp32' || rawEng === 'auto'
      ? (rawEng as AiVoiceEnginePreference)
      : d.enginePreference;
  const spdNum = Number(raw?.speed);
  const expNum = Number(raw?.expressiveness);
  const paraNum = Number(raw?.paralinguisticRate);
  const volNum = Number(raw?.volume);
  const threads = raw?.cpuThreads === 4 || raw?.cpuThreads === 6 || raw?.cpuThreads === 8 ? raw.cpuThreads : d.cpuThreads;
  const rawCustom = Array.isArray(raw?.customParalinguisticCues) ? raw!.customParalinguisticCues : [];
  const customParalinguisticCues = rawCustom
    .filter((c) => c && typeof c === 'object' && typeof c.tag === 'string' && c.tag.trim())
    .map((c, idx) => {
      const cleanTag = String(c.tag)
        .trim()
        .replace(/^\[+|\]+$/g, '')
        .replace(/\s+/g, ' ')
        .toLowerCase();
      return {
        id: String(c.id || `custom_${cleanTag.replace(/[^a-z0-9]+/g, '_')}_${idx}`).slice(0, 72),
        tag: `[${cleanTag}]`,
        style: String(c.style || 'tone_directive'),
        triggers: Array.isArray(c.triggers)
          ? c.triggers.map((t) => String(t || '').trim().toLowerCase()).filter(Boolean).slice(0, 20)
          : [],
        ...(c.description ? { description: String(c.description).trim().slice(0, 500) } : {}),
      };
    });
  const deletedParalinguisticCues = Array.isArray(raw?.deletedParalinguisticCues)
    ? Array.from(
        new Set(
          raw!.deletedParalinguisticCues
            .map((t) =>
              String(t || '')
                .trim()
                .replace(/^\[+|\]+$/g, '')
                .replace(/\s+/g, ' ')
                .toLowerCase()
            )
            .filter(Boolean)
        )
      )
    : [];
  const customPersonalities: CustomVoicePersonality[] = Array.isArray(raw?.customPersonalities)
    ? raw!.customPersonalities
        .filter((p) => p && typeof p === 'object' && typeof p.title === 'string' && p.title.trim())
        .map((p, idx) => ({
          id: String(p.id || `cp_${idx}_${Date.now()}`),
          title: String(p.title).trim(),
          instructions: typeof p.instructions === 'string' ? p.instructions : '',
          createdAt: typeof p.createdAt === 'string' && p.createdAt ? p.createdAt : new Date().toISOString(),
          ...(typeof p.updatedAt === 'string' && p.updatedAt ? { updatedAt: p.updatedAt } : {}),
        }))
    : [];
  const presetId =
    typeof raw?.personalityPreset === 'string' && raw.personalityPreset.trim()
      ? raw.personalityPreset.trim()
      : d.personalityPreset;
  const matchedCustom = customPersonalities.find((p) => p.id === presetId);
  const matchedBuiltin = VOICE_PERSONALITY_PRESETS.find((p) => p.id === presetId);
  const personalityTitle =
    typeof raw?.personalityTitle === 'string' && raw.personalityTitle.trim()
      ? raw.personalityTitle.trim()
      : matchedCustom?.title || matchedBuiltin?.label || d.personalityTitle;
  return {
    voiceId: typeof raw?.voiceId === 'string' && raw.voiceId.trim() ? raw.voiceId.trim() : d.voiceId,
    enginePreference: eng,
    speed: Number.isFinite(spdNum) ? Math.max(0.5, Math.min(2.0, spdNum)) : d.speed,
    expressiveness: Number.isFinite(expNum) ? Math.max(0.4, Math.min(1.2, expNum)) : d.expressiveness,
    paralinguisticRate: Number.isFinite(paraNum) ? Math.max(0, Math.min(100, Math.round(paraNum))) : d.paralinguisticRate,
    customParalinguisticCues,
    deletedParalinguisticCues,
    volume: Number.isFinite(volNum) ? Math.max(0.0, Math.min(1.5, volNum)) : d.volume,
    personalityPreset: presetId,
    personalityTitle,
    personalityInstructions:
      typeof raw?.personalityInstructions === 'string'
        ? raw.personalityInstructions
        : d.personalityInstructions,
    customPersonalities,
    dictationRefinement:
      raw?.dictationRefinement !== undefined ? Boolean(raw.dictationRefinement) : d.dictationRefinement,
    autoSpeakReplies:
      raw?.autoSpeakReplies !== undefined ? Boolean(raw.autoSpeakReplies) : d.autoSpeakReplies,
    saveVoiceAudioFiles:
      raw?.saveVoiceAudioFiles !== undefined ? Boolean(raw.saveVoiceAudioFiles) : Boolean(d.saveVoiceAudioFiles),
    cpuThreads: threads,
  };
}

