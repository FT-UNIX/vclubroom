/**
 * PT-2 (#1079): after a confirm removes a row from a list, focus goes to the next row's first action (or the previous
 * row's, for the last one), else to the list's heading, never to the page's body. The neighbour is chosen now, while
 * the row is still there; focus moves once the dialog has closed, so its own focus return doesn't undo it.
 */
export function focusAfterRowRemoval(list: HTMLElement | null, rowKey: string, heading?: () => HTMLElement | null) {
  if (!list) return;
  const rows = [...list.children].filter((el): el is HTMLElement => el instanceof HTMLElement && !!el.dataset.rowKey);
  const at = rows.findIndex((row) => row.dataset.rowKey === rowKey);
  const neighbour = (rows[at + 1] ?? rows[at - 1])?.dataset.rowKey;
  const started = Date.now();
  const settle = () => {
    if (document.querySelector("[role=dialog], [role=alertdialog]") && Date.now() - started < 2000) {
      requestAnimationFrame(settle);
      return;
    }
    const row = neighbour ? [...list.children].find((el) => el instanceof HTMLElement && el.dataset.rowKey === neighbour) : undefined;
    const target = row?.querySelector<HTMLElement>("button") ?? row?.querySelector<HTMLElement>("a[href]") ?? heading?.() ?? null;
    if (!target) return;
    if (!target.matches("button, a[href], input, select, textarea, [tabindex]")) target.setAttribute("tabindex", "-1");
    target.focus();
  };
  requestAnimationFrame(settle);
}
