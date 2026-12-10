/**
 * The path before the current one in this visit (PM-5, E59-S12): People's back button uses the browser's own back,
 * which restores scroll and data (NX-2), only when that was Messages. A fresh load has none. The shell records every
 * change (AppLayout, both apps).
 */
let current: string | null = null;
let previous: string | null = null;

export function recordPath(pathname: string) {
  if (pathname === current) return;
  previous = current;
  current = pathname;
}

export function previousPath(): string | null {
  return previous;
}
