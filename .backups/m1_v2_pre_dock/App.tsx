import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  FileText,
  FolderOpen,
  Lock,
  Pause,
  Play,
  Redo2,
  RotateCcw,
  Unlock,
  X,
} from 'lucide-react';

type MainTab = 'preview' | 'setup' | 'tests' | 'files';

interface BundleFileInfo {
  path: string;
  bytes: number;
}

interface PreviewProject {
  title: string;
  subject: string;
  perspective: string;
  emotionalDirection: string;
  emotionalIntensity: 'Low' | 'Medium' | 'High';
  syllableTarget: number;
  acceptedReferences: string;
  manualBpm: string;
  manualKey: string;
  lyricsText: string;
  lockedLines: string[];
}

const INITIAL_PREVIEW: PreviewProject = {
  title: 'Late Train Home',
  subject: 'Leaving a noisy city after midnight',
  perspective: 'First person (I)',
  emotionalDirection: 'Tired clarity to quiet relief',
  emotionalIntensity: 'Medium',
  syllableTarget: 8,
  acceptedReferences: '',
  manualBpm: '',
  manualKey: '',
  lyricsText:
    '[Verse 1]\nSodium lamps on wet concrete\nLast train hums beneath my feet\n\n[Chorus]\n',
  lockedLines: ['Sodium lamps on wet concrete'],
};

const DOWNLOAD_ITEMS = [
  {
    name: 'Portable Python 3.12 (Windows x86_64)',
    pattern: 'cpython-3.12.*-x86_64-pc-windows-msvc-install_only.tar.gz',
    url: 'https://github.com/astral-sh/python-build-standalone/releases',
    downloadSize: '~28 MB',
    installedSize: '~90 MB',
    license: 'PSF-2.0',
    purpose: 'Self-contained 64-bit Python 3.12 runtime on D:\\SongwriterAI\\runtime\\python.',
    requiredM1: true,
  },
  {
    name: 'llama.cpp Windows x64 CPU (Pinned b12628)',
    pattern: 'llama-b12628-bin-win-cpu-x64.zip',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b12628/llama-b12628-bin-win-cpu-x64.zip',
    downloadSize: '~35 MB',
    installedSize: '~85 MB',
    license: 'MIT',
    purpose: 'Pinned Windows x64 CPU llama-server.exe process bound to 127.0.0.1.',
    requiredM1: true,
  },
  {
    name: 'Qwen3-4B Q4_K_M GGUF Weights',
    pattern: 'Qwen3-4B-Q4_K_M.gguf',
    url: 'https://huggingface.co/Qwen/Qwen3-4B-GGUF/resolve/main/Qwen3-4B-Q4_K_M.gguf',
    downloadSize: '~2.50 GB',
    installedSize: '~2.50 GB (~3.5-5.5 GB RAM)',
    license: 'Apache-2.0',
    purpose: 'Default offline lyric generation model (CPU-first; avoids 3 GB GTX 1060 VRAM overflow).',
    requiredM1: true,
  },
  {
    name: 'FFmpeg Essentials Windows x64',
    pattern: 'ffmpeg-release-essentials.zip',
    url: 'https://www.gyan.dev/ffmpeg/builds/',
    downloadSize: '~85 MB',
    installedSize: '~140 MB',
    license: 'GPL-3.0',
    purpose: 'Optional in Milestone 1; required in Milestone 2 for BPM/key & audio analysis.',
    requiredM1: false,
  },
];

const TEST_LEDGER = [
  {
    category: '1. Unit Tests',
    scope: 'D: storage & cache env scoping, unified lyricsText/lockedLines save/reopen, instrumental upload/remove/corrupt checks, SHA-256 recorded vs verified status, report redaction',
    status: 'PASS',
    evidence: '6 unit tests passed via python3 -m unittest',
  },
  {
    category: '2. Mocked Interface Tests',
    scope: 'ThreadingHTTPServer + mocked local llama-server bridge, multi-alternative split, /api/source-review export',
    status: 'PASS',
    evidence: '1 end-to-end HTTP bridge test passed in sandbox',
  },
  {
    category: '3. Real Model Integration Tests',
    scope: 'Actual llama-server.exe (b12628) loading Qwen3-4B-Q4_K_M.gguf and generating lyric completions on CPU',
    status: 'NOT RUN',
    evidence: 'Requires Windows PC execution with Qwen3-4B-Q4_K_M.gguf in D:\\SongwriterAI\\models',
  },
  {
    category: '4. Windows Acceptance Tests',
    scope: 'D:\\SongwriterAI writability, zero C: fallback, SETUP.bat / START_APP.bat / CHECK_APP.bat exit codes, disconnected operation',
    status: 'BLOCKED',
    evidence: 'Cloud preview runs on Linux sandbox; skipped cleanly in test_windows_acceptance.py',
  },
  {
    category: '5. Human Writing-Quality Review',
    scope: 'Singability, rhyme adherence, section structure, and lyric naturalness with your real instrumental',
    status: 'NOT RUN',
    evidence: 'Awaits your hands-on evaluation on Windows',
  },
];

function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export default function App() {
  const [activeTab, setActiveTab] = useState<MainTab>('preview');
  const [bundleFiles, setBundleFiles] = useState<BundleFileInfo[]>([]);
  const [selectedFile, setSelectedFile] = useState<string>('SETUP.bat');
  const [selectedContent, setSelectedContent] = useState<string>('');
  const [fileLoading, setFileLoading] = useState<boolean>(false);
  const [copiedPath, setCopiedPath] = useState<boolean>(false);
  const [diagCopied, setDiagCopied] = useState<boolean>(false);

  // Studio preview state (Suno Create -> Lyrics inspired, dark mode only)
  const [preview, setPreview] = useState<PreviewProject>(INITIAL_PREVIEW);
  const [undoStack, setUndoStack] = useState<{ lyricsText: string; lockedLines: string[] }[]>([]);
  const [redoStack, setRedoStack] = useState<{ lyricsText: string; lockedLines: string[] }[]>([]);
  const [numAlternatives, setNumAlternatives] = useState<number>(1);
  const [aiRequest, setAiRequest] = useState<string>('');
  const [previewAiNotice, setPreviewAiNotice] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState<'none' | 'setup' | 'cowriter'>('none');

  // Audio player state
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [audioName, setAudioName] = useState<string>('No instrumental loaded');
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [duration, setDuration] = useState<number>(0);
  const [volume, setVolume] = useState<number>(0.9);
  const [loopA, setLoopA] = useState<number | null>(null);
  const [loopB, setLoopB] = useState<number | null>(null);
  const [loopActive, setLoopActive] = useState<boolean>(false);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const lyricsRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    fetch('/api/bundle-manifest')
      .then((r) => r.json())
      .then((data) => {
        if (Array.isArray(data.files)) {
          setBundleFiles(data.files);
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (activeTab !== 'files' || !selectedFile) return;
    setFileLoading(true);
    fetch(`/api/file?path=${encodeURIComponent(selectedFile)}`)
      .then((r) => r.json())
      .then((data) => setSelectedContent(data.content || ''))
      .catch(() => setSelectedContent('Unable to load file content.'))
      .finally(() => setFileLoading(false));
  }, [activeTab, selectedFile]);

  useEffect(() => {
    return () => {
      if (audioUrl) URL.revokeObjectURL(audioUrl);
    };
  }, [audioUrl]);

  const totalBundleKb = useMemo(() => {
    const sum = bundleFiles.reduce((acc, f) => acc + f.bytes, 0);
    return (sum / 1024).toFixed(1);
  }, [bundleFiles]);

  const pushHistory = (curr: PreviewProject) => {
    setUndoStack((prev) => [...prev.slice(-39), { lyricsText: curr.lyricsText, lockedLines: [...curr.lockedLines] }]);
    setRedoStack([]);
  };

  const handleUndo = () => {
    if (undoStack.length === 0) return;
    const prev = undoStack[undoStack.length - 1];
    setRedoStack((r) => [...r, { lyricsText: preview.lyricsText, lockedLines: [...preview.lockedLines] }]);
    setUndoStack((u) => u.slice(0, -1));
    setPreview((p) => ({ ...p, lyricsText: prev.lyricsText, lockedLines: prev.lockedLines }));
  };

  const handleRedo = () => {
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    setUndoStack((u) => [...u, { lyricsText: preview.lyricsText, lockedLines: [...preview.lockedLines] }]);
    setRedoStack((r) => r.slice(0, -1));
    setPreview((p) => ({ ...p, lyricsText: next.lyricsText, lockedLines: next.lockedLines }));
  };

  const insertSectionTag = (tag: string) => {
    const ta = lyricsRef.current;
    const text = preview.lyricsText;
    const existingCount = (text.match(new RegExp(`\\[${tag}(?:\\s+\\d+)?\\]`, 'gi')) || []).length;
    const label = tag === 'Verse' || tag === 'Hook' ? `[${tag} ${existingCount + 1}]` : `[${tag}]`;
    const pos = ta?.selectionStart ?? text.length;
    const before = text.slice(0, pos);
    const after = text.slice(pos);
    const prefix = before.length === 0 ? '' : before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
    const nextText = `${before}${prefix}${label}\n${after}`;
    pushHistory(preview);
    setPreview({ ...preview, lyricsText: nextText });
  };

  const lockSelectedLines = () => {
    const ta = lyricsRef.current;
    const text = preview.lyricsText;
    const start = ta?.selectionStart ?? 0;
    const end = ta?.selectionEnd ?? 0;
    if (!text.trim()) return;
    const lineStart = text.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
    let lineEnd = text.indexOf('\n', end);
    if (lineEnd === -1) lineEnd = text.length;
    const chosen = text
      .slice(lineStart, lineEnd)
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !/^\[.+\]$/.test(l));
    if (!chosen.length) return;
    pushHistory(preview);
    const merged = Array.from(new Set([...preview.lockedLines, ...chosen]));
    setPreview({ ...preview, lockedLines: merged });
  };

  const handleAudioPick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    setAudioUrl(URL.createObjectURL(file));
    setAudioName(file.name);
    setIsPlaying(false);
    setCurrentTime(0);
    setLoopA(null);
    setLoopB(null);
    setLoopActive(false);
    e.target.value = '';
  };

  const handleRemoveAudio = () => {
    if (audioRef.current) audioRef.current.pause();
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    setAudioUrl(null);
    setAudioName('No instrumental loaded');
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setLoopA(null);
    setLoopB(null);
    setLoopActive(false);
  };

  const handleExportPreviewTxt = () => {
    const content = [
      preview.title || 'Untitled Song',
      '='.repeat((preview.title || 'Untitled Song').length),
      '',
      preview.lyricsText.trim(),
      '',
    ].join('\n');
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(preview.title || 'lyrics').replace(/[^a-z0-9_-]+/gi, '_')}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const cloudDiagnosticReport = useMemo(() => {
    return [
      'SongwriterAI Diagnostic Report (AI Studio Cloud Preview)',
      `Bundle Files: ${bundleFiles.length} (${totalBundleKb} KB)`,
      'Environment : Cloud Linux Sandbox (NOT Windows 11 target PC)',
      'Windows D:\\ : NOT RUN / BLOCKED in cloud preview',
      'Local LLM   : NOT RUN (requires Windows 127.0.0.1 + Qwen3-4B-Q4_K_M.gguf)',
      '',
      'Sandbox Checks:',
      ...TEST_LEDGER.map((t) => `  - ${t.category}: [${t.status}] ${t.evidence}`),
      '',
      'Note: Private lyrics and user audio filenames are excluded from this report.',
    ].join('\n');
  }, [bundleFiles.length, totalBundleKb]);

  const copyDiagnosticReport = async () => {
    await navigator.clipboard.writeText(cloudDiagnosticReport);
    setDiagCopied(true);
    setTimeout(() => setDiagCopied(false), 1800);
  };

  const copyFileContent = async () => {
    await navigator.clipboard.writeText(selectedContent);
    setCopiedPath(true);
    setTimeout(() => setCopiedPath(false), 1800);
  };

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-50 flex flex-col">
      {/* Minimal Dark Monochrome Top Bar */}
      <header className="h-12 border-b border-zinc-800 bg-zinc-900 px-4 flex items-center justify-between gap-6 shrink-0">
        <div className="flex items-center gap-4 min-w-0">
          <span className="text-sm font-bold tracking-tight text-zinc-50 whitespace-nowrap">
            AI Songwriter Studio
          </span>
          <nav className="flex items-center gap-1 overflow-x-auto">
            {(
              [
                ['preview', 'Studio Preview'],
                ['setup', 'Setup & Downloads'],
                ['tests', 'Tests & Diagnostics'],
                ['files', 'Source Files'],
              ] as [MainTab, string][]
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                className={`px-2.5 py-1 text-xs font-semibold rounded whitespace-nowrap cursor-pointer ${
                  activeTab === id
                    ? 'bg-zinc-800 text-zinc-50 border border-zinc-700'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {label}
              </button>
            ))}
          </nav>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <a
            href="/api/export-source-review"
            className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-zinc-200 bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 rounded whitespace-nowrap"
          >
            <FileText className="w-3.5 h-3.5" />
            <span>Source Review (.txt)</span>
          </a>
          <a
            href="/api/download-bundle"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-zinc-950 bg-zinc-100 hover:bg-zinc-200 rounded whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Download Bundle (.zip)</span>
          </a>
        </div>
      </header>

      {/* Honest Cloud Preview Boundary Strip */}
      <div className="border-b border-zinc-800 bg-zinc-900/60 px-4 py-1.5 text-xs text-zinc-400 flex flex-wrap items-center justify-between gap-2">
        <span>
          <strong className="text-zinc-200">Cloud Preview:</strong> Local Windows{' '}
          <code className="text-zinc-300">127.0.0.1</code> backend and{' '}
          <code className="text-zinc-300">D:\SongwriterAI</code> are disconnected here. No cloud AI or fake output is substituted.
        </span>
        <span className="font-mono tabular-nums text-[11px] text-zinc-500">
          Target: Win 11 x64 · i7-8700 · 32 GB RAM · D:\SongwriterAI
        </span>
      </div>

      {/* TAB 1: STUDIO PREVIEW (Suno Create -> Lyrics inspired 3-column layout + bottom audio bar) */}
      {activeTab === 'preview' && (
        <div className="flex-1 flex flex-col min-h-0 relative">
          {/* Narrow-screen drawer toggle bar */}
          <div className="lg:hidden flex items-center justify-between px-3 py-2 border-b border-zinc-800 bg-zinc-900">
            <button
              type="button"
              onClick={() => setDrawerOpen(drawerOpen === 'setup' ? 'none' : 'setup')}
              className="px-2.5 py-1 text-xs font-semibold rounded bg-zinc-800 border border-zinc-700 text-zinc-200 cursor-pointer"
            >
              Song Setup
            </button>
            <button
              type="button"
              onClick={() => setDrawerOpen(drawerOpen === 'cowriter' ? 'none' : 'cowriter')}
              className="px-2.5 py-1 text-xs font-semibold rounded bg-zinc-800 border border-zinc-700 text-zinc-200 cursor-pointer"
            >
              AI Co-writer
            </button>
          </div>

          {drawerOpen !== 'none' && (
            <div
              onClick={() => setDrawerOpen('none')}
              className="lg:hidden fixed inset-0 top-12 bg-black/60 z-20"
            />
          )}

          <div className="flex-1 grid grid-cols-1 lg:grid-cols-[270px_minmax(0,1fr)_310px] min-h-0">
            {/* LEFT PANEL: SONG SETUP */}
            <aside
              className={`${
                drawerOpen === 'setup'
                  ? 'fixed left-0 top-12 bottom-14 w-72 z-30 flex'
                  : 'hidden lg:flex'
              } flex-col gap-3.5 bg-zinc-900 border-r border-zinc-800 p-3.5 overflow-y-auto`}
            >
              <div className="lg:hidden flex items-center justify-between pb-2 border-b border-zinc-800">
                <span className="text-xs font-bold text-zinc-100">Song Setup</span>
                <button type="button" onClick={() => setDrawerOpen('none')} className="text-zinc-400 p-1 cursor-pointer">
                  <X className="w-4 h-4" />
                </button>
              </div>

              <label className="block text-[11px] font-semibold text-zinc-400">
                Song Title
                <input
                  type="text"
                  value={preview.title}
                  onChange={(e) => setPreview({ ...preview, title: e.target.value })}
                  className="mt-1 w-full bg-zinc-950 border border-zinc-800 rounded px-2.5 py-1.5 text-xs text-zinc-100 focus:outline-none focus:border-zinc-500"
                />
              </label>

              <div className="pt-2 border-t border-zinc-800 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-zinc-200">Main Instrumental</span>
                  {audioUrl && (
                    <button
                      type="button"
                      onClick={handleRemoveAudio}
                      className="text-[11px] text-zinc-400 hover:text-zinc-100 cursor-pointer"
                    >
                      Remove
                    </button>
                  )}
                </div>
                <label className="flex items-center justify-center gap-1.5 px-2.5 py-2 text-xs font-semibold border border-dashed border-zinc-700 rounded bg-zinc-950 hover:border-zinc-500 cursor-pointer">
                  <FolderOpen className="w-3.5 h-3.5 text-zinc-400" />
                  <span>Upload MP3, WAV, M4A</span>
                  <input type="file" accept=".mp3,.wav,.m4a,audio/*" className="hidden" onChange={handleAudioPick} />
                </label>
                <div className="text-[11px] text-zinc-400 truncate">{audioName}</div>
              </div>

              <div className="pt-2 border-t border-zinc-800 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-zinc-300 font-semibold">BPM &amp; Key</span>
                  <span className="text-[11px] text-zinc-500">Not implemented (M2)</span>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <label className="block text-[11px] text-zinc-400">
                    Manual BPM
                    <input
                      type="text"
                      placeholder="e.g. 92"
                      value={preview.manualBpm}
                      onChange={(e) => setPreview({ ...preview, manualBpm: e.target.value })}
                      className="mt-1 w-full bg-zinc-950 border border-zinc-800 rounded px-2 py-1 text-xs text-zinc-100"
                    />
                  </label>
                  <label className="block text-[11px] text-zinc-400">
                    Manual Key
                    <input
                      type="text"
                      placeholder="e.g. Am"
                      value={preview.manualKey}
                      onChange={(e) => setPreview({ ...preview, manualKey: e.target.value })}
                      className="mt-1 w-full bg-zinc-950 border border-zinc-800 rounded px-2 py-1 text-xs text-zinc-100"
                    />
                  </label>
                </div>
              </div>

              <details className="pt-2 border-t border-zinc-800 text-xs">
                <summary className="cursor-pointer font-semibold text-zinc-300 flex items-center justify-between">
                  <span>Audio References (Max 3)</span>
                  <span className="text-[11px] text-zinc-500 font-normal">Not implemented</span>
                </summary>
                <div className="pt-2 space-y-1.5 text-[11px] text-zinc-500">
                  <div>Reference 1 · Not implemented (Milestone 3)</div>
                  <div>Reference 2 · Not implemented (Milestone 3)</div>
                  <div>Reference 3 · Not implemented (Milestone 3)</div>
                </div>
              </details>

              <details className="pt-2 border-t border-zinc-800 text-xs">
                <summary className="cursor-pointer font-semibold text-zinc-300 flex items-center justify-between">
                  <span>Image Reference</span>
                  <span className="text-[11px] text-zinc-500 font-normal">Not implemented</span>
                </summary>
                <div className="pt-2 text-[11px] text-zinc-500">
                  Image analysis · Not implemented (Milestone 4)
                </div>
              </details>
            </aside>

            {/* CENTER PANEL: DOMINANT LYRICS WORKSPACE */}
            <section className="flex flex-col min-w-0 min-h-0 bg-zinc-950">
              <div className="px-4 py-2 border-b border-zinc-800 bg-zinc-900 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1 flex-wrap">
                  <span className="text-[11px] text-zinc-500 mr-1">Insert:</span>
                  {['Verse', 'Chorus', 'Hook', 'Bridge'].map((tag) => (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => insertSectionTag(tag)}
                      className="px-2 py-1 text-xs font-medium text-zinc-300 hover:text-zinc-50 hover:bg-zinc-800 rounded cursor-pointer"
                    >
                      + [{tag}]
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] text-zinc-500 mr-1">Browser Preview</span>
                  <button
                    type="button"
                    onClick={lockSelectedLines}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold rounded bg-zinc-800 border border-zinc-700 text-zinc-200 hover:border-zinc-500 cursor-pointer"
                  >
                    <Lock className="w-3 h-3" />
                    <span>Lock Selection</span>
                  </button>
                  <button
                    type="button"
                    disabled={undoStack.length === 0}
                    onClick={handleUndo}
                    className="inline-flex items-center gap-1 px-2 py-1 text-xs font-semibold rounded bg-zinc-800 border border-zinc-700 text-zinc-200 disabled:opacity-40 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>Undo</span>
                  </button>
                  <button
                    type="button"
                    disabled={redoStack.length === 0}
                    onClick={handleRedo}
                    className="inline-flex items-center gap-1 px-2 py-1 text-xs font-semibold rounded bg-zinc-800 border border-zinc-700 text-zinc-200 disabled:opacity-40 cursor-pointer"
                  >
                    <Redo2 className="w-3 h-3" />
                    <span>Redo</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleExportPreviewTxt}
                    className="px-2.5 py-1 text-xs font-semibold rounded bg-zinc-100 text-zinc-950 hover:bg-zinc-200 cursor-pointer"
                  >
                    Export .txt
                  </button>
                </div>
              </div>

              <div className="flex-1 p-4 lg:p-6 min-h-[360px] flex flex-col">
                <textarea
                  ref={lyricsRef}
                  value={preview.lyricsText}
                  onChange={(e) => {
                    pushHistory(preview);
                    setPreview({ ...preview, lyricsText: e.target.value });
                  }}
                  placeholder={'[Verse 1]\nWrite your lyrics here...'}
                  className="w-full flex-1 min-h-[340px] resize-none bg-zinc-900 border border-zinc-800 rounded-lg p-5 text-[15px] leading-relaxed text-zinc-100 focus:outline-none focus:border-zinc-600"
                />
              </div>

              {/* Compact Locked Lines Strip */}
              <div className="px-4 lg:px-6 pb-3 space-y-1.5">
                <div className="flex items-center justify-between text-[11px] text-zinc-400">
                  <span>Locked Lines (Protected from AI overwrite)</span>
                  <span className="font-mono tabular-nums">{preview.lockedLines.length} locked</span>
                </div>
                {preview.lockedLines.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {preview.lockedLines.map((line, i) => (
                      <span
                        key={`${line}-${i}`}
                        className="inline-flex items-center gap-2 bg-zinc-900 border border-zinc-800 rounded px-2 py-0.5 text-xs text-zinc-200 max-w-xs"
                      >
                        <span className="truncate">{line}</span>
                        <button
                          type="button"
                          onClick={() => {
                            pushHistory(preview);
                            setPreview({
                              ...preview,
                              lockedLines: preview.lockedLines.filter((_, idx) => idx !== i),
                            });
                          }}
                          className="text-zinc-400 hover:text-zinc-100 cursor-pointer"
                          title="Unlock line"
                        >
                          <Unlock className="w-3 h-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </section>

            {/* RIGHT PANEL: AI CO-WRITER */}
            <aside
              className={`${
                drawerOpen === 'cowriter'
                  ? 'fixed right-0 top-12 bottom-14 w-80 z-30 flex'
                  : 'hidden lg:flex'
              } flex-col gap-3.5 bg-zinc-900 border-l border-zinc-800 p-3.5 overflow-y-auto`}
            >
              <div className="lg:hidden flex items-center justify-between pb-2 border-b border-zinc-800">
                <span className="text-xs font-bold text-zinc-100">AI Co-writer</span>
                <button type="button" onClick={() => setDrawerOpen('none')} className="text-zinc-400 p-1 cursor-pointer">
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="space-y-2 pb-3 border-b border-zinc-800">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-zinc-100">AI Co-writer</span>
                  <span className="text-[11px] text-zinc-500">Disconnected</span>
                </div>

                <label className="block text-[11px] text-zinc-400">
                  What do you want changed or written?
                  <textarea
                    rows={3}
                    value={aiRequest}
                    onChange={(e) => setAiRequest(e.target.value)}
                    placeholder="e.g. Tighten imagery, keep 8 syllables, stay first-person..."
                    className="mt-1 w-full bg-zinc-950 border border-zinc-800 rounded p-2 text-xs text-zinc-100 focus:outline-none focus:border-zinc-500"
                  />
                </label>

                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-zinc-400">Alternatives</span>
                  <div className="inline-flex bg-zinc-950 border border-zinc-800 rounded p-0.5 gap-0.5">
                    {[1, 2, 3].map((n) => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => setNumAlternatives(n)}
                        className={`px-2.5 py-0.5 text-xs font-semibold rounded cursor-pointer ${
                          numAlternatives === n ? 'bg-zinc-100 text-zinc-950' : 'text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        {n}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-1.5 pt-1">
                  {[
                    ['Continue', true],
                    ['Rewrite Selection', false],
                    ['Suggest Rhymes', false],
                    ['Write Hook', false],
                    ['Shorten', false],
                    ['Adjust Emotion', false],
                  ].map(([label, primary]) => (
                    <button
                      key={String(label)}
                      type="button"
                      onClick={() =>
                        setPreviewAiNotice(
                          `Local Windows llama.cpp server is not reachable from AI Studio cloud preview. Export the bundle and run START_APP.bat on D:\\SongwriterAI to run "${label}" with Qwen3-4B.`
                        )
                      }
                      className={`px-2.5 py-1.5 text-xs font-semibold rounded cursor-pointer ${
                        primary
                          ? 'bg-zinc-100 text-zinc-950 hover:bg-zinc-200'
                          : 'bg-zinc-800 text-zinc-200 border border-zinc-700 hover:border-zinc-500'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {previewAiNotice && (
                  <div className="p-2.5 rounded border border-zinc-700 bg-zinc-950 text-[11px] text-zinc-300 leading-relaxed">
                    {previewAiNotice}
                  </div>
                )}
              </div>

              <details className="pb-3 border-b border-zinc-800 text-xs">
                <summary className="cursor-pointer font-semibold text-zinc-200">Song Brief &amp; References</summary>
                <div className="pt-2.5 space-y-2">
                  <label className="block text-[11px] text-zinc-400">
                    Subject
                    <input
                      type="text"
                      value={preview.subject}
                      onChange={(e) => setPreview({ ...preview, subject: e.target.value })}
                      className="mt-1 w-full bg-zinc-950 border border-zinc-800 rounded px-2 py-1 text-xs text-zinc-100"
                    />
                  </label>
                  <label className="block text-[11px] text-zinc-400">
                    Perspective
                    <input
                      type="text"
                      value={preview.perspective}
                      onChange={(e) => setPreview({ ...preview, perspective: e.target.value })}
                      className="mt-1 w-full bg-zinc-950 border border-zinc-800 rounded px-2 py-1 text-xs text-zinc-100"
                    />
                  </label>
                  <label className="block text-[11px] text-zinc-400">
                    Emotional Direction
                    <input
                      type="text"
                      value={preview.emotionalDirection}
                      onChange={(e) => setPreview({ ...preview, emotionalDirection: e.target.value })}
                      className="mt-1 w-full bg-zinc-950 border border-zinc-800 rounded px-2 py-1 text-xs text-zinc-100"
                    />
                  </label>
                </div>
              </details>

              <div className="space-y-1.5">
                <div className="text-xs font-semibold text-zinc-200">Suggestions</div>
                <p className="text-[11px] text-zinc-500">
                  Suggestions stay separate here until you click Insert, Replace Selection, or Dismiss.
                </p>
              </div>
            </aside>
          </div>

          {/* COMPACT BOTTOM INSTRUMENTAL PLAYER */}
          <footer className="h-auto sm:h-14 border-t border-zinc-800 bg-zinc-900 px-4 py-2 flex flex-wrap items-center justify-between gap-4 shrink-0">
            <audio
              ref={audioRef}
              src={audioUrl || undefined}
              onLoadedMetadata={() => {
                if (audioRef.current) setDuration(audioRef.current.duration || 0);
              }}
              onTimeUpdate={() => {
                const a = audioRef.current;
                if (!a) return;
                setCurrentTime(a.currentTime);
                if (loopActive && loopA !== null && loopB !== null && a.currentTime >= loopB) {
                  a.currentTime = loopA;
                }
              }}
              onPlay={() => setIsPlaying(true)}
              onPause={() => setIsPlaying(false)}
            />

            <div className="flex items-center gap-2.5 min-w-[160px] max-w-[230px]">
              <button
                type="button"
                disabled={!audioUrl}
                onClick={() => {
                  if (!audioRef.current) return;
                  if (audioRef.current.paused) audioRef.current.play();
                  else audioRef.current.pause();
                }}
                className="inline-flex items-center gap-1 px-3 py-1 text-xs font-semibold rounded bg-zinc-100 text-zinc-950 disabled:opacity-40 cursor-pointer"
              >
                {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                <span>{isPlaying ? 'Pause' : 'Play'}</span>
              </button>
              <span className="text-xs text-zinc-400 truncate">{audioName}</span>
            </div>

            <div className="flex-1 flex items-center gap-2.5 min-w-[200px] max-w-xl">
              <span className="font-mono tabular-nums text-[11px] text-zinc-400">{formatClock(currentTime)}</span>
              <input
                type="range"
                min={0}
                max={duration || 100}
                step={0.1}
                value={currentTime}
                disabled={!audioUrl}
                onChange={(e) => {
                  const t = Number(e.target.value);
                  if (audioRef.current) audioRef.current.currentTime = t;
                  setCurrentTime(t);
                }}
                className="flex-1 accent-zinc-200"
              />
              <span className="font-mono tabular-nums text-[11px] text-zinc-400">{formatClock(duration)}</span>
            </div>

            <div className="flex items-center gap-3">
              <label className="flex items-center gap-1.5 text-[11px] text-zinc-400">
                <span>Vol</span>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.02}
                  value={volume}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    setVolume(v);
                    if (audioRef.current) audioRef.current.volume = v;
                  }}
                  className="w-16 accent-zinc-200"
                />
              </label>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={!audioUrl}
                  onClick={() => setLoopA(Number(currentTime.toFixed(2)))}
                  className="px-2 py-1 text-[11px] font-semibold rounded text-zinc-300 hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
                >
                  A
                </button>
                <button
                  type="button"
                  disabled={!audioUrl}
                  onClick={() => {
                    const a = loopA ?? 0;
                    if (currentTime > a) {
                      setLoopB(Number(currentTime.toFixed(2)));
                      setLoopActive(true);
                    }
                  }}
                  className="px-2 py-1 text-[11px] font-semibold rounded text-zinc-300 hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
                >
                  B
                </button>
                <button
                  type="button"
                  disabled={!audioUrl || loopA === null || loopB === null}
                  onClick={() => setLoopActive((v) => !v)}
                  className="px-2 py-1 text-[11px] font-semibold rounded bg-zinc-800 border border-zinc-700 text-zinc-200 disabled:opacity-40 cursor-pointer"
                >
                  {loopActive && loopA !== null && loopB !== null
                    ? `Loop ${formatClock(loopA)}-${formatClock(loopB)}`
                    : 'Loop Off'}
                </button>
                <button
                  type="button"
                  disabled={!audioUrl}
                  onClick={() => {
                    setLoopA(null);
                    setLoopB(null);
                    setLoopActive(false);
                  }}
                  className="px-2 py-1 text-[11px] font-semibold rounded text-zinc-400 hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
                >
                  Clear
                </button>
              </div>
            </div>
          </footer>
        </div>
      )}

      {/* TAB 2: SETUP & DOWNLOADS */}
      {activeTab === 'setup' && (
        <main className="max-w-6xl w-full mx-auto px-6 py-8 space-y-6">
          <section className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="lg:col-span-2 bg-zinc-900 border border-zinc-800 rounded-lg p-6 space-y-4">
              <div className="text-xs text-zinc-400">
                Milestone 1 · {bundleFiles.length} files ({totalBundleKb} KB) · Pinned llama.cpp b12628
              </div>
              <h1 className="text-xl font-bold text-zinc-50">
                Offline Windows Setup on D:\SongwriterAI
              </h1>
              <p className="text-sm text-zinc-300 leading-relaxed">
                No unchanged model or runtime files need to be redownloaded if already saved on your phone or PC.
                If you already downloaded <code className="text-zinc-100">Qwen3-4B-Q4_K_M.gguf</code> and{' '}
                <code className="text-zinc-100">cpython-3.12...x86_64-pc-windows-msvc-install_only.tar.gz</code>, keep them
                in <code className="text-zinc-100">D:\SongwriterAI\downloads\</code> and ensure{' '}
                <code className="text-zinc-100">llama-b12628-bin-win-cpu-x64.zip</code> is present before running{' '}
                <code className="text-zinc-100">SETUP.bat</code>.
              </p>
              <div className="flex flex-wrap gap-3">
                <a
                  href="/api/download-bundle"
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-zinc-950 bg-zinc-100 hover:bg-zinc-200 rounded"
                >
                  <Download className="w-4 h-4" />
                  <span>Download Updated Milestone 1 (.zip)</span>
                </a>
                <a
                  href="/api/export-source-review"
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-zinc-200 bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 rounded"
                >
                  <FileText className="w-4 h-4" />
                  <span>Export Plain-Text Source Review (.txt)</span>
                </a>
              </div>
            </div>

            <div className="bg-zinc-900 border border-zinc-800 rounded-lg p-6 space-y-3 text-xs">
              <h2 className="text-sm font-semibold text-zinc-100">Storage &amp; C: Honesty</h2>
              <div className="flex justify-between py-1 border-b border-zinc-800">
                <span className="text-zinc-400">Downloads (3 files)</span>
                <span className="font-mono tabular-nums">~2.56 GB</span>
              </div>
              <div className="flex justify-between py-1 border-b border-zinc-800">
                <span className="text-zinc-400">Installed on D:</span>
                <span className="font-mono tabular-nums">~2.68 GB</span>
              </div>
              <div className="flex justify-between py-1 border-b border-zinc-800">
                <span className="text-zinc-400">Minimum free space checked</span>
                <span className="font-mono tabular-nums text-zinc-100">8.00 GB</span>
              </div>
              <p className="text-zinc-400 leading-relaxed">
                Windows OS pagefile, browser profile/media cache, USB MTP transfer buffers, and hardware drivers still
                touch <code className="text-zinc-200">C:</code>. All application-managed files, caches, and temp directories stay on{' '}
                <code className="text-zinc-200">D:\SongwriterAI</code>.
              </p>
            </div>
          </section>

          <section className="bg-zinc-900 border border-zinc-800 rounded-lg p-6 space-y-4">
            <h2 className="text-sm font-semibold text-zinc-100">
              Pinned Official Phone-to-PC Downloads
            </h2>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-zinc-800 text-zinc-400">
                    <th className="py-2 pr-4">Component</th>
                    <th className="py-2 pr-4">Exact Filename / Pattern</th>
                    <th className="py-2 pr-4">Size</th>
                    <th className="py-2 pr-4">License</th>
                    <th className="py-2">Official Link</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800">
                  {DOWNLOAD_ITEMS.map((item) => (
                    <tr key={item.name}>
                      <td className="py-2.5 pr-4 font-medium text-zinc-100">
                        {item.name}
                        <div className="text-[11px] text-zinc-400 font-normal">{item.purpose}</div>
                      </td>
                      <td className="py-2.5 pr-4 font-mono text-zinc-300">{item.pattern}</td>
                      <td className="py-2.5 pr-4 font-mono tabular-nums text-zinc-300">{item.downloadSize}</td>
                      <td className="py-2.5 pr-4 text-zinc-300">{item.license}</td>
                      <td className="py-2.5">
                        <a
                          href={item.url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-zinc-200 hover:underline whitespace-nowrap"
                        >
                          <span>Open</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </main>
      )}

      {/* TAB 3: TESTS & DIAGNOSTICS */}
      {activeTab === 'tests' && (
        <main className="max-w-6xl w-full mx-auto px-6 py-8 space-y-6">
          <div className="bg-zinc-900 border border-zinc-800 rounded-lg p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h1 className="text-lg font-bold text-zinc-100">Verification Ledger &amp; Diagnostic Report</h1>
                <p className="text-xs text-zinc-400">
                  Unrun Windows checks are marked NOT RUN or BLOCKED. Private lyrics and audio filenames are excluded.
                </p>
              </div>
              <button
                type="button"
                onClick={copyDiagnosticReport}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded bg-zinc-100 text-zinc-950 hover:bg-zinc-200 cursor-pointer"
              >
                {diagCopied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{diagCopied ? 'Copied Report' : 'Copy Diagnostic Report'}</span>
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-zinc-800 text-zinc-400">
                    <th className="py-2 pr-4">Test Tier</th>
                    <th className="py-2 pr-4">Coverage</th>
                    <th className="py-2 pr-4">Status</th>
                    <th className="py-2">Observed Evidence</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800">
                  {TEST_LEDGER.map((row) => (
                    <tr key={row.category}>
                      <td className="py-2.5 pr-4 font-semibold text-zinc-100 whitespace-nowrap">{row.category}</td>
                      <td className="py-2.5 pr-4 text-zinc-300 max-w-md">{row.scope}</td>
                      <td className="py-2.5 pr-4 font-mono font-semibold text-zinc-200 whitespace-nowrap">
                        {row.status}
                      </td>
                      <td className="py-2.5 text-zinc-300">{row.evidence}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="bg-zinc-900 border border-zinc-800 rounded-lg p-6 space-y-2">
            <h2 className="text-sm font-semibold text-zinc-100">Redacted Cloud Diagnostic Preview</h2>
            <pre className="bg-zinc-950 border border-zinc-800 rounded p-4 font-mono text-xs text-zinc-300 whitespace-pre-wrap">
              {cloudDiagnosticReport}
            </pre>
          </div>
        </main>
      )}

      {/* TAB 4: SOURCE FILES */}
      {activeTab === 'files' && (
        <main className="max-w-6xl w-full mx-auto px-6 py-8 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <aside className="lg:col-span-4 bg-zinc-900 border border-zinc-800 rounded-lg p-4 space-y-2">
            <div className="flex items-center justify-between pb-2 border-b border-zinc-800">
              <span className="text-xs font-semibold text-zinc-200">Bundle Files ({bundleFiles.length})</span>
              <a href="/api/export-source-review" className="text-xs text-zinc-300 hover:underline">
                Export All (.txt)
              </a>
            </div>
            <div className="space-y-1 max-h-[540px] overflow-y-auto">
              {bundleFiles.map((f) => (
                <button
                  key={f.path}
                  type="button"
                  onClick={() => setSelectedFile(f.path)}
                  className={`w-full text-left px-2.5 py-1.5 rounded text-xs flex items-center justify-between gap-2 cursor-pointer ${
                    selectedFile === f.path
                      ? 'bg-zinc-800 text-zinc-50 font-semibold'
                      : 'text-zinc-400 hover:bg-zinc-800/50 hover:text-zinc-200'
                  }`}
                >
                  <span className="inline-flex items-center gap-1.5 truncate">
                    <FileCode2 className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate font-mono">{f.path}</span>
                  </span>
                  <span className="font-mono tabular-nums text-[11px] text-zinc-500 shrink-0">
                    {(f.bytes / 1024).toFixed(1)}K
                  </span>
                </button>
              ))}
            </div>
          </aside>

          <section className="lg:col-span-8 bg-zinc-900 border border-zinc-800 rounded-lg p-4 space-y-3">
            <div className="flex items-center justify-between gap-3 pb-2 border-b border-zinc-800">
              <span className="font-mono text-xs font-semibold text-zinc-200">{selectedFile}</span>
              <button
                type="button"
                onClick={copyFileContent}
                className="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-semibold rounded bg-zinc-800 border border-zinc-700 hover:border-zinc-500 cursor-pointer"
              >
                {copiedPath ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedPath ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
            <pre className="bg-zinc-950 border border-zinc-800 rounded p-4 text-xs font-mono text-zinc-200 overflow-x-auto max-h-[540px] leading-relaxed">
              {fileLoading ? 'Loading file...' : selectedContent}
            </pre>
          </section>
        </main>
      )}
    </div>
  );
}
