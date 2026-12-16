import { useSyncExternalStore } from "react";
import { watchRootFontSize } from "./rootFontSize";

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
export const SHORT_PX = 520;

/**
 * P1725-1 (#1725): theme.css's short: variant also matches this media query, which counts in the browser's own text
 * size (so 1,040 px at 200% text). data-short follows it too, or CSS lays the page out short while useShortScreen
 * says it isn't (a channel then opened at the top, with Send under the tab bar).
 */
export const SHORT_QUERY = "(max-height: 32.5rem)";

/** Under this share of the tallest height seen at a width, a keyboard is taking the rest. */
const KEYBOARD_SHARE = 0.75;

/**
 * F437-2: a keyboard needs something to type in and a touch screen. A desktop window dragged shorter, docked devtools
 * or a find bar take height too, and must not hide the tab bar.
 */
function typingOnTouch(target: Window): boolean {
  const el = target.document.activeElement as HTMLElement | null;
  const editable = !!el && (el.isContentEditable || el.tagName === "TEXTAREA"
    || (el.tagName === "INPUT" && !["button", "checkbox", "radio", "range", "submit", "reset", "file", "color", "image"].includes((el as HTMLInputElement).type)));
  return editable && !!target.matchMedia?.("(pointer: coarse)").matches;
}

export function trackVisualViewport(target: Window = window): () => void {
  const vv = target.visualViewport;
  if (!vv) return () => {};
  const root = target.document.documentElement;
  const tallest = new Map<number, number>();               // per width: a rotation is not a keyboard
  const shortQuery = target.matchMedia?.(SHORT_QUERY);
  const update = () => {
    if (vv.scale > 1.01) return;
    root.style.setProperty("--vv-height", `${Math.round(vv.height)}px`);
    root.style.setProperty("--keyboard-inset", `${Math.max(0, Math.round(target.innerHeight - vv.height - vv.offsetTop))}px`);
    const width = Math.round(vv.width);
    const most = Math.max(tallest.get(width) ?? 0, vv.height);
    tallest.set(width, most);
    if (vv.height < most * KEYBOARD_SHARE && typingOnTouch(target)) root.dataset.keyboard = "open";
    else delete root.dataset.keyboard;
    if (vv.height < SHORT_PX || shortQuery?.matches) root.dataset.short = "";   // TZ-2: theme.css's short: variant, useShortScreen
    else delete root.dataset.short;
  };
  update();
  vv.addEventListener("resize", update);
  vv.addEventListener("scroll", update);
  target.document.addEventListener("focusin", update);          // focus leaving the field: the keyboard is gone
  target.document.addEventListener("focusout", update);
  shortQuery?.addEventListener?.("change", update);             // the text size changed
  const unwatch = watchRootFontSize(update);                     // M-7 (#1726): Chromium fires that only on a resize
  return () => {
    unwatch();
    shortQuery?.removeEventListener?.("change", update);
    vv.removeEventListener("resize", update);
    vv.removeEventListener("scroll", update);
    target.document.removeEventListener("focusin", update);
    target.document.removeEventListener("focusout", update);
  };
}

/**
 * Whether the visible height is short (TZ-2, #1089): for what a component renders differently there (the club header
 * steps aside in a chat, the Community room uses its one-row bar). Classes use theme.css's short: variant instead.
 * F437-1: it reads <html data-short>, the one source trackVisualViewport keeps, so a pinch-zoom (which it ignores)
 * never flips a layout mid-gesture.
 */
export function useShortScreen(): boolean {
  return useSyncExternalStore(subscribeToShort, isShort, () => false);
}

function isShort(): boolean {
  return document.documentElement.dataset.short !== undefined;
}

function subscribeToShort(onChange: () => void): () => void {
  const watch = new MutationObserver(onChange);
  watch.observe(document.documentElement, { attributes: true, attributeFilter: ["data-short"] });
  return () => watch.disconnect();
}
