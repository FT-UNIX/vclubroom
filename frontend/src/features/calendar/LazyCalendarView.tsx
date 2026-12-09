import { lazy, Suspense } from "react";
import { Skeleton } from "@/shared/ui/skeleton";
import type { CalendarItem, CalendarRange } from "./api";
import type { CalendarDeadline } from "./CalendarView";

const load = () => import("./CalendarView");

// FullCalendar and its date polyfill (about 67 KB): only when Month or Week is picked (E43-S15), never in the List
// view the calendar opens on, nor on the club page (which shows upcoming events from this feature).
const CalendarView = lazy(() => load().then((m) => ({ default: m.CalendarView })));

/** Starts loading the grid's code (pointing at or focusing the view switch), without waiting. */
export function preloadCalendarGrid() {
  void load().catch(() => { /* the pick retries; a failed chunk is the error boundary's */ });
}

export function LazyCalendarView(props: {
  items: CalendarItem[]; showClub: boolean; onRangeChange: (range: CalendarRange) => void; deadlines?: CalendarDeadline[];
  view: "month" | "week"; date: string;
}) {
  return (
    // The grid card's size while its code loads, so nothing moves when it arrives (PT-15 List view)
    <Suspense fallback={<Skeleton className={props.view === "month" ? "h-[41rem] rounded-xl" : "h-[90rem] rounded-xl"} aria-hidden="true" />}>
      <CalendarView {...props} />
    </Suspense>
  );
}
