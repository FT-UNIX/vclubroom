import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { fromLisbonInput, lisbonDay } from "@/shared/lib/dates";
import { useHydrated } from "@/shared/lib/useHydrated";
import { useMediaQuery } from "@/shared/lib/useMediaQuery";
import { Button } from "@/shared/ui/button";
import { SegmentedControl } from "@/shared/ui/segmented-control";
import { Skeleton } from "@/shared/ui/skeleton";
import { type CalendarItem, type CalendarRange, useNextEvents } from "./api";
import { Link } from "@/shared/navigation";
import { CalendarList } from "./CalendarList";
import type { CalendarDeadline } from "./CalendarView";
import { LazyCalendarView, preloadCalendarGrid } from "./LazyCalendarView";
import { useShortScreen } from "@/shared/lib/visualViewport";

type View = "list" | "month" | "week";

const VIEW_KEY = "calendar.view";

/**
 * A club's Events and /calendar (PT-15, E43-S15): one toolbar (previous and next, the period's title, Today, and
 * Month · Week · List) over our own List, or the Month and Week grids, which load when picked. List is the default;
 * the choice is remembered across visits, one preference for both places. Phones (below 640 px) get List only, with
 * no switch; a remembered Month or Week is kept for wider screens (#1568, the owner's call).
 */
/** The period's heading ("December 2026"), for focus after a change of what the calendar shows (#1536). */
export const PERIOD_HEADING = "calendar-period";

export function EventsCalendar({ items, loading, failed = null, showClub, onRangeChange, deadlines = [], next, empty: emptyNote, now = new Date() }: {
  items: CalendarItem[];
  /** The period's events didn't load (failedLoad): shown in place of the list or grid, never an empty month (PT-18). */
  failed?: ReactNode;
  /** QS-4 (#1181): where to look for what comes after an empty month or week (a club, or the campus scope). */
  next?: { clubId: string } | { scope: "all" | "mine" };
  /** The period's events are on their way: a skeleton, never "No events" too early. */
  loading: boolean;
  showClub: boolean;
  onRangeChange: (range: CalendarRange) => void;
  deadlines?: CalendarDeadline[];
  /** CA-2 (#1536): an empty period's own line instead of "No events …" (given "in December" or "this week"), and more ways
   * on (See everything). */
  empty?: { line?: (when: string) => string; actions?: ReactNode };
  now?: Date;
}) {
  const today = lisbonDay(now);
  const hydrated = useHydrated();
  // Week needs the width, and the height: not offered on a short screen (TZ-2, #1089)
  const short = useShortScreen();
  const notPhone = useMediaQuery("(min-width: 40rem)");
  const wide = notPhone && !short;
  const [chosen, setChosen] = useState<View | null>(null);
  // The remembered view, read only in the browser (after hydration): the server renders the skeleton either way
  const view: View | null = !hydrated ? null : !notPhone ? "list" : narrowed(chosen ?? storedView(), wide);
  const [date, setDate] = useState(today);
  const period = view === "week" ? weekOf(date) : monthOf(date);
  // QS-4: the period's own events (a grid also shows a few days around it), cancelled ones included
  const periodEnd = view === "week" ? addDays(period.start, 7) : `${nextMonth(period.start.slice(0, 7))}-01`;
  const empty = deadlines.length === 0 && !items.some((item) => {
    const day = item.start ? lisbonDay(item.start) : "";
    return day >= period.start && day < periodEnd;
  });

  // List shows a month we fetch ourselves; the grids report their own visible range (a month grid starts on a Monday)
  useEffect(() => {
    if (view !== "list") return;
    const month = date.slice(0, 7);
    onRangeChange({ from: fromLisbonInput(`${month}-01T00:00`), to: fromLisbonInput(`${nextMonth(month)}-01T00:00`) });
  }, [view, date.slice(0, 7)]);                              // eslint-disable-line react-hooks/exhaustive-deps

  const pick = (next: View) => {
    setChosen(next);
    try { localStorage.setItem(VIEW_KEY, next); } catch { /* private mode: this visit only */ }
  };
  const step = (by: number) => setDate(view === "week" ? addDays(weekOf(date).start, 7 * by) : `${nextMonth(date.slice(0, 7), by)}-01`);
  const unit = view === "week" ? "week" : "month";
  const showsToday = view === "week" ? weekOf(today).start === period.start : today.slice(0, 7) === date.slice(0, 7);
  const options = [{ value: "month", label: "Month" }, ...(wide ? [{ value: "week", label: "Week" }] : []), { value: "list", label: "List" }] as const;

  return (
    <div className="space-y-4">
      {/* PT-15: below 640 px, previous, title and next on one row; Today and the views on the next, at the right */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2 max-sm:basis-full large-text:flex-wrap">
          <Button variant="outline" size="icon" className="pointer-coarse:size-11" aria-label={`Previous ${unit}`} onClick={() => step(-1)}><ChevronLeftIcon /></Button>
          {/* VS-2 (#1758, PT-8b): a heading is never cut, nor a word broken: at large text it takes its own line above the
              arrows */}
          <h2 id={PERIOD_HEADING} tabIndex={-1} className="min-w-0 flex-1 text-center outline-hidden text-xl font-semibold text-balance break-words sm:flex-none sm:text-left large-text:order-first large-text:basis-full large-text:text-left">{period.title}</h2>
          <Button variant="outline" size="icon" className="pointer-coarse:size-11" aria-label={`Next ${unit}`} onClick={() => step(1)}><ChevronRightIcon /></Button>
        </div>
        <div className="flex items-center gap-2 max-sm:ml-auto">
          {/* PT-15: on the current period Today stays focusable but does nothing (aria-disabled, at 50%) */}
          <Button variant="outline" className="pointer-coarse:min-h-11 aria-disabled:opacity-50" aria-disabled={showsToday || undefined}
                  onClick={() => { if (!showsToday) setDate(today); }}>Today</Button>
          {/* Pointing at or focusing the views warms the grid's code, so Month or Week opens at once */}
          {notPhone && (
            <div onPointerEnter={preloadCalendarGrid} onFocus={preloadCalendarGrid}>
              <SegmentedControl label="View" value={view ?? "list"} onValueChange={(next) => pick(next as View)} options={options} />
            </div>
          )}
        </div>
      </div>
      {/* #1536: never beside a failed load, which says only that it failed */}
      {view !== null && !loading && !failed && next && empty && (
        <EmptyPeriod where={next} when={view === "week" ? "this week" : `in ${monthName.format(noon(period.start))}`}
                     after={fromLisbonInput(`${periodEnd}T00:00`)} onGo={(day) => setDate(day)} line={emptyNote?.line} actions={emptyNote?.actions} />
      )}
      {view === null ? <ListSkeleton />
        : failed ? failed
        : view === "list" ? (loading ? <ListSkeleton /> : !(next && empty) && <CalendarList items={items} deadlines={deadlines} month={date.slice(0, 7)} showClub={showClub} now={now} />)
        : <LazyCalendarView items={items} showClub={showClub} onRangeChange={onRangeChange} deadlines={deadlines} view={view} date={date} />}
    </div>
  );
}

function ListSkeleton() {
  return (
    <div className="space-y-2" aria-hidden="true">
      <Skeleton className="h-4 w-28" />
      <Skeleton className="h-14 w-full rounded-xl" />
      <Skeleton className="h-14 w-full rounded-xl" />
    </div>
  );
}

function storedView(): View {
  try {
    const stored = localStorage.getItem(VIEW_KEY);
    if (stored === "month" || stored === "week" || stored === "list") return stored;
  } catch { /* private mode */ }
  return "list";
}

/** Week is too narrow for a phone: it shows Month there. */
function narrowed(view: View, wide: boolean): View {
  return view === "week" && !wide ? "month" : view;
}

const monthTitle = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", month: "long", year: "numeric" });
const dayMonth = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short" });
const dayMonthYear = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
const noon = (day: string) => new Date(`${day}T12:00:00Z`);
const monthName = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", month: "long" });
const nextDay = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Lisbon", weekday: "short", day: "numeric", month: "short" });

/**
 * QS-4 (#1181): an empty month or week (a summer break) says what comes next, over the list or the grid: "No events in
 * July. Next: Robot night, Mon 14 Sep." with Go to September.
 */
function EmptyPeriod({ where, when, after, onGo, line: lineFor, actions }: {
  where: { clubId: string } | { scope: "all" | "mine" }; when: string; after: string; onGo: (day: string) => void;
  line?: (when: string) => string; actions?: ReactNode;
}) {
  const line = lineFor?.(when);
  const { data, isPending } = useNextEvents(where, { after, limit: 1 });
  const next = data?.[0];
  if (isPending) return null;
  const day = next?.start ? lisbonDay(next.start) : null;
  return (
    <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-dashed px-4 py-3 text-sm">
      <p className="text-muted-foreground">
        {line ?? <>No events {when}.</>}{!line && next && day && <> Next: <Link to={`/events/${next.id}`} className="font-semibold text-foreground hover:underline">{next.title}</Link>, {nextDay.format(new Date(next.start!))}.</>}
      </p>
      {!line && day && <Button variant="outline" size="sm" onClick={() => onGo(day)}>Go to {monthName.format(noon(day))}</Button>}
      {actions}
    </div>
  );
}

/** The month of a day: "December 2026". */
function monthOf(day: string) {
  return { start: `${day.slice(0, 7)}-01`, title: monthTitle.format(noon(`${day.slice(0, 7)}-01`)) };
}

/** The week (from Monday) of a day: "7–13 Dec 2026", "29 Dec 2026 – 4 Jan 2027". */
function weekOf(day: string) {
  const start = addDays(day, -((noon(day).getUTCDay() + 6) % 7));
  const end = addDays(start, 6);
  const sameYear = start.slice(0, 4) === end.slice(0, 4);
  const title = start.slice(0, 7) === end.slice(0, 7)
    ? `${Number(start.slice(8))}–${dayMonthYear.format(noon(end))}`
    : `${(sameYear ? dayMonth : dayMonthYear).format(noon(start))} – ${dayMonthYear.format(noon(end))}`;
  return { start, title };
}

function addDays(day: string, by: number): string {
  return new Date(noon(day).getTime() + by * 86_400_000).toISOString().slice(0, 10);
}

/** "2026-12" plus a month (or several): "2027-01". */
function nextMonth(month: string, by = 1): string {
  const [year, m] = month.split("-").map(Number);
  const at = new Date(Date.UTC(year!, m! - 1 + by, 1));
  return at.toISOString().slice(0, 7);
}
