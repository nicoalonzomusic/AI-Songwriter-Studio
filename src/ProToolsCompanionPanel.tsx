import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Activity,
  AudioWaveform,
  Bot,
  ChevronDown,
  ChevronUp,
  Mic,
  Minus,
  Plus,
  Settings2,
  Square,
  ThumbsDown,
  ThumbsUp,
  X,
} from 'lucide-react';
import {
  AiBotDefinition,
  AiChatMessage,
  AiChatThread,
  AiMentionRef,
  AiSessionModelSettings,
  AiSessionSnapshotInput,
  AiVoiceBehaviorSettings,
  AiVoiceSystemState,
  DEFAULT_PROTOOLS_COMPANION_STATE,
  ProToolsCompanionState,
  ProToolsLiveDspSnapshot,
  buildAiMentionCandidates,
  resolveInlineAtMentions,
} from './aiWorkspaceTypes';
import { createVoiceSpeechQueueController } from './voiceAudioUtils';
import { AiVoiceBehaviorSection } from './AiVoiceSettingsModal';
import { sanitizeVisibleAssistantReply } from './paralinguisticCues';
import {
  CompanionAvatarCircle,
  CompanionAvatarModal,
  useCompanionAvatars,
} from './CompanionAvatarModal';

type ResizeEdge = 'n' | 's' | 'e' | 'w' | 'nw' | 'ne' | 'sw' | 'se';

const PRO_TOOLS_ICON_SRC = '/assets/magic_wand_icon.svg';
const COMPANION_HEADER_ORDER_KEY = 'songwriter_companion_header_order';

export type CompanionHeaderOrderId = 'protools' | 'ai';

export interface ProToolsCompanionPanelProps {
  sessionId: string;
  sessionName: string;
  companionState: ProToolsCompanionState;
  onUpdateCompanionState: (next: ProToolsCompanionState) => void;
  threads: AiChatThread[];
  activeThreadId: string | null;
  onUpdateThreads: (nextThreads: AiChatThread[], nextActiveId: string | null) => void;
  bots: AiBotDefinition[];
  onUpdateBots: (nextBots: AiBotDefinition[]) => void;
  voiceSettings: AiVoiceBehaviorSettings;
  voiceState: AiVoiceSystemState | null;
  onUpdateVoiceSettings: (patch: Partial<AiVoiceBehaviorSettings>) => Promise<void> | void;
  onRefreshVoiceState: () => Promise<void> | void;
  modelSettings: AiSessionModelSettings;
  sessionSnapshot?: AiSessionSnapshotInput;
  sessionSnapshotText: string;
  onNavigateTab?: (tab: 'preview' | 'studio' | 'ai') => void;
  /** True ONLY when the user is currently in the Lyrics section inside AI Songwriter Studio */
  isInLyricsView?: boolean;
  availablePlugins?: Array<{ name: string; category?: string }>;
}

const MIN_WIDTH = 340;
const MIN_HEIGHT = 420;

const SIMULATED_BAND_KEYS: Array<{ key: keyof ProToolsLiveDspSnapshot['bands']; label: string }> = [
  { key: 'sub', label: 'Sub' },
  { key: 'bass', label: 'Bass' },
  { key: 'lowMid', label: 'Low-Mid' },
  { key: 'mid', label: 'Mid' },
  { key: 'presence', label: 'Pres' },
  { key: 'brilliance', label: 'Brill' },
  { key: 'air', label: 'Air' },
];

function buildSimulatedDspSnapshot(source: string, tick: number): ProToolsLiveDspSnapshot {
  const jitter = (amp: number, phase: number) => Math.sin(tick * 0.8 + phase) * amp;
  const intLufs = Number((-13.4 + jitter(0.6, 0.2)).toFixed(1));
  const shortLufs = Number((-11.8 + jitter(1.4, 1.1)).toFixed(1));
  const truePeak = Number((-1.2 + jitter(0.4, 2.3)).toFixed(1));
  const crest = Number((8.6 + jitter(0.9, 0.7)).toFixed(1));
  const width = Number((0.68 + jitter(0.08, 1.7)).toFixed(2));
  const corr = Number((0.81 + jitter(0.06, 2.8)).toFixed(2));
  return {
    timestamp: new Date().toISOString(),
    source,
    sampleRate: 48000,
    frames: 72000,
    integratedLufs: intLufs,
    shortTermLufs: shortLufs,
    truePeakDbtp: truePeak,
    rmsDbfs: Number((truePeak - crest).toFixed(1)),
    crestFactorDb: crest,
    dynamicRangeDb: crest,
    stereoWidth: width,
    phaseCorrelation: corr,
    bands: {
      sub: { db: Number((-21.5 + jitter(1.8, 0.1)).toFixed(1)), pct: Math.round(14 + jitter(2, 0.1)) },
      bass: { db: Number((-16.2 + jitter(1.5, 0.9)).toFixed(1)), pct: Math.round(22 + jitter(2, 0.9)) },
      lowMid: { db: Number((-18.9 + jitter(1.2, 1.5)).toFixed(1)), pct: Math.round(16 + jitter(2, 1.5)) },
      mid: { db: Number((-15.8 + jitter(1.4, 2.1)).toFixed(1)), pct: Math.round(21 + jitter(2, 2.1)) },
      presence: { db: Number((-19.4 + jitter(1.1, 2.6)).toFixed(1)), pct: Math.round(12 + jitter(1.5, 2.6)) },
      brilliance: { db: Number((-22.8 + jitter(1.0, 3.0)).toFixed(1)), pct: Math.round(9 + jitter(1, 3.0)) },
      air: { db: Number((-26.1 + jitter(1.2, 3.5)).toFixed(1)), pct: Math.round(6 + jitter(1, 3.5)) },
    },
    warnings: truePeak > -1.0 ? ['True Peak hot (> -1.0 dBTP)'] : [],
  };
}

export const ProToolsCompanionPanel: React.FC<ProToolsCompanionPanelProps> = ({
  sessionId,
  sessionName,
  companionState,
  onUpdateCompanionState,
  threads,
  activeThreadId,
  onUpdateThreads,
  bots,
  onUpdateBots,
  voiceSettings,
  voiceState,
  onUpdateVoiceSettings,
  onRefreshVoiceState,
  modelSettings,
  sessionSnapshot,
  sessionSnapshotText,
  onNavigateTab,
  isInLyricsView = false,
  availablePlugins = [],
}) => {
  const effectiveState = companionState || DEFAULT_PROTOOLS_COMPANION_STATE;
  const stateRef = useRef<ProToolsCompanionState>(effectiveState);
  stateRef.current = effectiveState;

  // Persistent User & AI profile pictures synced live with AI Workspace across sessions & windows
  const { avatars, updateAvatar } = useCompanionAvatars();
  const [avatarModalRole, setAvatarModalRole] = useState<'user' | 'ai' | null>(null);

  // Parity action controls: Temporary Chat, Bot, Settings
  const [temporaryChat, setTemporaryChat] = useState(false);
  const [tempMessages, setTempMessages] = useState<AiChatMessage[]>([]);
  const [activeBotId, setActiveBotId] = useState<string | null>(null);
  const [botPopoverOpen, setBotPopoverOpen] = useState(false);
  const [botNameDraft, setBotNameDraft] = useState('');
  const [botInstrDraft, setBotInstrDraft] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<'voice' | 'protools'>('voice');

  // Composer & Voice state
  const [inputText, setInputText] = useState('');
  const [sending, setSending] = useState(false);
  const [dictating, setDictating] = useState(false);
  const [voiceActive, setVoiceActive] = useState(false);
  const [speakingActive, setSpeakingActive] = useState(false);
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [mentionMenuOpen, setMentionMenuOpen] = useState(false);
  const [mentionFilter, setMentionFilter] = useState('');
  const [selectedMentions, setSelectedMentions] = useState<AiMentionRef[]>([]);
  const [dspExpanded, setDspExpanded] = useState(false);
  const [dspTick, setDspTick] = useState(0);
  const [aaxPluginCount, setAaxPluginCount] = useState<number>(42);
  const [ptTrackCount, setPtTrackCount] = useState<number>(14);
  const [ptStatusNote, setPtStatusNote] = useState<string>('');
  const [ptSessionInfoText, setPtSessionInfoText] = useState<string>('');
  const [feedbackMap, setFeedbackMap] = useState<Record<string, 'up' | 'down'>>({});
  const [isDraggingWand, setIsDraggingWand] = useState(false);

  // Independent companion header order (ONLY Magic Hat icon + AI — NEVER touches main app header!)
  const [companionHeaderOrder, setCompanionHeaderOrder] = useState<CompanionHeaderOrderId[]>(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem(COMPANION_HEADER_ORDER_KEY) || 'null');
      if (Array.isArray(saved)) {
        const valid = saved.filter((x): x is CompanionHeaderOrderId => x === 'protools' || x === 'ai');
        const unique = Array.from(new Set<CompanionHeaderOrderId>([...valid, 'protools', 'ai']));
        if (unique.length === 2) return unique;
      }
    } catch {}
    return ['protools', 'ai'];
  });
  const [draggingHeaderId, setDraggingHeaderId] = useState<CompanionHeaderOrderId | null>(null);
  const headerDragRef = useRef<{ id: CompanionHeaderOrderId | null; startX: number; moved: boolean }>({
    id: null,
    startX: 0,
    moved: false,
  });
  const headerBtnRefs = useRef<Partial<Record<CompanionHeaderOrderId, HTMLButtonElement | null>>>({});
  const headerSuppressClickRef = useRef<CompanionHeaderOrderId | null>(null);
  const companionHeaderOrderRef = useRef<CompanionHeaderOrderId[]>(companionHeaderOrder);
  companionHeaderOrderRef.current = companionHeaderOrder;

  useEffect(() => {
    if (!draggingHeaderId) return;
    const onMove = (ev: PointerEvent) => {
      const st = headerDragRef.current;
      if (!st.id) return;
      if (!st.moved && Math.abs(ev.clientX - st.startX) >= 5) {
        st.moved = true;
      }
      if (!st.moved) return;
      const prev = companionHeaderOrderRef.current;
      const curIdx = prev.indexOf(st.id);
      if (curIdx < 0) return;
      let targetIdx = curIdx;
      for (let i = 0; i < prev.length; i++) {
        const otherId = prev[i];
        if (otherId === st.id) continue;
        const el = headerBtnRefs.current[otherId];
        if (!el) continue;
        const r = el.getBoundingClientRect();
        if (r.width <= 0) continue;
        const mid = r.left + r.width / 2;
        if (i < curIdx && ev.clientX < mid) {
          targetIdx = i;
          break;
        }
        if (i > curIdx && ev.clientX > mid) {
          targetIdx = i;
        }
      }
      if (targetIdx === curIdx) return;
      const next = [...prev];
      next.splice(curIdx, 1);
      next.splice(targetIdx, 0, st.id);
      companionHeaderOrderRef.current = next;
      setCompanionHeaderOrder(next);
      try {
        window.localStorage.setItem(COMPANION_HEADER_ORDER_KEY, JSON.stringify(next));
      } catch {}
    };
    const onUp = () => {
      const st = headerDragRef.current;
      if (st.id && st.moved) {
        headerSuppressClickRef.current = st.id;
        window.setTimeout(() => {
          if (headerSuppressClickRef.current === st.id) headerSuppressClickRef.current = null;
        }, 120);
      }
      headerDragRef.current = { id: null, startX: 0, moved: false };
      setDraggingHeaderId(null);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [draggingHeaderId]);

  const speechCtrlRef = useRef<ReturnType<typeof createVoiceSpeechQueueController> | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const sessionInfoFileRef = useRef<HTMLInputElement | null>(null);

  // Drag / Resize refs
  const resizeDragRef = useRef<{
    edge: ResizeEdge | 'move';
    startX: number;
    startY: number;
    orig: ProToolsCompanionState['geometry'];
  } | null>(null);

  const wandDragRef = useRef<{
    dragging: boolean;
    moved: boolean;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    suppressClick: boolean;
  }>({
    dragging: false,
    moved: false,
    startX: 0,
    startY: 0,
    origX: 0,
    origY: 0,
    suppressClick: false,
  });

  if (!speechCtrlRef.current) {
    speechCtrlRef.current = createVoiceSpeechQueueController();
  }

  // Clear temporary chat messages when switching sessions
  useEffect(() => {
    setTemporaryChat(false);
    setTempMessages([]);
  }, [sessionId]);

  // Fetch initial Pro Tools status & AAX plugin count
  useEffect(() => {
    if (!effectiveState.panelOpen) return;
    let cancelled = false;
    fetch(`/api/protools/status?sessionId=${encodeURIComponent(sessionId)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled || !data) return;
        if (typeof data.aaxPluginCount === 'number') setAaxPluginCount(data.aaxPluginCount);
        if (typeof data.sessionInfo?.trackCount === 'number') setPtTrackCount(data.sessionInfo.trackCount);
        if (typeof data.cloudPreviewNote === 'string') setPtStatusNote(data.cloudPreviewNote);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [effectiveState.panelOpen, sessionId]);

  // Live simulated DSP ticker (1.5s interval) while panel is open
  useEffect(() => {
    if (!effectiveState.panelOpen || effectiveState.minimized) return;
    const id = window.setInterval(() => setDspTick((t) => t + 1), 1500);
    return () => window.clearInterval(id);
  }, [effectiveState.panelOpen, effectiveState.minimized]);

  const liveDsp = useMemo(
    () => buildSimulatedDspSnapshot(effectiveState.loopbackSource || 'wasapi_loopback', dspTick),
    [effectiveState.loopbackSource, dspTick]
  );

  const activeThread = useMemo(
    () => threads.find((t) => t.id === activeThreadId) || threads[0] || null,
    [threads, activeThreadId]
  );

  // Start with a clean chat stream when no messages exist yet.
  const visibleMessages: AiChatMessage[] = useMemo(() => {
    if (temporaryChat) return tempMessages;
    if (activeThread && activeThread.messages.length > 0) return activeThread.messages;
    return [];
  }, [temporaryChat, tempMessages, activeThread]);

  const activeBot = useMemo(
    () => bots.find((b) => b.id === activeBotId) || null,
    [bots, activeBotId]
  );

  const buildProToolsContextText = useCallback(() => {
    const b = liveDsp.bands;
    const base =
      `PRO TOOLS 2021 SESSION: ${sessionName || 'Active Session'} (${ptTrackCount} tracks, ${aaxPluginCount} AAX plugins installed)\n` +
      `LIVE LOOPBACK DSP (${liveDsp.source}): Integrated=${liveDsp.integratedLufs} LUFS | Short-Term=${liveDsp.shortTermLufs} LUFS | TruePeak=${liveDsp.truePeakDbtp} dBTP | Crest=${liveDsp.crestFactorDb} dB | Width=${liveDsp.stereoWidth} | PhaseCorr=${liveDsp.phaseCorrelation}\n` +
      `7-BAND SPECTRUM: sub:${b.sub.pct}% bass:${b.bass.pct}% lowMid:${b.lowMid.pct}% mid:${b.mid.pct}% presence:${b.presence.pct}% brilliance:${b.brilliance.pct}% air:${b.air.pct}%`;
    return ptSessionInfoText ? `${base}\nSESSION INFO:\n${ptSessionInfoText.slice(0, 1500)}` : base;
  }, [liveDsp, sessionName, ptTrackCount, aaxPluginCount, ptSessionInfoText]);

  // Unified @mention candidates covering Pro Tools 2021, Studio DAW, Image 1/2/3, Audio References, Lyrics, BPM & Key
  const mentionCandidates = useMemo<AiMentionRef[]>(() => {
    const base = sessionSnapshot ? buildAiMentionCandidates(sessionSnapshot) : [];
    const ptRefs: AiMentionRef[] = [
      {
        key: 'protools_2021_session',
        type: 'DAW Track',
        label: `Pro Tools 2021 (${sessionName || 'Untitled'})`,
        contextText: buildProToolsContextText(),
      },
      {
        key: 'protools_live_dsp',
        type: 'DAW Track',
        label: 'Live DSP',
        contextText: `Pro Tools Live Loopback DSP (${liveDsp.source}): INT=${liveDsp.integratedLufs} LUFS, SHORT=${liveDsp.shortTermLufs} LUFS, TruePeak=${liveDsp.truePeakDbtp} dBTP, Crest=${liveDsp.crestFactorDb} dB, Width=${liveDsp.stereoWidth}, Phase=${liveDsp.phaseCorrelation}.`,
      },
    ];
    return [...ptRefs, ...base];
  }, [sessionSnapshot, sessionName, buildProToolsContextText, liveDsp]);

  const filteredMentions = useMemo(() => {
    const q = mentionFilter.trim().toLowerCase();
    if (!q) return mentionCandidates;
    return mentionCandidates.filter(
      (m) => m.label.toLowerCase().includes(q) || m.type.toLowerCase().includes(q)
    );
  }, [mentionCandidates, mentionFilter]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [visibleMessages.length, sending]);

  // Auto-resize composer textarea cleanly
  const resizeComposer = useCallback(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(120, Math.max(32, el.scrollHeight))}px`;
  }, []);

  // Global mouse handlers for 4-edge/corner resize AND full-panel drag move
  useEffect(() => {
    const onMove = (ev: MouseEvent) => {
      const drag = resizeDragRef.current;
      if (drag) {
        const dx = ev.clientX - drag.startX;
        const dy = ev.clientY - drag.startY;
        const vw = window.innerWidth || 1280;
        const vh = window.innerHeight || 720;
        let { x, y, width, height } = drag.orig;

        if (drag.edge === 'move') {
          x = Math.max(-width + 80, Math.min(vw - 80, x + dx));
          y = Math.max(0, Math.min(vh - 48, y + dy));
        } else {
          if (drag.edge.includes('e')) {
            width = Math.max(MIN_WIDTH, Math.min(vw - x, width + dx));
          }
          if (drag.edge.includes('s')) {
            height = Math.max(MIN_HEIGHT, Math.min(vh - y, height + dy));
          }
          if (drag.edge.includes('w')) {
            const nextW = Math.max(MIN_WIDTH, width - dx);
            x = x + (width - nextW);
            width = nextW;
          }
          if (drag.edge.includes('n')) {
            const nextH = Math.max(MIN_HEIGHT, height - dy);
            y = Math.max(0, y + (height - nextH));
            height = nextH;
          }
        }
        onUpdateCompanionState({
          ...stateRef.current,
          geometry: {
            x: Math.round(x),
            y: Math.round(y),
            width: Math.round(width),
            height: Math.round(height),
          },
        });
        return;
      }

      const wd = wandDragRef.current;
      if (wd.dragging) {
        const dx = ev.clientX - wd.startX;
        const dy = ev.clientY - wd.startY;
        if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
          wd.moved = true;
        }
        const vw = window.innerWidth || 1280;
        const vh = window.innerHeight || 720;
        const nextX = Math.max(8, Math.min(vw - 52, Math.round(wd.origX + dx)));
        const nextY = Math.max(8, Math.min(vh - 52, Math.round(wd.origY + dy)));
        onUpdateCompanionState({
          ...stateRef.current,
          magicWandPos: { x: nextX, y: nextY },
        });
      }
    };

    const onUp = () => {
      resizeDragRef.current = null;
      if (wandDragRef.current.dragging) {
        if (wandDragRef.current.moved) {
          wandDragRef.current.suppressClick = true;
        }
        wandDragRef.current.dragging = false;
        wandDragRef.current.moved = false;
        setIsDraggingWand(false);
      }
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [onUpdateCompanionState]);

  const startEdgeDrag = (edge: ResizeEdge | 'move', ev: React.MouseEvent) => {
    ev.preventDefault();
    ev.stopPropagation();
    resizeDragRef.current = {
      edge,
      startX: ev.clientX,
      startY: ev.clientY,
      orig: { ...effectiveState.geometry },
    };
  };

  // Allow clicking & dragging anywhere on non-interactive surfaces of the panel!
  const handlePanelBackgroundMouseDown = (ev: React.MouseEvent) => {
    if (ev.button !== 0) return;
    const target = ev.target as HTMLElement | null;
    if (!target) return;
    if (
      target.closest(
        'button, input, textarea, select, option, a, label, [role="button"], [data-no-panel-drag="true"], [aria-label^="Resize"]'
      )
    ) {
      return;
    }
    startEdgeDrag('move', ev);
  };

  const speakIfAllowed = useCallback(
    async (text: string, forceSpeakFromVoiceInput: boolean) => {
      const clean = sanitizeVisibleAssistantReply(
        String(text || '').trim(),
        '',
        voiceSettings.customParalinguisticCues
      );
      if (!clean) return;
      const shouldSpeak = voiceSettings.autoSpeakReplies !== false || forceSpeakFromVoiceInput;
      if (!shouldSpeak) return;
      setSpeakingActive(true);
      try {
        await speechCtrlRef.current?.speakStreaming(
          clean,
          voiceSettings,
          (info) => {
            if (info.phase === 'done' || info.phase === 'error') {
              setSpeakingActive(false);
            }
          },
          { sessionId }
        );
      } catch {
        setSpeakingActive(false);
      }
    },
    [voiceSettings, sessionId]
  );

  const handleSendMessage = useCallback(
    async (overrideText?: string, opts?: { forceSpeakFromVoiceInput?: boolean }) => {
      const msg = String(overrideText ?? inputText).trim();
      if (!msg || sending) return;
      const resolvedMentions = resolveInlineAtMentions(msg, mentionCandidates, selectedMentions);

      setInputText('');
      setSelectedMentions([]);
      setSending(true);
      setPlusMenuOpen(false);
      setMentionMenuOpen(false);
      if (composerRef.current) composerRef.current.style.height = '32px';

      const userEntry: AiChatMessage = {
        id: `pt_u_${Date.now()}`,
        role: 'user',
        content: msg,
        createdAt: new Date().toISOString(),
        mentions: resolvedMentions.length ? resolvedMentions : undefined,
      };

      const historyForApi = visibleMessages.slice(-10).map((m) => ({
        role: m.role,
        content: m.content,
      }));

      // Temporary Chat Mode: NEVER write to threads/disk/AI Data
      let targetThreadId: string | null = activeThread?.id || null;
      let nextThreads = threads;
      if (temporaryChat) {
        setTempMessages((prev) => [...prev, userEntry]);
      } else {
        const now = new Date().toISOString();
        if (!targetThreadId) {
          targetThreadId = `pt_thread_${Date.now()}`;
          const newThread: AiChatThread = {
            id: targetThreadId,
            title: msg.slice(0, 42) || 'AI Chat',
            pinned: false,
            projectId: null,
            botId: activeBotId,
            createdAt: now,
            updatedAt: now,
            messages: [userEntry],
          };
          nextThreads = [newThread, ...threads];
        } else {
          nextThreads = threads.map((t) =>
            t.id === targetThreadId
              ? { ...t, updatedAt: now, messages: [...t.messages, userEntry] }
              : t
          );
        }
        onUpdateThreads(nextThreads, targetThreadId);
      }

      let assistantReply = '';
      try {
        const resp = await fetch('/api/ai/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionId,
            message: msg,
            history: historyForApi,
            mentions: resolvedMentions,
            sessionSnapshotText,
            proToolsContextText: buildProToolsContextText(),
            temporaryChat,
            voiceId: voiceSettings.voiceId,
            voicePersonalityTitle: voiceSettings.personalityTitle,
            voicePersonality: voiceSettings.personalityInstructions,
            paralinguisticRate: voiceSettings.paralinguisticRate,
            customParalinguisticCues: voiceSettings.customParalinguisticCues,
            deletedParalinguisticCues: voiceSettings.deletedParalinguisticCues || [],
            voiceCallMode: Boolean(opts?.forceSpeakFromVoiceInput),
            activeBot: activeBot
              ? {
                  id: activeBot.id,
                  name: activeBot.name,
                  description: activeBot.description,
                  instructions: activeBot.instructions,
                  capabilities: activeBot.capabilities,
                }
              : null,
            modelSettings,
            availablePlugins,
          }),
        });
        const data = await resp.json().catch(() => ({}));
        const rawReply = String(
          data.assistantText ||
            data.reply ||
            data.text ||
            data.error ||
            'No AI model responded.'
        ).trim();
        assistantReply =
          sanitizeVisibleAssistantReply(rawReply, msg, voiceSettings.customParalinguisticCues) ||
          rawReply;
      } catch (err) {
        assistantReply = `Could not reach AI service: ${err instanceof Error ? err.message : String(err)}`;
      } finally {
        setSending(false);
      }

      const aiEntry: AiChatMessage = {
        id: `pt_a_${Date.now()}`,
        role: 'assistant',
        content: assistantReply,
        createdAt: new Date().toISOString(),
      };

      if (temporaryChat) {
        setTempMessages((prev) => [...prev, aiEntry]);
      } else if (targetThreadId) {
        const finalThreads = nextThreads.map((t) =>
          t.id === targetThreadId
            ? { ...t, updatedAt: new Date().toISOString(), messages: [...t.messages, aiEntry] }
            : t
        );
        onUpdateThreads(finalThreads, targetThreadId);
      }

      void speakIfAllowed(assistantReply, Boolean(opts?.forceSpeakFromVoiceInput));
    },
    [
      inputText,
      sending,
      mentionCandidates,
      selectedMentions,
      visibleMessages,
      temporaryChat,
      activeThread,
      threads,
      activeBotId,
      onUpdateThreads,
      sessionId,
      sessionSnapshotText,
      buildProToolsContextText,
      voiceSettings,
      activeBot,
      modelSettings,
      availablePlugins,
      speakIfAllowed,
    ]
  );

  // Voice Dictation / Start Voice — works EVEN when Auto-Speak is Off
  const startVoiceCapture = useCallback(
    async (mode: 'dictate' | 'voice_call') => {
      if (mode === 'dictate') setDictating(true);
      else setVoiceActive(true);

      const SpeechRec =
        (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
      if (!SpeechRec) {
        setDictating(false);
        setVoiceActive(false);
        return;
      }
      try {
        const rec = new SpeechRec();
        rec.lang = 'en-US';
        rec.interimResults = false;
        rec.maxAlternatives = 1;
        rec.onresult = (ev: any) => {
          const transcript = String(ev?.results?.[0]?.[0]?.transcript || '').trim();
          setDictating(false);
          setVoiceActive(false);
          if (transcript) {
            if (mode === 'dictate') {
              setInputText((prev) => (prev.trim() ? `${prev.trim()} ${transcript}` : transcript));
              setTimeout(resizeComposer, 0);
            } else {
              void handleSendMessage(transcript, { forceSpeakFromVoiceInput: true });
            }
          }
        };
        rec.onerror = () => {
          setDictating(false);
          setVoiceActive(false);
        };
        rec.onend = () => {
          setDictating(false);
          setVoiceActive(false);
        };
        rec.start();
      } catch {
        setDictating(false);
        setVoiceActive(false);
      }
    },
    [handleSendMessage, resizeComposer]
  );

  const handleStopSpeaking = async () => {
    await speechCtrlRef.current?.stop();
    setSpeakingActive(false);
  };

  const handleCreateQuickBot = () => {
    const clean = botNameDraft.trim();
    if (!clean) return;
    const newBot: AiBotDefinition = {
      id: `bot_pt_${Date.now()}`,
      name: clean,
      description: 'Pro Tools 2021 Mixing & Mastering Assistant',
      instructions:
        botInstrDraft.trim() ||
        'Help mix, edit, and master inside Pro Tools 2021 using live DSP metrics and installed AAX plugins.',
      capabilities: {
        editLyrics: true,
        editSongSetup: true,
        editDaw: true,
        generateImages: false,
        analyzeMedia: true,
      },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    onUpdateBots([newBot, ...bots]);
    setActiveBotId(newBot.id);
    setBotNameDraft('');
    setBotInstrDraft('');
    setBotPopoverOpen(false);
  };

  const handleImportSessionInfo = async (file: File | null) => {
    if (!file) return;
    const text = await file.text();
    setPtSessionInfoText(text);
    const matchTracks = text.match(/TRACK NAME:/gi);
    if (matchTracks) setPtTrackCount(matchTracks.length);
  };

  const insertMentionCandidate = (item: AiMentionRef) => {
    setSelectedMentions((prev) =>
      prev.some((m) => m.key === item.key) ? prev : [...prev, item]
    );
    setInputText((prev) => {
      if (/@([^\s@]*)$/.test(prev)) {
        return prev.replace(/@([^\s@]*)$/, `@${item.label} `);
      }
      return prev.trim() ? `${prev.trim()} @${item.label} ` : `@${item.label} `;
    });
    setMentionMenuOpen(false);
    setMentionFilter('');
    setPlusMenuOpen(false);
    composerRef.current?.focus();
  };

  if (!effectiveState.panelOpen) return null;

  // Minimized -> EXACT same circular Magic Wand button as the Lyrics AI bar!
  if (effectiveState.minimized) {
    return createPortal(
      <button
        type="button"
        data-testid="pt-magic-wand-restore"
        aria-label="Restore Pro Tools Side-by-Side Workspace Snap"
        title="Click to restore Pro Tools Side-by-Side panel (or drag to move)"
        onMouseDown={(ev) => {
          ev.preventDefault();
          wandDragRef.current = {
            dragging: true,
            moved: false,
            startX: ev.clientX,
            startY: ev.clientY,
            origX: effectiveState.magicWandPos.x,
            origY: effectiveState.magicWandPos.y,
            suppressClick: false,
          };
          setIsDraggingWand(true);
        }}
        onClick={() => {
          if (wandDragRef.current.suppressClick) {
            wandDragRef.current.suppressClick = false;
            return;
          }
          onUpdateCompanionState({
            ...effectiveState,
            minimized: false,
          });
        }}
        style={{
          left: `${effectiveState.magicWandPos.x}px`,
          top: `${effectiveState.magicWandPos.y}px`,
        }}
        className={`fixed z-[10040] w-11 h-11 rounded-full ${
          isInLyricsView
            ? 'bg-[#161820] border border-[#2f3240] hover:border-zinc-400'
            : 'bg-[#242429] border border-[#383842] hover:border-zinc-400'
        } shadow-[0_8px_22px_rgba(0,0,0,0.65)] flex items-center justify-center select-none touch-none transition-transform duration-150 ${
          isDraggingWand ? 'cursor-grabbing scale-105' : 'cursor-grab hover:scale-105'
        }`}
      >
        <svg width="24" height="24" viewBox="0 0 48 48" fill="none" aria-hidden="true">
          <rect x="13" y="21.5" width="21" height="5" rx="2.2" transform="rotate(-45 24 24)" fill="#ffffff" />
          <rect x="27.8" y="22.35" width="4.2" height="3.3" rx="0.9" transform="rotate(-45 24 24)" fill={isInLyricsView ? '#161820' : '#242429'} />
          <path d="M16.5 11.5 Q17.2 15.8 21.5 16.5 Q17.2 17.2 16.5 21.5 Q15.8 17.2 11.5 16.5 Q15.8 15.8 16.5 11.5 Z" fill="#ffffff" />
          <path d="M33.5 9.5 Q34.2 13.8 38.5 14.5 Q34.2 15.2 33.5 19.5 Q32.8 15.2 28.5 14.5 Q32.8 13.8 33.5 9.5 Z" fill="#ffffff" />
          <path d="M33 25.5 Q33.7 29.8 38 30.5 Q33.7 31.2 33 35.5 Q32.3 31.2 28 30.5 Q32.3 29.8 33 25.5 Z" fill="#ffffff" />
        </svg>
      </button>,
      document.body
    );
  }

  const { x, y, width, height } = effectiveState.geometry;

  return createPortal(
    <>
      <div
        data-testid="pt-side-by-side-panel"
        onMouseDown={handlePanelBackgroundMouseDown}
        style={{ left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px` }}
        className="fixed z-[10040] flex flex-col rounded-2xl bg-[#161820]/95 backdrop-blur-md border border-[#2f3240] shadow-[0_24px_64px_rgba(0,0,0,0.72)] text-zinc-100 overflow-visible select-none cursor-grab active:cursor-grabbing"
      >
        {/* 4-Edge & 4-Corner Free Resize Handles */}
        <div onMouseDown={(e) => startEdgeDrag('n', e)} className="absolute -top-1 left-3 right-3 h-2 cursor-ns-resize z-20" aria-label="Resize top edge" />
        <div onMouseDown={(e) => startEdgeDrag('s', e)} className="absolute -bottom-1 left-3 right-3 h-2 cursor-ns-resize z-20" aria-label="Resize bottom edge" />
        <div onMouseDown={(e) => startEdgeDrag('w', e)} className="absolute top-3 bottom-3 -left-1 w-2 cursor-ew-resize z-20" aria-label="Resize left edge" />
        <div onMouseDown={(e) => startEdgeDrag('e', e)} className="absolute top-3 bottom-3 -right-1 w-2 cursor-ew-resize z-20" aria-label="Resize right edge" />
        <div onMouseDown={(e) => startEdgeDrag('nw', e)} className="absolute -top-1 -left-1 w-3.5 h-3.5 cursor-nwse-resize z-30" aria-label="Resize top-left corner" />
        <div onMouseDown={(e) => startEdgeDrag('ne', e)} className="absolute -top-1 -right-1 w-3.5 h-3.5 cursor-nesw-resize z-30" aria-label="Resize top-right corner" />
        <div onMouseDown={(e) => startEdgeDrag('sw', e)} className="absolute -bottom-1 -left-1 w-3.5 h-3.5 cursor-nesw-resize z-30" aria-label="Resize bottom-left corner" />
        <div onMouseDown={(e) => startEdgeDrag('se', e)} className="absolute -bottom-1 -right-1 w-3.5 h-3.5 cursor-nwse-resize z-30" aria-label="Resize bottom-right corner" />

        {/* Top Header Bar */}
        <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-[#272a36] shrink-0 rounded-t-2xl bg-[#181a24]/90">
          <div className="flex items-center gap-1.5 shrink-0 overflow-visible px-1 py-0.5 select-none">
            {companionHeaderOrder.map((id) => {
              if (id === 'protools') {
                return (
                  <button
                    key="protools"
                    ref={(el) => {
                      headerBtnRefs.current.protools = el;
                    }}
                    data-companion-reorder-id="protools"
                    type="button"
                    aria-label="Pro Tools"
                    title="Pro Tools"
                    onPointerDown={(e) => {
                      if (e.button !== 0) return;
                      e.stopPropagation();
                      headerDragRef.current = { id: 'protools', startX: e.clientX, moved: false };
                      setDraggingHeaderId('protools');
                    }}
                    onClick={(e) => {
                      if (headerSuppressClickRef.current === 'protools') {
                        e.preventDefault();
                        headerSuppressClickRef.current = null;
                        return;
                      }
                    }}
                    className={`inline-flex items-center justify-center p-1 rounded-md bg-transparent border-0 shrink-0 transition-all duration-150 hover:bg-zinc-800 focus:outline-none ${
                      draggingHeaderId === 'protools'
                        ? 'cursor-grabbing scale-[1.03] opacity-90 z-10'
                        : 'cursor-grab active:cursor-grabbing'
                    }`}
                  >
                    <img
                      src={PRO_TOOLS_ICON_SRC}
                      alt="Pro Tools"
                      draggable={false}
                      className="w-6 h-6 object-contain shrink-0 block opacity-85 hover:opacity-100 transition-all duration-150"
                    />
                  </button>
                );
              }
              return (
                <button
                  key="ai"
                  ref={(el) => {
                    headerBtnRefs.current.ai = el;
                  }}
                  data-companion-reorder-id="ai"
                  type="button"
                  onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    e.stopPropagation();
                    headerDragRef.current = { id: 'ai', startX: e.clientX, moved: false };
                    setDraggingHeaderId('ai');
                  }}
                  onClick={(e) => {
                    if (headerSuppressClickRef.current === 'ai') {
                      e.preventDefault();
                      headerSuppressClickRef.current = null;
                      return;
                    }
                    onNavigateTab?.('ai');
                  }}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-medium whitespace-nowrap shrink-0 transition-all duration-150 text-zinc-200 hover:text-zinc-50 hover:bg-zinc-800 ${
                    draggingHeaderId === 'ai'
                      ? 'cursor-grabbing scale-[1.03] opacity-90 z-10'
                      : 'cursor-grab active:cursor-grabbing'
                  }`}
                >
                  AI Workspace
                </button>
              );
            })}
          </div>

          {/* Right Controls: Mode pill + Bot + Temp + Settings + Minimize (-) + Close (X) */}
          <div className="flex items-center gap-1 shrink-0 relative">
            {width >= 440 && (
              <button
                type="button"
                onClick={() =>
                  onUpdateCompanionState({
                    ...effectiveState,
                    windowMode: effectiveState.windowMode === 'side_by_side' ? 'float' : 'side_by_side',
                  })
                }
                className="hidden md:inline-flex items-center rounded-full bg-[#242733] border border-[#353949] px-2 py-0.5 text-[10px] font-medium text-zinc-200 hover:border-zinc-500 cursor-pointer mr-1"
              >
                {effectiveState.windowMode === 'side_by_side' ? 'Side-by-Side' : 'Float'}
              </button>
            )}

            {/* 1. Bot Button */}
            <button
              type="button"
              data-testid="pt-bot-btn"
              aria-label="Bot"
              onClick={() => {
                setBotPopoverOpen((v) => !v);
                setSettingsOpen(false);
              }}
              className={`p-1.5 rounded-md inline-flex items-center justify-center cursor-pointer ${
                activeBot || botPopoverOpen
                  ? 'bg-zinc-800 text-zinc-50 border border-zinc-600'
                  : 'text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800'
              }`}
            >
              <Bot className="w-3.5 h-3.5" />
            </button>

            {/* 2. Temporary Chat Toggle */}
            <button
              type="button"
              data-testid="pt-temp-chat-btn"
              data-temp-chat-state={temporaryChat ? 'on' : 'off'}
              aria-pressed={temporaryChat}
              aria-label={temporaryChat ? 'Turn off temporary chat' : 'Temporary chat'}
              title={temporaryChat ? 'Temporary chat ON (nothing saved)' : 'Temporary chat'}
              onClick={() => {
                setTemporaryChat((v) => {
                  setTempMessages([]);
                  return !v;
                });
              }}
              className={`p-1.5 rounded-md inline-flex items-center justify-center cursor-pointer ${
                temporaryChat
                  ? 'bg-amber-500/20 text-amber-200 border border-amber-500/50'
                  : 'text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800'
              }`}
            >
              {temporaryChat ? (
                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <path d="M7.3 4.8C7.5 3.8 8.3 3.2 9.3 3.2h5.4c1 0 1.8.6 2 1.6l.8 4.2c1.4.3 2.7.9 3.6 1.6.5.4.3 1.1-.3 1.1-.4 0-.9-.1-1.3-.2-2-.5-4.7-.8-7.5-.8s-5.5.3-7.5.8c-.4.1-.9.2-1.3.2-.6 0-.8-.7-.3-1.1.9-.7 2.2-1.3 3.6-1.6l.8-4.2Z" />
                  <circle cx="8" cy="16.7" r="3.1" />
                  <circle cx="16" cy="16.7" r="3.1" />
                  <rect x="10.5" y="15.8" width="3" height="1.8" rx="0.9" />
                </svg>
              ) : (
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M7.4 9.5l.8-4.5a1.6 1.6 0 0 1 1.6-1.3h4.4a1.6 1.6 0 0 1 1.6 1.3l.8 4.5" />
                  <path d="M3.6 11.1c2.4-1.2 5.3-1.8 8.4-1.8s6 .6 8.4 1.8" />
                  <circle cx="8" cy="16.7" r="3.1" />
                  <circle cx="16" cy="16.7" r="3.1" />
                  <path d="M11.1 16.7h1.8" />
                </svg>
              )}
            </button>

            {/* 3. Settings Gear Button (exact tooltip: "Settings") */}
            <button
              type="button"
              data-testid="pt-settings-btn"
              aria-label="Settings"
              title="Settings"
              onClick={() => {
                setSettingsOpen((v) => !v);
                setBotPopoverOpen(false);
              }}
              className={`p-1.5 rounded-md inline-flex items-center justify-center cursor-pointer ${
                settingsOpen
                  ? 'bg-zinc-800 text-zinc-50 border border-zinc-600'
                  : 'text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800'
              }`}
            >
              <Settings2 className="w-3.5 h-3.5" />
            </button>

            <div className="w-px h-4 bg-zinc-700/80 mx-0.5" />

            {/* Minimize (-) exact tooltip: "Minimize" */}
            <button
              type="button"
              data-testid="pt-minimize-btn"
              aria-label="Minimize"
              title="Minimize"
              onClick={() =>
                onUpdateCompanionState({
                  ...effectiveState,
                  minimized: true,
                })
              }
              className="p-1.5 rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>

            {/* Close (X) exact tooltip: "Close" */}
            <button
              type="button"
              data-testid="pt-close-btn"
              aria-label="Close"
              title="Close"
              onClick={() =>
                onUpdateCompanionState({
                  ...effectiveState,
                  panelOpen: false,
                  minimized: false,
                })
              }
              className="p-1.5 rounded-md text-zinc-400 hover:text-red-300 hover:bg-red-950/60 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>

            {/* Quick Bot Popover */}
            {botPopoverOpen && (
              <div
                data-no-panel-drag="true"
                className="absolute right-0 top-full mt-2 w-64 rounded-xl bg-[#181a24] border border-zinc-700 shadow-2xl p-2.5 z-50 space-y-2 cursor-default"
              >
                <div className="flex items-center justify-between text-[11px] font-semibold text-zinc-200">
                  <span>Studio Bots</span>
                  <button
                    type="button"
                    onClick={() => setBotPopoverOpen(false)}
                    className="text-zinc-400 hover:text-zinc-100 cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
                <div className="space-y-1 max-h-32 overflow-y-auto">
                  <button
                    type="button"
                    onClick={() => {
                      setActiveBotId(null);
                      setBotPopoverOpen(false);
                    }}
                    className={`w-full text-left px-2 py-1.5 rounded text-[11px] cursor-pointer ${
                      !activeBotId ? 'bg-zinc-700 text-white' : 'text-zinc-300 hover:bg-zinc-800'
                    }`}
                  >
                    Default Assistant
                  </button>
                  {bots.map((b) => (
                    <button
                      key={b.id}
                      type="button"
                      onClick={() => {
                        setActiveBotId(b.id);
                        setBotPopoverOpen(false);
                      }}
                      className={`w-full text-left px-2 py-1.5 rounded text-[11px] cursor-pointer truncate ${
                        activeBotId === b.id ? 'bg-zinc-700 text-white' : 'text-zinc-300 hover:bg-zinc-800'
                      }`}
                    >
                      {b.name}
                    </button>
                  ))}
                </div>
                <div className="border-t border-zinc-800 pt-2 space-y-1.5">
                  <input
                    type="text"
                    value={botNameDraft}
                    onChange={(e) => setBotNameDraft(e.target.value)}
                    placeholder="New Bot name..."
                    className="w-full px-2 py-1 rounded bg-[#101118] border border-zinc-700 text-[11px] text-zinc-100"
                  />
                  <input
                    type="text"
                    value={botInstrDraft}
                    onChange={(e) => setBotInstrDraft(e.target.value)}
                    placeholder="Mix/master instructions..."
                    className="w-full px-2 py-1 rounded bg-[#101118] border border-zinc-700 text-[11px] text-zinc-100"
                  />
                  <button
                    type="button"
                    onClick={handleCreateQuickBot}
                    className="w-full py-1 rounded bg-zinc-100 hover:bg-white text-zinc-950 text-[11px] font-bold cursor-pointer"
                  >
                    Create &amp; Activate Bot
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Temporary Chat banner only when toggled ON */}
        {temporaryChat && (
          <div className="px-3.5 pt-2 shrink-0">
            <div className="px-2.5 py-1 rounded-md bg-amber-950/60 border border-amber-500/40 text-[10px] font-semibold text-amber-200">
              Temporary Chat Active — nothing saved to disk.
            </div>
          </div>
        )}

        {/* Settings Drawer (Voice + Pro Tools 2021 status/DSP/Cloud Preview notice live HERE) */}
        {settingsOpen ? (
          <div data-no-panel-drag="true" className="flex-1 overflow-y-auto px-3.5 py-2.5 space-y-3 select-text cursor-default">
            <div className="flex items-center justify-between border-b border-zinc-800 pb-2">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setSettingsTab('voice')}
                  className={`px-2.5 py-1 rounded text-[11px] font-semibold cursor-pointer ${
                    settingsTab === 'voice' ? 'bg-zinc-100 text-zinc-950' : 'text-zinc-400 hover:bg-zinc-800'
                  }`}
                >
                  Voice
                </button>
                <button
                  type="button"
                  onClick={() => setSettingsTab('protools')}
                  className={`px-2.5 py-1 rounded text-[11px] font-semibold cursor-pointer ${
                    settingsTab === 'protools' ? 'bg-zinc-100 text-zinc-950' : 'text-zinc-400 hover:bg-zinc-800'
                  }`}
                >
                  Pro Tools 2021
                </button>
              </div>
              <button
                type="button"
                onClick={() => setSettingsOpen(false)}
                className="text-xs text-zinc-400 hover:text-zinc-100 cursor-pointer"
              >
                Done
              </button>
            </div>

            {settingsTab === 'voice' ? (
              <AiVoiceBehaviorSection
                voiceState={voiceState}
                settings={voiceSettings}
                speakingActive={speakingActive}
                speechQueue={speechCtrlRef.current}
                sessionId={sessionId}
                onUpdateSettings={async (patch) => {
                  await onUpdateVoiceSettings(patch);
                }}
                onRefreshVoiceState={async () => {
                  await onRefreshVoiceState();
                }}
                onSpeakingChange={setSpeakingActive}
              />
            ) : (
              <div className="space-y-2.5 text-xs text-zinc-300">
                {/* Green PT 2021 Connected pill (moved INSIDE Settings -> Pro Tools 2021) */}
                <button
                  type="button"
                  onClick={() => setDspExpanded((v) => !v)}
                  className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#162822]/90 border border-emerald-700/45 text-emerald-200 text-xs font-medium hover:border-emerald-500/60 cursor-pointer"
                >
                  <span className="flex items-center gap-2 min-w-0 truncate">
                    <span className="w-2 h-2 rounded-full bg-emerald-400 shadow-[0_0_8px_#34d399] shrink-0" />
                    <span className="truncate">
                      PT 2021 Connected - {sessionName || 'Untitled'} ({ptTrackCount} tracks, {aaxPluginCount} AAX plugins)
                    </span>
                  </span>
                  {dspExpanded ? <ChevronUp className="w-3.5 h-3.5 shrink-0" /> : <ChevronDown className="w-3.5 h-3.5 shrink-0" />}
                </button>

                {/* Cloud Preview notice (moved INSIDE Settings -> Pro Tools 2021) */}
                <div className="px-2.5 py-2 rounded-md bg-[#1d202b] border border-[#303445] text-[10px] text-zinc-400 leading-relaxed">
                  <strong className="text-zinc-200">Cloud Preview:</strong> Simulated PT 2021 telemetry &amp; DSP. Real Pro Tools 2021 launching, <code className="text-zinc-300">ProTools.exe</code> icon extraction, AAX scanning, and WASAPI / Apollo Twin USB loopback capture run inside <code className="text-zinc-300">windows_app/</code>.
                </div>

                {dspExpanded && (
                  <div className="p-2.5 rounded-lg bg-[#11131a] border border-zinc-800 space-y-2 text-[10px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1 font-semibold text-emerald-300">
                        <Activity className="w-3 h-3" /> Live Loopback DSP
                      </span>
                    </div>
                    <div className="grid grid-cols-3 gap-1.5 font-mono text-zinc-200">
                      <div className="px-2 py-1 rounded bg-[#181a24] border border-zinc-800">
                        <div className="text-[9px] text-zinc-500">INT LUFS</div>
                        <div>{liveDsp.integratedLufs}</div>
                      </div>
                      <div className="px-2 py-1 rounded bg-[#181a24] border border-zinc-800">
                        <div className="text-[9px] text-zinc-500">TRUE PEAK</div>
                        <div>{liveDsp.truePeakDbtp} dBTP</div>
                      </div>
                      <div className="px-2 py-1 rounded bg-[#181a24] border border-zinc-800">
                        <div className="text-[9px] text-zinc-500">CREST</div>
                        <div>{liveDsp.crestFactorDb} dB</div>
                      </div>
                      <div className="px-2 py-1 rounded bg-[#181a24] border border-zinc-800">
                        <div className="text-[9px] text-zinc-500">SHORT LUFS</div>
                        <div>{liveDsp.shortTermLufs}</div>
                      </div>
                      <div className="px-2 py-1 rounded bg-[#181a24] border border-zinc-800">
                        <div className="text-[9px] text-zinc-500">WIDTH</div>
                        <div>{liveDsp.stereoWidth}</div>
                      </div>
                      <div className="px-2 py-1 rounded bg-[#181a24] border border-zinc-800">
                        <div className="text-[9px] text-zinc-500">PHASE CORR</div>
                        <div>{liveDsp.phaseCorrelation}</div>
                      </div>
                    </div>
                    <div className="grid grid-cols-7 gap-1 items-end h-12 pt-1">
                      {SIMULATED_BAND_KEYS.map(({ key, label }) => {
                        const pct = liveDsp.bands[key].pct;
                        return (
                          <div key={key} className="flex flex-col items-center gap-0.5 h-full justify-end">
                            <div
                              style={{ height: `${Math.max(12, Math.min(100, pct * 3))}%` }}
                              className="w-full rounded-sm bg-gradient-to-t from-sky-600 to-emerald-400"
                            />
                            <span className="text-[8px] text-zinc-400">{label}</span>
                          </div>
                        );
                      })}
                    </div>
                    {ptStatusNote && <div className="text-[9px] text-zinc-500 leading-snug">{ptStatusNote}</div>}
                  </div>
                )}

                <div className="p-2.5 rounded-lg bg-[#11131a] border border-zinc-800 space-y-1.5">
                  <div className="font-semibold text-zinc-100">Loopback Capture Source</div>
                  <select
                    value={effectiveState.loopbackSource}
                    onChange={(e) =>
                      onUpdateCompanionState({
                        ...effectiveState,
                        loopbackSource: e.target.value as 'wasapi_loopback' | 'apollo_virtual',
                      })
                    }
                    className="w-full px-2 py-1.5 rounded bg-[#181a24] border border-zinc-700 text-xs text-zinc-100"
                  >
                    <option value="wasapi_loopback">Windows WASAPI Loopback (Pro Tools Stereo Out)</option>
                    <option value="apollo_virtual">Apollo Twin USB (UA Console Virtual Loopback)</option>
                  </select>
                </div>

                <div className="p-2.5 rounded-lg bg-[#11131a] border border-zinc-800 space-y-1.5">
                  <div className="font-semibold text-zinc-100">SessionInfo.txt Import</div>
                  <div className="text-[11px] text-zinc-400">
                    Export from Pro Tools 2021 via File → Export → Session Info as Text to feed tracks, buses, routing, markers, and active inserts into ANY AI model.
                  </div>
                  <button
                    type="button"
                    onClick={() => sessionInfoFileRef.current?.click()}
                    className="px-3 py-1.5 rounded bg-zinc-800 hover:bg-zinc-700 border border-zinc-600 text-xs text-zinc-100 cursor-pointer"
                  >
                    Load SessionInfo.txt
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : (
          /* Clean Chat Stream — no default fake message, no "User:" prefix, clickable User & AI circle avatars */
          <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-3 space-y-4">
            {visibleMessages.length === 0 && !sending && (
              <div className="h-full flex items-center justify-center text-xs text-zinc-500 text-center px-4">
                Start a conversation or click Start Voice.
              </div>
            )}
            {visibleMessages.map((m) =>
              m.role === 'user' ? (
                <div key={m.id} className="flex items-start gap-2.5">
                  <CompanionAvatarCircle
                    role="user"
                    avatar={avatars.user}
                    sizeClass="w-6 h-6 mt-0.5"
                    title="Profile picture"
                    onClick={() => setAvatarModalRole('user')}
                  />
                  <div
                    data-no-panel-drag="true"
                    className="text-[13px] text-zinc-200 leading-relaxed whitespace-pre-wrap select-text cursor-text min-w-0"
                  >
                    {m.content}
                  </div>
                </div>
              ) : (
                <div key={m.id} className="flex items-start gap-2.5">
                  <CompanionAvatarCircle
                    role="ai"
                    avatar={avatars.ai}
                    sizeClass="w-6 h-6 mt-0.5"
                    title="AI profile picture & color"
                    onClick={() => setAvatarModalRole('ai')}
                  />
                  <div className="space-y-1.5 min-w-0">
                    <div
                      data-no-panel-drag="true"
                      className="text-[13px] text-zinc-200 leading-relaxed whitespace-pre-wrap select-text cursor-text"
                    >
                      {sanitizeVisibleAssistantReply(
                        m.content,
                        '',
                        voiceSettings.customParalinguisticCues
                      ) || m.content}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        aria-label="Thumbs up"
                        onClick={() => setFeedbackMap((prev) => ({ ...prev, [m.id]: 'up' }))}
                        className={`p-1 rounded hover:bg-zinc-800 cursor-pointer ${
                          feedbackMap[m.id] === 'up' ? 'text-emerald-400' : 'text-zinc-500'
                        }`}
                      >
                        <ThumbsUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label="Thumbs down"
                        onClick={() => setFeedbackMap((prev) => ({ ...prev, [m.id]: 'down' }))}
                        className={`p-1 rounded hover:bg-zinc-800 cursor-pointer ${
                          feedbackMap[m.id] === 'down' ? 'text-red-400' : 'text-zinc-500'
                        }`}
                      >
                        <ThumbsDown className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              )
            )}
            {sending && (
              <div className="flex items-center gap-2.5">
                <CompanionAvatarCircle
                  role="ai"
                  avatar={avatars.ai}
                  sizeClass="w-6 h-6"
                  onClick={() => setAvatarModalRole('ai')}
                />
                <span className="text-xs text-zinc-400 animate-pulse">Thinking...</span>
              </div>
            )}
          </div>
        )}

        {/* Hidden SessionInfo.txt input */}
        <input
          ref={sessionInfoFileRef}
          type="file"
          accept=".txt"
          className="hidden"
          onChange={(e) => {
            void handleImportSessionInfo(e.target.files?.[0] || null);
            e.target.value = '';
          }}
        />

        {/* Bottom Composer Bar — EXACT match to AI Workspace composer bar! */}
        <div className="px-3.5 pb-3 pt-1 shrink-0 relative">
          {plusMenuOpen && (
            <div
              data-no-panel-drag="true"
              className="absolute left-3.5 bottom-full mb-1.5 w-60 rounded-xl bg-[#1a1d28] border border-zinc-700 shadow-2xl p-1.5 z-40 text-xs space-y-0.5 cursor-default"
            >
              <button
                type="button"
                data-testid="pt-plus-mention-btn"
                onClick={() => {
                  setPlusMenuOpen(false);
                  setMentionFilter('');
                  setMentionMenuOpen(true);
                }}
                className="w-full text-left px-2.5 py-1.5 rounded hover:bg-zinc-800 text-zinc-100 font-medium cursor-pointer flex items-center gap-2"
              >
                <span className="text-zinc-300 font-bold">@</span>
                <span>Mention asset (@)</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setPlusMenuOpen(false);
                  sessionInfoFileRef.current?.click();
                }}
                className="w-full text-left px-2.5 py-1.5 rounded hover:bg-zinc-800 text-zinc-200 cursor-pointer"
              >
                Import Pro Tools SessionInfo.txt
              </button>
              <button
                type="button"
                onClick={() => {
                  setPlusMenuOpen(false);
                  setSettingsTab('protools');
                  setSettingsOpen(true);
                  setDspExpanded(true);
                }}
                className="w-full text-left px-2.5 py-1.5 rounded hover:bg-zinc-800 text-zinc-200 cursor-pointer"
              >
                Pro Tools 2021 &amp; Live DSP
              </button>
            </div>
          )}

          {mentionMenuOpen && (
            <div
              data-no-panel-drag="true"
              className="absolute left-3.5 bottom-full mb-1.5 w-72 max-h-60 overflow-y-auto rounded-xl bg-[#1a1d28] border border-zinc-700 shadow-2xl p-1.5 z-40 text-xs space-y-0.5 cursor-default"
            >
              <div className="px-2 py-1 text-[10px] font-semibold text-zinc-400 uppercase tracking-wide flex items-center justify-between">
                <span>Reference with @</span>
                <button
                  type="button"
                  onClick={() => setMentionMenuOpen(false)}
                  className="text-zinc-400 hover:text-zinc-100 cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
              {filteredMentions.length === 0 ? (
                <div className="px-2 py-1.5 text-[11px] text-zinc-500">No matching assets</div>
              ) : (
                filteredMentions.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => insertMentionCandidate(item)}
                    className="w-full text-left px-2.5 py-1.5 rounded hover:bg-zinc-800 text-zinc-200 cursor-pointer flex items-center justify-between gap-2"
                  >
                    <span className="truncate font-medium">@{item.label}</span>
                    <span className="text-[10px] text-zinc-400 shrink-0">{item.type}</span>
                  </button>
                ))
              )}
            </div>
          )}

          <div
            data-no-panel-drag="true"
            className={`ai-composer-glow bg-[#141417] border border-zinc-700/90 rounded-[24px] ${
              selectedMentions.length > 0 ? 'py-2' : 'py-1.5'
            } px-2.5 shadow-lg cursor-default`}
          >
            {selectedMentions.length > 0 && (
              <div className="flex flex-wrap gap-1.5 px-2 pb-1.5">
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
              </div>
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                aria-label="Add files or actions"
                onClick={() => {
                  setMentionMenuOpen(false);
                  setPlusMenuOpen((v) => !v);
                }}
                className="w-8 h-8 shrink-0 rounded-full bg-[#202024] hover:bg-zinc-700 text-zinc-200 flex items-center justify-center cursor-pointer"
              >
                <Plus className="w-4 h-4" />
              </button>

              <textarea
                ref={composerRef}
                rows={1}
                value={inputText}
                onInput={resizeComposer}
                onChange={(e) => {
                  const v = e.target.value;
                  setInputText(v);
                  const m = v.match(/@([^\s@]*)$/);
                  if (m) {
                    setMentionFilter(m[1]);
                    setMentionMenuOpen(true);
                    setPlusMenuOpen(false);
                  } else {
                    setMentionMenuOpen(false);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void handleSendMessage();
                  }
                }}
                placeholder={
                  voiceActive
                    ? 'Listening...'
                    : dictating
                      ? 'Dictating...'
                      : 'Ask AI anything or click Start Voice...'
                }
                style={{ overflowY: 'hidden' }}
                className="flex-1 min-w-0 resize-none bg-transparent text-xs text-zinc-100 placeholder-zinc-400 focus:outline-none py-[7px] leading-[18px]"
              />

              {/* Dictate Mic Button — EXACT same spot as AI Workspace, NO "(Start Voice)" label above it */}
              <button
                type="button"
                data-testid="pt-dictate-btn"
                aria-label="Dictate"
                title="Dictate"
                onClick={() => void startVoiceCapture('dictate')}
                className={`w-8 h-8 shrink-0 rounded-full flex items-center justify-center cursor-pointer ${
                  dictating
                    ? 'bg-red-950/70 border border-red-500 text-red-300'
                    : 'text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100'
                }`}
              >
                {dictating ? <Square className="w-3.5 h-3.5 fill-current" /> : <Mic className="w-4 h-4" />}
              </button>

              {/* White circular Start Voice Button — EXACT match to AI Workspace */}
              {speakingActive ? (
                <button
                  type="button"
                  aria-label="Stop Speaking"
                  title="Stop Speaking"
                  onClick={() => void handleStopSpeaking()}
                  className="w-8 h-8 shrink-0 rounded-full bg-red-600 hover:bg-red-500 text-white flex items-center justify-center cursor-pointer"
                >
                  <Square className="w-3.5 h-3.5" />
                </button>
              ) : (
                <button
                  type="button"
                  data-testid="pt-start-voice-btn"
                  aria-label="Start Voice"
                  title="Start Voice"
                  onClick={() => void startVoiceCapture('voice_call')}
                  className={`w-8 h-8 shrink-0 rounded-full bg-[#e4e4e7] hover:bg-white text-[#09090b] flex items-center justify-center cursor-pointer ${
                    voiceActive ? 'ring-2 ring-emerald-400 animate-pulse' : ''
                  }`}
                >
                  <AudioWaveform className="w-4 h-4" />
                </button>
              )}

              {inputText.trim() && (
                <button
                  type="button"
                  disabled={sending}
                  aria-label="Send message"
                  title="Send message"
                  onClick={() => void handleSendMessage()}
                  className="w-8 h-8 shrink-0 rounded-full bg-zinc-100 hover:bg-white text-zinc-950 font-bold text-sm flex items-center justify-center cursor-pointer disabled:opacity-50"
                >
                  ↑
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Lyricist-style Fullscreen Avatar Crop Viewer & AI Advanced Color Wheel */}
      {avatarModalRole && (
        <CompanionAvatarModal
          role={avatarModalRole}
          avatar={avatars[avatarModalRole]}
          onSave={(next) => updateAvatar(avatarModalRole, next)}
          onClose={() => setAvatarModalRole(null)}
        />
      )}
    </>,
    document.body
  );
};
