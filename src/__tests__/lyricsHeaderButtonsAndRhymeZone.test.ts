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
  const menuBarTsx = fs.readFileSync(path.join(root, 'src/LyricsTopMenuBar.tsx'), 'utf8');
  const appTsx = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8');
  const indexCss = fs.readFileSync(path.join(root, 'src/index.css'), 'utf8');
  const aiWsTsx = fs.readFileSync(path.join(root, 'src/AiWorkspace.tsx'), 'utf8');
  const winHtml = fs.readFileSync(path.join(root, 'windows_app/app/static/index.html'), 'utf8');
  const winCss = fs.readFileSync(path.join(root, 'windows_app/app/static/styles.css'), 'utf8');
  const winDash = fs.readFileSync(path.join(root, 'windows_app/app/static/session_dashboard.js'), 'utf8');
  const winAppJs = fs.readFileSync(path.join(root, 'windows_app/app/static/app.js'), 'utf8');

  // 1. Upper header area (File, Edit, Options, Setup, Help): left-aligned, taller downward, dark #0e0e10 bg, thin border lines kept
  assert.ok(menuBarTsx.includes('h-10 pt-1.5 pb-2 px-3 flex items-center justify-start border-b border-t'), 'Menu bar must be left-aligned and expanded downward with top & bottom thin borders');
  assert.ok(menuBarTsx.includes("background: '#0e0e10'"), 'Menu bar background must blend with #0e0e10 Lyrics section background');
  assert.ok(menuBarTsx.includes("borderTopColor: '#27272a'") && menuBarTsx.includes("borderBottomColor: '#3a3a40'"), 'Menu bar must keep thin divider lines');
  assert.ok(!menuBarTsx.includes('<span>Folder</span>') && !menuBarTsx.includes('Dashboard\n          </button>'), 'Folder & Dashboard must no longer appear as buttons in top menu bar');

  assert.ok(winCss.includes('justify-content: flex-start;') && winCss.includes('background: var(--bg);') && winCss.includes('height: 40px;'), 'Windows .lyrics-menubar must be left-aligned, dark var(--bg), and 40px tall');
  assert.ok(winCss.includes('border-top: 1px solid #27272a;') && winCss.includes('border-bottom: 1px solid #444444;'), 'Windows .lyrics-menubar must keep thin border lines');
  assert.ok(!winHtml.includes('id="btnOpenSessionDashboard"'), 'Windows menu bar must remove Sessions/Dashboard button');
  console.log('✓ 1. Lyrics header bar left-aligned, expanded downward, blended dark #0e0e10 with thin borders');

  // 2. Folder & Dashboard inside File dropdown above exact "Export Lyrics (.txt/Custom)"
  const fileCloseIdx = menuBarTsx.indexOf("label: 'Close / Switch Session (Dashboard)'");
  const folderIdx = menuBarTsx.indexOf("label: 'Folder'");
  const dashIdx = menuBarTsx.indexOf("label: 'Dashboard'");
  const exportIdx = menuBarTsx.indexOf("label: 'Export Lyrics (.txt/Custom)'");
  assert.ok(fileCloseIdx > 0 && folderIdx > fileCloseIdx && dashIdx > folderIdx && exportIdx > dashIdx, 'React File menu order must be Close/Switch -> sep -> Folder -> Dashboard -> Export Lyrics (.txt/Custom)');
  assert.ok(!menuBarTsx.includes("Export Lyrics (.txt / Custom)..."), 'Old Export Lyrics (.txt / Custom)... label must be replaced');

  const wCloseIdx = winDash.indexOf('label: "Close / Switch Session"');
  const wFolderIdx = winDash.indexOf('label: "Folder"');
  const wDashIdx = winDash.indexOf('label: "Dashboard"');
  const wExportIdx = winDash.indexOf('label: "Export Lyrics (.txt/Custom)"');
  assert.ok(wCloseIdx > 0 && wFolderIdx > wCloseIdx && wDashIdx > wFolderIdx && wExportIdx > wDashIdx, 'Windows File menu order must be Close/Switch -> sep -> Folder -> Dashboard -> Export Lyrics (.txt/Custom)');
  assert.ok(winDash.includes('"/api/sessions/open-folder"'), 'Windows File -> Folder must invoke real /api/sessions/open-folder endpoint');
  assert.ok(!winDash.includes('Export Lyrics (.txt / Custom Formats)...'), 'Old Windows Export Lyrics label must be replaced');
  console.log('✓ 2. Folder & Dashboard moved into File dropdown as text items above Export Lyrics (.txt/Custom)');

  // 3. Lock Line / Lock Selection removed; SquarePen + 2/3 unhighlighted by default, highlights fully on hover when enabled, stays unhighlighted when disabled (3/3)
  assert.ok(!appTsx.includes('<span>Lock Line</span>'), 'React app must remove Lock Line button & icon in both normal and fullscreen preview');
  assert.ok(appTsx.includes('aria-label="Add or restore lyrics sheet"'), 'Add/Restore sheet button must remain');
  assert.ok(appTsx.includes('border-transparent bg-transparent text-zinc-400 enabled:hover:bg-[#202024] enabled:hover:border-zinc-600 enabled:hover:text-zinc-100 disabled:opacity-40 disabled:cursor-not-allowed'), 'Add sheet icon must be unhighlighted by default and highlight only when hovered and enabled');
  assert.ok(appTsx.indexOf('aria-label="Displayed lyrics sheets count"') < appTsx.indexOf('aria-label="Preview displayed lyrics sheets fullscreen"') || appTsx.indexOf('aria-label="Displayed lyrics sheets count"') < appTsx.indexOf("? 'Exit fullscreen lyrics Preview'"), 'Sheet counter must sit in Lock Line position before Preview');

  assert.ok(!winHtml.includes('id="btnLockSelection"'), 'Windows app must remove Lock Selection button & icon');
  assert.ok(winAppJs.includes('el("btnLockSelection")?.addEventListener'), 'Windows app.js must safely optional-chain removed btnLockSelection');
  assert.ok(winCss.includes('.ref-lyrics-btn:hover:not(:disabled)') && winCss.includes('.ref-lyrics-btn:disabled'), 'Windows Add Sheet icon must only highlight on hover when enabled');
  console.log('✓ 3. Lock Line removed & Sheet icon/counter unhighlighted until enabled hover');

  // 4. Preview & Export buttons: transparent at rest, highlight like + [Verse] on hover (hover:bg-zinc-800 + global box-shadow), exact text color shifts
  assert.ok(appTsx.includes('px-2 py-1 text-xs font-normal hover:bg-zinc-800 rounded cursor-pointer whitespace-nowrap shrink-0'), 'Preview button must highlight like +[Verse] on hover');
  assert.ok(appTsx.includes("'text-zinc-200 hover:text-zinc-500'") && appTsx.includes("'text-zinc-500 hover:text-zinc-200'"), 'Preview button must flip text color cleanly between normal (dark->light) and fullscreen (light->dark)');
  assert.ok(appTsx.includes('px-2 py-1 text-xs font-normal text-zinc-500 hover:text-zinc-200 hover:bg-zinc-800 rounded cursor-pointer whitespace-nowrap shrink-0'), 'Export button must match Preview hover highlight & text shift');
  const exportBtnSlice = appTsx.slice(appTsx.indexOf('onClick={openExportModal}'), appTsx.indexOf('onClick={openExportModal}') + 200);
  assert.ok(!exportBtnSlice.includes('bg-[#6e6e70]') && !/(?:^|["'\s])bg-zinc-800(?:\s|["']|$)/.test(exportBtnSlice), 'Header Export button must have NO resting gray background fill');

  assert.ok(winHtml.includes('class="btn btn-ghost btn-compact lyric-export-btn"'), 'Windows Export button must use lyric-export-btn class');
  assert.ok(winCss.includes('background: transparent;\n  border: 0;\n  box-shadow: none;\n  border-radius: 4px;\n  color: #71717a;'), 'Windows Preview & Export CSS must be transparent at rest');
  assert.ok(winCss.includes('.lyric-preview-btn.is-active:hover:not(:disabled)') && winCss.includes('color: #71717a;\n  background: var(--panel-alt);'), 'Windows active Preview hover must dim text and highlight like +[Verse]');
  console.log('✓ 4. Preview & Export buttons match +[Verse] hover highlight with exact normal/fullscreen text shifts');

  // 5. Rhyme Zone: blended #0e0e10 strip, outline/hover/focus identical to Song Setup Song title, larger label matching Setup, right-edge alignment, right-click Hide
  assert.ok(menuBarTsx.includes("style={{ background: '#0e0e10', borderColor: '#2f2f36' }}"), 'React Rhyme Zone/Syllable strip div must blend with #0e0e10 upper header');
  assert.ok(winCss.includes('.syllable-rhyme-strip') && winCss.includes('padding: 6px 14px;\n  background: var(--bg);'), 'Windows .syllable-rhyme-strip must blend with var(--bg)');
  assert.ok(menuBarTsx.includes('studio-hover-box transition relative inline-flex items-center rounded border border-zinc-800 bg-[#0e0e10] max-w-full'), 'React Rhyme Zone input must match Song Setup Song title outline & fill');
  assert.ok(indexCss.includes('.studio-hover-box:hover,\n.studio-hover-box:focus-within'), 'index.css must highlight .studio-hover-box identically on hover and focus-within');
  assert.ok(appTsx.includes('placeholder="Song title"') && appTsx.includes('studio-hover-box transition w-full bg-[#0e0e10] border border-zinc-800 rounded px-2 py-1 text-xs text-zinc-100 placeholder-zinc-500 focus:outline-none'), 'Song title input must share exact focus/outline match with Rhyme Zone');
  assert.ok(winCss.includes('.rhyme-input-wrap:hover,\n.rhyme-input-wrap:focus-within'), 'Windows .rhyme-input-wrap must match Song title hover and focus-within highlight');
  assert.ok(menuBarTsx.includes('<span className="text-xs font-semibold text-zinc-300 shrink-0">Rhyme Zone:</span>'), 'React Rhyme Zone: label must be text-xs font-semibold matching Setup');
  assert.ok(winCss.includes('#rhymeStripBox .strip-label {\n  font-size: 12px;\n  font-weight: 600;'), 'Windows Rhyme Zone: label must be 12px font-weight 600 matching .group-title Setup');
  assert.ok(menuBarTsx.includes('rhymeAlignRightPx?: number | null;') && menuBarTsx.includes('rhymeInputWrapRef.current.getBoundingClientRect()'), 'React Rhyme Zone must expand right side only to stay parallel with underlying rectangles');
  assert.ok(appTsx.includes('rhymeAlignRightPx={setupOpen && !lyricsPreviewFullscreen ? effectiveSetupWidth - 11 : null}'), 'App.tsx must pass exact right edge of Song Setup rectangles');
  assert.ok(menuBarTsx.includes('<span>Hide Rhyme Zone</span>') && menuBarTsx.includes('onToggleRhymeHelper()'), 'React Rhyme Zone right-click menu must include Hide Rhyme Zone calling onToggleRhymeHelper');

  assert.ok(winDash.includes('hideBtn.textContent = "Hide Rhyme Zone"') && winDash.includes('sessState.rhymeHelper = false;'), 'Windows Rhyme Zone right-click menu must include Hide Rhyme Zone mirroring Options toggle');
  assert.ok(winDash.includes('alignRhymeInputRightEdge') && winDash.includes('pRect.right - 11'), 'Windows Rhyme Zone must expand right side only to align with panelSetup rectangles');
  console.log('✓ 5. Rhyme Zone strip blended #0e0e10, matched Song Title outline/hover/focus, label enlarged & right-click Hide verified');

  // 5b. AI Workspace text bar soft white glow on hover & focus-within
  assert.ok(aiWsTsx.includes('ai-composer-glow bg-[#141417]'), 'React AI Workspace composer must apply .ai-composer-glow');
  assert.ok(indexCss.includes('.ai-composer-glow:hover,\n.ai-composer-glow:focus-within') && indexCss.includes('rgba(255, 255, 255, 0.14)'), 'index.css must define soft white glow on hover and focus-within');
  assert.ok(winCss.includes('.ai-composer-box:hover,\n.ai-composer-box:focus-within') && winCss.includes('rgba(255, 255, 255, 0.14)'), 'Windows styles.css must define soft white glow on hover and focus-within');
  console.log('✓ 5b. AI Workspace text bar soft white glow on hover & focus verified');

  // 6. Model-agnostic verification across future/custom AI models
  const customSettings = {
    ...DEFAULT_AI_SESSION_MODEL_SETTINGS,
    rhymes: 'future-rhyme-model-99',
  };
  assert.equal(resolveOptimalAiModelForTask('rhymes', customSettings), 'future-rhyme-model-99', 'Model router must accept any custom/future model for Rhyme Zone');
  assert.equal(resolveOptimalAiModelForTask('lyrics', { ...DEFAULT_AI_SESSION_MODEL_SETTINGS, lyrics: 'future-lyrics-v10' }), 'future-lyrics-v10', 'Model router must accept any custom/future model for Lyrics');

  const serverMod = await import('../../server');
  const fakeAi: any = {
    interactions: {
      create: async (_payload: any) => ({
        output_text: JSON.stringify({
          targetText: 'neon rain',
          targetSyllables: 3,
          suggestions: [
            { text: 'silver train', syllables: 3, rhymeType: 'exact-syllable', whyItFits: 'Fits nocturnal chorus' },
            { text: 'window pane', syllables: 3, rhymeType: 'perfect', whyItFits: 'Visual imagery' },
          ],
        }),
      }),
    },
  };
  const app = serverMod.createApiApp({
    getGeminiClientOverride: () => fakeAi,
  });
  const srv = await startTestServer(app);
  try {
    const resp = await fetch(`${srv.url}/api/preview/rhyme-helper`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        targetText: 'neon rain',
        targetSyllables: 3,
        sessionContext: { sheets: [{ sheetNumber: 1, lyricsText: 'Walking through the neon rain' }] },
      }),
    });
    const data = await resp.json();
    assert.equal(resp.status, 200);
    assert.ok(Array.isArray(data.suggestions) && data.suggestions.length >= 1, 'Rhyme Zone API must return structured suggestions cleanly regardless of model');
  } finally {
    await srv.close();
  }
  console.log('✓ 6. Model-agnostic Rhyme Zone & router contract verified');

  console.log('\nALL lyricsHeaderButtonsAndRhymeZone CHECKS PASSED');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
