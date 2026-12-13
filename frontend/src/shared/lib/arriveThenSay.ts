/**
 * PT-35, after an action that moves to another page (joining, leaving): focus where it landed (the club's title, else
 * the page's h1) once no dialog is left, so a screen reader starts there; then say what happened, heard after the
 * title. The page may still be loading its club (the header swaps between forms on the way), so it waits for the
 * heading for up to `waitMs`; past that it says it anyway. #1288's arriveThenSay and #1224's afterArrival, as one.
 */
export function arriveThenSay(say: () => void, { target = "[data-club-title], #main h1", waitMs = 5000 } = {}) {
  const start = Date.now();
  const step = () => {
    const heading = document.querySelector<HTMLElement>(target);
    const settled = heading && !document.querySelector("[role=dialog], [role=alertdialog]");
    if (settled || Date.now() - start >= waitMs) {
      if (heading) {
        if (!heading.hasAttribute("tabindex")) heading.tabIndex = -1;
        heading.focus();
      }
      setTimeout(say, 700);
    } else {
      setTimeout(step, 50);
    }
  };
  step();
}
