import { type NextRequest, NextResponse } from "next/server";
import { isMemberPath, SESSION_COOKIE } from "./server/member-areas";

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
    "frame-ancestors 'none'", "base-uri 'self'", "form-action 'self'",
  ].join("; ");
}

/** The page asked for, for server code that sends people back to it after logging in (server/session.ts). */
export const PATH_HEADER = "x-clubroom-path";

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  // Logged out on a page for members: the login page, with a real redirect status (release-1-5-gaps.md NX-3)
  if (isMemberPath(pathname) && !request.cookies.has(SESSION_COOKIE)) {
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
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("content-security-policy", csp);
  return response;
}

// Pages only: not Next's own files, the public folder's files, or the health check
export const config = {
  matcher: [{ source: "/((?!_next/static|_next/image|healthz|favicon|icons|logo|duck|theme-init|manifest).*)" }],
};
