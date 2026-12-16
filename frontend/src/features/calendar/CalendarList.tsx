import { CheckIcon, ChevronUpIcon } from "lucide-react";
import { type CSSProperties, useState } from "react";
import { Link } from "@/shared/navigation";
import { clubHueStyle } from "@/shared/lib/clubHue";
import { formatTime, lisbonDay } from "@/shared/lib/dates";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import type { CalendarItem } from "./api";
import type { CalendarDeadline } from "./CalendarView";
import { placeOf } from "./place";
import { isolate } from "@/shared/lib/bidi";

/**
 * PT-15's List view (E43-S15): a month of events by day, in our own markup, so the calendar's first view needs no
 * FullCalendar. The current month starts at today, with a "Show earlier this month" button above the first day; days
 * without events are skipped. A row is one event on one day: a multi-day event is listed on each of its days.
 */
export function CalendarList({ items, deadlines, month, showClub, now = new Date() }: {
  items: CalendarItem[];
  deadlines: CalendarDeadline[];
  /** The month shown: "2026-12". */
  month: string;
  /** On /calendar a row names its club; a club's own Events leaves it off. */
  showClub: boolean;
  now?: Date;
}) {
  const [earlier, setEarlier] = useState(false);
  const today = lisbonDay(now);
  const days = rowsByDay(items, deadlines, month);
  const current = today.slice(0, 7) === month;
  const hidden = current && !earlier ? days.filter(([day]) => day < today) : [];
  const shown = current && !earlier ? days.filter(([day]) => day >= today) : days;
  const hiddenCount = hidden.reduce((sum, [, rows]) => sum + rows.length, 0);

  return (
    <div className="space-y-4">
      {hiddenCount > 0 && (
        // PT-15: a ghost button 44 px tall, its text in line with the day headings
        // VS-1 (#1758): its words wrap at large text instead of widening the page
        <Button variant="ghost" className="-ml-2.5 h-auto min-h-11 max-w-full text-left whitespace-normal" onClick={() => setEarlier(true)}>
          <ChevronUpIcon aria-hidden="true" /> Show earlier this month ({hiddenCount})
        </Button>
      )}
      {shown.length === 0 ? (
        <p className="py-10 text-center text-sm text-muted-foreground">
          {/* EV-3 (#1432): the month by name */}
          {hiddenCount > 0 ? "No more events this month." : `No events in ${monthName(month)}.`}
        </p>
      ) : shown.map(([day, rows]) => (
        <section key={day} aria-labelledby={`day-${day}`}>
          {/* Sticky under the top bar (h-14 plus the notch), so the day stays named while its events scroll by */}
          <h3 id={`day-${day}`} className="sticky top-[var(--header-offset)] z-10 bg-background py-1.5 text-[0.8125rem] font-semibold text-muted-foreground">
            {day === today ? `Today · ${dayLabel(day)}` : dayLabel(day)}
          </h3>
          <ul className="divide-y overflow-hidden rounded-xl border bg-card">
            {rows.map((row) => <li key={row.key}><Row row={row} showClub={showClub} /></li>)}
          </ul>
        </section>
      ))}
    </div>
  );
}

type Row = {
  key: string; link: string; time: string; title: string; club?: string; clubId?: string;
  /** ED-3: where it is ("Lab 3"), or "Online". */
  place?: string;
  /** On each day of a multi-day event: "Day 2 of 3", so the repeats don't read as separate events. */
  part?: string;
  cancelled: boolean; rsvp?: "Going" | "Maybe"; deadline: boolean; sort: string;
};

function Row({ row, showClub }: { row: Row; showClub: boolean }) {
  // Line two: the club on /calendar (a club's own Events has none), the place (ED-3), then a multi-day event's "Day 2 of 3"
  const second = [showClub ? row.club : undefined, row.place, row.part].filter(Boolean).join(" · ");
  return (
    <Link to={row.link} className="flex min-h-14 items-stretch gap-3 px-3 outline-hidden hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring focus-visible:ring-inset">
      {/* PW-B (#1074): the 96 px time column from 400 px; below, the time goes above the title, which gets the width */}
      <span className="hidden w-24 shrink-0 self-center font-mono text-xs whitespace-nowrap tabular-nums text-muted-foreground min-[25rem]:block">{row.time}</span>
      <span aria-hidden="true" style={row.clubId ? clubHueStyle(row.clubId) as CSSProperties : undefined}
            className={cn("my-2 w-[3px] shrink-0 rounded-full", row.clubId ? "bg-(--club-hue-light) dark:bg-(--club-hue-dark)" : "bg-muted-foreground/50")} />
      <span className="min-w-0 flex-1 self-center py-2">
        <span className="block font-mono text-xs tabular-nums text-muted-foreground min-[25rem]:hidden">{row.time}</span>
        <span className={cn("line-clamp-2 break-words text-[0.9375rem] font-semibold", row.cancelled && "line-through")}>{row.title}</span>
        {second && <span className="block truncate text-[0.8125rem] text-muted-foreground">{second}</span>}
      </span>
      {(row.cancelled || row.rsvp) && (
        <span className={cn("inline-flex shrink-0 items-center gap-1 self-center rounded-md bg-muted px-2 py-0.5 text-xs font-semibold", row.cancelled ? "text-destructive" : "text-foreground")}>
          {!row.cancelled && row.rsvp === "Going" && <CheckIcon className="size-3" aria-hidden="true" />}
          {row.cancelled ? "Cancelled" : row.rsvp}
        </span>
      )}
    </Link>
  );
}

/** The month's rows, by Lisbon day, in time order: an event on each day it covers, a goal's due date on its day. */
export function rowsByDay(items: CalendarItem[], deadlines: CalendarDeadline[], month: string): [string, Row[]][] {
  const byDay = new Map<string, Row[]>();
  const add = (day: string, row: Row) => {
    if (day.slice(0, 7) !== month) return;
    byDay.set(day, [...(byDay.get(day) ?? []), row]);
  };
  for (const item of items) {
    const { start, end, id } = item;
    if (!start || !id) continue;
    const first = lisbonDay(start);
    // An end at midnight belongs to the day before: an event until 00:00 doesn't run into the next day
    const last = end ? lisbonDay(new Date(Date.parse(end) - 1)) : first;
    const rsvp = item.myRsvp === "GOING" ? "Going" : item.myRsvp === "INTERESTED" ? "Maybe" : undefined;
    const span = daysBetween(first, last);
    span.forEach((day, index) => {
      const time = first === last
        ? end ? `${formatTime(start)}–${formatTime(end)}` : formatTime(start)
        : day === first ? `from ${formatTime(start)}` : day === last && end ? `until ${formatTime(end)}` : "All day";
      add(day, {
        key: `${id}-${day}`, link: `/events/${id}`, time, title: item.title ?? "", club: item.clubName, clubId: item.clubId,
        place: placeOf(item),
        part: span.length > 1 ? `Day ${index + 1} of ${span.length}` : undefined,
        cancelled: item.status === "CANCELLED", rsvp, deadline: false, sort: day === first ? start : `${day}T00:00`,
      });
    });
  }
  for (const d of deadlines) {
    add(d.date.slice(0, 10), { key: `deadline-${d.id}`, link: d.link, time: "All day", title: `Due: ${isolate(d.title)}`, cancelled: false, deadline: true, sort: "" });
  }
  return [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([day, rows]) => [day, rows.sort((a, b) => a.sort.localeCompare(b.sort))]);
}

/** "2026-12-30" to "2027-01-02", inclusive, as calendar days. */
function daysBetween(first: string, last: string): string[] {
  const days: string[] = [];
  for (let at = Date.parse(`${first}T12:00:00Z`), end = Date.parse(`${last}T12:00:00Z`); at <= end && days.length < 62; at += 86_400_000) {
    days.push(new Date(at).toISOString().slice(0, 10));
  }
  return days;
}

const dayFormat = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });

/** "Thu 12 Dec". */
function dayLabel(day: string): string {
  return dayFormat.format(new Date(`${day}T12:00:00Z`)).replace(",", "");
}

const MONTH = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", month: "long" });
const MONTH_YEAR = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", month: "long", year: "numeric" });

/** "2026-12" as "December", with its year when it isn't this year's ("January 2027"). */
function monthName(month: string, now = new Date()): string {
  const day = new Date(`${month}-15T12:00:00Z`);
  return (String(now.getUTCFullYear()) === month.slice(0, 4) ? MONTH : MONTH_YEAR).format(day);
}
