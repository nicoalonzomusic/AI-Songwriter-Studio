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
      return 'gemini-3.1-flash-lite-image';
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
  if (/^\/imagine\b/.test(low) || /\b(generate|create|make|draw|edit|render)\s+(an?\s+)?(image|cover|artwork|photo|picture|visual)\b/.test(low)) {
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
    items.push({
      key: `image_ref:${im.id || idx}`,
      type: 'Image Reference',
      label: im.name,
      contextText: `Image Reference '${im.name}' | Description=${im.description || im.vibeSummary || 'uploaded artwork'}`,
    });
  });

  const tracks = snap.dawSession?.tracks || [];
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
