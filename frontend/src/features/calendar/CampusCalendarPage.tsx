import { useState } from "react";
import { useGoalDeadlines } from "@/features/goals";
import { PageHeader } from "@/shared/ui/PageHeader";
import { Tabs, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import { type CalendarRange, useCampusCalendar } from "./api";
import { CalendarFeedButton } from "./CalendarFeedPanel";
import { EventsCalendar } from "./EventsCalendar";
import { failedLoad } from "@/shared/ui/failedLoad";

/** /calendar: every event I can see on campus, or only my clubs' (calendar.md §8.2), and my feed for calendar apps (E11-S05). */
export function CampusCalendarPage() {
  const [scope, setScope] = useState<"all" | "mine">("all");
  const [range, setRange] = useState<CalendarRange | null>(null);
  const calendar = useCampusCalendar(scope, range);
  const items = calendar.data ?? [];
  // E36-S02: due dates of the goals I joined.
  // load-state: goal due dates drawn over the events; the events are guarded
  const { data: due = [] } = useGoalDeadlines(range ? { from: range.from.slice(0, 10), to: range.to.slice(0, 10) } : null);
  const deadlines = due.map((d) => ({ id: d.itemId ?? "", title: `${d.clubName} · ${d.goalTitle}: ${d.itemTitle}`, date: d.dueOn ?? "",
    link: `/c/${d.clubSlug}/goals/${d.goalId}` }));

  return (
    <>
      <PageHeader title="Campus calendar" actions={<CalendarFeedButton />} />
      <Tabs value={scope} onValueChange={(value) => setScope(value as "all" | "mine")} className="mb-4">
        <TabsList>
          <TabsTrigger value="all">All events</TabsTrigger>
          <TabsTrigger value="mine">My clubs</TabsTrigger>
        </TabsList>
      </Tabs>
      <EventsCalendar items={items} loading={calendar.isPending} failed={failedLoad(calendar, "the events", { compact: true })} showClub onRangeChange={setRange} deadlines={deadlines} next={{ scope }} />
    </>
  );
}
