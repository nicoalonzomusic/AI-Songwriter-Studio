import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

const aiWorkspaceTsx = read('src/AiWorkspace.tsx');
const tooltipLayerTsx = read('src/StudioTooltipLayer.tsx');
const appTsx = read('src/App.tsx');
const menuBarTsx = read('src/LyricsTopMenuBar.tsx');
const winIndexHtml = read('windows_app/app/static/index.html');
const winAiJs = read('windows_app/app/static/ai_workspace.js');
const winAppJs = read('windows_app/app/static/app.js');
const winStylesCss = read('windows_app/app/static/styles.css');

// 1. React AiWorkspace Temporary Chat icon-only toggle (outline OFF, filled ON)
assert.ok(aiWorkspaceTsx.includes('id="btnAiTempToggle"'), 'React button should have id btnAiTempToggle');
assert.ok(!aiWorkspaceTsx.includes('<span>Private</span>'), 'Old Private text label must be removed');
assert.ok(aiWorkspaceTsx.includes('data-icon="temp-chat-off"'), 'OFF state outline incognito SVG missing');
assert.ok(aiWorkspaceTsx.includes('data-icon="temp-chat-on"'), 'ON state filled incognito SVG missing');
assert.ok(
  aiWorkspaceTsx.includes("aria-label={temporaryChat ? 'Turn off temporary chat' : 'Temporary chat'}"),
  'React aria-label must toggle between Temporary chat and Turn off temporary chat'
);
assert.ok(
  aiWorkspaceTsx.includes("title={temporaryChat ? 'Turn off temporary chat' : 'Temporary chat'}"),
  'React title must toggle between Temporary chat and Turn off temporary chat'
);
assert.ok(
  aiWorkspaceTsx.includes("setTemporaryChat((v) => {\n                  const next = !v;\n                  setTempMessages([]);\n                  return next;\n                });"),
  'Toggling Temporary chat must clear RAM-only tempMessages on both ON and OFF'
);
assert.ok(
  aiWorkspaceTsx.includes("temporaryChat ? 'Temporary chat' : activeBot ? activeBot.name : \"What's on the agenda today?\""),
  'Empty state heading must read Temporary chat when active'
);
assert.ok(
  aiWorkspaceTsx.includes("This chat won&apos;t appear in history, Recents, or Library."),
  'Temporary chat subtitle must explain non-saved RAM behavior'
);

// Check outline vs filled SVG attributes inside React AiWorkspace
const offSvgMatch = aiWorkspaceTsx.match(/data-icon="temp-chat-off"[\s\S]*?<\/svg>/);
const onSvgMatch = aiWorkspaceTsx.match(/data-icon="temp-chat-on"[\s\S]*?<\/svg>/);
assert.ok(offSvgMatch && offSvgMatch[0].includes('fill="none"') && offSvgMatch[0].includes('stroke="currentColor"'), 'OFF icon must be outline');
assert.ok(onSvgMatch && onSvgMatch[0].includes('fill="currentColor"'), 'ON icon must be solid filled');

// 2. Windows app Temporary Chat icon-only toggle & live state updates
assert.ok(winIndexHtml.includes('id="btnAiTempToggle"'), 'Windows button must keep id="btnAiTempToggle"');
assert.ok(winIndexHtml.includes('title="Temporary chat"'), 'Windows default title must be Temporary chat');
assert.ok(winIndexHtml.includes('aria-label="Temporary chat"'), 'Windows default aria-label must be Temporary chat');
assert.ok(winIndexHtml.includes('class="ai-temp-icon-off"'), 'Windows outline icon missing');
assert.ok(winIndexHtml.includes('class="ai-temp-icon-on hidden"'), 'Windows filled icon missing');
assert.ok(
  winAiJs.includes('const tipText = isTemp ? "Turn off temporary chat" : "Temporary chat";'),
  'Windows renderSidebarState must switch tooltip text dynamically'
);
assert.ok(
  winAiJs.includes('tempBtn.querySelector(".ai-temp-icon-off")?.classList.toggle("hidden", isTemp);'),
  'Windows renderSidebarState must hide outline icon when active'
);
assert.ok(
  winAiJs.includes('tempBtn.querySelector(".ai-temp-icon-on")?.classList.toggle("hidden", !isTemp);'),
  'Windows renderSidebarState must show filled icon when active'
);
assert.ok(
  winAiJs.includes('function setTemporaryChat(on) {\n    aiState.temporaryChat = Boolean(on);\n    aiState.tempThread = { id: "temp_thread", title: "Temporary Chat", messages: [] };'),
  'Windows setTemporaryChat must clear tempThread on both ON and OFF'
);
assert.ok(winAiJs.includes('<h2 class="ai-welcome-title">Temporary chat</h2>'), 'Windows empty state must show Temporary chat');

// 3. Global hover tooltip layers in React and Windows app
assert.ok(tooltipLayerTsx.includes('role="tooltip"'), 'StudioTooltipLayer must expose role="tooltip"');
assert.ok(tooltipLayerTsx.includes('data-studio-saved-title'), 'StudioTooltipLayer must stash and restore native title');
assert.ok(tooltipLayerTsx.includes('MutationObserver'), 'StudioTooltipLayer must watch live title mutations');
assert.ok(appTsx.includes('<StudioTooltipLayer />'), 'App.tsx must mount StudioTooltipLayer');
assert.ok(winAppJs.includes('function initGlobalHoverTooltips()'), 'Windows app.js must define initGlobalHoverTooltips');
assert.ok(winAppJs.includes('initGlobalHoverTooltips();'), 'Windows app.js must call initGlobalHoverTooltips on load');
assert.ok(winStylesCss.includes('.studio-hover-tooltip'), 'Windows styles.css must style .studio-hover-tooltip');

// 4. Concise accurate tooltips present on key features (respecting AI Workspace sidebar tooltip removals)
assert.ok(!aiWorkspaceTsx.includes('title="Start a new chat"'), 'React New chat tooltip must be removed');
assert.ok(!aiWorkspaceTsx.includes('title="Open session images and media library"'), 'React Library tooltip must be removed');
assert.ok(!aiWorkspaceTsx.includes('title="Create a custom session bot"'), 'React Create a bot tooltip must be removed');
assert.ok(aiWorkspaceTsx.includes('title="Toggle sidebar"') && aiWorkspaceTsx.includes('title="Search"') && aiWorkspaceTsx.includes('title="New project"'), 'React AI Workspace allowed sidebar tooltips present');
assert.ok(!appTsx.includes('title="Export lyrics to a file"'), 'React Export button must have no tooltip');
assert.ok(appTsx.includes('title="Open Sessions Dashboard"'), 'React Dashboard tooltip missing');
assert.ok(menuBarTsx.includes('Replace the next matching text'), 'Lyrics menu bar Replace Next tooltip missing');
assert.ok(winIndexHtml.includes('id="btnAiNewChat" class="ai-new-chat-btn" type="button" title="Start a new chat"'), 'Windows New chat tooltip missing');
assert.ok(winIndexHtml.includes('id="btnExportTxt" class="btn btn-ghost btn-compact lyric-export-btn" type="button">Export</button>'), 'Windows Export button must have no tooltip');
assert.ok(winIndexHtml.includes('id="btnAiModelsSettings" class="btn btn-secondary btn-compact" type="button" aria-haspopup="menu" aria-expanded="false" title="Open Voice and AI Model settings"'), 'Windows Settings tooltip missing');

// 5. Prior core features remain intact & model-agnostic
assert.ok(menuBarTsx.includes('Rhyme Zone:'), 'Rhyme Zone label preserved');
assert.ok(menuBarTsx.includes("label: 'Folder'"), 'Folder menu item preserved');
assert.ok(menuBarTsx.includes("label: 'Dashboard'"), 'Dashboard menu item preserved');
assert.ok(aiWorkspaceTsx.includes('temporaryChat,'), 'Model-agnostic temporaryChat flag still passed to router');

// 6. Temporary chat icon colors, no idle gray circle/ring, Settings-identical hover highlight, and AI Workspace header locked
assert.ok(
  aiWorkspaceTsx.includes("{temporaryChat ? 'AI Workspace' : activeThread?.title || 'AI Workspace'}"),
  'React AI Workspace header span must stay AI Workspace even when Temporary Chat is enabled'
);
assert.ok(
  winAiJs.includes('titleEl.textContent = aiState.temporaryChat\n        ? "AI Workspace"\n        : thr?.title || "AI Workspace";'),
  'Windows AI Workspace header span must stay AI Workspace when Temporary Chat is enabled'
);
assert.ok(
  aiWorkspaceTsx.includes("p-1.5 rounded-md inline-flex items-center justify-center hover:bg-[#141417] cursor-pointer"),
  'React Temporary chat icon button must share the Settings button rounded-md hover-[#141417] box highlight'
);
assert.ok(
  aiWorkspaceTsx.includes("? 'text-zinc-50 hover:text-zinc-100'"),
  'React ON state must be bright white at rest and stay highlighted like Settings on hover'
);
assert.ok(
  aiWorkspaceTsx.includes(": 'text-zinc-400 hover:text-zinc-100'"),
  'React OFF state must be silver/gray (zinc-400, matching Settings) at rest and highlight zinc-100 on hover'
);
assert.ok(
  !aiWorkspaceTsx.includes('bg-zinc-800/90 text-zinc-50'),
  'Idle gray circle background must be removed from React Temporary chat icon button'
);
assert.ok(
  !aiWorkspaceTsx.includes('Temporary Chat — Messages exist strictly in RAM'),
  'Temporary chat banner div must be removed from React AiWorkspace'
);
assert.ok(
  !winIndexHtml.includes('id="aiTempBanner"'),
  'Temporary chat banner div must be removed from Windows index.html'
);
assert.ok(
  !winAiJs.includes('aiTempBanner'),
  'Windows ai_workspace.js must no longer reference removed #aiTempBanner'
);
assert.ok(
  winStylesCss.includes('.ai-temp-toggle-btn {\n  padding: 6px;\n  border-radius: 6px;\n  border: none;\n  background: transparent;\n  box-shadow: none;\n  color: #a1a1aa;'),
  'Windows OFF icon must match Settings silver/gray (#a1a1aa) with no idle circle or border'
);
assert.ok(
  winStylesCss.includes('.ai-temp-toggle-btn:hover {\n  color: #f4f4f5;\n  background: #141417;\n  box-shadow: 0 0 0 1px rgba(244, 243, 239, 0.3);'),
  'Windows OFF icon must highlight just like Settings button on hover'
);
assert.ok(
  winStylesCss.includes('.ai-temp-toggle-btn.active {\n  background: transparent;\n  color: #fafafa;\n  border: none;\n  box-shadow: none;'),
  'Windows ON icon must be bright white (#fafafa) with no idle gray circle'
);
assert.ok(
  winStylesCss.includes('.ai-temp-toggle-btn.active:hover {\n  color: #f4f4f5;\n  background: #141417;\n  box-shadow: 0 0 0 1px rgba(244, 243, 239, 0.3);'),
  'Windows ON icon must keep the Settings-style hover highlight'
);

console.log('PASS: temporaryChatIconAndTooltips verified all React & Windows checks.');
