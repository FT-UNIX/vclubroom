import { type DateInput } from "./dates";

/**
 * TZ-1 to TZ-4 (#1325, calendar.md): the one formatter for a time that matters to someone elsewhere. Lisbon is the main
 * time everywhere; "your time" is the zone from Settings › Appearance and region › Time zone (null: Lisbon). When the
 * two differ at that instant, the local time follows in brackets, naming the day when it falls on another one (TZ-2).
 * When they're the same, nothing is added in the app, and "(Lisbon time)" in text sent outside it (email, push).
 */
export const LISBON = "Europe/Lisbon";
const LOCALE = "en-GB";

const formats = new Map<string, Intl.DateTimeFormat>();
function format(zone: string, withDay: boolean): Intl.DateTimeFormat {
  const key = `${zone}|${withDay}`;
  let f = formats.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(LOCALE, {
      timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23",
      ...(withDay ? { weekday: "short", day: "numeric", month: "short" } : {}),
    });
    formats.set(key, f);
  }
  return f;
}

const toDate = (value: DateInput) => (value instanceof Date ? value : new Date(value));
/** "Sat 19 Dec, 00:30" or "00:30"; Intl writes "Sat 19 Dec, 00:30" with en-GB. */
const wall = (at: Date, zone: string, withDay: boolean) => format(zone, withDay).format(at);
const dayOf = (at: Date, zone: string) => format(zone, true).format(at).split(",")[0];

/** The device's own zone, as the browser reports it ("Europe/London"); Lisbon when it can't tell. */
export function deviceTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || LISBON;
  } catch {
    return LISBON;
  }
}

/** Whether "your time" shows a different clock from Lisbon's at that instant (a zone with Lisbon's offset doesn't). */
export function differsFromLisbon(value: DateInput, yourZone: string | null | undefined): boolean {
  if (!yourZone || yourZone === LISBON) return false;
  const at = toDate(value);
  return wall(at, yourZone, true) !== wall(at, LISBON, true);
}

/**
 * One time, Lisbon first:
 * - differs: "19:00 Lisbon (18:00 your time)", or with the day when asked or when it differs (TZ-2):
 *   "Sat 19 Dec, 00:30 Lisbon (Fri 18 Dec, 23:30 your time)";
 * - same, in the app: "19:00"; same, sent outside (`outside`): "19:00 (Lisbon time)".
 * `day` puts the day on the Lisbon time too (the event page, a deadline); without it the day appears only in the
 * bracket, and only when it's another day there.
 */
export function formatYourTime(value: DateInput, yourZone: string | null | undefined, { day = false, outside = false } = {}): string {
  const at = toDate(value);
  const lisbon = wall(at, LISBON, day);
  if (!differsFromLisbon(at, yourZone)) return outside ? `${lisbon} (Lisbon time)` : lisbon;
  const otherDay = dayOf(at, yourZone!) !== dayOf(at, LISBON);
  return `${lisbon} Lisbon (${wall(at, yourZone!, day || otherDay)} your time)`;
}

/**
 * TZ-4: a fixed Lisbon clock (the 04:00 day end, on-call Mon 09:00, the owners' 18:00 notice), given as the next instant
 * it falls on. It stays Lisbon for everyone and says so only when "your time" differs: "04:00 Lisbon (03:00 your
 * time)"; otherwise "04:00".
 */
export function formatLisbonClock(next: DateInput, yourZone: string | null | undefined, { outside = false } = {}): string {
  return formatYourTime(next, yourZone, { outside });
}
