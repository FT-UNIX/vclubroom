/**
 * VS-9, VW-5 (#1758, WCAG 2.4.11): a control Tab lands on must never sit hidden under what's fixed or stuck to the
 * bottom of the screen: the phone's tab bar, and on a short screen (200 % text, a landscape phone) the chat's composer.
 * The browser only scrolls a focused control that's outside the window, so one under those bars stayed hidden.
 *
 * On each focus this measures what covers the bottom now, keeps it in --covered-bottom (theme.css's scroll padding
 * reads it), and brings the control into view above it. Installed once, by AppLayout; returns the uninstall.
 */
export function keepFocusInView(): () => void {
  let frame = 0;
  const onFocus = (event: FocusEvent) => {
    const target = event.target;
    if (!(target instanceof HTMLElement) || target === document.body) return;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      const bottom = coveredBottom();
      document.documentElement.style.setProperty("--covered-bottom", `${bottom}px`);
      const box = target.getBoundingClientRect();
      const top = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
      const under = box.height > 0 && (box.bottom > window.innerHeight - bottom || box.top < top);
      // TW-2 (#1758): a tab partly outside a row that scrolls sideways comes into it too
      if (under || cutSideways(target)) target.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
  };
  document.addEventListener("focusin", onFocus);
  return () => { cancelAnimationFrame(frame); document.removeEventListener("focusin", onFocus); };
}

/** Whether a row that scrolls sideways cuts the element off on either side. */
function cutSideways(element: HTMLElement): boolean {
  for (let row = element.parentElement; row && row !== document.body; row = row.parentElement) {
    if (row.scrollWidth <= row.clientWidth + 1) continue;
    const overflow = getComputedStyle(row).overflowX;
    if (overflow !== "auto" && overflow !== "scroll") continue;
    const box = element.getBoundingClientRect(), edges = row.getBoundingClientRect();
    return box.left < edges.left || box.right > edges.right;
  }
  return false;
}

/** How much of the window's bottom is covered by a fixed or stuck bar: the tab bar, a sticky composer. */
export function coveredBottom(): number {
  let covered = 0;
  for (const bar of document.querySelectorAll<HTMLElement>("[data-bottom-tabs], [data-covers-bottom]")) {
    const position = getComputedStyle(bar).position;
    if (position !== "fixed" && position !== "sticky") continue;
    const box = bar.getBoundingClientRect();
    if (box.height === 0 || box.bottom < window.innerHeight - 2) continue;    // hidden, or not at the bottom now
    covered = Math.max(covered, window.innerHeight - box.top);
  }
  return Math.round(covered);
}
