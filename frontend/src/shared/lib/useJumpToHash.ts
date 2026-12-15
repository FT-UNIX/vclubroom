import { useEffect, useRef } from "react";
import { jumpTo } from "./jumpTo";

/**
 * #1649: a link's #anchor (an admin notice's "/admin/approvals#club-{id}") brings that row into view, highlighted for a
 * moment and focused (PT-14's jumpTo), once the list it's in has loaded (`ready`). Once per anchor; a row that isn't
 * there (already decided) leaves the page as it is, with no error. Read from the address when the list is ready: a
 * notice's link opens the page, and a later anchor on the same page jumps the browser's own way.
 */
export function useJumpToHash(ready: boolean) {
  const done = useRef<string | null>(null);
  useEffect(() => {
    const hash = typeof window === "undefined" ? "" : window.location.hash;
    if (!ready || !hash || done.current === hash) return;
    done.current = hash;
    const target = document.getElementById(decodeURIComponent(hash.slice(1)));
    if (target) jumpTo(target);
  }, [ready]);
}
