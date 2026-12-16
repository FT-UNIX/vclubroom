import FullCalendar, { type CalendarRef, type DatesSetInfo, type EventClickInfo, type EventInput } from "@fullcalendar/react";
import dayGridPlugin from "@fullcalendar/react/daygrid";
import classicThemePlugin from "@fullcalendar/react/themes/classic";
import timeGridPlugin from "@fullcalendar/react/timegrid";
import "@fullcalendar/react/skeleton.css";
import "@fullcalendar/react/themes/classic/theme.css";
import { useEffect, useRef } from "react";
import { clubHue } from "@/shared/lib/clubHue";
import { formatTime, lisbonDay } from "@/shared/lib/dates";
import { useThemeStore } from "@/shared/lib/theme";
import { useNavigate } from "@/shared/navigation";
import type { CalendarItem, CalendarRange } from "./api";
import "./calendar.css";
import { isolate } from "@/shared/lib/bidi";

/**
 * The Month and Week grids (08-frontend §11.3, PT-15), loaded only when one is picked (E43-S15): the List view is
 * ours (CalendarList). EventsCalendar's toolbar drives it (`view`, `date`), so FullCalendar's own toolbar is off;
 * FullCalendar still reports the visible range, and the page fetches it. Events you are going to carry a check.
 */
/** A goal's due date (E36-S02), shown as an all-day entry that opens its goal. */
export type CalendarDeadline = { id: string; title: string; date: string; link: string };

export function CalendarView({ items, showClub, onRangeChange, deadlines = [], view, date }: {
  items: CalendarItem[];
  showClub: boolean;
  onRangeChange: (range: CalendarRange) => void;
  deadlines?: CalendarDeadline[];
  view: "month" | "week";
  /** A day in the period shown: "2026-12-14". */
  date: string;
}) {
  const navigate = useNavigate();
  const theme = useThemeStore((state) => state.theme);
  const week = view === "week";
  const calendar = useRef<CalendarRef>(null);
  const type = view === "month" ? "dayGridMonth" : "timeGridWeek";
  useEffect(() => {
    calendar.current?.getApi?.().changeView(type, date);
  }, [type, date]);
  const events: EventInput[] = items.map((item): EventInput => ({
    id: item.id,
    // Events you are going to carry a check (v7's generated class names leave no stable hook for CSS).
    // GP2-5 (#1810): the event's own title leads, its club after it, so a narrow Month chip shows what it is
    title: `${item.myRsvp === "GOING" ? "✓ " : ""}${showClub ? `${isolate(item.title)} · ${isolate(item.clubName)}` : isolate(item.title)}`,
    start: item.start,
    end: item.end,
    extendedProps: { at: { start: item.start, end: item.end } },      // the times as sent, for Week's block (CA-1)
    ...allDayIfLong(item.start, item.end),
    color: item.clubId ? clubHue(item.clubId, theme) : undefined,
    contrastColor: "var(--foreground)",
    // FullCalendar 7 takes one `className` string (v6's `classNames` array is ignored, so these never applied)
    className: [...(item.status === "CANCELLED" ? ["event-cancelled"] : []), ...(item.myRsvp === "GOING" ? ["event-going"] : [])].join(" "),
  })).concat(deadlines.map((d): EventInput => ({
    id: `deadline-${d.id}`, title: `Due: ${isolate(d.title)}`, start: d.date, allDay: true, className: "event-deadline", extendedProps: { link: d.link },
    color: "var(--muted-foreground)", contrastColor: "var(--foreground)",
  })));

  return (
    <div className="calendar-grid">
    <FullCalendar
      ref={calendar}
      plugins={[dayGridPlugin, timeGridPlugin, classicThemePlugin]}
      initialView={type}
      initialDate={date}
      headerToolbar={false}
      // CA-1 (#1424): Lisbon, like every list and time on the site (calendar.md: grids stay Lisbon; the once-per-zone
      // note says so). FullCalendar 7 does named zones itself, through temporal-polyfill; no plugin
      timeZone="Europe/Lisbon"
      firstDay={1}
      height={week ? 640 : "auto"}
      scrollTime="08:00"
      slotHeaderFormat={{ hour: "2-digit", minute: "2-digit", hour12: false }}
      dayCellTopInnerClass={(info) => (info.isToday ? "today-number" : "")}
      dayCellClass={(info) => (info.isOther ? "day-other" : "")}          // EV2-1 (#1515): told apart by fill
      dayCellDidMount={(info) => { if (info.isToday) info.el.setAttribute("aria-current", "date"); }}
      blockEventClass="club-block"
      eventContent={(arg) => (week && !arg.event.allDay ? (
        <span className="week-block">
          {/* CA-1: from the ISO times, not FullCalendar's Dates, which a named zone may shift */}
          <WeekTime at={arg.event.extendedProps?.at as { start?: string; end?: string } | undefined} />
          <span className="week-title">{arg.event.title}</span>
        </span>
      ) : true)}
      eventDidMount={({ el, event }) => {
        const span = event.extendedProps?.span as string | undefined;
        if (span) { el.title = `${isolate(event.title)}, ${span}`; el.setAttribute("aria-label", `${isolate(event.title)}, ${span}`); }
        else el.title = event.title;                                  // GP2-5: a cut chip's whole text on hover
      }}
      dayHeaderContent={(info) => (info.view.type === "timeGridWeek" ? (
        <><span className={info.isToday ? "today-weekday" : undefined}>{info.weekdayText}</span>{" "}
          <span className={info.isToday ? "today-number" : undefined}>{info.dayNumberText}</span></>
      ) : true)}
      dayHeaderDidMount={(info) => { if (info.isToday && info.view.type === "timeGridWeek") info.el.setAttribute("aria-current", "date"); }}
      eventTimeFormat={{ hour: "2-digit", minute: "2-digit", hour12: false }}
      noEventsText="No events in this period."
      events={events}
      datesSet={(arg: DatesSetInfo) => onRangeChange({ from: arg.startStr, to: arg.endStr })}
      eventClick={(arg: EventClickInfo) => {
        const link = arg.event.extendedProps?.link as string | undefined;
        void navigate(link ?? `/events/${arg.event.id}`);
      }}
    />
    </div>
  );
}

/** "09:00–10:00"; GP2-5a (#1810): a narrow column (calendar.css) keeps the start, "09:00", rather than "09:00–10:0". */
function WeekTime({ at }: { at?: { start?: string; end?: string } }) {
  return (
    <span className="week-time">
      {at?.start ? formatTime(at.start) : ""}
      {at?.end && <span className="week-end">–{formatTime(at.end)}</span>}
    </span>
  );
}

const DAY = 86_400_000;
const weekday = new Intl.DateTimeFormat("en-GB", { weekday: "short", timeZone: "Europe/Lisbon" });

/**
 * #726: an event of 24 hours or more sits in Week's all-day row (a bar in Month) instead of painting whole columns,
 * over the days it covers; its times go in `span` ("from Sat 19:00 until Mon 01:00") for its name and tooltip.
 */
function allDayIfLong(start?: string, end?: string): Partial<EventInput> {
  if (!start || !end || Date.parse(end) - Date.parse(start) < DAY) return {};
  const lastDay = lisbonDay(new Date(Date.parse(end) - 1));
  const after = new Date(Date.parse(`${lastDay}T12:00:00Z`) + DAY).toISOString().slice(0, 10);
  const at = (iso: string) => `${weekday.format(new Date(iso))} ${formatTime(iso)}`;
  return { allDay: true, start: lisbonDay(start), end: after, extendedProps: { span: `from ${at(start)} until ${at(end)}` } };
}
