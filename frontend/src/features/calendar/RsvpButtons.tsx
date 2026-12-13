import { CheckIcon, StarIcon, XIcon } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { ApiError } from "@/shared/api/errors";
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
  const saving = rsvp.isPending;
  const meaningId = useId();
  const mine = saving ? (rsvp.variables ?? undefined) : event.myRsvp;
  const counts: Partial<Record<RsvpStatus, number>> = {
    GOING: shifted(event.going, "GOING", event.myRsvp, mine),
    INTERESTED: shifted(event.interested, "INTERESTED", event.myRsvp, mine),
  };

  function answer(status: RsvpStatus) {
    if (loadedOffline || saving) return;                                      // offline from the start (EA-3); one answer at a time
    setFailure(null);
    rsvp.mutate(mine === status ? null : status, {
      onError: (error) => {
        // The design lead: a drop mid-save leaves the answer as it was and says so, trying again once back online
        if (!(error instanceof ApiError) && navigator.onLine === false) {
          window.addEventListener("online", () => answer(status), { once: true });
          toast.error("You're offline. We'll try again when you're back.", { action: { label: "Try again", onClick: () => answer(status) } });
          return;
        }
        setFailure(answerFailure(error));                                     // EA-1: under the buttons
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
  const meaning = event.myRsvp === "INTERESTED" ? "You might go." : event.myRsvp === "NOT_GOING" ? "You can't go." : "";
  return (
    <div className="space-y-2">
    <div role="group" aria-label="Your answer" aria-describedby={failure || loadedOffline ? `rsvp-failure-${event.id}` : undefined} className="flex flex-wrap gap-2">
      {CHOICES.map(({ status, label, icon: Icon }) => {
        const pressed = mine === status;
        return (
          // F381-1: the pressed answer is described by what it means, so focusing it reads "You might go." too
          <Button key={status} variant={pressed ? "default" : "outline"} aria-pressed={pressed} aria-disabled={saving || loadedOffline || undefined}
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
    <p id={`rsvp-failure-${event.id}`} role="alert" className="text-sm text-destructive-ink empty:hidden">{loadedOffline ? "You're offline." : failure}</p>
    </div>
  );
}

/** A count as it will be once my answer moves from `before` to `after`. */
function shifted(count: number | undefined, status: RsvpStatus, before: RsvpStatus | null | undefined, after: RsvpStatus | null | undefined) {
  return Math.max(0, (count ?? 0) - (before === status ? 1 : 0) + (after === status ? 1 : 0));
}
