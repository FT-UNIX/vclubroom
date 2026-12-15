const ORIGIN = process.env.API_ORIGIN ?? "http://localhost:8080";

/**
 * Whether the person with these cookies is signed in but not an admin, for proxy.ts (E43-S07, #715): Next streams a
 * page's head before its layouts run, so the admin layout's forbidden() can't change the status any more unless that
 * response's head is rendered first (server/head-first.ts). When the API doesn't answer, false: the layout still
 * refuses the page, only with a 200.
 */
export async function refusedAdmin(cookie: string, visitor: Record<string, string> = {}): Promise<boolean> {
  try {
    const response = await fetch(`${ORIGIN}/api/me`, { headers: { accept: "application/json", cookie, ...visitor }, signal: AbortSignal.timeout(3000) });
    if (!response.ok) return false;
    const me = await response.json() as { admin?: boolean; twoFactorSetupRequired?: boolean; adminSetup?: string | null };
    // NX-6 (#1716): a held-back admin isn't refused; the page shows their setup step (inlined: proxy.ts can't load session.ts)
    const heldBack = !!me.twoFactorSetupRequired || me.adminSetup === "ACCOUNT" || me.adminSetup === "TWO_FACTOR";
    return me.admin !== true && !heldBack;
  } catch {
    return false;
  }
}
