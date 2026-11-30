import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  FolderOpen,
  Lock,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Trash2,
  Unlock,
} from 'lucide-react';

type MainTab = 'setup' | 'preview' | 'tests' | 'files';

interface BundleFileInfo {
  path: string;
  bytes: number;
}

interface LyricLine {
  id: string;
  text: string;
  locked: boolean;
}

interface LyricSection {
  id: string;
  name: string;
  lines: LyricLine[];
}

interface PreviewProject {
  title: string;
  subject: string;
  perspective: string;
  narrative: string;
  emotionalDirection: string;
  emotionalIntensity: 'Low' | 'Medium' | 'High';
  syllableTarget: number;
  manualBpm: string;
  manualKey: string;
  sections: LyricSection[];
}

const INITIAL_PREVIEW: PreviewProject = {
  title: 'Late Train Home',
  subject: 'Leaving a noisy city after midnight',
  perspective: 'First person (I)',
  narrative: 'Station platform -> quiet ride -> accepting what changed',
  emotionalDirection: 'Tired clarity to quiet relief',
  emotionalIntensity: 'Medium',
  syllableTarget: 8,
  manualBpm: '',
  manualKey: '',
  sections: [
    {
      id: 'v1',
      name: 'Verse 1',
      lines: [
        { id: 'l1', text: 'Sodium lamps on wet concrete', locked: true },
        { id: 'l2', text: 'Last train hums beneath my feet', locked: false },
      ],
    },
    {
      id: 'c1',
      name: 'Chorus',
      lines: [
        { id: 'l3', text: '', locked: false },
      ],
    },
  ],
};

const DOWNLOAD_ITEMS = [
  {
    name: 'Portable Python 3.12 (python-build-standalone)',
    pattern: 'cpython-3.12.*-x86_64-pc-windows-msvc-install_only.tar.gz',
    url: 'https://github.com/astral-sh/python-build-standalone/releases',
    downloadSize: '~28 MB',
    installedSize: '~90 MB',
    license: 'PSF-2.0',
    purpose: 'Self-contained Python 3.12 runtime on D:\\SongwriterAI\\runtime\\python (no C: or registry writes).',
    requiredM1: true,
  },
  {
    name: 'llama.cpp Windows x64 CPU Binaries',
    pattern: 'llama-b*-bin-win-cpu-x64.zip',
    url: 'https://github.com/ggml-org/llama.cpp/releases',
    downloadSize: '~35 MB',
    installedSize: '~85 MB',
    license: 'MIT',
    purpose: 'Runs llama-server.exe on 127.0.0.1 for CPU-first inference (i7-8700 + 32 GB RAM).',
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
    purpose: 'Optional in Milestone 1; required in Milestone 2 for BPM/key & audio signal extraction.',
    requiredM1: false,
  },
];

const TEST_LEDGER = [
  {
    category: '1. Unit Tests',
    scope: 'D: path config, cache env scoping, disk probe, project save/reopen, locked-line preservation, audio header validation, upload size limit, report redaction',
    status: 'PASS',
    evidence: '5 unit test methods passed via python3 -m unittest',
  },
  {
    category: '2. Mocked Interface Tests',
    scope: 'ThreadingHTTPServer + mocked local llama-server HTTP /health and /v1/chat/completions bridge',
    status: 'PASS',
    evidence: '1 end-to-end HTTP bridge test passed in sandbox',
  },
  {
    category: '3. Real Model Integration Tests',
    scope: 'Actual llama-server.exe loading Qwen3-4B-Q4_K_M.gguf and generating lyric completions on CPU',
    status: 'NOT RUN',
    evidence: 'Awaits Windows PC execution with Qwen3-4B-Q4_K_M.gguf in D:\\SongwriterAI\\models',
  },
  {
    category: '4. Windows Acceptance Tests',
    scope: 'D:\\SongwriterAI writability, zero C: fallback, SETUP.bat / START_APP.bat / CHECK_APP.bat, disconnected offline operation',
    status: 'BLOCKED',
    evidence: 'Cloud preview runs on Linux sandbox; skipped cleanly in test_windows_acceptance.py',
  },
  {
    category: '5. Human Writing-Quality Review',
    scope: 'Singability, rhyme adherence, syllable discipline, and lyric naturalness with your real instrumental',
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
  const [activeTab, setActiveTab] = useState<MainTab>('setup');
  const [bundleFiles, setBundleFiles] = useState<BundleFileInfo[]>([]);
  const [selectedFile, setSelectedFile] = useState<string>('SETUP.bat');
  const [selectedContent, setSelectedContent] = useState<string>('');
  const [fileLoading, setFileLoading] = useState<boolean>(false);
  const [copiedPath, setCopiedPath] = useState<boolean>(false);

  // Browser-only studio preview state
  const [preview, setPreview] = useState<PreviewProject>(INITIAL_PREVIEW);
  const [undoStack, setUndoStack] = useState<PreviewProject[]>([]);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [audioName, setAudioName] = useState<string>('No file loaded');
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [duration, setDuration] = useState<number>(0);
  const [volume, setVolume] = useState<number>(0.9);
  const [loopA, setLoopA] = useState<number | null>(null);
  const [loopB, setLoopB] = useState<number | null>(null);
  const [loopActive, setLoopActive] = useState<boolean>(false);
  const [previewAiNotice, setPreviewAiNotice] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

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
      .then((data) => {
        setSelectedContent(data.content || '');
      })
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

  const pushPreviewUndo = () => {
    setUndoStack((prev) => [...prev.slice(-29), JSON.parse(JSON.stringify(preview))]);
  };

  const handlePreviewUndo = () => {
    if (undoStack.length === 0) return;
    const last = undoStack[undoStack.length - 1];
    setUndoStack((prev) => prev.slice(0, -1));
    setPreview(last);
  };

  const handleAudioPick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    const url = URL.createObjectURL(file);
    setAudioUrl(url);
    setAudioName(file.name);
    setIsPlaying(false);
    setCurrentTime(0);
    setLoopA(null);
    setLoopB(null);
    setLoopActive(false);
  };

  const handleExportPreviewTxt = () => {
    const lines = [
      preview.title || 'Untitled Song',
      '='.repeat((preview.title || 'Untitled Song').length),
      '',
      preview.subject ? `Subject: ${preview.subject}` : '',
      preview.perspective ? `Perspective: ${preview.perspective}` : '',
      preview.emotionalDirection ? `Mood: ${preview.emotionalDirection}` : '',
      '',
      ...preview.sections.flatMap((sec) => [
        `[${sec.name}]`,
        ...sec.lines.map((l) => l.text).filter(Boolean),
        '',
      ]),
    ].filter((line, idx, arr) => !(line === '' && arr[idx - 1] === ''));

    const blob = new Blob([lines.join('\n') + '\n'], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(preview.title || 'lyrics').replace(/[^a-z0-9_-]+/gi, '_')}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const copyFileContent = async () => {
    await navigator.clipboard.writeText(selectedContent);
    setCopiedPath(true);
    setTimeout(() => setCopiedPath(false), 1800);
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      {/* Three-zone top bar */}
      <header className="border-b border-slate-800 bg-slate-900/90 px-6 py-3.5 flex items-center justify-between gap-8">
        <a
          href="#setup"
          onClick={(e) => {
            e.preventDefault();
            setActiveTab('setup');
          }}
          className="text-lg font-bold tracking-tight text-slate-100 whitespace-nowrap shrink-0"
        >
          SongwriterAI
        </a>

        <nav className="flex items-center gap-6 text-sm font-medium text-slate-400 overflow-x-auto">
          <button
            type="button"
            onClick={() => setActiveTab('setup')}
            className={`whitespace-nowrap shrink-0 pb-0.5 transition-colors cursor-pointer ${
              activeTab === 'setup'
                ? 'text-slate-100 border-b-2 border-blue-500'
                : 'hover:text-slate-200'
            }`}
          >
            Setup &amp; Export
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('preview')}
            className={`whitespace-nowrap shrink-0 pb-0.5 transition-colors cursor-pointer ${
              activeTab === 'preview'
                ? 'text-slate-100 border-b-2 border-blue-500'
                : 'hover:text-slate-200'
            }`}
          >
            Browser UI Preview
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('tests')}
            className={`whitespace-nowrap shrink-0 pb-0.5 transition-colors cursor-pointer ${
              activeTab === 'tests'
                ? 'text-slate-100 border-b-2 border-blue-500'
                : 'hover:text-slate-200'
            }`}
          >
            Tests &amp; Status
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('files')}
            className={`whitespace-nowrap shrink-0 pb-0.5 transition-colors cursor-pointer ${
              activeTab === 'files'
                ? 'text-slate-100 border-b-2 border-blue-500'
                : 'hover:text-slate-200'
            }`}
          >
            Bundle Files
          </button>
        </nav>

        <div className="shrink-0">
          <a
            href="/api/download-bundle"
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Download Milestone 1 (.zip)</span>
          </a>
        </div>
      </header>

      {/* Honest Cloud Preview Boundary Banner */}
      <div className="bg-slate-900 border-b border-slate-800 px-6 py-2.5 text-xs text-slate-300 flex flex-wrap items-center justify-between gap-3">
        <div>
          <span className="font-semibold text-amber-400">Cloud Preview Boundary:</span>{' '}
          This AI Studio preview runs in a remote Linux sandbox and cannot access your Windows PC,{' '}
          <code className="text-slate-200">127.0.0.1</code>, or <code className="text-slate-200">D:\SongwriterAI</code>.
          No cloud LLM or fake AI output is used.
        </div>
        <div className="text-slate-400 tabular-nums">
          Target: Windows 11 x64 · i7-8700 · 32 GB RAM · D:\SongwriterAI
        </div>
      </div>

      {/* Main Content */}
      <main className="flex-1 max-w-[1280px] w-full mx-auto px-6 py-8">
        {activeTab === 'setup' && (
          <div className="space-y-8">
            {/* Hero / Primary Action */}
            <section className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
              <div className="lg:col-span-2 bg-slate-900 border border-slate-800 rounded-lg p-6 space-y-4">
                <div className="text-xs text-slate-400">
                  Milestone 1 · Offline Windows 11 Build · {bundleFiles.length} files ({totalBundleKb} KB)
                </div>
                <h1 className="text-2xl font-bold tracking-tight text-slate-100">
                  Offline Songwriting Studio for D:\SongwriterAI
                </h1>
                <p className="text-sm text-slate-300 leading-relaxed max-w-2xl">
                  Milestone 1 packages a pure Python standard-library backend bound to{' '}
                  <code className="text-slate-200">127.0.0.1:8765</code>, a local HTML/CSS/JS studio with zero CDN assets,
                  a separate <code className="text-slate-200">llama-server.exe</code> bridge for CPU-first{' '}
                  <code className="text-slate-200">Qwen3-4B Q4_K_M</code> lyric generation, and D:-drive storage checks.
                  Because Milestone 1 requires zero <code className="text-slate-200">pip</code> packages, your Windows PC needs{' '}
                  <strong className="text-slate-100">0 MB of hotspot data</strong> once you transfer the phone downloads via USB.
                </p>
                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <a
                    href="/api/download-bundle"
                    className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors"
                  >
                    <Download className="w-4 h-4" />
                    <span>Download SongwriterAI-Milestone1.zip</span>
                  </a>
                  <button
                    type="button"
                    onClick={() => setActiveTab('preview')}
                    className="px-4 py-2.5 text-sm font-semibold text-slate-200 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg transition-colors cursor-pointer"
                  >
                    Try Browser-Only UI Preview
                  </button>
                </div>
              </div>

              {/* Storage & C: Honesty Panel */}
              <div className="bg-slate-900 border border-slate-800 rounded-lg p-6 space-y-4">
                <h2 className="text-base font-semibold text-slate-100">Storage Budget on D: vs C:</h2>
                <div className="space-y-2.5 text-xs">
                  <div className="flex justify-between py-1.5 border-b border-slate-800">
                    <span className="text-slate-400">Phone downloads (3 files)</span>
                    <span className="font-mono tabular-nums text-slate-200">~2.56 GB</span>
                  </div>
                  <div className="flex justify-between py-1.5 border-b border-slate-800">
                    <span className="text-slate-400">Extracted runtime + model</span>
                    <span className="font-mono tabular-nums text-slate-200">~2.68 GB</span>
                  </div>
                  <div className="flex justify-between py-1.5 border-b border-slate-800">
                    <span className="text-slate-400">Temp &amp; project headroom</span>
                    <span className="font-mono tabular-nums text-slate-200">~3.00 GB</span>
                  </div>
                  <div className="flex justify-between py-1.5 border-b border-slate-800">
                    <span className="text-slate-400">Minimum D: free space checked</span>
                    <span className="font-mono tabular-nums text-emerald-400 font-semibold">8.00 GB</span>
                  </div>
                </div>
                <div className="text-xs text-slate-400 space-y-1.5">
                  <div className="font-semibold text-slate-300">What still uses C: (Windows behavior):</div>
                  <p>
                    Windows pagefile/virtual memory, Edge/Chrome browser profile &amp; HTTP playback buffer,
                    audio/GPU drivers, and brief USB/MTP transfer buffering. All Python runtimes, models,
                    caches, logs, temp files, and projects stay on <code className="text-slate-200">D:\SongwriterAI</code>.
                  </p>
                </div>
              </div>
            </section>

            {/* Phone-to-PC Download Checklist */}
            <section className="bg-slate-900 border border-slate-800 rounded-lg p-6 space-y-4">
              <div>
                <h2 className="text-base font-semibold text-slate-100">
                  Official Phone-to-PC Download Checklist (Samsung Galaxy S9 -&gt; USB -&gt; D:\SongwriterAI\downloads\)
                </h2>
                <p className="text-xs text-slate-400 mt-1">
                  Download these files on your phone with unlimited data, then copy them via USB cable into{' '}
                  <code className="text-slate-200">D:\SongwriterAI\downloads\</code> before running{' '}
                  <code className="text-slate-200">SETUP.bat</code>.
                </p>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 text-slate-400">
                      <th className="py-2.5 pr-4 font-semibold">Component</th>
                      <th className="py-2.5 pr-4 font-semibold">Exact File Pattern</th>
                      <th className="py-2.5 pr-4 font-semibold">Download / Installed</th>
                      <th className="py-2.5 pr-4 font-semibold">License</th>
                      <th className="py-2.5 pr-4 font-semibold">Purpose</th>
                      <th className="py-2.5 font-semibold">Official Source</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {DOWNLOAD_ITEMS.map((item) => (
                      <tr key={item.name} className="hover:bg-slate-800/40">
                        <td className="py-3 pr-4 font-medium text-slate-100">
                          {item.name}
                          <div className="text-slate-400 font-normal mt-0.5">
                            {item.requiredM1 ? 'Required for Milestone 1' : 'Optional until Milestone 2'}
                          </div>
                        </td>
                        <td className="py-3 pr-4 font-mono text-slate-300">{item.pattern}</td>
                        <td className="py-3 pr-4 font-mono tabular-nums text-slate-300">
                          {item.downloadSize} / {item.installedSize}
                        </td>
                        <td className="py-3 pr-4 text-slate-300">{item.license}</td>
                        <td className="py-3 pr-4 text-slate-300 max-w-xs">{item.purpose}</td>
                        <td className="py-3">
                          <a
                            href={item.url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-blue-400 hover:text-blue-300 whitespace-nowrap"
                          >
                            <span>Open Link</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Step-by-Step Windows Extraction */}
            <section className="bg-slate-900 border border-slate-800 rounded-lg p-6 space-y-3">
              <h2 className="text-base font-semibold text-slate-100">Windows Setup Sequence (No Admin Rights Required)</h2>
              <ol className="list-decimal list-inside space-y-2 text-sm text-slate-300">
                <li>
                  Download <code className="text-slate-100">SongwriterAI-Milestone1.zip</code> above on your phone and transfer it via USB to your PC.
                </li>
                <li>
                  Extract the contents of the ZIP so the scripts sit directly inside{' '}
                  <code className="text-slate-100">D:\SongwriterAI\</code> (i.e. <code className="text-slate-100">D:\SongwriterAI\SETUP.bat</code>).
                </li>
                <li>
                  Copy the 3 downloaded files from your phone into <code className="text-slate-100">D:\SongwriterAI\downloads\</code>.
                </li>
                <li>
                  Double-click <code className="text-slate-100">SETUP.bat</code> to verify D: space, extract Python &amp; llama.cpp onto D:, and compute your model SHA-256 hash.
                </li>
                <li>
                  Double-click <code className="text-slate-100">CHECK_APP.bat</code>, then double-click <code className="text-slate-100">START_APP.bat</code>.
                </li>
              </ol>
            </section>
          </div>
        )}

        {activeTab === 'preview' && (
          <div className="space-y-4">
            <div className="bg-slate-900 border border-slate-800 rounded-lg px-4 py-3 flex flex-wrap items-center justify-between gap-4">
              <div className="text-xs text-slate-300">
                <strong className="text-slate-100">Browser-Only UI Preview:</strong> Audio playback, line locking,
                undo, and plain-text export work directly in your browser. Local Qwen3-4B AI generation is{' '}
                <span className="text-amber-400 font-semibold">disconnected</span> until you run{' '}
                <code className="text-slate-100">START_APP.bat</code> on Windows.
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handlePreviewUndo}
                  disabled={undoStack.length === 0}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-slate-800 border border-slate-700 text-slate-200 disabled:opacity-40 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Undo</span>
                </button>
                <button
                  type="button"
                  onClick={handleExportPreviewTxt}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-blue-600 hover:bg-blue-500 text-white cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Export .txt</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
              {/* Left Column: Instrumental + Brief */}
              <div className="lg:col-span-4 bg-slate-900 border border-slate-800 rounded-lg p-5 space-y-5">
                <div className="space-y-3 pb-4 border-b border-slate-800">
                  <h2 className="text-sm font-semibold text-slate-100">Main Instrumental (Local Browser Test)</h2>
                  <label className="flex items-center justify-center gap-2 px-3 py-2 text-xs font-semibold border border-dashed border-slate-700 rounded-md bg-slate-950 hover:border-slate-500 cursor-pointer">
                    <FolderOpen className="w-3.5 h-3.5 text-slate-400" />
                    <span>Pick MP3, WAV, or M4A</span>
                    <input type="file" accept=".mp3,.wav,.m4a,audio/*" className="hidden" onChange={handleAudioPick} />
                  </label>
                  <div className="text-xs text-slate-400 truncate">{audioName}</div>

                  <audio
                    ref={audioRef}
                    src={audioUrl || undefined}
                    onLoadedMetadata={() => {
                      if (audioRef.current) setDuration(audioRef.current.duration || 0);
                    }}
                    onTimeUpdate={() => {
                      const el = audioRef.current;
                      if (!el) return;
                      setCurrentTime(el.currentTime);
                      if (loopActive && loopA !== null && loopB !== null && el.currentTime >= loopB) {
                        el.currentTime = loopA;
                      }
                    }}
                    onPlay={() => setIsPlaying(true)}
                    onPause={() => setIsPlaying(false)}
                  />

                  <div className="flex items-center justify-between gap-3">
                    <button
                      type="button"
                      disabled={!audioUrl}
                      onClick={() => {
                        if (!audioRef.current) return;
                        if (audioRef.current.paused) audioRef.current.play();
                        else audioRef.current.pause();
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-blue-600 text-white disabled:opacity-40 cursor-pointer"
                    >
                      {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                      <span>{isPlaying ? 'Pause' : 'Play'}</span>
                    </button>
                    <span className="font-mono tabular-nums text-xs text-slate-300">
                      {formatClock(currentTime)} / {formatClock(duration)}
                    </span>
                  </div>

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
                    className="w-full"
                  />

                  <div className="flex items-center gap-2 text-xs text-slate-400">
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
                      className="flex-1"
                    />
                  </div>

                  <div className="grid grid-cols-4 gap-1.5">
                    <button
                      type="button"
                      disabled={!audioUrl}
                      onClick={() => setLoopA(Number(currentTime.toFixed(2)))}
                      className="px-2 py-1 text-xs rounded bg-slate-800 border border-slate-700 disabled:opacity-40 cursor-pointer"
                    >
                      Set A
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
                      className="px-2 py-1 text-xs rounded bg-slate-800 border border-slate-700 disabled:opacity-40 cursor-pointer"
                    >
                      Set B
                    </button>
                    <button
                      type="button"
                      disabled={!audioUrl || loopA === null || loopB === null}
                      onClick={() => setLoopActive((v) => !v)}
                      className="px-2 py-1 text-xs rounded bg-slate-800 border border-slate-700 disabled:opacity-40 cursor-pointer"
                    >
                      {loopActive ? 'Loop On' : 'Loop Off'}
                    </button>
                    <button
                      type="button"
                      disabled={!audioUrl}
                      onClick={() => {
                        setLoopA(null);
                        setLoopB(null);
                        setLoopActive(false);
                      }}
                      className="px-2 py-1 text-xs rounded bg-slate-800 border border-slate-700 disabled:opacity-40 cursor-pointer"
                    >
                      Clear
                    </button>
                  </div>
                </div>

                {/* Song Brief */}
                <div className="space-y-3">
                  <h2 className="text-sm font-semibold text-slate-100">Compact Song Brief</h2>
                  <label className="block text-xs text-slate-400">
                    Title
                    <input
                      type="text"
                      value={preview.title}
                      onChange={(e) => setPreview({ ...preview, title: e.target.value })}
                      className="mt-1 w-full bg-slate-950 border border-slate-800 rounded px-2.5 py-1.5 text-slate-100 text-xs"
                    />
                  </label>
                  <label className="block text-xs text-slate-400">
                    Subject
                    <input
                      type="text"
                      value={preview.subject}
                      onChange={(e) => setPreview({ ...preview, subject: e.target.value })}
                      className="mt-1 w-full bg-slate-950 border border-slate-800 rounded px-2.5 py-1.5 text-slate-100 text-xs"
                    />
                  </label>
                  <label className="block text-xs text-slate-400">
                    Perspective
                    <input
                      type="text"
                      value={preview.perspective}
                      onChange={(e) => setPreview({ ...preview, perspective: e.target.value })}
                      className="mt-1 w-full bg-slate-950 border border-slate-800 rounded px-2.5 py-1.5 text-slate-100 text-xs"
                    />
                  </label>
                  <label className="block text-xs text-slate-400">
                    Emotional Direction
                    <input
                      type="text"
                      value={preview.emotionalDirection}
                      onChange={(e) => setPreview({ ...preview, emotionalDirection: e.target.value })}
                      className="mt-1 w-full bg-slate-950 border border-slate-800 rounded px-2.5 py-1.5 text-slate-100 text-xs"
                    />
                  </label>
                </div>
              </div>

              {/* Center: Section Lyric Editor */}
              <div className="lg:col-span-5 bg-slate-900 border border-slate-800 rounded-lg p-5 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold text-slate-100">Section Lyric Editor</h2>
                  <button
                    type="button"
                    onClick={() => {
                      pushPreviewUndo();
                      setPreview({
                        ...preview,
                        sections: [
                          ...preview.sections,
                          {
                            id: `sec_${Date.now()}`,
                            name: `Section ${preview.sections.length + 1}`,
                            lines: [{ id: `line_${Date.now()}`, text: '', locked: false }],
                          },
                        ],
                      });
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold rounded bg-slate-800 border border-slate-700 hover:bg-slate-700 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Section</span>
                  </button>
                </div>

                <div className="space-y-4">
                  {preview.sections.map((sec, sIdx) => (
                    <div key={sec.id} className="border border-slate-800 rounded-md p-3 bg-slate-950/60 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <input
                          type="text"
                          value={sec.name}
                          onChange={(e) => {
                            const next = [...preview.sections];
                            next[sIdx] = { ...sec, name: e.target.value };
                            setPreview({ ...preview, sections: next });
                          }}
                          className="bg-slate-900 border border-slate-800 rounded px-2 py-1 text-xs font-semibold text-slate-100 w-40"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            pushPreviewUndo();
                            const next = [...preview.sections];
                            next[sIdx] = {
                              ...sec,
                              lines: [...sec.lines, { id: `l_${Date.now()}`, text: '', locked: false }],
                            };
                            setPreview({ ...preview, sections: next });
                          }}
                          className="px-2 py-1 text-xs rounded bg-slate-800 border border-slate-700 hover:bg-slate-700 cursor-pointer"
                        >
                          + Line
                        </button>
                      </div>

                      {sec.lines.map((line, lIdx) => (
                        <div key={line.id} className="flex items-center gap-2">
                          <input
                            type="text"
                            readOnly={line.locked}
                            value={line.text}
                            placeholder={`Line ${lIdx + 1}...`}
                            onChange={(e) => {
                              const next = [...preview.sections];
                              const lines = [...sec.lines];
                              lines[lIdx] = { ...line, text: e.target.value };
                              next[sIdx] = { ...sec, lines };
                              setPreview({ ...preview, sections: next });
                            }}
                            className={`flex-1 rounded px-2.5 py-1.5 text-xs border ${
                              line.locked
                                ? 'bg-slate-900/80 border-slate-700 text-slate-300'
                                : 'bg-slate-950 border-slate-800 text-slate-100'
                            }`}
                          />
                          <button
                            type="button"
                            onClick={() => {
                              pushPreviewUndo();
                              const next = [...preview.sections];
                              const lines = [...sec.lines];
                              lines[lIdx] = { ...line, locked: !line.locked };
                              next[sIdx] = { ...sec, lines };
                              setPreview({ ...preview, sections: next });
                            }}
                            title={line.locked ? 'Unlock line' : 'Lock line'}
                            className="p-1.5 rounded bg-slate-800 border border-slate-700 text-slate-300 hover:text-white cursor-pointer"
                          >
                            {line.locked ? <Lock className="w-3.5 h-3.5 text-amber-400" /> : <Unlock className="w-3.5 h-3.5" />}
                          </button>
                          <button
                            type="button"
                            disabled={line.locked || sec.lines.length <= 1}
                            onClick={() => {
                              pushPreviewUndo();
                              const next = [...preview.sections];
                              next[sIdx] = {
                                ...sec,
                                lines: sec.lines.filter((_, idx) => idx !== lIdx),
                              };
                              setPreview({ ...preview, sections: next });
                            }}
                            className="p-1.5 rounded bg-slate-800 border border-slate-700 text-slate-400 disabled:opacity-30 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              </div>

              {/* Right: Honest Disconnected Local AI Panel */}
              <div className="lg:col-span-3 bg-slate-900 border border-slate-800 rounded-lg p-5 space-y-4">
                <h2 className="text-sm font-semibold text-slate-100">Local Lyric Assistant</h2>
                <p className="text-xs text-slate-400">
                  Target engine: <code className="text-slate-200">llama-server.exe</code> +{' '}
                  <code className="text-slate-200">Qwen3-4B-Q4_K_M.gguf</code> on{' '}
                  <code className="text-slate-200">127.0.0.1</code>.
                </p>
                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={() =>
                      setPreviewAiNotice(
                        'Cannot run local inference in AI Studio cloud preview. Export the ZIP and run START_APP.bat on Windows to use Qwen3-4B offline.'
                      )
                    }
                    className="w-full px-3 py-2 text-xs font-semibold rounded bg-blue-600 hover:bg-blue-500 text-white cursor-pointer"
                  >
                    Continue Lines
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setPreviewAiNotice(
                        'Cannot run local inference in AI Studio cloud preview. Export the ZIP and run START_APP.bat on Windows to use Qwen3-4B offline.'
                      )
                    }
                    className="w-full px-3 py-2 text-xs font-semibold rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 cursor-pointer"
                  >
                    3 Short Alternatives
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setPreviewAiNotice(
                        'Cannot run local inference in AI Studio cloud preview. Export the ZIP and run START_APP.bat on Windows to use Qwen3-4B offline.'
                      )
                    }
                    className="w-full px-3 py-2 text-xs font-semibold rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 cursor-pointer"
                  >
                    Revise Selected Lines
                  </button>
                </div>
                {previewAiNotice && (
                  <div className="p-3 rounded border border-amber-500/40 bg-amber-500/10 text-xs text-amber-200 leading-relaxed">
                    {previewAiNotice}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {activeTab === 'tests' && (
          <div className="space-y-6">
            <section className="bg-slate-900 border border-slate-800 rounded-lg p-6 space-y-4">
              <div>
                <h1 className="text-lg font-bold text-slate-100">Verification &amp; Honest Test Ledger</h1>
                <p className="text-xs text-slate-400 mt-1">
                  Only tests that actually executed and passed are marked PASS. Cloud preview execution never claims Windows hardware compatibility or real model performance.
                </p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 text-slate-400">
                      <th className="py-2.5 pr-4 font-semibold">Test Tier</th>
                      <th className="py-2.5 pr-4 font-semibold">Coverage</th>
                      <th className="py-2.5 pr-4 font-semibold">Status</th>
                      <th className="py-2.5 font-semibold">Observed Evidence</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {TEST_LEDGER.map((row) => (
                      <tr key={row.category}>
                        <td className="py-3 pr-4 font-semibold text-slate-100 whitespace-nowrap">{row.category}</td>
                        <td className="py-3 pr-4 text-slate-300 max-w-md">{row.scope}</td>
                        <td className="py-3 pr-4 font-mono font-semibold whitespace-nowrap">
                          <span
                            className={
                              row.status === 'PASS'
                                ? 'text-emerald-400'
                                : row.status === 'BLOCKED'
                                ? 'text-amber-400'
                                : 'text-slate-400'
                            }
                          >
                            {row.status}
                          </span>
                        </td>
                        <td className="py-3 text-slate-300">{row.evidence}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        )}

        {activeTab === 'files' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <aside className="lg:col-span-4 bg-slate-900 border border-slate-800 rounded-lg p-4 space-y-2">
              <div className="text-xs font-semibold text-slate-300 pb-2 border-b border-slate-800">
                Windows Bundle Files ({bundleFiles.length})
              </div>
              <div className="space-y-1 max-h-[540px] overflow-y-auto">
                {bundleFiles.map((f) => (
                  <button
                    key={f.path}
                    type="button"
                    onClick={() => setSelectedFile(f.path)}
                    className={`w-full text-left px-2.5 py-1.5 rounded text-xs flex items-center justify-between gap-2 cursor-pointer ${
                      selectedFile === f.path
                        ? 'bg-slate-800 text-slate-100 font-semibold'
                        : 'text-slate-400 hover:bg-slate-800/50 hover:text-slate-200'
                    }`}
                  >
                    <span className="inline-flex items-center gap-1.5 truncate">
                      <FileCode2 className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate font-mono">{f.path}</span>
                    </span>
                    <span className="font-mono tabular-nums text-[11px] text-slate-500 shrink-0">
                      {(f.bytes / 1024).toFixed(1)}K
                    </span>
                  </button>
                ))}
              </div>
            </aside>

            <section className="lg:col-span-8 bg-slate-900 border border-slate-800 rounded-lg p-4 space-y-3">
              <div className="flex items-center justify-between gap-3 pb-2 border-b border-slate-800">
                <span className="font-mono text-xs font-semibold text-slate-200">{selectedFile}</span>
                <button
                  type="button"
                  onClick={copyFileContent}
                  className="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-semibold rounded bg-slate-800 border border-slate-700 hover:bg-slate-700 cursor-pointer"
                >
                  {copiedPath ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedPath ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
              <pre className="bg-slate-950 border border-slate-800 rounded p-4 text-xs font-mono text-slate-200 overflow-x-auto max-h-[540px] leading-relaxed">
                {fileLoading ? 'Loading file...' : selectedContent}
              </pre>
            </section>
          </div>
        )}
      </main>
    </div>
  );
}
