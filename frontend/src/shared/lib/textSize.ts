/**
 * UXM-177 (#1646): the browser's text size, as the root font size. From 150% (24 px or more) html gets data-large-text,
 * and the tab bar hides its labels visually (they stay the links' names) and grows its icons. Zoom doesn't change the
 * root size; the text-size setting does. Re-read on resize, as the setting can change while the page is open.
 */
export function trackTextSize(): () => void {
  if (typeof window === "undefined") return () => {};
  const update = () => {
    const size = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    document.documentElement.toggleAttribute("data-large-text", size >= 24);
  };
  update();
  window.addEventListener("resize", update);
  return () => window.removeEventListener("resize", update);
}
