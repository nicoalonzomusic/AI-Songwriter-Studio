import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AudioWaveform,
  Bot,
  Check,
  ChevronDown,
  Download,
  FolderPlus,
  Image as ImageIcon,
  Mic,
  PanelLeft,
  Pencil,
  Pin,
  Plus,
  Search,
  Settings2,
  Sliders,
  Square,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import {
  AiBotCapabilities,
  AiBotDefinition,
  AiChatMessage,
  AiChatThread,
  AiComposerMode,
  AiExecutedActionSummary,
  AiLibraryItem,
  AiMentionRef,
  AiMessageAttachment,
  AiProjectItem,
  AiSessionModelSettings,
  AiSessionSnapshotInput,
  AiStudioAction,
  AiVoiceBehaviorSettings,
  AiVoiceSystemState,
  DEFAULT_AI_SESSION_MODEL_SETTINGS,
  DEFAULT_AI_VOICE_BEHAVIOR_SETTINGS,
  buildAiMentionCandidates,
  buildAiSessionSnapshotText,
  detectAiTaskKindFromPrompt,
  normalizeAiSessionModelSettings,
  normalizeAiVoiceBehaviorSettings,
  resolveOptimalAiModelForTask,
  searchAiThreadsInSession,
} from './aiWorkspaceTypes';
import { AiVoiceBehaviorSection } from './AiVoiceSettingsModal';
import { persistCloudSessionBlob, readCloudSessionBlob, sanitizeMediaFilename } from './sessionFolderSimulator';
import {
  createVoiceSpeechQueueController,
  refineDictatedTextClient,
} from './voiceAudioUtils';

export interface AiWorkspaceProps {
  sessionSnapshot: AiSessionSnapshotInput;
  threads: AiChatThread[];
  activeThreadId: string | null;
  libraryItems: AiLibraryItem[];
  bots: AiBotDefinition[];
  projects: AiProjectItem[];
  modelSettings: AiSessionModelSettings;
  onUpdateThreads: (nextThreads: AiChatThread[], nextActiveThreadId: string | null) => void;
  onAddLibraryItems: (newItems: AiLibraryItem[]) => void;
  onUpdateBots: (nextBots: AiBotDefinition[]) => void;
  onUpdateProjects: (nextProjects: AiProjectItem[]) => void;
  onUpdateModelSettings: (nextSettings: AiSessionModelSettings) => void;
  onUseLibraryImageAsReference: (item: AiLibraryItem, blob: Blob | null) => Promise<void> | void;
  onExecuteStudioActions?: (
    actions: AiStudioAction[],
    opts: { temporaryChat: boolean }
  ) => Promise<AiExecutedActionSummary[]>;
  onResolveMentionMedia?: (
    mention: AiMentionRef
  ) => Promise<{ name: string; mimeType: string; base64: string } | null>;
}

const DEFAULT_BOT_CAPABILITIES: AiBotCapabilities = {
  editLyrics: true,
  editSongSetup: true,
  editDaw: true,
  generateImages: true,
  analyzeMedia: true,
};

const MODEL_SLOT_DEFS: Array<{
  id: keyof Omit<AiSessionModelSettings, 'mode'>;
  label: string;
  task: 'chat' | 'lyrics' | 'rhymes' | 'audio_analysis' | 'daw_automation' | 'image';
  folder: string;
  options: string[];
  note: string;
  reserved?: boolean;
}> = [
  {
    id: 'llm',
    label: 'General Chat & Reasoning',
    task: 'chat',
    folder: 'D:\\SongwriterAI\\models\\llm\\',
    options: ['auto', 'gemini-4-hydrogen', 'gemini-helium', 'gemini-3.5-flash-lite'],
    note: 'Defaults to Auto for this session. Manual overrides apply only to this session.',
  },
  {
    id: 'lyrics',
    label: 'Songwriting & Lyrics',
    task: 'lyrics',
    folder: 'D:\\SongwriterAI\\models\\llm\\',
    options: ['auto', 'gemini-4-hydrogen', 'gemini-helium', 'gemini-3.5-flash-lite'],
    note: 'Auto selects the strongest songwriting model available for lyrical structure & emotion.',
  },
  {
    id: 'rhymes',
    label: 'Rhyme Zone & Fast Edits',
    task: 'rhymes',
    folder: 'D:\\SongwriterAI\\models\\llm\\',
    options: ['auto', 'gemini-helium', 'gemini-3.5-flash-lite', 'gemini-4-hydrogen'],
    note: 'Auto routes to low-latency gemini-helium for snappy multi-syllable rhyme suggestions.',
  },
  {
    id: 'audioAnalysis',
    label: 'Audio & Image Analysis',
    task: 'audio_analysis',
    folder: 'D:\\SongwriterAI\\models\\llm\\',
    options: ['auto', 'gemini-4-hydrogen', 'gemini-helium'],
    note: 'Auto selects multimodal understanding to actually hear uploaded audio and see images.',
  },
  {
    id: 'dawAutomation',
    label: 'Studio DAW & Plugin Control',
    task: 'daw_automation',
    folder: 'D:\\SongwriterAI\\models\\llm\\',
    options: ['auto', 'gemini-4-hydrogen', 'gemini-helium'],
    note: 'Auto picks the most accurate model for creating tracks, inserting plugins, and mix edits.',
  },
  {
    id: 'image',
    label: 'Image Gen & Edit',
    task: 'image',
    folder: 'D:\\SongwriterAI\\models\\image\\',
    options: ['auto', 'gemini-nano-banana-3', 'gemini-3-pro-image', 'gemini-3.1-flash-lite-image'],
    note: 'Auto selects gemini-nano-banana-3 with multi-reference image creation/editing straight into <SessionName>\\Images\\ (paid Gemini key or local sd-cli.exe).',
  },
  {
    id: 'stt',
    label: 'STT Dictation',
    task: 'chat',
    folder: 'D:\\SongwriterAI\\models\\stt\\',
    options: ['auto', 'Browser Web Speech', 'Gemini Audio STT'],
    note: 'Auto uses live browser SpeechRecognition with server Gemini STT fallback.',
  },
  {
    id: 'tts',
    label: 'TTS Start Voice',
    task: 'chat',
    folder: 'D:\\SongwriterAI\\models\\tts\\',
    options: ['auto', 'Browser SpeechSynthesis'],
    note: 'Auto speaks replies aloud in Start Voice (Kokoro-82M/Piper locally on Windows).',
  },
  {
    id: 'music',
    label: 'Music Generation (ACE-Step 1.5)',
    task: 'chat',
    folder: 'D:\\SongwriterAI\\models\\music\\',
    options: ['auto'],
    note: 'Reserved modular slot ready for ACE-Step 1.5 (not installed yet).',
    reserved: true,
  },
];

export const AiWorkspace: React.FC<AiWorkspaceProps> = ({
  sessionSnapshot,
  threads,
  activeThreadId,
  libraryItems,
  bots,
  projects,
  modelSettings,
  onUpdateThreads,
  onAddLibraryItems,
  onUpdateBots,
  onUpdateProjects,
  onUpdateModelSettings,
  onUseLibraryImageAsReference,
  onExecuteStudioActions,
  onResolveMentionMedia,
}) => {
  const effectiveSettings = useMemo(
    () => normalizeAiSessionModelSettings(modelSettings),
    [modelSettings]
  );

  // Flexible draggable left sidebar state
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarWidth, setSidebarWidth] = useState(256);
  const isResizingRef = useRef(false);

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [libraryModalOpen, setLibraryModalOpen] = useState(false);
  const [modelsModalOpen, setModelsModalOpen] = useState(false);
  const [settingsMenuOpen, setSettingsMenuOpen] = useState(false);
  const [settingsSectionTab, setSettingsSectionTab] = useState<'voice' | 'models'>('voice');
  const [modeMenuOpen, setModeMenuOpen] = useState(false);

  // Voice & Behavior state
  const [voiceState, setVoiceState] = useState<AiVoiceSystemState | null>(null);
  const [voiceSettings, setVoiceSettings] = useState<AiVoiceBehaviorSettings>(DEFAULT_AI_VOICE_BEHAVIOR_SETTINGS);
  const [speakingActive, setSpeakingActive] = useState(false);
  const speechQueueRef = useRef(createVoiceSpeechQueueController());

  // Bot & Project state
  const [activeBotId, setActiveBotId] = useState<string | null>(null);
  const [botModalOpen, setBotModalOpen] = useState(false);
  const [editingBotId, setEditingBotId] = useState<string | null>(null);
  const [botNameDraft, setBotNameDraft] = useState('');
  const [botDescDraft, setBotDescDraft] = useState('');
  const [botInstrDraft, setBotInstrDraft] = useState('');
  const [botCapsDraft, setBotCapsDraft] = useState<AiBotCapabilities>({ ...DEFAULT_BOT_CAPABILITIES });

  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [creatingProject, setCreatingProject] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');

  // Chat state
  const [temporaryChat, setTemporaryChat] = useState(false);
  const [tempMessages, setTempMessages] = useState<AiChatMessage[]>([]);
  const [inputText, setInputText] = useState('');
  const [selectedMentions, setSelectedMentions] = useState<AiMentionRef[]>([]);
  const [pendingAttachments, setPendingAttachments] = useState<AiMessageAttachment[]>([]);
  const [mentionPickerOpen, setMentionPickerOpen] = useState(false);
  const [mentionFilter, setMentionFilter] = useState('');
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [imageQuality4k, setImageQuality4k] = useState(false);
  const [imagePreset, setImagePreset] = useState<'fast_512' | 'draft_768' | 'high_square' | 'high_wide' | '4k_square' | '4k_wide'>('high_square');
  const [imageProgressMsg, setImageProgressMsg] = useState('');
  const imageAbortRef = useRef<AbortController | null>(null);
  const [sending, setSending] = useState(false);
  const [renamingThreadId, setRenamingThreadId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  const [previewLibItem, setPreviewLibItem] = useState<AiLibraryItem | null>(null);
  const [previewBlobUrl, setPreviewBlobUrl] = useState<string>('');
  const [previewBlobObj, setPreviewBlobObj] = useState<Blob | null>(null);
  const [hydratedUrls, setHydratedUrls] = useState<Record<string, string>>({});

  // Mic & Start Voice state
  const [recordingMic, setRecordingMic] = useState(false);
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [voiceStatus, setVoiceStatus] = useState('Listening...');
  const [voiceTurnDraft, setVoiceTurnDraft] = useState('');

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const speechRecRef = useRef<any>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const voiceCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const voiceAnimRef = useRef<number>(0);
  const voiceAnalyserRef = useRef<AnalyserNode | null>(null);
  const voiceAudioCtxRef = useRef<AudioContext | null>(null);
  const voiceStreamRef = useRef<MediaStream | null>(null);

  const refreshVoiceState = useCallback(async () => {
    try {
      const resp = await fetch('/api/voice/state');
      const data = await resp.json().catch(() => null);
      if (data && data.settings) {
        setVoiceState(data as AiVoiceSystemState);
        setVoiceSettings(normalizeAiVoiceBehaviorSettings(data.settings));
      }
    } catch {}
  }, []);

  const updateVoiceSettings = useCallback(
    async (patch: Partial<AiVoiceBehaviorSettings>) => {
      const nextLocal = normalizeAiVoiceBehaviorSettings({ ...voiceSettings, ...patch });
      setVoiceSettings(nextLocal);
      try {
        const resp = await fetch('/api/voice/settings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
        });
        const data = await resp.json().catch(() => null);
        if (data && data.settings) {
          setVoiceState(data as AiVoiceSystemState);
          setVoiceSettings(normalizeAiVoiceBehaviorSettings(data.settings));
        }
      } catch {}
    },
    [voiceSettings]
  );

  useEffect(() => {
    void refreshVoiceState();
    const speechCtrl = speechQueueRef.current;
    return () => {
      void speechCtrl.stop();
    };
  }, [refreshVoiceState]);

  // Drag-to-resize sidebar (drag left past 120px to hide completely)
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!isResizingRef.current) return;
      if (e.clientX < 120) {
        setSidebarOpen(false);
        return;
      }
      setSidebarOpen(true);
      setSidebarWidth(Math.max(180, Math.min(460, e.clientX)));
    };
    const onUp = () => {
      if (isResizingRef.current) {
        isResizingRef.current = false;
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
      }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  // Immediately clear transient state when session swaps
  useEffect(() => {
    setTemporaryChat(false);
    setTempMessages([]);
    setSearchQuery('');
    setSearchOpen(false);
    setSelectedMentions([]);
    setPendingAttachments([]);
    setMentionPickerOpen(false);
    setPlusMenuOpen(false);
    setModeMenuOpen(false);
    setPreviewLibItem(null);
    setVoiceOpen(false);
    setSpeakingActive(false);
    void speechQueueRef.current.stop();
    setActiveBotId(null);
    setActiveProjectId(null);
  }, [sessionSnapshot.sessionId]);

  // Hydrate library image blob URLs from session storage
  useEffect(() => {
    let cancelled = false;
    const urlsToRevoke: string[] = [];
    void (async () => {
      const next: Record<string, string> = {};
      for (const item of libraryItems) {
        if (!item.isImage) continue;
        if (item.url && (item.url.startsWith('data:') || item.url.startsWith('blob:'))) {
          next[item.id] = item.url;
          continue;
        }
        const blob = await readCloudSessionBlob(sessionSnapshot.sessionId, item.relativePath);
        if (blob && !cancelled) {
          const objUrl = URL.createObjectURL(blob);
          urlsToRevoke.push(objUrl);
          next[item.id] = objUrl;
        }
      }
      if (!cancelled) setHydratedUrls(next);
    })();
    return () => {
      cancelled = true;
      urlsToRevoke.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [sessionSnapshot.sessionId, libraryItems]);

  const activeBot = useMemo(
    () => bots.find((b) => b.id === activeBotId) || null,
    [bots, activeBotId]
  );

  const mentionCandidates = useMemo(() => buildAiMentionCandidates(sessionSnapshot), [sessionSnapshot]);
  const filteredMentions = useMemo(() => {
    const q = mentionFilter.trim().toLowerCase();
    if (!q) return mentionCandidates;
    return mentionCandidates.filter(
      (c) => c.label.toLowerCase().includes(q) || c.type.toLowerCase().includes(q)
    );
  }, [mentionCandidates, mentionFilter]);

  const searchResults = useMemo(
    () => (searchQuery.trim() ? searchAiThreadsInSession(threads, searchQuery) : []),
    [threads, searchQuery]
  );

  const visibleThreadsList = useMemo(() => {
    const base = activeProjectId ? threads.filter((t) => t.projectId === activeProjectId) : threads;
    return [...base].sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return b.updatedAt.localeCompare(a.updatedAt);
    });
  }, [threads, activeProjectId]);

  const activeThread = useMemo(
    () => threads.find((t) => t.id === activeThreadId) || null,
    [threads, activeThreadId]
  );

  const visibleMessages = temporaryChat ? tempMessages : activeThread?.messages || [];
  const isCenteredEmpty = visibleMessages.length === 0;

  const resizeComposerTextarea = useCallback(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.max(32, el.scrollHeight)}px`;
  }, []);

  useLayoutEffect(() => {
    resizeComposerTextarea();
  }, [inputText, isCenteredEmpty, sidebarOpen, sidebarWidth, activeBot?.id, resizeComposerTextarea]);

  useEffect(() => {
    const el = composerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let rafId: number | null = null;
    const ro = new ResizeObserver(() => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = null;
        resizeComposerTextarea();
      });
    });
    ro.observe(el);
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [resizeComposerTextarea, isCenteredEmpty]);

  useEffect(() => {
    if (!isCenteredEmpty) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [visibleMessages.length, sending, isCenteredEmpty]);

  const handleNewChat = () => {
    if (temporaryChat) {
      setTempMessages([]);
      return;
    }
    onUpdateThreads(threads, null);
    setInputText('');
    setSelectedMentions([]);
    setPendingAttachments([]);
    composerRef.current?.focus();
  };

  const handleTogglePin = (tid: string) => {
    const next = threads.map((t) => (t.id === tid ? { ...t, pinned: !t.pinned } : t));
    onUpdateThreads(next, activeThreadId);
  };

  const handleDeleteThread = (tid: string) => {
    const next = threads.filter((t) => t.id !== tid);
    const nextActive = activeThreadId === tid ? null : activeThreadId;
    onUpdateThreads(next, nextActive);
  };

  const handleCommitRename = (tid: string) => {
    const clean = renameDraft.trim();
    if (clean) {
      const next = threads.map((t) => (t.id === tid ? { ...t, title: clean } : t));
      onUpdateThreads(next, activeThreadId);
    }
    setRenamingThreadId(null);
  };

  const openCreateBotModal = () => {
    setEditingBotId(null);
    setBotNameDraft('');
    setBotDescDraft('');
    setBotInstrDraft(
      'You are my dedicated studio assistant. Listen to audio references carefully, inspect lyrics & DAW tracks, and directly apply edits to lyrics, Song Setup, Studio DAW tracks, plugins, and artwork whenever requested.'
    );
    setBotCapsDraft({ ...DEFAULT_BOT_CAPABILITIES });
    setBotModalOpen(true);
  };

  const openEditBotModal = (bot: AiBotDefinition) => {
    setEditingBotId(bot.id);
    setBotNameDraft(bot.name);
    setBotDescDraft(bot.description);
    setBotInstrDraft(bot.instructions);
    setBotCapsDraft({ ...bot.capabilities });
    setBotModalOpen(true);
  };

  const handleSaveBot = () => {
    const name = botNameDraft.trim();
    if (!name) return;
    const now = new Date().toISOString();
    if (editingBotId) {
      const next = bots.map((b) =>
        b.id === editingBotId
          ? {
              ...b,
              name,
              description: botDescDraft.trim() || 'Custom Studio Bot',
              instructions: botInstrDraft.trim(),
              capabilities: { ...botCapsDraft },
              updatedAt: now,
            }
          : b
      );
      onUpdateBots(next);
      setActiveBotId(editingBotId);
    } else {
      const id = `bot_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const created: AiBotDefinition = {
        id,
        name,
        description: botDescDraft.trim() || 'Custom Studio Bot',
        instructions: botInstrDraft.trim(),
        capabilities: { ...botCapsDraft },
        createdAt: now,
        updatedAt: now,
      };
      onUpdateBots([created, ...bots]);
      setActiveBotId(id);
    }
    setBotModalOpen(false);
  };

  const handleDeleteBot = (bid: string) => {
    onUpdateBots(bots.filter((b) => b.id !== bid));
    if (activeBotId === bid) setActiveBotId(null);
  };

  const handleCreateProject = () => {
    const name = newProjectName.trim();
    if (!name) {
      setCreatingProject(false);
      return;
    }
    const created: AiProjectItem = {
      id: `prj_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      name,
      createdAt: new Date().toISOString(),
    };
    onUpdateProjects([created, ...projects]);
    setActiveProjectId(created.id);
    setNewProjectName('');
    setCreatingProject(false);
  };

  const handleDeleteProject = (pid: string) => {
    onUpdateProjects(projects.filter((p) => p.id !== pid));
    if (activeProjectId === pid) setActiveProjectId(null);
  };

  const handleFilesSelected = async (files: FileList | null) => {
    if (!files) return;
    const newAtts: AiMessageAttachment[] = [];
    const newLibItems: AiLibraryItem[] = [];

    for (const file of Array.from(files)) {
      const id = `att_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const isImg = file.type.startsWith('image/');
      const isText = file.type.startsWith('text/') || /\.(txt|md|json|lrc|csv|srt)$/i.test(file.name);
      const safeName = sanitizeMediaFilename(file.name, isImg ? 'image.png' : 'attachment.bin');
      const relPath = isImg ? `Images/${safeName}` : `AI Data/attachments/${safeName}`;

      if (isText) {
        const textContent = await file.text();
        newAtts.push({
          id,
          name: file.name,
          mimeType: file.type || 'text/plain',
          relativePath: relPath,
          textContent,
          sizeBytes: file.size,
        });
      } else {
        const dataUrl = await new Promise<string>((resolve) => {
          const rd = new FileReader();
          rd.onload = () => resolve(String(rd.result || ''));
          rd.readAsDataURL(file);
        });
        const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
        newAtts.push({
          id,
          name: file.name,
          mimeType: file.type || 'application/octet-stream',
          relativePath: relPath,
          base64,
          url: dataUrl,
          isImage: isImg,
          sizeBytes: file.size,
        });

        if (!temporaryChat) {
          await persistCloudSessionBlob(sessionSnapshot.sessionId, relPath, file);
          newLibItems.push({
            id: `lib_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
            filename: safeName,
            relativePath: relPath,
            subfolder: isImg ? 'Images' : 'AI Data',
            mimeType: file.type || 'application/octet-stream',
            sizeBytes: file.size,
            createdAt: new Date().toISOString(),
            isImage: isImg,
            url: isImg ? dataUrl : undefined,
          });
        }
      }
    }

    if (newAtts.length > 0) setPendingAttachments((prev) => [...prev, ...newAtts]);
    if (newLibItems.length > 0 && !temporaryChat) onAddLibraryItems(newLibItems);
  };

  const generateAndSaveImage = async (
    prompt: string,
    opts?: {
      aspectRatio?: string;
      imageSize?: '1K' | '2K' | '4K';
      addAsReference?: boolean;
      refImage?: { base64: string; mimeType: string; name?: string };
      refImages?: Array<{ base64: string; mimeType: string; name?: string }>;
    }
  ): Promise<{ ok: boolean; text: string; url?: string; attachment?: AiMessageAttachment }> => {
    const imgModel = resolveOptimalAiModelForTask('image', effectiveSettings);
    const wants4k = imageQuality4k || imagePreset.startsWith('4k') || /\b(4k|4k\s+quality|4096\s*x\s*4096|3840\s*x\s*2160)\b/i.test(prompt);
    const targetAspect =
      opts?.aspectRatio ||
      (imagePreset === 'high_wide' || imagePreset === '4k_wide' ? '16:9' : '1:1');
    const targetSize: '1K' | '2K' | '4K' =
      opts?.imageSize || (wants4k ? '4K' : imagePreset === 'fast_512' || imagePreset === 'draft_768' ? '1K' : '2K');

    const allRefs: Array<{ base64: string; mimeType: string; name?: string }> = [];
    if (Array.isArray(opts?.refImages)) {
      for (const r of opts.refImages) {
        if (r?.base64) allRefs.push({ base64: r.base64, mimeType: r.mimeType || 'image/png', name: r.name });
      }
    }
    if (opts?.refImage?.base64) {
      allRefs.push({
        base64: opts.refImage.base64,
        mimeType: opts.refImage.mimeType || 'image/png',
        name: opts.refImage.name,
      });
    }
    const ac = new AbortController();
    imageAbortRef.current = ac;
    setImageProgressMsg(
      wants4k
        ? `Generating${allRefs.length ? ' & editing' : ''} 4K image (${targetAspect})...`
        : `Generating${allRefs.length ? ' & editing' : ''} image (${targetSize}, ${targetAspect})...`
    );
    let imgResp: Response;
    try {
      imgResp = await fetch('/api/ai/image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ac.signal,
        body: JSON.stringify({
          sessionId: sessionSnapshot.sessionId,
          prompt,
          aspectRatio: targetAspect,
          imageSize: targetSize,
          quality4k: wants4k,
          preset: imagePreset,
          model: imgModel,
          referenceImages: allRefs,
          referenceImageBase64: allRefs[0]?.base64 || '',
          referenceImageMimeType: allRefs[0]?.mimeType || 'image/png',
          temporaryChat,
        }),
      });
    } catch (err) {
      imageAbortRef.current = null;
      setImageProgressMsg('');
      if (err instanceof Error && err.name === 'AbortError') {
        return { ok: false, text: 'Image generation cancelled.' };
      }
      throw err;
    } finally {
      imageAbortRef.current = null;
      setImageProgressMsg('');
    }
    const imgData = await imgResp.json().catch(() => ({}));
    if (!imgData.ok || !imgData.imageBase64) {
      const fixes = Array.isArray(imgData.fixSteps) ? imgData.fixSteps.join('\n') : '';
      return {
        ok: false,
        text: `Cannot generate image yet.\n\nTechnical reason: ${imgData.technicalReason || 'Image engine unavailable'}\n\nExact fix:\n${fixes}`,
      };
    }

    const mimeType = String(imgData.mimeType || 'image/png');
    const dataUrl = `data:${mimeType};base64,${imgData.imageBase64}`;
    const ext = mimeType.includes('jpeg') ? 'jpg' : mimeType.includes('webp') ? 'webp' : 'png';
    const fileName = sanitizeMediaFilename(`ai_${Date.now().toString(36)}.${ext}`, `ai_image.${ext}`);
    const relPath = `Images/${fileName}`;

    const att: AiMessageAttachment = {
      id: `genimg_${Date.now().toString(36)}`,
      name: fileName,
      mimeType,
      relativePath: relPath,
      url: dataUrl,
      base64: imgData.imageBase64,
      isImage: true,
    };

    if (!temporaryChat) {
      try {
        const binStr = atob(imgData.imageBase64);
        const bytes = new Uint8Array(binStr.length);
        for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
        const blob = new Blob([bytes], { type: mimeType });
        await persistCloudSessionBlob(sessionSnapshot.sessionId, relPath, blob);
        const libItem: AiLibraryItem = {
          id: `lib_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
          filename: fileName,
          relativePath: relPath,
          subfolder: 'Images',
          mimeType,
          sizeBytes: blob.size,
          createdAt: new Date().toISOString(),
          isImage: true,
          url: dataUrl,
        };
        onAddLibraryItems([libItem]);
        if (opts?.addAsReference) {
          await onUseLibraryImageAsReference(libItem, blob);
        }
      } catch {}
    }

    return {
      ok: true,
      url: dataUrl,
      attachment: att,
      text: temporaryChat
        ? `Generated image in Temporary Chat (RAM only, not saved to session Images\\).`
        : `Generated image saved to ${sessionSnapshot.sessionName}\\Images\\${fileName}${opts?.addAsReference ? ' and added to Image References' : ''}.`,
    };
  };

  const sendMessage = async (overrideText?: string, opts?: { skipAutoSpeak?: boolean }): Promise<string> => {
    const text = (overrideText !== undefined ? overrideText : inputText).trim();
    if ((!text && pendingAttachments.length === 0) || sending) return '';

    const usedMentions = [...selectedMentions];
    const usedAtts = [...pendingAttachments];
    const now = new Date().toISOString();
    const userMsg: AiChatMessage = {
      id: `u_${Date.now().toString(36)}`,
      role: 'user',
      content: text,
      createdAt: now,
      mentions: usedMentions,
      attachments: usedAtts,
    };

    if (overrideText === undefined) setInputText('');
    setSelectedMentions([]);
    setPendingAttachments([]);
    setMentionPickerOpen(false);
    setPlusMenuOpen(false);
    setModeMenuOpen(false);

    let targetThreadId = activeThread?.id || null;
    let workingThreads = threads;
    let historyForApi: AiChatMessage[] = [];

    if (temporaryChat) {
      historyForApi = tempMessages;
      setTempMessages((prev) => [...prev, userMsg]);
    } else {
      if (!targetThreadId) {
        targetThreadId = `thr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
        const created: AiChatThread = {
          id: targetThreadId,
          title: text.slice(0, 44) || 'New Chat',
          pinned: false,
          projectId: activeProjectId,
          botId: activeBotId,
          createdAt: now,
          updatedAt: now,
          messages: [userMsg],
        };
        workingThreads = [created, ...threads];
        historyForApi = [];
      } else {
        const cur = workingThreads.find((t) => t.id === targetThreadId);
        historyForApi = cur ? cur.messages : [];
        workingThreads = workingThreads.map((t) =>
          t.id === targetThreadId
            ? {
                ...t,
                title: t.messages.length === 0 && text ? text.slice(0, 44) : t.title,
                updatedAt: now,
                messages: [...t.messages, userMsg],
              }
            : t
        );
      }
      onUpdateThreads(workingThreads, targetThreadId);
    }

    const pushAssistantMessage = (aiMsg: AiChatMessage) => {
      if (temporaryChat) {
        setTempMessages((prev) => [...prev, aiMsg]);
      } else if (targetThreadId) {
        onUpdateThreads(
          workingThreads.map((t) =>
            t.id === targetThreadId
              ? { ...t, updatedAt: new Date().toISOString(), messages: [...t.messages, aiMsg] }
              : t
          ),
          targetThreadId
        );
      }
    };

    setSending(true);
    try {
      // Attach real bytes for any @mentioned Main Instrumental / Audio Reference / Image Reference so the Bot actually listens & sees them
      const multimodalAtts: AiMessageAttachment[] = [...usedAtts];
      if (onResolveMentionMedia) {
        for (const mn of usedMentions) {
          if (mn.type === 'Main Instrumental' || mn.type === 'Audio Reference' || mn.type === 'Image Reference') {
            const media = await onResolveMentionMedia(mn).catch(() => null);
            if (media && media.base64) {
              multimodalAtts.push({
                id: `mnmedia_${mn.key}`,
                name: media.name,
                mimeType: media.mimeType,
                base64: media.base64,
                isImage: media.mimeType.startsWith('image/'),
              });
            }
          }
        }
      }

      const allRefImages = multimodalAtts
        .filter((a) => (a.isImage || a.mimeType.toLowerCase().startsWith('image/')) && a.base64)
        .map((a) => ({
          base64: a.base64 as string,
          mimeType: a.mimeType || 'image/png',
          name: a.name,
        }));

      // Explicit /imagine command executes image generation/edit directly using ALL uploaded & @mentioned reference images
      if (/^\/imagine\b/i.test(text)) {
        const resImg = await generateAndSaveImage(text.replace(/^\/imagine\s*/i, '').trim(), {
          refImages: allRefImages,
        });
        pushAssistantMessage({
          id: `a_${Date.now().toString(36)}`,
          role: 'assistant',
          content: resImg.text,
          createdAt: new Date().toISOString(),
          model: resolveOptimalAiModelForTask('image', effectiveSettings),
          botId: activeBot?.id,
          botName: activeBot?.name,
          attachments: resImg.attachment ? [resImg.attachment] : undefined,
        });
        return resImg.text;
      }

      const hasAudio = multimodalAtts.some((a) => a.mimeType.toLowerCase().startsWith('audio/'));
      const hasImage = multimodalAtts.some((a) => a.isImage || a.mimeType.toLowerCase().startsWith('image/'));
      const taskHint = detectAiTaskKindFromPrompt(text, {
        hasAudio,
        hasImage,
        mode: effectiveSettings.mode,
      });
      const resolvedModel = resolveOptimalAiModelForTask(taskHint, effectiveSettings);

      const resp = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: text,
          history: historyForApi.map((m) => ({ role: m.role, content: m.content })),
          sessionSnapshotText: buildAiSessionSnapshotText(sessionSnapshot),
          mentions: usedMentions,
          attachments: multimodalAtts,
          activeSlots: effectiveSettings,
          modelSettings: effectiveSettings,
          taskHint,
          model: resolvedModel,
          voicePersonality: voiceSettings.personalityInstructions,
          activeBot: activeBot
            ? {
                name: activeBot.name,
                description: activeBot.description,
                instructions: activeBot.instructions,
                capabilities: activeBot.capabilities,
              }
            : null,
          availablePlugins: sessionSnapshot.availablePlugins || [],
          temporaryChat,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      const assistantText =
        data.assistantText ||
        data.error ||
        'Could not obtain a response from the AI service.';

      // Execute any structured studio actions returned by the assistant / active bot
      const actions: AiStudioAction[] = Array.isArray(data.studioActions) ? data.studioActions : [];
      const executedSummaries: AiExecutedActionSummary[] = [];
      const generatedAtts: AiMessageAttachment[] = [];

      if (actions.length > 0) {
        const nonImageActions: AiStudioAction[] = [];
        for (const act of actions) {
          if (act.type === 'generate_image') {
            const imgRes = await generateAndSaveImage(act.prompt, {
              aspectRatio: act.aspectRatio,
              addAsReference: act.addAsReference,
              refImages: allRefImages,
            });
            executedSummaries.push({
              type: 'generate_image',
              summary: imgRes.ok ? `Generated image for "${act.prompt.slice(0, 40)}"` : `Image gen failed: ${imgRes.text.slice(0, 80)}`,
              ok: imgRes.ok,
            });
            if (imgRes.attachment) generatedAtts.push(imgRes.attachment);
          } else {
            nonImageActions.push(act);
          }
        }
        if (nonImageActions.length > 0 && onExecuteStudioActions) {
          const applied = await onExecuteStudioActions(nonImageActions, { temporaryChat });
          executedSummaries.push(...applied);
        }
      }

      pushAssistantMessage({
        id: `a_${Date.now().toString(36)}`,
        role: 'assistant',
        content: assistantText,
        createdAt: new Date().toISOString(),
        model: data.modelUsed || resolvedModel,
        botId: activeBot?.id,
        botName: activeBot?.name,
        executedActions: executedSummaries.length > 0 ? executedSummaries : undefined,
        attachments: generatedAtts.length > 0 ? generatedAtts : undefined,
      });
      if (!opts?.skipAutoSpeak && voiceSettings.autoSpeakReplies && assistantText) {
        void speakReplyOut(assistantText);
      }
      return assistantText;
    } catch (err) {
      const errMsg = `AI request failed: ${err instanceof Error ? err.message : String(err)}`;
      pushAssistantMessage({
        id: `err_${Date.now().toString(36)}`,
        role: 'assistant',
        content: errMsg,
        createdAt: new Date().toISOString(),
      });
      return errMsg;
    } finally {
      setSending(false);
    }
  };

  const stopDictation = () => {
    setRecordingMic(false);
    if (speechRecRef.current) {
      try { speechRecRef.current.stop(); } catch {}
      speechRecRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try { mediaRecorderRef.current.stop(); } catch {}
      mediaRecorderRef.current = null;
    }
  };

  const handleMicToggle = () => {
    if (recordingMic) {
      stopDictation();
      return;
    }
    void speechQueueRef.current.stop();
    setSpeakingActive(false);
    setRecordingMic(true);
    const w = window as unknown as { SpeechRecognition?: any; webkitSpeechRecognition?: any };
    const SR = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (SR) {
      try {
        const rec = new SR();
        rec.lang = 'en-US';
        rec.interimResults = true;
        rec.onresult = (ev: any) => {
          const transcript = Array.from(ev.results || [])
            .map((r: any) => r[0]?.transcript || '')
            .join(' ')
            .trim();
          const lastResult = ev.results?.[ev.results.length - 1];
          const isFinal = Boolean(lastResult?.isFinal);
          if (transcript) {
            setInputText(
              isFinal && voiceSettings.dictationRefinement
                ? refineDictatedTextClient(transcript)
                : transcript
            );
          }
        };
        rec.onerror = () => stopDictation();
        rec.onend = () => stopDictation();
        speechRecRef.current = rec;
        rec.start();
        return;
      } catch {}
    }

    if (navigator.mediaDevices?.getUserMedia) {
      navigator.mediaDevices
        .getUserMedia({ audio: true })
        .then((stream) => {
          const mr = new MediaRecorder(stream);
          mediaRecorderRef.current = mr;
          const chunks: Blob[] = [];
          mr.ondataavailable = (e) => {
            if (e.data.size > 0) chunks.push(e.data);
          };
          mr.onstop = async () => {
            stream.getTracks().forEach((t) => t.stop());
            const blob = new Blob(chunks, { type: 'audio/webm' });
            const dataUrl = await new Promise<string>((res) => {
              const rd = new FileReader();
              rd.onload = () => res(String(rd.result || ''));
              rd.readAsDataURL(blob);
            });
            const b64 = dataUrl.split(',')[1] || '';
            const r = await fetch('/api/ai/stt', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                audioBase64: b64,
                mimeType: 'audio/webm',
                dictationRefinement: voiceSettings.dictationRefinement,
              }),
            });
            const d = await r.json().catch(() => ({}));
            if (d.ok && d.text) {
              const textOut = voiceSettings.dictationRefinement
                ? refineDictatedTextClient(d.text)
                : d.text;
              setInputText((prev) => `${prev} ${textOut}`.trim());
            }
          };
          mr.start();
        })
        .catch(() => stopDictation());
    } else {
      stopDictation();
    }
  };

  useEffect(() => {
    if (!voiceOpen) return;
    let alive = true;
    const draw = () => {
      if (!alive || !voiceCanvasRef.current) return;
      const canvas = voiceCanvasRef.current;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        const bars = 26;
        const bw = Math.floor((canvas.width - 32) / bars);
        const t = Date.now() * 0.005;
        let lvl = voiceStatus.startsWith('Speaking') ? 0.65 : 0.4;
        if (voiceAnalyserRef.current) {
          const arr = new Uint8Array(voiceAnalyserRef.current.frequencyBinCount);
          voiceAnalyserRef.current.getByteFrequencyData(arr);
          const avg = arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length);
          lvl = Math.max(0.2, Math.min(1, avg / 90));
        }
        ctx.fillStyle = '#e4e4e7';
        for (let i = 0; i < bars; i++) {
          const amp = (0.3 + 0.7 * Math.abs(Math.sin(t + i * 0.45))) * lvl * (canvas.height * 0.76);
          const bh = Math.max(6, amp);
          ctx.fillRect(16 + i * bw + 2, (canvas.height - bh) / 2, Math.max(3, bw - 4), bh);
        }
      }
      voiceAnimRef.current = requestAnimationFrame(draw);
    };
    draw();
    return () => {
      alive = false;
      cancelAnimationFrame(voiceAnimRef.current);
    };
  }, [voiceOpen, voiceStatus]);

  const speakReplyOut = async (replyText: string) => {
    setSpeakingActive(true);
    setVoiceStatus(`Speaking via ${voiceSettings.voiceId}...`);
    try {
      await speechQueueRef.current.speakStreaming(replyText, voiceSettings, (info) => {
        if (info.phase === 'synthesizing') {
          setVoiceStatus(`Synthesizing ${info.voiceId || voiceSettings.voiceId} (${info.sentenceIndex + 1}/${info.total})...`);
        } else if (info.phase === 'speaking') {
          setVoiceStatus(
            `Speaking ${info.voiceId || voiceSettings.voiceId} (${info.sentenceIndex + 1}/${info.total}, ${info.engine || 'Kokoro-82M'})...`
          );
        } else if (info.phase === 'error' && info.error) {
          setVoiceStatus(info.error);
        }
      });
    } catch (err) {
      setVoiceStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setSpeakingActive(false);
    }
  };

  const handleVoiceTurn = async (spokenText: string) => {
    const clean = voiceSettings.dictationRefinement
      ? refineDictatedTextClient(spokenText.trim())
      : spokenText.trim();
    if (!clean) return;
    await speechQueueRef.current.stop();
    setSpeakingActive(false);
    setVoiceStatus(`Thinking on "${clean}"...`);
    const reply = await sendMessage(clean, { skipAutoSpeak: true });
    if (reply) await speakReplyOut(reply);
    setVoiceStatus('Listening...');
  };

  const handleStartVoice = () => {
    void speechQueueRef.current.stop();
    setVoiceOpen(true);
    setVoiceStatus('Listening...');
    if (navigator.mediaDevices?.getUserMedia) {
      navigator.mediaDevices
        .getUserMedia({ audio: true })
        .then((stream) => {
          voiceStreamRef.current = stream;
          const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
          if (AC) {
            const ac = new AC();
            const src = ac.createMediaStreamSource(stream);
            const an = ac.createAnalyser();
            an.fftSize = 64;
            src.connect(an);
            voiceAudioCtxRef.current = ac;
            voiceAnalyserRef.current = an;
          }
        })
        .catch(() => {});
    }
    const w = window as unknown as { SpeechRecognition?: any; webkitSpeechRecognition?: any };
    const SR = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (SR) {
      try {
        const rec = new SR();
        rec.lang = 'en-US';
        rec.onresult = (ev: any) => {
          const transcript = Array.from(ev.results || [])
            .map((r: any) => r[0]?.transcript || '')
            .join(' ')
            .trim();
          if (transcript) void handleVoiceTurn(transcript);
        };
        speechRecRef.current = rec;
        rec.start();
      } catch {}
    }
  };

  const handleStopVoice = () => {
    setVoiceOpen(false);
    setSpeakingActive(false);
    cancelAnimationFrame(voiceAnimRef.current);
    if (speechRecRef.current) {
      try { speechRecRef.current.stop(); } catch {}
      speechRecRef.current = null;
    }
    if (voiceStreamRef.current) {
      voiceStreamRef.current.getTracks().forEach((t) => t.stop());
      voiceStreamRef.current = null;
    }
    if (voiceAudioCtxRef.current) {
      try { voiceAudioCtxRef.current.close(); } catch {}
      voiceAudioCtxRef.current = null;
      voiceAnalyserRef.current = null;
    }
    void speechQueueRef.current.stop();
  };

  const openLibraryItemPreview = async (item: AiLibraryItem) => {
    setPreviewLibItem(item);
    const blob = await readCloudSessionBlob(sessionSnapshot.sessionId, item.relativePath);
    setPreviewBlobObj(blob);
    setPreviewBlobUrl(hydratedUrls[item.id] || item.url || (blob ? URL.createObjectURL(blob) : ''));
  };

  const insertMention = (cand: AiMentionRef) => {
    setSelectedMentions((prev) => (prev.some((m) => m.key === cand.key) ? prev : [...prev, cand]));
    setInputText((prev) => {
      if (/@[^\s@]*$/.test(prev)) {
        return prev.replace(/@[^\s@]*$/, `@${cand.label} `);
      }
      return `${prev}${prev && !prev.endsWith(' ') ? ' ' : ''}@${cand.label} `;
    });
    setMentionPickerOpen(false);
    composerRef.current?.focus();
  };

  const modeLabel: Record<AiComposerMode, string> = {
    auto: 'Auto',
    fast: 'Fast',
    expert: 'Expert',
  };

  const renderComposer = (centered: boolean) => (
    <div
      className={`w-full relative ${
        centered ? 'max-w-[680px]' : 'max-w-3xl mx-auto px-6 pb-5 pt-2 shrink-0'
      }`}
    >
      {mentionPickerOpen && (
        <div
          className={`absolute ${centered ? 'top-full mt-2 left-0' : 'bottom-full mb-2 left-6'} w-[min(380px,calc(100%-1rem))] max-h-60 overflow-y-auto bg-[#18181c] border border-zinc-700 rounded-xl shadow-2xl p-1.5 z-40 space-y-0.5`}
        >
          {filteredMentions.length === 0 ? (
            <div className="text-xs text-zinc-500 px-2 py-2">No matching assets in this session.</div>
          ) : (
            filteredMentions.map((cand) => (
              <button
                key={cand.key}
                type="button"
                onClick={() => insertMention(cand)}
                className="w-full flex items-center gap-2 text-left px-2.5 py-1.5 rounded-md hover:bg-zinc-800 text-xs cursor-pointer"
              >
                <span className="text-[10px] font-bold uppercase text-zinc-400 w-28 shrink-0">{cand.type}</span>
                <span className="text-zinc-100 truncate">{cand.label}</span>
              </button>
            ))
          )}
        </div>
      )}

      {plusMenuOpen && (
        <div
          className={`absolute ${centered ? 'top-full mt-2 left-0' : 'bottom-full mb-2 left-6'} w-72 bg-[#18181c] border border-zinc-700 rounded-xl shadow-2xl p-1.5 z-40 space-y-0.5`}
        >
          <button
            type="button"
            onClick={() => {
              setPlusMenuOpen(false);
              fileInputRef.current?.click();
            }}
            className="w-full text-left px-2.5 py-1.5 rounded-md hover:bg-zinc-800 text-xs text-zinc-100 cursor-pointer"
          >
            Add files (Image, Audio, PDF, Text)
          </button>
          <button
            type="button"
            onClick={() => {
              setPlusMenuOpen(false);
              setMentionFilter('');
              setMentionPickerOpen(true);
            }}
            className="w-full text-left px-2.5 py-1.5 rounded-md hover:bg-zinc-800 text-xs text-zinc-100 cursor-pointer"
          >
            Mention session asset (@)
          </button>
          <button
            type="button"
            onClick={() => {
              setPlusMenuOpen(false);
              setInputText((prev) => (prev.startsWith('/imagine ') ? prev : `/imagine ${prev}`));
              composerRef.current?.focus();
            }}
            className="w-full text-left px-2.5 py-1.5 rounded-md hover:bg-zinc-800 text-xs text-zinc-100 cursor-pointer"
          >
            Generate / Edit Image (/imagine)
          </button>
          <div className="border-t border-zinc-800 mt-1 pt-1.5 px-2 pb-1 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-semibold uppercase tracking-wide text-zinc-400">Image Resolution</span>
              <button
                type="button"
                onClick={() => setImageQuality4k((v) => !v)}
                aria-pressed={imageQuality4k}
                className={`px-2 py-0.5 rounded-full text-[10px] font-bold border cursor-pointer ${
                  imageQuality4k
                    ? 'bg-zinc-100 text-zinc-950 border-zinc-100'
                    : 'bg-zinc-900 text-zinc-300 border-zinc-700 hover:border-zinc-500'
                }`}
              >
                4K {imageQuality4k ? 'ON' : 'OFF'}
              </button>
            </div>
            <select
              value={imagePreset}
              onChange={(e) => {
                const next = e.target.value as typeof imagePreset;
                setImagePreset(next);
                if (next.startsWith('4k')) setImageQuality4k(true);
              }}
              aria-label="Image resolution preset"
              className="w-full bg-[#101013] border border-zinc-700 rounded-md px-2 py-1 text-[11px] text-zinc-200"
            >
              <option value="fast_512">Standard Fast (512×512)</option>
              <option value="draft_768">Draft (768×768)</option>
              <option value="high_square">High Detail (1024×1024)</option>
              <option value="high_wide">High Detail 16:9 (1024×576)</option>
              <option value="4k_square">4K Quality (4096×4096)</option>
              <option value="4k_wide">4K Quality 16:9 (3840×2160)</option>
            </select>
            <div className="text-[10px] text-zinc-500 leading-tight">
              Cloud Preview uses Gemini fallback. Offline <code className="text-zinc-400">stable-diffusion.cpp</code> (FLUX.2 [klein] 4B / FLUX.3 Klein) runs free &amp; unlimited in <code className="text-zinc-400">windows_app/</code>.
            </div>
          </div>
        </div>
      )}

      {modeMenuOpen && (
        <div
          className={`absolute ${centered ? 'top-full mt-2 right-16' : 'bottom-full mb-2 right-24'} w-56 bg-[#18181c] border border-zinc-700 rounded-xl shadow-2xl p-1.5 z-40 space-y-0.5`}
        >
          {(
            [
              { id: 'auto', title: 'Auto', desc: 'Optimal model per task' },
              { id: 'fast', title: 'Fast', desc: 'Lowest latency (gemini-helium)' },
              { id: 'expert', title: 'Expert', desc: 'Deepest studio reasoning' },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => {
                onUpdateModelSettings({ ...effectiveSettings, mode: opt.id });
                setModeMenuOpen(false);
              }}
              className="w-full flex items-center justify-between text-left px-2.5 py-1.5 rounded-md hover:bg-zinc-800 text-xs cursor-pointer"
            >
              <div>
                <div className="font-semibold text-zinc-100">{opt.title}</div>
                <div className="text-[10px] text-zinc-400">{opt.desc}</div>
              </div>
              {effectiveSettings.mode === opt.id && <Check className="w-3.5 h-3.5 text-zinc-100" />}
            </button>
          ))}
        </div>
      )}

      {imageProgressMsg && (
        <div className="mb-2 px-3 py-1.5 rounded-lg border border-zinc-700 bg-[#18181c] flex items-center justify-between gap-2 text-xs text-zinc-200">
          <span>{imageProgressMsg}</span>
          <button
            type="button"
            onClick={() => imageAbortRef.current?.abort()}
            className="px-2 py-0.5 rounded bg-zinc-800 hover:bg-red-900/70 border border-zinc-600 text-[11px] font-semibold text-zinc-100 cursor-pointer"
          >
            Cancel
          </button>
        </div>
      )}

      <div
        className={`ai-composer-glow bg-[#141417] border border-zinc-700/90 rounded-[24px] ${
          centered ? '' : 'max-h-[55vh] overflow-y-auto'
        } ${
          selectedMentions.length > 0 || pendingAttachments.length > 0 ? 'py-2.5' : 'py-1.5'
        } px-2.5 shadow-lg`}
      >
        {(selectedMentions.length > 0 || pendingAttachments.length > 0) && (
          <div className="flex flex-wrap gap-1.5 px-2 pb-2">
            {selectedMentions.map((m) => (
              <span
                key={m.key}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-zinc-800 border border-zinc-700 text-[11px] text-zinc-100"
              >
                <span>@{m.label}</span>
                <button
                  type="button"
                  onClick={() => setSelectedMentions((prev) => prev.filter((x) => x.key !== m.key))}
                  className="text-zinc-400 hover:text-zinc-100 cursor-pointer"
                >
                  ×
                </button>
              </span>
            ))}
            {pendingAttachments.map((att) => (
              <span
                key={att.id}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-zinc-800 border border-zinc-700 text-[11px] text-zinc-100"
              >
                <span>{att.name}</span>
                <button
                  type="button"
                  onClick={() => setPendingAttachments((prev) => prev.filter((x) => x.id !== att.id))}
                  className="text-zinc-400 hover:text-zinc-100 cursor-pointer"
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setModeMenuOpen(false);
              setPlusMenuOpen((v) => !v);
            }}
            aria-label="Add files or actions"
            title="Add files, @mention assets, or generate image"
            className="w-8 h-8 shrink-0 rounded-full bg-[#202024] hover:bg-zinc-700 text-zinc-200 flex items-center justify-center cursor-pointer"
          >
            <Plus className="w-4 h-4" />
          </button>

          <textarea
            ref={composerRef}
            rows={1}
            value={inputText}
            onInput={resizeComposerTextarea}
            onChange={(e) => {
              const v = e.target.value;
              setInputText(v);
              const m = v.match(/@([^\s@]*)$/);
              if (m) {
                setMentionFilter(m[1]);
                setMentionPickerOpen(true);
              } else {
                setMentionPickerOpen(false);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void sendMessage();
              }
            }}
            placeholder={
              activeBot
                ? `Ask ${activeBot.name}, create images, or make anything...`
                : 'Ask, create images, or make anything...'
            }
            style={{ overflowY: 'hidden' }}
            className="flex-1 min-w-0 resize-none bg-transparent text-xs text-zinc-100 placeholder-zinc-400 focus:outline-none py-[7px] leading-[18px]"
          />

          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept="image/*,audio/*,.pdf,.txt,.md,.json,.lrc,.srt"
            onChange={(e) => {
              void handleFilesSelected(e.target.files);
              e.target.value = '';
            }}
            className="hidden"
          />

          <button
            type="button"
            onClick={() => {
              setPlusMenuOpen(false);
              setModeMenuOpen((v) => !v);
            }}
            className="h-8 self-center inline-flex items-center justify-center gap-1 px-2.5 rounded-full hover:bg-zinc-800 text-xs font-semibold leading-none text-zinc-200 shrink-0 cursor-pointer"
            title="Select session AI routing mode"
          >
            <span>{modeLabel[effectiveSettings.mode]}</span>
            <ChevronDown className="w-3 h-3 text-zinc-400" />
          </button>

          <button
            type="button"
            onClick={handleMicToggle}
            aria-label="Microphone dictation"
            title="Dictate speech"
            className={`w-8 h-8 shrink-0 rounded-full flex items-center justify-center cursor-pointer ${
              recordingMic
                ? 'bg-red-950/70 border border-red-500 text-red-300'
                : 'text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100'
            }`}
          >
            <Mic className="w-4 h-4" />
          </button>

          {/* White Start Voice button directly to the right of Mic */}
          <button
            type="button"
            onClick={handleStartVoice}
            aria-label="Start Voice"
            title="Start Voice"
            className="w-8 h-8 shrink-0 rounded-full bg-[#e4e4e7] hover:bg-white text-[#09090b] flex items-center justify-center cursor-pointer"
          >
            <AudioWaveform className="w-4 h-4" />
          </button>

          {(inputText.trim() || pendingAttachments.length > 0) && (
            <button
              type="button"
              disabled={sending}
              onClick={() => void sendMessage()}
              aria-label="Send message"
              title="Send message"
              className="w-8 h-8 shrink-0 rounded-full bg-zinc-100 hover:bg-white text-zinc-950 font-bold text-sm flex items-center justify-center cursor-pointer disabled:opacity-50"
            >
              ↑
            </button>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <main className="flex-1 min-h-0 flex bg-[#0e0e10] text-zinc-50 overflow-hidden relative">
      {/* Flexible Draggable Left Sidebar (Grok-style, 100% session-isolated) */}
      {sidebarOpen && (
        <aside
          style={{ width: `${sidebarWidth}px` }}
          className="shrink-0 bg-[#141417] border-r border-zinc-800 flex flex-col min-h-0 relative"
        >
          {/* Top icon row: Sidebar toggle + Search */}
          <div className="px-3 pt-2.5 pb-2 flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setSidebarOpen(false)}
                title="Collapse sidebar"
                aria-label="Collapse AI sidebar"
                className="p-1.5 rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-[#202024] cursor-pointer"
              >
                <PanelLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setSearchOpen((v) => !v);
                  if (searchOpen) setSearchQuery('');
                }}
                title="Search chats in this session"
                aria-label="Search session chats"
                className={`p-1.5 rounded-md cursor-pointer ${
                  searchOpen
                    ? 'bg-[#202024] text-zinc-100'
                    : 'text-zinc-400 hover:text-zinc-100 hover:bg-[#202024]'
                }`}
              >
                <Search className="w-4 h-4" />
              </button>
            </div>
          </div>

          {searchOpen && (
            <div className="px-3 pb-2 shrink-0">
              <input
                type="search"
                autoFocus
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search session chats..."
                className="w-full px-2.5 py-1.5 rounded-lg bg-[#0e0e10] border border-zinc-700 text-xs text-zinc-100 focus:outline-none focus:border-zinc-500"
              />
            </div>
          )}

          {/* New chat pill */}
          <div className="px-2.5 pb-1.5 shrink-0">
            <button
              type="button"
              onClick={handleNewChat}
              className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl bg-[#202024]/80 hover:bg-[#27272c] border border-zinc-700/70 text-xs font-medium text-zinc-100 cursor-pointer"
            >
              <Plus className="w-4 h-4 text-zinc-200" />
              <span>New chat</span>
            </button>
          </div>

          {/* Library button */}
          <div className="px-2.5 pb-3 shrink-0">
            <button
              type="button"
              onClick={() => setLibraryModalOpen(true)}
              className="w-full flex items-center gap-2.5 px-3 py-1.5 rounded-lg hover:bg-[#202024] text-xs text-zinc-300 hover:text-zinc-100 cursor-pointer"
            >
              <ImageIcon className="w-4 h-4 text-zinc-400" />
              <span>Library</span>
              {libraryItems.length > 0 && (
                <span className="ml-auto text-[10px] font-mono text-zinc-500">{libraryItems.length}</span>
              )}
            </button>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto px-2.5 pb-3 space-y-4">
            {searchQuery.trim() ? (
              <section className="space-y-1">
                <div className="text-[11px] font-medium text-zinc-500 px-2">
                  Results ({searchResults.length})
                </div>
                {searchResults.length === 0 ? (
                  <p className="text-xs text-zinc-500 px-2 py-1">No matching messages.</p>
                ) : (
                  searchResults.map((hit) => (
                    <button
                      key={hit.threadId}
                      type="button"
                      onClick={() => {
                        setTemporaryChat(false);
                        onUpdateThreads(threads, hit.threadId);
                      }}
                      className="w-full text-left px-2 py-1.5 rounded-lg hover:bg-[#202024] block cursor-pointer"
                    >
                      <div className="text-xs font-medium text-zinc-100 truncate">{hit.title}</div>
                      <div className="text-[11px] text-zinc-500 truncate">{hit.snippet}</div>
                    </button>
                  ))
                )}
              </section>
            ) : (
              <>
                {/* Studio Bot section */}
                <section className="space-y-1">
                  <div className="text-[11px] font-medium text-zinc-500 px-2">Studio Bot</div>
                  <button
                    type="button"
                    onClick={openCreateBotModal}
                    className="w-full flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-[#202024] text-xs text-zinc-300 hover:text-zinc-100 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5 text-zinc-400" />
                    <span>Create a bot</span>
                  </button>
                  {bots.map((bot) => (
                    <div
                      key={bot.id}
                      className={`group flex items-center justify-between gap-1 px-2 py-1.5 rounded-lg text-xs ${
                        activeBotId === bot.id
                          ? 'bg-[#202024] text-zinc-50 border border-zinc-700'
                          : 'text-zinc-300 hover:bg-[#202024]/70'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => setActiveBotId((prev) => (prev === bot.id ? null : bot.id))}
                        className="flex items-center gap-2 flex-1 min-w-0 text-left cursor-pointer"
                        title={bot.description}
                      >
                        <Bot className="w-3.5 h-3.5 shrink-0 text-zinc-400" />
                        <span className="truncate">{bot.name}</span>
                      </button>
                      <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 shrink-0">
                        <button
                          type="button"
                          onClick={() => openEditBotModal(bot)}
                          title="Edit bot"
                          className="p-0.5 text-zinc-400 hover:text-zinc-100 cursor-pointer"
                        >
                          <Pencil className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteBot(bot.id)}
                          title="Delete bot"
                          className="p-0.5 text-zinc-400 hover:text-red-400 cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  ))}
                </section>

                {/* Projects section */}
                <section className="space-y-1">
                  <div className="flex items-center justify-between px-2">
                    <span className="text-[11px] font-medium text-zinc-500">Projects</span>
                    <button
                      type="button"
                      onClick={() => setCreatingProject(true)}
                      title="New project"
                      className="text-zinc-500 hover:text-zinc-200 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  {creatingProject && (
                    <div className="px-2 py-1 flex items-center gap-1">
                      <input
                        type="text"
                        autoFocus
                        value={newProjectName}
                        onChange={(e) => setNewProjectName(e.target.value)}
                        onBlur={handleCreateProject}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') handleCreateProject();
                          if (e.key === 'Escape') {
                            setCreatingProject(false);
                            setNewProjectName('');
                          }
                        }}
                        placeholder="Project name..."
                        className="flex-1 bg-[#0e0e10] border border-zinc-600 rounded px-2 py-1 text-xs text-zinc-100 focus:outline-none"
                      />
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => setActiveProjectId(null)}
                    className={`w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-xs cursor-pointer ${
                      activeProjectId === null
                        ? 'text-zinc-100 bg-[#202024]/60'
                        : 'text-zinc-400 hover:bg-[#202024] hover:text-zinc-100'
                    }`}
                  >
                    <FolderPlus className="w-3.5 h-3.5 text-zinc-400" />
                    <span className="truncate">All session chats</span>
                  </button>
                  {projects.map((prj) => (
                    <div
                      key={prj.id}
                      className={`group flex items-center justify-between gap-1 px-2 py-1.5 rounded-lg text-xs ${
                        activeProjectId === prj.id
                          ? 'bg-[#202024] text-zinc-100'
                          : 'text-zinc-400 hover:bg-[#202024]/70 hover:text-zinc-200'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => setActiveProjectId(prj.id)}
                        className="flex-1 text-left truncate cursor-pointer"
                      >
                        {prj.name}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteProject(prj.id)}
                        title="Delete project"
                        className="opacity-0 group-hover:opacity-100 p-0.5 text-zinc-500 hover:text-red-400 cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </section>

                {/* Chats section */}
                <section className="space-y-1">
                  <div className="text-[11px] font-medium text-zinc-500 px-2">Chats</div>
                  {visibleThreadsList.length === 0 ? (
                    <div className="text-xs text-zinc-500 px-2 py-1">No conversations yet</div>
                  ) : (
                    visibleThreadsList.map((thr) => (
                      <div
                        key={thr.id}
                        className={`group flex items-center justify-between gap-1 px-2 py-1.5 rounded-lg text-xs ${
                          !temporaryChat && activeThread?.id === thr.id
                            ? 'bg-[#202024] text-zinc-50 border border-zinc-700/80'
                            : 'hover:bg-[#202024]/70 text-zinc-300'
                        }`}
                      >
                        {renamingThreadId === thr.id ? (
                          <input
                            type="text"
                            autoFocus
                            value={renameDraft}
                            onChange={(e) => setRenameDraft(e.target.value)}
                            onBlur={() => handleCommitRename(thr.id)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') handleCommitRename(thr.id);
                              if (e.key === 'Escape') setRenamingThreadId(null);
                            }}
                            className="flex-1 bg-[#0e0e10] border border-zinc-600 rounded px-1.5 py-0.5 text-xs text-zinc-100 focus:outline-none"
                          />
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setTemporaryChat(false);
                                onUpdateThreads(threads, thr.id);
                              }}
                              className="flex-1 text-left truncate cursor-pointer py-0.5"
                            >
                              {thr.pinned ? '• ' : ''}
                              {thr.title}
                            </button>
                            <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 shrink-0">
                              <button
                                type="button"
                                onClick={() => handleTogglePin(thr.id)}
                                title={thr.pinned ? 'Unpin' : 'Pin'}
                                className="p-0.5 text-zinc-400 hover:text-zinc-100 cursor-pointer"
                              >
                                <Pin className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setRenamingThreadId(thr.id);
                                  setRenameDraft(thr.title);
                                }}
                                title="Rename"
                                className="p-0.5 text-zinc-400 hover:text-zinc-100 cursor-pointer"
                              >
                                <Pencil className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteThread(thr.id)}
                                title="Delete"
                                className="p-0.5 text-zinc-400 hover:text-red-400 cursor-pointer"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                    ))
                  )}
                </section>
              </>
            )}
          </div>

          {/* Right edge draggable resize handle */}
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize AI sidebar"
            title="Drag left to resize or hide sidebar"
            onMouseDown={(e) => {
              e.preventDefault();
              isResizingRef.current = true;
              document.body.style.cursor = 'col-resize';
              document.body.style.userSelect = 'none';
            }}
            className="absolute top-0 right-0 w-1.5 h-full cursor-col-resize hover:bg-zinc-500/40 transition-colors"
          />
        </aside>
      )}

      {/* Main Chat Area */}
      <div className="flex-1 min-w-0 min-h-0 flex flex-col bg-[#0e0e10]">
        {/* Clean Minimal Top Bar */}
        <div className="h-11 px-4 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            {!sidebarOpen && (
              <button
                type="button"
                onClick={() => setSidebarOpen(true)}
                title="Show sidebar"
                aria-label="Open AI sidebar"
                className="p-1.5 rounded-md border border-zinc-800 bg-[#141417] hover:border-zinc-600 text-zinc-300 cursor-pointer"
              >
                <PanelLeft className="w-4 h-4" />
              </button>
            )}
            <span className="text-xs font-semibold text-zinc-200 truncate">
              {temporaryChat ? 'Temporary Chat' : activeThread?.title || 'AI Workspace'}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0 relative">
            {speakingActive && (
              <button
                type="button"
                onClick={() => {
                  void speechQueueRef.current.stop();
                  setSpeakingActive(false);
                }}
                aria-label="Stop Speaking"
                title="Stop active voice playback immediately"
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-red-950/70 border border-red-700 text-red-200 hover:bg-red-900/70 cursor-pointer"
              >
                <Square className="w-3 h-3" />
                <span>Stop Speaking</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                if (activeBot) openEditBotModal(activeBot);
                else openCreateBotModal();
              }}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium cursor-pointer border ${
                activeBot
                  ? 'bg-[#202024] border-zinc-600 text-zinc-100'
                  : 'bg-transparent border-transparent text-zinc-400 hover:text-zinc-100 hover:bg-[#141417]'
              }`}
              title="Create or edit a session-integrated Bot"
            >
              <Bot className="w-3.5 h-3.5" />
              <span>{activeBot ? activeBot.name : 'Bot'}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setTemporaryChat((v) => {
                  const next = !v;
                  if (next) setTempMessages([]);
                  return next;
                });
              }}
              aria-label="Temporary Chat"
              aria-pressed={temporaryChat}
              title="Private / Temporary Chat (RAM only — never written to AI Data\\, Recents, Search, or Library)"
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border cursor-pointer ${
                temporaryChat
                  ? 'bg-zinc-800 border-zinc-300 text-zinc-50'
                  : 'bg-transparent border-transparent text-zinc-400 hover:text-zinc-100 hover:bg-[#141417]'
              }`}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeDasharray="3 2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
              </svg>
              <span>Private</span>
            </button>

            <button
              type="button"
              onClick={() => setSettingsMenuOpen((v) => !v)}
              title="Settings — Voice & AI Models"
              aria-label="Settings"
              className="p-1.5 rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-[#141417] cursor-pointer"
            >
              <Settings2 className="w-4 h-4" />
            </button>

            {settingsMenuOpen && (
              <div className="absolute right-0 top-full mt-1.5 w-52 bg-[#18181c] border border-zinc-700 rounded-xl shadow-2xl p-1.5 z-50 space-y-0.5">
                <button
                  type="button"
                  onClick={() => {
                    setSettingsMenuOpen(false);
                    setSettingsSectionTab('voice');
                    setModelsModalOpen(true);
                  }}
                  className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg hover:bg-zinc-800 text-xs text-zinc-100 text-left cursor-pointer"
                >
                  <AudioWaveform className="w-3.5 h-3.5 text-zinc-300" />
                  <div>
                    <div className="font-semibold">Voice</div>
                    <div className="text-[10px] text-zinc-400">Speed, Personality, Create Voice</div>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSettingsMenuOpen(false);
                    setSettingsSectionTab('models');
                    setModelsModalOpen(true);
                  }}
                  className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg hover:bg-zinc-800 text-xs text-zinc-100 text-left cursor-pointer"
                >
                  <Sliders className="w-3.5 h-3.5 text-zinc-300" />
                  <div>
                    <div className="font-semibold">AI Models</div>
                    <div className="text-[10px] text-zinc-400">Per-task model routing</div>
                  </div>
                </button>
              </div>
            )}
          </div>
        </div>

        {temporaryChat && (
          <div className="bg-[#18181b] border-y border-zinc-700 px-4 py-1.5 text-xs text-zinc-200 text-center shrink-0">
            Temporary Chat — Messages exist strictly in RAM and will NOT be saved to this session&apos;s AI Data\, Recents, Search, or Library.
          </div>
        )}

        {/* Grok-style centered empty state OR scrollable chat transcript */}
        {isCenteredEmpty ? (
          <div className="flex-1 min-h-0 overflow-y-auto flex flex-col items-center px-6 pt-8 pb-16">
            <h2 className="mt-auto text-2xl font-semibold text-zinc-100 tracking-tight mb-6 text-center">
              {temporaryChat ? 'Private chat' : activeBot ? activeBot.name : "What's on the agenda today?"}
            </h2>

            {renderComposer(true)}

            {/* 3 stacked quick-action rows underneath centered composer */}
            <div className="w-full max-w-[680px] mt-5 mb-auto space-y-1 pl-2">
              <button
                type="button"
                onClick={() => {
                  setInputText('/imagine ');
                  composerRef.current?.focus();
                }}
                className="w-full flex items-center gap-3 px-3 py-2 rounded-lg hover:bg-[#141417] text-xs text-zinc-300 hover:text-zinc-100 text-left cursor-pointer"
              >
                <ImageIcon className="w-4 h-4 text-zinc-400" />
                <span>Create an image</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setInputText('Add a Lead Vocal track in Studio DAW with EQ3 7-Band and Dyn3 Compressor/Limiter inserted.');
                  composerRef.current?.focus();
                }}
                className="w-full flex items-center gap-3 px-3 py-2 rounded-lg hover:bg-[#141417] text-xs text-zinc-300 hover:text-zinc-100 text-left cursor-pointer"
              >
                <Sliders className="w-4 h-4 text-zinc-400" />
                <span>Edit Studio DAW</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setInputText('Write or polish lyrics on Sheet 1 matching our current BPM, key, and vibe.');
                  composerRef.current?.focus();
                }}
                className="w-full flex items-center gap-3 px-3 py-2 rounded-lg hover:bg-[#141417] text-xs text-zinc-300 hover:text-zinc-100 text-left cursor-pointer"
              >
                <Pencil className="w-4 h-4 text-zinc-400" />
                <span>Write or edit</span>
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="flex-1 min-h-0 overflow-y-auto px-6 py-5">
              <div className="max-w-3xl mx-auto space-y-4">
                {visibleMessages.map((msg) => (
                  <div
                    key={msg.id}
                    className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
                  >
                    <div
                      className={`max-w-[82%] rounded-2xl px-4 py-2.5 border text-xs leading-relaxed space-y-2 ${
                        msg.role === 'user'
                          ? 'bg-[#202024] border-zinc-700 text-zinc-50'
                          : 'bg-[#141417] border-zinc-800 text-zinc-100'
                      }`}
                    >
                      {msg.botName && msg.role === 'assistant' && (
                        <div className="inline-flex items-center gap-1 text-[10px] font-semibold text-zinc-400">
                          <Bot className="w-3 h-3" />
                          <span>{msg.botName}</span>
                        </div>
                      )}
                      {msg.mentions && msg.mentions.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {msg.mentions.map((mn) => (
                            <span key={mn.key} className="px-1.5 py-0.5 rounded bg-zinc-800 text-[11px] text-zinc-200">
                              @{mn.label}
                            </span>
                          ))}
                        </div>
                      )}
                      {msg.attachments && msg.attachments.length > 0 && (
                        <div className="flex flex-wrap gap-2">
                          {msg.attachments.map((att) =>
                            att.isImage && att.url ? (
                              <img
                                key={att.id}
                                src={att.url}
                                alt={att.name}
                                className="w-40 h-40 object-cover rounded-lg border border-zinc-700"
                              />
                            ) : (
                              <span key={att.id} className="px-2 py-0.5 rounded bg-zinc-800 text-[11px] text-zinc-300">
                                {att.name}
                              </span>
                            )
                          )}
                        </div>
                      )}
                      <div className="whitespace-pre-wrap break-words">{msg.content}</div>
                      {msg.executedActions && msg.executedActions.length > 0 && (
                        <div className="pt-1.5 border-t border-zinc-800 flex flex-wrap gap-1.5">
                          {msg.executedActions.map((act, idx) => (
                            <span
                              key={`${act.type}-${idx}`}
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-medium ${
                                act.ok
                                  ? 'bg-emerald-950/60 border border-emerald-800 text-emerald-300'
                                  : 'bg-red-950/60 border border-red-800 text-red-300'
                              }`}
                            >
                              {act.ok ? '✓' : '✕'} {act.summary}
                            </span>
                          ))}
                        </div>
                      )}
                      <div className="flex items-center justify-between gap-2 pt-0.5">
                        {msg.model ? (
                          <span className="text-[10px] font-mono text-zinc-500">{msg.model}</span>
                        ) : (
                          <span />
                        )}
                        {msg.role === 'assistant' && msg.content && (
                          <button
                            type="button"
                            onClick={() => {
                              if (speakingActive) {
                                void speechQueueRef.current.stop();
                                setSpeakingActive(false);
                              } else {
                                void speakReplyOut(msg.content);
                              }
                            }}
                            title={speakingActive ? 'Stop Speaking' : 'Read reply aloud'}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-zinc-800/80 hover:bg-zinc-700 text-[10px] text-zinc-300 cursor-pointer"
                          >
                            {speakingActive ? (
                              <>
                                <Square className="w-2.5 h-2.5" />
                                <span>Stop</span>
                              </>
                            ) : (
                              <>
                                <Volume2 className="w-2.5 h-2.5" />
                                <span>Speak</span>
                              </>
                            )}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
                {sending && (
                  <div className="flex justify-start">
                    <div className="px-4 py-2 rounded-2xl bg-[#141417] border border-zinc-800 text-xs text-zinc-400">
                      Thinking...
                    </div>
                  </div>
                )}
                <div ref={messagesEndRef} />
              </div>
            </div>
            {renderComposer(false)}
          </>
        )}
      </div>

      {/* Live Hands-Free Voice Conversation Overlay */}
      {voiceOpen && (
        <div className="absolute inset-0 z-50 bg-[#0e0e10]/95 flex items-center justify-center p-6">
          <div className="w-full max-w-md bg-[#141417] border border-zinc-700 rounded-2xl p-6 flex flex-col items-center gap-4">
            <canvas ref={voiceCanvasRef} width={320} height={110} className="w-full" />
            <div className="text-xs font-medium text-zinc-200 text-center">{voiceStatus}</div>
            <div className="w-full flex gap-2">
              <input
                type="text"
                value={voiceTurnDraft}
                onChange={(e) => setVoiceTurnDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && voiceTurnDraft.trim()) {
                    const t = voiceTurnDraft;
                    setVoiceTurnDraft('');
                    void handleVoiceTurn(t);
                  }
                }}
                placeholder="Or type a voice turn..."
                className="flex-1 bg-[#0e0e10] border border-zinc-700 rounded px-2.5 py-1.5 text-xs text-zinc-100 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => {
                  if (voiceTurnDraft.trim()) {
                    const t = voiceTurnDraft;
                    setVoiceTurnDraft('');
                    void handleVoiceTurn(t);
                  }
                }}
                className="px-3 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-xs font-semibold text-zinc-100 cursor-pointer"
              >
                Speak
              </button>
            </div>
            <button
              type="button"
              onClick={handleStopVoice}
              className="inline-flex items-center gap-2 px-5 py-2 rounded-full bg-[#e4e4e7] text-[#09090b] text-xs font-bold cursor-pointer"
            >
              <Square className="w-3.5 h-3.5" />
              <span>Stop Voice</span>
            </button>
          </div>
        </div>
      )}

      {/* Session Library Gallery Modal */}
      {libraryModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-6">
          <div className="w-full max-w-3xl bg-[#141417] border border-zinc-700 rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-zinc-800 flex items-center justify-between">
              <h2 className="text-sm font-bold text-zinc-100">Session Library</h2>
              <button
                type="button"
                onClick={() => setLibraryModalOpen(false)}
                className="p-1 text-zinc-400 hover:text-zinc-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 max-h-[65vh] overflow-y-auto">
              {libraryItems.length === 0 ? (
                <div className="text-xs text-zinc-500 text-center py-10">
                  No images or attachments in this session yet.
                </div>
              ) : (
                <div className="grid grid-cols-3 gap-3">
                  {libraryItems.map((item) => {
                    const thumbUrl = hydratedUrls[item.id] || item.url;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => void openLibraryItemPreview(item)}
                        className="bg-[#0e0e10] border border-zinc-800 hover:border-zinc-600 rounded-lg overflow-hidden text-left cursor-pointer"
                      >
                        {item.isImage && thumbUrl ? (
                          <img src={thumbUrl} alt={item.filename} className="w-full h-32 object-cover" />
                        ) : (
                          <div className="w-full h-32 flex items-center justify-center bg-[#202024] text-zinc-400">
                            <ImageIcon className="w-6 h-6" />
                          </div>
                        )}
                        <div className="px-2 py-1.5 text-[11px] text-zinc-300 truncate">{item.filename}</div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Library Image Preview Modal */}
      {previewLibItem && (
        <div className="fixed inset-0 z-[60] bg-black/80 flex items-center justify-center p-6">
          <div className="w-full max-w-lg bg-[#141417] border border-zinc-700 rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-zinc-800 flex items-center justify-between">
              <span className="text-sm font-semibold text-zinc-100 truncate">{previewLibItem.filename}</span>
              <button
                type="button"
                onClick={() => setPreviewLibItem(null)}
                className="p-1 text-zinc-400 hover:text-zinc-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-4">
              {previewLibItem.isImage && previewBlobUrl ? (
                <img
                  src={previewBlobUrl}
                  alt={previewLibItem.filename}
                  className="w-full max-h-80 object-contain bg-[#09090b] rounded"
                />
              ) : (
                <div className="p-6 text-center text-xs text-zinc-400 bg-[#0e0e10] rounded">
                  {previewLibItem.relativePath}
                </div>
              )}
              <div className="flex items-center justify-end gap-2">
                {previewBlobUrl && (
                  <a
                    href={previewBlobUrl}
                    download={previewLibItem.filename}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-xs font-semibold text-zinc-100"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Download</span>
                  </a>
                )}
                {previewLibItem.isImage && (
                  <button
                    type="button"
                    onClick={() => {
                      void onUseLibraryImageAsReference(previewLibItem, previewBlobObj);
                      setPreviewLibItem(null);
                    }}
                    className="px-3.5 py-1.5 rounded bg-zinc-100 hover:bg-zinc-200 text-xs font-bold text-zinc-950 cursor-pointer"
                  >
                    Use as Image Reference
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Create / Edit Studio Bot Modal */}
      {botModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-6">
          <div className="w-full max-w-lg bg-[#141417] border border-zinc-700 rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-zinc-800 flex items-center justify-between">
              <h2 className="text-sm font-bold text-zinc-100">
                {editingBotId ? 'Edit Studio Bot' : 'Create a Studio Bot'}
              </h2>
              <button
                type="button"
                onClick={() => setBotModalOpen(false)}
                className="p-1 text-zinc-400 hover:text-zinc-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3 text-xs">
              <div className="space-y-1">
                <label className="text-zinc-300 font-semibold">Bot Name</label>
                <input
                  type="text"
                  value={botNameDraft}
                  onChange={(e) => setBotNameDraft(e.target.value)}
                  placeholder="e.g., Vocal Producer, Mix Engineer, Hook Writer"
                  className="w-full bg-[#0e0e10] border border-zinc-700 rounded px-2.5 py-1.5 text-zinc-100 focus:outline-none"
                />
              </div>
              <div className="space-y-1">
                <label className="text-zinc-300 font-semibold">Role / Short Description</label>
                <input
                  type="text"
                  value={botDescDraft}
                  onChange={(e) => setBotDescDraft(e.target.value)}
                  placeholder="Session co-producer & DAW engineer"
                  className="w-full bg-[#0e0e10] border border-zinc-700 rounded px-2.5 py-1.5 text-zinc-100 focus:outline-none"
                />
              </div>
              <div className="space-y-1">
                <label className="text-zinc-300 font-semibold">Instructions</label>
                <textarea
                  rows={4}
                  value={botInstrDraft}
                  onChange={(e) => setBotInstrDraft(e.target.value)}
                  className="w-full bg-[#0e0e10] border border-zinc-700 rounded px-2.5 py-1.5 text-zinc-100 focus:outline-none leading-relaxed"
                />
              </div>
              <div className="space-y-1.5">
                <div className="text-zinc-300 font-semibold">Integrated Session Capabilities</div>
                <div className="grid grid-cols-2 gap-2">
                  {(
                    [
                      ['editLyrics', 'Edit Lyrics Sheets'],
                      ['editSongSetup', 'Update Song Setup & BPM/Key'],
                      ['editDaw', 'Edit Studio DAW & Plugins'],
                      ['generateImages', 'Generate & Edit Images'],
                      ['analyzeMedia', 'Listen to Audio & See Images'],
                    ] as const
                  ).map(([key, label]) => (
                    <label key={key} className="flex items-center gap-2 text-zinc-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={botCapsDraft[key]}
                        onChange={(e) =>
                          setBotCapsDraft((prev) => ({ ...prev, [key]: e.target.checked }))
                        }
                      />
                      <span>{label}</span>
                    </label>
                  ))}
                </div>
              </div>
              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setBotModalOpen(false)}
                  className="px-3 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!botNameDraft.trim()}
                  onClick={handleSaveBot}
                  className="px-3.5 py-1.5 rounded bg-zinc-100 hover:bg-white text-zinc-950 font-bold cursor-pointer disabled:opacity-50"
                >
                  {editingBotId ? 'Save Bot' : 'Create Bot'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Settings -> Voice (Behavior) & AI Models */}
      {modelsModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-6">
          <div className="w-full max-w-2xl bg-[#141417] border border-zinc-700 rounded-xl overflow-hidden flex flex-col max-h-[85vh]">
            <div className="px-4 py-3 border-b border-zinc-800 flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-3">
                <h2 className="text-sm font-bold text-zinc-100">Settings</h2>
                <div className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-[#0e0e10] border border-zinc-800">
                  <button
                    type="button"
                    onClick={() => setSettingsSectionTab('voice')}
                    className={`px-3 py-1 rounded-md text-xs font-semibold cursor-pointer ${
                      settingsSectionTab === 'voice'
                        ? 'bg-[#202024] text-zinc-100'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    Voice
                  </button>
                  <button
                    type="button"
                    onClick={() => setSettingsSectionTab('models')}
                    className={`px-3 py-1 rounded-md text-xs font-semibold cursor-pointer ${
                      settingsSectionTab === 'models'
                        ? 'bg-[#202024] text-zinc-100'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    AI Models
                  </button>
                </div>
              </div>
              <div className="flex items-center gap-2">
                {settingsSectionTab === 'models' && (
                  <button
                    type="button"
                    onClick={() => onUpdateModelSettings({ ...DEFAULT_AI_SESSION_MODEL_SETTINGS })}
                    className="px-2.5 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-[11px] font-semibold text-zinc-200 cursor-pointer"
                  >Reset to Default</button>
                )}
                <button
                  type="button"
                  onClick={() => setModelsModalOpen(false)}
                  className="p-1 text-zinc-400 hover:text-zinc-100 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="p-4 space-y-2.5 overflow-y-auto min-h-0">
              {settingsSectionTab === 'voice' ? (
                <AiVoiceBehaviorSection
                  voiceState={voiceState}
                  settings={voiceSettings}
                  speakingActive={speakingActive}
                  speechQueue={speechQueueRef.current}
                  onUpdateSettings={updateVoiceSettings}
                  onRefreshVoiceState={refreshVoiceState}
                  onSpeakingChange={setSpeakingActive}
                />
              ) : (
                <>
                  <p className="text-[11px] text-zinc-400 pb-1">
                    Every setting defaults to Auto (optimal per task). Manual changes stay locked to this session only.
                  </p>
                  {MODEL_SLOT_DEFS.map((slot) => {
                    const currentVal = effectiveSettings[slot.id] || 'auto';
                    const autoResolved =
                      slot.id === 'stt'
                        ? 'Browser SpeechRecognition / Gemini Audio'
                        : slot.id === 'tts'
                        ? 'Chatterbox Nano / Kokoro 82M (or Browser SpeechSynthesis in Cloud)'
                        : slot.reserved
                        ? 'Reserved Future Slot'
                        : resolveOptimalAiModelForTask(slot.task, { ...effectiveSettings, [slot.id]: 'auto' });
                    return (
                      <div key={slot.id} className="p-3 rounded-lg bg-[#0e0e10] border border-zinc-800 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-zinc-100">{slot.label}</span>
                          <span
                            className={`text-[10px] px-2 py-0.5 rounded font-mono ${
                              slot.reserved
                                ? 'bg-zinc-900 text-zinc-500'
                                : currentVal === 'auto'
                                ? 'bg-emerald-950/60 text-emerald-300'
                                : 'bg-zinc-800 text-zinc-200'
                            }`}
                          >
                            {slot.reserved
                              ? 'Reserved'
                              : currentVal === 'auto'
                              ? `Auto → ${autoResolved}`
                              : `Manual: ${currentVal}`}
                          </span>
                        </div>
                        <div className="text-[11px] text-zinc-400">{slot.note}</div>
                        {slot.options.length > 1 && (
                          <select
                            value={currentVal}
                            onChange={(e) => {
                              onUpdateModelSettings({
                                ...effectiveSettings,
                                [slot.id]: e.target.value,
                              });
                            }}
                            className="w-full mt-1 bg-[#141417] border border-zinc-700 rounded px-2.5 py-1 text-xs text-zinc-100"
                          >
                            {slot.options.map((opt) => (
                              <option key={opt} value={opt}>
                                {opt === 'auto' ? `Auto (Best for Task → ${autoResolved})` : opt}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>
                    );
                  })}
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </main>
  );
};
