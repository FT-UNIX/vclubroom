import { useEffect } from "react";
import { type Me, useMe } from "@/features/auth";
import { readPerson, writePerson } from "@/shared/lib/personStorage";
import { useChangelog } from "./api";
import { loggedOutOnceShows, sessionsEndAt } from "./releaseNotes";

/**
 * FD-1 (#1832): whether the switch's one log in again concerns whoever is looking. Only within the 14 days (SW-7), and
 * only for an account that existed before the switch: the Home card's rule (updateCardDue, which the server works out
 * from when the account was made). Logged out it can't be told, and the people the switch logged out are who it's
 * for, so it shows; while who's looking is still unknown, it doesn't.
 * WN-2 (#1861): or one this browser saw before the switch for the person logged in, so dismissing Home's card (which ends
 * updateCardDue) doesn't hide it.
 */
export function switchConcerns(me: Me | null | undefined, inWindow: boolean, existedBefore = false): boolean {
  if (!inWindow || me === undefined) return false;
  return me === null || !!me.updateCardDue || existedBefore;
}

/**
 * WN-2 (#1861): dismissing Home's update card ends updateCardDue, which also hid "Logged out once?" for good. So when
 * updateCardDue is seen true for the person logged in, this browser remembers that their account existed before the
 * switch (per person: another person here never inherits it, and logging out here wipes it), until the 14 days end.
 */
const EXISTED_BEFORE = "switch.existedBefore";
const WINDOW_MS = 14 * 24 * 60 * 60 * 1000;

/** SW-7, SWW-5 (#1611), FD-1 (#1832), WN-2 (#1861): the 14 days after carried-over logins ended, for those it concerns. */
export function useJustAfterTheSwitch(now = Date.now()): boolean {
  const { data } = useChangelog();
  const { data: me } = useMe();
  const from = sessionsEndAt(data);
  const over = !!from && now >= Date.parse(from) + WINDOW_MS;
  useEffect(() => {
    if (!me?.id) return;                                              // only for someone logged in
    if (over) writePerson("local", EXISTED_BEFORE, null);             // the window has ended: nothing left to say
    else if (me.updateCardDue) writePerson("local", EXISTED_BEFORE, "1");
  }, [me?.id, me?.updateCardDue, over]);
  const existedBefore = !!me?.id && readPerson("local", EXISTED_BEFORE) === "1";
  return switchConcerns(me, loggedOutOnceShows(now, from), existedBefore);
}
