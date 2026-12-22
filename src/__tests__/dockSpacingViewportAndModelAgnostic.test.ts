import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {
  DEFAULT_AI_SESSION_MODEL_SETTINGS,
  resolveOptimalAiModelForTask,
} from '../aiWorkspaceTypes';

process.env.SONGWRITER_NO_AUTOSTART = '1';

async function startTestServer(app: any): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise<void>((res) => server.close(() => res())),
      });
    });
  });
}

async function run() {
  const root = process.cwd();
  const appTsx = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8');
  const winCss = fs.readFileSync(path.join(root, 'windows_app/app/static/styles.css'), 'utf8');

  // 1. Symmetric Co-Writer dock vertical spacing (React + Windows)
  assert.ok(
    appTsx.includes('relative bg-[#19191d] border border-zinc-800 rounded-2xl px-3.5 pt-2 pb-2.5 cursor-ew-resize'),
    'React dockCardRef must use symmetric outer top/bottom spacing (pt-2 + 2px chips wrapper = 10px, pb-2.5 = 10px)'
  );
  assert.ok(
    appTsx.includes('<div ref={dockButtonsAreaRef} className="flex items-center gap-2 pb-0 pr-4 mb-1.5">'),
    'React dockButtonsAreaRef must remove excess pb-1.5 and use mb-1.5 (6px + 2px = 8px to scrollbar box)'
  );
  assert.ok(
    appTsx.includes('relative w-full h-3.5 mb-2 flex items-center select-none touch-none'),
    'React dockScrollTrackRef must keep mb-2 (8px to text bar, symmetric with 8px from buttons row)'
  );

  assert.ok(
    winCss.includes('.cowriter-dock {\n  position: relative;\n  background: var(--dock);\n  border: 1px solid var(--border);\n  border-radius: 16px;\n  padding: 8px 14px 10px 14px;'),
    'Windows .cowriter-dock must apply symmetric 8px top padding (+2px chips wrapper = 10px) matching 10px bottom padding'
  );
  assert.ok(
    winCss.includes('.dock-top-strip {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  padding-bottom: 0;'),
    'Windows .dock-top-strip must remove excess bottom padding'
  );
  assert.ok(
    winCss.includes('.dock-scroll-track {\n  position: relative;\n  width: 100%;\n  height: 12px;\n  margin-top: -2px;'),
    'Windows .dock-scroll-track must align symmetric 12.5px gap above and below track line'
  );
  console.log('✓ 1. Symmetric Co-Writer dock top & above-scrollbar spacing verified across React & Windows CSS');

  // 2. Viewport lock across laptop/desktop/AI-Studio viewports (prevents default vertical scroll cutout)
  assert.ok(
    appTsx.includes('if (iw >= 768 && ih >= 480) return true;'),
    'computePreviewViewportLocked must lock viewport cleanly across laptop/desktop/AI-Studio panes so nothing cuts off by default'
  );
  assert.ok(
    appTsx.includes('className="bg-[#141417] border-r border-zinc-800 px-2.5 pt-2 pb-2 flex flex-col gap-1.5 min-h-0 overflow-y-auto"'),
    'Left Song Setup sidebar must scroll internally without expanding document height past 100dvh'
  );
  console.log('✓ 2. Default viewport fit lock verified without cutting off Lyrics header, dock, or Main Instrumental bar');

  // 3. Full model-agnostic routing & live HTTP contract across all AI endpoints
  const seenModels: Array<{ endpoint: string; model: string; thinking?: unknown }> = [];
  const serverMod = await import('../../server');
  const fakeAi: any = {
    interactions: {
      create: async (payload: any) => {
        const model = String(payload?.model || '');
        const textInput = Array.isArray(payload?.input)
          ? payload.input.map((p: any) => (p?.type === 'text' ? p.text : `[${p?.type}]`)).join('\n')
          : String(payload?.input || '');
        seenModels.push({
          endpoint: textInput.includes('Transcribe') ? 'stt' : textInput.includes('suggestions') ? 'rhyme' : 'chat_or_lyrics',
          model,
          thinking: payload?.generation_config?.thinking_level,
        });
        if (textInput.includes('Transcribe')) {
          return {
            output_text: JSON.stringify({
              segments: [{ start: 0.0, end: 2.1, text: 'Midnight neon echoes in the hall' }],
            }),
          };
        }
        if (textInput.includes('rhymeType') || textInput.includes('suggestions')) {
          return {
            output_text: JSON.stringify({
              targetText: 'neon light',
              targetSyllables: 3,
              suggestions: [
                { text: 'city night', syllables: 3, rhymeType: 'perfect', whyItFits: 'Nocturnal match' },
              ],
            }),
          };
        }
        if (model.includes('image') || model.includes('banana')) {
          return {
            output_image: {
              data: Buffer.from('fake-png-bytes').toString('base64'),
              mime_type: 'image/png',
            },
          };
        }
        return { output_text: 'Future model verse complete.' };
      },
    },
  };

  assert.equal(
    resolveOptimalAiModelForTask('chat', { ...DEFAULT_AI_SESSION_MODEL_SETTINGS, llm: 'gemini-5-ultra-next' }),
    'gemini-5-ultra-next'
  );
  assert.equal(
    resolveOptimalAiModelForTask('lyrics', { ...DEFAULT_AI_SESSION_MODEL_SETTINGS, lyrics: 'local-gguf-70b-pro' }),
    'local-gguf-70b-pro'
  );
  assert.equal(
    resolveOptimalAiModelForTask('image', { ...DEFAULT_AI_SESSION_MODEL_SETTINGS, image: 'gemini-nano-banana-4-ultra' }),
    'gemini-nano-banana-4-ultra'
  );

  const app = serverMod.createApiApp({
    getGeminiClientOverride: () => fakeAi,
  });
  const srv = await startTestServer(app);
  try {
    // 3a. Chat with future custom model
    const chatRes = await fetch(`${srv.url}/api/ai/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: 'Write a 2-line chorus hook',
        modelSettings: { ...DEFAULT_AI_SESSION_MODEL_SETTINGS, lyrics: 'gemini-5-pro-future' },
        taskHint: 'lyrics',
      }),
    });
    const chatJson = await chatRes.json();
    assert.equal(chatRes.status, 200);
    assert.equal(chatJson.ok, true);
    assert.equal(chatJson.modelUsed, 'gemini-5-pro-future');

    // 3b. Voice call with gemini-helium high thinking
    const voiceRes = await fetch(`${srv.url}/api/ai/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: 'How does this chorus feel?',
        model: 'gemini-helium',
        voiceCallMode: true,
      }),
    });
    const voiceJson = await voiceRes.json();
    assert.equal(voiceRes.status, 200);
    assert.equal(voiceJson.modelUsed, 'gemini-helium');
    assert.ok(
      seenModels.some((m) => m.model === 'gemini-helium' && m.thinking === 'high'),
      'gemini-helium must run with high thinking level'
    );

    // 3c. STT with future custom STT model override
    const sttRes = await fetch(`${srv.url}/api/ai/stt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        audioBase64: Buffer.from('RIFF....WAVEfmt ').toString('base64'),
        mimeType: 'audio/wav',
        modelSettings: { ...DEFAULT_AI_SESSION_MODEL_SETTINGS, stt: 'gemini-next-audio-pro' },
      }),
    });
    const sttJson = await sttRes.json();
    assert.equal(sttRes.status, 200);
    assert.equal(sttJson.ok, true);
    assert.equal(sttJson.model, 'gemini-next-audio-pro');
    assert.ok(sttJson.text.includes('Midnight neon echoes'));

    // 3d. Image generation with future custom image model override
    const imgRes = await fetch(`${srv.url}/api/ai/image`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: 'Minimalist vinyl album cover',
        model: 'gemini-nano-banana-4-ultra',
      }),
    });
    const imgJson = await imgRes.json();
    assert.equal(imgRes.status, 200);
    assert.equal(imgJson.ok, true);
    assert.equal(imgJson.modelUsed, 'gemini-nano-banana-4-ultra');
  } finally {
    await srv.close();
  }
  console.log('✓ 3. Model-agnostic routing verified across chat, voice (Helium High), STT, and image generation');

  console.log('\nALL dockSpacingViewportAndModelAgnostic CHECKS PASSED');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
