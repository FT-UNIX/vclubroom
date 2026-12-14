/**
 * What this device remembers about push offers (PU-1): kept apart from the card, so the shell notes the first visit
 * without loading the card's code (#541's size budget).
 */
/** The moments an offer may show (PU-1), each at most once per account and device. */
export type OfferMoment = "messages" | "events";

const DAY = 86_400_000;
const FIRST_SEEN = "clubroom.firstSeen";
const FIRST_SESSION = "clubroom.firstSession";
const keyOf = (userId: string) => `clubroom.pushOffer.${userId}`;

type Offers = { notNow: number; hiddenUntil: number; shown: OfferMoment[] };

function read(userId: string): Offers {
  try {
    return { notNow: 0, hiddenUntil: 0, shown: [], ...JSON.parse(localStorage.getItem(keyOf(userId)) ?? "{}") as Partial<Offers> };
  } catch {
    return { notNow: 0, hiddenUntil: 0, shown: [] };
  }
}
const write = (userId: string, offers: Offers) => localStorage.setItem(keyOf(userId), JSON.stringify(offers));

/** Notes this device's first visit; that whole session gets no offers (PU-1). Called once per page load. */
export function noteFirstVisit() {
  try {
    if (localStorage.getItem(FIRST_SEEN)) return;
    localStorage.setItem(FIRST_SEEN, String(Date.now()));
    sessionStorage.setItem(FIRST_SESSION, "1");
  } catch { /* storage off: offers just show, as for anyone else */ }
}

/** Whether this moment may still offer push on this device: not shown before, not snoozed, not stopped, not the first session. */
export function mayOffer(userId: string, moment: OfferMoment, now = Date.now()): boolean {
  if (sessionStorage.getItem(FIRST_SESSION)) return false;
  const offers = read(userId);
  return offers.notNow < 3 && offers.hiddenUntil <= now && !offers.shown.includes(moment);
}

/** "Not now", or a prompt closed without a choice: no cards on this device for 14 days, and none ever after the third. */
export function notNow(userId: string, now = Date.now()) {
  const offers = read(userId);
  write(userId, { ...offers, notNow: offers.notNow + 1, hiddenUntil: now + 14 * DAY });
}

export function markShown(userId: string, moment: OfferMoment) {
  const offers = read(userId);
  if (!offers.shown.includes(moment)) write(userId, { ...offers, shown: [...offers.shown, moment] });
}
