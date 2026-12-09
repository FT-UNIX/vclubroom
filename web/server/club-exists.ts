/*
 * E43-S04 (release-1-5-gaps.md NX-3): a club profile that isn't public answers with a real 404 status. The page only
 * finds out after its prerendered shell has gone out with 200 (a streamed notFound() can add only "noindex"), so the
 * proxy asks the public API first. Answers are kept briefly, in one map for the proxy and the refresh route (each has
 * its own bundle, hence globalThis), so a profile costs the API one more request a minute at most.
 */
const ORIGIN = process.env.API_ORIGIN ?? "http://localhost:8080";
const PUBLIC_FOR = 60_000;                   // the same minute as the page's shared copy
const MISSING_FOR = 10_000;                  // a club about to be approved shows soon
const MAX_ENTRIES = 1_000;

type Known = Map<string, { exists: boolean; until: number }>;
const store = globalThis as typeof globalThis & { __clubroomClubs?: Known };
const known: Known = (store.__clubroomClubs ??= new Map());

/** Whether /clubs/:slug/about has a public club. When the API doesn't answer: true, and the page decides. */
export async function clubExists(slug: string): Promise<boolean> {
  const now = Date.now();
  const hit = known.get(slug);
  if (hit && hit.until > now) return hit.exists;
  try {
    const response = await fetch(`${ORIGIN}/api/public/clubs/${encodeURIComponent(slug)}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(3000) });
    if (response.status !== 404 && !response.ok) return true;
    const exists = response.status !== 404;
    if (known.size >= MAX_ENTRIES) known.delete(known.keys().next().value!);   // the oldest
    known.set(slug, { exists, until: now + (exists ? PUBLIC_FOR : MISSING_FOR) });
    return exists;
  } catch {
    return true;
  }
}

/** After an edit (app/public-pages/refresh): ask again. */
export function forgetClubs(): void {
  known.clear();
}
