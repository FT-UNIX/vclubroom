const ORIGIN = process.env.API_ORIGIN ?? "http://localhost:8080";

/**
 * Added to a refused request's user agent by proxy.ts, and matched by next.config.ts's htmlLimitedBots: Next then
 * renders that one response's head before sending it, as for the bots it lists, so forbidden() sets a real 403.
 * Every other page keeps its streamed head (and its first byte in about 8 ms instead of 60 to 70).
 */
export const REFUSED_MARK = "ClubroomRefused/1";

/**
 * Whether the person with these cookies is signed in but not an admin, for proxy.ts (E43-S07, #715): Next streams a
 * page's head before its layouts run, so the admin layout's forbidden() can't change the status any more
 * unless that response's head is rendered first (REFUSED_MARK). When the
 * API doesn't answer, false: the layout still refuses the page, only with a 200.
 */
export async function refusedAdmin(cookie: string): Promise<boolean> {
  try {
    const response = await fetch(`${ORIGIN}/api/me`, { headers: { accept: "application/json", cookie }, signal: AbortSignal.timeout(3000) });
    if (!response.ok) return false;
    return (await response.json() as { admin?: boolean }).admin !== true;
  } catch {
    return false;
  }
}
