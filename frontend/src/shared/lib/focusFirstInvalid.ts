/**
 * IV6-3 (#1384, PT-30): after a submit that found problems, the first field marked invalid (aria-invalid="true"), in
 * the page's order, gets focus once React has drawn the errors, so the person lands on what to fix. `within` narrows it
 * to one form or dialog.
 */
export function focusFirstInvalid(within?: ParentNode | null) {
  if (typeof window === "undefined") return;
  requestAnimationFrame(() => (within ?? document).querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
}
