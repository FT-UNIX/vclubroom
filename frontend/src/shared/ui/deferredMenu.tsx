import { type ReactNode, Suspense, useState } from "react";

/**
 * A top-bar menu whose code loads on first use (E43-S03b, #718): the menus, their positioning and their items stay out
 * of the first visit. Until then the trigger is drawn by `trigger` with the menu trigger's own look and name, so
 * nothing moves. Pointing at it or focusing it starts the download; a click (or Enter/Space) swaps in the real menu,
 * already open. While the code is still on its way the same trigger stays in place.
 */
export function DeferredMenu({ load, trigger, menu }: {
  /** The menu module's import, called early to warm it. */
  load: () => Promise<unknown>;
  /** The trigger before the menu loads, given the props that load and open it. */
  trigger: (props: TriggerProps) => ReactNode;
  /** The lazy menu, opened. */
  menu: ReactNode;
}) {
  const [used, setUsed] = useState(false);
  const warm = () => void load().catch(() => { /* the click retries; a failed chunk is the error boundary's */ });
  const props: TriggerProps = {
    type: "button", "aria-haspopup": "menu", "aria-expanded": false,
    onPointerEnter: warm, onFocus: warm, onClick: () => setUsed(true),
  };
  if (!used) return trigger(props);
  return <Suspense fallback={trigger({ ...props, onClick: undefined })}>{menu}</Suspense>;
}

export type TriggerProps = {
  type: "button"; "aria-haspopup": "menu"; "aria-expanded": false;
  onPointerEnter: () => void; onFocus: () => void; onClick?: () => void;
};
