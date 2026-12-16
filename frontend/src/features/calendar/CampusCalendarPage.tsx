import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useGoalDeadlines } from "@/features/goals";
import { api } from "@/shared/api/client";
import { Link } from "@/shared/navigation";
import { Button, buttonVariants } from "@/shared/ui/button";
import { PageHeader } from "@/shared/ui/PageHeader";
import { Tabs, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import { type CalendarRange, useCampusCalendar } from "./api";
import { CalendarFeedButton } from "./CalendarFeedPanel";
import { EventsCalendar, PERIOD_HEADING } from "./EventsCalendar";
import { failedLoad } from "@/shared/ui/failedLoad";

/**
 * /calendar: my clubs' events first, or everything I can see on campus (calendar.md §8.2, U-61 A: it opens on My
 * clubs), and my feed for calendar apps (E11-S05).
 */
export function CampusCalendarPage() {
  const [scope, setScope] = useState<"all" | "mine">("mine");              // CA-2 (#1536, U-61 A)
  const [range, setRange] = useState<CalendarRange | null>(null);
  const calendar = useCampusCalendar(scope, range);
  const items = calendar.data ?? [];
  // CA-2: with no clubs, My clubs says so and offers the way to some (Home's list of clubs, the same query)
  const { data: clubs } = useQuery({
    queryKey: ["me", "memberships"],
    queryFn: async () => (await api.GET("/api/me/memberships")).data ?? [],
  });
  const noClubs = Array.isArray(clubs) && clubs.length === 0;
  // E36-S02: due dates of the goals I joined.
  // load-state: goal due dates drawn over the events; the events are guarded
  const { data: due = [] } = useGoalDeadlines(range ? { from: range.from.slice(0, 10), to: range.to.slice(0, 10) } : null);
  const deadlines = due.map((d) => ({ id: d.itemId ?? "", title: `${d.clubName} · ${d.goalTitle}: ${d.itemTitle}`, date: d.dueOn ?? "",
    link: `/c/${d.clubSlug}/goals/${d.goalId}` }));
  // #1536: the button goes with the line it sat in, so focus goes to the calendar's heading
  const seeEverything = <Button variant="outline" size="sm" onClick={() => {
    setScope("all");
    requestAnimationFrame(() => document.getElementById(PERIOD_HEADING)?.focus());
  }}>See everything</Button>;

  return (
    <>
      <PageHeader title="Calendar" actions={<CalendarFeedButton />} />
      <Tabs value={scope} onValueChange={(value) => setScope(value as "all" | "mine")} className="mb-4">
        <TabsList>
          <TabsTrigger value="mine">My clubs</TabsTrigger>
          <TabsTrigger value="all">Everything</TabsTrigger>
        </TabsList>
      </Tabs>
      <EventsCalendar items={items} loading={calendar.isPending} failed={failedLoad(calendar, "the events", { compact: true })} showClub
                      onRangeChange={setRange} deadlines={deadlines} next={{ scope }}
                      empty={scope !== "mine" ? undefined : noClubs
                        ? { line: () => "You're not in any clubs yet.", actions: <><Link to="/clubs" className={buttonVariants({ variant: "outline", size: "sm" })}>Browse clubs</Link>{seeEverything}</> }
                        // #1536: the line names the tab; Everything keeps "No events in December." with what comes next
                        : { line: (when) => `No events in your clubs ${when}.`, actions: seeEverything }} />
    </>
  );
}
