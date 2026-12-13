import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useMe } from "@/features/auth";
import { useMyPresence } from "@/features/presence";
import { Button } from "@/shared/ui/button";
import { InstallGuide, sayOutcome } from "./PushSettings";
import { useOnline, usePushState, useTurnOnPush } from "./push";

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

function markShown(userId: string, moment: OfferMoment) {
  const offers = read(userId);
  if (!offers.shown.includes(moment)) write(userId, { ...offers, shown: [...offers.shown, moment] });
}

/**
 * The in-app card that comes before the browser's prompt (PU-1): "Get a notification when Carol replies?" with Turn on
 * and Not now. Only when push is off (or needs the Home Screen app on iOS), never while Busy, never in the first session.
 * `when` says the moment has come (a message sent, an RSVP of Going). Not a focus target; a region named for what it is.
 */
export function PushOffer({ moment, text, when = true }: { moment: OfferMoment; text: string; when?: boolean }) {
  const { data: me } = useMe();
  const { data: state } = usePushState();
  const { state: presence } = useMyPresence();
  const online = useOnline();
  const turnOn = useTurnOnPush();
  const [shown, setShown] = useState(false);
  const [closed, setClosed] = useState(false);
  const [guide, setGuide] = useState(false);
  const userId = me?.id;
  const offerable = state === "off" || state === "install";

  useEffect(() => {
    if (shown || !when || !userId || !offerable || presence === "BUSY" || !mayOffer(userId, moment)) return;
    markShown(userId, moment);
    setShown(true);
  }, [shown, when, userId, offerable, presence, moment]);

  if (!shown || closed || !userId) return guide ? <InstallGuide open onClose={() => setGuide(false)} /> : null;

  const later = () => { notNow(userId); setClosed(true); };
  const on = () => {
    if (state === "install") { setGuide(true); setClosed(true); return; }     // iOS in the browser: the Home Screen first (PU-2)
    turnOn.mutate(undefined, {
      onSuccess: (outcome) => {
        sayOutcome(outcome);
        if (outcome === "dismissed") later(); else setClosed(true);
      },
      onError: () => toast.error("Couldn't turn on push. Try again.", { action: { label: "Retry", onClick: on } }),   // the card stays
    });
  };

  return (
    <section aria-label="Notification offer" className="mb-2 flex flex-wrap items-center gap-2 rounded-lg border bg-card px-3 py-2 text-sm">
      <p className="mr-auto">{text}</p>
      {!online && <span className="text-xs text-muted-foreground">You're offline.</span>}
      <Button variant="outline" size="sm" disabled={!online || turnOn.isPending} onClick={on}>Turn on</Button>
      <Button variant="ghost" size="sm" onClick={later}>Not now</Button>
    </section>
  );
}
