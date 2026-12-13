import { CheckIcon, StarIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ApiError } from "@/shared/api/errors";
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
/** EA-1 (events-attendee-2.md, XP-1): why an answer failed, shown under the buttons, never as a toast. */
export function answerFailure(error: Error): string {
  if (error instanceof ApiError) {
    if (error.code === "RSVP_CLOSED") return "Answers are closed for this event.";
    if (error.status === 403) return "You can't answer this event any more.";
    if (error.status === 404) return "This event was deleted.";
  }
  return "Couldn't save your answer. Try again.";
}

export function RsvpButtons({ event }: { event: ClubEvent }) {
  const [failure, setFailure] = useState<string | null>(null);
  // EA-3: offline when the page loaded, the buttons say so and do nothing
  const [loadedOffline] = useState(() => typeof navigator !== "undefined" && navigator.onLine === false);
  const rsvp = useRsvp(event.id ?? "");
  const counts: Partial<Record<RsvpStatus, number>> = { GOING: event.going ?? 0, INTERESTED: event.interested ?? 0 };

  function answer(status: RsvpStatus) {
    if (loadedOffline) return;
    setFailure(null);
    rsvp.mutate(event.myRsvp === status ? null : status, {
      onError: (error) => {
        // The design lead: a drop mid-save leaves the answer as it was and says so, trying again once back online
        if (!(error instanceof ApiError) && navigator.onLine === false) {
          window.addEventListener("online", () => answer(status), { once: true });
          toast.error("You're offline. We'll try again when you're back.", { action: { label: "Try again", onClick: () => answer(status) } });
          return;
        }
        setFailure(answerFailure(error));
      },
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
    <div role="group" aria-label="Your answer" aria-describedby={failure || loadedOffline ? `rsvp-failure-${event.id}` : undefined} className="flex flex-wrap gap-2">
      {CHOICES.map(({ status, label, icon: Icon }) => {
        const pressed = event.myRsvp === status;
        return (
          <Button key={status} variant={pressed ? "default" : "outline"} aria-pressed={pressed} disabled={rsvp.isPending} aria-disabled={loadedOffline || undefined}
            aria-label={counts[status] === undefined ? label : `${label}, ${counts[status]}`}
            onClick={() => answer(status)} className={cn(pressed && "shadow-sm")}>
            <Icon aria-hidden="true" />
            {label}
            {counts[status] !== undefined && <span className="tabular-nums opacity-80">{counts[status]}</span>}
          </Button>
        );
      })}
    </div>
    <p id={`rsvp-failure-${event.id}`} role="alert" className="text-sm text-destructive-ink empty:hidden">{loadedOffline ? "You're offline." : failure}</p>
    </div>
  );
}
