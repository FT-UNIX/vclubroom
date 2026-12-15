import { formatTime } from "@/shared/lib/dates";
import { personName } from "@/shared/lib/bidi";
import { lazy, Suspense } from "react";
import { DeferredBoundary } from "@/shared/ui/deferredBoundary";
import type { RemovedPostNoteProps } from "./RemovedPostDetails";

const removedDay = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Lisbon", weekday: "short", day: "numeric", month: "short" });

// The rest loads on demand: only moderators and admins ever see a removed post, so Community stays within its size
// budget. A part that can't load is left out, with the boundary's toast (or the update bar after a deploy), and the
// first line stays.
const Details = lazy(() => import("./RemovedPostDetails").then((m) => ({ default: m.RemovedPostDetails })));

/**
 * MO-14 (#1080): what moderators and admins see on a removed post. P620-1: the note and its first line (who removed it
 * and when, from the post's own data) show at once; why, the note, the 90-day line and Restore load inside it.
 */
export function RemovedPostNote(props: RemovedPostNoteProps) {
  const { removal } = props;
  const when = removal.removedAt ? `${removedDay.format(Date.parse(removal.removedAt)).replace(",", "")} at ${formatTime(removal.removedAt)}` : "";
  return (
    <div role="note" className="space-y-1 rounded-md border bg-muted px-3 py-2 text-sm text-muted-foreground">
      {/* the remover's account may be gone: then no name, never "Deleted account" as if someone */}
      <p>{removal.removedBy ? <>Removed by <bdi>{personName(removal.removedBy)}</bdi>{when && ` on ${when}`}.</> : `Removed${when && ` on ${when}`}.`}</p>
      <DeferredBoundary fallback={null} onFailed={() => {}}><Suspense fallback={null}><Details {...props} /></Suspense></DeferredBoundary>
    </div>
  );
}
