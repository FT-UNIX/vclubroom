import { useEffect, useRef } from "react";
import { jumpTo } from "./jumpTo";
import { useHydrated } from "./useHydrated";

/**
 * #1649: a link's #anchor (an admin notice's "/admin/approvals#club-{id}") brings that row into view, highlighted for a
 * moment and focused (PT-14's jumpTo), once the list it's in has loaded (`ready`), once per anchor. `anchors` are the
 * rows' ids on the page: answers true when the address names a row of this kind (its `prefix`) that isn't there
 * (P1649-1: already decided), so the page can say so. Read after hydration: the server's HTML has no #anchor.
 */
export function useJumpToHash(ready: boolean, prefix: string, anchors: string[]): boolean {
  const hydrated = useHydrated();
  const hash = hydrated ? decodeURIComponent(window.location.hash.slice(1)) : "";
  const done = useRef<string | null>(null);
  useEffect(() => {
    if (!ready || !hash || done.current === hash) return;
    done.current = hash;
    const target = document.getElementById(hash);
    if (target) jumpTo(target);
  }, [ready, hash]);
  return ready && hash.startsWith(prefix) && !anchors.includes(hash);
}
