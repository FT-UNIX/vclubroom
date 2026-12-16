/**
 * Where keyboard focus goes as a reaction bar's chips come and go (#1868), loaded on the bar's first focus or pick so
 * the page's first load doesn't carry it (E43-S15's budget).
 * - 68-1: after a pick, focus goes to that reaction's chip, never the page. The count comes back from the server (about
 *   100 ms on Community), so until the chip is drawn focus waits on Add a reaction and the pick stays pending: the chip
 *   takes focus when it appears, unless focus has moved on, and the pending pick lapses after 5 s.
 * - 68-2: the focused chip leaving (its own Enter took it to 0, or a pick toggled it off) would drop focus to the page:
 *   it goes to Add a reaction, or in a chat (no Add) to the next chip, else the one before, else the message's React.
 */
export type FocusState = {
  pending?: { emoji: string; until: number } | null;
  chip?: { emoji: string; row: Element | null } | null;
  order?: string[];
};

const chipsIn = (group: HTMLElement | null) => [...(group?.querySelectorAll<HTMLElement>("[data-emoji]") ?? [])];
const chipFor = (group: HTMLElement | null, emoji: string) => chipsIn(group).find((el) => el.dataset.emoji === emoji);

/** A chip took focus: remember it, with its message row, and the chips as they were. */
export function focused(state: FocusState, target: HTMLElement, order: string) {
  if (target.dataset.emoji) state.chip = { emoji: target.dataset.emoji, row: target.closest("li, article") };
  state.order = order.split(" ");
}

/** A real move elsewhere forgets the chip; one taken out of the page is kept for changed(). */
export function blurred(state: FocusState, target: Element, to: EventTarget | null) {
  const was = state.chip;
  if (to) state.chip = null;
  else requestAnimationFrame(() => { if (target.isConnected && state.chip === was) state.chip = null; });
}

export function picked(state: FocusState, group: HTMLElement | null, add: HTMLElement | null, emoji: string, added: boolean) {
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const chip = chipFor(group, emoji);
    (chip ?? add)?.focus();
    if (!chip && added) state.pending = { emoji, until: Date.now() + 5000 };
  }));
}

/** The chips changed (order: their emoji, space-separated). */
export function changed(state: FocusState, group: HTMLElement | null, add: HTMLElement | null, order: string) {
  const now = order.split(" "), wait = state.pending, gone = state.chip, active = document.activeElement;
  if (wait) {
    const chip = chipFor(group, wait.emoji);
    if (Date.now() > wait.until || active !== add) state.pending = null;
    else if (chip) { state.pending = null; chip.focus(); }
  }
  if (gone && !now.includes(gone.emoji)) {
    state.chip = null;
    const at = state.order?.indexOf(gone.emoji) ?? -1, left = chipsIn(group);
    if (!active || active === document.body) {
      (add ?? left[at] ?? left[at - 1] ?? gone.row?.querySelector<HTMLElement>("[role=toolbar] [aria-label=React]"))?.focus();
    }
  }
  state.order = now;
}
