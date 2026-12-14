import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useMe } from "@/features/auth";
import { useMyPresence } from "@/features/presence";
import { Button } from "@/shared/ui/button";
import { BlockedHelp, InstallGuide, sayOutcome } from "./PushSettings";
import { useOnline, usePushState, useTurnOnPush } from "./push";
import { markShown, mayOffer, notNow, type OfferMoment } from "./pushOffers";
import { useOnScreenKeyboard } from "@/shared/lib/useOnScreenKeyboard";

export { mayOffer, noteFirstVisit, notNow, type OfferMoment } from "./pushOffers";

/**
 * The in-app card that comes before the browser's prompt (PU-1): "Get a notification when Carol replies?" with Turn on
 * and Not now. Only when push is off (or needs the Home Screen app on iOS), never while Busy, never in the first session.
 * `when` says the moment has come (a message sent, an RSVP of Going). Not a focus target; a region named for what it is.
 * KJ-1 (#1378): `spoken` is said once, politely, when it appears ("… Turn on is just above the message box."), focus
 * staying where it is. KJ-2: after Turn on or Not now, `returnFocus` puts focus back (the composer, the Going button).
 */
export function PushOffer({ moment, text, when = true, spoken, returnFocus }: {
  moment: OfferMoment; text: string; when?: boolean; spoken?: string; returnFocus?: () => void;
}) {
  const { data: me } = useMe();
  const { data: state } = usePushState();
  const { state: presence } = useMyPresence();
  const online = useOnline();
  const turnOn = useTurnOnPush();
  const [shown, setShown] = useState(false);
  const [closed, setClosed] = useState(false);
  const [guide, setGuide] = useState(false);
  const [said, setSaid] = useState("");
  const [blockedHelp, setBlockedHelp] = useState(false);
  const keyboard = useOnScreenKeyboard();
  const userId = me?.id;
  const offerable = state === "off" || state === "install";

  useEffect(() => {
    if (shown || !when || !userId || !offerable || presence === "BUSY" || !mayOffer(userId, moment)) return;
    markShown(userId, moment);
    setShown(true);
  }, [shown, when, userId, offerable, presence, moment]);

  // KJ-1: the region below is there from the start, so filling it a moment after the card appears is read out once;
  // PC-2: only while the card is on screen, so not while the phone keyboard hides it (it's said when it comes back)
  const heard = useRef(false);
  useEffect(() => {
    if (!shown || closed) { setSaid(""); return; }
    if (keyboard || heard.current) return;
    const timer = window.setTimeout(() => { heard.current = true; setSaid(spoken ?? text); }, 150);
    return () => window.clearTimeout(timer);
  }, [shown, closed, keyboard, spoken, text]);
  const live = <p className="sr-only" aria-live="polite" aria-atomic="true">{said}</p>;

  if (!shown || closed || !userId) {
    return <>{live}{guide && <InstallGuide open onClose={() => setGuide(false)} />}{blockedHelp && <BlockedHelp open onClose={() => setBlockedHelp(false)} />}</>;
  }
  // F345-2 (PU-1): never while the on-screen keyboard is up, so it can't push the composer under it; it comes back after
  if (keyboard) return live;

  const close = () => { setClosed(true); returnFocus?.(); };
  const later = () => { notNow(userId); close(); };
  const turningOn = turnOn.isPending;
  const on = () => {
    if (turningOn) return;                                    // FC2-5: aria-disabled while it works
    if (state === "install") { setGuide(true); setClosed(true); return; }     // iOS in the browser: the Home Screen first (PU-2)
    turnOn.mutate(undefined, {
      onSuccess: (outcome) => {
        sayOutcome(outcome, () => setBlockedHelp(true));
        if (outcome === "dismissed") later(); else close();
      },
      onError: () => toast.error("Couldn't turn on push.", { action: { label: "Try again", onClick: on } }),   // the card stays
    });
  };

  return (<>
    {live}
    <section aria-label="Notification offer" className="mb-2 flex flex-wrap items-center gap-2 rounded-lg border bg-card px-3 py-2 text-sm">
      <p className="mr-auto">{text}</p>
      {!online && <span className="text-xs text-muted-foreground">You're offline.</span>}
      <Button variant="outline" size="sm" disabled={!online} aria-disabled={turningOn || undefined} onClick={on}>Turn on</Button>
      <Button variant="ghost" size="sm" onClick={later}>Not now</Button>
    </section>
  </>);
}
