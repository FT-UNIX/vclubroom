import { CalendarIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "cn";
import {
  dateNow, dayInputText, formatDate, formatDateTime, fromLisbonInput, lisbonDay, lisbonNoon, parseDayInput, parseTimeInput,
} from "@/shared/lib/dates";
import { useLisbonNote } from "@/shared/lib/useLisbonNote";
import { Button } from "./button";
import { Input } from "./input";
import { FieldError } from "./field";

/**
 * R8C-7 (PT-28, #1233): Clubroom's own date and time fields. The browser's would follow its own locale: "12/14/2026"
 * and an AM/PM clock in a US browser, where 03/04 is ambiguous. These read what people type day first and on the
 * 24-hour clock ("19/10", "19 Oct", "19 out", "18:00", "1800"), and say the date back in words under the field, so a
 * misread date shows before saving. The calendar button opens the browser's month grid, which shows month names (never
 * ambiguous) and writes back here in Clubroom's form. Values are the native inputs' ("2026-10-19", "18:00",
 * "2026-10-19T18:00"), so a field swaps in where a native date input was.
 */

export const DATE_WORDS_WRONG = "Write the date with the day first, like 19/10 or 19 Oct.";
export const TIME_WORDS_WRONG = "Write the time as 18:00.";

type Shared = {
  id?: string;
  "aria-label"?: string;
  "aria-describedby"?: string;
  invalid?: boolean;
  className?: string;
  disabled?: boolean;
  /** DF-4 (#1815): only the future makes sense here (an expiry, a due date, an event), so a day typed without a year
   *  that has passed this year means next year's. Fields with a `min` do it from there; filters keep this year. */
  future?: boolean;
};

/**
 * aria-invalid: true when the form or the text says so; false when DateTimeField says the other part is the wrong one
 * (D-3, #1815), so the Field around them doesn't mark this part too; otherwise the Field decides.
 */
function notThisPart(invalid: boolean | undefined, wrong: boolean, otherPart?: boolean): boolean | undefined {
  if (wrong || invalid) return true;
  return otherPart ? false : undefined;
}

/** Keeps the typed text while it's being written; takes the value again when it changes from outside. */
function useTyped(value: string, show: (value: string) => string) {
  const [text, setText] = useState(() => show(value));
  const [emitted, setEmitted] = useState(value);
  if (value !== emitted) {                                     // changed from outside (a reset, a template)
    setEmitted(value);
    setText(show(value));
  }
  return { text, setText, emit: setEmitted };
}

const describedBy = (...ids: (string | false | undefined)[]) => ids.filter(Boolean).join(" ") || undefined;

export function DateField({ value, onChange, min, max, outOfRange, words = true, calendarLabel, onTyped, quiet = false, inputRef, otherPart, ...shared }: Shared & {
  /** DateTimeField's: the time is the wrong part, not this date (D-3). */
  otherPart?: boolean;
  value: string; onChange: (day: string) => void;
  /** Every keystroke's text, right or not (DateTimeField says a wrong date in its one line). */
  onTyped?: (text: string) => void;
  /** No line of its own at all: DateTimeField says everything in one line under both fields (EO-3). */
  quiet?: boolean;
  /** The text field, for a form to move focus to (EO-3). */
  inputRef?: (element: HTMLInputElement | null) => void;
  /** The first and last days allowed (day keys), and what to say under the field for a typed day outside them. */
  min?: string; max?: string; outOfRange?: string;
  /** The date said back in words under the field ("Mon 19 Oct"; "Mon 19 Oct 2027" another year). */
  words?: boolean;
  /** The calendar button's name ("Choose the start date on a calendar"). */
  calendarLabel?: string;
}) {
  const typed = useTyped(value, dayInputText);
  const field = useRef<HTMLInputElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const rollFrom = min ?? (shared.future ? lisbonDay(dateNow()) : undefined);       // DF-4
  const parsed = parseDayInput(typed.text, undefined, rollFrom);
  const wrong = typed.text.trim() !== "" && !parsed;
  // only with words to say why: a field whose form says it on submit (Busy, F378-3) stays valid until then
  const outside = !!outOfRange && !!parsed && ((!!min && parsed < min) || (!!max && parsed > max));
  const id = shared.id ?? shared["aria-label"]?.toLowerCase().replace(/\W+/g, "-");
  const wordsId = id ? `${id}-words` : undefined;
  const problem = wrong ? DATE_WORDS_WRONG : outside ? outOfRange ?? null : null;
  const line = problem ?? (words && parsed ? formatDate(lisbonNoon(parsed)) : "");
  const said = !quiet && (words || problem !== null);

  function set(day: string) {
    typed.emit(day);
    onChange(day);
  }

  return (
    <div className={cn("space-y-1", shared.className)}>
      {/* DF-2a (#1233): the field keeps room for a whole date (11ch); with less, the calendar button wraps under it */}
      <div className="flex flex-wrap gap-2">
        {/* PT-28 "Typed dates" (DF-5): letters welcome, never corrected, capitalised or spell-checked */}
        <Input ref={(element) => { field.current = element; inputRef?.(element); }} id={shared.id} inputMode="text" autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
               placeholder="dd/mm/yyyy" disabled={shared.disabled} className="min-w-[11ch] flex-1"
               aria-label={shared["aria-label"]} aria-invalid={notThisPart(shared.invalid, wrong || outside, otherPart)}
               aria-describedby={describedBy(shared["aria-describedby"], said && wordsId)}
               value={typed.text}
               onChange={(event) => { typed.setText(event.target.value); onTyped?.(event.target.value); set(parseDayInput(event.target.value, undefined, rollFrom) ?? ""); }}
               onBlur={() => { if (parsed) typed.setText(dayInputText(parsed)); }} />
        <span className="relative inline-flex shrink-0">
          <Button type="button" variant="outline" size="icon" disabled={shared.disabled}
                  // DF-3: the caller names which date ("Choose the first day on a calendar"), never a lower-cased label
                  aria-label={calendarLabel ?? "Choose a date on a calendar"}
                  onClick={() => {
                    // older Safari has no showPicker, and it can refuse (NotAllowedError, InvalidStateError): typing is the way then
                    try {
                      if (picker.current?.showPicker) picker.current.showPicker();
                      else field.current?.focus();
                    } catch {
                      field.current?.focus();
                    }
                  }}>
            <CalendarIcon aria-hidden="true" />
          </Button>
          {/* the browser's month grid only, never typed into or read out; over the button, as iOS anchors its popover
              to the input's own box */}
          <input ref={picker} type="date" tabIndex={-1} aria-hidden="true" min={min} max={max} value={parsed ?? ""}
                 className="pointer-events-none absolute inset-0 size-full opacity-0"
                 onChange={(event) => { typed.setText(dayInputText(event.target.value)); set(event.target.value); }} />
        </span>
      </div>
      {said && (
        <p id={wordsId} className={cn("text-xs", problem ? "text-destructive-ink" : "text-muted-foreground")}>{line}</p>
      )}
    </div>
  );
}

export function TimeField({ value, onChange, onTyped, words = true, inputRef, otherPart, ...shared }: Shared & {
  /** DateTimeField's: the date is the wrong part, not this time (D-3). */
  otherPart?: boolean;
  value: string; onChange: (time: string) => void;
  /** The text field, for a form to move focus to (EO-3). */
  inputRef?: (element: HTMLInputElement | null) => void;
  /** Every keystroke's text, right or not (DateTimeField says a wrong time under both fields). */
  onTyped?: (text: string) => void;
  /** Its own wrong-input line under it; DateTimeField says it under both fields instead. */
  words?: boolean;
}) {
  const typed = useTyped(value, (v) => v);
  const parsed = parseTimeInput(typed.text);
  const wrong = typed.text.trim() !== "" && !parsed;
  const errorId = shared.id ? `${shared.id}-wrong` : undefined;
  const input = (
    <Input ref={inputRef} id={shared.id} inputMode="decimal" autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
           placeholder="18:00" disabled={shared.disabled}
           aria-label={shared["aria-label"]} aria-describedby={describedBy(shared["aria-describedby"], words && wrong && errorId)}
           aria-invalid={notThisPart(shared.invalid, wrong, otherPart)} className={words ? undefined : shared.className} value={typed.text}
           onChange={(event) => {
             typed.setText(event.target.value);
             onTyped?.(event.target.value);
             const time = parseTimeInput(event.target.value) ?? "";
             typed.emit(time);
             onChange(time);
           }}
           onBlur={() => { if (parsed) typed.setText(parsed); }} />
  );
  if (!words) return input;
  return (
    <div className={cn("space-y-1", shared.className)}>
      {input}
      {wrong && <p id={errorId} className="text-xs text-destructive-ink">{TIME_WORDS_WRONG}</p>}
    </div>
  );
}

/**
 * A date and a time in Lisbon ("2026-10-19T18:00", the datetime-local form, or "" until both are right), said back
 * in words under the fields: "Mon 19 Oct, 18:00", with "(Lisbon time)" once per screen off Lisbon's clock.
 */
export function DateTimeField({ value, onChange, timeLabel, calendarLabel, error, focusRef, errorAt, ...shared }: Shared & {
  /** D-2, D-3 (#1815): which part the form's own error is about when both are filled ("ends on an earlier day" is the
   *  date's; the default, an earlier time the same day, the time's). Focus and the invalid mark go there only. */
  errorAt?: "date" | "time";
  value: string; onChange: (value: string) => void;
  /** The time field's own name for screen readers ("Starts, time"). */
  timeLabel: string;
  calendarLabel?: string;
  /** EO-3: the form's own error for this field ("Choose when it starts."), said in the one line under both fields. */
  error?: { message?: string };
  /** EO-3: a form's handle to move focus to this field's first wrong part: the date, else the time (React Hook Form's ref). */
  focusRef?: (handle: { focus: () => void } | null) => void;
}) {
  const [day, setDay] = useState(value.slice(0, 10));
  const [time, setTime] = useState(value.slice(11, 16));
  const [typedTime, setTypedTime] = useState(value.slice(11, 16));
  const [typedDay, setTypedDay] = useState(value ? dayInputText(value.slice(0, 10)) : "");
  const [emitted, setEmitted] = useState(value);
  if (value !== emitted) {
    setEmitted(value);
    setDay(value.slice(0, 10));
    setTime(value.slice(11, 16));
    setTypedTime(value.slice(11, 16));
    setTypedDay(value ? dayInputText(value.slice(0, 10)) : "");
  }
  const lisbon = useLisbonNote();
  const wordsId = shared.id ? `${shared.id}-when` : undefined;
  const timeWrong = typedTime.trim() !== "" && !parseTimeInput(typedTime);
  const dayWrong = typedDay.trim() !== "" && !parseDayInput(typedDay);
  // EO-3: one line for the field, the first thing wrong: a mistyped date, a mistyped time, then the form's own words
  const typedProblem = dayWrong ? DATE_WORDS_WRONG : timeWrong ? TIME_WORDS_WRONG : null;
  const dateInput = useRef<HTMLInputElement | null>(null);
  const timeInput = useRef<HTMLInputElement | null>(null);
  const firstWrong = useRef(() => dateInput.current);
  const partAt = (): "date" | "time" => (!day || dayWrong ? "date" : !time || timeWrong ? "time" : errorAt ?? "time");
  firstWrong.current = () => (partAt() === "date" ? dateInput.current : timeInput.current);
  const wrongPart = shared.invalid || error ? partAt() : null;              // D-3: only the part that's wrong is marked
  const handle = useRef({ focus: () => firstWrong.current()?.focus() });
  useEffect(() => {
    focusRef?.(handle.current);
    return () => focusRef?.(null);
  }, [focusRef]);

  function set(nextDay: string, nextTime: string) {
    setDay(nextDay);
    setTime(nextTime);
    const next = nextDay && nextTime ? `${nextDay}T${nextTime}` : "";
    setEmitted(next);
    onChange(next);
  }

  return (
    <div className={cn("space-y-1", shared.className)}>
      {/* D-1 (#1233): at 200% in a dialog the time goes under the date rather than past the dialog's edge */}
      <div className="flex flex-wrap gap-2">
        <DateField {...shared} className="min-w-0 flex-1" words={false} quiet value={day} calendarLabel={calendarLabel}
                   invalid={wrongPart === "date" || undefined} otherPart={wrongPart === "time"} inputRef={(element) => { dateInput.current = element; }}
                   aria-describedby={describedBy(shared["aria-describedby"], wordsId)} onTyped={setTypedDay}
                   onChange={(next) => set(next, time)} />
        <TimeField aria-label={timeLabel} invalid={wrongPart === "time" || undefined} otherPart={wrongPart === "date"} disabled={shared.disabled} className="w-20 shrink-0" words={false}
                   aria-describedby={wordsId} value={time} onTyped={setTypedTime} inputRef={(element) => { timeInput.current = element; }}
                   onChange={(next) => set(day, next)} />
      </div>
      {/* the form's own words go through FieldError, as every form field's do; a mistyped part is said first */}
      {!typedProblem && error ? <FieldError id={wordsId} errors={[error]} /> : (
        <p id={wordsId} className={cn("text-xs", typedProblem ? "text-destructive-ink" : "text-muted-foreground")}>
          {typedProblem ?? (day && time ? `${formatDateTime(fromLisbonInput(`${day}T${time}`))}${lisbon}` : "")}
        </p>
      )}
    </div>
  );
}

