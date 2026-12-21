import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  readUniversalClipboard,
  recordTrackedClipboardText,
  getTrackedClipboardText,
} from '../previewEnvUtils';

async function run() {
  const root = process.cwd();
  const appSrc = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8');
  const aiWsSrc = fs.readFileSync(path.join(root, 'src/AiWorkspace.tsx'), 'utf8');
  const winAppJs = fs.readFileSync(path.join(root, 'windows_app/app/static/app.js'), 'utf8');
  const winAiJs = fs.readFileSync(path.join(root, 'windows_app/app/static/ai_workspace.js'), 'utf8');
  const winIndex = fs.readFileSync(path.join(root, 'windows_app/app/static/index.html'), 'utf8');
  const setupBat = fs.readFileSync(path.join(root, 'windows_app/SETUP.bat'), 'utf8');

  // 1. Upper-right AI Workspace button renamed "Studio Bot" -> "Bot"
  assert.ok(aiWsSrc.includes("<span>{activeBot ? activeBot.name : 'Bot'}</span>"), 'src/AiWorkspace.tsx upper-right button must read "Bot"');
  assert.ok(!aiWsSrc.includes("activeBot.name : 'Studio Bot'"), 'src/AiWorkspace.tsx upper-right button must not read "Studio Bot"');
  console.log('✓ 1. Upper-right AI Workspace button renamed "Studio Bot" -> "Bot"');

  // 2. Cross-app right-click Paste: OS clipboard ALWAYS wins over stale internal clipboard,
  //    and blocked iframe policy returns source: 'blocked' so Quick Paste Modal opens.
  recordTrackedClipboardText('STALE INTERNAL LYRICS');
  assert.equal(getTrackedClipboardText(), 'STALE INTERNAL LYRICS');

  const origNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const origWindow = (globalThis as any).window;
  try {
    // Case A: Electron/desktop OS clipboard succeeds -> returns exact OS text (NOT stale internal)
    (globalThis as any).window = {
      songwriterDesktop: {
        readClipboardText: async () => 'FRESH FROM NOTEPAD FREE',
      },
    };
    const resDesktop = await readUniversalClipboard();
    assert.equal(resDesktop.source, 'desktop');
    assert.equal(resDesktop.text, 'FRESH FROM NOTEPAD FREE');

    // Case B: Browser clipboard-read succeeds -> returns exact OS text (NOT stale internal)
    (globalThis as any).window = {};
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        clipboard: {
          readText: async () => 'FRESH FROM EXTERNAL PC APP',
        },
      },
    });
    const resBrowser = await readUniversalClipboard();
    assert.equal(resBrowser.source, 'browser');
    assert.equal(resBrowser.text, 'FRESH FROM EXTERNAL PC APP');

    // Case C: Iframe blocks clipboard.readText() -> returns source 'blocked' (App.tsx opens Quick Paste modal instead of silently pasting stale internal!)
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        clipboard: {
          readText: async () => {
            throw new DOMException('Permission denied', 'NotAllowedError');
          },
        },
      },
    });
    const resBlocked = await readUniversalClipboard('STALE INTERNAL LYRICS');
    assert.equal(resBlocked.source, 'blocked', 'Blocked iframe clipboard-read must signal blocked so Quick Paste modal handles true OS paste');

    // Case D: Browser clipboard works and returns empty string -> source 'none' (no stale fallback)
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        clipboard: {
          readText: async () => '',
        },
      },
    });
    const resEmpty = await readUniversalClipboard();
    assert.equal(resEmpty.source, 'none');
    assert.equal(resEmpty.text, '');
  } finally {
    (globalThis as any).window = origWindow;
    if (origNavigator) {
      Object.defineProperty(globalThis, 'navigator', origNavigator);
    }
  }

  assert.ok(appSrc.includes('quickPasteModal'), 'App.tsx must include Quick Paste modal fallback for blocked iframe/DeX WebViews');
  assert.ok(appSrc.includes('if (e.shiftKey) return;'), 'App.tsx must support Shift+Right-Click native browser context menu bypass');
  assert.ok(winAppJs.includes('!readFromBrowser'), 'windows_app app.js must only fall back to internalClipboard when OS/browser read failed');
  console.log('✓ 2. Cross-app right-click Paste OS-priority & Quick Paste modal verified');

  // 3. Cloud Preview 4K toggle, preset selector, Cancel button, and offline stable-diffusion.cpp note
  assert.ok(aiWsSrc.includes('imageQuality4k') && aiWsSrc.includes("4K {imageQuality4k ? 'ON' : 'OFF'}"), 'Cloud Preview AI Workspace must include 4K toggle');
  assert.ok(aiWsSrc.includes('imagePreset'), 'Cloud Preview AI Workspace must include resolution preset selector');
  assert.ok(aiWsSrc.includes('Cancel') && aiWsSrc.includes('imageAbortRef'), 'Cloud Preview AI Workspace must include Cancel button for image generation');
  assert.ok(aiWsSrc.includes('stable-diffusion.cpp'), 'Cloud Preview AI Workspace must explain offline stable-diffusion.cpp runs in windows_app');
  console.log('✓ 3. Cloud Preview 4K toggle, presets, Cancel button & offline banner verified');

  // 4. Windows app UI controls & SETUP.bat provisioning for offline FLUX.2 / FLUX.3 / RealESRGAN
  assert.ok(winIndex.includes('id="btnAi4kToggle"'), 'Windows app must have 4K toggle');
  assert.ok(winIndex.includes('id="aiImageModelSlot"'), 'Windows app must have FLUX.2/FLUX.3 model selector');
  assert.ok(winIndex.includes('id="aiImagePreset"'), 'Windows app must have resolution preset selector');
  assert.ok(winIndex.includes('id="btnAiImageCancel"'), 'Windows app must have Cancel button');
  assert.ok(winIndex.includes('id="btnAiUpscale4k"'), 'Windows app must have standalone Upscale to 4K button');
  assert.ok(winIndex.includes('id="aiLibPreviewStatus"'), 'Windows app must have inline #aiLibPreviewStatus feedback element');
  assert.ok(!winAiJs.includes('showStatusBanner'), 'Windows app ai_workspace.js must not call undefined showStatusBanner');
  assert.ok(winAiJs.includes('/api/ai/image/progress/'), 'Windows app ai_workspace.js must poll live image progress');
  assert.ok(winAiJs.includes('/api/ai/image/cancel/'), 'Windows app ai_workspace.js must call cancel endpoint');
  assert.ok(winAiJs.includes('/api/ai/image/upscale'), 'Windows app ai_workspace.js must call upscale endpoint');

  for (const needed of ['bin', 'flux2-klein-4b', 'flux3-image-klein', 'upscalers', 'stable-diffusion.cpp', 'RealESRGAN_x4plus']) {
    assert.ok(setupBat.includes(needed), `SETUP.bat must reference ${needed}`);
  }
  console.log('✓ 4. Windows app UI wiring & SETUP.bat offline model provisioning verified');
  console.log('\nALL botClipboardAndOfflineImage CHECKS PASSED');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
