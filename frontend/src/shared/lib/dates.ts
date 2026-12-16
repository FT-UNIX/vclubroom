/** Every date is shown in Lisbon time, whatever the browser's time zone (08-frontend §10). */
const TIME_ZONE = "Europe/Lisbon";
const LOCALE = "en-GB";

const timeFormat = new Intl.DateTimeFormat(LOCALE, { timeZone: TIME_ZONE, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

export type DateInput = string | number | Date;

const toDate = (value: DateInput) => (value instanceof Date ? value : new Date(value));

let clock = () => new Date();
/** Tests only: the "now" that "this year" and "today" are read against, so expected dates don't change with the year. */
export function setDateClock(now: (() => Date) | null) {
  clock = now ?? (() => new Date());
}
/** Now, as the date helpers see it. */
export const dateNow = () => clock();

/**
 * PT-28, IV3-2: one way to print any date pattern. en-GB writes "Sept" for September on current ICU; PT-28 says
 * three letters ("Sep"), and no comma after the weekday ("Mon 19 Oct").
 */
function printed(format: Intl.DateTimeFormat, value: DateInput): string {
  return format.formatToParts(toDate(value))
    .map(({ type, value: v }) => (type === "month" && v === "Sept" ? "Sep" : v))
    .join("")
    .replace(/^([A-Z][a-z]{2}),/, "$1");
}

/** Every date pattern the app prints, made once (each in Lisbon time, en-GB, 24-hour). */
const pattern = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(LOCALE, { timeZone: TIME_ZONE, hourCycle: "h23", ...options });
const DAY = pattern({ weekday: "short", day: "numeric", month: "short" });
const DAY_YEAR = pattern({ weekday: "short", day: "numeric", month: "short", year: "numeric" });
const DAY_MONTH = pattern({ day: "numeric", month: "short" });
const DAY_MONTH_YEAR = pattern({ day: "numeric", month: "short", year: "numeric" });
const MONTH_YEAR = pattern({ month: "long", year: "numeric" });
const MONTH = pattern({ month: "long" });
const WEEKDAY = pattern({ weekday: "short" });
const DAY_OF_MONTH = pattern({ day: "numeric" });

const sameYear = (value: DateInput, now: Date) => lisbonDay(value).slice(0, 4) === lisbonDay(now).slice(0, 4);

/** PT-28 (IV3-1): "Mon 19 Oct", and the year only when it isn't this year: "Mon 19 Oct 2027". */
export function formatDate(value: DateInput, now: Date = dateNow()): string {
  return printed(sameYear(value, now) ? DAY : DAY_YEAR, value);
}

/** PT-28: "Mon 19 Oct, 18:00" ("Mon 19 Oct 2027, 18:00" another year). */
export function formatDateTime(value: DateInput, now: Date = dateNow()): string {
  return `${formatDate(value, now)}, ${formatTime(value)}`;
}

/** "19 Oct": a recent day in a sentence ("Turned off by Clubroom on 14 Dec, …"); "19 Oct 2025" another year. */
export function formatDayMonth(value: DateInput, now: Date = dateNow()): string {
  return printed(sameYear(value, now) ? DAY_MONTH : DAY_MONTH_YEAR, value);
}

/** "12 Jan 2027", the year always: a release's date (AN-6c), where the years run together. */
export function formatDayMonthYear(value: DateInput): string {
  return printed(DAY_MONTH_YEAR, value);
}

/** "October 2026": a month's title (the calendar). */
export function formatMonthTitle(value: DateInput): string {
  return printed(MONTH_YEAR, value);
}

/** "October". */
export function formatMonthName(value: DateInput): string {
  return printed(MONTH, value);
}

/** "Mon". */
export function formatWeekday(value: DateInput): string {
  return printed(WEEKDAY, value);
}

/** "19": the day of the month. */
export function formatDayOfMonth(value: DateInput): string {
  return printed(DAY_OF_MONTH, value);
}

/** "18:00" */
export function formatTime(value: DateInput): string {
  return timeFormat.format(toDate(value));
}

/**
 * PT-28, relative or absolute: relative only for the recent past, under 7 days, where how long ago is the point: "now",
 * "5 min ago", "2 h ago", "yesterday", "3 days ago". From 7 days on it's the date ("Mon 19 Oct"), and the future is
 * always absolute with a weekday and time ("Mon 19 Oct, 18:00"). Show the absolute one in a title too (RelativeTime).
 * It depends on the clock, so the server's HTML and the browser's first render can differ by a step: put it in an
 * element of its own (a <time> or <span>) with suppressHydrationWarning, never on a wrapper with other text (E43-S06).
 */
export function formatRelative(value: DateInput, now: Date = dateNow()): string {
  const seconds = Math.round((now.getTime() - toDate(value).getTime()) / 1000);
  if (seconds < -30) return formatDateTime(value, now);
  if (seconds < 60) return "now";
  if (seconds < 3_600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86_400 && isLisbonToday(value, now)) return `${Math.floor(seconds / 3_600)} h ago`;
  const days = Math.round((Date.parse(lisbonDay(now)) - Date.parse(lisbonDay(value))) / 86_400_000);
  if (days <= 1) return seconds < 86_400 ? `${Math.floor(seconds / 3_600)} h ago` : "yesterday";
  if (days < 7) return `${days} days ago`;
  return formatDate(value, now);
}

const inputParts = new Intl.DateTimeFormat("en-CA", {
  timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

/** An instant as the value of an <input type="datetime-local">, in Lisbon time: "2026-10-23T18:00". */
export function toLisbonInput(value: DateInput): string {
  const part = Object.fromEntries(inputParts.formatToParts(toDate(value)).map(({ type, value: v }) => [type, v]));
  return `${part.year}-${part.month}-${part.day}T${part.hour}:${part.minute}`;
}

/**
 * The value of an <input type="datetime-local">, read as Lisbon time, as an ISO instant. The input itself has no
 * time zone, and the browser's may not be Lisbon's: guess the UTC instant, then correct it by Lisbon's offset.
 */
export function fromLisbonInput(input: string): string {
  const [date = "", time = ""] = input.split("T");
  const [year, month, day] = date.split("-").map(Number);
  const [hour, minute] = time.split(":").map(Number);
  const wall = Date.UTC(year!, month! - 1, day!, hour!, minute!);
  const offset = (instant: number) => Date.parse(`${toLisbonInput(instant)}:00Z`) - instant;   // Lisbon minus UTC
  let instant = wall - offset(wall);
  instant = wall - offset(instant);                                       // right on both sides of a DST change
  return new Date(instant).toISOString();
}

const dayKeyFormat = new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });

/** The Lisbon calendar day of an instant: "2026-12-08". */
export function lisbonDay(value: DateInput): string {
  return dayKeyFormat.format(toDate(value));
}

/** A day with its weekday, for "until" lines: "Tue 19 Jan" (the year only when it isn't this year). */
export function formatWeekdayDay(value: DateInput, now: Date = dateNow()): string {
  return formatDate(value, now);                                // PT-28's day, as everywhere
}

/** E58-S01, a chat's day separator: "Today", "Yesterday", "Thu 3 Dec", and the year only when it isn't this year. */
export function formatDayLabel(value: DateInput, now: Date = dateNow()): string {
  const day = lisbonDay(value);
  const today = lisbonDay(now);
  if (day === today) return "Today";
  const [y, m, d] = today.split("-").map(Number);
  if (day === new Date(Date.UTC(y!, m! - 1, d! - 1)).toISOString().slice(0, 10)) return "Yesterday";
  return formatDate(value, now);
}

/** E58-S06, a list's time: "22:19" today, "Yesterday", "Mon" within the week, then "3 Dec" ("3 Dec 2025" another year). */
export function formatListTime(value: DateInput, now: Date = dateNow()): string {
  const label = formatDayLabel(value, now);
  if (label === "Today") return formatTime(value);
  if (label === "Yesterday") return label;
  const days = (Date.parse(lisbonDay(now)) - Date.parse(lisbonDay(value))) / 86_400_000;
  if (days > 0 && days < 7) return formatWeekday(value);
  return formatDayMonth(value, now);
}

/** Noon in Lisbon on a calendar day ("2026-12-08"): the instant to print a day key with. */
export function lisbonNoon(day: string): string {
  return fromLisbonInput(`${day.slice(0, 10)}T12:00`);
}

/** The Lisbon calendar day `days` after a day key ("2026-12-08" + 1 = "2026-12-09"). */
export function addLisbonDays(day: string, days: number): string {
  const [y, m, d] = day.slice(0, 10).split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + days)).toISOString().slice(0, 10);
}

/** The Lisbon day `days` after an instant's ("2026-12-08" + 1 = "2026-12-09"), across DST changes. */
export function lisbonDayAfter(value: DateInput, days: number): string {
  const [y, m, d] = lisbonDay(value).split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + days)).toISOString().slice(0, 10);
}

/**
 * The end of the campus day (CA, U-04): 04:00 in Lisbon. Before 04:00 that's today's 04:00, the night still being
 * yesterday's; otherwise tomorrow's. A status set "for today" clears then.
 */
export function campusDayEnd(now: Date = dateNow()): string {
  const wall = toLisbonInput(now);                                            // "2026-12-14T02:30"
  const day = Number(wall.slice(11, 13)) < 4 ? wall.slice(0, 10) : lisbonDayAfter(now, 1);
  return fromLisbonInput(`${day}T04:00`);
}

/** Whether an instant falls on today in Lisbon, whatever the device's time zone ("Today" on screen). */
export function isLisbonToday(value: DateInput, now: Date = dateNow()): boolean {
  return lisbonDay(value) === lisbonDay(now);
}

/** Whether an instant falls on tomorrow in Lisbon ("tomorrow" on screen). */
export function isLisbonTomorrow(value: DateInput, now: Date = dateNow()): boolean {
  return lisbonDay(value) === lisbonDayAfter(now, 1);
}

/** The instant a Lisbon day ("2026-12-08") starts: midnight in Lisbon, as an ISO instant. */
export function lisbonDayStart(day: string): string {
  return fromLisbonInput(`${day}T00:00`);
}

/** The last minute of a Lisbon day: its end of day ("until the end of Tue 8 Dec"), as an ISO instant. */
export function lisbonDayEnd(day: string): string {
  return new Date(Date.parse(fromLisbonInput(`${day.slice(0, 10)}T23:59`)) + 59_999).toISOString();
}

/**
 * PT-28: whether the device's clock reads the same as Lisbon's (Lisbon, Madeira, London and the like), in winter and in
 * summer. When it doesn't, times say "(Lisbon time)" once per screen (useLisbonNote).
 */
export function deviceOnLisbonTime(now: Date = dateNow()): boolean {
  const year = now.getUTCFullYear();
  return [Date.UTC(year, 0, 15, 12), Date.UTC(year, 6, 15, 12)].every((at) => {
    const lisbon = (Date.parse(`${toLisbonInput(at)}:00Z`) - at) / 60_000;          // Lisbon minus UTC, in minutes
    return -new Date(at).getTimezoneOffset() === lisbon;
  });
}

const FULL_MONTHS_EN = "january february march april may june july august september october november december".split(" ");
const FULL_MONTHS_PT = "janeiro fevereiro março abril maio junho julho agosto setembro outubro novembro dezembro".split(" ");

/**
 * R8C-7: a date as people type it, day first (Clubroom's order, whatever the browser's): "19/10", "19-10-2026",
 * "19.10.26", "19 Oct", "19 October 2026", or ISO "2026-10-19". The year defaults to this year in Lisbon. A day
 * key ("2026-10-19") or null when it isn't a real date.
 * DF-4 (#1815, PT-28 "Typed dates"): with `notBefore` (a field that only takes the future), a day typed without a year
 * that would fall before it means its next one: "19/10" typed on 16 Dec 2026 is 19 Oct 2027. A typed year is kept.
 */
export function parseDayInput(text: string, now: Date = dateNow(), notBefore?: string): string | null {
  const t = text.trim().toLowerCase().replace(/,/g, " ").replace(/^(mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?\s+/, "");
  let day: number, month: number, year: number | undefined;
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
  if (m) [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  else if ((m = /^(\d{1,2})\s*[/.-]\s*(\d{1,2})(?:\s*[/.-]\s*(\d{2}|\d{4}))?$/.exec(t))) {
    [day, month] = [Number(m[1]), Number(m[2])];
    if (m[3]) year = Number(m[3].length === 2 ? `20${m[3]}` : m[3]);
  } else if ((m = /^(\d{1,2})\s*(?:de\s+)?([a-zç]{3,9})\.?(?:\s+(?:de\s+)?(\d{4}))?$/.exec(t))) {
    // English or Portuguese month names, whole or shortened to three letters or more ("oct", "out", "outubro")
    const index = [FULL_MONTHS_EN, FULL_MONTHS_PT].reduce((found, names) => (found >= 0 ? found
      : names.findIndex((name) => name.startsWith(m![2]!) && m![2]!.length >= 3)), -1);
    if (index < 0) return null;
    [day, month] = [Number(m[1]), index + 1];
    if (m[3]) year = Number(m[3]);
  } else return null;
  const yearless = year === undefined;
  year ??= Number(lisbonDay(now).slice(0, 4));
  const real = (y: number) => {
    const key = `${y}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    const check = new Date(`${key}T12:00:00Z`);
    return Number.isNaN(check.getTime()) || check.toISOString().slice(0, 10) !== key ? null : key;
  };
  const key = real(year);
  // its next one: next year's when this year's has passed, or doesn't exist (29 Feb typed in 2027 is 2028's)
  if (yearless && notBefore && (!key || key < notBefore.slice(0, 10))) return real(year + 1) ?? key;
  return key;
}

/** R8C-7: a time as people type it, 24-hour: "18:00", "18.00", "18h", "1800", "9:5" is not one; "HH:MM" or null. */
export function parseTimeInput(text: string): string | null {
  const t = text.trim().toLowerCase().replace(/\s+/g, "");
  const m = /^(\d{1,2})(?:[:.h](\d{2})?|(\d{2}))?$/.exec(t);
  if (!m) return null;
  const hour = Number(m[1]), minute = Number(m[2] ?? m[3] ?? 0);
  if (hour > 23 || minute > 59) return null;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/** A day key as Clubroom's typed form: "19/10/2026". */
export function dayInputText(day: string): string {
  const [y, m, d] = day.slice(0, 10).split("-");
  return y && m && d ? `${d}/${m}/${y}` : "";
}
