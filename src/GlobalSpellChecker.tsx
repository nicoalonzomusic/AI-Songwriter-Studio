import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { ChevronRight } from 'lucide-react';
import {
  AiSpellCacheEntry,
  CUSTOM_DICTIONARY_STORAGE_KEY,
  WordSpanAtOffset,
  addWordToCustomDictionary,
  extractWordAtPosition,
  findLocalCorrectionAndSuggestions,
  isWordInCustomDictionary,
  loadCustomDictionaryFromStorage,
  normalizeDictionaryKey,
  scanTextMisspellings,
  shouldSkipSpellToken,
} from './spellcheckEngine';

export interface GlobalSpellCheckerHandle {
  openSubmenuFromTrigger: (
    anchorRect: DOMRect,
    el: HTMLTextAreaElement | HTMLInputElement,
    clientX: number,
    clientY: number
  ) => void;
  scheduleHideSubmenu: () => void;
  cancelHideSubmenu: () => void;
  closeAllMenus: () => void;
  refreshUnderlines: () => void;
}

interface GlobalSpellCheckerProps {
  spellEnabled: boolean;
  onToggleSpellEnabled: (next: boolean) => void;
  ignoredWords?: string[];
  onIgnoreWord?: (normalizedWord: string) => void;
  onAddDictionaryWord?: (normalizedWord: string) => void;
  onBeforeMutateElement?: (el: HTMLTextAreaElement | HTMLInputElement) => void;
  onCloseExternalMenus?: () => void;
}

interface GlobalMenuState {
  x: number;
  y: number;
  el: HTMLTextAreaElement | HTMLInputElement;
  selStart: number;
  selEnd: number;
  hasSelection: boolean;
  wordSpan: WordSpanAtOffset | null;
}

interface SubmenuState {
  x: number;
  y: number;
  el: HTMLTextAreaElement | HTMLInputElement;
  wordSpan: WordSpanAtOffset | null;
  suggestions: string[];
  isMisspelled: boolean;
}

const MIRROR_PROPS: Array<keyof CSSStyleDeclaration> = [
  'boxSizing',
  'fontFamily',
  'fontSize',
  'fontWeight',
  'fontStyle',
  'fontVariant',
  'letterSpacing',
  'wordSpacing',
  'textTransform',
  'textIndent',
  'lineHeight',
  'paddingTop',
  'paddingRight',
  'paddingBottom',
  'paddingLeft',
  'borderTopWidth',
  'borderRightWidth',
  'borderBottomWidth',
  'borderLeftWidth',
  'textAlign',
  'tabSize',
];

function isEligibleTextElement(node: EventTarget | Element | null): node is HTMLTextAreaElement | HTMLInputElement {
  if (!node || !(node instanceof HTMLElement)) return false;
  const tag = node.tagName.toUpperCase();
  if ((node as HTMLInputElement).disabled || (node as HTMLInputElement).readOnly) return false;
  if (node.dataset.noAutocorrect === 'true') return false;
  if (tag === 'TEXTAREA') return true;
  if (tag === 'INPUT') {
    const tp = String((node as HTMLInputElement).type || 'text').toLowerCase();
    return tp === 'text' || tp === 'search' || tp === 'url' || tp === 'email' || tp === '';
  }
  return false;
}

function matchReplacementCase(original: string, target: string): string {
  if (!original || !target) return target;
  if (original.length >= 2 && original === original.toUpperCase() && /[A-Z]/.test(original)) {
    return target.toUpperCase();
  }
  if (/^[A-Z]/.test(original) && target[0] && target[0] === target[0].toLowerCase()) {
    return target[0].toUpperCase() + target.slice(1);
  }
  return target;
}

function setReactElementValueAndCaret(
  el: HTMLTextAreaElement | HTMLInputElement,
  nextValue: string,
  caretStart: number,
  caretEnd = caretStart,
  onBeforeMutate?: (el: HTMLTextAreaElement | HTMLInputElement) => void
) {
  onBeforeMutate?.(el);
  const proto =
    el instanceof HTMLTextAreaElement
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
  const desc = Object.getOwnPropertyDescriptor(proto, 'value');
  if (desc && typeof desc.set === 'function') {
    desc.set.call(el, nextValue);
  } else {
    el.value = nextValue;
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
  const restoreCaret = () => {
    if (!document.body.contains(el)) return;
    if (document.activeElement !== el) {
      el.focus();
    }
    if (typeof el.setSelectionRange === 'function' && Number.isFinite(caretStart)) {
      try {
        el.setSelectionRange(caretStart, caretEnd);
      } catch {}
    }
  };
  restoreCaret();
  window.requestAnimationFrame(restoreCaret);
}

export const GlobalSpellChecker = forwardRef<GlobalSpellCheckerHandle, GlobalSpellCheckerProps>(
  (
    {
      spellEnabled,
      onToggleSpellEnabled,
      ignoredWords,
      onIgnoreWord,
      onAddDictionaryWord,
      onBeforeMutateElement,
      onCloseExternalMenus,
    },
    ref
  ) => {
    const [globalMenu, setGlobalMenu] = useState<GlobalMenuState | null>(null);
    const [submenu, setSubmenu] = useState<SubmenuState | null>(null);

    const spellEnabledRef = useRef(spellEnabled);
    spellEnabledRef.current = spellEnabled;
    const onIgnoreWordRef = useRef(onIgnoreWord);
    onIgnoreWordRef.current = onIgnoreWord;
    const onAddDictionaryWordRef = useRef(onAddDictionaryWord);
    onAddDictionaryWordRef.current = onAddDictionaryWord;
    const onBeforeMutateRef = useRef(onBeforeMutateElement);
    onBeforeMutateRef.current = onBeforeMutateElement;
    const onCloseExternalRef = useRef(onCloseExternalMenus);
    onCloseExternalRef.current = onCloseExternalMenus;

    const localIgnoredSetRef = useRef<Set<string>>(new Set());
    const ignoredPropSetRef = useRef<Set<string>>(new Set());
    ignoredPropSetRef.current = new Set(
      (ignoredWords || []).map((w) => normalizeDictionaryKey(w)).filter(Boolean)
    );
    const getEffectiveIgnoredSet = useCallback((): Set<string> => {
      if (onIgnoreWordRef.current) {
        return ignoredPropSetRef.current;
      }
      const combined = new Set<string>(ignoredPropSetRef.current);
      localIgnoredSetRef.current.forEach((w) => combined.add(w));
      return combined;
    }, []);

    const aiCacheRef = useRef<Map<string, AiSpellCacheEntry>>(new Map());
    const prevValueMapRef = useRef<WeakMap<HTMLElement, string>>(new WeakMap());
    const overlayRootRef = useRef<HTMLDivElement | null>(null);
    const mirrorElRef = useRef<HTMLDivElement | null>(null);
    const hoverCloseTimerRef = useRef<number>(0);
    const suggestAbortRef = useRef<AbortController | null>(null);
    const bgTimerRef = useRef<number>(0);
    const queuedWordsRef = useRef<Set<string>>(new Set());
    const queuedTextRef = useRef<string>('');
    const rafRef = useRef<number>(0);
    const globalMenuElRef = useRef<HTMLDivElement | null>(null);
    const submenuElRef = useRef<HTMLDivElement | null>(null);

    const ensureMirror = useCallback((): HTMLDivElement => {
      if (mirrorElRef.current && document.body.contains(mirrorElRef.current)) {
        return mirrorElRef.current;
      }
      const div = document.createElement('div');
      div.setAttribute('aria-hidden', 'true');
      div.style.position = 'fixed';
      div.style.left = '-99999px';
      div.style.top = '-99999px';
      div.style.visibility = 'hidden';
      div.style.pointerEvents = 'none';
      div.style.overflow = 'hidden';
      div.style.margin = '0';
      div.style.background = 'transparent';
      div.style.borderStyle = 'solid';
      div.style.borderColor = 'transparent';
      document.body.appendChild(div);
      mirrorElRef.current = div;
      return div;
    }, []);

    const syncMirrorBox = useCallback(
      (el: HTMLTextAreaElement | HTMLInputElement) => {
        const cs = window.getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        const mir = ensureMirror();
        for (const prop of MIRROR_PROPS) {
          (mir.style as any)[prop] = (cs as any)[prop];
        }
        const isInput = el instanceof HTMLInputElement;
        mir.style.width = `${rect.width}px`;
        mir.style.height = `${rect.height}px`;
        mir.style.whiteSpace = isInput ? 'pre' : cs.whiteSpace || 'pre-wrap';
        mir.style.wordBreak = isInput ? 'normal' : cs.wordBreak || 'break-word';
        mir.style.overflowWrap = isInput ? 'normal' : cs.overflowWrap || 'break-word';
        mir.style.left = `${rect.left}px`;
        mir.style.top = `${rect.top}px`;
        return { mir, rect, cs };
      },
      [ensureMirror]
    );

    const resolveCharOffsetAtPoint = useCallback(
      (el: HTMLTextAreaElement | HTMLInputElement, clientX: number, clientY: number): number => {
        const text = String(el.value || '');
        if (!text) return 0;
        try {
          const { mir } = syncMirrorBox(el);
          mir.textContent = text;
          mir.scrollTop = el.scrollTop || 0;
          mir.scrollLeft = el.scrollLeft || 0;
          const node = mir.firstChild;
          if (node && node.nodeType === Node.TEXT_NODE) {
            const range = document.createRange();
            let loApprox = 0;
            let hiApprox = text.length;
            if (text.length > 160) {
              const step = Math.max(1, Math.floor(text.length / 80));
              for (let idx = 0; idx < text.length; idx += step) {
                range.setStart(node, idx);
                range.setEnd(node, Math.min(text.length, idx + 1));
                const r = range.getBoundingClientRect();
                if (r && r.height > 0 && clientY >= r.top - 12 && clientY <= r.bottom + 12) {
                  loApprox = Math.max(0, idx - step);
                  hiApprox = Math.min(text.length, idx + step * 2);
                  break;
                }
              }
            }
            let bestIdx = -1;
            let bestDist = Infinity;
            for (let i = loApprox; i < hiApprox; i++) {
              range.setStart(node, i);
              range.setEnd(node, i + 1);
              const rects = range.getClientRects();
              for (let j = 0; j < rects.length; j++) {
                const r = rects[j];
                if (r.width === 0 && r.height === 0) continue;
                const dx = clientX < r.left ? r.left - clientX : clientX > r.right ? clientX - r.right : 0;
                const dy = clientY < r.top ? r.top - clientY : clientY > r.bottom ? clientY - r.bottom : 0;
                if (dx === 0 && dy === 0) return i;
                const dist = dx + dy * 4;
                if (dist < bestDist) {
                  bestDist = dist;
                  bestIdx = i;
                }
              }
            }
            if (bestIdx >= 0 && bestDist < 28) return bestIdx;
          }
        } catch {}
        return Number.isFinite(el.selectionStart) ? Number(el.selectionStart) : 0;
      },
      [syncMirrorBox]
    );

    const queueAiBackgroundCheck = useCallback((words: string[], sampleText: string, scheduleFn: () => void) => {
      words.forEach((w) => queuedWordsRef.current.add(w));
      if (sampleText) queuedTextRef.current = sampleText;
      window.clearTimeout(bgTimerRef.current);
      bgTimerRef.current = window.setTimeout(async () => {
        const batch = Array.from(queuedWordsRef.current).slice(0, 14);
        queuedWordsRef.current.clear();
        if (!batch.length || !spellEnabledRef.current) return;
        try {
          const resp = await fetch('/api/preview/spellcheck', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              mode: 'check',
              text: queuedTextRef.current,
              wordsToCheck: batch,
            }),
          });
          if (!resp.ok) return;
          const data = await resp.json();
          if (Array.isArray(data.validWords)) {
            data.validWords.forEach((w: string) => {
              const key = String(w || '').replace(/’/g, "'").toLowerCase();
              if (key) aiCacheRef.current.set(key, { isValid: true, updatedAt: Date.now() });
            });
          }
          if (Array.isArray(data.misspelled)) {
            const effIgnored = getEffectiveIgnoredSet();
            data.misspelled.forEach((m: any) => {
              if (!m?.word) return;
              const key = normalizeDictionaryKey(String(m.word));
              if (!key || effIgnored.has(key) || isWordInCustomDictionary(key)) return;
              aiCacheRef.current.set(key, {
                isValid: false,
                autoCorrect: m.autoCorrect || null,
                suggestions: Array.isArray(m.suggestions) ? m.suggestions : [],
                updatedAt: Date.now(),
              });
            });
          }
          scheduleFn();
        } catch {}
      }, 420);
    }, [getEffectiveIgnoredSet]);

    const renderUnderlinesNow = useCallback(() => {
      const root = overlayRootRef.current;
      if (!root) return;
      if (!spellEnabledRef.current) {
        root.innerHTML = '';
        return;
      }
      const nodes = document.querySelectorAll('textarea, input');
      const frag = document.createDocumentFragment();
      const pendingAiWords: string[] = [];
      let sampleText = '';
      const effIgnored = getEffectiveIgnoredSet();

      nodes.forEach((node) => {
        if (!isEligibleTextElement(node)) return;
        if (node.spellcheck !== false) node.spellcheck = false;
        const val = String(node.value || '');
        if (!val.trim()) return;
        const rect = node.getBoundingClientRect();
        if (rect.width < 16 || rect.height < 12) return;
        if (rect.bottom < 0 || rect.top > window.innerHeight || rect.right < 0 || rect.left > window.innerWidth) return;
        const cs = window.getComputedStyle(node);
        if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return;

        // Prevent background input underlines bleeding above covering dialog/modal overlays
        if (typeof document.elementFromPoint === 'function') {
          const cx = Math.min(window.innerWidth - 2, Math.max(2, rect.left + rect.width * 0.5));
          const cy = Math.min(window.innerHeight - 2, Math.max(2, rect.top + Math.min(rect.height * 0.5, 18)));
          const topHit = document.elementFromPoint(cx, cy);
          if (topHit && topHit !== node && !node.contains(topHit)) {
            const modalOverlay = topHit.closest('[role="dialog"], [aria-modal="true"], .fixed.inset-0');
            if (modalOverlay && !modalOverlay.contains(node)) {
              return;
            }
          }
        }

        const spans = scanTextMisspellings(val, aiCacheRef.current, effIgnored);
        if (spans.length === 0) return;

        for (const sp of spans) {
          const key = normalizeDictionaryKey(sp.word);
          if (!aiCacheRef.current.has(key) && pendingAiWords.length < 14) {
            pendingAiWords.push(sp.word);
          }
        }
        if (!sampleText) sampleText = val.slice(0, 1400);

        const { mir } = syncMirrorBox(node);
        mir.innerHTML = '';
        let cursor = 0;
        const spanEls: HTMLSpanElement[] = [];
        for (const sp of spans) {
          if (sp.start > cursor) {
            mir.appendChild(document.createTextNode(val.slice(cursor, sp.start)));
          }
          const mk = document.createElement('span');
          mk.textContent = val.slice(sp.start, sp.end);
          mir.appendChild(mk);
          spanEls.push(mk);
          cursor = sp.end;
        }
        if (cursor < val.length) {
          mir.appendChild(document.createTextNode(val.slice(cursor)));
        }
        mir.scrollTop = node.scrollTop || 0;
        mir.scrollLeft = node.scrollLeft || 0;

        const padLeft = parseFloat(cs.paddingLeft) || 0;
        const padRight = parseFloat(cs.paddingRight) || 0;
        const bTop = parseFloat(cs.borderTopWidth) || 0;
        const bLeft = parseFloat(cs.borderLeftWidth) || 0;
        const bRight = parseFloat(cs.borderRightWidth) || 0;
        const bBottom = parseFloat(cs.borderBottomWidth) || 0;

        const clipLeft = rect.left + bLeft + Math.min(padLeft, 4);
        const clipTop = rect.top + bTop;
        const clipWidth = Math.max(0, rect.width - bLeft - bRight - Math.min(padLeft + padRight, 6));
        const clipHeight = Math.max(0, rect.height - bTop - bBottom);
        if (clipWidth <= 4 || clipHeight <= 4) return;

        const clipBox = document.createElement('div');
        clipBox.style.position = 'fixed';
        clipBox.style.left = `${clipLeft}px`;
        clipBox.style.top = `${clipTop}px`;
        clipBox.style.width = `${clipWidth}px`;
        clipBox.style.height = `${clipHeight}px`;
        clipBox.style.overflow = 'hidden';
        clipBox.style.pointerEvents = 'none';

        let count = 0;
        for (const mk of spanEls) {
          const rects = mk.getClientRects();
          for (let i = 0; i < rects.length; i++) {
            const r = rects[i];
            if (r.width < 3 || r.height < 4) continue;
            const relTop = r.bottom - clipTop - 2.5;
            const relLeft = r.left - clipLeft;
            if (relTop < -4 || relTop > clipHeight + 4) continue;
            const wave = document.createElement('span');
            wave.className = 'spell-wave-mark';
            wave.style.left = `${relLeft}px`;
            wave.style.top = `${relTop}px`;
            wave.style.width = `${r.width}px`;
            clipBox.appendChild(wave);
            count++;
          }
        }
        if (count > 0) {
          frag.appendChild(clipBox);
        }
      });

      root.innerHTML = '';
      root.appendChild(frag);

      if (pendingAiWords.length > 0) {
        queueAiBackgroundCheck(pendingAiWords, sampleText, () => {
          if (!rafRef.current) {
            rafRef.current = window.requestAnimationFrame(() => {
              rafRef.current = 0;
              renderUnderlinesNow();
            });
          }
        });
      }
    }, [getEffectiveIgnoredSet, queueAiBackgroundCheck, syncMirrorBox]);

    const scheduleRedraw = useCallback(() => {
      if (rafRef.current) return;
      rafRef.current = window.requestAnimationFrame(() => {
        rafRef.current = 0;
        renderUnderlinesNow();
      });
    }, [renderUnderlinesNow]);

    useEffect(() => {
      scheduleRedraw();
    }, [spellEnabled, ignoredWords, scheduleRedraw]);

    useEffect(() => {
      const onStorage = (e: StorageEvent) => {
        if (e.key === CUSTOM_DICTIONARY_STORAGE_KEY) {
          loadCustomDictionaryFromStorage();
          scheduleRedraw();
        }
      };
      window.addEventListener('storage', onStorage);
      return () => window.removeEventListener('storage', onStorage);
    }, [scheduleRedraw]);

    const closeAllMenus = useCallback(() => {
      setGlobalMenu(null);
      setSubmenu(null);
      window.clearTimeout(hoverCloseTimerRef.current);
      if (suggestAbortRef.current) {
        try {
          suggestAbortRef.current.abort();
        } catch {}
        suggestAbortRef.current = null;
      }
    }, []);

    const scheduleHideSubmenu = useCallback(() => {
      window.clearTimeout(hoverCloseTimerRef.current);
      hoverCloseTimerRef.current = window.setTimeout(() => {
        setSubmenu(null);
      }, 220);
    }, []);

    const cancelHideSubmenu = useCallback(() => {
      window.clearTimeout(hoverCloseTimerRef.current);
    }, []);

    const isSpanCurrentlyUnderlined = useCallback(
      (el: HTMLTextAreaElement | HTMLInputElement, wordSpan: WordSpanAtOffset | null): boolean => {
        if (!spellEnabledRef.current || !wordSpan || !wordSpan.word.trim()) return false;
        const val = String(el.value || '');
        const spans = scanTextMisspellings(val, aiCacheRef.current, getEffectiveIgnoredSet());
        return spans.some(
          (sp) =>
            (sp.start === wordSpan.start && sp.end === wordSpan.end) ||
            (sp.start < wordSpan.end && sp.end > wordSpan.start)
        );
      },
      [getEffectiveIgnoredSet]
    );

    const openSubmenuForTarget = useCallback(
      async (
        anchorRect: DOMRect,
        el: HTMLTextAreaElement | HTMLInputElement,
        wordSpan: WordSpanAtOffset | null
      ) => {
        cancelHideSubmenu();
        const isMisspelled = isSpanCurrentlyUnderlined(el, wordSpan);
        let initialSugs: string[] = [];
        if (wordSpan) {
          const low = normalizeDictionaryKey(wordSpan.word);
          const cached = aiCacheRef.current.get(low);
          if (cached?.suggestions?.length) {
            initialSugs = cached.suggestions.map((w) => matchReplacementCase(wordSpan.word, w));
          } else {
            initialSugs = findLocalCorrectionAndSuggestions(
              wordSpan.word,
              wordSpan.contextBefore,
              wordSpan.contextAfter,
              6
            ).suggestions;
          }
        }

        const estW = 212;
        const extraRowsHeight = isMisspelled ? 76 : 0;
        const estH = Math.min(
          window.innerHeight - 16,
          Math.max(104, (initialSugs.length || 1) * 30 + 54 + extraRowsHeight)
        );
        let x = anchorRect.right + 4;
        if (x + estW > window.innerWidth - 8) {
          const leftCandidate = anchorRect.left - estW - 4;
          x = leftCandidate >= 8 ? leftCandidate : Math.max(8, window.innerWidth - estW - 8);
        }
        let y = anchorRect.top - 4;
        if (y + estH > window.innerHeight - 8) {
          y = Math.max(8, window.innerHeight - estH - 8);
        }

        setSubmenu({
          x,
          y,
          el,
          wordSpan,
          suggestions: initialSugs,
          isMisspelled,
        });

        if (wordSpan) {
          if (suggestAbortRef.current) {
            try {
              suggestAbortRef.current.abort();
            } catch {}
          }
          const ctrl = new AbortController();
          suggestAbortRef.current = ctrl;
          try {
            const resp = await fetch('/api/preview/spellcheck', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              signal: ctrl.signal,
              body: JSON.stringify({
                mode: 'suggest',
                text: String(el.value || '').slice(0, 1800),
                cursorWord: wordSpan.word,
                contextBefore: wordSpan.contextBefore,
                contextAfter: wordSpan.contextAfter,
              }),
            });
            if (!resp.ok || ctrl.signal.aborted) return;
            const data = await resp.json();
            const aiList: string[] = Array.isArray(data.cursorSuggestions) ? data.cursorSuggestions : [];
            const lowWord = normalizeDictionaryKey(wordSpan.word);
            if (isWordInCustomDictionary(lowWord) || getEffectiveIgnoredSet().has(lowWord)) return;
            if (aiList.length > 0) {
              const merged: string[] = [];
              const seen = new Set<string>();
              for (const raw of [...aiList, ...initialSugs]) {
                const c = matchReplacementCase(wordSpan.word, String(raw || '').trim());
                if (c && !seen.has(c.toLowerCase()) && c.toLowerCase() !== wordSpan.word.toLowerCase()) {
                  seen.add(c.toLowerCase());
                  merged.push(c);
                }
              }
              if (merged.length > 0 && !ctrl.signal.aborted) {
                aiCacheRef.current.set(lowWord, {
                  isValid: !isMisspelled,
                  autoCorrect: isMisspelled ? data.cursorAutoCorrect || null : null,
                  suggestions: merged,
                  updatedAt: Date.now(),
                });
                setSubmenu((prev) =>
                  prev && prev.el === el && prev.wordSpan?.word === wordSpan.word
                    ? { ...prev, suggestions: merged.slice(0, 7) }
                    : prev
                );
              }
            }
          } catch {}
        }
      },
      [cancelHideSubmenu, getEffectiveIgnoredSet, isSpanCurrentlyUnderlined]
    );

    useImperativeHandle(
      ref,
      () => ({
        openSubmenuFromTrigger: (anchorRect, el, clientX, clientY) => {
          const off = resolveCharOffsetAtPoint(el, clientX, clientY);
          const span = extractWordAtPosition(String(el.value || ''), off);
          void openSubmenuForTarget(anchorRect, el, span);
        },
        scheduleHideSubmenu,
        cancelHideSubmenu,
        closeAllMenus,
        refreshUnderlines: scheduleRedraw,
      }),
      [
        resolveCharOffsetAtPoint,
        openSubmenuForTarget,
        scheduleHideSubmenu,
        cancelHideSubmenu,
        closeAllMenus,
        scheduleRedraw,
      ]
    );

    // Global capture listeners: autocorrect, context menu, scroll/resize redraw, and mutation tracking
    useEffect(() => {
      const handleFocusIn = (e: FocusEvent) => {
        const el = e.target;
        if (!isEligibleTextElement(el)) return;
        el.spellcheck = false;
        prevValueMapRef.current.set(el, String(el.value || ''));
        scheduleRedraw();
      };

      const handleInput = (e: Event) => {
        const el = e.target;
        if (!isEligibleTextElement(el)) return;
        if (el.spellcheck !== false) el.spellcheck = false;
        const nextText = String(el.value || '');
        const prevText = prevValueMapRef.current.has(el) ? prevValueMapRef.current.get(el) || '' : '';
        prevValueMapRef.current.set(el, nextText);

        if (spellEnabledRef.current && nextText.length > prevText.length && nextText.length - prevText.length <= 2) {
          const caret = Number.isFinite(el.selectionStart) ? Number(el.selectionStart) : nextText.length;
          if (caret > 1) {
            const boundary = nextText[caret - 1];
            if (boundary && /^[\s.,!?;:]$/.test(boundary)) {
              const span = extractWordAtPosition(nextText, caret - 2);
              if (span && span.end === caret - 1 && !shouldSkipSpellToken(span.word, nextText, span.start, span.end)) {
                const low = normalizeDictionaryKey(span.word);
                if (!getEffectiveIgnoredSet().has(low) && !isWordInCustomDictionary(low)) {
                  const cached = aiCacheRef.current.get(low);
                  let replacement: string | null = null;
                  if (!cached?.isValid) {
                    if (cached?.autoCorrect && cached.autoCorrect.toLowerCase() !== low) {
                      replacement = matchReplacementCase(span.word, cached.autoCorrect);
                    } else {
                      const local = findLocalCorrectionAndSuggestions(
                        span.word,
                        span.contextBefore,
                        span.contextAfter,
                        5
                      );
                      if (local.autoCorrect && local.autoCorrect.toLowerCase() !== low) {
                        replacement = local.autoCorrect;
                      }
                    }
                  }
                  if (replacement && replacement !== span.word) {
                    const updated = nextText.slice(0, span.start) + replacement + nextText.slice(span.end);
                    const nextCaret = caret + (replacement.length - span.word.length);
                    prevValueMapRef.current.set(el, updated);
                    window.requestAnimationFrame(() => {
                      if (String(el.value || '') !== nextText) return;
                      setReactElementValueAndCaret(el, updated, nextCaret, nextCaret, onBeforeMutateRef.current);
                      scheduleRedraw();
                    });
                    return;
                  }
                }
              }
            }
          }
        }
        scheduleRedraw();
      };

      const handleContextMenuCapture = (e: MouseEvent) => {
        const el = e.target;
        if (!isEligibleTextElement(el)) return;
        // Lyrics sheet textareas have their own rich menu in App.tsx with Spelling integrated at bottom
        if (el.dataset.lyricsSheetId) {
          setGlobalMenu(null);
          setSubmenu(null);
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        onCloseExternalRef.current?.();
        setSubmenu(null);

        const val = String(el.value || '');
        const clickOff = resolveCharOffsetAtPoint(el, e.clientX, e.clientY);
        const span = extractWordAtPosition(val, clickOff);
        const s0 = Number.isFinite(el.selectionStart) ? Number(el.selectionStart) : clickOff;
        const s1 = Number.isFinite(el.selectionEnd) ? Number(el.selectionEnd) : s0;
        const safeStart = Math.min(s0, s1);
        const safeEnd = Math.max(s0, s1);
        const menuW = 212;
        const menuH = 198;
        setGlobalMenu({
          x: Math.max(8, Math.min(e.clientX, window.innerWidth - menuW - 8)),
          y: Math.max(8, Math.min(e.clientY, window.innerHeight - menuH - 8)),
          el,
          selStart: safeStart,
          selEnd: safeEnd,
          hasSelection: safeEnd > safeStart,
          wordSpan: span,
        });
      };

      const handleDocClick = (e: MouseEvent) => {
        const tgt = e.target as Node | null;
        if (globalMenuElRef.current?.contains(tgt) || submenuElRef.current?.contains(tgt)) {
          return;
        }
        setGlobalMenu(null);
        setSubmenu(null);
      };

      const handleEsc = (e: KeyboardEvent) => {
        if (e.key === 'Escape') closeAllMenus();
      };

      document.addEventListener('focusin', handleFocusIn, true);
      document.addEventListener('input', handleInput, true);
      document.addEventListener('contextmenu', handleContextMenuCapture, true);
      document.addEventListener('click', handleDocClick);
      document.addEventListener('keydown', handleEsc);
      window.addEventListener('resize', scheduleRedraw);
      window.addEventListener('scroll', scheduleRedraw, true);

      const mo = new MutationObserver(() => scheduleRedraw());
      mo.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['class', 'style'],
      });
      scheduleRedraw();

      return () => {
        document.removeEventListener('focusin', handleFocusIn, true);
        document.removeEventListener('input', handleInput, true);
        document.removeEventListener('contextmenu', handleContextMenuCapture, true);
        document.removeEventListener('click', handleDocClick);
        document.removeEventListener('keydown', handleEsc);
        window.removeEventListener('resize', scheduleRedraw);
        window.removeEventListener('scroll', scheduleRedraw, true);
        mo.disconnect();
      };
    }, [closeAllMenus, resolveCharOffsetAtPoint, scheduleRedraw]);

    const applySuggestedReplacement = (suggestion: string) => {
      if (!submenu?.el || !submenu.wordSpan) {
        closeAllMenus();
        onCloseExternalRef.current?.();
        return;
      }
      const { el, wordSpan } = submenu;
      const curr = String(el.value || '');
      closeAllMenus();
      onCloseExternalRef.current?.();
      if (curr.slice(wordSpan.start, wordSpan.end) !== wordSpan.word) return;
      const nextVal = curr.slice(0, wordSpan.start) + suggestion + curr.slice(wordSpan.end);
      const caret = wordSpan.start + suggestion.length;
      prevValueMapRef.current.set(el, nextVal);
      setReactElementValueAndCaret(el, nextVal, caret, caret, onBeforeMutateRef.current);
      scheduleRedraw();
    };

    const handleIgnoreSpellingWord = () => {
      const word = submenu?.wordSpan?.word || '';
      const key = normalizeDictionaryKey(word);
      closeAllMenus();
      onCloseExternalRef.current?.();
      if (!key) return;
      localIgnoredSetRef.current.add(key);
      ignoredPropSetRef.current.add(key);
      onIgnoreWordRef.current?.(key);
      renderUnderlinesNow();
      scheduleRedraw();
    };

    const handleAddToDictionaryWord = () => {
      const word = submenu?.wordSpan?.word || '';
      const key = normalizeDictionaryKey(word);
      closeAllMenus();
      onCloseExternalRef.current?.();
      if (!key) return;
      addWordToCustomDictionary(key);
      aiCacheRef.current.set(key, { isValid: true, updatedAt: Date.now() });
      onAddDictionaryWordRef.current?.(key);
      renderUnderlinesNow();
      scheduleRedraw();
    };

    return (
      <>
        <div
          ref={overlayRootRef}
          aria-hidden="true"
          className="fixed inset-0 pointer-events-none z-[135] overflow-hidden"
        />

        {globalMenu && (
          <div
            ref={globalMenuElRef}
            onClick={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.preventDefault()}
            style={{ left: globalMenu.x, top: globalMenu.y }}
            role="menu"
            aria-label="Text editing actions"
            className="fixed z-[145] min-w-[208px] max-h-[calc(100dvh-16px)] overflow-y-auto bg-[#19191d] border border-zinc-700 rounded-xl p-1.5 shadow-2xl flex flex-col gap-0.5"
          >
            <button
              type="button"
              disabled={!globalMenu.hasSelection}
              onClick={async () => {
                const { el, selStart, selEnd, hasSelection } = globalMenu;
                closeAllMenus();
                if (!hasSelection) return;
                const curr = String(el.value || '');
                try {
                  if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(curr.slice(selStart, selEnd));
                } catch {}
                setReactElementValueAndCaret(
                  el,
                  curr.slice(0, selStart) + curr.slice(selEnd),
                  selStart,
                  selStart,
                  onBeforeMutateRef.current
                );
              }}
              className="text-left px-2.5 py-1.5 rounded text-xs text-zinc-200 hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
            >
              Cut
            </button>
            <button
              type="button"
              disabled={!globalMenu.hasSelection}
              onClick={async () => {
                const { el, selStart, selEnd, hasSelection } = globalMenu;
                closeAllMenus();
                if (!hasSelection) return;
                try {
                  if (navigator.clipboard?.writeText) {
                    await navigator.clipboard.writeText(String(el.value || '').slice(selStart, selEnd));
                  }
                } catch {}
                el.focus();
                el.setSelectionRange?.(selStart, selEnd);
              }}
              className="text-left px-2.5 py-1.5 rounded text-xs text-zinc-200 hover:bg-zinc-800 disabled:opacity-40 cursor-pointer"
            >
              Copy
            </button>
            <button
              type="button"
              onClick={async () => {
                const { el, selStart, selEnd } = globalMenu;
                closeAllMenus();
                let pasteText = '';
                try {
                  if (navigator.clipboard?.readText) pasteText = await navigator.clipboard.readText();
                } catch {}
                if (!pasteText) {
                  el.focus();
                  return;
                }
                const curr = String(el.value || '');
                const caret = selStart + pasteText.length;
                setReactElementValueAndCaret(
                  el,
                  curr.slice(0, selStart) + pasteText + curr.slice(selEnd),
                  caret,
                  caret,
                  onBeforeMutateRef.current
                );
              }}
              className="text-left px-2.5 py-1.5 rounded text-xs text-zinc-200 hover:bg-zinc-800 cursor-pointer"
            >
              Paste
            </button>
            <button
              type="button"
              onClick={() => {
                const { el } = globalMenu;
                closeAllMenus();
                el.focus();
                el.setSelectionRange?.(0, String(el.value || '').length);
              }}
              className="text-left px-2.5 py-1.5 rounded text-xs text-zinc-200 hover:bg-zinc-800 cursor-pointer"
            >
              Select all
            </button>
            <div className="h-px bg-zinc-800 my-1" />
            <button
              type="button"
              onMouseEnter={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                void openSubmenuForTarget(rect, globalMenu.el, globalMenu.wordSpan);
              }}
              onTouchStart={(e) => {
                cancelHideSubmenu();
                const rect = e.currentTarget.getBoundingClientRect();
                void openSubmenuForTarget(rect, globalMenu.el, globalMenu.wordSpan);
              }}
              onMouseLeave={scheduleHideSubmenu}
              onClick={(e) => {
                e.stopPropagation();
                const rect = e.currentTarget.getBoundingClientRect();
                void openSubmenuForTarget(rect, globalMenu.el, globalMenu.wordSpan);
              }}
              className="w-full text-left px-2.5 py-1.5 rounded text-xs text-zinc-200 hover:bg-zinc-800 flex items-center justify-between cursor-pointer"
            >
              <span>Spelling</span>
              <ChevronRight className="w-3.5 h-3.5 text-zinc-400" />
            </button>
          </div>
        )}

        {submenu && (
          <div
            ref={submenuElRef}
            onMouseEnter={cancelHideSubmenu}
            onMouseLeave={scheduleHideSubmenu}
            onTouchStart={cancelHideSubmenu}
            onClick={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.preventDefault()}
            style={{ left: submenu.x, top: submenu.y }}
            role="menu"
            aria-label="Spelling suggestions"
            className="fixed z-[150] min-w-[196px] max-w-[260px] max-h-[calc(100dvh-16px)] overflow-y-auto bg-[#19191d] border border-zinc-700 rounded-xl p-1.5 shadow-2xl flex flex-col gap-0.5"
          >
            {submenu.wordSpan && submenu.suggestions.length > 0 ? (
              submenu.suggestions.map((opt, idx) => (
                <button
                  key={`${opt}-${idx}`}
                  type="button"
                  onClick={() => applySuggestedReplacement(opt)}
                  className={`text-left px-2.5 py-1.5 rounded text-xs hover:bg-zinc-800 cursor-pointer ${
                    idx === 0 ? 'font-bold text-white' : 'text-zinc-200'
                  }`}
                >
                  {opt}
                </button>
              ))
            ) : submenu.wordSpan ? (
              <button
                type="button"
                disabled
                className="text-left px-2.5 py-1.5 rounded text-xs text-zinc-500 cursor-default"
              >
                No spelling suggestions
              </button>
            ) : (
              <button
                type="button"
                disabled
                className="text-left px-2.5 py-1.5 rounded text-xs text-zinc-500 cursor-default"
              >
                Right-click a word for suggestions
              </button>
            )}
            {submenu.wordSpan && submenu.isMisspelled && (
              <>
                <div className="h-px bg-zinc-800 my-1" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={handleIgnoreSpellingWord}
                  className="text-left px-2.5 py-1.5 rounded text-xs text-zinc-200 hover:bg-zinc-800 cursor-pointer"
                >
                  Ignore spelling
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={handleAddToDictionaryWord}
                  className="text-left px-2.5 py-1.5 rounded text-xs text-zinc-200 hover:bg-zinc-800 cursor-pointer"
                >
                  Add to dictionary
                </button>
              </>
            )}
            <div className="h-px bg-zinc-800 my-1" />
            <button
              type="button"
              onClick={() => {
                onToggleSpellEnabled(!spellEnabled);
                closeAllMenus();
                onCloseExternalRef.current?.();
              }}
              className="text-left px-2.5 py-1.5 rounded text-xs text-zinc-200 hover:bg-zinc-800 cursor-pointer"
            >
              {spellEnabled ? 'Turn off spell check' : 'Turn on spell check'}
            </button>
          </div>
        )}
      </>
    );
  }
);

GlobalSpellChecker.displayName = 'GlobalSpellChecker';
