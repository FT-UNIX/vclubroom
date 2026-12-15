/*
 * E43-S04 (release-1-5-gaps.md NX-3): a club profile that isn't public answers with a real 404 status. The page only
 * finds out after its prerendered shell has gone out with 200 (a streamed notFound() can add only "noindex"), so the
 * proxy asks the public API first. Answers are kept briefly, in maps shared by the proxy, the club pages and the
 * refresh route (each has its own bundle, hence globalThis), so a profile costs the API one more request a minute.
 *
 * #821: the same public answers give a club's address now (the public API finds a club by an old one too, current
 * addresses first, E04-S05) and its id, so an old address answers 308 before the stream starts. What a member's
 * club page finds only ever says "this address is a club's own": the proxy then skips the check, and nothing a
 * visitor sees comes from a member's answer (clubs hidden from visitors, E55, stay hidden).
 */
const ORIGIN = process.env.API_ORIGIN ?? "http://localhost:8080";
const PUBLIC_FOR = 60_000;                   // the same minute as the page's shared copy
const MISSING_FOR = 10_000;                  // a club about to be approved shows soon
const MAX_ENTRIES = 1_000;

/** A public club at this address (and its address now) or none; a club id's address; an address that is a club's own. */
type Entry = { exists: boolean; slug?: string; until: number };
type Maps = { public: Map<string, Entry>; ids: Map<string, Entry>; own: Map<string, Entry> };
const store = globalThis as typeof globalThis & { __clubroomClubAddresses?: Maps };
const maps: Maps = (store.__clubroomClubAddresses ??= { public: new Map(), ids: new Map(), own: new Map() });

function remember(map: Map<string, Entry>, key: string, exists: boolean, slug?: string): void {
  if (!map.has(key) && map.size >= MAX_ENTRIES) map.delete(map.keys().next().value!);   // the oldest
  map.set(key, { exists, slug, until: Date.now() + (exists ? PUBLIC_FOR : MISSING_FOR) });
}

/** What's kept under this key, if still fresh. */
function fresh(map: Map<string, Entry>, key: string): Entry | undefined {
  const hit = map.get(key);
  return hit && hit.until > Date.now() ? hit : undefined;
}

/** The public API's answer for an address, kept a while. Undefined when it doesn't answer. */
async function lookUp(slug: string, visitor: Record<string, string>): Promise<Entry | undefined> {
  const hit = fresh(maps.public, slug);
  if (hit) return hit;
  try {
    const response = await fetch(`${ORIGIN}/api/public/clubs/${encodeURIComponent(slug)}`, { headers: { accept: "application/json", ...visitor }, signal: AbortSignal.timeout(3000) });
    if (response.status === 404) {
      remember(maps.public, slug, false);
    } else if (response.ok) {
      const club = await response.json().catch(() => undefined) as { slug?: unknown; clubId?: unknown } | undefined;
      const now = typeof club?.slug === "string" ? club.slug : undefined;
      remember(maps.public, slug, true, now);
      if (now && typeof club?.clubId === "string") remember(maps.ids, club.clubId, true, now);
    } else {
      return undefined;
    }
    return maps.public.get(slug);
  } catch {
    return undefined;
  }
}

/**
 * UXW-68 (#1541): the address of the public club at this one, only when the public API said there is one. No such club
 * and no answer are both undefined, so a member's link opened logged out goes to Log in then, never to "no club".
 */
export async function publicClubAt(slug: string, visitor: Record<string, string> = {}): Promise<string | undefined> {
  const entry = await lookUp(slug, visitor);
  return entry?.exists ? (entry.slug ?? slug) : undefined;
}

/**
 * Whether /clubs/:slug/about has a public club. When the API doesn't answer: true, and the page decides. `visitor`:
 * the visiting person's address headers (server/visitor.ts), for the API's per-address limit (#1467).
 */
export async function clubExists(slug: string, visitor: Record<string, string> = {}): Promise<boolean> {
  return (await lookUp(slug, visitor))?.exists ?? true;
}

/**
 * Where a club at this address lives now, when that's another address: an old one of a public club. Undefined when
 * the address is a club's own (that wins, even over an old address another club once had), or nothing public is here.
 */
export async function movedTo(slug: string, visitor: Record<string, string> = {}): Promise<string | undefined> {
  if (fresh(maps.own, slug)) return undefined;
  const entry = await lookUp(slug, visitor);
  return entry?.exists && entry.slug && entry.slug !== slug ? entry.slug : undefined;
}

/** A club id's address, from an earlier public answer, without asking (the public API doesn't take ids). */
export function knownSlug(id: string): string | undefined {
  return fresh(maps.ids, id)?.slug;
}

/** A club page found its club at its own address (server/club.ts): the proxy needn't check that address for a while. */
export function ownAddress(slug: string): void {
  remember(maps.own, slug, true, slug);
}

/** After an edit (app/public-pages/refresh), a club approved or renamed: ask again. */
export function forgetClubs(): void {
  maps.public.clear();
  maps.ids.clear();
  maps.own.clear();
}
