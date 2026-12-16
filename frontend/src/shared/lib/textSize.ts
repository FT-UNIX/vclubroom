import { watchRootFontSize } from "./rootFontSize";

/**
 * UXM-177 (#1646): the browser's text size, as the root font size. From 150% (24 px or more) html gets data-large-text,
 * and the tab bar hides its labels visually (they stay the links' names) and grows its icons. Zoom doesn't change the
 * root size; the text-size setting does. Re-read on resize and, M-7 (#1726), whenever the root font size changes (the
 * setting can change while the page is open, with no resize).
 */
/** From this root font size (150% of 16 px), the text is large (web/public/theme-init.js sets it before the first paint). */
export const LARGE_TEXT_PX = 24;

export function trackTextSize(): () => void {
  if (typeof window === "undefined") return () => {};
  const update = () => {
    const size = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    document.documentElement.toggleAttribute("data-large-text", size >= LARGE_TEXT_PX);
  };
  update();
  window.addEventListener("resize", update);
  const unwatch = watchRootFontSize(update);
  return () => { window.removeEventListener("resize", update); unwatch(); };
}
