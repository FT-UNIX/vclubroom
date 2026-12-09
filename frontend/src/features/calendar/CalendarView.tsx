import FullCalendar, { type DatesSetInfo, type EventClickInfo, type EventInput } from "@fullcalendar/react";
import dayGridPlugin from "@fullcalendar/react/daygrid";
import listPlugin from "@fullcalendar/react/list";
import classicThemePlugin from "@fullcalendar/react/themes/classic";
import timeGridPlugin from "@fullcalendar/react/timegrid";
import "@fullcalendar/react/skeleton.css";
import "@fullcalendar/react/themes/classic/theme.css";
import { useNavigate } from "@/shared/navigation";
import type { CalendarItem, CalendarRange } from "./api";
import "./calendar.css";

/**
 * Month, week and list views (08-frontend §11.3). FullCalendar reports the visible range; the page fetches it.
 * Phones start on the list, which reads better than a month grid at 390 px. Events you are going to carry a check.
 */
/** A goal's due date (E36-S02), shown as an all-day entry that opens its goal. */
export type CalendarDeadline = { id: string; title: string; date: string; link: string };

export function CalendarView({ items, showClub, onRangeChange, deadlines = [] }: {
  items: CalendarItem[];
  showClub: boolean;
  onRangeChange: (range: CalendarRange) => void;
  deadlines?: CalendarDeadline[];
}) {
  const navigate = useNavigate();
  const narrow = typeof window !== "undefined" && window.innerWidth < 640;
  const events: EventInput[] = items.map((item): EventInput => ({
    id: item.id,
    // Events you are going to carry a check (v7's generated class names leave no stable hook for CSS).
    title: `${item.myRsvp === "GOING" ? "✓ " : ""}${showClub ? `${item.clubName} · ${item.title}` : item.title}`,
    start: item.start,
    end: item.end,
    classNames: [...(item.status === "CANCELLED" ? ["event-cancelled"] : []), ...(item.myRsvp === "GOING" ? ["event-going"] : [])],
  })).concat(deadlines.map((d): EventInput => ({
    id: `deadline-${d.id}`, title: `Due: ${d.title}`, start: d.date, allDay: true, classNames: ["event-deadline"], extendedProps: { link: d.link },
  })));

  return (
    <div className="calendar-grid">
      <FullCalendar
        plugins={[dayGridPlugin, timeGridPlugin, listPlugin, classicThemePlugin]}
        initialView={narrow ? "listMonth" : "dayGridMonth"}
        headerToolbar={{ left: "prev,next today", center: "title", right: narrow ? "dayGridMonth,listMonth" : "dayGridMonth,timeGridWeek,listMonth" }}
        buttons={{ today: { text: "Today" }, dayGridMonth: { text: "Month" }, timeGridWeek: { text: "Week" }, listMonth: { text: "List" } }}
        timeZone="local"
        firstDay={1}
        height="auto"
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
