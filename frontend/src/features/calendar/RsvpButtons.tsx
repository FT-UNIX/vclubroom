import { CheckIcon, Loader2Icon, StarIcon, XIcon } from "lucide-react";
import { isolate } from "@/shared/lib/bidi";
import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { ApiError } from "@/shared/api/errors";
import { announce } from "@/shared/lib/announce";
import { useOnline } from "@/shared/lib/useOnline";
import { PushOffer } from "@/features/notifications";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { type ClubEvent, type RsvpStatus, useRsvp } from "./api";

const CHOICES: { status: RsvpStatus; label: string; icon: typeof CheckIcon }[] = [
  { status: "GOING", label: "Going", icon: CheckIcon },
  { status: "INTERESTED", label: "Maybe", icon: StarIcon },
  { status: "NOT_GOING", label: "Can't go", icon: XIcon },
];

/**
 * What a saved answer says (AX-8, R7F-22), focus staying on the button. Maybe and Can't go are said by their meaning
 * region (#1260, KA-1), so they aren't announced twice.
 */
const DONE: Partial<Record<RsvpStatus, string>> = { GOING: "Going. Added to your events." };

/**
 * Going / Maybe / Can't go (BR-22; the words are U-62 A's, #1260, the API's values stay), with the counts. Pressing your current answer takes it back. Closed once
 * the event has ended or was cancelled (the server says so in canRsvp). The answer shows at once (#1176): the counts
 * move with it while it saves, and go back, with the reason, if it fails.
 */
/** EA-1 (events-attendee-2.md, XP-1): why an answer failed, shown under the buttons, never as a toast. */
export function answerFailure(error: Error): string {
  if (error instanceof ApiError) {
    if (error.code === "RSVP_CLOSED") return "Answers are closed for this event.";
    if (error.status === 403) return "You can't answer this event any more.";
    if (error.status === 404) return "This event isn't available.";                 // F393-1 (NX-3)
  }
  return "Couldn't save your answer.";                              // with its Try again button (Q393-3)
}

type Target = RsvpStatus | null;                                  // the answer to save; null takes it back

/** `archivedClub`: the club's name when it's archived (EV-1), which is why answers are closed. */
export function RsvpButtons({ event, archivedClub }: { event: ClubEvent; archivedClub?: string }) {
  const [failure, setFailure] = useState<{ line: string; retry?: { target: Target; button: RsvpStatus } } | null>(null);
  // EA-3, Q393-1: while offline the buttons say so and do nothing, following the connection as it comes and goes
  const offline = !useOnline();
  const rsvp = useRsvp(event.id ?? "");
  const [wentGoing, setWentGoing] = useState(false);              // PU-1: the reminder offer, right after "Going"
  const saving = rsvp.isPending;
  const meaningId = useId();
  // #1176: the answer shows at once, and the counts move with it while it saves
  const mine = saving ? (rsvp.variables ?? undefined) : event.myRsvp;
  const counts: Partial<Record<RsvpStatus, number>> = {
    GOING: shifted(event.going, "GOING", event.myRsvp, mine),
    INTERESTED: shifted(event.interested, "INTERESTED", event.myRsvp, mine),
  };
  const [tapped, setTapped] = useState<RsvpStatus | null>(null);       // Q393-4: only that button spins
  // Q393-2: at most one answer waits for the connection, and it's the value to save, not a toggle
  const pending = useRef<{ target: Target; button: RsvpStatus } | null>(null);
  // F393-2: the line belongs to this event; another event's buttons start without it (a good answer clears it in save)
  const [lineFor, setLineFor] = useState(event.id);
  if (lineFor !== event.id) { setLineFor(event.id); setFailure(null); }

  function save(target: Target, button: RsvpStatus) {
    if (rsvp.isPending) return;                                       // one answer at a time
    pending.current = null;
    setFailure(null);
    setTapped(button);
    rsvp.mutate(target, {
      onSuccess: () => {
        const said = target ? DONE[target] : "Answer removed.";
        if (said) announce(said);
        if (target === "GOING") setWentGoing(true);                   // PU-1: the reminder offer, after Going
      },
      onError: (error) => {
        // The design lead: a drop mid-save leaves the answer as it was and says so, trying again once back online
        if (!(error instanceof ApiError) && navigator.onLine === false) {
          pending.current = { target, button };
          toast.error("You're offline. We'll try again when you're back.", { id: `rsvp-offline-${event.id}`,
            action: { label: "Try again", onClick: () => save(target, button) } });
          return;
        }
        const line = answerFailure(error);
        // EA-1: only the generic failure can be tried again; a closed, refused or deleted event can't
        setFailure({ line, retry: error instanceof ApiError && (error.code === "RSVP_CLOSED" || error.status === 403 || error.status === 404) ? undefined : { target, button } });
      },
      onSettled: () => setTapped(null),
    });
  }

  function answer(status: RsvpStatus) {
    if (offline || saving) return;                              // PT-30: aria-disabled, so a press while busy does nothing
    save(mine === status ? null : status, status);
  }

  // back online: the one waiting answer goes, once
  useEffect(() => {
    if (offline || !pending.current) return;
    const { target, button } = pending.current;
    save(target, button);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs when the connection comes back, not per render
  }, [offline]);

  if (!event.canRsvp) {
    return (
      <p className="text-sm text-muted-foreground">
        {/* ED-2: a cancelled event never "went" */}
        {archivedClub ? `${isolate(archivedClub)} is archived, so answers are closed.`
          : event.status === "CANCELLED" ? "Cancelled. Answers are closed." : event.going ? `Ended. ${event.going} said they'd go.` : "Ended."}
      </p>
    );
  }
  const meaning = event.myRsvp === "INTERESTED" ? "You might go." : event.myRsvp === "NOT_GOING" ? "You can't go." : "";
  return (
    <div className="space-y-2">
    <div role="group" aria-label="Your answer" aria-describedby={offline ? `rsvp-offline-${event.id}` : failure ? `rsvp-failure-${event.id}` : undefined} className="flex flex-wrap gap-2">
      {CHOICES.map(({ status, label, icon: Icon }) => {
        const pressed = mine === status;
        return (
          // F381-1: the pressed answer is described by what it means, so focusing it reads "You might go." too
          <Button key={status} variant={pressed ? "default" : "outline"} aria-pressed={pressed} aria-disabled={saving || offline || undefined}
            aria-describedby={pressed && meaning ? meaningId : undefined} aria-busy={tapped === status || undefined}
            aria-label={counts[status] === undefined ? label : `${label}, ${counts[status]}`}
            onClick={() => answer(status)} className={cn(pressed && "shadow-sm")}>
            {tapped === status ? <Loader2Icon aria-hidden="true" className="animate-spin" /> : <Icon aria-hidden="true" />}
            {label}
            {counts[status] !== undefined && <span className="tabular-nums">{counts[status]}</span>}
          </Button>
        );
      })}
      {/* #1260 (calendar.md): an answer other than Going says what it means. KA-1: one polite region that is always
          there and whose text is replaced, so a change of answer is read once and lines never stack */}
      <p id={meaningId} role="status" className="basis-full text-sm text-muted-foreground empty:hidden">{meaning}</p>
    </div>
    {/* F393-2, HP-1: offline is said once, by the app's banner; this line only describes the answers, never live */}
    {offline && <p id={`rsvp-offline-${event.id}`} className="text-sm text-muted-foreground">You're offline.</p>}
    <div id={`rsvp-failure-${event.id}`} role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive-ink empty:hidden">
      {!offline && failure && <>
        {failure.line}
        {failure.retry && (
          <Button type="button" size="sm" variant="outline" onClick={() => save(failure.retry!.target, failure.retry!.button)}>Try again</Button>
        )}
      </>}
    </div>
    {wentGoing && event.myRsvp === "GOING" && <PushOffer moment="events" text="Want a reminder on this device the day before?" />}
    </div>
  );
}

/** A count as it will be once my answer moves from `before` to `after`. */
function shifted(count: number | undefined, status: RsvpStatus, before: RsvpStatus | null | undefined, after: RsvpStatus | null | undefined) {
  return Math.max(0, (count ?? 0) - (before === status ? 1 : 0) + (after === status ? 1 : 0));
}
