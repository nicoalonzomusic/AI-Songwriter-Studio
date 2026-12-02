import 'dotenv/config';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import zlib from 'zlib';

const WINDOWS_APP_DIR = path.resolve(process.cwd(), 'windows_app');
const GEMINI_MODEL = (process.env.SONGWRITER_GEMINI_MODEL || process.env.GEMINI_MODEL || 'gemini-4-hydrogen').trim();
const GEMINI_FALLBACK_MODEL = (process.env.SONGWRITER_FALLBACK_MODEL || 'gemini-3.1-flash-lite').trim();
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

function extractResponseTextSafe(resp: any): string {
  const direct = typeof resp?.text === 'string' ? resp.text.trim() : '';
  if (direct) return direct;
  const parts = resp?.candidates?.[0]?.content?.parts;
  if (Array.isArray(parts)) {
    const joined = parts
      .map((p: any) => (typeof p?.text === 'string' ? p.text : ''))
      .join('')
      .trim();
    if (joined) return joined;
  }
  return '';
}

async function generateContentWithRetryAndFallback(
  ai: GoogleGenAI,
  params: Omit<Parameters<GoogleGenAI['models']['generateContent']>[0], 'model'> & { model?: string }
): Promise<GenerateResultWithModel> {
  const preferFallback = Date.now() < hydrogenQuotaExhaustedUntil;
  const modelsToTry = Array.from(
    new Set(
      (preferFallback ? [GEMINI_FALLBACK_MODEL, GEMINI_MODEL] : [GEMINI_MODEL, GEMINI_FALLBACK_MODEL]).filter(Boolean)
    )
  );

  let lastErr: unknown;
  for (let mIdx = 0; mIdx < modelsToTry.length; mIdx++) {
    const currentModel = modelsToTry[mIdx];
    const isPrimary = currentModel === GEMINI_MODEL;
    const maxAttempts = isPrimary ? 1 : 2;
    let stripThinkingConfig = false;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const modelParams = { ...params, model: currentModel };
        if (stripThinkingConfig && modelParams.config?.thinkingConfig) {
          const { thinkingConfig: _drop, ...restCfg } = modelParams.config as Record<string, any>;
          modelParams.config = restCfg;
        } else if (currentModel === GEMINI_FALLBACK_MODEL && modelParams.config?.thinkingConfig) {
          modelParams.config = {
            ...modelParams.config,
            thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
          };
        }
        const resp = await ai.models.generateContent(modelParams);
        if (!extractResponseTextSafe(resp)) {
          throw new Error(`Empty response from ${currentModel}`);
        }
        return { response: resp, modelUsed: currentModel };
      } catch (err: any) {
        lastErr = err;
        const msg = err instanceof Error ? err.message : String(err);
        // If a future or custom-configured model does not support thinkingConfig, retry cleanly without it
        if (/thinking/i.test(msg) && !stripThinkingConfig && params.config?.thinkingConfig) {
          stripThinkingConfig = true;
          try {
            const { thinkingConfig: _drop, ...restCfg } = (params.config || {}) as Record<string, any>;
            const respNoThink = await ai.models.generateContent({ ...params, model: currentModel, config: restCfg });
            if (extractResponseTextSafe(respNoThink)) {
              return { response: respNoThink, modelUsed: currentModel };
            }
          } catch (retryErr) {
            lastErr = retryErr;
          }
        }
        const isQuota = /\b(429|RESOURCE_EXHAUSTED|quota exceeded|limit exceeded)\b/i.test(msg);
        if (isQuota && isPrimary) {
          hydrogenQuotaExhaustedUntil = Date.now() + 10 * 60 * 1000;
          break;
        }
        if (isPrimary && mIdx + 1 < modelsToTry.length) {
          break;
        }
        if (attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 600));
        }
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

async function startServer() {
  const app = express();
  const PORT = 3000;
  app.use(express.json({ limit: '50mb' }));
  app.use((_req, res, next) => {
    res.setHeader('Permissions-Policy', 'microphone=*, display-capture=*, autoplay=*');
    next();
  });

  app.get('/api/status', (_req, res) => {
    const geminiConfigured = Boolean(getGeminiClient());
    res.json({
      cloudPreview: true,
      windowsBackendReachable: false,
      geminiConfigured,
      targetRoot: 'D:\\SongwriterAI',
      message: geminiConfigured
        ? 'Studio Preview connected to Gemini vision and lyric synthesis. Export bundle for offline Windows Qwen3-4B.'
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

  app.post('/api/preview/analyze-image', async (req, res) => {
    const ai = getGeminiClient();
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

      const { response, modelUsed } = await generateContentWithRetryAndFallback(ai, {
        contents: { parts },
        config: {
          systemInstruction:
            'You are a precise visual analyst for songwriters. Describe strictly what is actually visible in the image clearly and concisely without guessing unseen details, pixel dimensions, or filenames.',
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        },
      });

      const description = (response?.text || '').trim().replace(/\s+/g, ' ').slice(0, 260);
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
    const ai = getGeminiClient();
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

      const { response, modelUsed } = await generateContentWithRetryAndFallback(ai, {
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

      const rawText = (response?.text || '').trim();
      if (!rawText) {
        res.status(502).json({ error: 'Gemini returned an empty audio analysis.' });
        return;
      }
      let parsed: Record<string, any> = {};
      try {
        const cleaned = rawText.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
        parsed = JSON.parse(cleaned);
      } catch {
        parsed = { vibeSummary: rawText.slice(0, 220), estimatedKey: '', detectedLyrics: '' };
      }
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
    const ai = getGeminiClient();
    const body = req.body || {};
    const enteredBpmRaw = Number(body.enteredBpm);
    const localBpmRaw = Number(body.localBpm);
    const localGridOriginRaw = Number(body.localGridOriginSec);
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

      const { response, modelUsed } = await generateContentWithRetryAndFallback(ai, {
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

      const rawText = (response?.text || '').trim();
      let parsed: Record<string, any> = {};
      try {
        parsed = JSON.parse(rawText.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim());
      } catch {
        parsed = {};
      }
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
    const ai = getGeminiClient();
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
      const { response, modelUsed } = await generateContentWithRetryAndFallback(ai, {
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
      const rawText = (response?.text || '').trim();
      let parsed: Record<string, any> = {};
      try {
        parsed = JSON.parse(rawText.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim());
      } catch {
        parsed = {};
      }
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
    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: 'Gemini API key is not configured in server environment.',
      });
      return;
    }

    const started = Date.now();
    try {
      const body = req.body || {};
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

      const bpmNumVal = Number(effBpm);
      const tempoFeelNote =
        Number.isFinite(bpmNumVal) && bpmNumVal > 0
          ? bpmNumVal < 84
            ? `Slow, spacious pocket (${bpmNumVal} BPM) — favor unhurried phrasing, sustained vowel space, and room to breathe between bars.`
            : bpmNumVal <= 116
            ? `Mid-tempo locked groove (${bpmNumVal} BPM) — favor balanced conversational phrasing, clear downbeat stresses, and steady 4/4 pocket.`
            : `Upbeat/driving or half-time adaptable pulse (${bpmNumVal} BPM) — favor crisp rhythmic punch, tight syncopated syllables, and momentum.`
          : '';
      const bpmKeyMandate =
        effBpm !== 'Not set' || effKey !== 'Not set'
          ? `\nTEMPO & HARMONIC KEY MANDATE (APPLY ACROSS EVERY LINE, BUTTON & LYRICIST):` +
            (effBpm !== 'Not set' ? `\n- BPM (${effBpm}): ${tempoFeelNote || `Shape syllable density, bar cadence, and rhythmic flow specifically for ${effBpm} BPM.`}` : '') +
            (effKey !== 'Not set' ? `\n- Musical Key (${effKey}): Shape tonal mood, harmonic tension/lift, emotional register, and vocal imagery to suit ${effKey}.` : '')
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

      const lyricistBlock = lyricists.length
        ? lyricists
            .map((l, idx) => {
              const refs = Array.isArray(l.referenceLyrics) ? l.referenceLyrics : [];
              const refStr = refs
                .slice(0, 6)
                .map((r: Record<string, any>) => `[${r.title || 'Ref'}]\n${String(r.text || '').slice(0, 500)}`)
                .join('\n\n');
              return [
                `--- Active Lyricist ${idx + 1} of ${lyricists.length}: ${l.name || 'Lyricist'} ---`,
                l.personality ? `MANDATORY PERSONALITY & RULES: ${l.personality}` : '',
                l.voiceProfile ? `Voice Profile: ${l.voiceProfile}` : '',
                refStr ? `Style & Song Influence References:\n${refStr}` : '',
              ]
                .filter(Boolean)
                .join('\n');
            })
            .join('\n\n')
        : '(none globally applied)';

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
              const vibeLine = hasBlankVibe
                ? `   Acoustic Vibe / Description: (Blank — user deleted description text; ignore text description and listen to / use Audio Reference #${idx}'s actual audio file${attachedAudioTag ? ' attached directly' : ''} with 100% accuracy${extraNote})`
                : `   Acoustic Vibe${r.userLockedVibe ? ' (USER-LOCKED AUTHORITATIVE)' : ''}: ${rVibe}${extraNote}`;
              return [
                `Audio Reference #${idx} — File: "${rName}"${attachedAudioTag}`,
                vibeLine,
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

      // Format chronological Markers Timeline & active section scoping
      const fmtClock = (sec: number) => {
        const s = Math.max(0, Math.floor(sec));
        return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
      };
      let markersBlock = '';
      if (instMarkers.length === 1) {
        const m0 = instMarkers[0];
        markersBlock =
          `MAIN INSTRUMENTAL SECTION MARKERS (1 MARKER PRESENT — APPLIES ACROSS THE ENTIRE INSTRUMENTAL 0:00 TO END):\n` +
          `- Marker #1 @ ${fmtClock(Number(m0.timeSec))}` +
          (m0.title ? ` | Title: "${String(m0.title).trim()}"` : ' | (Untitled)') +
          (m0.promptText
            ? `\n  MANDATORY INSTRUCTIONS FOR ENTIRE INSTRUMENTAL:\n  <<<\n${String(m0.promptText).trim()}\n  >>>`
            : ' | (No extra instructions entered)');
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
          const rangeLabel = nextS !== null ? `${fmtClock(startS)} -> ${fmtClock(nextS)}` : `${fmtClock(startS)} -> end`;
          const isPlayheadHere = i === activeMarkerIdx;
          return (
            `- Marker #${i + 1} [${rangeLabel}]${isPlayheadHere ? ' [CURRENT PLAYHEAD POSITION]' : ''}` +
            (m.title ? ` | Title: "${String(m.title).trim()}"` : ' | (Untitled)') +
            (m.promptText
              ? `\n  SECTION INSTRUCTIONS (STRICTLY APPLIES ONLY TO THIS TIMESTAMP RANGE ${rangeLabel}):\n  <<<\n${String(m.promptText).trim()}\n  >>>`
              : '')
          );
        });
        markersBlock =
          `MAIN INSTRUMENTAL SECTION MARKERS (${instMarkers.length} MARKERS — EACH MARKER STRICTLY GOVERNS ITS OWN TIMESTAMP RANGE UP TO THE NEXT MARKER):\n` +
          `Current Playhead Position: ${fmtClock(instCurrentTimeSec)}. Apply every section marker faithfully in its exact musical section (e.g. Verse 1, Hook/Chorus, Verse 2) without leaking a marker's instructions outside its section:\n` +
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
      if (mode === 'next_line') {
        taskPrompt =
          `ACTION: Generate Next Line — Write ONLY ONE single next lyric line directly following the cursor.${rhymeHint} Fit ${effBpm} BPM and ${effKey} Key.\n` +
          (lyricsText.trim()
            ? 'Return JSON { applyMode: "append", lyrics } with ONLY that single line — no quotes, no section tags, no commentary.'
            : 'The lyrics sheet is currently empty: write a strong opening lyric line for the song. Return JSON { applyMode: "replace_all", lyrics }.');
      } else if (mode === 'continue') {
        taskPrompt =
          `ACTION: Continue — Continue the lyrics directly following the cursor / last line written with 1 to 2 cohesive rhyming lines.${rhymeHint}\n` +
          (lyricsText.trim()
            ? 'Return JSON { applyMode: "append", lyrics } with ONLY the newly generated continuation lines (do NOT repeat existing lyrics).'
            : 'The lyrics sheet is currently empty: write a fresh, catchy opening rhyming verse (2 to 4 lines) for the song. Return JSON { applyMode: "replace_all", lyrics }.');
      } else if (mode === 'rewrite' || mode === 'revise') {
        taskPrompt = selectedText.trim()
          ? `ACTION: Rewrite Selection — Rewrite ONLY the SELECTED TEXT keeping ${effBpm} BPM and ${effKey} Key fit and keeping locked lines intact.\nReturn JSON { applyMode: "replace_selection", lyrics } with ONLY the clean rewritten replacement text.`
          : lyricsText.trim()
          ? `ACTION: Rewrite Selection — No text is highlighted, so rewrite and polish the current song lyrics draft cleanly while keeping locked lines intact.\nReturn JSON { applyMode: "replace_all", lyrics } with the complete polished lyrics.`
          : `ACTION: Rewrite Selection — The lyrics sheet is currently empty: write a fresh, creative 4-line rhyming verse for the song.\nReturn JSON { applyMode: "replace_all", lyrics } with the new lyrics.`;
      } else if (mode === 'rhymes') {
        taskPrompt =
          `ACTION: Suggest Rhymes — Write crisp, singable rhyming lines or rhyme pairs fitting${anchorWord ? ` "${anchorWord}"` : ' the lyrics'}, paced for ${effBpm} BPM in ${effKey}.\n` +
          (lyricsText.trim()
            ? 'Return JSON { applyMode: "append", lyrics } so they place cleanly directly under the last line written in the lyrics sheet (no commentary).'
            : 'The lyrics sheet is currently empty: write a catchy rhyming verse (2 to 4 lines) for the song. Return JSON { applyMode: "replace_all", lyrics }.');
      } else if (mode === 'hook') {
        taskPrompt =
          `ACTION: Write Hook — Write a memorable, rhyming [Hook] or [Chorus] section (2-4 lines) fitting ${effBpm} BPM and ${effKey} Key.\n` +
          'Return JSON { applyMode: "append", lyrics } (or "replace_all" if lyrics sheet is completely empty) with ONLY the new hook lines.';
      } else if (mode === 'shorten') {
        taskPrompt = selectedText.trim()
          ? `ACTION: Shorten — Write a tighter, shorter rhyming version of the SELECTED TEXT preserving core imagery and locked lines.\nReturn JSON { applyMode: "replace_selection", lyrics }.`
          : lyricsText.trim()
          ? `ACTION: Shorten — Write a tighter, shorter version of the current song draft preserving rhymes, core imagery, and locked lines.\nReturn JSON { applyMode: "replace_all", lyrics }.`
          : `ACTION: Shorten — The lyrics sheet is currently empty: write a concise, punchy 2-line opening verse for the song.\nReturn JSON { applyMode: "replace_all", lyrics }.`;
      } else if (mode === 'emotion') {
        taskPrompt =
          `ACTION: Adjust Emotion — Adjust the emotional intensity toward '${emotionalIntensity}' (${brief.emotionalDirection || 'deeper vivid emotion'}) on SELECTED TEXT (or current lyrics if none selected; or write new emotional lines if sheet is empty).\n` +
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
        `Instrumental: ${instName}`,
        instFnTitle ? `Parsed Instrumental Title: "${instFnTitle}"` : '',
        instFnProducer
          ? `Main Producer (from filename): "${instFnProducer}"${instFnCollabs.length ? ` (Collaborators: ${instFnCollabs.join(', ')})` : ''}`
          : '',
        instVibe ? `Acoustic Vibe${instLockedVibe ? ' (USER-LOCKED AUTHORITATIVE)' : ''}: ${instVibe}` : '',
        `Effective BPM: ${effBpm}${manualBpm ? ' (Locked)' : detectedBpm ? ' (Auto-detected)' : ''} | Effective Key: ${effKey}${manualKey ? ' (Locked)' : detectedKey ? ' (Auto-detected)' : ''}`,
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
        `INSTRUMENTAL CONTEXT:\n${instSummaryLine}`,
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

      const { response, modelUsed } = await generateContentWithRetryAndFallback(ai, {
        contents: {
          parts: [...imageParts, ...audioParts, { text: userPrompt }],
        },
        config: {
          systemInstruction:
            'You are a collaborative songwriting assistant with full awareness of everything in the current session at all times: Song Title & Brief, Main Instrumental (parsed filename Title/BPM/Key/Producer, acoustic audio/vibe, auto-detected vocals/lyrics, and Paper-with-Pencil notes), Effective BPM & Musical Key (always lock syllable cadence, rhythmic pocket, tempo feel, and harmonic mood to the active BPM and Key across EVERY default/custom button, prompt, and active Lyricist), Section Markers (if 1 marker exists, apply across the whole song; if multiple markers exist, strictly scope each marker to its timestamp span up to the next marker and follow unrestricted marker directions including named Lyricists, numbered Images #1-#24, or numbered Audio References #1-#12), ALL Audio References (#1-#12, auto-detected lyrics, and Paper-with-Pencil text where you automatically distinguish actual song lyrics vs AI vibe/prompt directions), Album Artwork (use ONLY the currently displayed 1:1 artwork by default whenever images are uploaded unless explicit image numbers or all images are requested), ALL Active Lyricists & Library Lyricists (when requested), Displayed Lyrics Sheets (1 to 3), Locked Lines, and Selected Text. Output clean lyrics directly with zero meta-commentary.',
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
                    ...(visibleSheets.length > 1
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
      });

      const rawOutput = (response?.text || '').trim();
      if (!rawOutput) {
        res.status(502).json({ error: 'Gemini returned empty lyric suggestions.' });
        return;
      }

      if (isDirectMode) {
        let applyMode: 'append' | 'replace_all' | 'replace_selection' =
          (mode === 'rewrite' || mode === 'revise' || mode === 'shorten' || mode === 'emotion') && selectedText.trim()
            ? 'replace_selection'
            : (mode === 'rewrite' || mode === 'revise' || mode === 'shorten') && lyricsText.trim()
            ? 'replace_all'
            : lyricsText.trim()
            ? 'append'
            : 'replace_all';
        let cleanLyrics = rawOutput;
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
        try {
          let toParse = rawOutput.trim();
          if (toParse.startsWith('```')) {
            toParse = toParse.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
          }
          const parsed = JSON.parse(toParse);
          if (parsed && typeof parsed === 'object') {
            if (typeof parsed.lyrics === 'string' && parsed.lyrics.trim()) {
              cleanLyrics = parsed.lyrics.trim();
            }
            const candidateMode = String(parsed.applyMode || '').toLowerCase();
            if (!lyricsText.trim()) {
              applyMode = 'replace_all';
            } else if (candidateMode === 'replace_all') {
              const firstExistingContent = lyricsText
                .split(/\r?\n/)
                .map((ln) => ln.trim())
                .find((ln) => ln && !/^\[[^\]]+\]$/.test(ln));
              const droppedExisting = Boolean(
                firstExistingContent && !cleanLyrics.toLowerCase().includes(firstExistingContent.toLowerCase())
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
                const sid = String(u.sheetId || '').trim();
                const targetSheet = visibleMap.get(sid);
                const uLyrics = typeof u.lyrics === 'string' ? u.lyrics.trim() : '';
                if (!targetSheet || !uLyrics) continue;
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
          }
        } catch {
          cleanLyrics = rawOutput.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
        }

        // Clean any outermost wrapping quotes if present
        if (cleanLyrics.startsWith('"') && cleanLyrics.endsWith('"') && cleanLyrics.length > 2) {
          cleanLyrics = cleanLyrics.slice(1, -1).trim();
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

startServer();
