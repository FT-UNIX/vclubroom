import { CheckIcon, StarIcon, XIcon } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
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
 * Going / Maybe / Can't go (BR-22; the words are U-62 A's, #1260, the API's values stay), with the counts. Pressing your current answer takes it back. Closed once
 * the event has ended or was cancelled (the server says so in canRsvp). The answer shows at once (#1176): the counts
 * move with it while it saves, and go back, with the reason, if it fails.
 */
export function RsvpButtons({ event }: { event: ClubEvent }) {
  const rsvp = useRsvp(event.id ?? "");
  const [wentGoing, setWentGoing] = useState(false);              // PU-1: the reminder offer, right after "Going"
  const saving = rsvp.isPending;
  const meaningId = useId();
  const mine = saving ? (rsvp.variables ?? undefined) : event.myRsvp;
  const counts: Partial<Record<RsvpStatus, number>> = {
    GOING: shifted(event.going, "GOING", event.myRsvp, mine),
    INTERESTED: shifted(event.interested, "INTERESTED", event.myRsvp, mine),
  };

  function answer(status: RsvpStatus) {
    if (saving) return;                                                       // one answer at a time
    const next = mine === status ? null : status;
    rsvp.mutate(next, {
      onError: () => toast.error("Couldn't save your answer. Try again."),     // design QA, #343
      onSuccess: () => { if (next === "GOING") setWentGoing(true); },
    });
  }

  if (!event.canRsvp) {
    return (
      <p className="text-sm text-muted-foreground">
        {/* ED-2: a cancelled event never "went" */}
        {event.status === "CANCELLED" ? "Cancelled. Answers are closed." : event.going ? `Ended. ${event.going} said they'd go.` : "Ended."}
      </p>
    );
  }
  const meaning = event.myRsvp === "INTERESTED" ? "You might go." : event.myRsvp === "NOT_GOING" ? "You can't go." : "";
  return (
    <div className="space-y-2">
    <div role="group" aria-label="Your answer" className="flex flex-wrap gap-2">
      {CHOICES.map(({ status, label, icon: Icon }) => {
        const pressed = mine === status;
        return (
          // F381-1: the pressed answer is described by what it means, so focusing it reads "You might go." too
          <Button key={status} data-rsvp={status} variant={pressed ? "default" : "outline"} aria-pressed={pressed} aria-disabled={saving || undefined}
            aria-describedby={pressed && meaning ? meaningId : undefined}
            aria-label={counts[status] === undefined ? label : `${label}, ${counts[status]}`}
            onClick={() => answer(status)} className={cn(pressed && "shadow-sm")}>
            <Icon aria-hidden="true" />
            {label}
            {counts[status] !== undefined && <span className="tabular-nums opacity-80">{counts[status]}</span>}
          </Button>
        );
      })}
      {/* #1260 (calendar.md): an answer other than Going says what it means. KA-1: one polite region that is always
          there and whose text is replaced, so a change of answer is read once and lines never stack */}
      <p id={meaningId} role="status" className="basis-full text-sm text-muted-foreground empty:hidden">{meaning}</p>
    </div>
    {/* KJ-2: after Turn on or Not now, back to Going */}
    {wentGoing && event.myRsvp === "GOING" && <PushOffer moment="events" text="Want a reminder on this device the day before?"
      spoken="Want a reminder on this device the day before? Turn on is just below the Going button."
      returnFocus={() => document.querySelector<HTMLElement>('[data-rsvp="GOING"]')?.focus()} />}
    </div>
  );
}

/** A count as it will be once my answer moves from `before` to `after`. */
function shifted(count: number | undefined, status: RsvpStatus, before: RsvpStatus | null | undefined, after: RsvpStatus | null | undefined) {
  return Math.max(0, (count ?? 0) - (before === status ? 1 : 0) + (after === status ? 1 : 0));
}
