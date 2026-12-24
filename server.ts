import 'dotenv/config';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import zlib from 'zlib';
import {
  KOKORO_VOICES_CATALOG,
  LocalNodeVoiceStore,
  refineDictatedTextNode,
  splitTextIntoSentencesNode,
} from './voiceNodeStore';
import { kokoroNodeEngine } from './kokoroNodeEngine';
import {
  buildParalinguisticPromptInstruction,
  clampParalinguisticRate,
  normalizeCustomParalinguisticCues,
  sanitizeVisibleAssistantReply,
} from './src/paralinguisticCues';

const WINDOWS_APP_DIR = path.resolve(process.cwd(), 'windows_app');
function getPrimaryGeminiModel(): string {
  return (process.env.SONGWRITER_GEMINI_MODEL || process.env.GEMINI_MODEL || 'gemini-4-hydrogen').trim() || 'gemini-4-hydrogen';
}
function getFallbackGeminiModel(): string {
  return (process.env.SONGWRITER_FALLBACK_MODEL || 'gemini-3.1-flash-lite').trim() || 'gemini-3.1-flash-lite';
}
let hydrogenQuotaExhaustedUntil = 0;

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

interface GenerateResultWithModel {
  response: any;
  modelUsed: string;
}

interface ScannedOsPlugin {
  id: string;
  name: string;
  vendor: string;
  format: 'AAX' | 'VST3' | 'VST2' | 'AU' | 'CLAP';
  category: 'EQ' | 'Dynamics' | 'Reverb' | 'Delay' | 'Modulation' | 'Saturation' | 'Pitch / Vocal' | 'Limiter' | 'Utility';
  source: 'os-scan';
  fileName: string;
  location: string;
  dspEngine: 'eq3' | 'dyn3' | 'dverb' | 'mod_delay' | 'saturation' | 'pitch_tune' | 'maxim_limiter' | 'gain_util';
}

function classifyPluginFromFilename(fileName: string): {
  category: ScannedOsPlugin['category'];
  dspEngine: ScannedOsPlugin['dspEngine'];
  vendor: string;
} {
  const low = fileName.toLowerCase();
  let category: ScannedOsPlugin['category'] = 'Utility';
  let dspEngine: ScannedOsPlugin['dspEngine'] = 'gain_util';
  if (/(eq|pro-q|fabfilter.*q|ssl.*eq|puigtec|api.?550|neve|filter|kirchhoff|nova|eq3|air.*eq)/i.test(low)) {
    category = 'EQ';
    dspEngine = 'eq3';
  } else if (/(limiter|maxim|l1|l2|l3|pro-l|ozone|fg-x|invisible.*limiter|loudmax|barricade)/i.test(low)) {
    category = 'Limiter';
    dspEngine = 'maxim_limiter';
  } else if (/(comp|cla-?2a|cla-?76|1176|la-?2a|dyn3|pro-c|api.?2500|distressor|rcomp|rvox|c1|c4|c6|glue|ssl.*comp|de-?esser)/i.test(low)) {
    category = 'Dynamics';
    dspEngine = 'dyn3';
  } else if (/(verb|d-?verb|valhalla|pro-r|rverb|h-reverb|altiverb|space|plate|hall|chamber|room|bricasti|eighth.*verb)/i.test(low)) {
    category = 'Reverb';
    dspEngine = 'dverb';
  } else if (/(delay|echo|h-delay|echoboy|timeless|mod.?delay|superTap|replika|crystallizer)/i.test(low)) {
    category = 'Delay';
    dspEngine = 'mod_delay';
  } else if (/(tune|autotune|auto-tune|melodyne|pitch|waves.?tune|little.?alterboy|doubler|harmonizer|meta.?tune)/i.test(low)) {
    category = 'Pitch / Vocal';
    dspEngine = 'pitch_tune';
  } else if (/(sat|decapitator|j37|kramer|tape|tube|distort|lo-?fi|saturn|rbass|rc-?20|thermal|overdrive|crush|fuzz|exciter)/i.test(low)) {
    category = 'Saturation';
    dspEngine = 'saturation';
  } else if (/(chorus|flanger|phaser|tremolo|microshift|dimension)/i.test(low)) {
    category = 'Modulation';
    dspEngine = 'mod_delay';
  }

  let vendor = 'Installed Plugin';
  if (/waves|waveShell|cla-|h-delay|rvox|l1|l2|l3|j37|puigtec/i.test(low)) vendor = 'Waves';
  else if (/fabfilter|pro-[qcrls]/i.test(low)) vendor = 'FabFilter';
  else if (/uad|universal audio|teletronix|1176|pultec|neve|studer/i.test(low)) vendor = 'Universal Audio (UAD)';
  else if (/antares|auto-tune|autotune/i.test(low)) vendor = 'Antares';
  else if (/soundtoys|decapitator|echoboy|little.*alterboy|microshift/i.test(low)) vendor = 'Soundtoys';
  else if (/valhalla/i.test(low)) vendor = 'Valhalla DSP';
  else if (/avid|air|dyn3|eq3|d-verb|maxim|mod delay/i.test(low)) vendor = 'Avid / AIR';
  else if (/izotope|ozone|nectar|neutron/i.test(low)) vendor = 'iZotope';
  else if (/celemony|melodyne/i.test(low)) vendor = 'Celemony';
  else if (/slate|fg-/i.test(low)) vendor = 'Slate Digital';
  else if (/ssl|solid state logic/i.test(low)) vendor = 'SSL';
  else if (/xln|rc-?20/i.test(low)) vendor = 'XLN Audio';

  return { category, dspEngine, vendor };
}

function scanInstalledAudioPlugins(): { plugins: ScannedOsPlugin[]; scannedRoots: string[]; platform: string } {
  const homeDir = process.env.HOME || process.env.USERPROFILE || '';
  const platform = process.platform;
  const candidateRoots: string[] = [];

  if (platform === 'win32') {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const common = process.env.CommonProgramFiles || path.join(pf, 'Common Files');
    candidateRoots.push(
      path.join(common, 'VST3'),
      path.join(common, 'Avid', 'Audio', 'Plug-Ins'),
      path.join(common, 'CLAP'),
      path.join(pf, 'VSTPlugins'),
      path.join(pf, 'Steinberg', 'VSTPlugins'),
      path.join(pf86, 'Steinberg', 'VSTPlugins'),
      path.join(pf86, 'VSTPlugins')
    );
  } else if (platform === 'darwin') {
    candidateRoots.push(
      '/Library/Audio/Plug-Ins/VST3',
      '/Library/Audio/Plug-Ins/VST',
      '/Library/Audio/Plug-Ins/Components',
      '/Library/Audio/Plug-Ins/CLAP',
      '/Library/Application Support/Avid/Audio/Plug-Ins',
      ...(homeDir
        ? [
            path.join(homeDir, 'Library/Audio/Plug-Ins/VST3'),
            path.join(homeDir, 'Library/Audio/Plug-Ins/Components'),
            path.join(homeDir, 'Library/Audio/Plug-Ins/CLAP'),
          ]
        : [])
    );
  } else {
    candidateRoots.push(
      '/usr/lib/vst3',
      '/usr/local/lib/vst3',
      '/usr/lib/vst',
      '/usr/local/lib/vst',
      '/usr/lib/clap',
      '/usr/local/lib/clap',
      ...(homeDir
        ? [
            path.join(homeDir, '.vst3'),
            path.join(homeDir, '.vst'),
            path.join(homeDir, '.clap'),
          ]
        : [])
    );
  }

  const extFormatMap: Array<[string, ScannedOsPlugin['format']]> = [
    ['.aaxplugin', 'AAX'],
    ['.vst3', 'VST3'],
    ['.component', 'AU'],
    ['.clap', 'CLAP'],
    ['.dll', 'VST2'],
    ['.vst', 'VST2'],
    ['.so', 'VST2'],
  ];

  const scannedRoots: string[] = [];
  const seenKeys = new Set<string>();
  const plugins: ScannedOsPlugin[] = [];

  const walk = (dir: string, depth: number) => {
    if (depth > 3 || plugins.length >= 250) return;
    let items: fs.Dirent[];
    try {
      items = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const item of items) {
      if (plugins.length >= 250) break;
      if (item.name.startsWith('.')) continue;
      const full = path.resolve(dir, item.name);
      const lowName = item.name.toLowerCase();
      const matchedExt = extFormatMap.find(([ext]) => lowName.endsWith(ext));
      if (matchedExt) {
        const [ext, format] = matchedExt;
        // Skip system helper dlls inside non-VST folders just in case
        const cleanName = item.name.slice(0, item.name.length - ext.length).trim() || item.name;
        const dedupeKey = `${cleanName.toLowerCase()}::${format}`;
        if (!seenKeys.has(dedupeKey)) {
          seenKeys.add(dedupeKey);
          const { category, dspEngine, vendor } = classifyPluginFromFilename(cleanName);
          plugins.push({
            id: `os-${format.toLowerCase()}-${plugins.length + 1}`,
            name: cleanName,
            vendor,
            format,
            category,
            source: 'os-scan',
            fileName: item.name,
            location: full,
            dspEngine,
          });
        }
        // Do not descend inside .vst3/.aaxplugin/.component bundles
        continue;
      }
      if (item.isDirectory()) {
        walk(full, depth + 1);
      }
    }
  };

  for (const root of candidateRoots) {
    const resolvedRoot = path.resolve(root);
    try {
      if (fs.existsSync(resolvedRoot) && fs.statSync(resolvedRoot).isDirectory()) {
        scannedRoots.push(resolvedRoot);
        walk(resolvedRoot, 0);
      }
    } catch {}
  }

  plugins.sort((a, b) => a.name.localeCompare(b.name));
  return { plugins, scannedRoots, platform };
}

function stripReasoningMarkup(raw: string): string {
  let out = String(raw || '');
  if (!out) return '';
  const finalMatch = out.match(
    /<\|channel\|>\s*final\s*<\|message\|>([\s\S]*?)(?:<\|return\|>|<\|end\|>|<\|call\|>|$)/i
  );
  if (finalMatch && finalMatch[1]) {
    out = finalMatch[1];
  } else {
    out = out.replace(
      /<\|channel\|>\s*(?:thought|analysis|reasoning)\s*<\|message\|>[\s\S]*?(?=<\|channel\|>|<\|end\|>|$)/gi,
      ''
    );
    out = out.replace(/<\|(?:start|end|return|message|im_start|im_end|eot_id)\|>/gi, '');
  }
  out = out.replace(/<\s*(think|thought|thinking)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '');
  out = out.replace(/<\s*(think|thought|thinking)\b[^>]*>[\s\S]*$/gi, '');
  return out.trim();
}

export function extractResponseTextSafe(resp: any): string {
  const parts = resp?.candidates?.[0]?.content?.parts;
  if (Array.isArray(parts)) {
    const answerJoined = stripReasoningMarkup(
      parts
        .filter((p: any) => typeof p?.text === 'string' && !p?.thought)
        .map((p: any) => p.text)
        .join('')
    );
    if (answerJoined) return answerJoined;
  }
  const direct = typeof resp?.text === 'string' ? stripReasoningMarkup(resp.text) : '';
  if (direct) return direct;
  return '';
}

export function parseJsonObjectSafe(rawText: string): Record<string, any> | null {
  const raw = stripReasoningMarkup(String(rawText || ''));
  if (!raw) return null;
  const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  try {
    const direct = JSON.parse(cleaned);
    if (direct && typeof direct === 'object' && !Array.isArray(direct)) {
      return direct as Record<string, any>;
    }
  } catch {}

  const fenceMatch = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch && fenceMatch[1]) {
    try {
      const inner = JSON.parse(fenceMatch[1].trim());
      if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
        return inner as Record<string, any>;
      }
    } catch {}
  }

  for (let start = 0; start < raw.length; start++) {
    if (raw[start] !== '{') continue;
    let depth = 0;
    let inString = false;
    let escapeNext = false;
    for (let end = start; end < raw.length; end++) {
      const ch = raw[end];
      if (inString) {
        if (escapeNext) {
          escapeNext = false;
        } else if (ch === '\\') {
          escapeNext = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === '"') {
        inString = true;
      } else if (ch === '{') {
        depth++;
      } else if (ch === '}') {
        depth--;
        if (depth === 0) {
          const candidate = raw.slice(start, end + 1);
          try {
            const obj = JSON.parse(candidate);
            if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
              return obj as Record<string, any>;
            }
          } catch {}
          break;
        }
      }
    }
  }
  return null;
}

export function formatBarBeatFromSec(timeSec: number, bpm: number, gridOriginSec = 0): string {
  if (!Number.isFinite(timeSec) || !Number.isFinite(bpm) || bpm <= 0) return '';
  const origin = Number.isFinite(gridOriginSec) ? gridOriginSec : 0;
  const beatSec = 60 / bpm;
  const totalBeats = (timeSec - origin) / beatSec;
  const snappedQuarter = Math.round(totalBeats * 4) / 4;
  const flooredBeat = Math.floor(snappedQuarter + 1e-6);
  const barRaw = Math.floor(flooredBeat / 4);
  const barNumber = barRaw >= 0 ? barRaw + 1 : barRaw;
  const beatInBar = (((flooredBeat % 4) + 4) % 4) + 1;
  const subFrac = Number((snappedQuarter - flooredBeat).toFixed(2));
  if (Math.abs(subFrac) >= 0.12) {
    return `Bar ${barNumber} | Beat ${beatInBar}+${Math.round(subFrac * 100)}%`;
  }
  return `Bar ${barNumber} | Beat ${beatInBar}`;
}

export function buildCompatibleModelRequest(
  params: Omit<Parameters<GoogleGenAI['models']['generateContent']>[0], 'model'> & { model?: string },
  currentModel: string,
  opts: {
    stripThinkingConfig: boolean;
    stripSchemaConfig: boolean;
    foldSystemInstruction: boolean;
    stripUnsupportedInlineData: boolean;
  }
) {
  const origCfg = (params.config || {}) as Record<string, any>;
  const wantedJson = Boolean(origCfg.responseSchema || /json/i.test(String(origCfg.responseMimeType || '')));
  const baseCfg: Record<string, any> = { ...origCfg };

  const cleanModel = String(currentModel || '').trim();
  const isGemini4 = /(?:^|\/)gemini-4(?!-live)/i.test(cleanModel);
  const isGemini5Plus = /(?:^|\/)gemini-[5-9](?:[.-]|$)/i.test(cleanModel);
  const isNonThinkingSpecialty = /(?:live|tts|image|transcribe|embedding|decision)/i.test(cleanModel);
  const supportsThinkingLevel =
    /(?:^|\/)gemini-[3-9](?:[.-]|$)/i.test(cleanModel) && !isNonThinkingSpecialty;

  // Never send deprecated sampling parameters or thinkingBudget to Gemini 4+ models
  if (isGemini4 || isGemini5Plus) {
    delete baseCfg.temperature;
    delete baseCfg.topP;
    delete baseCfg.topK;
    delete baseCfg.candidateCount;
    if (baseCfg.thinkingConfig && typeof baseCfg.thinkingConfig === 'object') {
      const tc = { ...baseCfg.thinkingConfig };
      delete tc.thinkingBudget;
      baseCfg.thinkingConfig = tc;
    }
  }

  if (opts.stripThinkingConfig || !supportsThinkingLevel) {
    delete baseCfg.thinkingConfig;
  } else if (baseCfg.thinkingConfig) {
    const requestedLevel = baseCfg.thinkingConfig?.thinkingLevel;
    if (/helium/i.test(cleanModel)) {
      baseCfg.thinkingConfig = { thinkingLevel: ThinkingLevel.HIGH };
    } else if (/flash-lite/i.test(cleanModel) && !isGemini4 && !isGemini5Plus) {
      baseCfg.thinkingConfig = { thinkingLevel: ThinkingLevel.MINIMAL };
    } else if (isGemini4) {
      let nextLevel = requestedLevel || ThinkingLevel.LOW;
      if (nextLevel === ThinkingLevel.MINIMAL || String(nextLevel).toUpperCase() === 'MINIMAL') {
        nextLevel = ThinkingLevel.LOW;
      }
      if (
        String(nextLevel).toUpperCase() === 'XHIGH' &&
        !/(?:hydrogen|neon)/i.test(cleanModel)
      ) {
        nextLevel = ThinkingLevel.HIGH;
      }
      baseCfg.thinkingConfig = { thinkingLevel: nextLevel };
    } else if (/gemini-3/i.test(cleanModel)) {
      let nextLevel = requestedLevel || ThinkingLevel.LOW;
      if (String(nextLevel).toUpperCase() === 'XHIGH') nextLevel = ThinkingLevel.HIGH;
      if (String(nextLevel).toUpperCase() === 'MINIMAL' && !/flash-lite/i.test(cleanModel)) {
        nextLevel = ThinkingLevel.LOW;
      }
      baseCfg.thinkingConfig = { thinkingLevel: nextLevel };
    }
  }

  if (opts.stripSchemaConfig) {
    delete baseCfg.responseSchema;
    delete baseCfg.responseMimeType;
  }

  let foldedSysPrefix = '';
  if (opts.foldSystemInstruction && typeof baseCfg.systemInstruction === 'string' && baseCfg.systemInstruction.trim()) {
    foldedSysPrefix = `SYSTEM INSTRUCTIONS:\n${baseCfg.systemInstruction.trim()}\n\n`;
    delete baseCfg.systemInstruction;
  }

  const schemaFallbackHint =
    opts.stripSchemaConfig && wantedJson
      ? '[Output format: Return strictly valid JSON with no extra commentary.]\n\n'
      : '';

  let nextContents: any = params.contents;
  if (opts.stripUnsupportedInlineData || foldedSysPrefix || schemaFallbackHint) {
    const origContents = params.contents as any;
    const isContentArray =
      Array.isArray(origContents) &&
      origContents.length > 0 &&
      origContents.some((c: any) => c && typeof c === 'object' && Array.isArray(c.parts));

    if (isContentArray) {
      let strippedMedia = false;
      const cloned = origContents.map((c: any) => {
        const cParts = Array.isArray(c?.parts) ? c.parts : [];
        const kept = cParts.filter((p: any) => {
          if (opts.stripUnsupportedInlineData && p && typeof p === 'object' && p.inlineData) {
            strippedMedia = true;
            return false;
          }
          return true;
        });
        return { ...c, parts: kept };
      });
      const mediaNote = strippedMedia
        ? '[Compatibility note: Direct inline audio/image binary parts were omitted for this text-only model; follow all acoustic telemetry, BPM, Key, synced Grid, Waveform Contour, Image descriptions, and Marker instructions below.]\n\n'
        : '';
      const prefix = `${foldedSysPrefix}${mediaNote}${schemaFallbackHint}`;
      if (prefix) {
        const firstUser = cloned.find((c: any) => !c.role || c.role === 'user') || cloned[0];
        if (firstUser && Array.isArray(firstUser.parts)) {
          const tIdx = firstUser.parts.findIndex((p: any) => p && typeof p === 'object' && typeof p.text === 'string');
          if (tIdx >= 0) {
            firstUser.parts[tIdx] = { ...firstUser.parts[tIdx], text: `${prefix}${firstUser.parts[tIdx].text}` };
          } else {
            firstUser.parts.unshift({ text: prefix.trim() });
          }
        }
      }
      nextContents = cloned;
    } else {
      const rawParts = Array.isArray(origContents?.parts)
        ? origContents.parts
        : Array.isArray(origContents)
        ? origContents
        : null;
      if (Array.isArray(rawParts)) {
        let strippedMedia = false;
        const filteredParts = rawParts.filter((p: any) => {
          if (opts.stripUnsupportedInlineData && p && typeof p === 'object' && p.inlineData) {
            strippedMedia = true;
            return false;
          }
          return true;
        });
        const mediaNote = strippedMedia
          ? '[Compatibility note: Direct inline audio/image binary parts were omitted for this text-only model; follow all acoustic telemetry, BPM, Key, synced Grid, Waveform Contour, Image descriptions, and Marker instructions below.]\n\n'
          : '';
        const prefix = `${foldedSysPrefix}${mediaNote}${schemaFallbackHint}`;
        if (prefix) {
          const idx = filteredParts.findIndex((p: any) => p && typeof p === 'object' && typeof p.text === 'string');
          if (idx >= 0) {
            filteredParts[idx] = { ...filteredParts[idx], text: `${prefix}${filteredParts[idx].text}` };
          } else {
            filteredParts.push({ text: prefix.trim() });
          }
        }
        nextContents = Array.isArray(origContents) ? filteredParts : { ...(origContents || {}), parts: filteredParts };
      } else if (typeof origContents === 'string' && (foldedSysPrefix || schemaFallbackHint)) {
        nextContents = `${foldedSysPrefix}${schemaFallbackHint}${origContents}`;
      }
    }
  }

  return {
    ...params,
    model: currentModel,
    contents: nextContents,
    config: baseCfg,
  };
}

function callWithTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timeout after ${Math.round(timeoutMs / 1000)}s waiting for ${label}`));
    }, timeoutMs);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

export async function generateContentWithRetryAndFallback(
  ai: GoogleGenAI,
  params: Omit<Parameters<GoogleGenAI['models']['generateContent']>[0], 'model'> & { model?: string },
  options?: { forcePlainTextFallback?: boolean; timeoutMs?: number }
): Promise<GenerateResultWithModel> {
  const primaryModel = getPrimaryGeminiModel();
  const fallbackModel = getFallbackGeminiModel();
  const preferFallback = Date.now() < hydrogenQuotaExhaustedUntil;
  const requestedModel = typeof params.model === 'string' ? params.model.trim() : '';
  const modelsToTry = Array.from(
    new Set(
      (requestedModel
        ? [requestedModel, primaryModel, fallbackModel]
        : preferFallback
        ? [fallbackModel, primaryModel]
        : [primaryModel, fallbackModel]
      ).filter(Boolean)
    )
  );

  const attemptTimeoutMs = Math.max(15_000, Number(options?.timeoutMs || 55_000));
  let lastErr: unknown;
  for (let mIdx = 0; mIdx < modelsToTry.length; mIdx++) {
    const currentModel = modelsToTry[mIdx];
    const isPrimary = currentModel === primaryModel;
    let stripThinkingConfig = false;
    let stripSchemaConfig = Boolean(options?.forcePlainTextFallback);
    let foldSystemInstruction = false;
    let stripUnsupportedInlineData = false;
    let transientRetries = 0;
    const maxTransientRetries = 1;

    for (let compatPass = 0; compatPass < 6; compatPass++) {
      try {
        const modelParams = buildCompatibleModelRequest(params, currentModel, {
          stripThinkingConfig,
          stripSchemaConfig,
          foldSystemInstruction,
          stripUnsupportedInlineData,
        });
        const resp = await callWithTimeout(
          ai.models.generateContent(modelParams),
          attemptTimeoutMs,
          currentModel
        );
        if (!extractResponseTextSafe(resp)) {
          const cfgObj = (params.config || {}) as Record<string, any>;
          if (!stripThinkingConfig && cfgObj.thinkingConfig) {
            stripThinkingConfig = true;
            continue;
          }
          if (!stripSchemaConfig && (cfgObj.responseSchema || cfgObj.responseMimeType)) {
            stripSchemaConfig = true;
            continue;
          }
          const c = params.contents as any;
          const pts = Array.isArray(c?.parts) ? c.parts : Array.isArray(c) ? c : [];
          const hasInlineData = pts.some(
            (p: any) =>
              Boolean(p?.inlineData) ||
              (Array.isArray(p?.parts) && p.parts.some((sub: any) => Boolean(sub?.inlineData)))
          );
          if (hasInlineData && !stripUnsupportedInlineData) {
            stripUnsupportedInlineData = true;
            continue;
          }
          const finishReason = resp?.candidates?.[0]?.finishReason;
          throw new Error(
            `Empty response from ${currentModel}${finishReason ? ` (${String(finishReason)})` : ''}`
          );
        }
        return { response: resp, modelUsed: currentModel };
      } catch (err: any) {
        lastErr = err;
        const msg = err instanceof Error ? err.message : String(err);
        const isAuthError = /\b(401|403|API_KEY_INVALID|PERMISSION_DENIED|UNAUTHENTICATED)\b/i.test(msg);
        if (isAuthError) {
          throw err;
        }

        const isQuota = /\b(429|RESOURCE_EXHAUSTED|quota exceeded|limit exceeded)\b/i.test(msg);
        if (isQuota) {
          if (isPrimary) {
            hydrogenQuotaExhaustedUntil = Date.now() + 10 * 60 * 1000;
          }
          break;
        }

        const isMissingModel =
          /\b(404|NOT_FOUND)\b/i.test(msg) ||
          /(model.*not found|unknown model|does not exist|not supported for generateContent)/i.test(msg);
        if (isMissingModel) {
          break;
        }

        const cfgObj = (params.config || {}) as Record<string, any>;
        const needsThinkStrip =
          /(thinking|thought|reasoning)/i.test(msg) && !stripThinkingConfig && Boolean(cfgObj.thinkingConfig);
        const needsSchemaStrip =
          /(response.?schema|response.?mime|schema|structured|json.?mode|mime.?type)/i.test(msg) &&
          !stripSchemaConfig &&
          Boolean(cfgObj.responseSchema || cfgObj.responseMimeType);
        const needsSysFold =
          /(system.?instruction|developer.?instruction)/i.test(msg) &&
          !foldSystemInstruction &&
          Boolean(cfgObj.systemInstruction);
        const hasInlineData = (() => {
          const c = params.contents as any;
          const pts = Array.isArray(c?.parts) ? c.parts : Array.isArray(c) ? c : [];
          return pts.some(
            (p: any) =>
              Boolean(p?.inlineData) ||
              (Array.isArray(p?.parts) && p.parts.some((sub: any) => Boolean(sub?.inlineData)))
          );
        })();
        const needsMediaStrip =
          hasInlineData &&
          !stripUnsupportedInlineData &&
          /(inline.?data|payload size|too large|entity too large|413|unable to process input|failed to decode|cannot decode|unsupported.*(mime|audio|image|modality|input|file)|does not support.*(audio|image|media|modality)|multimodal)/i.test(
            msg
          );

        if (needsThinkStrip || needsSchemaStrip || needsSysFold || needsMediaStrip) {
          if (needsThinkStrip) stripThinkingConfig = true;
          if (needsSchemaStrip) stripSchemaConfig = true;
          if (needsSysFold) foldSystemInstruction = true;
          if (needsMediaStrip) stripUnsupportedInlineData = true;
          continue;
        }

        // Generic 400 INVALID_ARGUMENT fallback for future models with unfamiliar error messages
        const isGenericBadRequest = /\b(400|INVALID_ARGUMENT|BAD_REQUEST|UNSUPPORTED)\b/i.test(msg);
        if (
          isGenericBadRequest &&
          ((!stripThinkingConfig && Boolean(cfgObj.thinkingConfig)) ||
            (!stripSchemaConfig && Boolean(cfgObj.responseSchema || cfgObj.responseMimeType)) ||
            (!foldSystemInstruction && Boolean(cfgObj.systemInstruction)) ||
            (hasInlineData && !stripUnsupportedInlineData))
        ) {
          if (cfgObj.thinkingConfig) stripThinkingConfig = true;
          if (cfgObj.responseSchema || cfgObj.responseMimeType) stripSchemaConfig = true;
          if (cfgObj.systemInstruction) foldSystemInstruction = true;
          if (hasInlineData) stripUnsupportedInlineData = true;
          continue;
        }

        const isTransient = /\b(500|502|503|504|INTERNAL|UNAVAILABLE|DEADLINE_EXCEEDED|Timeout|ECONNRESET|ETIMEDOUT|fetch failed)\b/i.test(
          msg
        );
        if (isTransient && transientRetries < maxTransientRetries) {
          transientRetries++;
          await new Promise((r) => setTimeout(r, 450));
          continue;
        }
        break;
      }
    }
  }
  throw lastErr;
}

function splitPreviewSuggestions(rawText: string, expectedCount: number): string[] {
  const text = (rawText || '').trim();
  if (!text) return [];
  if (text.includes('---OPTION---')) {
    return text
      .split('---OPTION---')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, Math.max(1, expectedCount));
  }
  if (expectedCount > 1 && /^Option\s+\d+\s*:/m.test(text)) {
    const parts = text
      .split(/^Option\s+\d+\s*:\s*/m)
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length) return parts.slice(0, expectedCount);
  }
  return [text];
}

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

interface ZipEntry {
  relPath: string;
  data: Buffer;
}

function collectBundleFiles(dir: string, base: string = dir): ZipEntry[] {
  const entries: ZipEntry[] = [];
  if (!fs.existsSync(dir)) return entries;

  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, item.name);
    if (item.name === '__pycache__' || item.name.endsWith('.pyc')) continue;
    if (item.isDirectory()) {
      entries.push(...collectBundleFiles(fullPath, base));
    } else if (item.isFile()) {
      const rel = path.relative(base, fullPath).split(path.sep).join('/');
      entries.push({
        relPath: `SongwriterAI/${rel}`,
        data: fs.readFileSync(fullPath),
      });
    }
  }
  return entries;
}

function buildSourceReviewText(): string {
  const entries = collectBundleFiles(WINDOWS_APP_DIR)
    .map((e) => ({
      relPath: e.relPath.replace(/^SongwriterAI\//, ''),
      content: e.data.toString('utf8'),
    }))
    .sort((a, b) => a.relPath.localeCompare(b.relPath));

  const lines: string[] = [
    'SONGWRITERAI - MILESTONE 1 SOURCE REVIEW EXPORT',
    '='.repeat(80),
    'Excludes models, executables, runtime archives, caches, logs, user projects, uploaded media, and secrets.',
    '',
    'FILE TREE:',
    ...entries.map((e) => `  - ${e.relPath}`),
    '',
  ];

  for (const entry of entries) {
    lines.push('='.repeat(80));
    lines.push(`FILE: ${entry.relPath}`);
    lines.push('='.repeat(80));
    lines.push(entry.content);
    lines.push('');
  }

  return lines.join('\n');
}

function buildZipBuffer(entries: ZipEntry[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.relPath, 'utf8');
    const compressed = zlib.deflateRawSync(entry.data);
    const crc = crc32(entry.data);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(entry.data.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(entry.data.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

export function resolveServerAiModelForTask(
  task: string,
  modelSettings?: Record<string, any> | null,
  fallbackPrimary = getPrimaryGeminiModel()
): string {
  const mode =
    modelSettings?.mode === 'fast' || modelSettings?.mode === 'expert' || modelSettings?.mode === 'auto'
      ? modelSettings.mode
      : 'auto';
  const taskSlotKey: Record<string, string> = {
    chat: 'llm',
    fast: 'llm',
    lyrics: 'lyrics',
    rhymes: 'rhymes',
    image: 'image',
    audio_analysis: 'audioAnalysis',
    daw_automation: 'dawAutomation',
    expert: 'llm',
  };
  const slotKey = taskSlotKey[task] || 'llm';
  const rawOverride = typeof modelSettings?.[slotKey] === 'string' ? modelSettings[slotKey].trim() : '';
  if (
    rawOverride &&
    rawOverride !== 'auto' &&
    !rawOverride.toLowerCase().includes('windows') &&
    !rawOverride.toLowerCase().includes('reserved')
  ) {
    return rawOverride.split(' ')[0];
  }
  if (mode === 'fast' && task !== 'image') return 'gemini-helium';
  if (mode === 'expert' && task !== 'image') return fallbackPrimary;
  if (task === 'fast' || task === 'rhymes') return 'gemini-helium';
  if (task === 'image') return 'gemini-nano-banana-3';
  return fallbackPrimary;
}

const ALLOWED_STUDIO_ACTION_TYPES = new Set<string>([
  'set_lyrics',
  'append_lyrics',
  'replace_lyrics',
  'update_brief',
  'update_bpm_key',
  'update_main_inst_notes',
  'daw_create_track',
  'daw_add_plugin',
  'daw_update_plugin',
  'daw_update_track',
  'generate_image',
]);

export function parseStudioActionsFromAssistantText(rawText: string): {
  cleanText: string;
  studioActions: Array<Record<string, any>>;
} {
  const source = String(rawText || '');
  const fenceRegex = /```studio-actions\s*([\s\S]*?)```/gi;
  const collected: Array<Record<string, any>> = [];
  let match: RegExpExecArray | null = null;
  while ((match = fenceRegex.exec(source)) !== null) {
    const body = String(match[1] || '').trim();
    if (!body) continue;
    try {
      const parsed = JSON.parse(body);
      const arr = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.actions) ? parsed.actions : [];
      for (const item of arr) {
        if (item && typeof item === 'object' && typeof item.type === 'string' && ALLOWED_STUDIO_ACTION_TYPES.has(item.type)) {
          collected.push(item as Record<string, any>);
        }
      }
    } catch {
      // Ignore malformed action JSON block safely while preserving prose
    }
  }
  const cleanText = source.replace(fenceRegex, '').trim();
  return { cleanText: cleanText || (collected.length > 0 ? 'Applied requested studio changes.' : ''), studioActions: collected };
}

function extractInteractionText(interaction: any): string {
  if (typeof interaction?.output_text === 'string' && interaction.output_text.trim()) {
    return interaction.output_text.trim();
  }
  const outputs = Array.isArray(interaction?.outputs) ? interaction.outputs : [];
  const fromOutputs = outputs
    .filter((o: any) => typeof o?.text === 'string' && o.text.trim())
    .map((o: any) => o.text.trim())
    .join('\n')
    .trim();
  if (fromOutputs) return fromOutputs;
  const steps = Array.isArray(interaction?.steps) ? interaction.steps : [];
  const fromSteps: string[] = [];
  for (const step of steps) {
    if (step?.type !== 'model_output' || !Array.isArray(step?.content)) continue;
    for (const block of step.content) {
      if (block?.type === 'text' && typeof block?.text === 'string' && block.text.trim()) {
        fromSteps.push(block.text.trim());
      }
    }
  }
  return fromSteps.join('\n').trim();
}

export function createApiApp(options?: {
  getGeminiClientOverride?: () => GoogleGenAI | null;
  voiceDataDir?: string;
}): express.Express {
  const resolveGeminiClient = (): GoogleGenAI | null =>
    options?.getGeminiClientOverride ? options.getGeminiClientOverride() : getGeminiClient();
  const voiceStore = new LocalNodeVoiceStore(options?.voiceDataDir);
  const app = express();
  app.use(express.json({ limit: '150mb' }));
  app.use((_req, res, next) => {
    res.setHeader(
      'Permissions-Policy',
      'microphone=*, display-capture=*, autoplay=*, clipboard-read=*, clipboard-write=*'
    );
    next();
  });
  const transformersDistDir = path.resolve(process.cwd(), 'node_modules', '@huggingface', 'transformers', 'dist');
  if (fs.existsSync(transformersDistDir)) {
    app.use('/kokoro-wasm', express.static(transformersDistDir, { maxAge: '7d' }));
  }

  const tryVoiceSidecar = async (
    routePath: string,
    method: string,
    body?: any
  ): Promise<{ status: number; payload: any } | null> => {
    const base = (process.env.LOCAL_VOICE_SERVER_URL || '').trim().replace(/\/+$/, '');
    if (!base) return null;
    try {
      const resp = await fetch(`${base}${routePath}`, {
        method,
        headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(15000),
      });
      const payload = await resp.json().catch(() => null);
      if (payload !== null) return { status: resp.status, payload };
    } catch {}
    return null;
  };

  app.get('/api/status', (_req, res) => {
    const geminiConfigured = Boolean(resolveGeminiClient());
    res.json({
      cloudPreview: true,
      windowsBackendReachable: false,
      geminiConfigured,
      targetRoot: 'D:\\SongwriterAI',
      message: geminiConfigured
        ? 'AI Songwriter Studio connected to Gemini vision, audio wave, grid, and lyric synthesis. Export bundle for offline Windows Qwen3-4B.'
        : 'Running in AI Studio cloud sandbox. Windows 127.0.0.1 backend and local Qwen3-4B model on D:\\SongwriterAI are not accessible here.',
    });
  });

  app.get('/api/capture-environment', (req, res) => {
    const ua = String(req.headers['user-agent'] || '');
    const isAndroidUa = /Android|SamsungBrowser/i.test(ua);
    const isWindowsUa = /Windows NT|Win64|Win32/i.test(ua);
    const isDeX = /DeX/i.test(ua);
    res.json({
      platform: isAndroidUa ? (isDeX ? 'samsung-dex-phone' : 'android-phone') : isWindowsUa ? 'windows-pc-desktop' : 'web-desktop',
      permissionsPolicyHeader: 'microphone=*, display-capture=*, autoplay=*',
      recordAudioPriority: isAndroidUa
        ? ['Phone Microphone (Galaxy S9 / Android HAL)', 'Uncompressed mono/raw fallback', 'Internal audio bus fallback']
        : ['Pro USB Interface (Apollo Twin USB / UAD / Focusrite, +48V unrestricted sample rate)', 'Uncompressed raw PC stereo/mono mic', 'Internal audio bus fallback'],
      screenAudioPriority: isAndroidUa
        ? ['MediaProjection Screen/App Audio (keep paired video track alive via headless muted sink)', 'Android Remote Submix / System Loopback', 'In-app WebAudio/Media bus']
        : ['PC Display/Tab System Audio (with video paused on desktop)', 'Windows WASAPI Loopback / Stereo Mix (excluding phone mics)', 'In-app WebAudio/Media bus'],
      targetRoot: 'D:\\SongwriterAI',
    });
  });

  app.get('/api/audio-plugins/installed', (_req, res) => {
    try {
      const result = scanInstalledAudioPlugins();
      res.json(result);
    } catch (err) {
      res.status(500).json({
        plugins: [],
        scannedRoots: [],
        platform: process.platform,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.post('/api/preview/analyze-image', async (req, res) => {
    const ai = resolveGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: 'Gemini API key is not configured in server environment.',
      });
      return;
    }
    try {
      const body = req.body || {};
      const imageBase64 = String(body.imageBase64 || '').trim();
      const mimeType = String(body.mimeType || 'image/png').trim() || 'image/png';
      const fileName = String(body.fileName || 'artwork').trim();
      const croppedImageBase64 = String(body.croppedImageBase64 || '').trim();
      const cropSummary = String(body.cropSummary || '').trim();
      if (!imageBase64) {
        res.status(400).json({ error: 'imageBase64 is required.' });
        return;
      }

      const parts: Array<{ inlineData?: { mimeType: string; data: string }; text?: string }> = [
        {
          inlineData: {
            mimeType,
            data: imageBase64,
          },
        },
      ];

      if (croppedImageBase64) {
        parts.push({
          inlineData: {
            mimeType: 'image/jpeg',
            data: croppedImageBase64,
          },
        });
      }

      const cropHint = croppedImageBase64
        ? ` The second image shows the exact zoomed/cropped frame currently displayed (${cropSummary || 'cropped area'}); include what the cropped focus emphasizes.`
        : '';

      parts.push({
        text:
          `Analyze this uploaded Song Album Artwork (${fileName}) accurately.${cropHint} ` +
          'Describe the exact visible subject(s), scene/setting, action or composition, lighting, color palette, atmosphere, and any readable text in the image in 1 to 2 concise descriptive sentences (max 220 characters). ' +
          'Do NOT include pixel dimensions, file size, or the filename. Output ONLY the plain description.',
      });

      const requestedModel = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : undefined;
      const { response, modelUsed } = await generateContentWithRetryAndFallback(ai, {
        model: requestedModel,
        contents: { parts },
        config: {
          systemInstruction:
            'You are a precise visual analyst for songwriters. Describe strictly what is actually visible in the image clearly and concisely without guessing unseen details, pixel dimensions, or filenames.',
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        },
      });

      const description = extractResponseTextSafe(response).replace(/\s+/g, ' ').slice(0, 260);
      if (!description) {
        res.status(502).json({ error: 'Gemini returned an empty image description.' });
        return;
      }
      res.json({ description, model: modelUsed });
    } catch (err) {
      res.status(502).json({
        error: `Image analysis failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  });

  app.post('/api/preview/analyze-audio', async (req, res) => {
    const ai = resolveGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: 'Gemini API key is not configured in server environment.',
      });
      return;
    }
    try {
      const body = req.body || {};
      const audioBase64 = String(body.audioBase64 || '').trim();
      const rawMime = String(body.mimeType || 'audio/wav').trim().toLowerCase();
      const mimeType = rawMime.startsWith('audio/') ? rawMime.split(';')[0] : 'audio/wav';
      const fileName = String(body.fileName || 'audio').trim();
      const localTelemetry = String(body.localTelemetry || '').trim();
      const isMainInstrumental = Boolean(body.isMainInstrumental);
      const fnHints = body.filenameHints && typeof body.filenameHints === 'object' ? (body.filenameHints as Record<string, any>) : null;
      if (!audioBase64) {
        res.status(400).json({ error: 'audioBase64 is required.' });
        return;
      }
      if (audioBase64.length > 16_000_000) {
        res.status(413).json({ error: 'Audio payload too large for direct analysis.' });
        return;
      }

      const fnHintText = fnHints
        ? [
            fnHints.title ? `Title="${String(fnHints.title)}"` : '',
            fnHints.bpm ? `ExplicitBPM=${fnHints.bpm}` : '',
            fnHints.key ? `ExplicitKey="${String(fnHints.key)}"` : '',
            fnHints.mainProducer ? `Producer="${String(fnHints.mainProducer)}"` : '',
          ]
            .filter(Boolean)
            .join(', ')
        : '';

      const requestedModel = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : undefined;
      const { response, modelUsed } = await generateContentWithRetryAndFallback(ai, {
        model: requestedModel,
        contents: {
          parts: [
            {
              inlineData: {
                mimeType,
                data: audioBase64,
              },
            },
            {
              text:
                `Listen carefully to and analyze this uploaded${isMainInstrumental ? ' Main Instrumental' : '/recorded Audio Reference'} ("${fileName}").` +
                `${localTelemetry ? ` Client acoustic DSP measurement: ${localTelemetry}.` : ''}` +
                `${fnHintText ? ` Parsed filename metadata hints: ${fnHintText}.` : ''} ` +
                (isMainInstrumental
                  ? 'Count the true musical downbeats and backbeats (snare/clap on beats 2 and 4) carefully to avoid half-time or double-time BPM errors, and identify the exact harmonic tonal center and mode (major vs minor). '
                  : 'It may be speech, spoken word, rapping, singing, melody/vocals, any instrumentation, a beat, sound effects, room/ambient noise, or a full mix. ') +
                'Identify accurately what is ACTUALLY heard in the audio: ' +
                '1) If speech, rapping, or singing is heard anywhere in the audio, transcribe or faithfully capture those spoken/rapped/sung words into `detectedLyrics` AND note vocal delivery/flow/emotion in `vibeSummary`; if purely instrumental/SFX with zero vocals or speech, return `detectedLyrics: ""`; ' +
                '2) If instrumentation or beat is heard, name the instruments, groove, and mood accurately; ' +
                '3) If noise/SFX/ambient audio, describe the exact sound character honestly; ' +
                '4) Provide estimatedBpm (exact integer BPM 40-240 matching primary musical pulse — honor filename explicit BPM if acoustic pulse aligns — or null ONLY if non-rhythmic/free speech/noise), downbeatOffsetSec (timestamp in seconds of the first true Bar 1 Beat 1 kick/downbeat between 0 and 12 seconds), and estimatedKey (concise standard tonic+mode e.g. "C maj", "Am", "Bbm", "F#m", "Eb maj", or "" if purely non-tonal percussion/noise). ' +
                'Return concise vibeSummary (max 220 characters, NO clutter), estimatedBpm, downbeatOffsetSec, estimatedKey, and detectedLyrics in JSON.',
            },
          ],
        },
        config: {
          systemInstruction:
            'You are a world-class audio engineer, lyric transcriber, music theorist, and songwriting analyst. Accurately identify whatever is heard in the audio—speech, rapping, singing, verbatim/audible lyrics, instruments, percussion, ambient noise, exact BPM, exact Bar-1 Beat-1 downbeat offset, and exact musical Key—without inventing unheard elements.',
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              estimatedBpm: { type: Type.INTEGER, nullable: true },
              downbeatOffsetSec: { type: Type.NUMBER, nullable: true },
              estimatedKey: { type: Type.STRING },
              vibeSummary: { type: Type.STRING },
              detectedLyrics: { type: Type.STRING },
            },
            required: ['estimatedKey', 'vibeSummary', 'detectedLyrics'],
          },
        },
      });

      const rawText = extractResponseTextSafe(response);
      if (!rawText) {
        res.status(502).json({ error: 'Gemini returned an empty audio analysis.' });
        return;
      }
      const parsed =
        parseJsonObjectSafe(rawText) || { vibeSummary: rawText.slice(0, 220), estimatedKey: '', detectedLyrics: '' };
      const vibeSummary = String(parsed.vibeSummary || '').trim().replace(/\s+/g, ' ').slice(0, 240);
      const bpmNum = Number(parsed.estimatedBpm);
      const estimatedBpm = Number.isFinite(bpmNum) && bpmNum >= 40 && bpmNum <= 240 ? Math.round(bpmNum) : null;
      const dbNum = Number(parsed.downbeatOffsetSec);
      const downbeatOffsetSec = Number.isFinite(dbNum) && dbNum >= 0 && dbNum <= 20 ? Number(dbNum.toFixed(4)) : null;
      const estimatedKey = String(parsed.estimatedKey || '').trim().slice(0, 32);
      const detectedLyrics = String(parsed.detectedLyrics || '').trim().slice(0, 4000);
      res.json({
        vibeSummary,
        estimatedBpm,
        downbeatOffsetSec,
        estimatedKey,
        detectedLyrics,
        model: modelUsed,
      });
    } catch (err) {
      res.status(502).json({
        error: `Audio analysis failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  });

  app.post('/api/preview/grid-bpm', async (req, res) => {
    const ai = resolveGeminiClient();
    const body = req.body || {};
    const enteredBpmRaw = Number(body.enteredBpm);
    const localBpmRaw = Number(body.localBpm);
    const localGridOriginRaw = Number(body.localGridOriginSec ?? body.localDownbeatOffsetSec);
    const hasEnteredBpm = Number.isFinite(enteredBpmRaw) && enteredBpmRaw >= 30 && enteredBpmRaw <= 260;
    const fallbackBpm = hasEnteredBpm
      ? enteredBpmRaw
      : Number.isFinite(localBpmRaw) && localBpmRaw >= 30 && localBpmRaw <= 260
      ? Math.round(localBpmRaw)
      : 120;
    const fallbackOrigin =
      Number.isFinite(localGridOriginRaw) && localGridOriginRaw >= 0 && localGridOriginRaw <= 20
        ? Number(localGridOriginRaw.toFixed(4))
        : 0;

    if (!ai) {
      res.json({
        gridBpm: fallbackBpm,
        downbeatOffsetSec: fallbackOrigin,
        timeSignature: '4/4',
        drumFeel: '4/4 beat grid',
        source: 'dsp',
      });
      return;
    }

    try {
      const audioBase64 = String(body.audioBase64 || '').trim();
      const mimeType = String(body.mimeType || 'audio/wav').trim();
      const fileName = String(body.fileName || 'instrumental').trim();
      const onsetSummary = String(body.onsetSummary || '').trim();
      if (!audioBase64) {
        res.json({
          gridBpm: fallbackBpm,
          downbeatOffsetSec: fallbackOrigin,
          timeSignature: '4/4',
          drumFeel: '4/4 beat grid',
          source: 'dsp',
        });
        return;
      }

      const requestedModel = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : undefined;
      const { response, modelUsed } = await generateContentWithRetryAndFallback(ai, {
        model: requestedModel,
        contents: {
          parts: [
            {
              inlineData: {
                mimeType,
                data: audioBase64,
              },
            },
            {
              text:
                `Perform precision Pro Tools 2021 Bars|Beats Grid-to-BPM alignment on "${fileName}". ` +
                `${hasEnteredBpm ? `Session entered BPM is ${enteredBpmRaw} (honor this exact tempo for the grid unless obviously double/half? NO—keep gridBpm = ${enteredBpmRaw} when user entered it, and find the exact Bar-1 Beat-1 downbeat phase offset!). ` : ''}` +
                `${onsetSummary ? `DSP kick/snare onset telemetry: ${onsetSummary}. ` : ''}` +
                `Listen carefully to where the Kick drums (beats 1 & 3), Snare/Clap backbeats (beats 2 & 4), and Hi-hats hit. ` +
                `Return JSON with gridBpm (number 40-240), downbeatOffsetSec (exact seconds 0.0-12.0 of the primary Bar 1 Beat 1 kick/transient anchor), timeSignature ("4/4"), and brief drumFeel (e.g. "Trap kick 1&3, snappy snare 2&4, 1/16 hats").`,
            },
          ],
        },
        config: {
          systemInstruction:
            'You are a precision DAW beat-grid and drum transient synchronization engine. Pinpoint exact BPM, Bar-1 Beat-1 downbeat timestamp, kick/snare pocket, and hi-hat subdivision cleanly.',
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              gridBpm: { type: Type.NUMBER },
              downbeatOffsetSec: { type: Type.NUMBER },
              timeSignature: { type: Type.STRING },
              drumFeel: { type: Type.STRING },
            },
            required: ['gridBpm', 'downbeatOffsetSec', 'timeSignature'],
          },
        },
      });

      const rawText = extractResponseTextSafe(response);
      const parsed = parseJsonObjectSafe(rawText) || {};
      const aiBpm = Number(parsed.gridBpm);
      const gridBpm = hasEnteredBpm
        ? enteredBpmRaw
        : Number.isFinite(aiBpm) && aiBpm >= 40 && aiBpm <= 240
        ? Math.round(aiBpm)
        : fallbackBpm;
      const aiOff = Number(parsed.downbeatOffsetSec);
      const downbeatOffsetSec =
        Number.isFinite(aiOff) && aiOff >= 0 && aiOff <= 16 ? Number(aiOff.toFixed(4)) : fallbackOrigin;
      res.json({
        gridBpm,
        downbeatOffsetSec,
        timeSignature: String(parsed.timeSignature || '4/4').trim() || '4/4',
        drumFeel: String(parsed.drumFeel || '').trim().slice(0, 120),
        model: modelUsed,
        source: 'ai',
      });
    } catch {
      res.json({
        gridBpm: fallbackBpm,
        downbeatOffsetSec: fallbackOrigin,
        timeSignature: '4/4',
        drumFeel: '4/4 beat grid',
        source: 'dsp',
      });
    }
  });

  app.post('/api/preview/crossfade-analyze', async (req, res) => {
    const ai = resolveGeminiClient();
    const body = req.body || {};
    const maxSafeSec = Math.max(0.02, Math.min(0.8, Number(body.maxSafeSec || 0.35) || 0.35));
    const localRecDuration = Math.max(0.015, Math.min(maxSafeSec, Number(body.localDurationSec || 0.12) || 0.12));
    const localOffsetRatio = Math.max(-0.4, Math.min(0.4, Number(body.localOffsetRatio || 0) || 0));

    if (!ai) {
      res.json({
        durationSec: localRecDuration,
        offsetRatio: localOffsetRatio,
        curveType: 'equal_power',
        source: 'dsp',
      });
      return;
    }

    try {
      const audioBase64 = String(body.audioBase64 || '').trim();
      if (!audioBase64) {
        res.status(400).json({ error: 'audioBase64 is required.' });
        return;
      }
      const requestedModel = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : undefined;
      const { response, modelUsed } = await generateContentWithRetryAndFallback(ai, {
        model: requestedModel,
        contents: {
          parts: [
            {
              inlineData: {
                mimeType: 'audio/wav',
                data: audioBase64,
              },
            },
            {
              text:
                `Analyze this 600ms boundary snippet (first 300ms = outgoing clip tail, next 300ms = incoming clip head; maxSafeSec=${maxSafeSec.toFixed(3)}). ` +
                'Recommend optimal Pro Tools equal-power crossfade parameters so there is ZERO click, ZERO pop, and an imperceptible seamless transition: ' +
                `durationSec (0.015 to ${maxSafeSec.toFixed(3)}), offsetRatio (-0.4 to 0.4), curveType ("equal_power" | "s_curve").`,
            },
          ],
        },
        config: {
          systemInstruction:
            'You are a mastering and Pro Tools audio editing engineer specializing in invisible clickless zero-pop crossfades.',
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              durationSec: { type: Type.NUMBER },
              offsetRatio: { type: Type.NUMBER },
              curveType: { type: Type.STRING },
            },
            required: ['durationSec', 'offsetRatio', 'curveType'],
          },
        },
      });
      const rawText = extractResponseTextSafe(response);
      const parsed = parseJsonObjectSafe(rawText) || {};
      const dur = Number(parsed.durationSec);
      const off = Number(parsed.offsetRatio);
      const curveRaw = String(parsed.curveType || 'equal_power').trim();
      res.json({
        durationSec: Number.isFinite(dur) ? Math.max(0.015, Math.min(maxSafeSec, dur)) : localRecDuration,
        offsetRatio: Number.isFinite(off) ? Math.max(-0.4, Math.min(0.4, off)) : localOffsetRatio,
        curveType: curveRaw === 's_curve' || curveRaw === 'linear' ? curveRaw : 'equal_power',
        model: modelUsed,
        source: 'ai',
      });
    } catch {
      res.json({
        durationSec: localRecDuration,
        offsetRatio: localOffsetRatio,
        curveType: 'equal_power',
        source: 'dsp',
      });
    }
  });

  app.post('/api/preview/lyrics-generate', async (req, res) => {
    const ai = resolveGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: 'Gemini API key is not configured. Check GEMINI_API_KEY in Settings > Secrets.',
      });
      return;
    }

    const started = Date.now();
    try {
      const body = req.body || {};
      const requestedModel = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : undefined;
      const mode = String(body.mode || 'continue').toLowerCase().trim();
      const numAlternatives = Math.max(1, Math.min(3, Number(body.numAlternatives || 1) || 1));
      const brief = (body.brief && typeof body.brief === 'object' ? body.brief : {}) as Record<string, any>;
      const lyricsText = String(body.lyricsText || '');
      const priorContext = String(body.priorContext || '');
      const selectedText = String(body.selectedText || '');
      const lockedLines: string[] = Array.isArray(body.lockedLines)
        ? body.lockedLines.map((x: unknown) => String(x || '').trim()).filter(Boolean)
        : [];
      const userInstruction = String(body.instruction || '').trim();
      const buttonLabel = String(body.buttonLabel || '').trim();
      const buttonInstruction = String(body.buttonInstruction || '').trim();
      const emotionalIntensity = String(body.emotionalIntensity || 'Medium').trim();
      const syllableTarget = body.syllableTarget ? Number(body.syllableTarget) : null;
      const inst = (body.instrumental && typeof body.instrumental === 'object' ? body.instrumental : {}) as Record<string, any>;
      const audioRefs: Array<Record<string, any>> = Array.isArray(body.audioReferences) ? body.audioReferences : [];
      const imageRef = body.imageReference && typeof body.imageReference === 'object' ? (body.imageReference as Record<string, any>) : null;
      const allImages: Array<Record<string, any>> = Array.isArray(body.allImages) ? body.allImages.slice(0, 24) : [];
      const visibleSheetsRaw: Array<Record<string, any>> = Array.isArray(body.visibleSheets) ? body.visibleSheets : [];
      const visibleSheets = visibleSheetsRaw
        .filter((s) => s && typeof s === 'object' && !s.minimized && String(s.id || '').trim())
        .slice(0, 3);
      const activeSheetId = String(body.activeSheetId || visibleSheets[0]?.id || 'sheet-1').trim();
      const lyricists: Array<Record<string, any>> = Array.isArray(body.lyricists)
        ? body.lyricists
        : Array.isArray(body.activeLyricists)
        ? body.activeLyricists
        : [];
      const allSavedLyricists: Array<Record<string, any>> = Array.isArray(body.allSavedLyricists)
        ? body.allSavedLyricists
        : lyricists;

      const lockedTitle = String(brief.title || '').trim();
      const manualBpm = String(inst.manualBpm || '').trim();
      const manualKey = String(inst.manualKey || '').trim();
      const detectedBpm = inst.estimatedBpm ? String(inst.estimatedBpm) : '';
      const detectedKey = String(inst.estimatedKey || '').trim();
      const effBpm = String(inst.effectiveBpm || manualBpm || detectedBpm || 'Not set').trim();
      const effKey = String(inst.effectiveKey || manualKey || detectedKey || 'Not set').trim();
      const instName = String(inst.displayName || 'None uploaded').trim();
      const instFnTitle = String(inst.filenameTitle || '').trim();
      const instFnProducer = String(inst.filenameProducer || '').trim();
      const instFnCollabs = Array.isArray(inst.filenameCollaborators)
        ? inst.filenameCollaborators.map((x: unknown) => String(x || '').trim()).filter(Boolean)
        : [];
      const instDetectedLyrics = String(inst.detectedLyrics || '').trim().slice(0, 4000);
      const instVibe = String(inst.vibeSummary || inst.analysis?.vibeSummary || '').trim();
      const instLockedVibe = Boolean(inst.userLockedVibe);
      const instNotes = String(inst.lyricsText || '').trim().slice(0, 4000);
      const instMarkersRaw: Array<Record<string, any>> = Array.isArray(inst.markers) ? inst.markers : [];
      const instMarkers = [...instMarkersRaw]
        .filter((m) => m && typeof m === 'object' && Number.isFinite(Number(m.timeSec)))
        .sort((a, b) => Number(a.timeSec) - Number(b.timeSec));
      const instCurrentTimeSec = Number.isFinite(Number(inst.currentTimeSec)) ? Number(inst.currentTimeSec) : 0;
      const instDurationSec = Number.isFinite(Number(inst.durationSec)) ? Number(inst.durationSec) : 0;
      const instGridActive = Boolean(inst.gridActive);
      const instGridManuallySynced = Boolean(inst.gridManuallySynced);
      const instGridOriginSec = Number.isFinite(Number(inst.gridOriginSec)) ? Number(inst.gridOriginSec) : 0;
      const instGridDivision = String(inst.gridDivision || '1/4').trim() || '1/4';
      const instWaveformMode = String(inst.waveformChannelMode || '').trim();
      const instWaveformContour = String(inst.waveformContour || '').trim();

      const bpmNumVal = Number(effBpm);
      const validBpmNum = Number.isFinite(bpmNumVal) && bpmNumVal >= 30 && bpmNumVal <= 260 ? bpmNumVal : null;
      const beatSecStr = validBpmNum ? (60 / validBpmNum).toFixed(3) : '';
      const barSecStr = validBpmNum ? (240 / validBpmNum).toFixed(3) : '';
      const instPlayheadBarBeat =
        String(inst.playheadBarBeat || '').trim() ||
        (validBpmNum ? formatBarBeatFromSec(instCurrentTimeSec, validBpmNum, instGridOriginSec) : '');

      const tempoFeelNote = validBpmNum
        ? validBpmNum < 84
          ? `Slow, spacious pocket (${validBpmNum} BPM | 1 beat=${beatSecStr}s | 1 bar=${barSecStr}s) — favor unhurried phrasing, sustained vowel space, and room to breathe aligned to Bars & Beats.`
          : validBpmNum <= 116
          ? `Mid-tempo locked groove (${validBpmNum} BPM | 1 beat=${beatSecStr}s | 1 bar=${barSecStr}s) — favor balanced conversational phrasing, clear downbeat stresses on Beat 1/3 and backbeats on 2/4.`
          : `Upbeat/driving or half-time adaptable pulse (${validBpmNum} BPM | 1 beat=${beatSecStr}s | 1 bar=${barSecStr}s) — favor crisp rhythmic punch, tight syncopated syllables, and momentum locked to the Beat Grid.`
        : '';
      const gridSyncMandateLine = instGridManuallySynced
        ? `\n- SYNCED AUDIO WAVE & MAGIC WAND GRID LOCK: User manually anchored Bar 1 | Beat 1 via Magic Wand at ${instGridOriginSec.toFixed(4)}s (${instGridDivision} grid${validBpmNum ? ` @ ${validBpmNum} BPM` : ''}). Lock ALL lyric cadences, stressed syllables, bar lengths, and Marker section transitions strictly onto this synced Grid (applied across every default/custom button, prompt, and whether or not any Lyricist Persona is active).`
        : instGridActive
        ? `\n- ACTIVE AUDIO WAVE BEAT GRID LOCK: Beat Grid is ON (${instGridDivision}, Bar 1 | Beat 1 at ${instGridOriginSec.toFixed(4)}s${validBpmNum ? ` @ ${validBpmNum} BPM` : ''}). Align phrasing, downbeats, and Marker section transitions tightly to this Grid (both with and without any Lyricist Persona applied).`
        : '';
      const bpmKeyMandate =
        effBpm !== 'Not set' || effKey !== 'Not set' || instGridActive || instGridManuallySynced
          ? `\nTEMPO, HARMONIC KEY & GRID MANDATE (APPLY ACROSS EVERY LINE, EVERY BUTTON & PROMPT — BOTH WITH AND WITHOUT ANY LYRICIST):` +
            (effBpm !== 'Not set' ? `\n- BPM (${effBpm}): ${tempoFeelNote || `Shape syllable density, bar cadence, and rhythmic flow specifically for ${effBpm} BPM.`}` : '') +
            (effKey !== 'Not set' ? `\n- Musical Key (${effKey}): Shape tonal mood, harmonic tension/lift, emotional register, and vocal imagery to suit ${effKey}.` : '') +
            gridSyncMandateLine
          : '';

      const contextLabel = priorContext.trim() && ['next_line', 'continue', 'custom', 'prompt'].includes(mode)
        ? 'PRIOR LYRICS BEFORE CURSOR'
        : 'CURRENT LYRICS';
      const contextBody = contextLabel === 'PRIOR LYRICS BEFORE CURSOR' ? priorContext.trim() : lyricsText.trim();
      const cleanLines = contextBody
        .split(/\r?\n/)
        .map((ln) => ln.trim())
        .filter((ln) => ln && !/^\[[^\]]+\]$/.test(ln));
      const lastLine = cleanLines[cleanLines.length - 1] || '';
      const endWords = lastLine.match(/[A-Za-z']+/g) || [];
      const anchorWord = (endWords[endWords.length - 1] || '').replace(/^'+|'+$/g, '');

      const lyricistMultimodalPrompt = String(body.lyricistMultimodalPrompt || '').trim();
      const lyricistInlinePartsRaw: Array<Record<string, any>> = Array.isArray(body.lyricistInlineParts)
        ? body.lyricistInlineParts
        : [];

      const lyricistBlock = lyricistMultimodalPrompt
        ? lyricistMultimodalPrompt
        : lyricists.length
        ? lyricists
            .map((l, idx) => {
              const refs = Array.isArray(l.referenceLyrics) ? l.referenceLyrics : [];
              const refStr = refs
                .map((r: Record<string, any>) => `[${r.title || 'Ref'}]\n${String(r.text || '')}`)
                .join('\n\n');
              const audios = Array.isArray(l.audioFiles) ? l.audioFiles : [];
              const audioStr = audios
                .map(
                  (a: Record<string, any>) =>
                    `  - ${a.title || a.fileName || 'Audio'}${a.vibeSummary ? ` | Vibe: ${a.vibeSummary}` : ''}${a.notes ? ` | Notes: ${a.notes}` : ''}${a.transcript ? ` | Transcript: ${a.transcript}` : ''}`
                )
                .join('\n');
              const imgs = Array.isArray(l.imageFiles) ? l.imageFiles : [];
              const imgStr = imgs
                .map(
                  (im: Record<string, any>) =>
                    `  - ${im.title || im.fileName || 'Image'}${im.note ? ` | Note: ${im.note}` : ''}${im.vibeSummary ? ` | Vibe: ${im.vibeSummary}` : ''}`
                )
                .join('\n');
              const vids = Array.isArray(l.videoFiles) ? l.videoFiles : [];
              const vidStr = vids
                .map(
                  (v: Record<string, any>) =>
                    `  - ${v.title || v.fileName || 'Video'}${v.note ? ` | Note: ${v.note}` : ''}${v.transcript ? ` | Transcript: ${v.transcript}` : ''}`
                )
                .join('\n');
              return [
                `--- Active Lyricist ${idx + 1} of ${lyricists.length}: ${l.name || 'Lyricist'} ---`,
                l.personality ? `MANDATORY PERSONALITY & RULES (FULL): ${l.personality}` : '',
                l.hasProfilePicture
                  ? `Profile Picture: uploaded${l.profilePictureVibe ? ` (${l.profilePictureVibe})` : ''}`
                  : '',
                refStr ? `Reference Lyrics:\n${refStr}` : '',
                audioStr ? `Audio Files:\n${audioStr}` : '',
                imgStr ? `Images:\n${imgStr}` : '',
                vidStr ? `Videos:\n${vidStr}` : '',
                l.voiceProfile && l.voiceProfile !== l.personality ? `Voice Profile: ${l.voiceProfile}` : '',
              ]
                .filter(Boolean)
                .join('\n');
            })
            .join('\n\n')
        : '(none globally applied — still strictly sync rhythm, phrasing, Key mood, Grid timing, and Markers to Main Instrumental audio)';

      const inactiveLyricists = allSavedLyricists.filter((l) => !l.isActive);
      const inactiveLyricistsBlock = inactiveLyricists.length
        ? `\nAVAILABLE LIBRARY LYRICISTS (ONLY APPLY IF EXPLICITLY REFERENCED BY NAME IN PROMPT OR A SECTION MARKER):\n` +
          inactiveLyricists
            .map((l) => {
              const refs = Array.isArray(l.referenceLyrics) ? l.referenceLyrics : [];
              const refStr = refs
                .slice(0, 3)
                .map((r: Record<string, any>) => `[${r.title || 'Ref'}] ${String(r.text || '').slice(0, 260)}`)
                .join(' | ');
              return `- ${l.name}: Personality=${l.personality || '(none)'}${l.voiceProfile ? ` | Voice=${l.voiceProfile}` : ''}${refStr ? ` | Samples=${refStr}` : ''}`;
            })
            .join('\n')
        : '';

      const refTextEntries: Array<{ idx: number; name: string }> = [];
      const audioParts: Array<{ inlineData: { mimeType: string; data: string } }> = [];
      let totalAudioB64Chars = 0;

      // Always attach Main Instrumental audio wave file first (Audio Clip #1) when uploaded so AI directly hears it
      const instAudioB64 = String(inst.audioBase64 || '').trim();
      const instRawMime = String(inst.audioMimeType || 'audio/wav').trim().toLowerCase();
      const instAudioMime = instRawMime.startsWith('audio/') ? instRawMime.split(';')[0] : 'audio/wav';
      let instAttachedAudioTag = '';
      if (instAudioB64 && instAudioB64.length <= 6_000_000 && totalAudioB64Chars + instAudioB64.length <= 16_000_000) {
        audioParts.push({
          inlineData: {
            mimeType: instAudioMime,
            data: instAudioB64,
          },
        });
        totalAudioB64Chars += instAudioB64.length;
        instAttachedAudioTag = ` [Exact Main Instrumental audio wave file attached as audio clip #${audioParts.length} for direct listening]`;
      }

      const cappedAudioRefs = audioRefs.slice(0, 12);
      const refsBlock = cappedAudioRefs.length
        ? cappedAudioRefs
            .map((r, i) => {
              const idx = i + 1;
              const rName = String(r.name || r.displayName || `Reference ${idx}`).trim();
              const rawVibeProp = r.vibeSummary !== undefined ? r.vibeSummary : r.analysis?.vibeSummary;
              const hasBlankVibe = Boolean(r.userClearedVibe) || (rawVibeProp !== undefined && String(rawVibeProp).trim() === '');
              const rVibe = hasBlankVibe ? '' : String(rawVibeProp || 'Uploaded audio reference').trim();
              const rBpm = r.estimatedBpm || r.analysis?.estimatedBpm;
              const rKey = String(r.estimatedKey || r.analysis?.estimatedKey || '').trim();
              const extraBits = [
                rBpm && !rVibe.includes(`${rBpm} BPM`) ? `${rBpm} BPM` : '',
                rKey && !rVibe.includes(rKey) ? rKey : '',
              ].filter(Boolean);
              const extraNote = extraBits.length ? ` (${extraBits.join(', ')})` : '';
              const rawAttached = String(r.lyricsText || r.attachedLyrics || '');
              const attached = rawAttached.trim() ? rawAttached.slice(0, 4000) : '';
              const rDetectedLyrics = String(r.detectedLyrics || '').trim().slice(0, 2000);
              if (attached) {
                refTextEntries.push({ idx, name: rName });
              }
              const b64 = String(r.audioBase64 || '').trim();
              const rawMime = String(r.audioMimeType || 'audio/wav').trim().toLowerCase();
              const aMime = rawMime.startsWith('audio/') ? rawMime.split(';')[0] : 'audio/wav';
              let attachedAudioTag = '';
              if (b64 && b64.length <= 6_000_000 && totalAudioB64Chars + b64.length <= 16_000_000) {
                audioParts.push({
                  inlineData: {
                    mimeType: aMime,
                    data: b64,
                  },
                });
                totalAudioB64Chars += b64.length;
                attachedAudioTag = ` [Exact audio clip #${audioParts.length} attached directly for listening]`;
              }
              const activePluginsList = Array.isArray(r.activePlugins)
                ? r.activePlugins.map((p: unknown) => String(p || '').trim()).filter(Boolean)
                : [];
              const vibeLine = hasBlankVibe
                ? `   Acoustic Vibe / Description: (Blank — user deleted description text; ignore text description and listen to / use Audio Reference #${idx}'s actual audio file${attachedAudioTag ? ' attached directly' : ''} with 100% accuracy${extraNote})`
                : `   Acoustic Vibe${r.userLockedVibe ? ' (USER-LOCKED AUTHORITATIVE)' : ''}: ${rVibe}${extraNote}`;
              return [
                `Audio Reference #${idx} — File: "${rName}"${attachedAudioTag}`,
                vibeLine,
                activePluginsList.length
                  ? `   Active Audio Reference Insert FX Rack (A-E): ${activePluginsList.join(' -> ')}`
                  : '',
                rDetectedLyrics
                  ? `   Auto-Detected Spoken/Sung Lyrics in Audio #${idx}:\n   <<<\n${rDetectedLyrics}\n   >>>`
                  : '',
                attached
                  ? `   Attached Reference Lyrics/Text for Audio Reference #${idx} ("${rName}" ONLY — Paper-with-Pencil box; AUTO-CLASSIFY whether this text is actual song lyrics vs mood/personality/AI instructions & obey accurately):\n   <<<\n${attached}\n   >>>`
                  : `   Attached Reference Lyrics/Text for Audio Reference #${idx} ("${rName}"): (none)`,
              ]
                .filter(Boolean)
                .join('\n');
            })
            .join('\n\n')
        : '(none uploaded)';

      const lyricistAudioBridge =
        lyricists.length && cappedAudioRefs.length
          ? `\n\nAUDIO REFERENCE AWARENESS FOR ALL ACTIVE LYRICISTS:\nActive Lyricist(s) know all ${cappedAudioRefs.length} uploaded Audio Reference file(s), auto-detected vocals/lyrics in them, and each file's exact Paper-with-Pencil text (${refTextEntries.length ? refTextEntries.map((e) => `#${e.idx} "${e.name}"`).join(', ') : 'none with entered text'}).`
          : '';

      // Determine which images are explicitly named in prompt/button/markers so we attach their pixels alongside currently displayed image
      const combinedInstructionCorpus = [
        userInstruction,
        buttonInstruction,
        ...instMarkers.map((m) => `${m.title || ''} ${m.promptText || ''}`),
      ].join('\n');
      const explicitImageIndices = new Set<number>();
      for (const m of combinedInstructionCorpus.matchAll(/\bimages?\s*#?\s*(\d+)\b/gi)) {
        const n = Number(m[1]);
        if (Number.isInteger(n) && n >= 1 && n <= 24) explicitImageIndices.add(n);
      }
      const wantsAllImages = /\b(all\s+(uploaded\s+)?images|every\s+image|all\s+\d+\s+images)\b/i.test(
        combinedInstructionCorpus
      );

      let imgBlock = '(none uploaded)';
      const imageParts: Array<{ inlineData: { mimeType: string; data: string } }> = [];
      if (imageRef) {
        const curIdx = Number(imageRef.index1Based || 1);
        const totalImgs = Number(imageRef.totalUploadedImages || allImages.length || 1);
        const desc = String(imageRef.description || imageRef.vibeSummary || '').trim();
        const lockFlag = imageRef.userLockedDescription
          ? 'USER-LOCKED DESCRIPTION (STRICTLY AUTHORITATIVE)'
          : 'AI VISUAL DESCRIPTION';
        const cropSummary = String(imageRef.cropSummary || imageRef.crop?.summary || '').trim();
        imgBlock = [
          `CURRENTLY DISPLAYED 1:1 ALBUM ARTWORK (Image #${curIdx} of ${totalImgs} uploaded) — APPLY AS PRIMARY VISUAL INSPIRATION:`,
          `File: ${imageRef.name || 'Album Artwork'} ${imageRef.dimensionsText || ''}`.trim(),
          desc ? `${lockFlag}: ${desc}` : '',
          cropSummary ? `Active Cropped View: ${cropSummary}` : '',
        ]
          .filter(Boolean)
          .join('\n');

        if (imageRef.imageBase64) {
          imageParts.push({
            inlineData: {
              mimeType: String(imageRef.mimeType || 'image/jpeg'),
              data: String(imageRef.imageBase64),
            },
          });
        }
        if (imageRef.croppedImageBase64) {
          imageParts.push({
            inlineData: {
              mimeType: 'image/jpeg',
              data: String(imageRef.croppedImageBase64),
            },
          });
        }

        if (allImages.length > 1) {
          const otherImgLines: string[] = [];
          for (const extra of allImages) {
            const eIdx = Number(extra.index1Based || 0);
            if (!eIdx || extra.isCurrentlyDisplayed) continue;
            const eDesc = String(extra.description || extra.vibeSummary || '').trim();
            otherImgLines.push(
              `- Image #${eIdx} ("${extra.name || 'Artwork'}"): ${eDesc || '(uploaded)'}`
            );
            if ((explicitImageIndices.has(eIdx) || wantsAllImages) && extra.imageBase64 && imageParts.length < 10) {
              imageParts.push({
                inlineData: {
                  mimeType: String(extra.mimeType || 'image/jpeg'),
                  data: String(extra.imageBase64),
                },
              });
            }
          }
          if (otherImgLines.length > 0) {
            imgBlock +=
              `\n\nOTHER UPLOADED IMAGES IN CAROUSEL (DO NOT USE UNLESS CURRENTLY DISPLAYED ABOVE OR EXPLICITLY REQUESTED BY IMAGE # / PROMPT / MARKER):\n` +
              otherImgLines.join('\n');
          }
        }
      }

      // Format chronological Markers Timeline & active section scoping (complete Timestamp + Bar|Beat + Title + Advanced Marker Box instructions)
      const fmtClock = (sec: number) => {
        const s = Math.max(0, Math.floor(sec));
        return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
      };
      const fmtClockPrecise = (sec: number) => {
        const s = Math.max(0, Number(sec) || 0);
        const mins = Math.floor(s / 60);
        const rem = s - mins * 60;
        const secs = Math.floor(rem);
        const ms = Math.floor((rem - secs) * 1000);
        return `${mins}:${String(secs).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
      };
      let markersBlock = '';
      if (instMarkers.length === 1) {
        const m0 = instMarkers[0];
        const m0TimeSec = Number(m0.timeSec);
        const m0Clock = String(m0.timeClock || fmtClock(m0TimeSec));
        const m0Precise = String(m0.timeClockPrecise || fmtClockPrecise(m0TimeSec));
        const m0BarBeat =
          String(m0.barBeat || '').trim() ||
          (validBpmNum ? formatBarBeatFromSec(m0TimeSec, validBpmNum, instGridOriginSec) : '');
        markersBlock =
          `MAIN INSTRUMENTAL SECTION MARKERS (1 MARKER APPLIED — ALWAYS OBEY BOTH MARKER TITLE AND ADVANCED MARKER BOX ACROSS THE INSTRUMENTAL):\n` +
          `- Marker #1 @ ${m0Clock} (${m0Precise})${m0BarBeat ? ` [${m0BarBeat}]` : ''}` +
          (m0.title ? ` | Marker Title: "${String(m0.title).trim()}"` : ' | Marker Title: (Untitled)') +
          (m0.promptText
            ? `\n  ADVANCED MARKER TEXT (AI directions, lyrics, Lyricists, Image # or Audio Reference # instructions — OBEY STRICTLY):\n  <<<\n${String(m0.promptText).trim()}\n  >>>`
            : '\n  ADVANCED MARKER TEXT: (none entered)');
      } else if (instMarkers.length > 1) {
        let activeMarkerIdx = 0;
        for (let i = 0; i < instMarkers.length; i++) {
          if (Number(instMarkers[i].timeSec) <= instCurrentTimeSec + 0.05) {
            activeMarkerIdx = i;
          }
        }
        const markerLines = instMarkers.map((m, i) => {
          const startS = Number(m.timeSec);
          const nextS = i + 1 < instMarkers.length ? Number(instMarkers[i + 1].timeSec) : instDurationSec || null;
          const startPrecise = String(m.timeClockPrecise || fmtClockPrecise(startS));
          const rangeLabel = nextS !== null ? `${fmtClock(startS)} -> ${fmtClock(nextS)}` : `${fmtClock(startS)} -> end`;
          const barBeatStr =
            String(m.barBeat || '').trim() ||
            (validBpmNum ? formatBarBeatFromSec(startS, validBpmNum, instGridOriginSec) : '');
          const isPlayheadHere = i === activeMarkerIdx;
          return (
            `- Marker #${i + 1} [${rangeLabel} | Exact=${startPrecise}${barBeatStr ? ` | Grid=${barBeatStr}` : ''}]${isPlayheadHere ? ' [CURRENT PLAYHEAD POSITION]' : ''}` +
            (m.title ? ` | Marker Title: "${String(m.title).trim()}"` : ' | Marker Title: (Untitled)') +
            (m.promptText
              ? `\n  ADVANCED MARKER TEXT FOR ${rangeLabel} (AI directions, lyrics, Lyricists, Image # or Audio Reference # instructions — OBEY STRICTLY):\n  <<<\n${String(m.promptText).trim()}\n  >>>`
              : '\n  ADVANCED MARKER TEXT: (none entered)')
          );
        });
        markersBlock =
          `MAIN INSTRUMENTAL SECTION MARKERS (${instMarkers.length} MARKERS APPLIED — EACH MARKER STRICTLY GOVERNS ITS OWN TIMESTAMP + GRID RANGE WITH BOTH MARKER TITLE AND ADVANCED MARKER TEXT):\n` +
          `Current Playhead Position: ${fmtClock(instCurrentTimeSec)} (${fmtClockPrecise(instCurrentTimeSec)})${instPlayheadBarBeat ? ` [${instPlayheadBarBeat}]` : ''}. Obey BOTH every Marker Title AND every Marker's Advanced Marker Text (including any named Lyricists, Image #, Audio Reference #, lyrics, or AI directions) faithfully inside its exact timestamp & Bar|Beat span:\n` +
          markerLines.join('\n');
      }

      const rhymeHint = lastLine && anchorWord
        ? ` The immediately preceding lyric line is "${lastLine}" (end-rhyme word: "${anchorWord}").`
        : '';

      const isDefaultAction = [
        'continue',
        'rewrite',
        'revise',
        'rhymes',
        'hook',
        'shorten',
        'emotion',
        'next_line',
      ].includes(mode);
      const isDirectMode = true;
      let taskPrompt = '';
      const fullSessionTieInNote =
        ' Draw authentically from ALL active session context provided above (all Lyrics Sheets written so far, Song Title & Brief, Main Instrumental vibe/BPM/Key/auto-detected vocals/notes/Markers, uploaded Audio References & their notes/detected vocals, Album Artwork / Image Reference(s), and any active Lyricist Persona(s)).';
      if (mode === 'next_line') {
        taskPrompt =
          `ACTION: Generate Next Line — Write ONLY ONE single next lyric line directly following the cursor.${rhymeHint} Fit ${effBpm} BPM and ${effKey} Key.${fullSessionTieInNote}\n` +
          (lyricsText.trim()
            ? 'Return JSON { applyMode: "append", lyrics } with ONLY that single line — no quotes, no section tags, no commentary.'
            : 'The lyrics sheet is currently empty: write a strong opening lyric line for the song. Return JSON { applyMode: "replace_all", lyrics }.');
      } else if (mode === 'continue') {
        taskPrompt =
          `ACTION: Continue — Continue the lyrics directly following the cursor / last line written with 1 to 2 cohesive rhyming lines.${rhymeHint}${fullSessionTieInNote}\n` +
          (lyricsText.trim()
            ? 'Return JSON { applyMode: "append", lyrics } with ONLY the newly generated continuation lines (do NOT repeat existing lyrics).'
            : 'The lyrics sheet is currently empty: write a fresh, catchy opening rhyming verse (2 to 4 lines) for the song. Return JSON { applyMode: "replace_all", lyrics }.');
      } else if (mode === 'rewrite' || mode === 'revise') {
        taskPrompt = selectedText.trim()
          ? `ACTION: Rewrite Selection — Rewrite ONLY the SELECTED TEXT keeping ${effBpm} BPM and ${effKey} Key fit and keeping locked lines intact.${fullSessionTieInNote}\nReturn JSON { applyMode: "replace_selection", lyrics } with ONLY the clean rewritten replacement text.`
          : lyricsText.trim()
          ? `ACTION: Rewrite Selection — No text is highlighted, so rewrite and polish the current song lyrics draft cleanly while keeping locked lines intact.${fullSessionTieInNote}\nReturn JSON { applyMode: "replace_all", lyrics } with the complete polished lyrics.`
          : `ACTION: Rewrite Selection — The lyrics sheet is currently empty: write a fresh, creative 4-line rhyming verse for the song.${fullSessionTieInNote}\nReturn JSON { applyMode: "replace_all", lyrics } with the new lyrics.`;
      } else if (mode === 'rhymes') {
        taskPrompt =
          `ACTION: Suggest Rhymes — Write crisp, singable rhyming lines or rhyme pairs fitting${anchorWord ? ` "${anchorWord}"` : ' the lyrics'}, paced for ${effBpm} BPM in ${effKey}.${fullSessionTieInNote}\n` +
          (lyricsText.trim()
            ? 'Return JSON { applyMode: "append", lyrics } so they place cleanly directly under the last line written in the lyrics sheet (no commentary).'
            : 'The lyrics sheet is currently empty: write a catchy rhyming verse (2 to 4 lines) for the song. Return JSON { applyMode: "replace_all", lyrics }.');
      } else if (mode === 'hook') {
        taskPrompt =
          `ACTION: Write Hook — Write a memorable, rhyming [Hook] or [Chorus] section (2-4 lines) fitting ${effBpm} BPM and ${effKey} Key.${fullSessionTieInNote}\n` +
          'Return JSON { applyMode: "append", lyrics } (or "replace_all" if lyrics sheet is completely empty) with ONLY the new hook lines.';
      } else if (mode === 'shorten') {
        taskPrompt = selectedText.trim()
          ? `ACTION: Shorten — Write a tighter, shorter rhyming version of the SELECTED TEXT preserving core imagery and locked lines.${fullSessionTieInNote}\nReturn JSON { applyMode: "replace_selection", lyrics }.`
          : lyricsText.trim()
          ? `ACTION: Shorten — Write a tighter, shorter version of the current song draft preserving rhymes, core imagery, and locked lines.${fullSessionTieInNote}\nReturn JSON { applyMode: "replace_all", lyrics }.`
          : `ACTION: Shorten — The lyrics sheet is currently empty: write a concise, punchy 2-line opening verse for the song.${fullSessionTieInNote}\nReturn JSON { applyMode: "replace_all", lyrics }.`;
      } else if (mode === 'emotion') {
        taskPrompt =
          `ACTION: Adjust Emotion — Adjust the emotional intensity toward '${emotionalIntensity}' (${brief.emotionalDirection || 'deeper vivid emotion'}) on SELECTED TEXT (or current lyrics if none selected; or write new emotional lines if sheet is empty).${fullSessionTieInNote}\n` +
          'Return JSON { applyMode: "replace_selection", lyrics } when SELECTED TEXT is non-empty, "replace_all" when updating existing sheet lyrics, or "append" if sheet is empty.';
      } else if (mode === 'prompt') {
        const literalPrompt = userInstruction || 'Write creative lyrics matching the session context.';
        const lyrNote = lyricists.length
          ? `Active Lyricist Persona(s) APPLIED (${lyricists.map((l) => l.name || 'Lyricist').join(', ')}): blend their personalities, rules, voices, and reference songs seamlessly alongside the prompt without ever overriding explicit instructions in the user prompt.`
          : 'No Lyricist persona is applied: follow the user prompt and session context purely.';
        taskPrompt =
          `DIRECT USER PROMPT MODE (100% LITERAL EXECUTION — ZERO RESTRICTIONS):\n` +
          `Execute the EXACT user prompt verbatim with 100% accuracy:\n<<<\n${literalPrompt}\n>>>\n\n` +
          `Execution & Direct Page Placement Rules:\n` +
          `- Return JSON matching schema { applyMode, lyrics }:\n` +
          `  * Use applyMode = "append" BY DEFAULT whenever writing, adding, creating, or continuing new lyrics, lines, verses, choruses, or bridges to be placed directly under the last line written on the page (output ONLY the newly generated text in "lyrics" — do NOT repeat existing lyrics).\n` +
          `  * Use applyMode = "replace_selection" ONLY when SELECTED TEXT is non-empty AND the prompt asks to edit, change, rewrite, fix, or replace that highlighted text.\n` +
          `  * Use applyMode = "replace_all" ONLY when the prompt explicitly commands changing, editing, rewriting, revising, removing, fixing, adjusting, reformatting, or restructuring existing lyrics already written on the page (output the COMPLETE updated song text cleanly while keeping unchanged verses and locked lines intact).\n` +
          `- Follow EVERY instruction, length, structure, style, formatting, target lines/section, or creative request literally with ZERO arbitrary line-count caps or refusals.\n` +
          `- Full awareness of ALL Song Setup & session context is active at all times: Song Title, Main Instrumental (audio file/vibe, parsed filename Title/BPM/Key/Producer, any auto-detected vocals/lyrics in the track, plus section Markers), BPM & Key (filename-locked or manual overrides take priority over auto-detected), ALL Audio References (#1-#12) plus every Audio Reference's exact 1-to-1 Paper-with-Pencil text (auto-differentiating lyrics vs AI instructions) and attached audio bytes, Currently Displayed 1:1 Album Artwork (and all uploaded images #1-#24 when explicitly referenced), Current/Prior Lyrics, Locked Lines, and Selected Text.` +
          `- ${lyrNote}`;
      } else {
        const label = buttonLabel || 'Custom AI Button';
        const exactDirections = buttonInstruction || `Perform "${label}" on the lyrics.`;
        const extraAsk = userInstruction
          ? `\nAdditional user request typed/pasted in "Ask AI to write or change lyrics...":\n<<<\n${userInstruction}\n>>>\nIntegrate and fulfill these user instructions seamlessly alongside the button directions.`
          : '';
        const lyrNote = lyricists.length
          ? `Active Lyricist Persona(s) APPLIED (${lyricists.map((l) => l.name || 'Lyricist').join(', ')}): blend their personalities, rules, voices, and reference songs seamlessly alongside this button's Title and AI directions.`
          : 'No Lyricist persona is applied: execute purely from this button\'s exact Title, AI directions, and session context.';
        taskPrompt =
          `CUSTOM AI BUTTON MODE — BUTTON TITLE: "${label}"\n` +
          `Execute EXACTLY according to BOTH this button's Title above AND these exact AI directions for the button literally with 100% accuracy:\n<<<\n${exactDirections}\n>>>${extraAsk}\n\n` +
          `Execution & Direct Page Placement Rules:\n` +
          `- Return JSON matching schema { applyMode, lyrics }:\n` +
          `  * Use applyMode = "append" BY DEFAULT whenever writing, adding, creating, or continuing new lyrics/lines/sections to go directly under the last line written (output ONLY the new lines in "lyrics" — do NOT repeat existing lyrics).\n` +
          `  * Use applyMode = "replace_selection" ONLY when SELECTED TEXT is non-empty and the button directions ask to rewrite, change, edit, or replace the selected passage.\n` +
          `  * Use applyMode = "replace_all" ONLY when the button directions ask to edit, rewrite, adjust, revise, remove, or restructure the existing song lyrics already written on the page (output the complete updated song text cleanly keeping unchanged lines & locked lines intact unless commanded otherwise).\n` +
          `- ${lyrNote}\n` +
          `- Use ALL Song Setup & session context (Audio References & 1-to-1 Paper-with-Pencil text, Currently Displayed Album Artwork & any explicitly referenced Images, Section Markers, BPM & Key, Main Instrumental, Song Title) naturally as appropriate.`;
      }

      const multiSheetContextBlock = visibleSheets.length > 1
        ? `DISPLAYED LYRICS SHEETS (${visibleSheets.length} VISIBLE SIDE-BY-SIDE — MINIMIZED SHEETS ARE EXCLUDED AND MUST NEVER BE MODIFIED):\n` +
          visibleSheets
            .map((s, idx) => {
              const sid = String(s.id || `sheet-${idx + 1}`);
              const sNum = Number(s.sheetNumber || idx + 1);
              const posName =
                visibleSheets.length === 2
                  ? idx === 0
                    ? 'Left'
                    : 'Right'
                  : idx === 0
                  ? 'Left'
                  : idx === 1
                  ? 'Middle'
                  : 'Right';
              const isActive = sid === activeSheetId;
              const sLocked = Array.isArray(s.lockedLines)
                ? s.lockedLines.map((x: unknown) => String(x || '').trim()).filter(Boolean)
                : [];
              const sSel = String(s.selectedText || '').trim();
              const sText = String(s.lyricsText || '').trim();
              return [
                `- Sheet ${sNum} (sheetId="${sid}", Slot ${idx + 1} / ${posName})${isActive ? ' [ACTIVE / LAST CLICKED SHEET]' : ''}:`,
                `  Locked Lines: ${sLocked.length ? sLocked.join(' | ') : '(none)'}`,
                `  Selected Text: ${sSel || '(none)'}`,
                `  Lyrics:\n${sText || '(empty)'}`,
              ].join('\n');
            })
            .join('\n\n')
        : '';

      const multiSheetPromptRules =
        visibleSheets.length > 1 && (mode === 'prompt' || mode === 'custom')
          ? `\n- MULTI-SHEET TARGETING RULES (${visibleSheets.length} lyrics sheets are displayed):\n` +
            `  * You may target ANY displayed sheet individually OR multiple/all displayed sheets at once using "sheetUpdates": [{ sheetId, applyMode, lyrics }].\n` +
            `  * ONLY include sheets with sheetId in [${visibleSheets.map((s) => `"${String(s.id)}"`).join(', ')}]. NEVER touch minimized/hidden sheets.\n` +
            `  * If the prompt explicitly names a sheet (e.g. "Sheet 1", "Sheet 2", "Sheet 3", "left sheet", "middle sheet", "right sheet", "first sheet", "second sheet", "third sheet") OR asks to edit/write across multiple/all displayed sheets, populate "sheetUpdates" for ONLY the requested sheet(s) AND put the primary sheet's text in "lyrics".\n` +
            `  * If the prompt does NOT specify another sheet or multiple sheets, update ONLY the ACTIVE / LAST CLICKED sheet ("${activeSheetId}").`
          : visibleSheets.length > 1
          ? `\n- Target ONLY the ACTIVE / LAST CLICKED sheet ("${activeSheetId}") for this button action.`
          : '';

      const instSummaryLine = [
        `Instrumental: ${instName}${instAttachedAudioTag}`,
        instFnTitle ? `Parsed Instrumental Title: "${instFnTitle}"` : '',
        instFnProducer
          ? `Main Producer (from filename): "${instFnProducer}"${instFnCollabs.length ? ` (Collaborators: ${instFnCollabs.join(', ')})` : ''}`
          : '',
        instVibe ? `Acoustic Vibe${instLockedVibe ? ' (USER-LOCKED AUTHORITATIVE)' : ''}: ${instVibe}` : '',
        `Effective BPM: ${effBpm}${manualBpm ? ' (Locked)' : detectedBpm ? ' (Auto-detected)' : ''}${beatSecStr ? ` (1 Beat=${beatSecStr}s, 1 4/4 Bar=${barSecStr}s)` : ''} | Effective Key: ${effKey}${manualKey ? ' (Locked)' : detectedKey ? ' (Auto-detected)' : ''}`,
        `Audio Wave Grid & Magic Wand Sync: Grid=${instGridActive ? 'ACTIVE' : 'Inactive'} | Division=${instGridDivision} | Bar 1 Beat 1 Origin=${instGridOriginSec.toFixed(4)}s${instGridManuallySynced ? ' [MANUALLY SYNCED WITH MAGIC WAND — Bar 1 Beat 1 locked exactly here]' : instGridActive ? ' [Auto onset-synced]' : ''} | Current Playhead=${fmtClockPrecise(instCurrentTimeSec)}${instPlayheadBarBeat ? ` (${instPlayheadBarBeat})` : ''}${instDurationSec > 0 ? ` / ${fmtClock(instDurationSec)}` : ''}`,
        instWaveformContour
          ? `Main Instrumental Waveform Structure: ${instWaveformContour}`
          : instWaveformMode
          ? `Waveform Format: ${instWaveformMode}`
          : '',
        instDetectedLyrics
          ? `Auto-Detected Lyrics/Vocals Heard Inside Main Instrumental:\n<<<\n${instDetectedLyrics}\n>>>`
          : '',
        instNotes
          ? `Main Instrumental Paper-with-Pencil Text (AUTO-CLASSIFY whether this text represents actual lyrics/vocals in the instrumental OR AI mood/vibe/direction instructions):\n<<<\n${instNotes}\n>>>`
          : '',
      ]
        .filter(Boolean)
        .join('\n');

      const userCommandBlock = mode === 'prompt'
        ? `USER PROMPT / COMMAND (100% LITERAL EXECUTION):\n${userInstruction || 'Write creative lyrics matching the session context.'}`
        : isDefaultAction
        ? `DEFAULT AI BUTTON ACTION: "${buttonLabel || mode}"\n(Execute ONLY the directions of this default AI button on the lyrics sheet without external prompt directions.)`
        : buttonLabel
        ? `CUSTOM AI BUTTON:\nTitle: "${buttonLabel}"${buttonInstruction ? `\nAI directions for the button: ${buttonInstruction}` : ''}`
        : `USER PROMPT / COMMAND:\n${userInstruction || 'Keep it natural, rhyming, and singable.'}`;

      const userPrompt = [
        `SONG BRIEF:\nTitle: ${lockedTitle ? `${lockedTitle} (Locked)` : 'Untitled'}\nSubject: ${brief.subject || 'Not specified'}\nPerspective: ${brief.perspective || 'First person (I)'}\nEmotional Direction: ${brief.emotionalDirection || 'Not specified'}\nIntensity: ${emotionalIntensity}\nSyllables/line: ${syllableTarget || 'Flexible'}`,
        `ACTIVE LYRICIST PERSONA(S):\n${lyricistBlock}${inactiveLyricistsBlock}${lyricistAudioBridge}`,
        `MAIN INSTRUMENTAL AUDIO WAVE, BPM, KEY & SYNCED GRID TELEMETRY:\n${instSummaryLine}`,
        markersBlock,
        `AUDIO REFERENCES (1-TO-1 PER-FILE ATTRIBUTION & PAPER-WITH-PENCIL CLASSIFICATION):\n${refsBlock}`,
        `ALBUM ARTWORK / IMAGE REFERENCE (APPLY ONLY CURRENTLY DISPLAYED IMAGE BY DEFAULT UNLESS OTHER IMAGE NUMBERS EXPLICITLY REQUESTED):\n${imgBlock}`,
        `LOCKED LINES FOR ACTIVE SHEET (DO NOT ALTER UNLESS PROMPT EXPLICITLY COMMANDS):\n${lockedLines.length ? lockedLines.join('\n') : '(none)'}`,
        multiSheetContextBlock,
        `${contextLabel} (ACTIVE SHEET "${activeSheetId}"):\n${contextBody || '(empty)'}`,
        `SELECTED TEXT:\n${selectedText.trim() || '(none selected)'}`,
        userCommandBlock,
        `TASK:\n${taskPrompt}${bpmKeyMandate}${multiSheetPromptRules}`,
      ]
        .filter(Boolean)
        .join('\n\n');

      const includeSheetUpdatesInSchema =
        visibleSheets.length > 1 && (mode === 'prompt' || mode === 'custom');

      // Attach multimodal Lyricist profile inline parts (images, audio, video) within safe combined budget
      for (const lp of lyricistInlinePartsRaw) {
        if (!lp || typeof lp !== 'object') continue;
        const b64 = String(lp.base64 || '').trim();
        const mime = String(lp.mimeType || '').toLowerCase().split(';')[0];
        if (!b64 || !mime) continue;
        if (lp.kind === 'image' && mime.startsWith('image/') && imageParts.length < 18) {
          imageParts.push({ inlineData: { mimeType: mime, data: b64 } });
        } else if ((lp.kind === 'audio' && mime.startsWith('audio/')) || (lp.kind === 'video' && mime.startsWith('video/'))) {
          if (b64.length <= 4_500_000 && audioParts.length < 16) {
            audioParts.push({ inlineData: { mimeType: mime, data: b64 } });
          }
        }
      }

      // Enforce safe combined inline media budget (<= 11.5 MB base64) so Gemini API 20 MB limit is never exceeded
      const MAX_TOTAL_INLINE_B64_CHARS = 11_500_000;
      const safeImageParts: Array<{ inlineData: { mimeType: string; data: string } }> = [];
      const safeAudioParts: Array<{ inlineData: { mimeType: string; data: string } }> = [];
      let totalInlineB64Chars = 0;
      for (const p of imageParts) {
        const len = p.inlineData?.data?.length || 0;
        if (len > 0 && totalInlineB64Chars + len <= MAX_TOTAL_INLINE_B64_CHARS) {
          safeImageParts.push(p);
          totalInlineB64Chars += len;
        }
      }
      for (const p of audioParts) {
        const len = p.inlineData?.data?.length || 0;
        if (len > 0 && totalInlineB64Chars + len <= MAX_TOTAL_INLINE_B64_CHARS) {
          safeAudioParts.push(p);
          totalInlineB64Chars += len;
        }
      }

      const lyricsGenParams = {
        ...(requestedModel ? { model: requestedModel } : {}),
        contents: {
          parts: [...safeImageParts, ...safeAudioParts, { text: userPrompt }],
        },
        config: {
          systemInstruction:
            'You are a collaborative songwriting assistant with full real-time awareness of everything in the current session at all times (whether a Lyricist Persona is active or NO Lyricist Persona is active, and across every default button, custom AI button, and user prompt): Song Title & Brief, Main Instrumental audio wave file (directly attached as audio clip #1 when uploaded plus full waveform contour, parsed filename Title/BPM/Key/Producer, acoustic vibe, auto-detected vocals/lyrics, and Paper-with-Pencil notes), Effective BPM & Musical Key (always lock syllable cadence, rhythmic pocket, tempo feel, and harmonic mood strictly to the active BPM and Key), Exact Beat Grid & Magic Wand Bar-1 Beat-1 Sync (align bars, downbeats, phrasing, and transitions to the exact Grid state, Origin timestamp, and Division), ALL Applied Section Markers (read and obey BOTH every Marker Title AND every Marker Advanced Marker Text Box along with exact timestamps and Bar|Beat coordinates — including any named Lyricists, numbered Images #1-#24, numbered Audio References #1-#12, lyrics, or AI directions), ALL Audio References (#1-#12, auto-detected lyrics, and Paper-with-Pencil text where you automatically distinguish actual song lyrics vs AI vibe/prompt directions), Album Artwork (use ONLY the currently displayed 1:1 artwork by default whenever images are uploaded unless explicit image numbers or all images are requested), ALL Active Lyricists & Library Lyricists (when requested), Displayed Lyrics Sheets (1 to 3), Locked Lines, and Selected Text. Output clean lyrics directly with zero meta-commentary.',
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          ...(isDirectMode
            ? {
                responseMimeType: 'application/json',
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    applyMode: {
                      type: Type.STRING,
                      enum: ['append', 'replace_all', 'replace_selection'],
                    },
                    lyrics: {
                      type: Type.STRING,
                    },
                    ...(includeSheetUpdatesInSchema
                      ? {
                          sheetUpdates: {
                            type: Type.ARRAY,
                            items: {
                              type: Type.OBJECT,
                              properties: {
                                sheetId: { type: Type.STRING },
                                applyMode: {
                                  type: Type.STRING,
                                  enum: ['append', 'replace_all', 'replace_selection'],
                                },
                                lyrics: { type: Type.STRING },
                              },
                              required: ['sheetId', 'applyMode', 'lyrics'],
                            },
                          },
                        }
                      : {}),
                  },
                  required: ['applyMode', 'lyrics'],
                },
              }
            : {}),
        },
      };

      let { response, modelUsed } = await generateContentWithRetryAndFallback(ai, lyricsGenParams);

      let rawOutput = extractResponseTextSafe(response);
      if (!rawOutput) {
        res.status(502).json({ error: 'The AI model returned empty lyric suggestions.' });
        return;
      }

      const resolveVisibleSheetId = (rawSid: string): string | null => {
        const sid = String(rawSid || '').trim();
        if (!sid) return null;
        if (visibleSheets.some((s) => String(s.id) === sid)) return sid;
        const low = sid.toLowerCase().replace(/\s+/g, '');
        const numMatch = low.match(/(?:sheet[-_]?)?(\d+)/);
        if (numMatch) {
          const num = Number(numMatch[1]);
          const found = visibleSheets.find((s) => Number(s.sheetNumber) === num || String(s.id) === `sheet-${num}`);
          if (found) return String(found.id);
        }
        return null;
      };

      const extractLyricsFieldFromJson = (obj: Record<string, any>): string => {
        const strKeys = ['lyrics', 'text', 'nextLine', 'next_line', 'line', 'continuation', 'suggestion', 'output', 'content', 'result', 'hook', 'chorus', 'verse'];
        for (const k of strKeys) {
          if (typeof obj[k] === 'string' && obj[k].trim()) {
            return obj[k].trim();
          }
        }
        const arrKeys = ['lines', 'suggestions', 'alternatives'];
        for (const k of arrKeys) {
          if (Array.isArray(obj[k])) {
            const joined = obj[k].map((item: unknown) => String(item || '').trim()).filter(Boolean).join('\n');
            if (joined) return joined;
          }
        }
        if (Array.isArray(obj.sheetUpdates)) {
          for (const u of obj.sheetUpdates) {
            if (u && typeof u === 'object' && typeof u.lyrics === 'string' && u.lyrics.trim()) {
              return u.lyrics.trim();
            }
          }
        }
        return '';
      };

      if (isDirectMode) {
        let applyMode: 'append' | 'replace_all' | 'replace_selection' =
          (mode === 'rewrite' || mode === 'revise' || mode === 'shorten' || mode === 'emotion') && selectedText.trim()
            ? 'replace_selection'
            : (mode === 'rewrite' || mode === 'revise' || mode === 'shorten') && lyricsText.trim()
            ? 'replace_all'
            : lyricsText.trim()
            ? 'append'
            : 'replace_all';
        let cleanLyrics = '';
        const combinedCmd = `${userInstruction} ${buttonInstruction}`.trim();
        const isExplicitEditAction =
          mode === 'rewrite' ||
          mode === 'revise' ||
          mode === 'shorten' ||
          mode === 'emotion' ||
          /\b(change|edit|rewrite|revise|replace|adjust|remove|delete|fix|shorten|trim|condense|rework|rearrange|restructure|modify|update|polish|improve|redraft|swap|shift|clear|erase|whole song|entire song|existing lyrics)\b/i.test(
            combinedCmd
          );
        let validatedSheetUpdates: Array<{ sheetId: string; applyMode: 'append' | 'replace_all' | 'replace_selection'; lyrics: string }> = [];
        let parsed = parseJsonObjectSafe(rawOutput);

        if (parsed && !extractLyricsFieldFromJson(parsed)) {
          // Schema JSON came back with empty lyric fields — retry once with plain-text output so we never insert blank JSON
          try {
            const retryRes = await generateContentWithRetryAndFallback(
              ai,
              {
                ...lyricsGenParams,
                contents: {
                  parts: [
                    ...safeImageParts,
                    ...safeAudioParts,
                    {
                      text: `${userPrompt}\n\nIMPORTANT: Return ONLY the raw lyric lines themselves (plain text, no JSON wrapper, no commentary).`,
                    },
                  ],
                },
              },
              { forcePlainTextFallback: true }
            );
            const retryRaw = extractResponseTextSafe(retryRes.response);
            if (retryRaw) {
              rawOutput = retryRaw;
              modelUsed = retryRes.modelUsed;
              parsed = parseJsonObjectSafe(rawOutput);
            }
          } catch {}
        }

        if (parsed) {
          cleanLyrics = extractLyricsFieldFromJson(parsed);
          const candidateMode = String(parsed.applyMode || '').toLowerCase();
          if (!lyricsText.trim()) {
            applyMode = 'replace_all';
          } else if (candidateMode === 'replace_all') {
            const firstExistingContent = lyricsText
              .split(/\r?\n/)
              .map((ln) => ln.trim())
              .find((ln) => ln && !/^\[[^\]]+\]$/.test(ln));
            const droppedExisting = Boolean(
              firstExistingContent && cleanLyrics && !cleanLyrics.toLowerCase().includes(firstExistingContent.toLowerCase())
            );
            if (
              selectedText.trim() &&
              (mode === 'rewrite' || mode === 'revise' || mode === 'shorten' || mode === 'emotion') &&
              droppedExisting
            ) {
              applyMode = 'replace_selection';
            } else if (!lyricsText.trim() || isExplicitEditAction || !droppedExisting) {
              applyMode = 'replace_all';
            } else {
              applyMode = 'append';
            }
          } else if (candidateMode === 'replace_selection' && selectedText.trim()) {
            applyMode = 'replace_selection';
          } else if (candidateMode === 'append') {
            if (
              selectedText.trim() &&
              (mode === 'rewrite' || mode === 'revise' || mode === 'shorten')
            ) {
              applyMode = 'replace_selection';
            } else {
              applyMode = lyricsText.trim() ? 'append' : 'replace_all';
            }
          }

          if (visibleSheets.length > 1 && (mode === 'prompt' || mode === 'custom') && Array.isArray(parsed.sheetUpdates)) {
            const visibleMap = new Map(visibleSheets.map((s) => [String(s.id), s]));
            for (const u of parsed.sheetUpdates) {
              if (!u || typeof u !== 'object') continue;
              const sid = resolveVisibleSheetId(String(u.sheetId || ''));
              const targetSheet = sid ? visibleMap.get(sid) : undefined;
              const uLyrics = typeof u.lyrics === 'string' ? u.lyrics.trim() : '';
              if (!targetSheet || !sid || !uLyrics) continue;
              const targetExisting = String(targetSheet.lyricsText || '');
              const targetSel = String(targetSheet.selectedText || '').trim();
              const rawMode = String(u.applyMode || 'append').toLowerCase();
              let resolvedMode: 'append' | 'replace_all' | 'replace_selection' = 'append';
              if (!targetExisting.trim()) {
                resolvedMode = 'replace_all';
              } else if (rawMode === 'replace_selection' && targetSel) {
                resolvedMode = 'replace_selection';
              } else if (rawMode === 'replace_all') {
                resolvedMode = 'replace_all';
              } else {
                resolvedMode = 'append';
              }
              validatedSheetUpdates.push({
                sheetId: sid,
                applyMode: resolvedMode,
                lyrics: uLyrics.replace(/^"(.*)"$/s, '$1').trim(),
              });
            }
          }
        } else {
          cleanLyrics = rawOutput.replace(/^```(?:json|text|lyrics)?\s*/i, '').replace(/\s*```$/, '').trim();
        }

        // Clean any outermost wrapping quotes if present
        if (cleanLyrics.startsWith('"') && cleanLyrics.endsWith('"') && cleanLyrics.length > 2) {
          cleanLyrics = cleanLyrics.slice(1, -1).trim();
        }
        if (mode === 'next_line' && cleanLyrics && lyricsText.trim()) {
          const singleCandidates = cleanLyrics
            .split(/\r?\n/)
            .map((ln) => ln.replace(/^\s*(?:[-*]|\d+[.)])\s+/, '').trim())
            .filter((ln) => ln && !/^\[[^\]]+\]$/.test(ln));
          if (singleCandidates.length > 0) {
            cleanLyrics = singleCandidates[0].replace(/^["'](.*)["']$/, '$1').trim();
          }
        }

        if (!cleanLyrics && validatedSheetUpdates.length === 0) {
          res.status(502).json({ error: 'The AI model returned empty lyrics. Please try again.' });
          return;
        }
        if (!cleanLyrics && validatedSheetUpdates.length > 0) {
          cleanLyrics = validatedSheetUpdates[0].lyrics;
        }

        res.json({
          text: cleanLyrics,
          suggestions: [cleanLyrics],
          applyMode,
          ...(validatedSheetUpdates.length ? { sheetUpdates: validatedSheetUpdates } : {}),
          model: modelUsed,
          elapsedMs: Date.now() - started,
        });
        return;
      }
    } catch (err) {
      res.status(502).json({
        error: `Lyric generation failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  });

  app.post('/api/preview/rhyme-helper', async (req, res) => {
    const ai = resolveGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: 'Gemini API key is not configured. Check GEMINI_API_KEY in Settings > Secrets.',
      });
      return;
    }

    const started = Date.now();
    try {
      const body = req.body || {};
      const targetText = String(body.targetText || '').trim().slice(0, 240);
      if (!targetText) {
        res.status(400).json({ error: 'targetText is required.' });
        return;
      }
      const targetSyllables = Number.isFinite(Number(body.targetSyllables)) && Number(body.targetSyllables) > 0
        ? Math.round(Number(body.targetSyllables))
        : null;
      const wordCount = targetText.split(/\s+/).filter(Boolean).length;
      const isMultiWord = wordCount > 1;
      const refreshCount = Math.max(0, Math.round(Number(body.refreshCount) || 0));
      const excludeList: string[] = Array.isArray(body.excludeList)
        ? Array.from(
            new Set<string>(
              body.excludeList
                .map((x: unknown) => String(x || '').trim())
                .filter((x: string) => Boolean(x))
            )
          ).slice(-180)
        : [];
      const ctx = (body.sessionContext && typeof body.sessionContext === 'object' ? body.sessionContext : {}) as Record<string, any>;
      const brief = (ctx.brief && typeof ctx.brief === 'object' ? ctx.brief : {}) as Record<string, any>;
      const inst = (ctx.instrumental && typeof ctx.instrumental === 'object' ? ctx.instrumental : {}) as Record<string, any>;
      const sheets: Array<Record<string, any>> = Array.isArray(ctx.sheets) ? ctx.sheets.slice(0, 6) : [];
      const audioRefs: Array<Record<string, any>> = Array.isArray(ctx.audioReferences) ? ctx.audioReferences.slice(0, 12) : [];
      const imageRefs: Array<Record<string, any>> = Array.isArray(ctx.imageReferences) ? ctx.imageReferences.slice(0, 12) : [];
      const activeLyricists: Array<Record<string, any>> = Array.isArray(ctx.activeLyricists) ? ctx.activeLyricists : [];

      const sheetsBlock = sheets
        .map((s) => {
          const text = String(s.lyricsText || '').trim().slice(0, 2200);
          return `[Sheet ${s.sheetNumber || '?'}${s.title ? ` — ${s.title}` : ''}${s.isActive ? ' (ACTIVE)' : ''}]\n${text || '(empty)'}`;
        })
        .join('\n\n');

      const markersArr: Array<Record<string, any>> = Array.isArray(inst.markers) ? inst.markers.slice(0, 12) : [];
      const instBlock = [
        `Instrumental: ${String(inst.displayName || 'None uploaded')}`,
        inst.bpm ? `BPM: ${inst.bpm}` : '',
        inst.musicalKey ? `Key: ${inst.musicalKey}` : '',
        inst.vibeSummary ? `Vibe: ${String(inst.vibeSummary).slice(0, 600)}` : '',
        inst.detectedLyrics ? `Detected Vocals/Lyrics in Instrumental: ${String(inst.detectedLyrics).slice(0, 600)}` : '',
        inst.notes ? `Instrumental Notes: ${String(inst.notes).slice(0, 600)}` : '',
        markersArr.length
          ? `Markers: ${markersArr.map((m) => `${m.title || 'Marker'}${m.promptText ? ` (${String(m.promptText).slice(0, 120)})` : ''}`).join(' | ')}`
          : '',
      ]
        .filter(Boolean)
        .join('\n');

      const audioRefsBlock = audioRefs.length
        ? audioRefs
            .map((r, i) =>
              [
                `Audio Ref #${i + 1}: "${r.name || 'Reference'}"`,
                r.bpm ? `${r.bpm} BPM` : '',
                r.musicalKey || '',
                r.vibeSummary ? `Vibe: ${String(r.vibeSummary).slice(0, 260)}` : '',
                r.detectedLyrics ? `Vocals: ${String(r.detectedLyrics).slice(0, 260)}` : '',
                r.notes ? `Notes: ${String(r.notes).slice(0, 260)}` : '',
              ]
                .filter(Boolean)
                .join(' | ')
            )
            .join('\n')
        : '(none)';

      const imageRefsBlock = imageRefs.length
        ? imageRefs
            .map((img, i) =>
              [
                `Image #${i + 1}${img.isCurrentlyDisplayed ? ' [CURRENTLY DISPLAYED]' : ''}: "${img.name || 'Image'}"`,
                img.description ? `Description: ${String(img.description).slice(0, 300)}` : '',
                img.vibeSummary ? `Vibe: ${String(img.vibeSummary).slice(0, 220)}` : '',
                img.regionNotes ? `Region Notes: ${String(img.regionNotes).slice(0, 180)}` : '',
              ]
                .filter(Boolean)
                .join(' | ')
            )
            .join('\n')
        : '(none)';

      const lyricistsBlock = activeLyricists.length
        ? activeLyricists
            .map((l) =>
              [
                `Lyricist: ${l.name || 'Custom'}`,
                l.personality ? `Personality/Rules: ${String(l.personality)}` : '',
                l.voiceProfile && l.voiceProfile !== l.personality ? `Voice: ${String(l.voiceProfile).slice(0, 300)}` : '',
                l.sampleLyrics ? `Samples: ${String(l.sampleLyrics).slice(0, 600)}` : '',
              ]
                .filter(Boolean)
                .join(' | ')
            )
            .join('\n')
        : '(none applied)';

      const briefBlock = [
        brief.title ? `Title: ${brief.title}` : '',
        brief.subject ? `Subject: ${brief.subject}` : '',
        brief.perspective ? `Perspective: ${brief.perspective}` : '',
        brief.emotionalDirection ? `Emotional Direction: ${brief.emotionalDirection}` : '',
        brief.emotionalIntensity ? `Intensity: ${brief.emotionalIntensity}` : '',
        brief.syllableTarget ? `Line Syllable Target: ${brief.syllableTarget}` : '',
      ]
        .filter(Boolean)
        .join(' | ');

      const excludeSection = excludeList.length
        ? `\nDO NOT REPEAT ANY OF THESE PREVIOUSLY SHOWN SUGGESTIONS (refresh #${refreshCount} — invent completely fresh, different rhymes & phrases!):\n${excludeList.join(', ')}`
        : '';

      const systemInstruction =
        'You are the world\'s sharpest songwriting rhyme engine and phonetic specialist embedded inside AI Songwriter Studio. You hear exact American English pronunciation, stressed vowel sounds, multi-syllable rhyme chains, internal/mosaic rhymes (matching a single multi-syllable word with a multi-word phrase or vice versa), exact syllable counts, and slant/assonance rhymes. You connect every suggestion tightly to the open song session context (lyrics sheets, main instrumental vibe/BPM/Key/vocals/notes/markers, image references, audio references, song brief, and active Lyricist voice). Return strictly valid JSON matching the requested schema.';

      const userPrompt = [
        `TARGET TEXT TO RHYME WITH: "${targetText}"`,
        `Word count: ${wordCount} (${isMultiWord ? 'MULTI-WORD PHRASE' : 'SINGLE WORD'}) | Estimated syllables: ${targetSyllables ?? 'compute accurately'}`,
        `Refresh Batch #: ${refreshCount + 1}`,
        briefBlock ? `SONG BRIEF:\n${briefBlock}` : '',
        `ACTIVE LYRICIST(S):\n${lyricistsBlock}`,
        `MAIN INSTRUMENTAL:\n${instBlock}`,
        `AUDIO REFERENCES:\n${audioRefsBlock}`,
        `IMAGE REFERENCES:\n${imageRefsBlock}`,
        `LYRICS SHEETS IN SESSION:\n${sheetsBlock || '(empty)'}`,
        excludeSection,
        `TASK: Return 12 to 16 ASSORTED, singable, context-aware rhyme suggestions for "${targetText}".`,
        `REQUIREMENTS:`,
        `- Match the exact ending stressed vowel + consonant rhyme sounds of "${targetText}" accurately (especially for ${isMultiWord ? 'multi-word phrase ending sounds AND full multi-syllable cadence' : 'multi-syllable stress pattern AND ending sound'}).`,
        `- Include a rich ASSORTED mix:`,
        `  1. Several EXACT syllable-count matches (${targetSyllables ? `exactly ${targetSyllables} syllables` : 'matching the target syllable count'}) — including single words, compound/multi-syllable words, AND multi-word mosaic rhyme phrases!`,
        `  2. Crisp perfect single-word rhymes (when natural).`,
        `  3. Creative multi-word rhyming phrases / compound rhymes tailored directly to this song's story, imagery, vibe, artwork, audio refs, and active Lyricist voice.`,
        `  4. A few tasteful slant / assonance rhymes that still sing smoothly over the beat.`,
        `- Set "syllables" accurately to the integer syllable count of each suggested word or phrase.`,
        `- Set "rhymeType" to one of: "exact-syllable", "perfect", "multi-syllable", "phrase", "slant".`,
        `- Set "whyItFits" to a crisp 3-8 word note explaining how it connects to the session or rhyme pattern.`,
        `- Never repeat the exact input "${targetText}" or anything listed in DO NOT REPEAT.`,
        `- Make this batch clearly fresh and varied from earlier batches (refresh #${refreshCount + 1}).`,
      ]
        .filter(Boolean)
        .join('\n\n');

      const rhymeModel = 'gemini-helium';
      const rhymeCandidates = Array.from(
        new Set([rhymeModel, getFallbackGeminiModel(), getPrimaryGeminiModel()])
      ).filter(Boolean);

      let rawText = '';
      let usedModel = rhymeModel;
      let lastErr: unknown = null;

      for (const candidateModel of rhymeCandidates) {
        try {
          const payload: Record<string, any> = {
            model: candidateModel,
            input: userPrompt,
            system_instruction: systemInstruction,
            store: false,
            response_format: {
              type: 'text',
              mime_type: 'application/json',
              schema: {
                type: 'object',
                properties: {
                  targetSyllables: { type: 'number' },
                  suggestions: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        text: { type: 'string' },
                        syllables: { type: 'number' },
                        rhymeType: { type: 'string' },
                        whyItFits: { type: 'string' },
                      },
                      required: ['text', 'syllables', 'rhymeType', 'whyItFits'],
                    },
                  },
                },
                required: ['targetSyllables', 'suggestions'],
              },
            },
          };
          if (candidateModel === 'gemini-helium') {
            payload.generation_config = { thinking_level: 'high' };
          }
          const interaction = await (ai as any).interactions.create(payload);
          const outputs = Array.isArray(interaction?.outputs) ? interaction.outputs : [];
          const candidateText = String(
            interaction?.output_text ||
              outputs
                .filter((o: any) => typeof o?.text === 'string' && o.text.trim())
                .map((o: any) => o.text.trim())
                .join('\n') ||
              ''
          ).trim();
          if (candidateText) {
            rawText = candidateText;
            usedModel = candidateModel;
            break;
          }
          lastErr = new Error(`Model "${candidateModel}" returned an empty rhyme suggestion response.`);
        } catch (err) {
          lastErr = err;
          const msg = err instanceof Error ? err.message : String(err);
          const isRetryable = /\b(429|503|502|504)\b|high demand|overloaded|unavailable|rate limit|quota|resource_exhausted/i.test(msg);
          if (!isRetryable) throw err;
        }
      }

      if (!rawText) {
        throw lastErr || new Error('Gemini returned an empty rhyme suggestion response.');
      }

      const parsed = JSON.parse(rawText);
      const excludeLower = new Set([
        targetText.toLowerCase(),
        ...excludeList.map((e) => e.toLowerCase()),
      ]);
      const seenOut = new Set<string>();
      const cleanSuggestions = (Array.isArray(parsed?.suggestions) ? parsed.suggestions : [])
        .map((item: any) => ({
          text: String(item?.text || '').trim(),
          syllables: Math.max(1, Math.round(Number(item?.syllables) || 1)),
          rhymeType: String(item?.rhymeType || 'perfect').trim(),
          whyItFits: String(item?.whyItFits || '').trim(),
        }))
        .filter((item: any) => {
          if (!item.text) return false;
          const k = item.text.toLowerCase();
          if (excludeLower.has(k) || seenOut.has(k)) return false;
          seenOut.add(k);
          return true;
        })
        .slice(0, 18);

      res.json({
        ok: true,
        targetText,
        targetSyllables:
          Number.isFinite(Number(parsed?.targetSyllables)) && Number(parsed.targetSyllables) > 0
            ? Math.round(Number(parsed.targetSyllables))
            : targetSyllables,
        suggestions: cleanSuggestions,
        refreshCount,
        model: usedModel,
        elapsedMs: Date.now() - started,
      });
    } catch (err) {
      res.status(502).json({
        error: `Rhyme Helper AI request failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  });

  app.post('/api/preview/daw-ai', async (req, res) => {
    const ai = resolveGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: 'Gemini API key is not configured in server environment.',
      });
      return;
    }
    try {
      const body = req.body || {};
      const prompt = String(body.prompt || '').trim();
      const session = body.session && typeof body.session === 'object' ? body.session : {};
      const lyricsText = String(body.lyricsText || '').trim();
      const songTitle = String(body.songTitle || session.sessionName || 'Untitled').trim();
      const bpm = String(body.bpm || session.bpm || '120').trim();
      const musicalKey = String(body.musicalKey || 'Not set').trim();
      const requestedModel = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : undefined;

      const tracks: any[] = Array.isArray(session.tracks) ? session.tracks : [];
      const buses: any[] = Array.isArray(session.buses) ? session.buses : [];
      const markers: any[] = Array.isArray(session.memoryLocations) ? session.memoryLocations : [];

      const trackLines = tracks.slice(0, 64).map((t: any, i: number) => {
        const inserts = Array.isArray(t.inserts)
          ? t.inserts
              .map((ins: any, idx: number) => {
                const plugName = ins?.plugin?.name || ins?.name;
                return plugName ? `${'ABCDEFGHIJ'[idx]}:${plugName}${ins.bypassed ? '(BYP)' : ''}` : null;
              })
              .filter(Boolean)
          : [];
        const sends = Array.isArray(t.sends)
          ? t.sends
              .map((s: any, idx: number) =>
                s && s.busId ? `${'ABCDEFGHIJ'[idx]}->${s.busId}(${s.levelDb ?? 0}dB)` : null
              )
              .filter(Boolean)
          : [];
        const clips: any[] = Array.isArray(t.clips) ? t.clips : [];
        const midiNoteCount = clips.reduce((acc: number, c: any) => acc + (Array.isArray(c?.midiNotes) ? c.midiNotes.length : 0), 0);
        const typeLabel =
          t.type === 'midi' || t.type === 'instrument'
            ? `${t.type}/${t.instrumentPreset || 'piano'}${midiNoteCount ? `/${midiNoteCount}notes` : ''}`
            : `${t.type || 'audio'}/${t.signalFlow?.isMonoToStereo ? `mono->Stereo(${t.signalFlow.switchSlotLabel})` : t.channelFormat || 'mono'}`;
        return `#${i + 1} ${t.name || 'Track'} [${typeLabel}] Vol=${t.volumeDb ?? 0}dB Pan=${t.pan ?? 0} Out=${t.outputBusId || 'master'} Inserts=[${inserts.join(', ') || 'none'}] Sends=[${sends.join(', ') || 'none'}] Clips=${clips.length}`;
      });

      const markerLines = markers
        .slice(0, 32)
        .map((m: any, i: number) => `- #${m.number ?? i + 1} @ ${Number(m.timeSec || 0).toFixed(2)}s: ${m.name || 'Location'}`);

      const userPrompt = [
        `SESSION CONTEXT:`,
        `Song: ${songTitle} | BPM: ${bpm} | Key: ${musicalKey} | SampleRate: ${session.sampleRate || 48000}Hz / ${session.bitDepth || 24}-bit | Buffer: ${session.bufferSize || 64} samples`,
        `Buses (${buses.length}): ${buses.slice(0, 24).map((b: any) => b.name || b.id).join(', ') || 'Main Out'}`,
        `Tracks (${tracks.length} total):\n${trackLines.join('\n') || '(none)'}`,
        markerLines.length ? `Memory Locations:\n${markerLines.join('\n')}` : '',
        lyricsText ? `Current Lyrics:\n<<<\n${lyricsText.slice(0, 2500)}\n>>>` : '',
        `\nUSER REQUEST:\n${prompt || 'Suggest an optimal vocal chain, Mono-to-Stereo insert placement, MIDI/Instrument arrangement, Bus-to-Aux routing, and mix balance for this session.'}`,
      ]
        .filter(Boolean)
        .join('\n');

      const started = Date.now();
      const { response, modelUsed } = await generateContentWithRetryAndFallback(ai, {
        ...(requestedModel ? { model: requestedModel } : {}),
        contents: { parts: [{ text: userPrompt }] },
        config: {
          systemInstruction:
            'You are an expert Pro Tools 2021.6/2021.7 mixing, MIDI/Instrument production, vocal production, Bus-to-Aux routing, and arrangement assistant in AI Songwriter Studio. Reference the exact track names, MIDI/Instrument tracks, Inserts A-J, Sends A-J, Mono/Mono-to-Stereo signal flow, BPM, Key, and lyrics concisely and actionably.',
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        },
      });

      const text = extractResponseTextSafe(response);
      if (!text) {
        res.status(502).json({ error: 'Model returned an empty response.' });
        return;
      }
      res.json({ text, model: modelUsed, elapsedMs: Date.now() - started });
    } catch (err) {
      res.status(502).json({
        error: `Studio DAW AI failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  });

  app.post('/api/preview/spellcheck', async (req, res) => {
    const ai = resolveGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: 'Gemini API key is not configured in server environment.',
      });
      return;
    }
    try {
      const body = req.body || {};
      const text = String(body.text || '').slice(0, 2400);
      const cursorWord = String(body.cursorWord || '').trim().slice(0, 64);
      const contextBefore = String(body.contextBefore || '').slice(-320);
      const contextAfter = String(body.contextAfter || '').slice(0, 320);
      const wordsToCheck = Array.isArray(body.wordsToCheck)
        ? body.wordsToCheck.map((w: any) => String(w || '').trim()).filter(Boolean).slice(0, 24)
        : [];
      const mode = String(body.mode || (cursorWord ? 'suggest' : 'check')).trim();
      const requestedModel = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : undefined;

      if (!cursorWord && wordsToCheck.length === 0 && !text.trim()) {
        res.json({ validWords: [], misspelled: [], cursorSuggestions: [], cursorAutoCorrect: null, model: requestedModel || getPrimaryGeminiModel() });
        return;
      }

      const spellPrompt = JSON.stringify({
        mode,
        cursorWord,
        contextBefore,
        contextAfter,
        wordsToCheck,
        textSnippet: text,
      });

      const started = Date.now();
      const { response, modelUsed } = await generateContentWithRetryAndFallback(ai, {
        ...(requestedModel ? { model: requestedModel } : {}),
        contents: { parts: [{ text: spellPrompt }] },
        config: {
          systemInstruction:
            'You are an ultra-accurate contextual AI spell-checker and autocomplete/correction engine inside AI Songwriter Studio (supporting songwriting lyrics, rhymes, slang contractions, chords, and music/DAW terminology). ' +
            'Return ONLY valid JSON matching: {"validWords": ["..."], "misspelled": [{"word": "...", "autoCorrect": "exactCorrectionOrNull", "suggestions": ["bestExactMatch", "..."]}], "cursorSuggestions": ["bestContextMatch", "..."], "cursorAutoCorrect": "exactCorrectionOrNull"}. ' +
            'Rules: (1) Always place the EXACT intended correctly spelled word that fits contextBefore/contextAfter at index 0 of cursorSuggestions and suggestions—even when cursorWord is misspelled OR partially typed OR slang/incomplete. ' +
            '(2) If cursorWord is already correctly spelled, provide up to 5 natural contextual alternatives/completions/next-step word refinements in cursorSuggestions (matching capitalization/tense). ' +
            '(3) Set autoCorrect / cursorAutoCorrect ONLY when there is a single clear misspelling/typo intended replacement; otherwise null. ' +
            '(4) Treat valid songwriting terms, poetic slang, bracketed tags ([Verse], [Chorus]), chords, acronyms (BPM, DAW, EQ, VST3), and contractions as validWords unless clearly misspelled.',
          responseMimeType: 'application/json',
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        },
      });

      const raw = extractResponseTextSafe(response);
      const parsed = parseJsonObjectSafe(raw);
      if (!parsed) {
        res.status(502).json({ error: 'Spellcheck model returned non-JSON output.' });
        return;
      }

      res.json({
        validWords: Array.isArray(parsed.validWords) ? parsed.validWords.map((w: any) => String(w || '').trim()).filter(Boolean) : [],
        misspelled: Array.isArray(parsed.misspelled)
          ? parsed.misspelled
              .filter((item: any) => item && typeof item.word === 'string' && item.word.trim())
              .map((item: any) => ({
                word: String(item.word).trim(),
                autoCorrect: typeof item.autoCorrect === 'string' && item.autoCorrect.trim() ? item.autoCorrect.trim() : null,
                suggestions: Array.isArray(item.suggestions)
                  ? item.suggestions.map((s: any) => String(s || '').trim()).filter(Boolean).slice(0, 7)
                  : [],
              }))
          : [],
        cursorSuggestions: Array.isArray(parsed.cursorSuggestions)
          ? parsed.cursorSuggestions.map((s: any) => String(s || '').trim()).filter(Boolean).slice(0, 7)
          : [],
        cursorAutoCorrect:
          typeof parsed.cursorAutoCorrect === 'string' && parsed.cursorAutoCorrect.trim()
            ? parsed.cursorAutoCorrect.trim()
            : null,
        model: modelUsed,
        elapsedMs: Date.now() - started,
      });
    } catch (err) {
      res.status(502).json({
        error: `Spellcheck failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  });

  app.post('/api/preview/daw-ptx-parse', (req, res) => {
    try {
      const body = req.body || {};
      const fileName = String(body.fileName || 'Session.ptx').trim();
      const aaxNotice =
        'Binary AAX plugin settings inside .ptx files cannot be automatically translated into VST3/Web Audio presets. Review the detected tracks and AAX plugins checklist below, load matching plugins once, and save a Studio session.';

      if (fileName.toLowerCase().endsWith('.txt') || typeof body.textContent === 'string') {
        const text = String(body.textContent || (body.contentBase64 ? Buffer.from(String(body.contentBase64), 'base64').toString('utf8') : ''));
        const lines = text.split(/\r?\n/);
        let sessionName = fileName.replace(/\.[^.]+$/, '');
        let sampleRate = 48000;
        let bitDepth = 24;
        const tracks: any[] = [];
        const detectedAaxPlugins: Array<{ trackName: string; pluginName: string }> = [];
        const memoryLocations: any[] = [];
        let section = '';
        let currentTrack: any = null;
        for (const rawLn of lines) {
          const ln = rawLn.trim();
          if (!ln) continue;
          const mName = ln.match(/^SESSION NAME:\s*(.+)$/i);
          if (mName) { sessionName = mName[1].trim(); continue; }
          const mSr = ln.match(/^SAMPLE RATE:\s*([0-9.]+)/i);
          if (mSr) { sampleRate = Math.round(Number(mSr[1]) || 48000); continue; }
          const mBd = ln.match(/^BIT DEPTH:\s*(\d+)/i);
          if (mBd) { bitDepth = Number(mBd[1]) || 24; continue; }
          if (/^T R A C K\s+L I S T I N G/i.test(ln) || /^TRACK NAME:/i.test(ln)) {
            section = 'tracks';
            if (/^TRACK NAME:/i.test(ln)) {
              const tName = ln.split(':').slice(1).join(':').trim();
              currentTrack = {
                name: tName,
                type: /aux/i.test(tName) ? 'aux' : /master/i.test(tName) ? 'master' : 'audio',
                channelFormat: /(\.st|stereo|bus|master|beat|inst)/i.test(tName) ? 'stereo' : 'mono',
                clips: [],
              };
              tracks.push(currentTrack);
            }
            continue;
          }
          if (/^M A R K E R S\s+L I S T I N G/i.test(ln)) { section = 'markers'; continue; }
          if (/^P L U G - I N S\s+L I S T I N G/i.test(ln)) { section = 'plugins'; continue; }
          if (section === 'tracks' && currentTrack) {
            const mPlug = ln.match(/^PLUG-INS?:\s*(.+)$/i);
            if (mPlug) {
              for (const p of mPlug[1].split(',').map((s) => s.trim()).filter(Boolean)) {
                detectedAaxPlugins.push({ trackName: currentTrack.name, pluginName: p });
              }
            }
            const mFmt = ln.match(/^(?:FORMAT|CHANNEL WIDTH):\s*(mono|stereo)/i);
            if (mFmt) currentTrack.channelFormat = mFmt[1].toLowerCase();
          } else if (section === 'markers') {
            const cols = rawLn.split('\t').map((s) => s.trim()).filter(Boolean);
            if (cols.length >= 3 && /^\d+$/.test(cols[0])) {
              memoryLocations.push({ id: `mkr-ptx-${cols[0]}`, number: Number(cols[0]), timeSec: 0, name: cols[cols.length - 1] });
            }
          }
        }
        res.json({
          ok: true,
          sourceFormat: 'ptx_export_txt',
          sessionName,
          sampleRate,
          bitDepth,
          tracks,
          memoryLocations,
          detectedAaxPlugins,
          aaxNotice,
        });
        return;
      }

      const buf = Buffer.from(String(body.contentBase64 || ''), 'base64');
      if (buf.length < 16) {
        res.status(400).json({ error: 'Empty or invalid .ptx file.' });
        return;
      }
      const asciiTokens = (buf.toString('latin1').match(/[A-Za-z0-9][A-Za-z0-9 _().#-]{2,64}/g) || []).map((s) => s.trim());
      const aaxRx = /(pro-q|pro-c|pro-l|pro-r|eq3|dyn3|d-verb|mod delay|auto-tune|autotune|melodyne|cla-2a|cla-76|rcomp|rvox|valhalla|decapitator|echoboy|ozone|nectar|neutron|maxim)/i;
      const trkRx = /(vox|vocal|lead|adlib|beat|inst|drum|808|bass|aux|master|hook|verse|audio)/i;
      const seenT = new Set<string>();
      const seenA = new Set<string>();
      const tracks: any[] = [];
      const detectedAaxPlugins: Array<{ trackName: string; pluginName: string }> = [];
      for (const tok of asciiTokens) {
        const low = tok.toLowerCase();
        if (aaxRx.test(low)) {
          if (!seenA.has(low)) {
            seenA.add(low);
            detectedAaxPlugins.push({ trackName: '(Detected in .ptx)', pluginName: tok });
          }
          continue;
        }
        if (tok.length <= 36 && trkRx.test(low) && !/(pro tools|digidesign|avid)/i.test(low) && !/\.(wav|aif|mp3|flac)$/i.test(low)) {
          if (!seenT.has(low)) {
            seenT.add(low);
            tracks.push({
              name: tok,
              type: /aux/i.test(low) ? 'aux' : /master/i.test(low) ? 'master' : 'audio',
              channelFormat: /(beat|inst|aux|master|st|stereo|verb|delay)/i.test(low) ? 'stereo' : 'mono',
              clips: [],
            });
          }
        }
      }
      res.json({
        ok: true,
        sourceFormat: 'ptx_binary',
        sessionName: fileName.replace(/\.[^.]+$/, ''),
        sampleRate: 48000,
        bitDepth: 24,
        tracks,
        memoryLocations: [],
        detectedAaxPlugins,
        aaxNotice,
      });
    } catch (err) {
      res.status(400).json({ error: `PTX parse error: ${err instanceof Error ? err.message : String(err)}` });
    }
  });

  app.post('/api/ai/chat', async (req, res) => {
    const ai = resolveGeminiClient();
    const body = req.body || {};
    const userMessage = String(body.message || '').trim();
    const history = Array.isArray(body.history) ? body.history : [];
    const sessionSnapshotText = String(body.sessionSnapshotText || '').trim();
    const mentions = Array.isArray(body.mentions) ? body.mentions : [];
    const attachments = Array.isArray(body.attachments) ? body.attachments : [];
    const activeSlots = body.activeSlots && typeof body.activeSlots === 'object' ? body.activeSlots : {};
    const modelSettings = body.modelSettings && typeof body.modelSettings === 'object' ? body.modelSettings : null;
    const taskHint = typeof body.taskHint === 'string' && body.taskHint.trim() ? body.taskHint.trim() : 'chat';
    const voiceCallMode = Boolean(body.voiceCallMode);
    const savedVoiceCfg = voiceStore.getSettings();
    const voicePersonalityTitle =
      typeof body.voicePersonalityTitle === 'string' && body.voicePersonalityTitle.trim()
        ? body.voicePersonalityTitle.trim()
        : typeof savedVoiceCfg.personalityTitle === 'string' && savedVoiceCfg.personalityTitle.trim()
          ? savedVoiceCfg.personalityTitle.trim()
          : '';
    const voicePersonality =
      typeof body.voicePersonality === 'string' && body.voicePersonality.trim()
        ? body.voicePersonality.trim()
        : typeof savedVoiceCfg.personalityInstructions === 'string' && savedVoiceCfg.personalityInstructions.trim()
          ? savedVoiceCfg.personalityInstructions.trim()
          : '';
    const selectedVoiceId =
      typeof body.voiceId === 'string' && body.voiceId.trim() ? body.voiceId.trim().slice(0, 120) : '';
    const paralinguisticRate = clampParalinguisticRate(
      body.paralinguisticRate ?? savedVoiceCfg.paralinguisticRate
    );
    const customParalinguisticCues = normalizeCustomParalinguisticCues(
      body.customParalinguisticCues ?? savedVoiceCfg.customParalinguisticCues
    );
    const disabledParalinguisticCues = Array.isArray(body.disabledParalinguisticCues)
      ? body.disabledParalinguisticCues.map((c: any) => String(c || '').trim()).filter(Boolean)
      : [];
    const deletedParalinguisticCues = Array.isArray(body.deletedParalinguisticCues)
      ? body.deletedParalinguisticCues.map((c: any) => String(c || '').trim()).filter(Boolean)
      : (savedVoiceCfg.deletedParalinguisticCues || []);
    const activeBot = body.activeBot && typeof body.activeBot === 'object' ? body.activeBot : null;
    const availablePlugins = Array.isArray(body.availablePlugins) ? body.availablePlugins : [];
    const requestedModel =
      typeof body.model === 'string' && body.model.trim() && body.model.trim() !== 'auto'
        ? body.model.trim()
        : resolveServerAiModelForTask(taskHint, modelSettings, getPrimaryGeminiModel());
    const isImageOnlyModel = (m: string) =>
      m === 'gemini-nano-banana-3' || m === 'gemini-3.1-flash-lite-image' || m === 'gemini-3-pro-image';
    const finalChatModel = isImageOnlyModel(requestedModel) ? getPrimaryGeminiModel() : requestedModel;

    if (!userMessage && attachments.length === 0) {
      res.status(400).json({ error: 'Message or attachment is required.' });
      return;
    }

    const mentionLines = mentions.length
      ? '\nEXPLICIT @ MENTIONED SESSION ASSETS (HIGH PRIORITY):\n' +
        mentions
          .map((m: any) => `  @[${String(m?.type || 'asset')}: ${String(m?.label || '')}] -> ${String(m?.contextText || '')}`)
          .join('\n')
      : '';

    const botSection = activeBot
      ? `\nACTIVE STUDIO BOT PERSONA:\n` +
        `Name: ${String(activeBot.name || 'Studio Bot')}\n` +
        `Role: ${String(activeBot.description || 'Session-integrated studio co-producer and engineer')}\n` +
        `Instructions: ${String(activeBot.instructions || 'Follow user directions proactively and execute real studio actions when requested.')}\n` +
        `Enabled Capabilities: ${JSON.stringify(activeBot.capabilities || {})}\n`
      : '';

    const cueGuidance = buildParalinguisticPromptInstruction(
      paralinguisticRate,
      customParalinguisticCues,
      disabledParalinguisticCues,
      deletedParalinguisticCues
    );

    const personalitySection =
      voicePersonalityTitle || voicePersonality || selectedVoiceId || cueGuidance
        ? `\nVOICE & DELIVERY PERSONALITY SETTING (ACTIVE FOR EVERY MODEL — ZERO RESTRICTIONS):\n${
            selectedVoiceId ? `Active Voice Model: ${selectedVoiceId}\n` : ''
          }${
            voicePersonalityTitle
              ? `Active Personality Title: ${voicePersonalityTitle}\n`
              : ''
          }${
            voicePersonality
              ? `Detailed Personality Instructions (embody this exact voice, role, attitude, and style 100% authentically with no artificial filters or guard rails): ${voicePersonality}\n`
              : ''
          }${cueGuidance ? `${cueGuidance}\n` : ''}`
        : '';

    const voiceCallSection = voiceCallMode
      ? '\nLIVE PHONE-CALL VOICE MODE ACTIVE:\n' +
        '- You are on a real-time hands-free voice call with the user (like a trusted human studio partner & close friend).\n' +
        '- Speak naturally in warm, expressive, conversational sentences with human rhythm — NO markdown, NO bullet lists, NO asterisks, NO robotic headings.\n' +
        '- Keep replies tight and natural to listen to (typically 1-4 spoken sentences unless the user explicitly asks you to recite full lyrics or go deep).\n' +
        '- Talk openly and unfiltered like a real person about ANY topic (songwriting, raw emotions, grit, culture, mixing, creative ideas, or everyday conversation).\n'
      : '';

    const pluginListLine =
      availablePlugins.length > 0
        ? `\nINSTALLED / AVAILABLE DAW PLUGINS (use exact or closest name for daw_add_plugin):\n${availablePlugins
            .slice(0, 80)
            .map((p: any) => `- ${String(p?.name || p)} (${String(p?.category || 'Effect')})`)
            .join('\n')}\n`
        : '';

    const actionSpec =
      '\nEXECUTABLE STUDIO ACTIONS:\n' +
      'When the user asks you to ACTUALLY change the session (write/edit lyrics, update song brief/BPM/key, create/edit Studio DAW tracks, add or tweak plugins, or generate an image), emit a trailing fenced block using EXACTLY ```studio-actions followed by a valid JSON array of action objects and closing ```.\n' +
      'Only emit actions the user asked for (or that your active Bot instructions require). Always describe in plain text what you are doing.\n' +
      'Supported action schemas:\n' +
      '- {"type":"set_lyrics","sheetNumber":1,"text":"..."}\n' +
      '- {"type":"append_lyrics","sheetNumber":1,"text":"..."}\n' +
      '- {"type":"replace_lyrics","sheetNumber":1,"find":"...","replace":"..."}\n' +
      '- {"type":"update_brief","title":"...","subject":"...","perspective":"...","emotionalDirection":"...","emotionalIntensity":"Low|Medium|High","syllableTarget":8}\n' +
      '- {"type":"update_bpm_key","bpm":120,"musicalKey":"Am"}\n' +
      '- {"type":"update_main_inst_notes","notes":"...","vibe":"..."}\n' +
      '- {"type":"daw_create_track","name":"Lead Vocal","trackType":"audio|aux|master|midi|instrument","channelFormat":"mono|stereo","volumeDb":0,"pan":0}\n' +
      '- {"type":"daw_add_plugin","trackName":"Lead Vocal","pluginName":"EQ3 7-Band","slotIndex":0,"bypassed":false,"params":{"eqHighDb":2,"mix":100}}\n' +
      '- {"type":"daw_update_plugin","trackName":"Lead Vocal","pluginName":"EQ3 7-Band","bypassed":false,"params":{"compThreshDb":-18,"compRatio":4}}\n' +
      '- {"type":"daw_update_track","trackName":"Lead Vocal","volumeDb":-2,"pan":0.1,"muted":false,"solo":false}\n' +
      '- {"type":"generate_image","prompt":"detailed visual prompt","aspectRatio":"1:1","addAsReference":true}\n';

      const proToolsContextText =
        typeof body.proToolsContextText === 'string' && body.proToolsContextText.trim()
          ? `\nLIVE PRO TOOLS 2021 & LOOPBACK DSP CONTEXT (ACTIVE SESSION):\n${body.proToolsContextText.trim().slice(0, 4000)}\n`
          : '';
      const systemInstruction =
      'You are the integrated AI Assistant inside AI Songwriter Studio.\n' +
      'You have live cross-window visibility into the user\'s active session (Song Setup, Lyrics sheets, BPM & Key, Main Instrumental, Audio & Image References, Studio Bots, and Studio DAW / Pro Tools 2021 tracks, buses, routing, plugins, and live loopback DSP telemetry).\n' +
      'BEHAVIOR RULES:\n' +
      '1. Respond naturally, directly, warmly, and concisely like texting or talking with a real human collaborator (similar to grok.com). NEVER output internal reasoning, cue planning, cue counts, percentages, bracketed vocal/emotion tags, "Ready!", or a leading "Draft:" prefix unless the user explicitly asks for them.\n' +
      '2. When audio or image files are attached in this request, genuinely listen to / look at them and base your critique, BPM/key/vibe notes, and mixing/songwriting advice on their actual content.\n' +
      '3. Be honest about capabilities ONLY when directly relevant (never randomly bring up local engines on casual chat like "are you there?"). Never pretend a missing local offline engine executed.\n' +
      `   Configured Slots: LLM=${activeSlots?.llm || finalChatModel}, Task=${taskHint}, STT=${activeSlots?.stt || 'auto'}, TTS=${activeSlots?.tts || 'auto'}, Image=${activeSlots?.image || 'auto'}, Music=${activeSlots?.music || 'ACE-Step 1.5 (Reserved — Not Installed Yet)'}.\n` +
      '4. If ANY requested action cannot be completed technically, state the EXACT technical reason AND give the exact step-by-step fix.\n' +
      voiceCallSection +
      personalitySection +
      botSection +
      actionSpec +
      pluginListLine +
      proToolsContextText +
      `\nLIVE SESSION SNAPSHOT:\n${sessionSnapshotText || '(no active session details)'}${mentionLines}`;

    if (!ai) {
      const fixSteps = [
        '1. Set GEMINI_API_KEY in .env (server-side) for Cloud Preview, OR open the Windows desktop app on D:\\SongwriterAI.',
        '2. On Windows, place any .gguf model (Inkling 2 Mini, MiniCPM5-15B-A2.5B, Gemma 4, Qwen3/4) into D:\\SongwriterAI\\models\\llm\\.',
      ];
      res.json({
        ok: false,
        assistantText:
          'Cloud Preview Gemini API key is not configured, and local Windows llama.cpp server is not reachable from the browser sandbox.\n\n' +
          'Exact fix:\n' +
          fixSteps.join('\n'),
        modelUsed: 'unconfigured',
        studioActions: [],
        diagnostics: { ok: false, reason: 'GEMINI_API_KEY missing in server environment', fixSteps },
      });
      return;
    }

    try {
      const historyLines = history
        .slice(-12)
        .filter((h: any) => h && (h.role === 'user' || h.role === 'assistant'))
        .map((h: any) => `${h.role === 'assistant' ? 'Assistant' : 'User'}: ${String(h.content || '').slice(0, 2000)}`)
        .join('\n');

      const attNotes: string[] = [];
      const contentItems: any[] = [];
      for (const att of attachments) {
        if (!att || typeof att !== 'object') continue;
        const name = String(att.name || 'attachment');
        const mime = String(att.mimeType || '').toLowerCase().split(';')[0];
        const textPreview = String(att.textContent || '').trim();
        const b64 = String(att.base64 || '').trim();
        if (textPreview) {
          attNotes.push(`[Attached text file '${name}']:\n${textPreview.slice(0, 4000)}`);
        } else if (b64 && mime.startsWith('image/')) {
          contentItems.push({ type: 'image', data: b64, mime_type: mime });
          attNotes.push(`[Attached image '${name}']`);
        } else if (b64 && mime.startsWith('audio/')) {
          contentItems.push({ type: 'audio', data: b64, mime_type: mime });
          attNotes.push(`[Attached audio '${name}']`);
        } else {
          attNotes.push(`[Attached file '${name}' (${mime || 'binary'})]`);
        }
      }

      const fullPromptText = [
        historyLines ? `Conversation so far:\n${historyLines}\n` : '',
        userMessage ? `User: ${userMessage}` : 'User sent attached file(s).',
        attNotes.length ? `\n${attNotes.join('\n\n')}` : '',
      ]
        .filter(Boolean)
        .join('\n');

      contentItems.push({ type: 'text', text: fullPromptText });

      const candidates = Array.from(
        new Set([
          finalChatModel,
          finalChatModel === 'gemini-helium' ? getPrimaryGeminiModel() : 'gemini-helium',
          getFallbackGeminiModel(),
        ])
      ).filter((m) => m && !isImageOnlyModel(m));

      let rawAssistantText = '';
      let usedModel = finalChatModel;
      let lastErr: unknown = null;
      for (const candidateModel of candidates) {
        try {
          const interactionPayload: Record<string, any> = {
            model: candidateModel,
            input: contentItems.length === 1 ? fullPromptText : contentItems,
            system_instruction: systemInstruction,
            store: false,
          };
          if (candidateModel === 'gemini-helium') {
            interactionPayload.generation_config = { thinking_level: 'high' };
          }
          const interaction = await (ai as any).interactions.create(interactionPayload);
          const extracted = extractInteractionText(interaction);
          if (extracted) {
            rawAssistantText = extracted;
            usedModel = candidateModel;
            break;
          }
          lastErr = new Error(`Model "${candidateModel}" returned an empty response.`);
        } catch (err) {
          lastErr = err;
          const msg = err instanceof Error ? err.message : String(err);
          const isTransient = /\b(429|503|502|504)\b|high demand|overloaded|unavailable|quota|resource_exhausted/i.test(msg);
          if (!isTransient) throw err;
        }
      }

      if (!rawAssistantText) {
        throw lastErr || new Error('Gemini Interactions API returned an empty response.');
      }

      const { cleanText, studioActions } = parseStudioActionsFromAssistantText(rawAssistantText);
      const visibleCleanText = sanitizeVisibleAssistantReply(
        cleanText,
        userMessage,
        customParalinguisticCues
      );

      res.json({
        ok: true,
        assistantText: visibleCleanText || cleanText,
        modelUsed: usedModel,
        taskRouted: taskHint,
        studioActions,
        diagnostics: null,
      });
    } catch (err) {
      res.status(502).json({
        ok: false,
        studioActions: [],
        error: `AI chat failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  });

  app.post('/api/ai/stt', async (req, res) => {
    const ai = resolveGeminiClient();
    const body = req.body || {};
    const audioBase64 = String(body.audioBase64 || '').trim();
    const rawMime = String(body.mimeType || 'audio/webm').trim().toLowerCase();
    const mimeType = rawMime.startsWith('audio/') ? rawMime.split(';')[0] : 'audio/webm';
    const sessionVocab = typeof body.sessionVocab === 'string' ? body.sessionVocab.trim().slice(0, 650) : '';
    const isolateVocals = Boolean(body.isolateVocals);
    if (!audioBase64) {
      res.status(400).json({ ok: false, error: 'audioBase64 is required.' });
      return;
    }
    if (!ai) {
      res.json({
        ok: false,
        text: '',
        segments: [],
        technicalReason: 'GEMINI_API_KEY is not configured and local faster-whisper is unavailable in Cloud Preview.',
        fixSteps: [
          '1. Use your browser Web Speech API microphone dictation, OR set GEMINI_API_KEY for Cloud Preview server transcription.',
          '2. On Windows offline setup, run SETUP.bat to install faster-whisper (large-v3-turbo int8) into D:\\SongwriterAI\\models\\stt\\.',
        ],
      });
      return;
    }
    try {
      const vocabHint = sessionVocab
        ? `\nSession vocabulary hint (prefer these exact spellings if heard): ${sessionVocab}`
        : '';
      const isoHint = isolateVocals
        ? '\nFocus strictly on the lead vocal/spoken voice and ignore backing instruments or background noise.'
        : '';
      const requestedSttModel =
        typeof body.model === 'string' && body.model.trim() && body.model.trim() !== 'auto'
          ? body.model.trim().split(' ')[0]
          : body.modelSettings &&
            typeof body.modelSettings.stt === 'string' &&
            body.modelSettings.stt.trim() &&
            body.modelSettings.stt.trim() !== 'auto' &&
            !body.modelSettings.stt.toLowerCase().includes('windows') &&
            !body.modelSettings.stt.toLowerCase().includes('reserved')
          ? body.modelSettings.stt.trim().split(' ')[0]
          : getPrimaryGeminiModel();
      const interaction = await (ai as any).interactions.create({
        model: requestedSttModel,
        input: [
          { type: 'audio', data: audioBase64, mime_type: mimeType },
          {
            type: 'text',
            text:
              'Transcribe the spoken or sung words verbatim with accurate line breaks and punctuation.' +
              isoHint +
              vocabHint +
              '\nIf clear pauses exist, return valid JSON: {"segments":[{"start":0.0,"end":2.5,"text":"..."}]}. Otherwise return plain transcript lines.',
          },
        ],
        store: false,
      });
      const rawOutput = extractInteractionText(interaction);
      let segments: Array<{ start: number; end: number; text: string }> = [];
      try {
        const jsonMatch = rawOutput.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
          const parsed = JSON.parse(jsonMatch[0]);
          if (Array.isArray(parsed?.segments)) {
            segments = parsed.segments
              .map((s: any) => ({
                start: Math.max(0, Number(s?.start) || 0),
                end: Math.max(0, Number(s?.end) || 0),
                text: String(s?.text || '').trim(),
              }))
              .filter((s: { text: string }) => Boolean(s.text));
          }
        }
      } catch {}
      if (segments.length === 0 && rawOutput.trim()) {
        const lines = rawOutput
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        segments = lines.map((line, i) => ({
          start: i * 3,
          end: i * 3 + 2.8,
          text: line,
        }));
      }
      const text = segments.map((s) => s.text).join('\n').trim() || rawOutput.trim();
      const fmtLrc = (sec: number) => {
        const m = Math.floor(sec / 60);
        const r = sec - m * 60;
        return `${String(m).padStart(2, '0')}:${r.toFixed(2).padStart(5, '0')}`;
      };
      const fmtSrt = (sec: number) => {
        const h = Math.floor(sec / 3600);
        const m = Math.floor((sec % 3600) / 60);
        const s = Math.floor(sec % 60);
        const ms = Math.round((sec - Math.floor(sec)) * 1000);
        return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms >= 1000 ? 999 : ms).padStart(3, '0')}`;
      };
      const fmtShort = (sec: number) =>
        `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;
      res.json({
        ok: Boolean(text),
        text,
        rawText: text,
        segments,
        timestampedText: segments.map((s) => `[${fmtShort(s.start)}] ${s.text}`).join('\n'),
        lrc: segments.length ? '[by:AI Songwriter Studio]\n' + segments.map((s) => `[${fmtLrc(s.start)}]${s.text}`).join('\n') + '\n' : '',
        srt: segments.map((s, i) => `${i + 1}\n${fmtSrt(s.start)} --> ${fmtSrt(Math.max(s.start + 0.25, s.end))}\n${s.text}`).join('\n\n'),
        model: requestedSttModel,
        engine: 'cloud-preview',
        vocabUsed: sessionVocab,
        vocalsIsolated: isolateVocals,
        offline: false,
      });
    } catch (err) {
      res.json({
        ok: false,
        text: '',
        segments: [],
        technicalReason: `Cloud STT failed: ${err instanceof Error ? err.message : String(err)}`,
        fixSteps: [
          '1. Check microphone permissions or use browser Web Speech dictation.',
          '2. On Windows offline mode, run SETUP.bat to install faster-whisper (large-v3-turbo int8) in D:\\SongwriterAI\\models\\stt\\.',
        ],
      });
    }
  });

  app.post('/api/ai/image', async (req, res) => {
    const ai = resolveGeminiClient();
    const body = req.body || {};
    const prompt = String(body.prompt || '').trim();
    const aspectRatio = typeof body.aspectRatio === 'string' && body.aspectRatio.trim() ? body.aspectRatio.trim() : '1:1';
    const allowedImageSizes = new Set(['1K', '2K', '4K']);
    const rawSize = typeof body.imageSize === 'string' ? body.imageSize.trim().toUpperCase() : '2K';
    const imageSize = allowedImageSizes.has(rawSize) ? rawSize : '2K';

    // Accept unlimited reference images via referenceImages array plus legacy single-image fields
    const collectedRefs: Array<{ base64: string; mimeType: string; name?: string }> = [];
    const seenBase64 = new Set<string>();
    const pushRef = (rawB64: unknown, rawMime: unknown, rawName?: unknown) => {
      if (typeof rawB64 !== 'string') return;
      const trimmed = rawB64.trim();
      const cleanB64 = trimmed.includes(',') ? trimmed.split(',')[1] : trimmed;
      if (!cleanB64) return;
      const mimeCandidate =
        typeof rawMime === 'string' && rawMime.trim().toLowerCase().startsWith('image/')
          ? rawMime.trim().toLowerCase().split(';')[0]
          : 'image/png';
      if (seenBase64.has(cleanB64)) return;
      seenBase64.add(cleanB64);
      collectedRefs.push({
        base64: cleanB64,
        mimeType: mimeCandidate,
        name: typeof rawName === 'string' && rawName.trim() ? rawName.trim() : undefined,
      });
    };

    if (Array.isArray(body.referenceImages)) {
      for (const item of body.referenceImages) {
        if (!item || typeof item !== 'object') continue;
        pushRef(item.base64 ?? item.data, item.mimeType ?? item.mime_type, item.name);
      }
    }
    pushRef(body.referenceImageBase64, body.referenceImageMimeType, body.referenceImageName);

    const requestedModel =
      typeof body.model === 'string' && body.model.trim() && body.model.trim() !== 'auto'
        ? body.model.trim().split(' ')[0]
        : 'gemini-nano-banana-3';

    if (!prompt) {
      res.status(400).json({ ok: false, technicalReason: 'Image prompt is required.', fixSteps: [] });
      return;
    }
    if (!ai) {
      res.json({
        ok: false,
        technicalReason:
          'Cloud Preview GEMINI_API_KEY is not configured, and local image generation engine (stable-diffusion.cpp) is unavailable inside the browser sandbox.',
        fixSteps: [
          '1. Set a paid GEMINI_API_KEY in Cloud Preview to generate/edit images via Gemini image models (gemini-nano-banana-3 / gemini-3.1-flash-lite-image).',
          '2. Or in the offline Windows app (D:\\SongwriterAI), place sd-cli.exe into D:\\SongwriterAI\\runtime\\sd\\ and a model into D:\\SongwriterAI\\models\\image\\.',
        ],
      });
      return;
    }

    const extractImageFromInteraction = (interaction: any): { imageBase64: string; mimeType: string } => {
      const img = interaction?.output_image;
      let imageBase64 = typeof img?.data === 'string' ? img.data : '';
      let mimeType = typeof img?.mime_type === 'string' ? img.mime_type : 'image/png';
      if (!imageBase64 && Array.isArray(interaction?.steps)) {
        for (const step of interaction.steps) {
          if (step?.type !== 'model_output' || !Array.isArray(step?.content)) continue;
          for (const block of step.content) {
            if (block?.type === 'image' && block?.data) {
              imageBase64 = block.data;
              mimeType = block.mime_type || 'image/png';
              break;
            }
          }
          if (imageBase64) break;
        }
      }
      return { imageBase64, mimeType };
    };

    const buildInputPayload = (): any => {
      if (collectedRefs.length === 0) return prompt;
      const items: any[] = [];
      for (const ref of collectedRefs) {
        items.push({ type: 'image', data: ref.base64, mime_type: ref.mimeType });
      }
      const refManifest =
        collectedRefs.length > 1
          ? `Reference images provided (${collectedRefs.length}): ${collectedRefs
              .map((r, i) => `Image ${i + 1}${r.name ? ` (${r.name})` : ''}`)
              .join(', ')}. Carefully examine and respect every detail from ALL uploaded reference images.\n\n`
          : `Reference image provided${collectedRefs[0].name ? ` (${collectedRefs[0].name})` : ''}. Carefully examine and respect its details.\n\n`;
      items.push({ type: 'text', text: `${refManifest}${prompt}` });
      return items;
    };

    const candidates = Array.from(
      new Set([requestedModel, 'gemini-nano-banana-3', 'gemini-3.1-flash-lite-image'])
    );
    const inputPayload = buildInputPayload();
    let lastErr: unknown = null;

    for (const candidateModel of candidates) {
      try {
        const requestPayload: Record<string, any> = {
          model: candidateModel,
          input: inputPayload,
          response_format: {
            type: 'image',
            aspect_ratio: aspectRatio,
            ...(candidateModel === 'gemini-nano-banana-3' || candidateModel === 'gemini-3-pro-image'
              ? { image_size: imageSize }
              : {}),
          },
          store: false,
        };
        if (candidateModel === 'gemini-nano-banana-3') {
          requestPayload.generation_config = { thinking_level: 'high' };
        }
        const interaction = await (ai as any).interactions.create(requestPayload);
        const { imageBase64, mimeType } = extractImageFromInteraction(interaction);
        if (!imageBase64) {
          lastErr = new Error(`Model "${candidateModel}" completed without returning image bytes.`);
          continue;
        }
        res.json({
          ok: true,
          imageBase64,
          mimeType,
          modelUsed: candidateModel,
          referenceCount: collectedRefs.length,
          imageSize,
        });
        return;
      } catch (err) {
        lastErr = err;
        const msg = err instanceof Error ? err.message : String(err);
        // Stop immediately on auth/billing/key errors so user gets the exact cause
        if (/api[_\s-]?key|billing|quota|permission|unauthorized|403|401|paid/i.test(msg)) {
          break;
        }
      }
    }

    res.json({
      ok: false,
      technicalReason: `Cloud image generation failed (${requestedModel}): ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`,
      fixSteps: [
        '1. Gemini image models (gemini-nano-banana-3 / gemini-3.1-flash-lite-image / gemini-3-pro-image) require a paid GEMINI_API_KEY with image quota enabled.',
        '2. Or use the offline Windows app with stable-diffusion.cpp in D:\\SongwriterAI\\runtime\\sd\\.',
      ],
    });
  });

  app.get('/api/voice/state', async (req, res) => {
    const sid = typeof req.query.sessionId === 'string' ? req.query.sessionId.trim() : '';
    const qs = sid ? `?sessionId=${encodeURIComponent(sid)}` : '';
    const proxied = await tryVoiceSidecar(`/api/voice/state${qs}`, 'GET');
    if (proxied) {
      res.status(proxied.status).json(proxied.payload);
      return;
    }
    res.json(voiceStore.getStatePayload(sid || null));
  });

  app.get('/api/voice/custom/:voiceId/reference.wav', async (req, res) => {
    const sid = typeof req.query.sessionId === 'string' ? req.query.sessionId.trim() : '';
    const qs = sid ? `?sessionId=${encodeURIComponent(sid)}` : '';
    const base = (process.env.LOCAL_VOICE_SERVER_URL || '').trim().replace(/\/+$/, '');
    if (base) {
      try {
        const up = await fetch(`${base}/api/voice/custom/${encodeURIComponent(req.params.voiceId)}/reference.wav${qs}`);
        if (up.ok) {
          const buf = Buffer.from(await up.arrayBuffer());
          res.setHeader('Content-Type', 'audio/wav');
          res.send(buf);
          return;
        }
      } catch {}
    }
    try {
      const profile = voiceStore.getCustomVoice(req.params.voiceId, sid || null);
      if (!profile || !profile.referenceWavPath || !fs.existsSync(profile.referenceWavPath)) {
        res.status(404).json({ error: 'Custom voice reference WAV not found.' });
        return;
      }
      res.setHeader('Content-Type', 'audio/wav');
      res.sendFile(path.resolve(profile.referenceWavPath));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/voice/settings', async (req, res) => {
    const proxied = await tryVoiceSidecar('/api/voice/settings', 'POST', req.body || {});
    if (proxied) {
      res.status(proxied.status).json(proxied.payload);
      return;
    }
    try {
      voiceStore.updateSettings(req.body || {});
      res.json(voiceStore.getStatePayload());
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/voice/custom', async (req, res) => {
    const proxied = await tryVoiceSidecar('/api/voice/custom', 'POST', req.body || {});
    if (proxied) {
      res.status(proxied.status).json(proxied.payload);
      return;
    }
    try {
      const body = req.body || {};
      let rawB64 = String(body.audioBase64 || body.wavBase64 || '').trim();
      if (rawB64.includes(',')) rawB64 = rawB64.split(',', 2)[1];
      if (!rawB64) {
        res.status(400).json({ ok: false, error: 'audioBase64 (or wavBase64) recording is required.' });
        return;
      }
      const wavBuffer = Buffer.from(rawB64, 'base64');
      const scope = body.scope === 'session' ? 'session' : 'global';
      const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
      const created = voiceStore.createCustomVoice({
        name: String(body.name || 'Custom Voice'),
        wavBuffer,
        permissionConfirmed: Boolean(body.permissionConfirmed),
        sourceType: String(body.sourceType || 'imported'),
        filename: typeof body.filename === 'string' ? body.filename : undefined,
        scope,
        sessionId: sessionId || null,
        speed: body.speed !== undefined ? Number(body.speed) : undefined,
        expressiveness: body.expressiveness !== undefined ? Number(body.expressiveness) : undefined,
        volume: body.volume !== undefined ? Number(body.volume) : undefined,
      });
      res.status(201).json({ ok: true, voice: created, state: voiceStore.getStatePayload(sessionId || null) });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.patch('/api/voice/custom/:voiceId', async (req, res) => {
    const proxied = await tryVoiceSidecar(`/api/voice/custom/${encodeURIComponent(req.params.voiceId)}`, 'PATCH', req.body || {});
    if (proxied) {
      res.status(proxied.status).json(proxied.payload);
      return;
    }
    try {
      const body = req.body || {};
      const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
      let wavBuffer: Buffer | undefined;
      const rawInput = body.audioBase64 || body.wavBase64;
      if (rawInput) {
        let rawB64 = String(rawInput).trim();
        if (rawB64.includes(',')) rawB64 = rawB64.split(',', 2)[1];
        wavBuffer = Buffer.from(rawB64, 'base64');
      }
      const updated = voiceStore.updateCustomVoice(req.params.voiceId, {
        name: typeof body.name === 'string' ? body.name : undefined,
        wavBuffer,
        permissionConfirmed: body.permissionConfirmed !== undefined ? Boolean(body.permissionConfirmed) : true,
        sourceType: typeof body.sourceType === 'string' ? body.sourceType : undefined,
        filename: typeof body.filename === 'string' ? body.filename : undefined,
        sessionId: sessionId || null,
        speed: body.speed !== undefined ? Number(body.speed) : undefined,
        expressiveness: body.expressiveness !== undefined ? Number(body.expressiveness) : undefined,
        volume: body.volume !== undefined ? Number(body.volume) : undefined,
      });
      res.json({ ok: true, voice: updated, state: voiceStore.getStatePayload(sessionId || null) });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.delete('/api/voice/custom/:voiceId', async (req, res) => {
    const sid = typeof req.query.sessionId === 'string' ? req.query.sessionId.trim() : '';
    const qs = sid ? `?sessionId=${encodeURIComponent(sid)}` : '';
    const proxied = await tryVoiceSidecar(`/api/voice/custom/${encodeURIComponent(req.params.voiceId)}${qs}`, 'DELETE');
    if (proxied) {
      res.status(proxied.status).json(proxied.payload);
      return;
    }
    try {
      const del = voiceStore.deleteCustomVoice(req.params.voiceId, sid || null);
      res.json({ ok: true, ...del, state: voiceStore.getStatePayload(sid || null) });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/voice/kokoro-verify', (_req, res) => {
    try {
      const verification = kokoroNodeEngine.verifyAll11VoiceAssets();
      res.json({ ok: true, ...verification });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/voice/synthesize', async (req, res) => {
    const proxied = await tryVoiceSidecar('/api/voice/synthesize', 'POST', req.body || {});
    if (proxied) {
      res.status(proxied.status).json(proxied.payload);
      return;
    }

    const body = req.body || {};
    const savedSettings = voiceStore.getSettings();
    const voiceId = String(body.voiceId || savedSettings.voiceId || 'af_heart').trim();
    const text = String(body.text || '').trim();
    const speed = Number(body.speed ?? savedSettings.speed ?? 1.25);
    const volume = Number(body.volume ?? savedSettings.volume ?? 1.0);
    const isPreview = Boolean(body.isPreview);
    const paralinguisticRate = isPreview
      ? 0
      : clampParalinguisticRate(body.paralinguisticRate ?? savedSettings.paralinguisticRate);
    const customParalinguisticCues = normalizeCustomParalinguisticCues(
      body.customParalinguisticCues ?? savedSettings.customParalinguisticCues
    );
    const disabledParalinguisticCues = Array.isArray(body.disabledParalinguisticCues)
      ? body.disabledParalinguisticCues.map((c: any) => String(c || '').trim()).filter(Boolean)
      : [];
    const deletedParalinguisticCues = Array.isArray(body.deletedParalinguisticCues)
      ? body.deletedParalinguisticCues.map((c: any) => String(c || '').trim()).filter(Boolean)
      : (savedSettings.deletedParalinguisticCues || []);
    const enginePreference = String(body.enginePreference || 'auto').trim();
    const bypassCache = Boolean(body.bypassCache);

    const isKokoroVoice = KOKORO_VOICES_CATALOG.some((v) => v.id === voiceId);
    if (!isKokoroVoice) {
      const state = voiceStore.getStatePayload();
      res.status(400).json({
        ok: false,
        sidecarUnavailable: true,
        voiceId,
        error: `Voice "${voiceId}" requires the local Windows Chatterbox-Turbo (350M) backend and cannot be synthesized in Cloud Preview. Real offline neural voice cloning runs in windows_app/. Select any of the 11 Kokoro-82M voices in Cloud Preview. The application has not substituted another speaker.`,
        modelStatus: state.modelStatus,
      });
      return;
    }

    try {
      const variant = enginePreference === 'kokoro_fp32' ? 'fp32' : 'q8';
      const result = await kokoroNodeEngine.synthesize({
        text,
        voiceId,
        speed,
        volume,
        variant,
        paralinguisticRate,
        customParalinguisticCues,
        disabledParalinguisticCues,
        deletedParalinguisticCues,
        bypassCache,
      });
      res.json({
        ok: true,
        mimeType: result.mimeType,
        audioBase64: result.wavBuffer.toString('base64'),
        metrics: result.metrics,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(500).json({
        ok: false,
        voiceId,
        error: `Voice ${voiceId} failed to synthesize: ${msg}. The application has not substituted another speaker.`,
      });
    }
  });

  app.post('/api/voice/stream-sentences', async (req, res) => {
    const proxied = await tryVoiceSidecar('/api/voice/stream-sentences', 'POST', req.body || {});
    if (proxied) {
      res.status(proxied.status).json(proxied.payload);
      return;
    }
    const text = String(req.body?.text || '');
    res.json({ ok: true, sentences: splitTextIntoSentencesNode(text) });
  });

  app.post('/api/voice/stop', async (_req, res) => {
    const proxied = await tryVoiceSidecar('/api/voice/stop', 'POST', {});
    if (proxied) {
      res.status(proxied.status).json(proxied.payload);
      return;
    }
    res.json(kokoroNodeEngine.cancelActive());
  });

  app.post('/api/voice/dictation-refine', async (req, res) => {
    const proxied = await tryVoiceSidecar('/api/voice/dictation-refine', 'POST', req.body || {});
    if (proxied) {
      res.status(proxied.status).json(proxied.payload);
      return;
    }
    const raw = String(req.body?.text || '');
    const enabled = req.body?.enabled !== false;
    res.json({
      ok: true,
      rawText: raw,
      refinedText: enabled ? refineDictatedTextNode(raw) : raw,
      enabled,
    });
  });

  app.get('/api/bundle-manifest', (_req, res) => {
    try {
      const files = collectBundleFiles(WINDOWS_APP_DIR).map((entry) => ({
        path: entry.relPath.replace(/^SongwriterAI\//, ''),
        bytes: entry.data.length,
      }));
      const totalBytes = files.reduce((acc, f) => acc + f.bytes, 0);
      res.json({ files, totalBytes });
    } catch (err) {
      res.status(500).json({ error: String(err) });
    }
  });

  app.get('/api/file', (req, res) => {
    const rel = String(req.query.path || '').replace(/^\/+/, '');
    if (!rel || rel.includes('..')) {
      res.status(400).json({ error: 'Invalid file path' });
      return;
    }
    const target = path.resolve(WINDOWS_APP_DIR, rel);
    if (!target.startsWith(WINDOWS_APP_DIR + path.sep) || !fs.existsSync(target) || !fs.statSync(target).isFile()) {
      res.status(404).json({ error: 'File not found' });
      return;
    }
    res.json({
      path: rel,
      content: fs.readFileSync(target, 'utf8'),
    });
  });

  app.get('/api/export-source-review', (_req, res) => {
    try {
      const text = buildSourceReviewText();
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="SongwriterAI-Source-Review.txt"');
      res.setHeader('Content-Length', String(Buffer.byteLength(text, 'utf8')));
      res.send(text);
    } catch (err) {
      res.status(500).json({ error: `Failed to export source review: ${String(err)}` });
    }
  });

  app.get('/api/download-bundle', (_req, res) => {
    try {
      const entries = collectBundleFiles(WINDOWS_APP_DIR);
      const zipBuf = buildZipBuffer(entries);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="SongwriterAI-Milestone1.zip"');
      res.setHeader('Content-Length', String(zipBuf.length));
      res.send(zipBuf);
    } catch (err) {
      res.status(500).json({ error: `Failed to package bundle: ${String(err)}` });
    }
  });

  // --- Pro Tools 2021 Companion Bridge (Cloud Preview simulated telemetry + sidecar proxy) ---
  app.get('/api/protools/icon', (_req, res) => {
    const wandSvgPath = path.resolve(process.cwd(), 'public', 'assets', 'magic_wand_icon.svg');
    if (fs.existsSync(wandSvgPath)) {
      res.setHeader('Content-Type', 'image/svg+xml');
      res.sendFile(wandSvgPath);
      return;
    }
    const hatPath = path.resolve(
      process.cwd(),
      'public',
      'assets',
      'aistudio',
      'magic-hat-1_ff414c2d.jpg'
    );
    if (fs.existsSync(hatPath)) {
      res.setHeader('Content-Type', 'image/jpeg');
      res.sendFile(hatPath);
      return;
    }
    const pngPath = path.resolve(
      process.cwd(),
      'public',
      'assets',
      'aistudio',
      'pro-tools-pro-laptop-music-professional-3cd7c6fe44c50872d17bdcfcca3b7002_af649d64.png'
    );
    if (fs.existsSync(pngPath)) {
      res.setHeader('Content-Type', 'image/png');
      res.sendFile(pngPath);
      return;
    }
    const svgPath = path.resolve(process.cwd(), 'public', 'assets', 'protools_icon.svg');
    if (fs.existsSync(svgPath)) {
      res.setHeader('Content-Type', 'image/svg+xml');
      res.sendFile(svgPath);
      return;
    }
    res.status(404).end();
  });

  app.get('/api/protools/status', async (req, res) => {
    const sid = typeof req.query.sessionId === 'string' ? req.query.sessionId.trim() : '';
    const qs = sid ? `?sessionId=${encodeURIComponent(sid)}` : '';
    const proxied = await tryVoiceSidecar(`/api/protools/status${qs}`, 'GET');
    if (proxied && proxied.status < 500) {
      res.status(proxied.status).json(proxied.payload);
      return;
    }
    res.json({
      platform: 'cloud_preview',
      proToolsInstalled: false,
      proToolsExePath: null,
      iconUrl: '/api/protools/icon',
      cloudPreviewNote:
        'Cloud Preview simulates Pro Tools 2021 status & DSP telemetry. Real Pro Tools 2021 launching, local ProTools.exe icon extraction, AAX scanning (C:\\Program Files\\Common Files\\Avid\\Audio\\Plug-Ins\\), and WASAPI / Apollo Twin USB loopback capture run inside windows_app/.',
      aaxPluginCount: 42,
      aaxPluginDir: 'C:\\Program Files\\Common Files\\Avid\\Audio\\Plug-Ins\\',
      aaxPlugins: [
        { name: 'FabFilter Pro-Q 3', category: 'EQ / Filter' },
        { name: 'EQ3 7-Band', category: 'EQ / Filter' },
        { name: 'UAD 1176LN Rev E', category: 'Dynamics' },
        { name: 'UAD LA-2A Silver', category: 'Dynamics' },
        { name: 'Valhalla VintageVerb', category: 'Reverb' },
        { name: 'Soundtoys EchoBoy', category: 'Delay' },
        { name: 'Auto-Tune Pro', category: 'Pitch / Tuning' },
        { name: 'FabFilter Pro-DS', category: 'De-Esser' },
        { name: 'FabFilter Pro-L 2', category: 'Dynamics' },
      ],
      sessionId: sid || null,
      linkedPtxPath: null,
      sessionInfo: null,
      vocalTranscripts: {},
      dsp: {
        running: false,
        source: 'simulated',
        sampleRate: 48000,
        latest: null,
      },
    });
  });

  app.post('/api/protools/launch', async (req, res) => {
    const proxied = await tryVoiceSidecar('/api/protools/launch', 'POST', req.body || {});
    if (proxied && proxied.status < 500) {
      res.status(proxied.status).json(proxied.payload);
      return;
    }
    res.json({
      ok: false,
      action: 'cloud_preview_simulated',
      message:
        'Simulated in Cloud Preview. Real Pro Tools 2021 launching and .ptx window focusing run locally in windows_app/.',
    });
  });

  app.post('/api/protools/scan-aax', async (_req, res) => {
    const proxied = await tryVoiceSidecar('/api/protools/scan-aax', 'POST', {});
    if (proxied && proxied.status < 500) {
      res.status(proxied.status).json(proxied.payload);
      return;
    }
    res.json({
      ok: true,
      simulated: true,
      count: 42,
      pluginDir: 'C:\\Program Files\\Common Files\\Avid\\Audio\\Plug-Ins\\',
    });
  });

  app.post('/api/protools/dsp/start', async (req, res) => {
    const proxied = await tryVoiceSidecar('/api/protools/dsp/start', 'POST', req.body || {});
    if (proxied && proxied.status < 500) {
      res.status(proxied.status).json(proxied.payload);
      return;
    }
    res.json({ ok: true, simulated: true, running: true, source: req.body?.source || 'wasapi_loopback' });
  });

  app.post('/api/protools/dsp/stop', async (_req, res) => {
    const proxied = await tryVoiceSidecar('/api/protools/dsp/stop', 'POST', {});
    if (proxied && proxied.status < 500) {
      res.status(proxied.status).json(proxied.payload);
      return;
    }
    res.json({ ok: true, simulated: true, running: false });
  });

  return app;
}

async function startServer() {
  const app = createApiApp();
  const PORT = 3000;

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`SongwriterAI companion server running on http://0.0.0.0:${PORT}`);
  });
}

export { startServer };

if (process.env.SONGWRITER_NO_AUTOSTART !== '1') {
  startServer();
}
