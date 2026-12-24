import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  LYRICIST_EXPORT_FORMAT_V2,
  buildLyricistExportBundle,
  buildLyricistMultimodalContext,
  extractRawLyricistsFromParsedJson,
  formatPersonalityCharCount,
  hydrateImportedLyricist,
  isAnyAudioFile,
  isAnyImageFile,
  isAnyVideoFile,
  normalizeLyricistAvatarCrop,
  saveLyricistMediaBlob,
} from '../lyricistProfileStore';
import { buildAiSessionSnapshotText } from '../aiWorkspaceTypes';

const ROOT = process.cwd();
const appSrc = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf8');
const serverSrc = fs.readFileSync(path.join(ROOT, 'server.ts'), 'utf8');
const winIndexHtml = fs.readFileSync(path.join(ROOT, 'windows_app/app/static/index.html'), 'utf8');
const winAppJs = fs.readFileSync(path.join(ROOT, 'windows_app/app/static/app.js'), 'utf8');

function testTooltipsAndHighlights() {
  // Exact updated tooltips
  assert.ok(appSrc.includes('title="Create AI button"'), 'React Create AI button tooltip missing');
  assert.ok(appSrc.includes('title="Minimize"'), 'React Minimize tooltip missing');
  assert.ok(appSrc.includes('title="Lyrics fullscreen"'), 'React Lyrics fullscreen tooltip missing');
  assert.ok(!appSrc.includes('title="Export lyrics to a file"'), 'React Export must have no tooltip');
  assert.ok(!appSrc.includes('title="Create a custom AI button"'), 'Old tooltip still present');
  assert.ok(!appSrc.includes('title="Minimize AI bar"'), 'Old tooltip still present');
  assert.ok(!appSrc.includes('title="lyrics sheets fullscreen"'), 'Old tooltip still present');

  assert.ok(winIndexHtml.includes('title="Create AI button"'), 'Windows Create AI button tooltip missing');
  assert.ok(winIndexHtml.includes('title="Minimize"'), 'Windows Minimize tooltip missing');
  assert.ok(winIndexHtml.includes('title="Lyrics fullscreen"'), 'Windows Lyrics fullscreen tooltip missing');
  assert.ok(!winIndexHtml.includes('title="Export lyrics to a file"'), 'Windows Export must have no tooltip');

  // Matching subtle Setup & AI Workspace resize divider hover and active states
  const indexCssSrc = fs.readFileSync(path.join(ROOT, 'src/index.css'), 'utf8');
  const aiWorkspaceSrc = fs.readFileSync(path.join(ROOT, 'src/AiWorkspace.tsx'), 'utf8');
  assert.ok(
    indexCssSrc.includes('.sidebar-resize-handle:hover .sidebar-resize-indicator') &&
      indexCssSrc.includes('.sidebar-resize-handle[data-resizing="true"] .sidebar-resize-indicator'),
    'index.css must unconditionally highlight .sidebar-resize-indicator on hover and active drag'
  );
  assert.ok(
    appSrc.includes('data-resizing={isResizingSetup ? \'true\' : \'false\'}') &&
      appSrc.includes('className="sidebar-resize-handle block absolute top-0 bottom-0 w-2.5 cursor-col-resize z-20 select-none group touch-none"') &&
      appSrc.includes('<div className="sidebar-resize-indicator mx-auto h-full" />'),
    'Setup resize divider must use .sidebar-resize-handle and .sidebar-resize-indicator'
  );
  assert.ok(
    aiWorkspaceSrc.includes('data-resizing={isResizingSidebar ? \'true\' : \'false\'}') &&
      aiWorkspaceSrc.includes('className="sidebar-resize-handle block absolute top-0 bottom-0 -right-[5px] w-2.5 cursor-col-resize z-20 select-none group touch-none"') &&
      aiWorkspaceSrc.includes('<div className="sidebar-resize-indicator mx-auto h-full" />'),
    'AI Workspace left sidebar resize divider must match Setup resize divider component'
  );

  // Padding inside scroll containers so edge buttons never clip highlights
  assert.ok(
    appSrc.includes('flex items-center gap-1.5 px-1.5 py-1 overflow-x-auto select-none'),
    'Header nav must have horizontal & vertical padding to prevent hover clipping in any tab order'
  );
  assert.ok(
    appSrc.includes('overflow-x-auto px-1 py-0.5 [scrollbar-width:none]'),
    'Dock chips row must have horizontal padding so + Lyricist left highlight never clips'
  );
  assert.ok(
    appSrc.includes('grid grid-cols-[1fr_auto_1fr] items-center gap-2 px-1 py-0.5 overflow-x-auto'),
    'Lyrics header toolbar must have padding so Undo/Redo/Export hover highlights never clip'
  );
  console.log('PASS: tooltips, softer matching resize highlight, and unclipped hover padding');
}

function testLyricistModalUiContracts() {
  assert.ok(appSrc.includes('Add from another session'), 'Add from another session text missing');
  assert.ok(!appSrc.includes('Cross-session continuity'), 'Old Cross-session continuity text still present');

  // Removed = upload button beside search bar
  assert.ok(!appSrc.includes('aria-label="Upload lyric or image files from PC"'), 'Old = upload button must be removed');
  assert.ok(!winIndexHtml.includes('id="btnBrowseUploadFiles"'), 'Windows = upload button must be removed');

  // 4 dedicated columns / tabs
  for (const label of ["['lyrics', 'Lyrics']", "['audio', 'Audio']", "['images', 'Images']", "['videos', 'Videos']"]) {
    assert.ok(appSrc.includes(label), `Missing browse tab ${label}`);
  }
  assert.ok(appSrc.includes('+ Add any audio file(s)'), 'Audio upload square missing');
  assert.ok(appSrc.includes('+ Add any image(s)'), 'Image upload square missing');
  assert.ok(appSrc.includes('+ Add any video(s)'), 'Video upload square missing');
  assert.ok(appSrc.includes('Add or write new lyrics'), 'Lyrics upload square missing');
  assert.ok(winIndexHtml.includes('>Audio</button>'), 'Windows Audio tab missing');
  assert.ok(winIndexHtml.includes('>Images</button>'), 'Windows Images tab missing');
  assert.ok(winIndexHtml.includes('>Videos</button>'), 'Windows Videos tab missing');

  // Uncapped personality
  assert.ok(!appSrc.includes('maxLength={240}'), 'React Personality textarea must not have maxLength=240');
  assert.ok(!appSrc.includes('/240'), 'React Personality counter must not show /240');
  assert.ok(!winIndexHtml.includes('maxlength="240"'), 'Windows Personality textarea must not have maxlength=240');
  assert.ok(!winAppJs.includes('/240'), 'Windows JS counter must not show /240');

  // Active Lyricist pills show Name only + single click opens editor
  assert.ok(
    appSrc.includes("onClick={() => openPreviewLyricistModal('form', lyr)}"),
    'Clicking active Lyricist name must open its profile editor'
  );
  assert.ok(!appSrc.includes('summarizePreviewPersonality(lyr)'), 'Active Lyricist chip must not display personality summary');

  // No duplicate Personality display div in Lyricist list card
  const listCardStart = appSrc.indexOf('key="lyricist-view-list"');
  const importViewStart = appSrc.indexOf('key="lyricist-view-import"');
  const listSlice = appSrc.slice(listCardStart, importViewStart);
  assert.ok(
    !listSlice.includes('lyr.sampleLyrics || lyr.voiceProfile'),
    'Duplicate personality/voiceProfile fallback div must be removed from Lyricist list card'
  );
  assert.ok(listSlice.includes('profile picture'), 'Profile picture circle missing next to Lyricist name');
  console.log('PASS: Lyricist modal UI contracts (4 tabs, no = btn, uncapped personality, avatar circle, no dup div)');
}

function testFileDetectionAndCounter() {
  assert.equal(formatPersonalityCharCount(''), '0 characters');
  assert.equal(formatPersonalityCharCount('a'), '1 characters');
  assert.equal(formatPersonalityCharCount('x'.repeat(2500)), '2,500 characters');

  assert.equal(isAnyAudioFile({ name: 'demo.flac', type: '' }), true);
  assert.equal(isAnyAudioFile({ name: 'take.opus', type: 'audio/ogg' }), true);
  assert.equal(isAnyAudioFile({ name: 'song.m4a', type: '' }), true);
  assert.equal(isAnyImageFile({ name: 'portrait.heic', type: '' }), true);
  assert.equal(isAnyImageFile({ name: 'art.webp', type: 'image/webp' }), true);
  assert.equal(isAnyVideoFile({ name: 'clip.mov', type: '' }), true);
  assert.equal(isAnyVideoFile({ name: 'reel.mkv', type: 'video/x-matroska' }), true);
  console.log('PASS: ascending char counter & broad any-format audio/image/video detection');
}

async function testBundleRoundTripAndMultimodalContext() {
  const longPersonality = 'Detailed artist identity: '.repeat(120); // > 3,000 chars!
  assert.ok(longPersonality.length > 2500);

  const imgDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const audioKey = 'test_lyr::audio::1';
  await saveLyricistMediaBlob(audioKey, new Blob(['fake-audio-bytes'], { type: 'audio/wav' }));

  const sampleLyricists = [
    {
      id: 'lyr_1',
      name: 'Maya Vega',
      personality: longPersonality,
      referenceLyrics: [{ id: 'r1', title: 'Midnight Glass', text: '[Chorus]\nHold the echo till the morning light' }],
      profilePicture: {
        fileName: 'maya.png',
        mimeType: 'image/png',
        dataUrl: imgDataUrl,
        vibeSummary: 'Warm neon portrait',
        crop: { zoom: 2.25, panX: 0.2, panY: -0.15 },
      },
      audioFiles: [
        {
          id: 'a1',
          title: 'Rainy Demo',
          fileName: 'rainy_demo.wav',
          mimeType: 'audio/wav',
          durationSec: 124,
          mediaKey: audioKey,
          transcript: 'Falling past the avenue lights',
          notes: 'Intimate falsetto chorus',
        },
      ],
      imageFiles: [
        {
          id: 'im1',
          title: 'Alleyway.png',
          fileName: 'Alleyway.png',
          mimeType: 'image/png',
          width: 1080,
          height: 1350,
          note: 'Late-night moody aesthetic Maya writes from',
          dataUrl: imgDataUrl,
        },
      ],
      videoFiles: [
        {
          id: 'v1',
          title: 'Studio Session Clip',
          fileName: 'session.mp4',
          mimeType: 'video/mp4',
          durationSec: 42,
          hasAudio: true,
          transcript: 'Try dragging the snare back a touch',
          note: 'Shows her natural studio energy',
        },
      ],
    },
    {
      id: 'lyr_2',
      name: 'Kai Noir',
      personality: 'Sharp baritone storyteller with dry humor and tight internal rhymes.',
      referenceLyrics: [{ id: 'r2', title: 'Concrete Harbor', text: 'Rust on the bridge where the ferries wait' }],
    },
  ];

  // Export v2 multi-Lyricist bundle & round-trip hydrate
  const bundle = await buildLyricistExportBundle(sampleLyricists);
  assert.equal(bundle.format, LYRICIST_EXPORT_FORMAT_V2);
  const rawList = extractRawLyricistsFromParsedJson(bundle);
  assert.equal(rawList.length, 2, 'Bundle must export & parse multiple Lyricists');

  const rehydrated1 = await hydrateImportedLyricist(rawList[0]);
  assert.ok(rehydrated1);
  assert.equal(rehydrated1.name, 'Maya Vega');
  assert.equal(rehydrated1.personality, longPersonality.trim(), 'Personality must transfer uncapped');
  assert.equal(rehydrated1.audioFiles?.[0].transcript, 'Falling past the avenue lights');
  assert.equal(rehydrated1.imageFiles?.[0].note, 'Late-night moody aesthetic Maya writes from');
  assert.equal(rehydrated1.videoFiles?.[0].note, 'Shows her natural studio energy');
  assert.ok(rehydrated1.profilePicture, 'Profile picture must transfer intact');
  assert.equal(rehydrated1.profilePicture?.crop?.zoom, 2.25, 'Avatar crop zoom must round-trip intact');
  assert.equal(rehydrated1.profilePicture?.crop?.panX, 0.2, 'Avatar crop panX must round-trip intact');
  assert.equal(rehydrated1.profilePicture?.crop?.panY, -0.15, 'Avatar crop panY must round-trip intact');

  // Multimodal context builder across ALL active Lyricists (model-agnostic)
  const ctx = await buildLyricistMultimodalContext(sampleLyricists);
  assert.equal(ctx.stats.lyricistCount, 2);
  assert.equal(ctx.stats.avatarCount, 1);
  assert.equal(ctx.stats.audioCount, 1);
  assert.equal(ctx.stats.imageCount, 1);
  assert.equal(ctx.stats.videoCount, 1);
  assert.ok(ctx.promptText.includes(longPersonality.trim()), 'Full uncapped personality must reach AI');
  assert.ok(ctx.promptText.includes('Falling past the avenue lights'), 'Audio transcript must reach AI');
  assert.ok(ctx.promptText.includes('Late-night moody aesthetic Maya writes from'), 'Image note must reach AI');
  assert.ok(ctx.promptText.includes('Shows her natural studio energy'), 'Video note must reach AI');
  assert.ok(ctx.promptText.includes('Kai Noir'), 'Second active Lyricist must reach AI');
  assert.ok(ctx.promptText.includes('Crop: 2.25x'), 'Avatar crop framing must reach AI model-agnostically');
  assert.ok(ctx.inlineParts.some((p) => p.kind === 'image' && p.label.includes('Profile Picture')));
  assert.ok(ctx.inlineParts.some((p) => p.kind === 'audio'));

  // Normalize avatar crop clamps zoom & pan strictly
  assert.deepEqual(normalizeLyricistAvatarCrop({ zoom: 0.5, panX: 1, panY: -1 }), { zoom: 1, panX: 0, panY: 0 });
  assert.deepEqual(normalizeLyricistAvatarCrop({ zoom: 10, panX: 5, panY: -5 }), { zoom: 4, panX: 1.5, panY: -1.5 });

  // AI Workspace snapshot includes active Lyricist full profile
  const snapText = buildAiSessionSnapshotText({
    sessionId: 's1',
    sessionName: 'Test',
    isSaved: true,
    title: 'Neon',
    bpm: '96',
    musicalKey: 'Am',
    subject: '',
    perspective: 'First person (I)',
    emotionalDirection: '',
    emotionalIntensity: 'Medium',
    syllableTarget: 8,
    sheets: [],
    mainInstrumental: { name: 'beat.wav', vibe: 'dark' },
    audioReferences: [],
    imageReferences: [],
    activeLyricists: sampleLyricists,
  });
  assert.ok(snapText.includes('Maya Vega'));
  assert.ok(snapText.includes('Kai Noir'));
  assert.ok(snapText.includes('Late-night moody aesthetic Maya writes from'));

  // Server routes accept multimodal Lyricist payloads with no 6-lyricist cap
  assert.ok(serverSrc.includes('lyricistMultimodalPrompt'), 'server.ts must accept lyricistMultimodalPrompt');
  assert.ok(serverSrc.includes('lyricistInlinePartsRaw'), 'server.ts must accept lyricistInlineParts');
  assert.ok(!serverSrc.includes('ctx.activeLyricists.slice(0, 6)'), 'server.ts must not cap activeLyricists at 6');
  console.log('PASS: v2 multi-Lyricist round-trip & model-agnostic multimodal AI payload builder');
}

function testRefinedProfileAndActiveChipContracts() {
  // Exact labels — "Lyricist Profile" heading removed from form view
  assert.ok(!appSrc.includes('Edit Lyricist Profile'), 'Must never display Edit Lyricist Profile');
  assert.ok(!appSrc.includes('>Lyricist Profile</h2>'), 'Form heading Lyricist Profile must be removed');
  assert.ok(!appSrc.includes('Profile media &amp; references'), 'Old Profile media & references text must be removed');
  assert.ok(appSrc.includes('>Media &amp; References</span>'), 'Must display Media & References');
  assert.ok(!appSrc.includes('Lyricist Profile Media'), 'Old Lyricist Profile Media heading must be removed');
  assert.ok(!appSrc.includes('>Lyricist Media</h2>'), 'Old Lyricist Media heading must be removed');
  assert.ok(appSrc.includes('>Media &amp; References</h2>'), 'Browse heading must read Media & References');
  assert.ok(!appSrc.includes('draftLyricistRefs.length}L ·'), '0L · 0A · 0I · 0V badge must be removed');

  // Windows parity labels
  assert.ok(!winIndexHtml.includes('>Lyricist Profile</h2>'), 'Windows heading Lyricist Profile must be removed');
  assert.ok(winIndexHtml.includes('>Media &amp; References</span>'), 'Windows label must read Media & References');
  assert.ok(winIndexHtml.includes('>Media &amp; References</h2>'), 'Windows browse heading must read Media & References');
  assert.ok(!winIndexHtml.includes('id="lyricistRefsCount"'), 'Windows right-side count badge must be removed');

  // Active Lyricist chip refinements & zero hover description text on chip/x
  assert.ok(appSrc.includes('text-only-hover-btn font-bold text-zinc-50 group-hover:text-white'), 'Name button must not outline in a rectangle on hover');
  assert.ok(appSrc.includes('w-3.5 h-3.5 p-0 rounded-full border border-zinc-700 bg-[#141417]'), 'Active Lyricist x button must be smaller (w-3.5 h-3.5)');
  assert.ok(appSrc.includes('<X className="w-2.5 h-2.5 block" strokeWidth={2.5} />'), 'Active Lyricist x button must use centered SVG X icon');
  assert.ok(appSrc.includes('{chipAvatarUrl && ('), 'Active Lyricist chip must show avatar ONLY when uploaded');
  assert.ok(!appSrc.includes('title="Remove from active context (keeps saved in library)"'), 'Active Lyricist chip x button must have no hover tooltip');
  const activeBarStart = appSrc.indexOf('aria-label="Active Lyricists in AI context"');
  const activeBarEnd = appSrc.indexOf('{(() => {', activeBarStart);
  const activeBarSlice = appSrc.slice(activeBarStart, activeBarEnd);
  assert.ok(!activeBarSlice.includes('title='), 'No description tooltip may exist anywhere inside Active Lyricist(s) bar');

  // List close X half-size, form close X z-20 & matching < highlight, Create + circle matching X highlight, Applied without x
  assert.ok(appSrc.includes("? 'absolute z-20 top-4 right-4 w-[18px] h-[18px] p-0 leading-none rounded-full border border-zinc-600 text-zinc-200 hover:text-white hover:bg-zinc-800 hover:border-zinc-400 flex items-center justify-center cursor-pointer transition-colors'"), 'List close X must be half size (18x18)');
  assert.ok(appSrc.includes(": 'absolute z-20 top-[22px] right-[22px] w-7 h-7 p-0 leading-none rounded-full text-zinc-200 hover:text-white hover:bg-zinc-800 flex items-center justify-center cursor-pointer transition-colors'"), 'Form close X must stay above form header & match < back button hover highlight');
  assert.ok(appSrc.includes('lyricist-create-plus-circle w-[30px] h-[30px] shrink-0 rounded-full border border-zinc-600 text-zinc-200'), 'Create a Lyricist + circle must shrink proportionally (30px)');
  assert.ok(appSrc.includes('<Plus className="w-[14px] h-[14px] block shrink-0" />'), 'Create a Lyricist + icon must shrink proportionally to keep circle-to-plus ratio');
  const indexCssSrc = fs.readFileSync(path.join(ROOT, 'src/index.css'), 'utf8');
  assert.ok(indexCssSrc.includes('.group:hover .lyricist-create-plus-circle') && !indexCssSrc.includes('background-color: #27272a'), '+ circle hover must stay orange-transparent without turning gray');
  assert.ok(appSrc.includes("{isApplied ? 'Applied' : 'Apply'}"), 'Applied button must display Applied without x');
  assert.ok(!appSrc.includes('Applied ×'), 'Applied × suffix must be removed across React & Windows UI');
  assert.ok(!winAppJs.includes('Applied ×'), 'Windows Applied × suffix must be removed');

  // Centered larger zoomable profile picture + larger borderless name + no hover description text + fullscreen circle crop
  assert.ok(appSrc.includes('ref={avatarFormStageRef}'), 'Form avatar must support wheel zoom/drag/arrow pan');
  assert.ok(appSrc.includes('w-32 h-32 rounded-full'), 'Form avatar must be slightly bigger (w-32 h-32)');
  const formAvatarStart = appSrc.indexOf('ref={avatarFormStageRef}');
  const formAvatarEnd = appSrc.indexOf('id="previewLyricistName"');
  const formAvatarSlice = appSrc.slice(formAvatarStart, formAvatarEnd);
  assert.ok(!formAvatarSlice.includes('title='), 'Form avatar must have no hover tooltip');
  assert.ok(appSrc.includes('text-center text-[19px] font-bold text-zinc-50 placeholder-zinc-500'), 'Name input must be borderless centered and slightly bigger (19px)');
  assert.ok(appSrc.includes('ref={avatarFullStageRef}'), 'Fullscreen circle crop viewer must support wheel zoom/drag/arrow pan');
  assert.ok(appSrc.includes('w-[min(50vh,60vw)] h-[min(50vh,60vw)]'), 'Fullscreen circle crop viewer must be somewhat smaller (50vh/60vw)');
  const fullAvatarStart = appSrc.indexOf('ref={avatarFullStageRef}');
  const fullAvatarEnd = appSrc.indexOf('{viewerUrl ? (', fullAvatarStart);
  const fullAvatarSlice = appSrc.slice(fullAvatarStart, fullAvatarEnd);
  assert.ok(!fullAvatarSlice.includes('title='), 'Fullscreen avatar preview must have no hover tooltip');
  assert.ok(fullAvatarSlice.includes('if (!viewerUrl) {\n                          lyricistAvatarInputRef.current?.click();'), 'Clicking empty fullscreen avatar circle must trigger Upload Image file picker');
  assert.ok(!appSrc.includes('Click Upload Picture below to add a profile picture'), 'Empty fullscreen avatar preview must have no hover tooltip');
  assert.ok(appSrc.includes("{avatarViewerTarget.avatar ? 'Change Image' : 'Upload Image'}"), 'Buttons must read Change Image / Upload Image');
  assert.ok(!appSrc.includes("'Upload Picture'") && !appSrc.includes("'Change Picture'"), 'Old Upload/Change Picture labels must be removed');
  assert.ok(appSrc.includes("avatarViewerTarget.avatar ? 'grid grid-cols-2 gap-2.5' : 'flex items-center'"), 'Change Image and Remove must be equal size in a 2-column grid');
  assert.ok(appSrc.includes("(avatarViewerTarget.isDraft ? lyricistNameDraft.trim() : avatarViewerTarget.name.trim()) ||"), 'Fullscreen preview must show entered Name and fall back to Lyricist only when blank');
  assert.ok(appSrc.includes("avatarViewerTarget ? 'invisible pointer-events-none' : ''"), 'Underlying Lyricist modal card must be hidden during fullscreen preview so nothing bleeds through');
  assert.ok(appSrc.includes("avatarViewerOpenRef.current && avatarViewerHasImageRef.current"), 'Pressing Enter after uploading an image must lock changes in and close fullscreen preview');
  assert.ok(appSrc.includes('data-avatar-action="reset"') && !appSrc.includes('>Reset Crop<') && !appSrc.includes('Reset Crop'), 'Reset Crop button must be renamed Reset');
  assert.ok(appSrc.includes('h-7 px-3 leading-none rounded-full border border-zinc-700 bg-[#1f1f24] hover:border-zinc-500 text-[11px] font-semibold text-zinc-200 inline-flex items-center justify-center cursor-pointer'), 'Reset button text must be directly centered inside button');
  assert.ok(appSrc.includes("'w-full h-10 rounded-full border border-zinc-700 bg-[#222228] text-zinc-200 hover:border-zinc-400 hover:text-white text-xs font-semibold inline-flex items-center justify-center cursor-pointer transition-colors'"), 'Change Image must share exact gray base styling with Remove and only highlight on hover');

  // Centered < back button SVG inside Lyricist modal circles
  assert.ok(appSrc.includes('<ChevronLeft className="w-4 h-4 block shrink-0" />'), 'Back button ChevronLeft must be block shrink-0 for exact centering');
  assert.ok(!winIndexHtml.includes('&lsaquo;'), 'Windows back buttons must use SVG chevron instead of off-center HTML entity');

  // Add or write new lyrics chooser + editable title + Song title placeholder + no standalone Upload .txt button
  assert.ok(appSrc.includes('<span>Upload .txt file(s)</span>'), 'Upload .txt file(s) option must live inside Add or write new lyrics chooser');
  assert.ok(!appSrc.includes('Upload .txt\n'), 'Standalone bottom Upload .txt button must be removed');
  assert.ok(appSrc.includes('key="add-lyrics-title-input"'), 'Add lyrics view must provide editable song title input');
  assert.ok(appSrc.includes('placeholder="Song title"'), 'Add lyrics title placeholder must read Song title');
  assert.ok(!appSrc.includes('placeholder="Title (song title)"'), 'Old Title (song title) placeholder must be removed');

  // Empty fullscreen circle keeps border-2 outline & dark fill without .no-btn-box-hover stripping it
  assert.ok(appSrc.includes('avatar-circle-stage relative aspect-square w-[min(50vh,60vw)] h-[min(50vh,60vw)]'), 'Fullscreen avatar circle must use avatar-circle-stage so border-2 outline displays when empty');
  assert.ok(!fullAvatarSlice.includes('no-btn-box-hover'), 'Fullscreen avatar circle must not use no-btn-box-hover (which strips border and background)');

  // Layering above File/Edit/Options/Setup/Help + Rhyme Zone bars (zIndex: 9999/10000) & updated placeholders/counter
  assert.ok(appSrc.includes('className="fixed inset-0 z-[10020] bg-black/75 flex items-center justify-center p-3"'), 'Lyricist modal must render above top menu & Rhyme Zone bars');
  assert.ok(appSrc.includes('className="fixed inset-0 z-[10030] bg-black flex flex-col items-center justify-between px-6 py-6 sm:py-9"'), 'Fullscreen profile picture preview must separate header upward and buttons downward with breathing room');
  assert.ok(appSrc.includes('placeholder="Name"'), 'Name input placeholder must read Name');
  assert.ok(appSrc.includes('placeholder="Describe how this Lyricist thinks, speaks, writes etc..."'), 'Personality textarea placeholder must match exact wording');
  assert.ok(winIndexHtml.includes('placeholder="Name"'), 'Windows Name input placeholder must read Name');
  assert.ok(winIndexHtml.includes('placeholder="Describe how this Lyricist thinks, speaks, writes etc..."'), 'Windows Personality placeholder must match exact wording');
  assert.ok(winIndexHtml.includes('>0 characters</span>'), 'Windows default counter must read 0 characters');
  console.log('PASS: Active Lyricist no tooltips, fixed form X highlight/exit, half-size list X, + circle hover match, Applied without x, Enter lock on fullscreen preview, Reset, opaque backdrop, gray Change Image, restored empty circle outline & breathing room');
}

(async () => {
  testTooltipsAndHighlights();
  testLyricistModalUiContracts();
  testFileDetectionAndCounter();
  testRefinedProfileAndActiveChipContracts();
  await testBundleRoundTripAndMultimodalContext();
  console.log('ALL LYRICIST PROFILE & UI POLISH TESTS PASSED');
})();
