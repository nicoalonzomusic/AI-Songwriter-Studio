import React, { useMemo, useState } from 'react';
import { AudioPluginDescriptor, DEFAULT_PLUGIN_PARAMS } from './audioPlugins';
import {
  AudioSuiteOperation,
  encodeStandardMidiFile,
  parseStandardMidiFile,
} from './daw64BitEngine';
import { applyColorBrightnessSaturation } from './dawPlaylistsAndSmartTool';
import {
  DAW_INSTRUMENT_PRESETS,
  DawGridDivision,
  DawMidiNote,
  PRO_TOOLS_2021_COLORS_64,
  addCustomDawColor,
  getGridDivisionStepSec,
  midiNoteToName,
  normalizeHexColor,
  quantizeMidiNotes,
  saveCustomDawColors,
} from './dawProToolsHelpers';

export interface DawContextMenuItem {
  label: string;
  shortcut?: string;
  disabled?: boolean;
  danger?: boolean;
  dividerAfter?: boolean;
  onClick: () => void;
}

export interface DawContextMenuState {
  x: number;
  y: number;
  title?: string;
  items: DawContextMenuItem[];
}

export const DawContextMenuOverlay: React.FC<{
  menu: DawContextMenuState | null;
  onClose: () => void;
  panelBg: string;
  borderColor: string;
}> = ({ menu, onClose, panelBg, borderColor }) => {
  if (!menu) return null;
  const safeLeft = typeof window !== 'undefined' ? Math.min(menu.x, Math.max(8, window.innerWidth - 260)) : menu.x;
  const safeTop = typeof window !== 'undefined' ? Math.min(menu.y, Math.max(8, window.innerHeight - 360)) : menu.y;

  return (
    <div
      className="fixed inset-0 z-[70]"
      onClick={onClose}
      onContextMenu={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{ left: safeLeft, top: safeTop, background: panelBg, borderColor }}
        className="fixed w-[248px] py-1 rounded border shadow-2xl text-[11px] select-none"
      >
        {menu.title && (
          <div className="px-3 py-1 text-[10px] font-bold uppercase tracking-wider opacity-65 border-b mb-0.5" style={{ borderColor }}>
            {menu.title}
          </div>
        )}
        {menu.items.map((it, idx) => (
          <React.Fragment key={`${it.label}-${idx}`}>
            <button
              type="button"
              disabled={it.disabled}
              onClick={() => {
                if (it.disabled) return;
                onClose();
                it.onClick();
              }}
              className={`w-full px-3 py-1.5 text-left flex items-center justify-between gap-3 cursor-pointer disabled:opacity-40 disabled:cursor-default ${
                it.danger ? 'text-red-300 hover:bg-red-600 hover:text-white' : 'hover:bg-blue-600 hover:text-white'
              }`}
            >
              <span className="truncate">{it.label}</span>
              {it.shortcut && <span className="font-mono text-[10px] opacity-75 shrink-0">{it.shortcut}</span>}
            </button>
            {it.dividerAfter && <div className="my-0.5 border-t opacity-50" style={{ borderColor }} />}
          </React.Fragment>
        ))}
      </div>
    </div>
  );
};

export interface ColorPaletteProModalProps {
  open: boolean;
  onClose: () => void;
  panelBg: string;
  deepBg: string;
  borderColor: string;
  targetCount: number;
  targetMode: 'tracks' | 'clips' | 'markers';
  onChangeTargetMode: (m: 'tracks' | 'clips' | 'markers') => void;
  brightness: number;
  saturation: number;
  onChangeBrightness: (v: number) => void;
  onChangeSaturation: (v: number) => void;
  theme: 'dark' | 'classic';
  highContrast: boolean;
  onToggleTheme: () => void;
  onToggleHighContrast: () => void;
  customColors: string[];
  onUpdateCustomColors: (next: string[]) => void;
  onApplyColor: (hex: string) => void;
}

export const ColorPaletteProModal: React.FC<ColorPaletteProModalProps> = ({
  open,
  onClose,
  panelBg,
  deepBg,
  borderColor,
  targetCount,
  targetMode,
  onChangeTargetMode,
  brightness,
  saturation,
  onChangeBrightness,
  onChangeSaturation,
  theme,
  highContrast,
  onToggleTheme,
  onToggleHighContrast,
  customColors,
  onUpdateCustomColors,
  onApplyColor,
}) => {
  const [draftHex, setDraftHex] = useState('#38bdf8');
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-4" onClick={onClose}>
      <div
        onClick={(e) => e.stopPropagation()}
        style={{ background: panelBg, borderColor }}
        className="w-[510px] max-w-[96vw] rounded border p-3.5 shadow-2xl space-y-3"
      >
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="font-bold text-xs">Pro Tools 2021 Color Palette (64 Colors)</h3>
            <p className="text-[10px] opacity-70">Double-click any track color strip or press Alt+Shift+L</p>
          </div>
          <span className="px-2 py-0.5 rounded bg-blue-600/25 border border-blue-500/40 text-sky-300 text-[10px] font-semibold">
            {targetMode === 'tracks'
              ? targetCount > 1
                ? `${targetCount} Selected Tracks`
                : '1 Track'
              : targetMode === 'clips'
                ? 'Selected Clip'
                : 'All Markers'}
          </span>
        </div>

        {/* Target Selector + Theme / High Contrast Switch */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <div className="flex items-center gap-1 p-0.5 rounded border" style={{ background: deepBg, borderColor }}>
            {(['tracks', 'clips', 'markers'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => onChangeTargetMode(m)}
                className={`px-2 py-0.5 rounded-sm capitalize text-[10px] font-semibold cursor-pointer ${
                  targetMode === m ? 'bg-blue-600 text-white' : 'opacity-75 hover:opacity-100'
                }`}
              >
                {m}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onToggleTheme}
              className="px-2 py-0.5 rounded border text-[10px] font-semibold cursor-pointer"
              style={{ background: deepBg, borderColor }}
            >
              UI: {theme === 'dark' ? 'Dark' : 'Classic'}
            </button>
            <label className="flex items-center gap-1 text-[10px] cursor-pointer">
              <input type="checkbox" checked={highContrast} onChange={onToggleHighContrast} />
              <span>High Contrast</span>
            </label>
          </div>
        </div>

        {/* 64-Color Pro Tools 2021 Grid */}
        <div
          className="grid gap-1 p-1.5 rounded border"
          style={{ gridTemplateColumns: 'repeat(16, minmax(0, 1fr))', background: deepBg, borderColor }}
        >
          {PRO_TOOLS_2021_COLORS_64.map((baseCol, idx) => {
            const tuned = applyColorBrightnessSaturation(baseCol, brightness, saturation);
            return (
              <button
                key={`${baseCol}-${idx}`}
                type="button"
                title={tuned.toUpperCase()}
                onClick={() => onApplyColor(tuned)}
                className="h-5 rounded-xs border border-black/45 cursor-pointer hover:scale-110 transition-transform"
                style={{ background: tuned }}
              />
            );
          })}
        </div>

        {/* Brightness & Saturation Sliders */}
        <div className="grid grid-cols-2 gap-3 p-2 rounded border text-[10px]" style={{ background: deepBg, borderColor }}>
          <div className="flex items-center gap-2">
            <span className="w-16 opacity-80">Brightness</span>
            <input
              type="range"
              min={0.5}
              max={1.45}
              step={0.05}
              value={brightness}
              onChange={(e) => onChangeBrightness(Number(e.target.value))}
              className="flex-1 accent-sky-400"
            />
            <span className="font-mono w-9 text-right">{Math.round(brightness * 100)}%</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="w-16 opacity-80">Saturation</span>
            <input
              type="range"
              min={0.2}
              max={1.6}
              step={0.05}
              value={saturation}
              onChange={(e) => onChangeSaturation(Number(e.target.value))}
              className="flex-1 accent-sky-400"
            />
            <span className="font-mono w-9 text-right">{Math.round(saturation * 100)}%</span>
          </div>
        </div>

        {/* Persistent Custom Colors */}
        <div className="space-y-1.5 pt-1 border-t" style={{ borderColor }}>
          <div className="flex items-center justify-between text-[10px] font-semibold opacity-80">
            <span>Custom Colors ({customColors.length}) — Saved Across Sessions</span>
          </div>
          {customColors.length > 0 && (
            <div className="flex flex-wrap gap-1.5 p-1.5 rounded border" style={{ background: deepBg, borderColor }}>
              {customColors.map((col) => (
                <div key={col} className="relative group">
                  <button
                    type="button"
                    title={`Apply custom color ${col}`}
                    onClick={() => onApplyColor(col)}
                    className="w-6 h-5 rounded-xs border border-white/25 cursor-pointer hover:scale-110"
                    style={{ background: col }}
                  />
                  <button
                    type="button"
                    title="Remove custom color"
                    onClick={() => onUpdateCustomColors(saveCustomDawColors(customColors.filter((c) => c !== col)))}
                    className="hidden group-hover:flex absolute -top-1.5 -right-1.5 w-3.5 h-3.5 rounded-full bg-zinc-900 border border-zinc-600 text-[9px] items-center justify-center text-white cursor-pointer"
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}
          <div className="flex items-center gap-2 text-[11px]">
            <input
              type="color"
              value={normalizeHexColor(draftHex) || '#38bdf8'}
              onChange={(e) => setDraftHex(e.target.value)}
              className="w-8 h-7 rounded border border-zinc-700 bg-transparent cursor-pointer"
            />
            <input
              type="text"
              value={draftHex}
              onChange={(e) => setDraftHex(e.target.value)}
              placeholder="#38bdf8"
              className="w-24 px-2 py-1 rounded bg-zinc-900 border border-zinc-700 text-zinc-100 font-mono text-[11px]"
            />
            <button
              type="button"
              onClick={() => {
                const hex = normalizeHexColor(draftHex);
                if (!hex) return;
                onUpdateCustomColors(addCustomDawColor(customColors, hex));
                onApplyColor(hex);
              }}
              className="px-2.5 py-1 rounded bg-sky-600 hover:bg-sky-500 text-white font-semibold text-[11px] cursor-pointer"
            >
              + Add &amp; Apply
            </button>
            <button
              type="button"
              onClick={() => {
                const hex = normalizeHexColor(draftHex);
                if (!hex) return;
                onUpdateCustomColors(addCustomDawColor(customColors, hex));
              }}
              className="px-2 py-1 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-[11px] cursor-pointer"
            >
              Save Color
            </button>
            <button
              type="button"
              onClick={onClose}
              className="ml-auto px-2.5 py-1 rounded bg-zinc-800 text-xs cursor-pointer"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export interface AudioSuiteModalProps {
  open: boolean;
  onClose: () => void;
  panelBg: string;
  deepBg: string;
  borderColor: string;
  targetClipName: string | null;
  operation: AudioSuiteOperation;
  onChangeOp: (op: AudioSuiteOperation) => void;
  onRender: (params: {
    operation: AudioSuiteOperation;
    gainDb: number;
    targetPeakDb: number;
    semitones: number;
    fadeCurve: 'linear' | 'equalPower';
  }) => void;
}

export const AudioSuiteModal: React.FC<AudioSuiteModalProps> = ({
  open,
  onClose,
  panelBg,
  deepBg,
  borderColor,
  targetClipName,
  operation,
  onChangeOp,
  onRender,
}) => {
  const [gainDb, setGainDb] = useState<number>(3);
  const [targetPeakDb, setTargetPeakDb] = useState<number>(-0.1);
  const [semitones, setSemitones] = useState<number>(0);
  const [fadeCurve, setFadeCurve] = useState<'linear' | 'equalPower'>('equalPower');
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-4" onClick={onClose}>
      <div
        onClick={(e) => e.stopPropagation()}
        style={{ background: panelBg, borderColor }}
        className="w-[440px] max-w-[95vw] rounded border p-4 shadow-2xl space-y-3"
      >
        <div className="flex items-center justify-between">
          <h3 className="font-bold text-sm">AudioSuite Offline 64-Bit Clip Processor</h3>
          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-amber-600/25 text-amber-300 border border-amber-500/40">
            Float64 Non-Destructive Copy
          </span>
        </div>
        <p className="text-[11px] opacity-80">
          Target Clip: <strong>{targetClipName || 'No Audio Clip Selected'}</strong>. Renders a fresh offline processed copy while leaving the original source WAV untouched (Undo supported).
        </p>

        <div className="grid grid-cols-2 gap-2 text-[11px]">
          <div>
            <label className="block mb-1 opacity-75">AudioSuite Processor</label>
            <select
              value={operation}
              onChange={(e) => onChangeOp(e.target.value as AudioSuiteOperation)}
              className="w-full px-2 py-1 rounded bg-zinc-900 border border-zinc-700 text-zinc-100"
            >
              <option value="gain">Gain (dB)</option>
              <option value="normalize">Normalize Peak (dB)</option>
              <option value="reverse">Reverse Clip</option>
              <option value="invert">Invert Polarity (Phase Flip)</option>
              <option value="dcRemove">DC Offset Removal</option>
              <option value="fadeIn">Render Fade In</option>
              <option value="fadeOut">Render Fade Out</option>
              <option value="pitchShift">Pitch / Varispeed Shift</option>
            </select>
          </div>

          {operation === 'gain' && (
            <div>
              <label className="block mb-1 opacity-75">Gain Amount (dB)</label>
              <input
                type="number"
                min={-36}
                max={24}
                step={0.5}
                value={gainDb}
                onChange={(e) => setGainDb(Number(e.target.value) || 0)}
                className="w-full px-2 py-1 rounded bg-zinc-900 border border-zinc-700 text-zinc-100"
              />
            </div>
          )}

          {operation === 'normalize' && (
            <div>
              <label className="block mb-1 opacity-75">Target Peak Ceiling (dBFS)</label>
              <input
                type="number"
                min={-12}
                max={0}
                step={0.1}
                value={targetPeakDb}
                onChange={(e) => setTargetPeakDb(Number(e.target.value) ?? -0.1)}
                className="w-full px-2 py-1 rounded bg-zinc-900 border border-zinc-700 text-zinc-100"
              />
            </div>
          )}

          {operation === 'pitchShift' && (
            <div>
              <label className="block mb-1 opacity-75">Semitones (-12 to +12)</label>
              <input
                type="number"
                min={-12}
                max={12}
                step={0.5}
                value={semitones}
                onChange={(e) => setSemitones(Number(e.target.value) || 0)}
                className="w-full px-2 py-1 rounded bg-zinc-900 border border-zinc-700 text-zinc-100"
              />
            </div>
          )}

          {(operation === 'fadeIn' || operation === 'fadeOut') && (
            <div>
              <label className="block mb-1 opacity-75">Fade Curve</label>
              <select
                value={fadeCurve}
                onChange={(e) => setFadeCurve(e.target.value as 'linear' | 'equalPower')}
                className="w-full px-2 py-1 rounded bg-zinc-900 border border-zinc-700 text-zinc-100"
              >
                <option value="equalPower">Equal Power (S-Curve)</option>
                <option value="linear">Linear</option>
              </select>
            </div>
          )}
        </div>

        <div className="p-2 rounded border text-[10px] opacity-80" style={{ background: deepBg, borderColor }}>
          Uses IEEE-754 64-bit internal precision (`Float64Array`) matching Pro Tools AudioSuite offline clip processing.
        </div>

        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className="px-3 py-1 rounded bg-zinc-800 text-xs cursor-pointer">
            Cancel
          </button>
          <button
            type="button"
            disabled={!targetClipName}
            onClick={() => onRender({ operation, gainDb, targetPeakDb, semitones, fadeCurve })}
            className="px-3 py-1 rounded bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold cursor-pointer disabled:opacity-40"
          >
            Render AudioSuite Copy
          </button>
        </div>
      </div>
    </div>
  );
};

export interface PlaybackEngineProModalProps {
  open: boolean;
  onClose: () => void;
  panelBg: string;
  deepBg: string;
  borderColor: string;
  sampleRate: number;
  bitDepth: 16 | 24 | 32;
  bufferSize: number;
  inputDeviceId: string;
  outputDeviceId: string;
  inputDevices: Array<{ deviceId: string; label: string; api?: string }>;
  outputDevices: Array<{ deviceId: string; label: string; api?: string }>;
  backendAsioNote: string;
  xrunCount: number;
  onResetXruns: () => void;
  onRefreshDevices: () => void;
  onChangeSessionAudio: (patch: {
    sampleRate?: number;
    bitDepth?: 16 | 24 | 32;
    bufferSize?: number;
    inputDeviceId?: string;
    outputDeviceId?: string;
  }) => void;
}

export const PlaybackEngineProModal: React.FC<PlaybackEngineProModalProps> = ({
  open,
  onClose,
  panelBg,
  deepBg,
  borderColor,
  sampleRate,
  bitDepth,
  bufferSize,
  inputDeviceId,
  outputDeviceId,
  inputDevices,
  outputDevices,
  backendAsioNote,
  xrunCount,
  onResetXruns,
  onRefreshDevices,
  onChangeSessionAudio,
}) => {
  if (!open) return null;
  const estLatencyMs = ((bufferSize / Math.max(44100, sampleRate)) * 1000).toFixed(2);

  return (
    <div className="fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-4" onClick={onClose}>
      <div
        onClick={(e) => e.stopPropagation()}
        style={{ background: panelBg, borderColor }}
        className="w-[530px] max-w-[96vw] rounded border p-4 shadow-2xl space-y-3"
      >
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-bold text-sm">Setup → Playback Engine (64-Bit Float Mixer)</h3>
          <button
            type="button"
            onClick={onRefreshDevices}
            className="px-2 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-[10px] font-semibold cursor-pointer"
          >
            Rescan Audio I/O
          </button>
        </div>

        <div className="p-2.5 rounded border border-sky-500/40 bg-sky-950/30 text-[11px] text-sky-200 space-y-1">
          <div>
            <strong>Apollo Twin USB Sample-Rate Lock Reminder:</strong> Match the session sample rate (e.g. <strong>48 kHz</strong> or <strong>96 kHz</strong>) with UAD Console hardware clock to prevent clock drift or pitch shift.
          </div>
          <div className="text-[10px] opacity-85">{backendAsioNote}</div>
        </div>

        <div className="grid grid-cols-2 gap-2 text-[11px]">
          <div>
            <label className="block mb-1 opacity-75">Audio Input Device</label>
            <select
              value={inputDeviceId}
              onChange={(e) => onChangeSessionAudio({ inputDeviceId: e.target.value })}
              className="w-full px-2 py-1 rounded bg-zinc-900 border border-zinc-700 text-zinc-100"
            >
              <option value="">System Default Input (WASAPI / Web Audio)</option>
              {inputDevices.map((d) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label} {d.api ? `[${d.api}]` : ''}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block mb-1 opacity-75">Audio Output Device</label>
            <select
              value={outputDeviceId}
              onChange={(e) => onChangeSessionAudio({ outputDeviceId: e.target.value })}
              className="w-full px-2 py-1 rounded bg-zinc-900 border border-zinc-700 text-zinc-100"
            >
              <option value="">System Default Output (WASAPI / Web Audio)</option>
              {outputDevices.map((d) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label} {d.api ? `[${d.api}]` : ''}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2 text-[11px]">
          <div>
            <label className="block mb-1 opacity-75">Sample Rate</label>
            <select
              value={sampleRate}
              onChange={(e) => onChangeSessionAudio({ sampleRate: Number(e.target.value) })}
              className="w-full px-2 py-1 rounded bg-zinc-900 border border-zinc-700 text-zinc-100"
            >
              {[44100, 48000, 88200, 96000, 176400, 192000].map((sr) => (
                <option key={sr} value={sr}>
                  {sr / 1000} kHz
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block mb-1 opacity-75">Capture / Bounce Bit Depth</label>
            <select
              value={bitDepth}
              onChange={(e) => onChangeSessionAudio({ bitDepth: Number(e.target.value) as 16 | 24 | 32 })}
              className="w-full px-2 py-1 rounded bg-zinc-900 border border-zinc-700 text-zinc-100"
            >
              <option value={16}>16-bit PCM</option>
              <option value={24}>24-bit PCM (Studio Default)</option>
              <option value={32}>32-bit IEEE Float</option>
            </select>
          </div>
          <div>
            <label className="block mb-1 opacity-75">H/W Buffer Size</label>
            <select
              value={bufferSize}
              onChange={(e) => onChangeSessionAudio({ bufferSize: Number(e.target.value) })}
              className="w-full px-2 py-1 rounded bg-zinc-900 border border-zinc-700 text-zinc-100"
            >
              {[32, 64, 128, 256, 512, 1024, 2048].map((bs) => (
                <option key={bs} value={bs}>
                  {bs} Samples
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="p-2 rounded border flex items-center justify-between text-[10px]" style={{ background: deepBg, borderColor }}>
          <div>
            <span>Internal Mixer: <strong>64-Bit Floating Point</strong></span>
            <span className="mx-2 opacity-40">|</span>
            <span>Buffer Window: <strong>{estLatencyMs} ms</strong></span>
            <span className="mx-2 opacity-40">|</span>
            <span>Software Input Monitoring: <strong>OFF by Default</strong></span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className={xrunCount > 0 ? 'text-red-400 font-bold' : 'text-emerald-400'}>
              XRUNs: {xrunCount}
            </span>
            {xrunCount > 0 && (
              <button
                type="button"
                onClick={onResetXruns}
                className="px-1.5 py-0.5 rounded bg-zinc-800 cursor-pointer"
              >
                Reset
              </button>
            )}
          </div>
        </div>

        <div className="flex justify-end">
          <button type="button" onClick={onClose} className="px-3 py-1 rounded bg-blue-600 text-white text-xs font-semibold cursor-pointer">
            Done
          </button>
        </div>
      </div>
    </div>
  );
};

export interface MidiPianoRollProModalProps {
  open: boolean;
  onClose: () => void;
  panelBg: string;
  deepBg: string;
  borderColor: string;
  trackName: string;
  clipName: string;
  bpm: number;
  midiOctave: number;
  gridDivision: DawGridDivision;
  notes: DawMidiNote[];
  onPreviewPitch: (pitch: number, vel: number) => void;
  onUpdateNotes: (notes: DawMidiNote[]) => void;
  onExportMid: () => void;
  onImportMidNotes: (notes: DawMidiNote[]) => void;
}

export const MidiPianoRollProModal: React.FC<MidiPianoRollProModalProps> = ({
  open,
  onClose,
  panelBg,
  deepBg,
  borderColor,
  trackName,
  clipName,
  bpm,
  midiOctave,
  gridDivision,
  notes,
  onPreviewPitch,
  onUpdateNotes,
  onExportMid,
  onImportMidNotes,
}) => {
  const [quantStrength, setQuantStrength] = useState<number>(100);
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null);
  if (!open) return null;

  const stepSec = getGridDivisionStepSec(bpm || 120, gridDivision);
  const pitchRows = Array.from({ length: 28 }, (_, i) => Math.max(0, Math.min(127, (midiOctave + 1) * 12 + (25 - i))));
  const numCols = 32;
  const selNote = notes.find((n) => n.id === selectedNoteId) || null;

  const transposeAll = (delta: number) => {
    onUpdateNotes(
      notes.map((n) => ({ ...n, pitch: Math.max(0, Math.min(127, n.pitch + delta)) }))
    );
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-4" onClick={onClose}>
      <div
        onClick={(e) => e.stopPropagation()}
        style={{ background: panelBg, borderColor }}
        className="w-[860px] max-w-[97vw] rounded border p-3.5 shadow-2xl space-y-2.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-bold text-xs">
            MIDI Piano Roll — {trackName} · {clipName} ({notes.length} notes · Grid {gridDivision})
          </h3>
          <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
            <label className="opacity-75">Strength</label>
            <input
              type="range"
              min={10}
              max={100}
              step={5}
              value={quantStrength}
              onChange={(e) => setQuantStrength(Number(e.target.value))}
              className="w-16 accent-emerald-400"
            />
            <span className="font-mono w-7">{quantStrength}%</span>
            <button
              type="button"
              onClick={() => onUpdateNotes(quantizeMidiNotes(notes, stepSec, quantStrength / 100))}
              className="px-2 py-1 rounded bg-emerald-600 text-white font-semibold cursor-pointer"
            >
              Quantize ({gridDivision})
            </button>
            <button
              type="button"
              onClick={() => transposeAll(-12)}
              className="px-1.5 py-1 rounded bg-zinc-800 border border-zinc-700 cursor-pointer"
            >
              -1 Oct
            </button>
            <button
              type="button"
              onClick={() => transposeAll(-1)}
              className="px-1.5 py-1 rounded bg-zinc-800 border border-zinc-700 cursor-pointer"
            >
              -1 st
            </button>
            <button
              type="button"
              onClick={() => transposeAll(1)}
              className="px-1.5 py-1 rounded bg-zinc-800 border border-zinc-700 cursor-pointer"
            >
              +1 st
            </button>
            <button
              type="button"
              onClick={() => transposeAll(12)}
              className="px-1.5 py-1 rounded bg-zinc-800 border border-zinc-700 cursor-pointer"
            >
              +1 Oct
            </button>
            <label className="px-2 py-1 rounded bg-zinc-800 border border-zinc-700 cursor-pointer">
              Import .mid
              <input
                type="file"
                accept=".mid,.midi"
                className="hidden"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (f) {
                    try {
                      const parsed = parseStandardMidiFile(await f.arrayBuffer(), bpm);
                      onImportMidNotes(parsed.notes);
                    } catch {}
                  }
                  e.target.value = '';
                }}
              />
            </label>
            <button
              type="button"
              onClick={onExportMid}
              className="px-2 py-1 rounded bg-blue-600 text-white font-semibold cursor-pointer"
            >
              Export .mid
            </button>
            <button
              type="button"
              onClick={onClose}
              className="px-2.5 py-1 rounded bg-zinc-800 text-xs cursor-pointer"
            >
              Close
            </button>
          </div>
        </div>

        {/* Selected Note Quick Fine Inspector */}
        {selNote && (
          <div className="px-2.5 py-1 rounded border flex items-center gap-3 text-[10px]" style={{ background: deepBg, borderColor }}>
            <span className="font-bold text-sky-400">Selected: {midiNoteToName(selNote.pitch)}</span>
            <label className="flex items-center gap-1">
              <span>Vel:</span>
              <input
                type="range"
                min={1}
                max={127}
                value={selNote.velocity}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  onUpdateNotes(notes.map((n) => (n.id === selNote.id ? { ...n, velocity: v } : n)));
                }}
                className="w-24 accent-sky-400"
              />
              <span className="font-mono w-6">{selNote.velocity}</span>
            </label>
            <label className="flex items-center gap-1">
              <span>Len (s):</span>
              <input
                type="number"
                step={0.05}
                min={0.04}
                max={16}
                value={Number(selNote.durationSec.toFixed(3))}
                onChange={(e) => {
                  const d = Math.max(0.04, Number(e.target.value) || 0.2);
                  onUpdateNotes(notes.map((n) => (n.id === selNote.id ? { ...n, durationSec: d } : n)));
                }}
                className="w-16 px-1 py-0.5 rounded bg-zinc-900 border border-zinc-700 font-mono"
              />
            </label>
            <button
              type="button"
              onClick={() => {
                onUpdateNotes(notes.filter((n) => n.id !== selNote.id));
                setSelectedNoteId(null);
              }}
              className="ml-auto px-2 py-0.5 rounded bg-red-600 text-white font-semibold cursor-pointer"
            >
              Delete Note
            </button>
          </div>
        )}

        {/* Piano Roll Note Grid */}
        <div className="max-h-[340px] overflow-auto border rounded" style={{ background: deepBg, borderColor }}>
          {pitchRows.map((pitch) => {
            const name = midiNoteToName(pitch);
            const isBlack = name.includes('#');
            return (
              <div key={pitch} className="flex items-center border-b border-zinc-800/70 h-5">
                <button
                  type="button"
                  onClick={() => onPreviewPitch(pitch, 108)}
                  className={`w-12 shrink-0 h-full text-[9px] font-mono text-left px-1 border-r border-zinc-700 cursor-pointer ${
                    isBlack ? 'bg-zinc-900 text-zinc-400' : 'bg-zinc-800 text-zinc-100'
                  }`}
                >
                  {name}
                </button>
                <div className="flex flex-1 h-full">
                  {Array.from({ length: numCols }, (_, colIdx) => {
                    const cellStart = colIdx * stepSec;
                    const hit = notes.find(
                      (n) => n.pitch === pitch && Math.abs(n.startSec - cellStart) < stepSec * 0.45
                    );
                    const isSel = hit && hit.id === selectedNoteId;
                    return (
                      <button
                        key={colIdx}
                        type="button"
                        onClick={(ev) => {
                          if (hit) {
                            if (ev.shiftKey) {
                              setSelectedNoteId(hit.id);
                              onPreviewPitch(pitch, hit.velocity);
                            } else {
                              onUpdateNotes(notes.filter((n) => n.id !== hit.id));
                              if (selectedNoteId === hit.id) setSelectedNoteId(null);
                            }
                          } else {
                            const created: DawMidiNote = {
                              id: `mn-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
                              pitch,
                              startSec: Number(cellStart.toFixed(6)),
                              durationSec: Math.max(0.08, stepSec * 0.9),
                              velocity: 108,
                            };
                            onUpdateNotes([...notes, created]);
                            setSelectedNoteId(created.id);
                            onPreviewPitch(pitch, 108);
                          }
                        }}
                        title={hit ? `${name} · vel ${hit.velocity} (Click = Remove, Shift+Click = Inspect)` : `Add ${name}`}
                        className={`flex-1 min-w-[20px] h-full border-r cursor-pointer ${
                          colIdx % 4 === 0 ? 'border-zinc-600/80' : 'border-zinc-800/60'
                        } ${
                          isSel
                            ? 'bg-amber-400'
                            : hit
                              ? 'bg-sky-500 hover:bg-sky-400'
                              : isBlack
                                ? 'bg-zinc-950/60 hover:bg-zinc-800'
                                : 'hover:bg-zinc-800/80'
                        }`}
                      />
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>

        {/* Interactive Velocity Lane */}
        <div className="p-2 rounded border space-y-1" style={{ background: deepBg, borderColor }}>
          <div className="flex items-center justify-between text-[9px] uppercase tracking-wider opacity-75">
            <span>Velocity Lane (Click bars to set velocity 1–127)</span>
            <span>{notes.length} Notes</span>
          </div>
          <div className="flex items-end gap-1 h-14 overflow-x-auto pt-1">
            {Array.from({ length: numCols }, (_, colIdx) => {
              const cellStart = colIdx * stepSec;
              const colNotes = notes.filter((n) => Math.abs(n.startSec - cellStart) < stepSec * 0.45);
              const topNote = colNotes[0];
              const pct = topNote ? Math.round((topNote.velocity / 127) * 100) : 0;
              return (
                <div
                  key={colIdx}
                  onClick={(e) => {
                    if (!colNotes.length) return;
                    const rect = e.currentTarget.getBoundingClientRect();
                    const ratio = Math.max(0.1, Math.min(1, 1 - (e.clientY - rect.top) / rect.height));
                    const nextVel = Math.max(1, Math.min(127, Math.round(ratio * 127)));
                    const ids = new Set(colNotes.map((x) => x.id));
                    onUpdateNotes(notes.map((n) => (ids.has(n.id) ? { ...n, velocity: nextVel } : n)));
                  }}
                  title={topNote ? `Vel: ${topNote.velocity}` : 'No note on step'}
                  className="flex-1 min-w-[18px] h-full bg-zinc-900/80 border border-zinc-800 rounded-xs flex items-end cursor-pointer"
                >
                  {topNote && (
                    <div
                      className="w-full bg-cyan-400 rounded-xs transition-all"
                      style={{ height: `${pct}%` }}
                    />
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};

export interface OfflineMarketplacePreset {
  id: string;
  name: string;
  description: string;
  slots: Array<{ slotIndex: number; pluginId: string; format: 'mono' | 'mono-to-stereo' | 'stereo' }>;
}

const OFFLINE_PRO_PRESET_CHAINS: OfflineMarketplacePreset[] = [
  {
    id: 'chain-lead-vocal',
    name: 'Lead Vocal Radio Chain (EQ3 + Dyn3 + D-Verb)',
    description: 'High-pass contour EQ, crisp vocal compression, and subtle Mono→Stereo plate reverb.',
    slots: [
      { slotIndex: 0, pluginId: 'builtin:eq3', format: 'mono' },
      { slotIndex: 1, pluginId: 'builtin:dyn3', format: 'mono' },
      { slotIndex: 2, pluginId: 'builtin:dverb', format: 'mono-to-stereo' },
    ],
  },
  {
    id: 'chain-adlib-space',
    name: 'Wide Adlib & Delay Throw (Saturation + ModDelay + D-Verb)',
    description: 'Harmonic saturation with quarter-note throw delay and lush wide stereo space.',
    slots: [
      { slotIndex: 0, pluginId: 'builtin:saturation', format: 'mono' },
      { slotIndex: 1, pluginId: 'builtin:moddelay', format: 'mono-to-stereo' },
      { slotIndex: 2, pluginId: 'builtin:dverb', format: 'stereo' },
    ],
  },
  {
    id: 'chain-master-bus',
    name: 'Master Bus Glue & Limiter (EQ3 + Dyn3 + Maxim)',
    description: 'Pro Tools 64-bit Master Fader punch & ceiling protection.',
    slots: [
      { slotIndex: 0, pluginId: 'builtin:eq3', format: 'stereo' },
      { slotIndex: 1, pluginId: 'builtin:dyn3', format: 'stereo' },
      { slotIndex: 2, pluginId: 'builtin:maxim', format: 'stereo' },
    ],
  },
];

export const OfflineMarketplaceModal: React.FC<{
  open: boolean;
  onClose: () => void;
  panelBg: string;
  deepBg: string;
  borderColor: string;
  selectedTrackName: string;
  availablePlugins: AudioPluginDescriptor[];
  onApplyChainPreset: (preset: OfflineMarketplacePreset) => void;
}> = ({
  open,
  onClose,
  panelBg,
  deepBg,
  borderColor,
  selectedTrackName,
  availablePlugins,
  onApplyChainPreset,
}) => {
  const [filter, setFilter] = useState('');
  const vst3List = useMemo(
    () =>
      (availablePlugins || []).filter(
        (p) =>
          p.format === 'VST3' ||
          p.source === 'os-scan' ||
          !filter.trim() ||
          `${p.name} ${p.category} ${p.format}`.toLowerCase().includes(filter.toLowerCase())
      ),
    [availablePlugins, filter]
  );

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-4" onClick={onClose}>
      <div
        onClick={(e) => e.stopPropagation()}
        style={{ background: panelBg, borderColor }}
        className="w-[560px] max-w-[96vw] max-h-[82vh] flex flex-col rounded border p-4 shadow-2xl space-y-3"
      >
        <div className="flex items-center justify-between">
          <h3 className="font-bold text-sm">Marketplace — Offline Local VST3 &amp; Track Preset Hub</h3>
          <button type="button" onClick={onClose} className="px-2 py-0.5 rounded bg-zinc-800 text-xs cursor-pointer">
            Close
          </button>
        </div>

        <div className="space-y-1.5">
          <div className="text-[10px] font-bold uppercase tracking-wider text-sky-400">
            Factory Mix Chains (Applies to Selected Track: {selectedTrackName})
          </div>
          {OFFLINE_PRO_PRESET_CHAINS.map((ch) => (
            <div
              key={ch.id}
              className="p-2 rounded border flex items-center justify-between gap-3 text-[11px]"
              style={{ background: deepBg, borderColor }}
            >
              <div>
                <div className="font-semibold">{ch.name}</div>
                <div className="text-[10px] opacity-75">{ch.description}</div>
              </div>
              <button
                type="button"
                onClick={() => {
                  onApplyChainPreset(ch);
                  onClose();
                }}
                className="px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-500 text-white text-[10px] font-semibold shrink-0 cursor-pointer"
              >
                Load Chain
              </button>
            </div>
          ))}
        </div>

        <div className="pt-2 border-t flex-1 min-h-0 flex flex-col space-y-2" style={{ borderColor }}>
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-bold uppercase tracking-wider opacity-80">
              Installed Local Plugins ({vst3List.length})
            </span>
            <input
              type="text"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Filter local plugins..."
              className="px-2 py-0.5 rounded bg-zinc-900 border border-zinc-700 text-zinc-100 text-[10px]"
            />
          </div>
          <div className="overflow-y-auto border rounded divide-y divide-zinc-800 max-h-48" style={{ background: deepBg, borderColor }}>
            {vst3List.map((plug) => (
              <div key={plug.id} className="px-2.5 py-1.5 flex items-center justify-between text-[11px]">
                <div>
                  <span className="font-semibold">{plug.name}</span>
                  <span className="ml-2 text-[10px] opacity-65">{plug.format} · {plug.category}</span>
                </div>
                <span className="text-[9px] font-mono opacity-70">{plug.path ? 'Windows VST3' : 'Built-in Ready'}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};

export { DEFAULT_PLUGIN_PARAMS };
