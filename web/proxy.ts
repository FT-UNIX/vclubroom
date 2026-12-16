import { type NextRequest, NextResponse } from "next/server";
import { refusedAdmin } from "./server/admin-check";
import { clubExists, knownSlug, movedTo, publicClubAt } from "./server/club-exists";
import { visitorHeaders } from "./server/visitor";
import { headFirst } from "./server/head-first";
import { hasSessionCookie, isMemberPath } from "./server/member-areas";

/*
 * D1: a content security policy with a fresh nonce on every page. Next puts the nonce on its own inline scripts when
 * it finds it in the request's CSP; the root layout renders per request (await connection()) so every script gets it.
 * nginx sends the same policy for everything it serves itself, without the nonce (frontend/nginx/default.conf), and
 * leaves pages to this one.
 */
export function cspFor(nonce: string): string {
  return [
    "default-src 'self'", `script-src 'self' 'nonce-${nonce}'`, "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https://cdn.intra.42.fr", "media-src 'self' blob:", "connect-src 'self'", "font-src 'self' data:",
    // E46: /sw.js, for push; #1740: blob: for the live connection's heartbeat Worker (stompjs builds it from a blob)
    "worker-src 'self' blob:",
    "frame-ancestors 'none'", "base-uri 'self'", "form-action 'self'",
  ].join("; ");
}

/** The page asked for, for server code that sends people back to it after logging in (server/session.ts). */
export const PATH_HEADER = "x-clubroom-path";

/** A club's public profile: answered 404 here when the club isn't public (server/club-exists.ts, NX-3). */
export const CLUB_PROFILE = /^\/clubs\/([^/]+)\/about\/?$/;
/** A club's pages, /c/:slug and below (app/(member)/c/[slug]). */
const CLUB_PAGES = /^\/c\/([^/]+)(\/.*)?$/;
/** A club id where an address goes: the club layout sends it on to the address (E04-S05). */
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The admin console (app/(member)/admin). */
const ADMIN_PATH = /^\/admin(\/|$)/;
/** No page lives here: Next answers it with the 404 page. */
const MISSING_PATH = "/_missing";

export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const document = !request.headers.has("rsc") && !request.headers.has("next-router-prefetch");
  // Logged out on a page for members: the login page, with a real redirect status (release-1-5-gaps.md NX-3)
  if (isMemberPath(pathname) && !hasSessionCookie(request.cookies)) {
    // UXW-68 (#1541): a club's page goes to its public page when it has one, which offers Log in back here (the
    // browser keeps the #place across the redirect); a club with none, or no answer, gets Log in as before
    const club = document ? clubAddress(pathname) : undefined;
    const open = club ? await publicClubAt(club, visitorHeaders(request.headers)) : undefined;
    if (open) {
      const about = request.nextUrl.clone();
      about.pathname = `/clubs/${encodeURIComponent(open)}/about`;
      // an old address comes back under the club's address now, so the public page keeps only its own (P1541-3)
      const back = pathname.replace(/^\/c\/[^/]+/, `/c/${encodeURIComponent(open)}`) + search;
      about.search = `?returnTo=${encodeURIComponent(back)}`;
      return NextResponse.redirect(about, 307);
    }
    const login = request.nextUrl.clone();
    login.pathname = "/login";
    login.search = `?returnTo=${encodeURIComponent(pathname + search)}`;
    return NextResponse.redirect(login, 307);
  }
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const csp = cspFor(nonce);
  const headers = new Headers(request.headers);
  headers.set("content-security-policy", csp);
  headers.set(PATH_HEADER, pathname + search);   // replaces any the visitor sent
  // A page load (not the client router's own requests) of a club that isn't public: rewritten to an address no route
  // matches, which Next answers with app/not-found.tsx and a real 404; that page tells it was a club (PATH_HEADER)
  const club = CLUB_PROFILE.exec(pathname)?.[1];
  // A club's old address: a real 308 to the one it has now (#821), which the layout's redirect can't send once the
  // stream has started. The client router's own requests are left to ClubLayout, as before.
  const visitor = visitorHeaders(request.headers);                      // #1467: the visitor's limit, not the container's
  const moved = document ? await movedClub(pathname, visitor) : undefined;
  if (moved) {
    const to = request.nextUrl.clone();
    to.pathname = moved;
    return NextResponse.redirect(to, 308);
  }
  // #717: a malformed escape (/clubs/%E0%A4%A/about) is no club: a 404, never a URIError's 500
  const clubName = club === undefined ? undefined : decoded(club);
  const missing = club !== undefined && document && (clubName === undefined || !(await clubExists(clubName, visitor)));
  // A member on an admin page: the layout's forbidden() answers 403 only if the head waits for it (E43-S07, #715)
  const refused = !missing && document && ADMIN_PATH.test(pathname) && (await refusedAdmin(request.headers.get("cookie") ?? "", visitor));
  // A club id not known yet: the layout finds its address and redirects, with a 308 if the head waits for it
  const clubId = document && ID.test(CLUB_PAGES.exec(pathname)?.[1] ?? "");
  if (refused || clubId) headFirst(headers);
  const response = missing
    ? NextResponse.rewrite(new URL(MISSING_PATH, request.url), { request: { headers } })
    : NextResponse.next({ request: { headers } });
  response.headers.set("content-security-policy", csp);
  return response;
}

/** The club address under /c/, decoded; undefined when it isn't one or is malformed. */
function clubAddress(pathname: string): string | undefined {
  const slug = CLUB_PAGES.exec(pathname)?.[1];
  return slug ? decoded(slug) : undefined;
}

/** A path segment decoded; undefined when its escapes are malformed. */
function decoded(segment: string): string | undefined {
  try { return decodeURIComponent(segment); } catch { return undefined; }
}

/**
 * Where a club page moved, when it was asked by an old address (the public API knows a club's old ones) or by an id
 * a public answer gave, keeping the rest of the path. Undefined when it hasn't moved, or nothing public is known here.
 */
async function movedClub(pathname: string, visitor: Record<string, string>): Promise<string | undefined> {
  const pages = CLUB_PAGES.exec(pathname);
  const page = pages ?? CLUB_PROFILE.exec(pathname);
  if (!page) return undefined;
  let asked: string;
  try {
    asked = decodeURIComponent(page[1]);
  } catch {
    return undefined;                                      // malformed: the page says not found
  }
  const now = ID.test(asked) ? knownSlug(asked) : await movedTo(asked, visitor);
  if (!now) return undefined;
  return pages ? `/c/${encodeURIComponent(now)}${pages[2] ?? ""}` : `/clubs/${encodeURIComponent(now)}/about`;
}

// Pages only: not Next's own files, the public folder's files, or the health check
export const config = {
  // #1419: each entry anchored to the files it means, so a page that only starts with one ("/logout", "/icons-x") still
  // gets the CSP and the logged-out redirect. A literal: Next reads it at build time and ignores a variable
  matcher: [{ source: "/((?!_next/static/|_next/image|healthz$|favicon\\.svg$|icons/|logo\\.svg$|duck/|theme-init\\.js$|manifest\\.webmanifest$).*)" }],
};
