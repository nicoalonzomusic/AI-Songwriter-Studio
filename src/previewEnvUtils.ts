export interface PreviewHostCheckInput {
  hostname?: string;
  referrer?: string;
  userAgent?: string;
  isDesktopFlag?: boolean;
  isIframe?: boolean;
}

/**
 * Returns true ONLY when running inside AI Studio, Antigravity, or a cloud/dev preview host.
 * Returns false when running as an installed desktop PC app (Electron / standalone local app).
 */
export function isDevEditorPreviewHost(input?: PreviewHostCheckInput): boolean {
  const win = typeof window !== 'undefined' ? (window as any) : null;
  const isDesktopFlag =
    input?.isDesktopFlag ??
    Boolean(win?.__SONGWRITER_DESKTOP__ || win?.songwriterDesktop?.isDesktop);
  if (isDesktopFlag) return false;

  const ua = (
    input?.userAgent ??
    (typeof navigator !== 'undefined' ? navigator.userAgent : '')
  ).toLowerCase();
  if (ua.includes('electron')) return false;

  const hostname = (
    input?.hostname ??
    (typeof window !== 'undefined' ? window.location.hostname : '')
  ).toLowerCase();
  const referrer = (
    input?.referrer ??
    (typeof document !== 'undefined' ? document.referrer : '')
  ).toLowerCase();

  let isIframe = input?.isIframe;
  if (isIframe === undefined) {
    if (typeof window !== 'undefined') {
      try {
        isIframe = window.self !== window.top;
      } catch {
        // Cross-origin iframe access throws SecurityError — indicates embedded preview frame
        isIframe = true;
      }
    } else {
      isIframe = false;
    }
  }

  const matchesPreviewDomain = (value: string): boolean => {
    if (!value) return false;
    return (
      value === 'aistudio.google.com' ||
      value.includes('aistudio.google.com') ||
      value.includes('ais-dev-') ||
      value.includes('ais-pre-') ||
      value.includes('antigravity') ||
      value.endsWith('.run.app') ||
      value.includes('.run.app')
    );
  };

  if (matchesPreviewDomain(hostname) || matchesPreviewDomain(referrer)) {
    return true;
  }

  if (isIframe) {
    return true;
  }

  return false;
}

/**
 * Cloud Preview warning strip appears ONLY when inside a preview host AND on
 * "Setup & Downloads" ('setup'), "Tests & Diagnostics" ('tests'), or "Source Files" ('files').
 */
export function shouldShowCloudPreviewStrip(
  activeTab: string,
  isPreviewHost: boolean
): boolean {
  if (!isPreviewHost) return false;
  return activeTab === 'setup' || activeTab === 'tests' || activeTab === 'files';
}

let lastTrackedClipboardText = '';

export function recordTrackedClipboardText(text: string): void {
  if (typeof text === 'string') {
    lastTrackedClipboardText = text;
  }
}

export function getTrackedClipboardText(): string {
  return lastTrackedClipboardText;
}

/**
 * Cross-app clipboard write (Electron native OS clipboard -> Async Clipboard API -> execCommand fallback).
 * Works across Windows PC, installed Electron app, Android / Samsung DeX, AI Studio, and Antigravity.
 */
export async function writeUniversalClipboard(
  text: string,
  focusRestoreEl?: HTMLInputElement | HTMLTextAreaElement | null
): Promise<boolean> {
  const str = typeof text === 'string' ? text : String(text ?? '');
  recordTrackedClipboardText(str);

  const win = typeof window !== 'undefined' ? (window as any) : null;
  let wroteOs = false;

  // 1. Electron native OS clipboard bridge (installed PC app)
  try {
    if (win?.songwriterDesktop && typeof win.songwriterDesktop.writeClipboardText === 'function') {
      const ok = await win.songwriterDesktop.writeClipboardText(str);
      if (ok !== false) wroteOs = true;
    }
  } catch {}

  if (wroteOs) return true;

  // 2. Modern Async Clipboard API (PC Chrome/Edge, Android/Samsung DeX Chrome, AI Studio/Antigravity)
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(str);
      return true;
    }
  } catch {}

  // 3. Reliable hidden-textarea execCommand('copy') fallback (sandboxed iframes / DeX WebViews)
  if (typeof document !== 'undefined' && document.body) {
    try {
      const activeBefore = document.activeElement as HTMLElement | null;
      const sel = typeof window !== 'undefined' ? window.getSelection() : null;
      const savedRanges: Range[] = [];
      if (sel && sel.rangeCount > 0) {
        for (let i = 0; i < sel.rangeCount; i++) {
          savedRanges.push(sel.getRangeAt(i).cloneRange());
        }
      }
      const helper = document.createElement('textarea');
      helper.value = str;
      helper.setAttribute('readonly', 'true');
      helper.style.position = 'fixed';
      helper.style.left = '0';
      helper.style.top = '0';
      helper.style.width = '1px';
      helper.style.height = '1px';
      helper.style.padding = '0';
      helper.style.border = 'none';
      helper.style.outline = 'none';
      helper.style.opacity = '0.01';
      helper.style.fontSize = '16px';
      document.body.appendChild(helper);
      helper.focus({ preventScroll: true } as any);
      helper.select();
      helper.setSelectionRange(0, str.length);
      const copied = document.execCommand('copy');
      document.body.removeChild(helper);
      if (focusRestoreEl && typeof focusRestoreEl.focus === 'function') {
        focusRestoreEl.focus({ preventScroll: true } as any);
      } else if (activeBefore && typeof activeBefore.focus === 'function') {
        activeBefore.focus({ preventScroll: true } as any);
      }
      if (sel && savedRanges.length > 0) {
        sel.removeAllRanges();
        savedRanges.forEach((r) => {
          try {
            sel.addRange(r);
          } catch {}
        });
      }
      if (copied) return true;
    } catch {}
  }

  return false;
}

export interface UniversalClipboardReadResult {
  text: string;
  source: 'desktop' | 'browser' | 'internal' | 'blocked' | 'none';
}

/**
 * Cross-app clipboard read (Electron native OS clipboard -> Async Clipboard API -> internal fallback).
 *
 * CRITICAL FIX for PC, Samsung DeX (Android), AI Studio, and Antigravity:
 * When the OS / browser clipboard API succeeds, we ALWAYS return its exact latest text
 * (never overriding fresh external text from Notepad Free / another app with stale internal text).
 * If a sandboxed iframe blocks programmatic clipboard-read (`blocked`), the caller can open
 * a focused native Paste capture box so the user's exact OS clipboard text pastes with 100% accuracy.
 */
export async function readUniversalClipboard(
  internalFallback?: string
): Promise<UniversalClipboardReadResult> {
  const win = typeof window !== 'undefined' ? (window as any) : null;

  // 1. Electron native OS clipboard bridge (installed PC app — zero permission prompts, always exact OS text)
  try {
    if (win?.songwriterDesktop && typeof win.songwriterDesktop.readClipboardText === 'function') {
      const txt = await win.songwriterDesktop.readClipboardText();
      if (typeof txt === 'string') {
        if (txt.length > 0) {
          recordTrackedClipboardText(txt);
          return { text: txt, source: 'desktop' };
        }
        return { text: '', source: 'none' };
      }
    }
  } catch {}

  // 2. Modern Async Clipboard API (reads latest text copied from ANY app on PC / Android / Samsung DeX)
  let browserApiAttempted = false;
  let browserApiBlocked = false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
      browserApiAttempted = true;
      const txt = await navigator.clipboard.readText();
      if (typeof txt === 'string') {
        if (txt.length > 0) {
          recordTrackedClipboardText(txt);
          return { text: txt, source: 'browser' };
        }
        return { text: '', source: 'none' };
      }
    }
  } catch {
    browserApiBlocked = true;
  }

  // 3. When iframe / WebView policy blocks programmatic clipboard-read, report 'blocked'
  //    so UI opens native paste capture instead of silently pasting stale internal text!
  if (browserApiBlocked || !browserApiAttempted) {
    const fallback = internalFallback || lastTrackedClipboardText || '';
    if (browserApiBlocked) {
      return { text: fallback, source: 'blocked' };
    }
    if (fallback) {
      return { text: fallback, source: 'internal' };
    }
    return { text: '', source: 'blocked' };
  }

  return { text: '', source: 'none' };
}

/**
 * Helper to apply text replacement cleanly into a React-controlled <input> or <textarea>.
 */
export function replaceControlledInputText(
  el: HTMLInputElement | HTMLTextAreaElement,
  selStart: number,
  selEnd: number,
  insertText: string
): number {
  const s = Math.max(0, Math.min(selStart, el.value.length));
  const e = Math.max(s, Math.min(selEnd, el.value.length));
  const nextVal = el.value.slice(0, s) + insertText + el.value.slice(e);
  const proto =
    typeof HTMLTextAreaElement !== 'undefined' && el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) {
    setter.call(el, nextVal);
  } else {
    el.value = nextVal;
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
  const caret = s + insertText.length;
  requestAnimationFrame(() => {
    el.focus();
    try {
      el.setSelectionRange(caret, caret);
    } catch {}
  });
  return caret;
}
