import { revalidateTag } from "next/cache";
import { forgetClubs } from "./club-exists";
import { nextGeneration, PUBLIC_TAG } from "./public";

/**
 * #1467: the public pages' shared copy is dropped at most once per COALESCE_MS (POST /public-pages/refresh), so a burst
 * of edits, or someone pressing on purpose, doesn't make every visitor's next page refetch everything again and again.
 * A refresh inside the window does nothing more: the pages catch up within the minute they're kept anyway, and nginx
 * keeps the API's answers 10 s. Kept in globalThis, as the route and the pages are separate bundles.
 */
export const COALESCE_MS = 10_000;
const state = globalThis as typeof globalThis & { __clubroomRefreshedAt?: number };

/** Drops the shared copy unless that was done less than COALESCE_MS ago. Whether it did. */
export function refreshPublicPages(now = Date.now()): boolean {
  if (state.__clubroomRefreshedAt !== undefined && now - state.__clubroomRefreshedAt < COALESCE_MS) return false;
  state.__clubroomRefreshedAt = now;
  nextGeneration();                         // past nginx's 10 s copy of the API's answers too
  revalidateTag(PUBLIC_TAG, { expire: 0 });  // the old entries go
  forgetClubs();
  return true;
}
