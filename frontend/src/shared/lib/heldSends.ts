/**
 * #1398: every send held behind an Undo, in one place, so a change of person can drop them all. A held send goes out
 * when its toast goes, on in-app navigation or on tab close (MX-2); it's dropped only when the session changes
 * underneath the tab (another tab logged out, or in as someone else): the reload that follows would otherwise send it
 * from pagehide with the new person's cookie.
 *
 * `holdSend(drop)` registers one, `drop` forgetting it without sending; it returns the release for when it settles.
 */
const held = new Set<() => void>();

export function holdSend(drop: () => void): () => void {
  const entry = () => drop();
  held.add(entry);
  return () => { held.delete(entry); };
}

/** Forget every held send, unsent (followSessionAcrossTabs, before it clears and reloads). */
export function dropHeldSends(): void {
  const all = [...held];
  held.clear();
  for (const drop of all) {
    try { drop(); } catch { /* the rest still go */ }
  }
}
