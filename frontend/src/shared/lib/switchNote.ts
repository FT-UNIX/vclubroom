import { readPerson, writePerson } from "./personStorage";

/**
 * WN-2 (#1861): this browser remembers that the person logged in had an account before the switch (their updateCardDue
 * was seen true), so "Logged out once?" outlasts Home's update card: dismissing the card ends updateCardDue. Per person
 * (personStorage keys it by their id, and logging out here wipes it), and only until the 14 days end.
 */
const EXISTED_BEFORE = "switch.existedBefore";

/** Written only for someone logged in whose updateCardDue is true (WN-2's conditions). */
export function rememberExistedBefore(me: { id?: string; updateCardDue?: boolean } | null | undefined) {
  if (me?.id && me.updateCardDue) writePerson("local", EXISTED_BEFORE, "1");
}

export function existedBefore(me: { id?: string } | null | undefined): boolean {
  return !!me?.id && readPerson("local", EXISTED_BEFORE) === "1";
}

/** The window has ended: nothing left to say. */
export function forgetExistedBefore() {
  writePerson("local", EXISTED_BEFORE, null);
}
