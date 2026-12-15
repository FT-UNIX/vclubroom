import { lazy, type MouseEvent, type ReactNode, startTransition, Suspense, useMemo, useState } from "react";
import { DeferredBoundary } from "./deferredBoundary";
import { clearPress, isRefocusing, notePress } from "./lightTrigger";

/**
 * A top-bar menu whose code loads on first use (E43-S03b, #718): the menus, their positioning and their items stay out
 * of the first visit. Until then the trigger is drawn by `trigger` with the menu trigger's own look and name, so
 * nothing moves. Pointing at it or focusing it starts the download; a click (or Enter/Space) swaps in the real menu,
 * already open. The swap is a transition, so while the code is on its way React keeps this same trigger on screen
 * (no fallback is mounted): the real trigger replaces it once, and its badge doesn't fade in again (NX-1).
 * LZ-2 (#1697): these menus sit in the layout, so a load that fails must never reach the app's error page: the trigger
 * stays, the update bar (after a deploy) or a toast says so, and the next click loads afresh.
 */
export function DeferredMenu<M>({ load, trigger, menu }: {
  /** The menu module's import, called early to warm it. */
  load: () => Promise<M>;
  /** The trigger before the menu loads, given the props that load and open it. */
  trigger: (props: TriggerProps) => ReactNode;
  /** The menu, opened, from its loaded module. */
  menu: (module: M) => ReactNode;
}) {
  const [used, setUsed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // a fresh lazy per attempt: React.lazy keeps a rejection, so a reused one would fail every later click too
  const Menu = useMemo(() => {
    void attempt;
    return lazy(() => load().then((module) => (clearPress(), {
      default: function Loaded({ show }: { show: (module: M) => ReactNode }) { return show(module); },
    })));
  }, [load, attempt]);
  const warm = () => isRefocusing() || void load().catch(() => { /* the click retries; a failed chunk is the boundary's */ });
  const props: TriggerProps = {
    type: "button", "aria-haspopup": "menu", "aria-expanded": false,
    onPointerEnter: warm, onFocus: warm,
    onClick: (event) => { notePress(event.currentTarget); startTransition(() => setUsed(true)); },
  };
  const failed = () => { setUsed(false); setAttempt((n) => n + 1); };
  return (
    <DeferredBoundary key={attempt} fallback={trigger(props)} onFailed={failed}>
      <Suspense fallback={trigger(props)}>{used ? <Menu show={menu} /> : trigger(props)}</Suspense>
    </DeferredBoundary>
  );
}

export type TriggerProps = {
  type: "button"; "aria-haspopup": "menu"; "aria-expanded": false;
  onPointerEnter: () => void; onFocus: () => void; onClick?: (event: MouseEvent<HTMLElement>) => void;
};
