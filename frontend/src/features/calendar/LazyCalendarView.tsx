import { ErrorState } from "@/shared/ui/ErrorState";
import { onDemand } from "@/shared/ui/onDemand";
import { Skeleton } from "@/shared/ui/skeleton";
import type { CalendarItem, CalendarRange } from "./api";
import type { CalendarDeadline } from "./CalendarView";

const load = () => import("./CalendarView");

// FullCalendar and its date polyfill (about 67 KB): only when Month or Week is picked (E43-S15), never in the List
// view the calendar opens on, nor on the club page (which shows upcoming events from this feature).
// LZ-6 (#1697): a grid that can't load says so in its place, with Try again (the List view still works)
const CalendarView = onDemand(() => load().then((m) => m.CalendarView));

/** Starts loading the grid's code (pointing at or focusing the view switch), without waiting. */
export function preloadCalendarGrid() {
  void load().catch(() => { /* the grid's own render tries again, and says so if it can't (LZ-6) */ });
}

export function LazyCalendarView(props: {
  items: CalendarItem[]; showClub: boolean; onRangeChange: (range: CalendarRange) => void; deadlines?: CalendarDeadline[];
  view: "month" | "week"; date: string;
}) {
  return (
    // The grid card's size while its code loads, so nothing moves when it arrives (PT-15 List view)
    <CalendarView {...props} loading={<Skeleton className={props.view === "month" ? "h-[41rem] rounded-xl" : "h-[90rem] rounded-xl"} aria-hidden="true" />}
                  failed={(retry) => <ErrorState compact what="the calendar" onRetry={retry} />} />
  );
}
