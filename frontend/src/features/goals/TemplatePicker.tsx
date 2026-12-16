import { BookOpenIcon, FlameIcon, Gamepad2Icon, PartyPopperIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { eventPrep, gameJam, readingPlan, type TemplateFill, thirtyDays } from "./templates";
import { DateField } from "@/shared/ui/DateField";

type Open = null | "reading" | "event";

/** Start from a template (E36-S03): fills the form below, which stays editable before saving. */
export function TemplatePicker({ onFill }: { onFill: (fill: TemplateFill) => void }) {
  const [open, setOpen] = useState<Open>(null);
  const [book, setBook] = useState("");
  const [chapters, setChapters] = useState("");
  const [date, setDate] = useState("");
  // #1702 (PT-30): the template buttons stay pressable; a missing field is said under the row, first one focused
  const [tried, setTried] = useState<"reading" | "event" | null>(null);
  const readingProblems = [!book.trim() && "Book: fill this in.", !(Number(chapters) > 0) && "Chapters: use a number above 0.", !date && "Finish by: choose a date."].filter(Boolean) as string[];
  const err = (id: string, bad: boolean) => ({ "aria-invalid": (bad || undefined) as true | undefined, "aria-describedby": bad ? id : undefined });
  const chip = "min-h-9 rounded-full border px-3 text-sm hover:bg-muted aria-pressed:border-duck aria-pressed:bg-duck-soft";

  return (
    <div className="space-y-2">
      <div role="group" aria-label="Start from a template" className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted-foreground">Start from:</span>
        <button type="button" className={chip} aria-pressed={open === "reading"} onClick={() => setOpen(open === "reading" ? null : "reading")}><BookOpenIcon aria-hidden="true" className="mr-1 inline size-4" />Reading plan</button>
        <button type="button" className={chip} onClick={() => { setOpen(null); onFill(gameJam()); }}><Gamepad2Icon aria-hidden="true" className="mr-1 inline size-4" />Game jam</button>
        <button type="button" className={chip} onClick={() => { setOpen(null); onFill(thirtyDays()); }}><FlameIcon aria-hidden="true" className="mr-1 inline size-4" />30-day challenge</button>
        <button type="button" className={chip} aria-pressed={open === "event"} onClick={() => setOpen(open === "event" ? null : "event")}><PartyPopperIcon aria-hidden="true" className="mr-1 inline size-4" />Event prep</button>
      </div>
      {open === "reading" && (
        <div className="flex flex-wrap items-end gap-2 rounded-lg bg-muted/50 p-2">
          <Input id="tpl-book" aria-label="Book" placeholder="Book" value={book} onChange={(e) => setBook(e.target.value)} className="w-40"
                 {...err("tpl-reading-error", tried === "reading" && !book.trim())} />
          <Input id="tpl-chapters" aria-label="Chapters" type="number" min={1} max={500} placeholder="Chapters" value={chapters}
                 onChange={(e) => setChapters(e.target.value)} className="w-28" {...err("tpl-reading-error", tried === "reading" && !(Number(chapters) > 0))} />
          <DateField id="tpl-finish" future aria-label="Finish by" calendarLabel="Choose the finish date on a calendar" value={date} onChange={setDate} className="w-full max-w-48 min-w-0"
                     invalid={(tried === "reading" && !date) || undefined} aria-describedby={tried === "reading" && !date ? "tpl-reading-error" : undefined} />
          <Button type="button" size="sm"
                  onClick={() => {
                    if (readingProblems.length) {
                      setTried("reading");
                      document.getElementById(!book.trim() ? "tpl-book" : !(Number(chapters) > 0) ? "tpl-chapters" : "tpl-finish")?.focus();
                      return;
                    }
                    onFill(readingPlan(book, Number(chapters), date)); setOpen(null); setTried(null);
                  }}>Spread the chapters</Button>
          {tried === "reading" && readingProblems.length > 0 && (
            <p id="tpl-reading-error" className="basis-full text-xs font-medium text-destructive-ink">{readingProblems.join(" ")}</p>
          )}
        </div>
      )}
      {open === "event" && (
        <div className="flex flex-wrap items-end gap-2 rounded-lg bg-muted/50 p-2">
          <DateField id="tpl-event-date" future aria-label="Event date" calendarLabel="Choose the event date on a calendar" value={date} onChange={setDate} className="w-full max-w-48 min-w-0"
                     invalid={(tried === "event" && !date) || undefined} aria-describedby={tried === "event" && !date ? "tpl-event-error" : undefined} />
          <Button type="button" size="sm" onClick={() => {
            if (!date) { setTried("event"); document.getElementById("tpl-event-date")?.focus(); return; }
            onFill(eventPrep(date)); setOpen(null); setTried(null);
          }}>Plan the steps</Button>
          {tried === "event" && !date && <p id="tpl-event-error" className="basis-full text-xs font-medium text-destructive-ink">Choose a date.</p>}
        </div>
      )}
    </div>
  );
}
