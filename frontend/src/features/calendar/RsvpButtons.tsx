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
 * the event has ended or was cancelled (the server says so in canRsvp).
 */
export function RsvpButtons({ event }: { event: ClubEvent }) {
  const rsvp = useRsvp(event.id ?? "");
  const [wentGoing, setWentGoing] = useState(false);              // PU-1: the reminder offer, right after "Going"
  const counts: Partial<Record<RsvpStatus, number>> = { GOING: event.going ?? 0, INTERESTED: event.interested ?? 0 };

  function answer(status: RsvpStatus) {
    const next = event.myRsvp === status ? null : status;
    rsvp.mutate(next, { onError: (error) => toast.error(error.message), onSuccess: () => { if (next === "GOING") setWentGoing(true); } });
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
        const pressed = event.myRsvp === status;
        return (
          <Button key={status} variant={pressed ? "default" : "outline"} aria-pressed={pressed} disabled={rsvp.isPending}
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
