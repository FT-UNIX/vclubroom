import { CheckIcon, StarIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { PushOffer } from "@/features/notifications";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { type ClubEvent, type RsvpStatus, useRsvp } from "./api";

const CHOICES: { status: RsvpStatus; label: string; icon: typeof CheckIcon }[] = [
  { status: "GOING", label: "Going", icon: CheckIcon },
  { status: "INTERESTED", label: "Interested", icon: StarIcon },
  { status: "NOT_GOING", label: "Not going", icon: XIcon },
];

/**
 * Going / Interested / Not going (BR-22), with the counts. Pressing your current answer takes it back. Closed once
 * the event has ended or was cancelled (the server says so in canRsvp). The answer shows at once (#1176): the counts
 * move with it while it saves, and go back, with the reason, if it fails.
 */
export function RsvpButtons({ event }: { event: ClubEvent }) {
  const rsvp = useRsvp(event.id ?? "");
  const [wentGoing, setWentGoing] = useState(false);              // PU-1: the reminder offer, right after "Going"
  const saving = rsvp.isPending;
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
        {event.status === "CANCELLED" ? "Answers are closed." : "This event is over."} {event.going ?? 0} went, {event.interested ?? 0} were interested.
      </p>
    );
  }
  return (
    <div className="space-y-2">
    <div role="group" aria-label="Your answer" className="flex flex-wrap gap-2">
      {CHOICES.map(({ status, label, icon: Icon }) => {
        const pressed = mine === status;
        return (
          <Button key={status} variant={pressed ? "default" : "outline"} aria-pressed={pressed} aria-disabled={saving || undefined}
            aria-label={counts[status] === undefined ? label : `${label}, ${counts[status]}`}
            onClick={() => answer(status)} className={cn(pressed && "shadow-sm")}>
            <Icon aria-hidden="true" />
            {label}
            {counts[status] !== undefined && <span className="tabular-nums opacity-80">{counts[status]}</span>}
          </Button>
        );
      })}
    </div>
    {wentGoing && event.myRsvp === "GOING" && <PushOffer moment="events" text="Want a reminder on this device the day before?" />}
    </div>
  );
}

/** A count as it will be once my answer moves from `before` to `after`. */
function shifted(count: number | undefined, status: RsvpStatus, before: RsvpStatus | null | undefined, after: RsvpStatus | null | undefined) {
  return Math.max(0, (count ?? 0) - (before === status ? 1 : 0) + (after === status ? 1 : 0));
}
