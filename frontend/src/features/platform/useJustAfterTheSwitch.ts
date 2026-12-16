import { type Me, useMe } from "@/features/auth";
import { useChangelog } from "./api";
import { loggedOutOnceShows, sessionsEndAt } from "./releaseNotes";

/**
 * FD-1 (#1832): whether the switch's one log in again concerns whoever is looking. Only within the 14 days (SW-7), and
 * only for an account that existed before the switch: the Home card's rule (updateCardDue, which the server works out
 * from when the account was made). Logged out it can't be told, and the people the switch logged out are who it's
 * for, so it shows; while who's looking is still unknown, it doesn't.
 * TO REVIEW: updateCardDue also ends when Home's card is dismissed, so after that the note and the question go too.
 */
export function switchConcerns(me: Me | null | undefined, inWindow: boolean): boolean {
  if (!inWindow || me === undefined) return false;
  return me === null || !!me.updateCardDue;
}

/** SW-7, SWW-5 (#1611), FD-1 (#1832): the 14 days after carried-over logins ended, for those it concerns. */
export function useJustAfterTheSwitch(now = Date.now()): boolean {
  const { data } = useChangelog();
  const { data: me } = useMe();
  return switchConcerns(me, loggedOutOnceShows(now, sessionsEndAt(data)));
}
