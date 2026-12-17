import React, { useEffect, useRef, useState } from 'react';
import {
  FolderOpen,
  HardDrive,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  X,
  FileText,
  Sparkles,
  CheckCircle2,
  AlertTriangle,
  Keyboard,
} from 'lucide-react';
import {
  CloudSessionRecord,
  RecentSessionEntry,
  SESSION_SUBFOLDERS,
  checkCloudDriveStatus,
  getDisconnectedSimulatedDrives,
  getSessionPreferences,
  joinSessionFolderPath,
  setSimulatedDriveConnected,
} from './sessionFolderSimulator';

export type DashboardTab = 'create' | 'recent' | 'open';

interface StartupDashboardModalProps {
  open: boolean;
  initialTab?: DashboardTab;
  recentSessions: RecentSessionEntry[];
  activeRecord: CloudSessionRecord;
  errorMessage: string | null;
  onDismissToBlank: () => void;
  onCreateSession: (params: {
    sessionName: string;
    saveRoot: string;
    bitDepth: 16 | 24 | 32;
    sampleRate: 44100 | 48000 | 88200 | 96000 | 192000;
  }) => Promise<void>;
  onOpenRecent: (sessionId: string) => Promise<void>;
  onRemoveRecent: (sessionId: string) => void;
  onRefreshRecent: () => void;
  onImportAisongFile: (file: File) => Promise<void>;
  onOpenBlankSession: () => void;
}

const QUICK_SAVE_ROOTS = [
  { label: 'E:\\ (My Passport USB)', path: 'E:\\' },
  { label: 'D:\\SongwriterAI\\Sessions', path: 'D:\\SongwriterAI\\Sessions' },
  { label: 'C:\\Users\\Studio\\Sessions', path: 'C:\\Users\\Studio\\Sessions' },
];

export const StartupDashboardModal: React.FC<StartupDashboardModalProps> = ({
  open,
  initialTab = 'create',
  recentSessions,
  errorMessage,
  onDismissToBlank,
  onCreateSession,
  onOpenRecent,
  onRemoveRecent,
  onRefreshRecent,
  onImportAisongFile,
  onOpenBlankSession,
}) => {
  const [tab, setTab] = useState<DashboardTab>(initialTab);
  const [sessionName, setSessionName] = useState<string>('');
  const [saveRoot, setSaveRoot] = useState<string>(() => getSessionPreferences().lastSaveRoot || 'E:\\');
  const [bitDepth, setBitDepth] = useState<16 | 24 | 32>(24);
  const [sampleRate, setSampleRate] = useState<44100 | 48000 | 88200 | 96000 | 192000>(48000);
  const [busy, setBusy] = useState<boolean>(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [disconnectedDrives, setDisconnectedDrives] = useState<string[]>(() => getDisconnectedSimulatedDrives());
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setSaveRoot(getSessionPreferences().lastSaveRoot || 'E:\\');
      setDisconnectedDrives(getDisconnectedSimulatedDrives());
      setLocalError(null);
    }
  }, [open, initialTab]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onDismissToBlank();
      } else if ((e.ctrlKey || e.metaKey) && e.key === '1') {
        e.preventDefault();
        setTab('create');
      } else if ((e.ctrlKey || e.metaKey) && e.key === '2') {
        e.preventDefault();
        setTab('recent');
      } else if ((e.ctrlKey || e.metaKey) && e.key === '3') {
        e.preventDefault();
        setTab('open');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onDismissToBlank]);

  if (!open) return null;

  const previewFolder = joinSessionFolderPath(saveRoot || 'E:\\', sessionName.trim() || 'Dark Knight');
  const driveCheck = checkCloudDriveStatus(saveRoot || 'E:\\');
  const effectiveError = localError || errorMessage;

  const toggleDriveSim = (drive: string) => {
    const clean = drive.toUpperCase();
    const isCurrentlyDisconnected = disconnectedDrives.includes(clean);
    setSimulatedDriveConnected(clean, isCurrentlyDisconnected);
    setDisconnectedDrives(getDisconnectedSimulatedDrives());
    onRefreshRecent();
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = sessionName.trim();
    if (!title) {
      setLocalError('Enter a Session Title (for example: Dark Knight).');
      return;
    }
    setBusy(true);
    setLocalError(null);
    try {
      await onCreateSession({
        sessionName: title,
        saveRoot: saveRoot.trim() || 'E:\\',
        bitDepth,
        sampleRate,
      });
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Session Startup Dashboard"
      className="fixed inset-0 flex items-center justify-center p-4 bg-black/80"
      style={{ zIndex: 11000 }}
    >
      <div
        className="w-full max-w-3xl rounded-sm border shadow-2xl flex flex-col max-h-[90vh] overflow-hidden"
        style={{ background: '#1e1e21', borderColor: '#444444', color: '#e6e7eb' }}
      >
        {/* Top Pro Tools 2021 Header */}
        <div
          className="px-4 py-2.5 flex items-center justify-between border-b shrink-0"
          style={{ background: '#2b2b2b', borderColor: '#444444' }}
        >
          <div className="flex items-center gap-2.5">
            <span className="w-2.5 h-2.5 rounded-sm bg-[#3a6ea5] inline-block shrink-0" />
            <h2 className="text-sm font-bold tracking-tight text-zinc-100">
              AI Songwriter Studio &mdash; Session Dashboard
            </h2>
          </div>
          <button
            type="button"
            onClick={onDismissToBlank}
            aria-label="Close Dashboard into Blank Session"
            title="Dismiss into Blank Session (Unsaved)"
            className="w-6 h-6 rounded-sm flex items-center justify-center text-zinc-400 hover:text-white hover:bg-[#3a3a3e] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 3 Main Tabs matching Pro Tools 2021 Dashboard */}
        <div
          className="px-4 pt-2 flex items-center justify-between gap-2 border-b shrink-0"
          style={{ background: '#242428', borderColor: '#3a3a3e' }}
        >
          <div className="flex items-center gap-1">
            {(
              [
                ['create', 'Create', 'Ctrl+1'],
                ['recent', 'Recent', 'Ctrl+2'],
                ['open', 'Open from Disk', 'Ctrl+3'],
              ] as Array<[DashboardTab, string, string]>
            ).map(([id, label, shortcut]) => (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setTab(id);
                  setLocalError(null);
                  if (id === 'recent') onRefreshRecent();
                }}
                className={`px-3.5 py-1.5 text-xs font-semibold rounded-t-sm border-t border-x cursor-pointer flex items-center gap-2 ${
                  tab === id
                    ? 'bg-[#1e1e21] text-white border-[#444444]'
                    : 'bg-transparent text-zinc-400 border-transparent hover:text-zinc-200 hover:bg-[#2b2b2b]'
                }`}
              >
                <span>{label}</span>
                <span className="text-[10px] font-mono text-zinc-500">{shortcut}</span>
              </button>
            ))}
          </div>

          <div className="pb-1.5 flex items-center gap-2 text-[11px] text-zinc-400">
            <span>Removable Drive Test:</span>
            <button
              type="button"
              onClick={() => toggleDriveSim('E:')}
              className={`px-2 py-0.5 rounded-sm border text-[11px] font-mono cursor-pointer ${
                disconnectedDrives.includes('E:')
                  ? 'border-amber-600/70 bg-amber-950/50 text-amber-300'
                  : 'border-[#444444] bg-[#2b2b2b] text-emerald-300'
              }`}
              title="Simulate unplugging or reconnecting portable drive E:"
            >
              E: {disconnectedDrives.includes('E:') ? 'Disconnected' : 'Connected'}
            </button>
          </div>
        </div>

        {effectiveError && (
          <div className="mx-4 mt-3 px-3 py-2 rounded-sm border border-red-700/70 bg-red-950/50 text-xs text-red-200 flex items-center gap-2 shrink-0">
            <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" />
            <span>{effectiveError}</span>
          </div>
        )}

        {/* Body */}
        <div className="p-4 overflow-y-auto flex-1 min-h-[300px]">
          {tab === 'create' && (
            <form onSubmit={handleCreateSubmit} className="grid grid-cols-1 md:grid-cols-12 gap-4">
              <div className="md:col-span-7 space-y-3">
                <div>
                  <label htmlFor="ptDashSessionTitle" className="block text-xs font-semibold text-zinc-200 mb-1">
                    Session Title
                  </label>
                  <input
                    id="ptDashSessionTitle"
                    type="text"
                    autoFocus
                    placeholder="e.g. Dark Knight"
                    value={sessionName}
                    onChange={(e) => setSessionName(e.target.value)}
                    className="w-full px-2.5 py-1.5 text-xs rounded-sm border bg-[#121215] text-zinc-100 placeholder-zinc-500 focus:outline-none focus:border-[#3a6ea5]"
                    style={{ borderColor: '#444444' }}
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label htmlFor="ptDashSaveRoot" className="text-xs font-semibold text-zinc-200">
                      Save Location (remembers last folder)
                    </label>
                    <span
                      className={`text-[11px] font-mono ${
                        driveCheck.connected ? 'text-emerald-400' : 'text-amber-400'
                      }`}
                    >
                      {driveCheck.label}
                    </span>
                  </div>
                  <div className="flex gap-1.5">
                    <input
                      id="ptDashSaveRoot"
                      type="text"
                      value={saveRoot}
                      onChange={(e) => setSaveRoot(e.target.value)}
                      className="flex-1 px-2.5 py-1.5 text-xs font-mono rounded-sm border bg-[#121215] text-zinc-100 focus:outline-none focus:border-[#3a6ea5]"
                      style={{ borderColor: '#444444' }}
                    />
                  </div>
                  <div className="flex flex-wrap gap-1.5 mt-1.5">
                    {QUICK_SAVE_ROOTS.map((rt) => (
                      <button
                        key={rt.path}
                        type="button"
                        onClick={() => setSaveRoot(rt.path)}
                        className={`px-2 py-0.5 text-[11px] rounded-sm border cursor-pointer ${
                          saveRoot.toUpperCase() === rt.path.toUpperCase()
                            ? 'bg-[#3a6ea5] border-[#528bcc] text-white'
                            : 'bg-[#2b2b2b] border-[#444444] text-zinc-300 hover:bg-[#35353a]'
                        }`}
                      >
                        {rt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3 pt-1">
                  <div>
                    <label htmlFor="ptDashBitDepth" className="block text-xs font-semibold text-zinc-200 mb-1">
                      Bit Depth
                    </label>
                    <select
                      id="ptDashBitDepth"
                      value={bitDepth}
                      onChange={(e) => setBitDepth(Number(e.target.value) as 16 | 24 | 32)}
                      className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums rounded-sm border bg-[#121215] text-zinc-100 focus:outline-none focus:border-[#3a6ea5]"
                      style={{ borderColor: '#444444' }}
                    >
                      <option value={16}>16-Bit</option>
                      <option value={24}>24-Bit (Default)</option>
                      <option value={32}>32-Bit Float</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="ptDashSampleRate" className="block text-xs font-semibold text-zinc-200 mb-1">
                      Sample Rate
                    </label>
                    <select
                      id="ptDashSampleRate"
                      value={sampleRate}
                      onChange={(e) =>
                        setSampleRate(Number(e.target.value) as 44100 | 48000 | 88200 | 96000 | 192000)
                      }
                      className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums rounded-sm border bg-[#121215] text-zinc-100 focus:outline-none focus:border-[#3a6ea5]"
                      style={{ borderColor: '#444444' }}
                    >
                      <option value={44100}>44.1 kHz</option>
                      <option value={48000}>48 kHz (Default)</option>
                      <option value={88200}>88.2 kHz</option>
                      <option value={96000}>96 kHz</option>
                      <option value={192000}>192 kHz</option>
                    </select>
                  </div>
                </div>

                <div className="pt-2 flex items-center gap-2">
                  <button
                    type="submit"
                    disabled={busy || !driveCheck.connected}
                    className="px-4 py-1.5 text-xs font-semibold rounded-sm bg-[#3a6ea5] hover:bg-[#4880bd] disabled:opacity-50 text-white cursor-pointer flex items-center gap-1.5"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{busy ? 'Creating Session...' : 'Create Saved Session'}</span>
                  </button>
                </div>
              </div>

              {/* Right Column: Live Per-Session Folder Structure Preview */}
              <div
                className="md:col-span-5 rounded-sm border p-3 text-xs space-y-2"
                style={{ background: '#161619', borderColor: '#3a3a3e' }}
              >
                <div className="font-semibold text-zinc-200 flex items-center gap-1.5">
                  <HardDrive className="w-3.5 h-3.5 text-[#528bcc]" />
                  <span>Self-Contained Session Folder</span>
                </div>
                <div className="font-mono text-[11px] text-sky-300 break-all bg-[#101012] p-1.5 rounded-sm border border-[#2f2f35]">
                  {previewFolder}\
                </div>
                <ul className="space-y-0.5 font-mono text-[11px] text-zinc-400">
                  <li className="text-zinc-200">
                    &#9500;&#9472; {(sessionName.trim() || 'Dark Knight')}.aisong
                  </li>
                  {SESSION_SUBFOLDERS.map((sf, idx) => (
                    <li key={sf}>
                      {idx === SESSION_SUBFOLDERS.length - 1 ? '\u2514\u2500' : '\u251C\u2500'} {sf}/
                    </li>
                  ))}
                </ul>
                <p className="text-[11px] text-zinc-500 leading-snug">
                  All relative paths only. Copy this folder to any drive and reopen seamlessly.
                </p>
              </div>
            </form>
          )}

          {tab === 'recent' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs text-zinc-400">
                  Mouse-wheel scrollable recent sessions ({recentSessions.length})
                </span>
                <button
                  type="button"
                  onClick={onRefreshRecent}
                  className="px-2.5 py-1 text-xs rounded-sm border border-[#444444] bg-[#2b2b2b] hover:bg-[#38383d] text-zinc-200 flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>Refresh Drive Status</span>
                </button>
              </div>

              <div
                className="max-h-[290px] overflow-y-auto rounded-sm border divide-y"
                style={{ background: '#141417', borderColor: '#3a3a3e' }}
              >
                {recentSessions.length === 0 ? (
                  <div className="p-6 text-center text-xs text-zinc-500">
                    No saved sessions yet. Create one in the Create tab or open Blank Session below.
                  </div>
                ) : (
                  recentSessions.map((entry) => {
                    const isReady = entry.status === 'Ready';
                    return (
                      <div
                        key={entry.sessionId}
                        className="p-2.5 flex items-center justify-between gap-3 hover:bg-[#242429]"
                        style={{ borderColor: '#2c2c32' }}
                      >
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-bold text-zinc-100 truncate">
                              {entry.sessionName}
                            </span>
                            <span
                              className={`px-1.5 py-0.5 text-[10px] font-mono rounded-sm border ${
                                isReady
                                  ? 'border-emerald-700/70 bg-emerald-950/40 text-emerald-300'
                                  : 'border-amber-700/70 bg-amber-950/40 text-amber-300'
                              }`}
                            >
                              {entry.status}
                            </span>
                          </div>
                          <div className="text-[11px] font-mono text-zinc-400 truncate">
                            {entry.folderPath}
                          </div>
                          <div className="text-[10px] font-mono tabular-nums text-zinc-500">
                            {entry.bitDepth}-bit &middot; {(entry.sampleRate / 1000).toFixed(1).replace(/\.0$/, '')} kHz &middot; Saved {new Date(entry.updatedAt).toLocaleString()}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={!isReady || busy}
                            onClick={async () => {
                              setBusy(true);
                              setLocalError(null);
                              try {
                                await onOpenRecent(entry.sessionId);
                              } catch (err) {
                                setLocalError(err instanceof Error ? err.message : String(err));
                              } finally {
                                setBusy(false);
                              }
                            }}
                            className="px-3 py-1 text-xs font-semibold rounded-sm bg-[#3a6ea5] hover:bg-[#4880bd] disabled:opacity-40 text-white cursor-pointer"
                          >
                            Open
                          </button>
                          <button
                            type="button"
                            onClick={() => onRemoveRecent(entry.sessionId)}
                            title="Remove from Recent list"
                            aria-label={`Remove ${entry.sessionName} from recent list`}
                            className="p-1.5 rounded-sm border border-[#444444] bg-[#2b2b2b] hover:bg-red-950/60 hover:border-red-700 text-zinc-400 hover:text-red-300 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}

          {tab === 'open' && (
            <div className="space-y-4">
              <div
                className="p-5 rounded-sm border border-dashed text-center space-y-2.5"
                style={{ background: '#141417', borderColor: '#55555e' }}
              >
                <FolderOpen className="w-7 h-7 text-[#528bcc] mx-auto" />
                <div className="text-xs font-semibold text-zinc-200">
                  Open an existing <code className="text-sky-300">&lt;SessionName&gt;.aisong</code> file from disk
                </div>
                <p className="text-[11px] text-zinc-400 max-w-md mx-auto">
                  Select any portable <code>.aisong</code> manifest file from Windows, external USB drives, or exported backups.
                </p>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".aisong,.json"
                  className="hidden"
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    e.target.value = '';
                    if (!f) return;
                    setBusy(true);
                    setLocalError(null);
                    try {
                      await onImportAisongFile(f);
                    } catch (err) {
                      setLocalError(err instanceof Error ? err.message : String(err));
                    } finally {
                      setBusy(false);
                    }
                  }}
                />
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => fileInputRef.current?.click()}
                  className="px-4 py-1.5 text-xs font-semibold rounded-sm bg-[#3a6ea5] hover:bg-[#4880bd] text-white cursor-pointer"
                >
                  Browse .aisong File...
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Footer: Blank Session Option */}
        <div
          className="px-4 py-2.5 border-t flex flex-wrap items-center justify-between gap-3 shrink-0"
          style={{ background: '#252529', borderColor: '#444444' }}
        >
          <div className="text-[11px] text-zinc-400">
            Start right away in scratch memory &mdash; press <kbd className="px-1 py-0.5 rounded-sm bg-[#161619] border border-[#444] font-mono text-zinc-200">Ctrl+S</kbd> anytime to save into a full session folder.
          </div>
          <button
            type="button"
            onClick={onOpenBlankSession}
            className="px-3.5 py-1.5 text-xs font-semibold rounded-sm border border-[#55555d] bg-[#2e2e33] hover:bg-[#3a6ea5] hover:border-[#528bcc] hover:text-white text-zinc-100 cursor-pointer"
          >
            Open Blank Session (Unsaved)
          </button>
        </div>
      </div>
    </div>
  );
};

interface SaveSessionModalProps {
  open: boolean;
  mode: 'save_blank' | 'save_as';
  defaultTitle: string;
  defaultSaveRoot: string;
  defaultBitDepth: 16 | 24 | 32;
  defaultSampleRate: 44100 | 48000 | 88200 | 96000 | 192000;
  onClose: () => void;
  onConfirmSave: (params: {
    sessionName: string;
    saveRoot: string;
    bitDepth: 16 | 24 | 32;
    sampleRate: 44100 | 48000 | 88200 | 96000 | 192000;
  }) => Promise<void>;
}

export const SaveSessionModal: React.FC<SaveSessionModalProps> = ({
  open,
  mode,
  defaultTitle,
  defaultSaveRoot,
  defaultBitDepth,
  defaultSampleRate,
  onClose,
  onConfirmSave,
}) => {
  const [name, setName] = useState(defaultTitle);
  const [root, setRoot] = useState(defaultSaveRoot || 'E:\\');
  const [bitDepth, setBitDepth] = useState<16 | 24 | 32>(defaultBitDepth);
  const [sampleRate, setSampleRate] = useState<44100 | 48000 | 88200 | 96000 | 192000>(defaultSampleRate);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setName(defaultTitle && defaultTitle !== 'Untitled (Unsaved)' ? defaultTitle : '');
      setRoot(defaultSaveRoot || getSessionPreferences().lastSaveRoot || 'E:\\');
      setBitDepth(defaultBitDepth);
      setSampleRate(defaultSampleRate);
      setErr(null);
    }
  }, [open, defaultTitle, defaultSaveRoot, defaultBitDepth, defaultSampleRate]);

  if (!open) return null;

  const targetPath = joinSessionFolderPath(root || 'E:\\', name.trim() || 'My Song Session');

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={mode === 'save_as' ? 'Save Session As' : 'Save Blank Session'}
      className="fixed inset-0 flex items-center justify-center p-4 bg-black/75"
      style={{ zIndex: 11050 }}
    >
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const clean = name.trim();
          if (!clean) {
            setErr('Please enter a Session Title.');
            return;
          }
          setBusy(true);
          setErr(null);
          try {
            await onConfirmSave({ sessionName: clean, saveRoot: root.trim() || 'E:\\', bitDepth, sampleRate });
          } catch (ex) {
            setErr(ex instanceof Error ? ex.message : String(ex));
          } finally {
            setBusy(false);
          }
        }}
        className="w-full max-w-md rounded-sm border shadow-2xl overflow-hidden"
        style={{ background: '#1e1e21', borderColor: '#444444', color: '#e6e7eb' }}
      >
        <div
          className="px-4 py-2.5 border-b flex items-center justify-between"
          style={{ background: '#2b2b2b', borderColor: '#444444' }}
        >
          <span className="text-xs font-bold flex items-center gap-2">
            <Save className="w-3.5 h-3.5 text-[#528bcc]" />
            {mode === 'save_as' ? 'Save As / Save Copy In...' : 'Save Blank Session to Folder'}
          </span>
          <button type="button" onClick={onClose} className="text-zinc-400 hover:text-white cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3 text-xs">
          {err && (
            <div className="p-2 rounded-sm border border-red-700 bg-red-950/50 text-red-200">{err}</div>
          )}
          <div>
            <label htmlFor="saveModalTitle" className="block font-semibold text-zinc-200 mb-1">
              Session Title
            </label>
            <input
              id="saveModalTitle"
              type="text"
              autoFocus
              placeholder="e.g. Dark Knight"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full px-2.5 py-1.5 rounded-sm border bg-[#121215] text-zinc-100 focus:outline-none focus:border-[#3a6ea5]"
              style={{ borderColor: '#444444' }}
            />
          </div>
          <div>
            <label htmlFor="saveModalRoot" className="block font-semibold text-zinc-200 mb-1">
              Save Location
            </label>
            <input
              id="saveModalRoot"
              type="text"
              value={root}
              onChange={(e) => setRoot(e.target.value)}
              className="w-full px-2.5 py-1.5 rounded-sm border font-mono bg-[#121215] text-zinc-100 focus:outline-none focus:border-[#3a6ea5]"
              style={{ borderColor: '#444444' }}
            />
            <div className="flex flex-wrap gap-1.5 mt-1.5">
              {QUICK_SAVE_ROOTS.map((rt) => (
                <button
                  key={rt.path}
                  type="button"
                  onClick={() => setRoot(rt.path)}
                  className="px-2 py-0.5 text-[11px] rounded-sm border border-[#444444] bg-[#2b2b2b] hover:bg-[#3a3a40] text-zinc-300 cursor-pointer"
                >
                  {rt.path}
                </button>
              ))}
            </div>
          </div>
          <div className="p-2 rounded-sm border bg-[#141417] border-[#333338] font-mono text-[11px] text-sky-300 break-all">
            Creates: {targetPath}\ ({SESSION_SUBFOLDERS.length} subfolders + .aisong)
          </div>
        </div>

        <div
          className="px-4 py-2.5 border-t flex justify-end gap-2"
          style={{ background: '#252529', borderColor: '#444444' }}
        >
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1 text-xs rounded-sm border border-[#444444] bg-[#2b2b2b] text-zinc-300 hover:text-white cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy}
            className="px-4 py-1 text-xs font-semibold rounded-sm bg-[#3a6ea5] hover:bg-[#4880bd] text-white cursor-pointer"
          >
            {busy ? 'Saving...' : 'Save Session'}
          </button>
        </div>
      </form>
    </div>
  );
};

interface VirtualFolderInspectorModalProps {
  open: boolean;
  record: CloudSessionRecord;
  onClose: () => void;
  onDeleteAiDataTest: () => Promise<void>;
  onDownloadAisong: () => void;
}

export const VirtualFolderInspectorModal: React.FC<VirtualFolderInspectorModalProps> = ({
  open,
  record,
  onClose,
  onDeleteAiDataTest,
  onDownloadAisong,
}) => {
  const [selectedFolder, setSelectedFolder] = useState<string>('ALL');
  if (!open) return null;

  const isBlank = record.mode === 'blank';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Current Session Folder Inspector"
      className="fixed inset-0 flex items-center justify-center p-4 bg-black/75"
      style={{ zIndex: 11050 }}
    >
      <div
        className="w-full max-w-3xl max-h-[85vh] rounded-sm border shadow-2xl flex flex-col overflow-hidden"
        style={{ background: '#1e1e21', borderColor: '#444444', color: '#e6e7eb' }}
      >
        <div
          className="px-4 py-2.5 border-b flex items-center justify-between shrink-0"
          style={{ background: '#2b2b2b', borderColor: '#444444' }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <HardDrive className="w-4 h-4 text-[#528bcc] shrink-0" />
            <span className="text-xs font-bold truncate">
              Session Folder: {isBlank ? 'Untitled (Unsaved scratch)' : record.folderPath}
            </span>
          </div>
          <button type="button" onClick={onClose} className="text-zinc-400 hover:text-white cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 flex-1 overflow-y-auto grid grid-cols-1 md:grid-cols-12 gap-3 text-xs">
          <div className="md:col-span-4 space-y-1">
            <button
              type="button"
              onClick={() => setSelectedFolder('ALL')}
              className={`w-full text-left px-2.5 py-1.5 rounded-sm border font-mono text-[11px] cursor-pointer ${
                selectedFolder === 'ALL'
                  ? 'bg-[#3a6ea5] border-[#528bcc] text-white'
                  : 'bg-[#252529] border-[#38383f] text-zinc-300'
              }`}
            >
              {record.manifest.manifestFilename} (v3)
            </button>
            {SESSION_SUBFOLDERS.map((sf) => {
              const count = record.manifest.subfolders[sf]?.length || 0;
              return (
                <button
                  key={sf}
                  type="button"
                  onClick={() => setSelectedFolder(sf)}
                  className={`w-full text-left px-2.5 py-1.5 rounded-sm border flex items-center justify-between cursor-pointer ${
                    selectedFolder === sf
                      ? 'bg-[#3a6ea5] border-[#528bcc] text-white'
                      : 'bg-[#17171a] border-[#303036] text-zinc-300 hover:bg-[#252529]'
                  }`}
                >
                  <span className="truncate">{sf}/</span>
                  <span className="font-mono tabular-nums text-[10px] opacity-80">{count}</span>
                </button>
              );
            })}
          </div>

          <div
            className="md:col-span-8 rounded-sm border p-3 overflow-y-auto max-h-[380px] space-y-2"
            style={{ background: '#141417', borderColor: '#33333a' }}
          >
            {selectedFolder === 'ALL' ? (
              <>
                <div className="flex items-center justify-between border-b border-[#2e2e35] pb-1.5">
                  <span className="font-mono font-semibold text-sky-300">
                    {record.manifest.manifestFilename} (schema_version: {record.manifest.schema_version})
                  </span>
                  <button
                    type="button"
                    onClick={onDownloadAisong}
                    className="px-2.5 py-1 rounded-sm bg-[#3a6ea5] hover:bg-[#4880bd] text-white text-[11px] cursor-pointer"
                  >
                    Download .aisong
                  </button>
                </div>
                <pre className="text-[11px] font-mono text-zinc-300 whitespace-pre-wrap break-all">
                  {JSON.stringify(
                    {
                      schema_version: record.manifest.schema_version,
                      sessionName: record.manifest.sessionName,
                      folderPath: record.manifest.folderPath || '(unsaved blank scratch)',
                      bitDepth: record.manifest.bitDepth,
                      sampleRate: record.manifest.sampleRate,
                      songSetup: record.manifest.songSetup,
                      mainInstrumental: {
                        name: record.manifest.mainInstrumental.name,
                        relativePath: record.manifest.mainInstrumental.relativePath,
                      },
                      audioReferences: record.manifest.audioReferences.map((a) => a.relativePath),
                      imageReferences: record.manifest.imageReferences.map((im) => im.relativePath),
                      bpmAndKey: record.manifest.bpmAndKey,
                      aiDataRef: record.manifest.aiDataRef,
                      backupsCount: record.backups.length,
                    },
                    null,
                    2
                  )}
                </pre>
              </>
            ) : (
              <div className="space-y-2">
                <div className="flex items-center justify-between border-b border-[#2e2e35] pb-1.5">
                  <span className="font-semibold text-zinc-200">{selectedFolder}/</span>
                  {selectedFolder === 'AI Data' && (
                    <button
                      type="button"
                      onClick={onDeleteAiDataTest}
                      className="px-2 py-0.5 text-[11px] rounded-sm border border-amber-700/70 bg-amber-950/50 text-amber-200 hover:bg-amber-900/60 cursor-pointer"
                    >
                      Simulate Delete AI Data/
                    </button>
                  )}
                </div>
                {(record.manifest.subfolders[selectedFolder as keyof typeof record.manifest.subfolders] || [])
                  .length === 0 ? (
                  <div className="text-zinc-500 text-xs py-4">Empty folder (ready for session assets).</div>
                ) : (
                  (record.manifest.subfolders[selectedFolder as keyof typeof record.manifest.subfolders] || []).map(
                    (f) => (
                      <div
                        key={f.relativePath}
                        className="p-2 rounded-sm border border-[#2c2c33] bg-[#1a1a1f] space-y-1"
                      >
                        <div className="flex items-center justify-between font-mono text-[11px]">
                          <span className="text-zinc-100 flex items-center gap-1.5">
                            <FileText className="w-3 h-3 text-sky-400" />
                            {f.relativePath}
                          </span>
                          <span className="text-zinc-500 tabular-nums">{f.sizeBytes} bytes</span>
                        </div>
                        {typeof f.textContent === 'string' && f.textContent.length > 0 && (
                          <pre className="text-[10px] font-mono text-zinc-400 max-h-28 overflow-y-auto whitespace-pre-wrap bg-[#111114] p-1.5 rounded-sm">
                            {f.textContent.slice(0, 800)}
                          </pre>
                        )}
                      </div>
                    )
                  )
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

interface SessionPrefsModalProps {
  open: boolean;
  defaultSaveRoot: string;
  autoSaveEnabled: boolean;
  onClose: () => void;
  onSavePrefs: (prefs: { lastSaveRoot: string; autoSaveEnabled: boolean }) => void;
}

export const SessionPrefsModal: React.FC<SessionPrefsModalProps> = ({
  open,
  defaultSaveRoot,
  autoSaveEnabled,
  onClose,
  onSavePrefs,
}) => {
  const [root, setRoot] = useState(defaultSaveRoot);
  const [autoSave, setAutoSave] = useState(autoSaveEnabled);

  useEffect(() => {
    if (open) {
      setRoot(defaultSaveRoot);
      setAutoSave(autoSaveEnabled);
    }
  }, [open, defaultSaveRoot, autoSaveEnabled]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Session Preferences"
      className="fixed inset-0 flex items-center justify-center p-4 bg-black/75"
      style={{ zIndex: 11050 }}
    >
      <div
        className="w-full max-w-md rounded-sm border shadow-2xl overflow-hidden"
        style={{ background: '#1e1e21', borderColor: '#444444', color: '#e6e7eb' }}
      >
        <div
          className="px-4 py-2.5 border-b flex items-center justify-between"
          style={{ background: '#2b2b2b', borderColor: '#444444' }}
        >
          <span className="text-xs font-bold flex items-center gap-2">
            <Sparkles className="w-3.5 h-3.5 text-[#528bcc]" />
            Session &amp; Lyrics Preferences
          </span>
          <button type="button" onClick={onClose} className="text-zinc-400 hover:text-white cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-4 space-y-3 text-xs">
          <div>
            <label htmlFor="prefDefaultRoot" className="block font-semibold text-zinc-200 mb-1">
              Default Session Save Location
            </label>
            <input
              id="prefDefaultRoot"
              type="text"
              value={root}
              onChange={(e) => setRoot(e.target.value)}
              className="w-full px-2.5 py-1.5 rounded-sm border font-mono bg-[#121215] text-zinc-100"
              style={{ borderColor: '#444444' }}
            />
          </div>
          <label className="flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={autoSave}
              onChange={(e) => setAutoSave(e.target.checked)}
              className="accent-[#3a6ea5]"
            />
            <span>Enable Real-Time Atomic Auto-Save &amp; Rolling Backups (max 10)</span>
          </label>
        </div>
        <div
          className="px-4 py-2.5 border-t flex justify-end gap-2"
          style={{ background: '#252529', borderColor: '#444444' }}
        >
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1 text-xs rounded-sm border border-[#444444] bg-[#2b2b2b] text-zinc-300 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => {
              onSavePrefs({ lastSaveRoot: root.trim() || 'E:\\', autoSaveEnabled: autoSave });
              onClose();
            }}
            className="px-4 py-1 text-xs font-semibold rounded-sm bg-[#3a6ea5] hover:bg-[#4880bd] text-white cursor-pointer"
          >
            Save Preferences
          </button>
        </div>
      </div>
    </div>
  );
};

export const ShortcutsHelpModal: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => {
  if (!open) return null;
  const rows = [
    ['Ctrl+S', 'Global Save anywhere (Lyrics, Studio DAW, Setup); prompts Save dialog for Blank session'],
    ['Ctrl+Shift+S', 'Save As / Save Copy In... to a new session folder'],
    ['Ctrl+N', 'Open Startup Dashboard -> Create New Session'],
    ['Ctrl+O', 'Open Startup Dashboard -> Open Session / Recent'],
    ['Ctrl+H', 'Toggle Find & Replace inside Lyrics workspace'],
    ['Ctrl+Z / Ctrl+Y', 'Undo / Redo inside Lyrics or Studio DAW'],
    ['Ctrl+1 / 2 / 3', 'Switch Startup Dashboard tabs (Create / Recent / Open)'],
    ['Space (DAW)', 'Start / Stop Studio DAW transport'],
    ['Ctrl+= (DAW)', 'Toggle Pro Tools Edit / Mix Window'],
  ];
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Keyboard Shortcuts Guide"
      className="fixed inset-0 flex items-center justify-center p-4 bg-black/75"
      style={{ zIndex: 11050 }}
    >
      <div
        className="w-full max-w-lg rounded-sm border shadow-2xl overflow-hidden"
        style={{ background: '#1e1e21', borderColor: '#444444', color: '#e6e7eb' }}
      >
        <div
          className="px-4 py-2.5 border-b flex items-center justify-between"
          style={{ background: '#2b2b2b', borderColor: '#444444' }}
        >
          <span className="text-xs font-bold flex items-center gap-2">
            <Keyboard className="w-3.5 h-3.5 text-[#528bcc]" />
            Keyboard Shortcuts Guide
          </span>
          <button type="button" onClick={onClose} className="text-zinc-400 hover:text-white cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-4 space-y-1.5 text-xs">
          {rows.map(([k, desc]) => (
            <div key={k} className="flex items-start justify-between gap-4 py-1 border-b border-[#2b2b30]">
              <kbd className="px-1.5 py-0.5 rounded-sm bg-[#121215] border border-[#444] font-mono text-[11px] text-sky-300 shrink-0">
                {k}
              </kbd>
              <span className="text-zinc-300 text-right">{desc}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

export const GlobalSaveToastBanner: React.FC<{ message: string | null }> = ({ message }) => {
  if (!message) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-4 right-4 px-3.5 py-2 rounded-sm border shadow-2xl text-xs font-medium flex items-center gap-2"
      style={{
        zIndex: 12000,
        background: '#1e2733',
        borderColor: '#3a6ea5',
        color: '#e6f0fa',
      }}
    >
      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
      <span>{message}</span>
    </div>
  );
};
