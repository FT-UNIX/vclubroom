import { PlusIcon } from "lucide-react";
import { useState } from "react";
import { useOutletContext } from "@/shared/navigation";
import { useGoalDeadlines } from "@/features/goals";
import { can, useMyMembership } from "@/features/membership";
import { Button } from "@/shared/ui/button";
import { type CalendarRange, useClubCalendar } from "./api";
import { EventsCalendar } from "./EventsCalendar";
import { LazyEventDialog, preloadEventDialog, useEventDialogLoading } from "./LazyEventDialog";
import { failedLoad } from "@/shared/ui/failedLoad";

/**
 * /c/:slug/events: the club's calendar (the events of spaces I can read), and New event for event managers.
 * The club comes from the frame's outlet context, like the membership pages.
 */
export function ClubEventsPage() {
  const club = useOutletContext<{ id?: string; status?: string }>();
  const { data: membership } = useMyMembership(club.id ?? "");
  const [open, setOpen] = useState(false);
  const [range, setRange] = useState<CalendarRange | null>(null);
  const calendar = useClubCalendar(club.id ?? "", range);
  const items = calendar.data ?? [];
  const canSchedule = club.status === "ACTIVE" && can(membership, "EVENT_MANAGE");
  const dates = range ? { from: range.from.slice(0, 10), to: range.to.slice(0, 10) } : null;
  // load-state: goal due dates drawn over the events; the events are guarded
  const { data: due = [] } = useGoalDeadlines(membership?.member ? dates : null, club.id);       // E36-S02
  const slug = useOutletContext<{ slug?: string }>().slug;
  const deadlines = due.map((d) => ({ id: d.itemId ?? "", title: `${d.goalTitle}: ${d.itemTitle}`, date: d.dueOn ?? "", link: `/c/${slug}/goals/${d.goalId}` }));

  const formLoading = useEventDialogLoading(open);                // LD-1 (PT-30)
  return (
    <section className="space-y-4">
      {/* VS-1 (#1758): at large text New event takes its own line rather than push the page sideways */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">Events</h2>
        {canSchedule && <Button busy={formLoading} onPointerEnter={preloadEventDialog} onFocus={preloadEventDialog} onClick={() => setOpen(true)}><PlusIcon /> New event</Button>}
      </div>
      <EventsCalendar items={items} loading={calendar.isPending} failed={failedLoad(calendar, "the events", { compact: true })} showClub={false} onRangeChange={setRange} deadlines={deadlines} next={{ clubId: club.id ?? "" }} />
      <LazyEventDialog clubId={club.id ?? ""} open={open} onOpenChange={setOpen} />
    </section>
  );
}
