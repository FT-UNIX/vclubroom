import { useEffect, useState } from "react";
import { useNavigationPending } from "@/shared/navigation";

/** Fast page changes shouldn't flicker a bar: it shows only once one has taken this long. */
export const PROGRESS_DELAY_MS = 150;

/**
 * A slim bar under the top bar while a page is on its way (E57-S08, release-1-5-gaps.md NX-2): 2 px, duck in dark and
 * primary in light (PT-4), from 150 ms on. It's for the eyes only: the route announcer tells screen readers the new
 * page once it's there.
 */
export function NavigationProgress() {
  const pending = useNavigationPending();
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!pending) {
      setShown(false);
      return;
    }
    const id = setTimeout(() => setShown(true), PROGRESS_DELAY_MS);
    return () => clearTimeout(id);
  }, [pending]);
  if (!shown) return null;
  return (
    <div aria-hidden="true" data-slot="navigation-progress" className="pointer-events-none absolute inset-x-0 -bottom-px h-0.5 overflow-hidden">
      <div className="h-full origin-left bg-primary dark:bg-duck animate-[nav-progress_8s_cubic-bezier(0.1,0.7,0.3,1)_forwards] motion-reduce:animate-none" />
    </div>
  );
}
