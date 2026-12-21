import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw, Search, X } from 'lucide-react';
import {
  CloudSessionRecord,
  analyzeLyricsSyllables,
} from './sessionFolderSimulator';

export type LyricsFontSizeMode = 'compact' | 'standard' | 'large' | 'xlarge';

export interface RhymeHelperSuggestion {
  text: string;
  syllables: number;
  rhymeType: string;
  whyItFits: string;
}

export interface RhymeSessionContext {
  brief?: {
    title?: string;
    subject?: string;
    perspective?: string;
    emotionalDirection?: string;
    emotionalIntensity?: string;
    syllableTarget?: number | null;
  };
  sheets?: Array<{
    sheetNumber: number;
    title?: string;
    lyricsText: string;
    isActive?: boolean;
  }>;
  instrumental?: {
    displayName?: string;
    bpm?: string;
    musicalKey?: string;
    vibeSummary?: string;
    notes?: string;
    detectedLyrics?: string;
    markers?: Array<{ title?: string; promptText?: string }>;
  };
  audioReferences?: Array<{
    name: string;
    vibeSummary?: string;
    bpm?: number | string | null;
    musicalKey?: string;
    detectedLyrics?: string;
    notes?: string;
  }>;
  imageReferences?: Array<{
    name: string;
    description?: string;
    vibeSummary?: string;
    regionNotes?: string;
    isCurrentlyDisplayed?: boolean;
  }>;
  activeLyricists?: Array<{
    name: string;
    personality?: string;
    voiceProfile?: string;
    sampleLyrics?: string;
  }>;
}

export interface LyricsMenuBarProps {
  activeRecord: CloudSessionRecord;
  autoSaveEnabled: boolean;
  syllableCounterEnabled: boolean;
  rhymeHelperEnabled: boolean;
  spellCheckEnabled: boolean;
  fontSizeMode: LyricsFontSizeMode;
  activeLyricsText: string;
  rhymeSessionContext?: RhymeSessionContext;
  findReplaceOpen: boolean;
  onSetFindReplaceOpen: (open: boolean) => void;
  onOpenDashboard: (tab?: 'create' | 'recent' | 'open') => void;
  onSaveSession: () => void;
  onSaveAsSession: () => void;
  onExportLyricsTxt: () => void;
  onExportLyricsPdf: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onEditAction: (op: 'cut' | 'copy' | 'paste' | 'select_all') => void;
  onFindReplaceApply: (find: string, replaceWith: string, replaceAll: boolean) => number;
  onSaveLyricSnapshot: () => void;
  onToggleAutoSave: () => void;
  onToggleSyllableCounter: () => void;
  onToggleRhymeHelper: () => void;
  onToggleSpellCheck: () => void;
  onSetFontSizeMode: (mode: LyricsFontSizeMode) => void;
  onInsertRhymeWord: (word: string) => void;
  onOpenPreferences: () => void;
  onOpenAudioSetup: () => void;
  onOpenAiSetup: () => void;
  onOpenShortcutsHelp: () => void;
  onOpenFolderInspector: () => void;
  onOpenDiagnostics: () => void;
  rhymeAlignRightPx?: number | null;
}

interface MenuItemDef {
  label: string;
  shortcut?: string;
  separator?: boolean;
  onClick?: () => void;
}

export const LyricsTopMenuBar: React.FC<LyricsMenuBarProps> = ({
  activeRecord,
  autoSaveEnabled,
  syllableCounterEnabled,
  rhymeHelperEnabled,
  spellCheckEnabled,
  fontSizeMode,
  activeLyricsText,
  rhymeSessionContext,
  findReplaceOpen,
  onSetFindReplaceOpen,
  onOpenDashboard,
  onSaveSession,
  onSaveAsSession,
  onExportLyricsTxt,
  onExportLyricsPdf,
  onUndo,
  onRedo,
  onEditAction,
  onFindReplaceApply,
  onSaveLyricSnapshot,
  onToggleAutoSave,
  onToggleSyllableCounter,
  onToggleRhymeHelper,
  onToggleSpellCheck,
  onSetFontSizeMode,
  onInsertRhymeWord,
  onOpenPreferences,
  onOpenAudioSetup,
  onOpenAiSetup,
  onOpenShortcutsHelp,
  onOpenFolderInspector,
  onOpenDiagnostics,
  rhymeAlignRightPx = null,
}) => {
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  const rhymeInputWrapRef = useRef<HTMLDivElement | null>(null);
  const [rhymeAlignedMinWidth, setRhymeAlignedMinWidth] = useState<number>(124);

  const [findQuery, setFindQuery] = useState<string>('');
  const [replaceQuery, setReplaceQuery] = useState<string>('');
  const [findStatus, setFindStatus] = useState<string>('');

  const [rhymeInput, setRhymeInput] = useState<string>('');
  const [rhymeSuggestions, setRhymeSuggestions] = useState<RhymeHelperSuggestion[]>([]);
  const [rhymeTargetSyllables, setRhymeTargetSyllables] = useState<number | null>(null);
  const [rhymeLoading, setRhymeLoading] = useState<boolean>(false);
  const [rhymeError, setRhymeError] = useState<string | null>(null);
  const rhymeAbortRef = useRef<AbortController | null>(null);
  const rhymeSeenByTargetRef = useRef<Map<string, string[]>>(new Map());
  const rhymeRefreshCountByTargetRef = useRef<Map<string, number>>(new Map());
  const rhymeSessionContextRef = useRef<RhymeSessionContext | undefined>(rhymeSessionContext);
  rhymeSessionContextRef.current = rhymeSessionContext;
  const rhymeCurrentTargetRef = useRef<string>('');
  const [showEnteredSyllables, setShowEnteredSyllables] = useState<boolean>(() => {
    try {
      const v = window.localStorage.getItem('songwriter_rhyme_show_entered_syl');
      if (v === '0' || v === 'false') return false;
      if (v === '1' || v === 'true') return true;
    } catch {}
    return true;
  });
  const [showGeneratedSyllables, setShowGeneratedSyllables] = useState<boolean>(() => {
    try {
      const v = window.localStorage.getItem('songwriter_rhyme_show_generated_syl');
      if (v === '1' || v === 'true') return true;
      if (v === '0' || v === 'false') return false;
    } catch {}
    return false;
  });
  const [rhymeCtxMenu, setRhymeCtxMenu] = useState<{ x: number; y: number } | null>(null);
  const rhymeCtxMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    try {
      window.localStorage.setItem('songwriter_rhyme_show_entered_syl', showEnteredSyllables ? '1' : '0');
    } catch {}
  }, [showEnteredSyllables]);

  useEffect(() => {
    try {
      window.localStorage.setItem('songwriter_rhyme_show_generated_syl', showGeneratedSyllables ? '1' : '0');
    } catch {}
  }, [showGeneratedSyllables]);

  useEffect(() => {
    if (!rhymeCtxMenu) return;
    const onDown = (e: MouseEvent) => {
      if (rhymeCtxMenuRef.current && !rhymeCtxMenuRef.current.contains(e.target as Node)) {
        setRhymeCtxMenu(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setRhymeCtxMenu(null);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [rhymeCtxMenu]);

  // Expand ONLY the right edge of the Rhyme Zone input box so it stays parallel with the
  // right edge of the rectangles directly underneath it (Song Setup sidebar inputs).
  useLayoutEffect(() => {
    const updateWidth = () => {
      if (!rhymeHelperEnabled || !rhymeAlignRightPx || !rhymeInputWrapRef.current) {
        setRhymeAlignedMinWidth(124);
        return;
      }
      const rect = rhymeInputWrapRef.current.getBoundingClientRect();
      const target = Math.floor(rhymeAlignRightPx - rect.left);
      setRhymeAlignedMinWidth(target >= 124 ? target : 124);
    };
    updateWidth();
    window.addEventListener('resize', updateWidth);
    return () => window.removeEventListener('resize', updateWidth);
  }, [rhymeHelperEnabled, rhymeAlignRightPx, syllableCounterEnabled]);

  useEffect(() => {
    if (!openMenu) return;
    const onDown = (e: MouseEvent) => {
      if (barRef.current && !barRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenMenu(null);
      }
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [openMenu]);

  // Rhyme Helper must only work on text explicitly entered into its input rectangle and submitted via Enter
  const enteredRhymeText = rhymeInput.trim();
  const estimatedTargetSyllables = useMemo(() => {
    if (!enteredRhymeText) return null;
    const rows = analyzeLyricsSyllables(enteredRhymeText);
    const total = rows.reduce((acc, r) => acc + (r.isTag ? 0 : r.syllables), 0);
    return total > 0 ? total : null;
  }, [enteredRhymeText]);

  const fetchAiRhymes = useCallback(
    async (rawTarget: string, opts?: { isRefresh?: boolean }) => {
      const target = rawTarget.trim();
      if (!target) {
        rhymeAbortRef.current?.abort();
        setRhymeSuggestions([]);
        setRhymeTargetSyllables(null);
        setRhymeError(null);
        setRhymeLoading(false);
        return;
      }
      const key = target.toLowerCase();
      const prevSeen = rhymeSeenByTargetRef.current.get(key) || [];
      const prevCount = rhymeRefreshCountByTargetRef.current.get(key) || 0;
      const nextCount = opts?.isRefresh ? prevCount + 1 : prevCount;
      const excludeList = opts?.isRefresh ? prevSeen : [];

      rhymeAbortRef.current?.abort();
      const ac = new AbortController();
      rhymeAbortRef.current = ac;
      rhymeCurrentTargetRef.current = key;
      setRhymeLoading(true);
      setRhymeError(null);

      const sylRows = analyzeLyricsSyllables(target);
      const localSylCount = sylRows.reduce((acc, r) => acc + (r.isTag ? 0 : r.syllables), 0) || null;

      try {
        const resp = await fetch('/api/preview/rhyme-helper', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: ac.signal,
          body: JSON.stringify({
            targetText: target,
            targetSyllables: localSylCount,
            excludeList,
            refreshCount: nextCount,
            sessionContext: rhymeSessionContextRef.current || {
              sheets: [{ sheetNumber: 1, lyricsText: activeLyricsText, isActive: true }],
            },
          }),
        });
        const data = await resp.json().catch(() => ({}));
        if (ac.signal.aborted || rhymeCurrentTargetRef.current !== key) return;
        if (!resp.ok) {
          throw new Error(data?.error || `Rhyme Zone request failed (${resp.status})`);
        }
        const incoming: RhymeHelperSuggestion[] = Array.isArray(data?.suggestions)
          ? data.suggestions
              .map((s: any) => ({
                text: String(s?.text || '').trim(),
                syllables: Math.max(1, Math.round(Number(s?.syllables) || 1)),
                rhymeType: String(s?.rhymeType || 'perfect').trim(),
                whyItFits: String(s?.whyItFits || '').trim(),
              }))
              .filter((s: RhymeHelperSuggestion) => Boolean(s.text))
          : [];
        const updatedSeen = Array.from(
          new Set([...(opts?.isRefresh ? prevSeen : []), ...incoming.map((s) => s.text)])
        );
        rhymeSeenByTargetRef.current.set(key, updatedSeen);
        rhymeRefreshCountByTargetRef.current.set(key, nextCount);
        setRhymeSuggestions(incoming);
        setRhymeTargetSyllables(
          Number.isFinite(Number(data?.targetSyllables)) && Number(data.targetSyllables) > 0
            ? Math.round(Number(data.targetSyllables))
            : localSylCount
        );
      } catch (err) {
        if (ac.signal.aborted) return;
        setRhymeError(err instanceof Error ? err.message : 'Unable to fetch contextual rhymes.');
      } finally {
        if (!ac.signal.aborted && rhymeCurrentTargetRef.current === key) {
          setRhymeLoading(false);
        }
      }
    },
    [activeLyricsText]
  );

  useEffect(() => {
    if (!rhymeHelperEnabled || !enteredRhymeText) {
      rhymeAbortRef.current?.abort();
      rhymeCurrentTargetRef.current = '';
      setRhymeSuggestions([]);
      setRhymeTargetSyllables(null);
      setRhymeError(null);
      setRhymeLoading(false);
    }
  }, [rhymeHelperEnabled, enteredRhymeText]);

  const syllableSummary = useMemo(() => {
    if (!syllableCounterEnabled) return null;
    const rows = analyzeLyricsSyllables(activeLyricsText);
    const nonEmpty = rows.filter((r) => !r.isTag && r.words > 0);
    const totalSyllables = nonEmpty.reduce((acc, r) => acc + r.syllables, 0);
    return {
      lines: nonEmpty.slice(-6),
      totalLines: nonEmpty.length,
      totalSyllables,
    };
  }, [syllableCounterEnabled, activeLyricsText]);

  const menus: Array<{ id: string; label: string; items: MenuItemDef[] }> = [
    {
      id: 'file',
      label: 'File',
      items: [
        { label: 'New Session...', shortcut: 'Ctrl+N', onClick: () => onOpenDashboard('create') },
        { label: 'Open Session...', shortcut: 'Ctrl+O', onClick: () => onOpenDashboard('open') },
        { label: 'Open Recent...', shortcut: '', onClick: () => onOpenDashboard('recent') },
        { label: '', separator: true },
        { label: 'Save', shortcut: 'Ctrl+S', onClick: onSaveSession },
        { label: 'Save As / Save Copy In...', shortcut: 'Ctrl+Shift+S', onClick: onSaveAsSession },
        { label: 'Close / Switch Session (Dashboard)', shortcut: '', onClick: () => onOpenDashboard('recent') },
        { label: '', separator: true },
        { label: 'Folder', shortcut: '', onClick: onOpenFolderInspector },
        { label: 'Dashboard', shortcut: '', onClick: () => onOpenDashboard('recent') },
        { label: 'Export Lyrics (.txt/Custom)', shortcut: '', onClick: onExportLyricsTxt },
        { label: 'Export Lyrics (.pdf)', shortcut: '', onClick: onExportLyricsPdf },
      ],
    },
    {
      id: 'edit',
      label: 'Edit',
      items: [
        { label: 'Undo', shortcut: 'Ctrl+Z', onClick: onUndo },
        { label: 'Redo', shortcut: 'Ctrl+Y', onClick: onRedo },
        { label: '', separator: true },
        { label: 'Cut', shortcut: 'Ctrl+X', onClick: () => onEditAction('cut') },
        { label: 'Copy', shortcut: 'Ctrl+C', onClick: () => onEditAction('copy') },
        { label: 'Paste', shortcut: 'Ctrl+V', onClick: () => onEditAction('paste') },
        { label: 'Select All', shortcut: 'Ctrl+A', onClick: () => onEditAction('select_all') },
        { label: '', separator: true },
        { label: 'Find & Replace...', shortcut: 'Ctrl+H', onClick: () => onSetFindReplaceOpen(!findReplaceOpen) },
        { label: 'Save Lyric Snapshot', shortcut: '', onClick: onSaveLyricSnapshot },
      ],
    },
    {
      id: 'options',
      label: 'Options',
      items: [
        { label: `Real-Time Auto-Save (${autoSaveEnabled ? 'ON' : 'OFF'})`, shortcut: '', onClick: onToggleAutoSave },
        { label: `Syllable Counter (${syllableCounterEnabled ? 'ON' : 'OFF'})`, shortcut: '', onClick: onToggleSyllableCounter },
        { label: `Rhyme Zone (${rhymeHelperEnabled ? 'ON' : 'OFF'})`, shortcut: '', onClick: onToggleRhymeHelper },
        { label: `Spellcheck Underlines (${spellCheckEnabled ? 'ON' : 'OFF'})`, shortcut: '', onClick: onToggleSpellCheck },
        { label: '', separator: true },
        {
          label: `Editor Text: Compact ${fontSizeMode === 'compact' ? '(Active)' : ''}`,
          onClick: () => onSetFontSizeMode('compact'),
        },
        {
          label: `Editor Text: Standard ${fontSizeMode === 'standard' ? '(Active)' : ''}`,
          onClick: () => onSetFontSizeMode('standard'),
        },
        {
          label: `Editor Text: Large ${fontSizeMode === 'large' ? '(Active)' : ''}`,
          onClick: () => onSetFontSizeMode('large'),
        },
        {
          label: `Editor Text: Extra Large ${fontSizeMode === 'xlarge' ? '(Active)' : ''}`,
          onClick: () => onSetFontSizeMode('xlarge'),
        },
      ],
    },
    {
      id: 'setup',
      label: 'Setup',
      items: [
        { label: 'Default Save Location...', shortcut: '', onClick: onOpenPreferences },
        { label: 'Audio Playback Settings (Studio DAW)', shortcut: '', onClick: onOpenAudioSetup },
        { label: 'AI Model & Lyricist Settings', shortcut: '', onClick: onOpenAiSetup },
        { label: 'Preferences...', shortcut: '', onClick: onOpenPreferences },
      ],
    },
    {
      id: 'help',
      label: 'Help',
      items: [
        { label: 'Keyboard Shortcuts Guide', shortcut: '', onClick: onOpenShortcutsHelp },
        { label: 'Open Current Session Folder', shortcut: '', onClick: onOpenFolderInspector },
        { label: 'Verification & Diagnostics', shortcut: '', onClick: onOpenDiagnostics },
      ],
    },
  ];

  const isBlank = activeRecord.mode === 'blank';

  return (
    <div className="shrink-0 flex flex-col" style={{ position: 'relative', zIndex: 9999, overflow: 'visible' }}>
      {/* Always-Visible Lyrics Top Menu Bar */}
      <div
        ref={barRef}
        className="h-10 pt-1.5 pb-2 px-3 flex items-center justify-start border-b border-t"
        style={{
          position: 'relative',
          zIndex: 9999,
          overflow: 'visible',
          background: '#0e0e10',
          borderTopColor: '#27272a',
          borderBottomColor: '#3a3a40',
        }}
      >
        <div className="flex items-center justify-start gap-1" style={{ overflow: 'visible' }}>
          {menus.map((menu) => (
            <div
              key={menu.id}
              className="relative shrink-0"
              onMouseDown={(e) => e.stopPropagation()}
              onMouseEnter={() => {
                if (openMenu && openMenu !== menu.id) setOpenMenu(menu.id);
              }}
            >
              <button
                type="button"
                aria-expanded={openMenu === menu.id}
                onClick={(e) => {
                  e.stopPropagation();
                  setOpenMenu((prev) => (prev === menu.id ? null : menu.id));
                }}
                className={`px-2.5 py-0.5 text-[11px] font-medium rounded-sm cursor-pointer ${
                  openMenu === menu.id
                    ? 'bg-[#3a6ea5] text-white'
                    : 'text-[#e6e7eb] hover:bg-[#202024]'
                }`}
              >
                {menu.label}
              </button>

              {openMenu === menu.id && (
                <div
                  className="absolute left-0 top-full mt-0.5 min-w-[260px] py-1 rounded-sm shadow-2xl border"
                  style={{
                    background: '#2b2b2b',
                    borderColor: '#444444',
                    zIndex: 10000,
                  }}
                >
                  {menu.items.map((item, idx) =>
                    item.separator ? (
                      <div key={`sep-${idx}`} className="my-1 border-t border-[#3d3d42]" />
                    ) : (
                      <button
                        key={item.label}
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setOpenMenu(null);
                          item.onClick?.();
                        }}
                        className="w-full px-3 py-1.5 text-left text-[11px] text-[#e6e7eb] hover:bg-[#3a6ea5] hover:text-white flex items-center justify-between gap-4 cursor-pointer"
                      >
                        <span className="truncate">{item.label}</span>
                        {item.shortcut && (
                          <span className="font-mono text-[10px] text-zinc-400 shrink-0">{item.shortcut}</span>
                        )}
                      </button>
                    )
                  )}
                </div>
              )}
            </div>
          ))}
        </div>

        {!isBlank && (
          <div className="hidden md:flex items-center min-w-0 text-[11px] absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none">
            <span
              className="font-mono truncate max-w-[300px]"
              style={{ color: '#a1a1aa' }}
              title={activeRecord.folderPath}
            >
              {`${activeRecord.sessionName} \u2014 ${activeRecord.folderPath}`}
            </span>
          </div>
        )}
      </div>

      {/* Optional Find & Replace Bar */}
      {findReplaceOpen && (
        <div
          className="px-3 py-1.5 border-b flex flex-wrap items-center gap-2 text-xs"
          style={{ background: '#18181c', borderColor: '#3a3a40' }}
        >
          <Search className="w-3.5 h-3.5 text-zinc-400" />
          <input
            type="text"
            placeholder="Find text..."
            value={findQuery}
            onChange={(e) => setFindQuery(e.target.value)}
            className="px-2 py-0.5 text-xs rounded-sm border border-[#444444] bg-[#101013] text-zinc-100"
          />
          <input
            type="text"
            placeholder="Replace with..."
            value={replaceQuery}
            onChange={(e) => setReplaceQuery(e.target.value)}
            className="px-2 py-0.5 text-xs rounded-sm border border-[#444444] bg-[#101013] text-zinc-100"
          />
          <button
            type="button"
            onClick={() => {
              const count = onFindReplaceApply(findQuery, replaceQuery, false);
              setFindStatus(count > 0 ? 'Replaced next match.' : 'No match found.');
            }}
            className="px-2.5 py-0.5 rounded-sm bg-[#2b2b2b] hover:bg-[#3a6ea5] border border-[#444444] text-zinc-100 cursor-pointer"
          >
            Replace Next
          </button>
          <button
            type="button"
            onClick={() => {
              const count = onFindReplaceApply(findQuery, replaceQuery, true);
              setFindStatus(`Replaced ${count} match(es).`);
            }}
            className="px-2.5 py-0.5 rounded-sm bg-[#3a6ea5] hover:bg-[#4880bd] text-white cursor-pointer"
          >
            Replace All
          </button>
          {findStatus && <span className="text-[11px] font-mono text-zinc-400">{findStatus}</span>}
          <button
            type="button"
            onClick={() => onSetFindReplaceOpen(false)}
            aria-label="Close Find and Replace"
            className="ml-auto text-zinc-400 hover:text-white cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Optional Live Syllable Counter & Rhyme Helper Strip */}
      {(syllableCounterEnabled || rhymeHelperEnabled) && (
        <div
          className="px-3 py-1.5 border-b flex flex-wrap items-center justify-between gap-3 text-[11px]"
          style={{ background: '#16161a', borderColor: '#2f2f36' }}
        >
          {syllableCounterEnabled && syllableSummary && (
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <span className="font-semibold text-zinc-300">
                Syllables ({syllableSummary.totalSyllables} total &middot; {syllableSummary.totalLines} lines):
              </span>
              {syllableSummary.lines.map((ln) => (
                <span
                  key={ln.lineNumber}
                  className="px-1.5 py-0.5 rounded-sm border border-[#34343c] bg-[#1e1e24] font-mono tabular-nums text-zinc-300"
                  title={ln.text}
                >
                  L{ln.lineNumber}: {ln.syllables}
                </span>
              ))}
            </div>
          )}

          {rhymeHelperEnabled && (
            <div
              className="flex flex-wrap items-center gap-1.5 min-w-0 max-w-full"
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setRhymeCtxMenu({
                  x: Math.min(e.clientX, window.innerWidth - 260),
                  y: Math.min(e.clientY, window.innerHeight - 100),
                });
              }}
              title="Right-click for Rhyme Zone options"
            >
              <span className="text-xs font-semibold text-zinc-300 shrink-0">Rhyme Zone:</span>
              <div
                ref={rhymeInputWrapRef}
                className="relative inline-flex items-center rounded-sm border border-[#444444] focus-within:border-[#3a6ea5] bg-[#101013] max-w-full"
                style={{ minWidth: `${rhymeAlignedMinWidth}px` }}
              >
                <span
                  aria-hidden="true"
                  className={`invisible whitespace-pre pointer-events-none px-1.5 py-0.5 text-[11px] font-sans ${
                    enteredRhymeText.length > 0 ? 'pr-6' : ''
                  }`}
                >
                  {rhymeInput || 'word or phrase...'}
                </span>
                <input
                  type="text"
                  placeholder="word or phrase..."
                  value={rhymeInput}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setRhymeInput(nextVal);
                    if (nextVal.trim().toLowerCase() !== rhymeCurrentTargetRef.current) {
                      setRhymeSuggestions([]);
                      setRhymeTargetSyllables(null);
                      setRhymeError(null);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && enteredRhymeText) {
                      e.preventDefault();
                      const sameTarget =
                        rhymeCurrentTargetRef.current === enteredRhymeText.toLowerCase() &&
                        rhymeSuggestions.length > 0;
                      void fetchAiRhymes(enteredRhymeText, { isRefresh: sameTarget });
                    }
                  }}
                  aria-label="Word or phrase to find contextual rhymes for"
                  className={`absolute inset-0 w-full h-full px-1.5 py-0.5 text-[11px] bg-transparent text-zinc-100 placeholder-zinc-500 focus:outline-none ${
                    enteredRhymeText.length > 0 ? 'pr-6' : ''
                  }`}
                />
                {enteredRhymeText.length > 0 && (
                  <button
                    type="button"
                    disabled={rhymeLoading}
                    onClick={() => void fetchAiRhymes(enteredRhymeText, { isRefresh: rhymeSuggestions.length > 0 && rhymeCurrentTargetRef.current === enteredRhymeText.toLowerCase() })}
                    title="Refresh for a brand-new set of contextual rhyme suggestions"
                    aria-label="Refresh rhyme suggestions"
                    className="absolute right-0.5 top-1/2 -translate-y-1/2 w-5 h-5 flex items-center justify-center rounded-sm text-zinc-400 hover:text-white hover:bg-[#2a2e38] disabled:opacity-50 cursor-pointer"
                  >
                    <RefreshCw className={`w-3 h-3 ${rhymeLoading ? 'animate-spin' : ''}`} />
                  </button>
                )}
              </div>
              {showEnteredSyllables && estimatedTargetSyllables && enteredRhymeText && (
                <span
                  className="px-1 py-0.5 rounded-sm border border-[#2f343f] bg-[#1a1d24] font-mono tabular-nums text-[10px] text-zinc-400 shrink-0"
                  title={`Estimated syllables for "${enteredRhymeText}"`}
                >
                  {rhymeTargetSyllables ?? estimatedTargetSyllables} syl
                </span>
              )}
              {rhymeLoading && rhymeSuggestions.length === 0 && (
                <span className="text-[11px] text-zinc-400 italic">Finding contextual rhymes...</span>
              )}
              {rhymeError && (
                <span className="text-[11px] text-red-400" title={rhymeError}>
                  {rhymeError}
                </span>
              )}
              {!rhymeError &&
                rhymeSuggestions.map((item) => (
                  <button
                    key={`${item.text}-${item.syllables}`}
                    type="button"
                    onClick={() => onInsertRhymeWord(item.text)}
                    title={`Insert "${item.text}"${
                      showGeneratedSyllables ? ` · ${item.syllables} syl` : ''
                    } · ${item.rhymeType}${item.whyItFits ? ` — ${item.whyItFits}` : ''}`}
                    className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-sm border text-zinc-200 cursor-pointer hover:bg-[#3a6ea5] hover:border-[#5b8ec4] hover:text-white ${
                      item.rhymeType === 'exact-syllable'
                        ? 'border-[#4a6a8a] bg-[#1d2b3a]'
                        : 'border-[#3e4652] bg-[#242830]'
                    }`}
                  >
                    <span>{item.text}</span>
                    {showGeneratedSyllables && (
                      <span className="text-[9px] font-mono tabular-nums text-zinc-400">{item.syllables}s</span>
                    )}
                  </button>
                ))}
            </div>
          )}
        </div>
      )}

      {rhymeCtxMenu && (
        <div
          ref={rhymeCtxMenuRef}
          role="menu"
          aria-label="Rhyme Zone syllable options"
          className="fixed min-w-[248px] py-1 rounded-sm shadow-2xl border"
          style={{
            left: `${rhymeCtxMenu.x}px`,
            top: `${rhymeCtxMenu.y}px`,
            background: '#2b2b2b',
            borderColor: '#444444',
            zIndex: 10050,
          }}
        >
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={showEnteredSyllables}
            onClick={() => {
              setShowEnteredSyllables((v) => !v);
              setRhymeCtxMenu(null);
            }}
            className="w-full px-3 py-1.5 text-left text-[11px] text-[#e6e7eb] hover:bg-[#3a6ea5] hover:text-white flex items-center justify-between gap-3 cursor-pointer"
          >
            <span>Show syllables for entered text</span>
            <span className="font-mono text-[10px]">{showEnteredSyllables ? 'ON' : 'OFF'}</span>
          </button>
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={showGeneratedSyllables}
            onClick={() => {
              setShowGeneratedSyllables((v) => !v);
              setRhymeCtxMenu(null);
            }}
            className="w-full px-3 py-1.5 text-left text-[11px] text-[#e6e7eb] hover:bg-[#3a6ea5] hover:text-white flex items-center justify-between gap-3 cursor-pointer"
          >
            <span>Show syllables for generated rhymes</span>
            <span className="font-mono text-[10px]">{showGeneratedSyllables ? 'ON' : 'OFF'}</span>
          </button>
          <div className="my-1 border-t border-[#3d3d42]" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setRhymeCtxMenu(null);
              onToggleRhymeHelper();
            }}
            className="w-full px-3 py-1.5 text-left text-[11px] text-[#e6e7eb] hover:bg-[#3a6ea5] hover:text-white flex items-center justify-between gap-3 cursor-pointer"
          >
            <span>Hide Rhyme Zone</span>
          </button>
        </div>
      )}
    </div>
  );
};
