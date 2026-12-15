/**
 * PT-35, after an action that moves to another page (joining, leaving): focus where it landed (the club's title, else
 * the page's h1) once no dialog is left, so a screen reader starts there; then say what happened, heard after the
 * title. The page may still be loading its club (the header swaps between forms on the way), so it waits for the
 * heading for up to `waitMs`; past that it says it anyway. #1288's arriveThenSay and #1224's afterArrival, as one.
 *
 * Returns a cancel, which stops the wait and the saying: a component that started it and goes away calls it. With no
 * document left (a torn-down test environment), it stops by itself.
 */
/** What a dialog or menu returns focus to when it closes: its trigger. */
const OPENER = "[aria-haspopup], [data-slot$='-trigger']";

export function arriveThenSay(say: () => void, { target = "[data-club-title], #main h1", waitMs = 5000 } = {}): () => void {
  const start = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancelled = false;
  let acted = false;
  const onAct = () => { acted = true; };
  const stopListening = () => {
    if (typeof document === "undefined") return;
    document.removeEventListener("keydown", onAct, true);
    document.removeEventListener("pointerdown", onAct, true);
  };
  const step = () => {
    if (cancelled || typeof document === "undefined") return;
    const heading = document.querySelector<HTMLElement>(target);
    const settled = heading && !document.querySelector("[role=dialog], [role=alertdialog]");
    if (settled || Date.now() - start >= waitMs) {
      if (heading) {
        if (!heading.hasAttribute("tabindex")) heading.tabIndex = -1;
        heading.focus();
        // from arrival on, a key or a pointer press means the person moved on: their focus is theirs
        document.addEventListener("keydown", onAct, true);
        document.addEventListener("pointerdown", onAct, true);
      }
      timer = setTimeout(() => {
        stopListening();
        if (cancelled) return;
        // #1654: the closed dialog or menu hands focus back to what opened it (its trigger), and under load that can
        // come after the focus above. Take it back to the heading,
        // unless the person pressed a key or a pointer since arriving: then focus stays where they put it.
        const now = document.activeElement;
        if (heading && !acted && now !== heading && (now === document.body || (now instanceof HTMLElement && now.matches(OPENER)))) heading.focus();
        say();
      }, 700);
    } else {
      timer = setTimeout(step, 50);
    }
  };
  step();
  return () => {
    cancelled = true;
    clearTimeout(timer);
    stopListening();
  };
}
