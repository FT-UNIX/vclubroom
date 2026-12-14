/**
 * PT-35, after an action that moves to another page (joining, leaving): focus where it landed (the club's title, else
 * the page's h1) once no dialog is left, so a screen reader starts there; then say what happened, heard after the
 * title. The page may still be loading its club (the header swaps between forms on the way), so it waits for the
 * heading for up to `waitMs`; past that it says it anyway. #1288's arriveThenSay and #1224's afterArrival, as one.
 *
 * Returns a cancel, which stops the wait and the saying: a component that started it and goes away calls it. With no
 * document left (a torn-down test environment), it stops by itself.
 */
export function arriveThenSay(say: () => void, { target = "[data-club-title], #main h1", waitMs = 5000 } = {}): () => void {
  const start = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancelled = false;
  const step = () => {
    if (cancelled || typeof document === "undefined") return;
    const heading = document.querySelector<HTMLElement>(target);
    const settled = heading && !document.querySelector("[role=dialog], [role=alertdialog]");
    if (settled || Date.now() - start >= waitMs) {
      if (heading) {
        if (!heading.hasAttribute("tabindex")) heading.tabIndex = -1;
        heading.focus();
      }
      timer = setTimeout(() => { if (!cancelled) say(); }, 700);
    } else {
      timer = setTimeout(step, 50);
    }
  };
  step();
  return () => {
    cancelled = true;
    clearTimeout(timer);
  };
}
