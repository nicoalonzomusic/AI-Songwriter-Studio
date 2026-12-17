import React, { useEffect, useMemo, useRef, useState } from 'react';
import { FolderOpen, Search, X } from 'lucide-react';
import {
  CloudSessionRecord,
  analyzeLyricsSyllables,
  suggestRhymesForWord,
} from './sessionFolderSimulator';

export type LyricsFontSizeMode = 'compact' | 'standard' | 'large';

export interface LyricsMenuBarProps {
  activeRecord: CloudSessionRecord;
  autoSaveEnabled: boolean;
  syllableCounterEnabled: boolean;
  rhymeHelperEnabled: boolean;
  spellCheckEnabled: boolean;
  fontSizeMode: LyricsFontSizeMode;
  activeLyricsText: string;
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
}) => {
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);

  const [findQuery, setFindQuery] = useState<string>('');
  const [replaceQuery, setReplaceQuery] = useState<string>('');
  const [findStatus, setFindStatus] = useState<string>('');

  const [rhymeInput, setRhymeInput] = useState<string>('');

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

  // Extract last typed word in active sheet for auto rhyme lookup
  const lastWordFromLyrics = useMemo(() => {
    const words = String(activeLyricsText || '')
      .trim()
      .split(/\s+/)
      .filter((w) => /[a-zA-Z]/.test(w));
    const tail = words[words.length - 1] || '';
    return tail.replace(/[^a-zA-Z'-]/g, '');
  }, [activeLyricsText]);

  const effectiveRhymeWord = (rhymeInput.trim() || lastWordFromLyrics).trim();
  const rhymeSuggestions = useMemo(
    () => (rhymeHelperEnabled && effectiveRhymeWord ? suggestRhymesForWord(effectiveRhymeWord) : []),
    [rhymeHelperEnabled, effectiveRhymeWord]
  );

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
        { label: 'Export Lyrics (.txt / Custom)...', shortcut: '', onClick: onExportLyricsTxt },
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
        { label: `Rhyme Helper (${rhymeHelperEnabled ? 'ON' : 'OFF'})`, shortcut: '', onClick: onToggleRhymeHelper },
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
        className="h-7 px-3 flex items-center justify-between gap-2 border-b"
        style={{
          position: 'relative',
          zIndex: 9999,
          overflow: 'visible',
          background: '#202024',
          borderColor: '#3a3a40',
        }}
      >
        <div className="flex items-center gap-0.5" style={{ overflow: 'visible' }}>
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
                    : 'text-[#e6e7eb] hover:bg-[#333338]'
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

        <div className="flex items-center gap-2 min-w-0 text-[11px]">
          <span
            className="font-mono truncate max-w-[360px]"
            style={{ color: isBlank ? '#fbbf24' : '#a1a1aa' }}
            title={isBlank ? 'Untitled (Unsaved scratch session)' : activeRecord.folderPath}
          >
            {isBlank
              ? 'Blank Session (Unsaved)'
              : `${activeRecord.sessionName} \u2014 ${activeRecord.folderPath}`}
          </span>
          <button
            type="button"
            onClick={onOpenFolderInspector}
            title="Inspect Current Session Folder"
            className="px-2 py-0.5 rounded-sm border border-[#444444] bg-[#2b2b2b] hover:bg-[#3a6ea5] hover:text-white text-zinc-300 flex items-center gap-1 cursor-pointer shrink-0"
          >
            <FolderOpen className="w-3 h-3" />
            <span>Folder</span>
          </button>
          <button
            type="button"
            onClick={() => onOpenDashboard('recent')}
            className="px-2 py-0.5 rounded-sm border border-[#444444] bg-[#2b2b2b] hover:bg-[#3a6ea5] hover:text-white text-zinc-200 cursor-pointer shrink-0"
          >
            Dashboard
          </button>
        </div>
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
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-semibold text-zinc-300">Rhyme Helper:</span>
              <input
                type="text"
                placeholder={lastWordFromLyrics || 'word...'}
                value={rhymeInput}
                onChange={(e) => setRhymeInput(e.target.value)}
                className="w-24 px-1.5 py-0.5 text-[11px] rounded-sm border border-[#444444] bg-[#101013] text-zinc-100"
              />
              {rhymeSuggestions.slice(0, 8).map((rw) => (
                <button
                  key={rw}
                  type="button"
                  onClick={() => onInsertRhymeWord(rw)}
                  title={`Click to insert "${rw}" into active lyrics sheet`}
                  className="px-1.5 py-0.5 rounded-sm border border-[#3e4652] bg-[#242830] hover:bg-[#3a6ea5] hover:text-white text-zinc-200 cursor-pointer"
                >
                  {rw}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
