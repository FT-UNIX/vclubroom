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
export const getMe = cache(async (): Promise<Me | null | undefined> => {
  try {
    const { data } = await (await serverApi()).GET("/api/me");
    return data ?? null;
  } catch (error) {
    unstable_rethrow(error);                // Next's own signals (a prerender stopping at cookies()) aren't failures
    if (error instanceof ApiError && error.status === 401) return null;
    if (!isTimeout(error)) console.error(apiFailure("GET /api/me", error));   // a timeout has logged its own line
    return undefined;
  }
});

/**
 * Pages for members: someone logged out goes to the login page on the server, before anything of the page is sent
 * (NX-3), and comes back here after logging in. When the API didn't answer, the page renders and RequireAuth decides
 * in the browser.
 */
export async function requireMe(): Promise<Me | undefined> {
  const me = await getMe();
  if (me === null) {
    const back = (await headers()).get(PATH_HEADER) ?? "/";
    redirect(`/login?returnTo=${encodeURIComponent(back)}`);
  }
  return me;
}

/** Admin pages: someone logged in who isn't an admin gets the 403 page (forbidden.tsx), not a redirect (NX-3). */
export async function requireAdmin(): Promise<void> {
  const me = await requireMe();
  if (me && !me.admin) forbidden();
}
