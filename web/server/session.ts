import "server-only";
import { headers } from "next/headers";
import { forbidden, redirect, unstable_rethrow } from "next/navigation";
import { cache } from "react";
import type { Me } from "@/features/auth";
import { ApiError } from "@/shared/api/errors";
import { PATH_HEADER } from "../proxy";
import { serverApi } from "./api";
import { apiFailure, isTimeout } from "./api-failure";

/**
 * Who is visiting (E43-S03), read once per request from /api/me with their cookies: the root layout hands it to the
 * browser's query cache, so the top bar renders logged in from the first paint (release-1-5-gaps.md NX-1).
 * null: nobody is logged in. undefined: the API didn't answer; the browser asks again, as the SPA does.
 */
const getMeAnswer = cache(async (): Promise<{ me: Me | null | undefined; endedByUpdate: boolean }> => {
  try {
    const { data } = await (await serverApi()).GET("/api/me");
    return { me: data ?? null, endedByUpdate: false };
  } catch (error) {
    unstable_rethrow(error);                // Next's own signals (a prerender stopping at cookies()) aren't failures
    // SWW-2 (#1611): a login the 1.5.0 cut ended is nobody, but Log in says why
    if (error instanceof ApiError && error.status === 401) return { me: null, endedByUpdate: error.code === "SESSION_ENDED_BY_UPDATE" };
    if (!isTimeout(error)) console.error(apiFailure("GET /api/me", error));   // a timeout has logged its own line
    return { me: undefined, endedByUpdate: false };
  }
});

export const getMe = cache(async (): Promise<Me | null | undefined> => (await getMeAnswer()).me);

/** SWW-2: whether this request's login was one the 1.5.0 cut ended (/api/me's 401 SESSION_ENDED_BY_UPDATE). */
export const endedByUpdate = cache(async (): Promise<boolean> => (await getMeAnswer()).endedByUpdate);

/**
 * Pages for members: someone logged out goes to the login page on the server, before anything of the page is sent
 * (NX-3), and comes back here after logging in. When the API didn't answer, the page renders and RequireAuth decides
 * in the browser.
 */
export async function requireMe(): Promise<Me | undefined> {
  const me = await getMe();
  if (me === null) {
    const back = (await headers()).get(PATH_HEADER) ?? "/";
    redirect(`/login?${(await endedByUpdate()) ? "ended=update&" : ""}returnTo=${encodeURIComponent(back)}`);
  }
  return me;
}

/**
 * NX-6 (#1716): an admin held back until their setup is done (the account step, or two-factor) reads as no admin to the
 * API; the shared RequireAuth shows them the setup step, so their pages aren't refused here.
 */
export function heldBackAdmin(me: { twoFactorSetupRequired?: boolean | null; adminSetup?: string | null }): boolean {
  return !!me.twoFactorSetupRequired || me.adminSetup === "ACCOUNT" || me.adminSetup === "TWO_FACTOR";
}

/**
 * Admin pages: someone logged in who isn't an admin gets the 403 page (forbidden.tsx), not a redirect (NX-3). A
 * held-back admin passes: the (member) layout's RequireAuth shows Step 1 or 2 of 2, and the page loads once it's done.
 */
export async function requireAdmin(): Promise<void> {
  const me = await requireMe();
  if (me && !me.admin && !heldBackAdmin(me)) forbidden();
}
