import { useEffect, useState } from "react";
import { useMe } from "@/features/auth";
import { useMyPresence } from "@/features/presence";
import { Button } from "@/shared/ui/button";
import { toastError } from "@/shared/ui/toastError";
import { BlockedHelp, InstallGuide, sayOutcome } from "./PushSettings";
import { useOnline, usePushState, useTurnOnPush } from "./push";
import { markShown, mayOffer, notNow, type OfferMoment } from "./pushOffers";
import { useOnScreenKeyboard } from "@/shared/lib/useOnScreenKeyboard";

export { mayOffer, noteFirstVisit, notNow, type OfferMoment } from "./pushOffers";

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
  const [blockedHelp, setBlockedHelp] = useState(false);
  const keyboard = useOnScreenKeyboard();
  const userId = me?.id;
  const offerable = state === "off" || state === "install";

  useEffect(() => {
    if (shown || !when || !userId || !offerable || presence === "BUSY" || !mayOffer(userId, moment)) return;
    markShown(userId, moment);
    setShown(true);
  }, [shown, when, userId, offerable, presence, moment]);

  if (!shown || closed || !userId) {
    if (guide) return <InstallGuide open onClose={() => setGuide(false)} />;
    return blockedHelp ? <BlockedHelp open onClose={() => setBlockedHelp(false)} /> : null;
  }
  // F345-2 (PU-1): never while the on-screen keyboard is up, so it can't push the composer under it; it comes back after
  if (keyboard) return null;

  const later = () => { notNow(userId); setClosed(true); };
  const turningOn = turnOn.isPending;
  const on = () => {
    if (state === "install") { setGuide(true); setClosed(true); return; }     // iOS in the browser: the Home Screen first (PU-2)
    turnOn.mutate(undefined, {
      onSuccess: (outcome) => {
        sayOutcome(outcome, () => setBlockedHelp(true));
        if (outcome === "dismissed") later(); else setClosed(true);
      },
      onError: (error) => toastError(error, "turn on push", { retry: on }),   // the card stays (F345-11)
    });
  };

  return (
    <section aria-label="Notification offer" className="mb-2 flex flex-wrap items-center gap-2 rounded-lg border bg-card px-3 py-2 text-sm">
      <p className="mr-auto">{text}</p>
      {!online && <span id={`push-offer-offline-${moment}`} className="text-xs text-muted-foreground">You're offline.</span>}
      {/* FC2-5 busy while it works; F345-10 offline: focusable, pointing at the line that says why */}
      <Button variant="outline" size="sm" busy={turningOn} onClick={on}
              {...(online ? {} : { disabled: true, focusableWhenDisabled: true, "aria-describedby": `push-offer-offline-${moment}` })}>Turn on</Button>
      <Button variant="ghost" size="sm" onClick={later}>Not now</Button>
    </section>
  );
}
