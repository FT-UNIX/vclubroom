import { useEffect, useState } from "react";
import { SLOW_MS, SlowLine } from "./FullPageSpinner";
import { useNavigationPending, useNavigationRetry } from "@/shared/navigation";

/** Fast page changes shouldn't flicker a bar: it shows only once one has taken this long. */
export const PROGRESS_DELAY_MS = 150;

/**
 * A slim bar under the top bar while a page is on its way (E57-S08, release-1-5-gaps.md NX-2): 2 px, duck in dark and
 * primary in light (PT-4), from 150 ms on. It's for the eyes only: the route announcer tells screen readers the new
 * page once it's there. RL-1 (PT-9): a change that takes 10 s says so, politely, under the top bar, with Try again.
 */
export function NavigationProgress() {
  const pending = useNavigationPending();
  const retry = useNavigationRetry();
  const [shown, setShown] = useState(false);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!pending) {
      setShown(false);
      setSlow(false);
      return;
    }
    const id = setTimeout(() => setShown(true), PROGRESS_DELAY_MS);
    const late = setTimeout(() => setSlow(true), SLOW_MS);
    return () => { clearTimeout(id); clearTimeout(late); };
  }, [pending]);
  return (
    <>
      {shown && (
        <div aria-hidden="true" data-slot="navigation-progress" className="pointer-events-none absolute inset-x-0 -bottom-px h-0.5 overflow-hidden">
          <div className="h-full origin-left bg-primary dark:bg-duck animate-[nav-progress_8s_cubic-bezier(0.1,0.7,0.3,1)_forwards] motion-reduce:animate-none" />
        </div>
      )}
      {/* the status region is always there, so the line is heard when it comes */}
      <div role="status" className="absolute inset-x-0 top-full flex justify-center empty:hidden">
        {slow && (
          <div className="mt-1 flex items-center gap-2 rounded-lg border bg-card px-3 py-1.5 shadow-sm">
            {/* P1699-1: Try again goes to the page on its way; the URL still shows the one being left */}
            <SlowLine onRetry={retry ?? (() => window.location.reload())} />
          </div>
        )}
      </div>
    </>
  );
}
