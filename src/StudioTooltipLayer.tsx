import React, { useEffect, useRef } from 'react';

const HOVER_DELAY_MS = 180;
const TOOLTIP_GAP_PX = 8;
const VIEWPORT_PAD_PX = 8;

/**
 * Lightweight, app-wide dark hover tooltip overlay.
 * - Reads `data-tooltip` or `title` from the nearest hovered element.
 * - Temporarily stashes native `title` to avoid slow double OS popups, restoring on leave/unmount.
 * - Watches `title` / `data-tooltip` mutations on the hovered element so toggle buttons
 *   (e.g. "Temporary chat" <-> "Turn off temporary chat") update live immediately on click.
 */
export const StudioTooltipLayer: React.FC = () => {
  const tipRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const tipEl = tipRef.current;
    if (!tipEl || typeof document === 'undefined') return;

    let activeTarget: HTMLElement | null = null;
    let showTimer: number | null = null;
    let observer: MutationObserver | null = null;
    let isVisible = false;

    const clearTimer = () => {
      if (showTimer !== null) {
        window.clearTimeout(showTimer);
        showTimer = null;
      }
    };

    const disconnectObserver = () => {
      if (observer) {
        observer.disconnect();
        observer = null;
      }
    };

    const restoreTitle = (el: HTMLElement | null) => {
      if (!el) return;
      const saved = el.getAttribute('data-studio-saved-title');
      if (saved !== null) {
        if (!el.hasAttribute('title')) {
          el.setAttribute('title', saved);
        }
        el.removeAttribute('data-studio-saved-title');
      }
    };

    const stashTitle = (el: HTMLElement): string => {
      const explicit = el.getAttribute('data-tooltip');
      if (explicit && explicit.trim()) {
        return explicit.trim();
      }
      const currentTitle = el.getAttribute('title');
      if (currentTitle && currentTitle.trim()) {
        el.setAttribute('data-studio-saved-title', currentTitle);
        el.removeAttribute('title');
        return currentTitle.trim();
      }
      const saved = el.getAttribute('data-studio-saved-title');
      return saved ? saved.trim() : '';
    };

    const positionTooltip = (el: HTMLElement) => {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return;

      const tipRect = tipEl.getBoundingClientRect();
      const vw = window.innerWidth || 1280;
      const vh = window.innerHeight || 720;

      let left = rect.left + rect.width / 2 - tipRect.width / 2;
      left = Math.max(VIEWPORT_PAD_PX, Math.min(left, vw - tipRect.width - VIEWPORT_PAD_PX));

      let top = rect.bottom + TOOLTIP_GAP_PX;
      if (top + tipRect.height + VIEWPORT_PAD_PX > vh) {
        top = rect.top - tipRect.height - TOOLTIP_GAP_PX;
      }
      top = Math.max(VIEWPORT_PAD_PX, Math.min(top, vh - tipRect.height - VIEWPORT_PAD_PX));

      tipEl.style.left = `${Math.round(left)}px`;
      tipEl.style.top = `${Math.round(top)}px`;
    };

    const showFor = (el: HTMLElement, text: string) => {
      if (!text) return;
      tipEl.textContent = text;
      tipEl.setAttribute('data-visible', 'true');
      isVisible = true;
      positionTooltip(el);
    };

    const hide = (keepSavedTitle = false) => {
      clearTimer();
      isVisible = false;
      tipEl.setAttribute('data-visible', 'false');
      if (!keepSavedTitle) {
        disconnectObserver();
        restoreTitle(activeTarget);
        activeTarget = null;
      }
    };

    const findTooltipHost = (node: EventTarget | null): HTMLElement | null => {
      if (!(node instanceof Element)) return null;
      const host = node.closest('[data-tooltip], [title], [data-studio-saved-title]');
      if (!(host instanceof HTMLElement)) return null;
      const txt =
        host.getAttribute('data-tooltip') ||
        host.getAttribute('title') ||
        host.getAttribute('data-studio-saved-title') ||
        '';
      return txt.trim() ? host : null;
    };

    const watchTarget = (el: HTMLElement) => {
      disconnectObserver();
      observer = new MutationObserver(() => {
        if (activeTarget !== el) return;
        // If React/DOM updated `title` or `data-tooltip` while hovered, refresh live text
        const newDataTip = el.getAttribute('data-tooltip');
        const newTitle = el.getAttribute('title');
        if (newTitle !== null && newTitle.trim()) {
          const updated = newTitle.trim();
          el.setAttribute('data-studio-saved-title', updated);
          el.removeAttribute('title');
          if (isVisible) {
            showFor(el, updated);
          }
        } else if (newDataTip !== null && newDataTip.trim()) {
          if (isVisible) {
            showFor(el, newDataTip.trim());
          }
        }
      });
      observer.observe(el, {
        attributes: true,
        attributeFilter: ['title', 'data-tooltip'],
      });
    };

    const onPointerOver = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      const host = findTooltipHost(e.target);
      if (!host) {
        if (activeTarget) hide(false);
        return;
      }
      if (host === activeTarget) return;

      hide(false);
      activeTarget = host;
      const text = stashTitle(host);
      if (!text) {
        activeTarget = null;
        return;
      }
      watchTarget(host);
      clearTimer();
      showTimer = window.setTimeout(() => {
        if (activeTarget === host && host.isConnected) {
          const liveText =
            host.getAttribute('data-tooltip')?.trim() ||
            host.getAttribute('data-studio-saved-title')?.trim() ||
            host.getAttribute('title')?.trim() ||
            text;
          showFor(host, liveText);
        }
      }, HOVER_DELAY_MS);
    };

    const onPointerOut = (e: PointerEvent) => {
      if (!activeTarget) return;
      const related = e.relatedTarget;
      if (related instanceof Node && activeTarget.contains(related)) return;
      hide(false);
    };

    const onPointerDown = (e: PointerEvent) => {
      if (!activeTarget) return;
      // Preserve live tooltip updates on toggle buttons (aria-pressed) so users immediately
      // see state flips like "Temporary chat" -> "Turn off temporary chat".
      if (
        e.target instanceof Node &&
        activeTarget.contains(e.target) &&
        activeTarget.hasAttribute('aria-pressed')
      ) {
        return;
      }
      hide(false);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        hide(false);
      }
    };

    const onScrollOrBlur = () => {
      if (activeTarget) hide(false);
    };

    document.addEventListener('pointerover', onPointerOver, true);
    document.addEventListener('pointerout', onPointerOut, true);
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('scroll', onScrollOrBlur, true);
    window.addEventListener('blur', onScrollOrBlur);

    return () => {
      hide(false);
      document.removeEventListener('pointerover', onPointerOver, true);
      document.removeEventListener('pointerout', onPointerOut, true);
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('scroll', onScrollOrBlur, true);
      window.removeEventListener('blur', onScrollOrBlur);
    };
  }, []);

  return (
    <div
      ref={tipRef}
      role="tooltip"
      data-visible="false"
      className="fixed z-[10100] pointer-events-none select-none max-w-[260px] rounded-md border border-zinc-700/90 bg-[#18181c] px-2 py-1 text-[11px] font-medium leading-tight text-zinc-100 shadow-lg opacity-0 transition-opacity duration-100 data-[visible=true]:opacity-100"
    />
  );
};
