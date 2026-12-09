/*
 * E43-S04 (release-1-5-gaps.md NX-3): a club profile that isn't public answers with a real 404 status. The page only
 * finds out after its prerendered shell has gone out with 200 (a streamed notFound() can add only "noindex"), so the
 * proxy asks the public API first. Answers are kept briefly, in one map for the proxy, the club pages and the refresh
 * route (each has its own bundle, hence globalThis), so a profile costs the API one more request a minute at most.
 *
 * #821: the same answers give a club's address now (the public API finds a club by an old one too, E04-S05), so an
 * old address answers 308 before the stream starts. The club pages' own lookup (server/club.ts) fills the map as
 * well, so most /c/ loads cost the proxy no request.
 */
const ORIGIN = process.env.API_ORIGIN ?? "http://localhost:8080";
const PUBLIC_FOR = 60_000;                   // the same minute as the page's shared copy
const MISSING_FOR = 10_000;                  // a club about to be approved shows soon
const MAX_ENTRIES = 1_000;

/** A public club (its address now, when the answer had one) or none at this address. */
type Entry = { exists: boolean; slug?: string; until: number };
type Known = Map<string, Entry>;
const store = globalThis as typeof globalThis & { __clubroomClubs?: Known };
const known: Known = (store.__clubroomClubs ??= new Map());

function remember(key: string, exists: boolean, slug?: string): void {
  if (!known.has(key) && known.size >= MAX_ENTRIES) known.delete(known.keys().next().value!);   // the oldest
  known.set(key, { exists, slug, until: Date.now() + (exists ? PUBLIC_FOR : MISSING_FOR) });
}

/** What's kept for this address, if still fresh. */
function fresh(key: string): Entry | undefined {
  const hit = known.get(key);
  return hit && hit.until > Date.now() ? hit : undefined;
}

/** The public API's answer for an address, kept a while. Undefined when it doesn't answer. */
async function lookUp(slug: string): Promise<Entry | undefined> {
  const hit = fresh(slug);
  if (hit) return hit;
  try {
    const response = await fetch(`${ORIGIN}/api/public/clubs/${encodeURIComponent(slug)}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(3000) });
    if (response.status === 404) {
      remember(slug, false);
    } else if (response.ok) {
      const club = await response.json().catch(() => undefined) as { slug?: unknown } | undefined;
      remember(slug, true, typeof club?.slug === "string" ? club.slug : undefined);
    } else {
      return undefined;
    }
    return known.get(slug);
  } catch {
    return undefined;
  }
}

/** Whether /clubs/:slug/about has a public club. When the API doesn't answer: true, and the page decides. */
export async function clubExists(slug: string): Promise<boolean> {
  return (await lookUp(slug))?.exists ?? true;
}

/** A public club's address now, asked with this one (current or old). Undefined when none is public here. */
export async function currentSlug(slug: string): Promise<string | undefined> {
  const entry = await lookUp(slug);
  return entry?.exists ? entry.slug : undefined;
}

/** Only what's already kept, without asking: for a club id, which the public API doesn't take. */
export function knownSlug(idOrSlug: string): string | undefined {
  const entry = fresh(idOrSlug);
  return entry?.exists ? entry.slug : undefined;
}

/**
 * A club page found its club (server/club.ts): its address now, under the address asked, its own and its id. Only an
 * active club, which everyone may see: a club still waiting for approval stays unknown, so no visitor learns its
 * address from a redirect.
 */
export function learnClub(asked: string, club: { id?: string; slug?: string; status?: string }): void {
  if (club.status !== "ACTIVE" || !club.slug) return;
  for (const key of new Set([asked, club.slug, club.id].filter((k): k is string => !!k))) remember(key, true, club.slug);
}

/** After an edit (app/public-pages/refresh): ask again. */
export function forgetClubs(): void {
  known.clear();
}
