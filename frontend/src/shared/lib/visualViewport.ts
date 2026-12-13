import { useSyncExternalStore } from "react";

/**
 * The keyboard on iOS (release-1-5-gaps.md SA-1): Safari ignores interactive-widget=resizes-content, so the layout
 * keeps its height under the on-screen keyboard and dvh doesn't shrink. Two variables on <html> from
 * window.visualViewport fix that for the surfaces that must stay above it:
 *   --vv-height       the height you can see (the chat frame, AppLayout)
 *   --keyboard-inset  how much of the layout the keyboard covers (bottom sheets)
 * Elsewhere (Android with resizes-content, desktops) the visual viewport is the layout's, so they change nothing.
 * Pinch-zoom also shrinks the visual viewport: the variables keep their last values while zoomed.
 *
 * PW-A 6 (#1074): <html data-keyboard="open"> while an on-screen keyboard is up, on iOS (the visual viewport
 * shrinks) and Android (the window does): what you can see is well under the tallest seen at this width. The tab bar
 * hides then, so the page keeps the room (theme.css).
 */
/** A short screen (TZ-2, #1089): less visible height than this, in CSS px (zoom shrinks it too). */
export const SHORT_PX = 500;

/** Under this share of the tallest height seen at a width, a keyboard is taking the rest. */
const KEYBOARD_SHARE = 0.75;

export function trackVisualViewport(target: Window = window): () => void {
  const vv = target.visualViewport;
  if (!vv) return () => {};
  const root = target.document.documentElement;
  const tallest = new Map<number, number>();               // per width: a rotation is not a keyboard
  const update = () => {
    if (vv.scale > 1.01) return;
    root.style.setProperty("--vv-height", `${Math.round(vv.height)}px`);
    root.style.setProperty("--keyboard-inset", `${Math.max(0, Math.round(target.innerHeight - vv.height - vv.offsetTop))}px`);
    const width = Math.round(vv.width);
    const most = Math.max(tallest.get(width) ?? 0, vv.height);
    tallest.set(width, most);
    if (vv.height < most * KEYBOARD_SHARE) root.dataset.keyboard = "open";
    else delete root.dataset.keyboard;
    if (vv.height < SHORT_PX) root.dataset.short = "";        // TZ-2: theme.css's short: variant, useShortScreen
    else delete root.dataset.short;
  };
  update();
  vv.addEventListener("resize", update);
  vv.addEventListener("scroll", update);
  return () => {
    vv.removeEventListener("resize", update);
    vv.removeEventListener("scroll", update);
  };
}

/**
 * Whether the visible height is short (TZ-2, #1089): for what a component renders differently there (the club header
 * steps aside in a chat, the Community room uses its one-row bar). Classes use theme.css's short: variant instead.
 */
export function useShortScreen(): boolean {
  return useSyncExternalStore(subscribeToViewport, isShort, () => false);
}

function isShort(): boolean {
  return (window.visualViewport?.height ?? window.innerHeight) < SHORT_PX;
}

function subscribeToViewport(onChange: () => void): () => void {
  const vv = window.visualViewport;
  vv?.addEventListener("resize", onChange);
  window.addEventListener("resize", onChange);
  return () => {
    vv?.removeEventListener("resize", onChange);
    window.removeEventListener("resize", onChange);
  };
}
