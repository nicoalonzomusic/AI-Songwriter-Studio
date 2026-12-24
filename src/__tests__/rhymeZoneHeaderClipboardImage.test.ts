import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {
  isDevEditorPreviewHost,
  shouldShowCloudPreviewStrip,
} from '../previewEnvUtils';
import {
  DEFAULT_AI_SESSION_MODEL_SETTINGS,
  detectAiTaskKindFromPrompt,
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
  const lyricsBar = fs.readFileSync(path.join(root, 'src/LyricsTopMenuBar.tsx'), 'utf8');
  const appSrc = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8');
  const aiWsSrc = fs.readFileSync(path.join(root, 'src/AiWorkspace.tsx'), 'utf8');
  const serverSrc = fs.readFileSync(path.join(root, 'server.ts'), 'utf8');
  const winIndex = fs.readFileSync(path.join(root, 'windows_app/app/static/index.html'), 'utf8');
  const winDash = fs.readFileSync(path.join(root, 'windows_app/app/static/session_dashboard.js'), 'utf8');
  const winAppJs = fs.readFileSync(path.join(root, 'windows_app/app/static/app.js'), 'utf8');
  const electronMain = fs.readFileSync(path.join(root, 'windows_app/electron/main.js'), 'utf8');
  const electronPreload = fs.readFileSync(path.join(root, 'windows_app/electron/preload.js'), 'utf8');

  // 1. Rename "Rhyme Helper" -> "Rhyme Zone" (exact "Rhyme Zone:" label)
  assert.ok(lyricsBar.includes('>Rhyme Zone:</span>'), 'LyricsTopMenuBar must show exact label "Rhyme Zone:"');
  assert.ok(lyricsBar.includes('Rhyme Zone (${rhymeHelperEnabled'), 'LyricsTopMenuBar Options menu must read "Rhyme Zone"');
  assert.ok(!lyricsBar.includes('>Rhyme Helper:</span>'), 'LyricsTopMenuBar must not show old "Rhyme Helper:" label');
  assert.ok(aiWsSrc.includes("label: 'Rhyme Zone & Fast Edits'"), 'AI Workspace slot label must read "Rhyme Zone & Fast Edits"');
  assert.ok(winIndex.includes('>Rhyme Zone:</span>'), 'Windows app strip must show exact label "Rhyme Zone:"');
  assert.ok(winDash.includes('Rhyme Zone`'), 'Windows app Options menu must read "Rhyme Zone"');
  console.log('✓ 1. Rhyme Zone rename verified across web and Windows app');

  // 2. Remove yellow/gold "Blank Session (Unsaved)" badge text
  assert.ok(!lyricsBar.includes("'Blank Session (Unsaved)'"), 'Yellow Blank Session (Unsaved) badge must be removed');
  assert.ok(lyricsBar.includes('{!isBlank && ('), 'Session path span must render only when session is saved (not blank)');
  console.log('✓ 2. Yellow Blank Session (Unsaved) text removal verified');

  // 3. Header Bar & Cloud Preview Strip Conditional Visibility
  assert.equal(
    isDevEditorPreviewHost({ hostname: 'ais-dev-abc.us-east1.run.app', userAgent: 'Chrome/130', isIframe: true }),
    true,
    'AI Studio dev preview host must show dev header bar'
  );
  assert.equal(
    isDevEditorPreviewHost({ hostname: 'localhost', referrer: 'https://aistudio.google.com/', isIframe: true }),
    true,
    'AI Studio referrer iframe must show dev header bar'
  );
  assert.equal(
    isDevEditorPreviewHost({ hostname: '127.0.0.1', referrer: 'https://antigravity.example/', isIframe: true }),
    true,
    'Antigravity preview frame must show dev header bar'
  );
  assert.equal(
    isDevEditorPreviewHost({ hostname: '127.0.0.1', userAgent: 'Mozilla/5.0 Electron/33.0.0', isIframe: false }),
    false,
    'Electron desktop app must hide dev header bar'
  );
  assert.equal(
    isDevEditorPreviewHost({ hostname: '127.0.0.1', isDesktopFlag: true, isIframe: false }),
    false,
    'Desktop flag must hide dev header bar'
  );
  assert.equal(
    isDevEditorPreviewHost({ hostname: '127.0.0.1', referrer: '', userAgent: 'Chrome/130', isIframe: false }),
    false,
    'Standalone local installed PC window must hide dev header bar'
  );

  // Cloud Preview strip ONLY on Setup & Downloads, Tests & Diagnostics, or Source Files
  assert.equal(shouldShowCloudPreviewStrip('preview', true), false);
  assert.equal(shouldShowCloudPreviewStrip('studio', true), false);
  assert.equal(shouldShowCloudPreviewStrip('ai', true), false);
  assert.equal(shouldShowCloudPreviewStrip('setup', true), true);
  assert.equal(shouldShowCloudPreviewStrip('tests', true), true);
  assert.equal(shouldShowCloudPreviewStrip('files', true), true);
  assert.equal(shouldShowCloudPreviewStrip('setup', false), false);

  assert.ok(appSrc.includes('{isPreviewHost && ('), 'Header bar must be gated on isPreviewHost');
  assert.ok(appSrc.includes('{shouldShowCloudPreviewStrip(activeTab, isPreviewHost) && ('), 'Cloud Preview strip must be gated on setup/tests/files tabs and preview host');
  console.log('✓ 3. Conditional header bar & Cloud Preview strip visibility verified');

  // 4. Universal Cross-App Right-Click Copy/Cut/Paste
  assert.ok(serverSrc.includes('clipboard-read=*, clipboard-write=*'), 'Server Permissions-Policy must permit clipboard read/write');
  assert.ok(appSrc.includes('writeUniversalClipboard') && appSrc.includes('readUniversalClipboard'), 'App.tsx must use universal cross-app clipboard helpers');
  assert.ok(appSrc.includes('globalContextMenu') && appSrc.includes('Clipboard context menu'), 'App.tsx must provide global right-click Cut/Copy/Paste/Select All menu');
  assert.ok(electronPreload.includes('__SONGWRITER_DESKTOP__') && electronPreload.includes('clipboard:readText'), 'Electron preload must expose desktop flag and clipboard IPC');
  assert.ok(electronMain.includes('ipcMain.handle("clipboard:readText"') && electronMain.includes('webContents.on("context-menu"'), 'Electron main must register native clipboard IPC and OS context menu');
  assert.ok(winAppJs.includes('window.songwriterDesktop.readClipboardText'), 'Windows app.js must read native OS clipboard bridge');
  console.log('✓ 4. Universal cross-app Copy/Cut/Paste wiring verified');

  // 5. Image Creation/Editing: gemini-nano-banana-3 + Unlimited Reference Images + Model-Agnostic
  assert.equal(resolveOptimalAiModelForTask('image', DEFAULT_AI_SESSION_MODEL_SETTINGS), 'gemini-nano-banana-3');
  assert.equal(detectAiTaskKindFromPrompt('combine these images into a dark album cover'), 'image');
  assert.equal(detectAiTaskKindFromPrompt('edit this photo to add neon rain'), 'image');

  const serverMod = await import('../../server');
  assert.equal(serverMod.resolveServerAiModelForTask('image', { mode: 'auto' }), 'gemini-nano-banana-3');

  // Test 5 distinct uploaded reference images + 1 duplicate passed to /api/ai/image
  const capturedCalls: any[] = [];
  const fakeAi: any = {
    interactions: {
      create: async (payload: any) => {
        capturedCalls.push(payload);
        return {
          output_image: {
            data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
            mime_type: 'image/png',
          },
        };
      },
    },
  };

  const appWithFake = serverMod.createApiApp({ getGeminiClientOverride: () => fakeAi });
  const srv = await startTestServer(appWithFake);
  try {
    const permPolicy = await fetch(`${srv.url}/api/status`).then((r) => r.headers.get('permissions-policy') || '');
    assert.ok(permPolicy.includes('clipboard-read=*') && permPolicy.includes('clipboard-write=*'), 'Live HTTP response must include clipboard Permissions-Policy');

    const refs = [
      { name: 'ref1.png', mimeType: 'image/png', base64: 'QUJDREVGRw==' },
      { name: 'ref2.jpg', mimeType: 'image/jpeg', base64: 'SElKS0xNTg==' },
      { name: 'ref3.webp', mimeType: 'image/webp', base64: 'T1BRUlNUVQ==' },
      { name: 'ref4.png', mimeType: 'image/png', base64: 'VldYWVowMQ==' },
      { name: 'ref5.png', mimeType: 'image/png', base64: 'MjM0NTY3ODk=' },
      { name: 'dup_of_ref1.png', mimeType: 'image/png', base64: 'QUJDREVGRw==' },
    ];
    const resp = await fetch(`${srv.url}/api/ai/image`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: 'Combine all 5 references into a cinematic album cover',
        aspectRatio: '16:9',
        imageSize: '4K',
        referenceImages: refs,
      }),
    });
    const data = await resp.json();
    assert.equal(data.ok, true);
    assert.equal(data.modelUsed, 'gemini-nano-banana-3');
    assert.equal(data.referenceCount, 5, 'Should pass all 5 unique uploaded reference images and deduplicate exact duplicate');
    assert.equal(data.imageSize, '4K');
    assert.equal(capturedCalls.length, 1);
    const call = capturedCalls[0];
    assert.equal(call.model, 'gemini-nano-banana-3');
    assert.equal(call.response_format.type, 'image');
    assert.equal(call.response_format.aspect_ratio, '16:9');
    assert.equal(call.response_format.image_size, '4K');
    assert.equal(call.generation_config?.thinking_level, 'high');
    assert.equal(call.response_modalities, undefined, 'Must not pass legacy response_modalities');
    assert.equal(call.max_output_tokens, undefined, 'Must not pass max_output_tokens for image generation');
    const imageBlocks = call.input.filter((item: any) => item.type === 'image');
    const textBlocks = call.input.filter((item: any) => item.type === 'text');
    assert.equal(imageBlocks.length, 5, 'All 5 unique reference images must be included in model input');
    assert.equal(textBlocks.length, 1);
    assert.ok(textBlocks[0].text.includes('ref5.png'), 'Prompt manifest must name all uploaded reference images');

    // Model-agnostic override
    const respOverride = await fetch(`${srv.url}/api/ai/image`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: 'Minimal vinyl sleeve',
        model: 'future-image-model-v9',
        referenceImageBase64: 'QUJDREVGRw==',
        referenceImageMimeType: 'image/png',
      }),
    });
    const dataOverride = await respOverride.json();
    assert.equal(dataOverride.ok, true);
    assert.equal(dataOverride.modelUsed, 'future-image-model-v9');
    assert.equal(dataOverride.referenceCount, 1);
  } finally {
    await srv.close();
  }

  // Offline missing-key contract preserved
  const appOffline = serverMod.createApiApp({ getGeminiClientOverride: () => null });
  const srvOff = await startTestServer(appOffline);
  try {
    const respOff = await fetch(`${srvOff.url}/api/ai/image`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'test cover' }),
    });
    const dataOff = await respOff.json();
    assert.equal(dataOff.ok, false);
    assert.ok(String(dataOff.technicalReason || '').includes('stable-diffusion.cpp'));
    assert.ok(Array.isArray(dataOff.fixSteps) && dataOff.fixSteps.length >= 2);
  } finally {
    await srvOff.close();
  }

  console.log('✓ 5. Multi-reference gemini-nano-banana-3 & model-agnostic image API verified');

  // 6. Image Reference instant display, fullscreen layering, and tooltip refinements
  const modalsSrc = fs.readFileSync(path.join(root, 'src/MainInstrumentalPlayerModals.tsx'), 'utf8');
  const setIdx = appSrc.indexOf('setImageRefs((prev) => [...prev, ...added].slice(0, MAX_IMAGE_REFERENCES));');
  const analyzeCallIdx = appSrc.indexOf('void analyzePreviewImageFileDetailed(imgItem.file)');
  assert.ok(setIdx !== -1 && analyzeCallIdx !== -1 && setIdx < analyzeCallIdx, 'handleImagePick must display uploaded images synchronously before background analysis');
  assert.ok(!appSrc.includes("containerType: 'size'"), 'Image Reference sidebar must not use containerType size that collapses height to 0 in scroll aside');
  assert.ok(appSrc.includes('className="group relative w-full aspect-square shrink-0"'), 'Image Reference thumbnail must preserve non-zero square geometry');
  assert.ok(appSrc.includes('className="fixed inset-0 z-[10015] bg-black/95 flex items-center justify-center p-6"'), 'Fullscreen Image Preview must cover LyricsTopMenuBar');
  assert.ok(appSrc.includes('aria-label="Exit Full Screen Artwork"\n                  title="Exit"'), 'Fullscreen Image Preview exit button tooltip must read Exit');
  assert.ok(!appSrc.includes('title="Exit Full Screen Artwork"'), 'Legacy Exit Full Screen Artwork tooltip must be removed');
  assert.ok(!appSrc.includes('Scroll to zoom, drag any direction to crop, arrow keys on hover, or click for full screen'), 'Image Reference thumbnail hover tooltip must be removed');
  assert.ok(!appSrc.includes('Remove Audio Reference'), 'Legacy Remove Audio Reference tooltip must be removed');
  assert.ok(!appSrc.includes('Clear BPM lock'), 'BPM clear x button tooltip must be removed');
  assert.ok(!appSrc.includes('Clear Key lock'), 'Key clear x button tooltip must be removed');
  assert.ok(!appSrc.includes('Settings — Voice & AI Models'), 'AI Settings button tooltip must read Settings — Voice & AI without Models');
  assert.ok(appSrc.includes('title="Add text"') && appSrc.includes('title="Remove"') && appSrc.includes('title="Click to edit description"'), 'Main Instrumental and Audio Reference cards must share Add text, Remove, and Click to edit description tooltips');
  assert.ok(modalsSrc.includes('z-[10018]'), 'AudioReferenceFullscreenModal must cover LyricsTopMenuBar');
  assert.ok(!modalsSrc.includes('Return to Start (0:00)') && modalsSrc.includes('title="Restart"'), 'Player restart buttons must read Restart');
  assert.ok(aiWsSrc.includes('title="Toggle sidebar"') && aiWsSrc.includes('title="Search"') && aiWsSrc.includes('title="New project"') && aiWsSrc.includes('title="Settings — Voice & AI"'), 'AI Workspace required tooltips must match');
  console.log('✓ 6. Image Reference instant display, fullscreen layering, and tooltip contracts verified');

  console.log('\nALL rhymeZoneHeaderClipboardImage CHECKS PASSED');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
