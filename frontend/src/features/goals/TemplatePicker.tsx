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
          <Input aria-label="Book" placeholder="Book" value={book} onChange={(e) => setBook(e.target.value)} className="w-40" />
          <Input aria-label="Chapters" type="number" min={1} max={500} placeholder="Chapters" value={chapters}
                 onChange={(e) => setChapters(e.target.value)} className="w-28" />
          <DateField aria-label="Finish by" value={date} onChange={setDate} className="w-48" />
          <Button type="button" size="sm" disabled={!book.trim() || !(Number(chapters) > 0) || !date}
                  onClick={() => { onFill(readingPlan(book, Number(chapters), date)); setOpen(null); }}>Spread the chapters</Button>
        </div>
      )}
      {open === "event" && (
        <div className="flex flex-wrap items-end gap-2 rounded-lg bg-muted/50 p-2">
          <DateField aria-label="Event date" value={date} onChange={setDate} className="w-48" />
          <Button type="button" size="sm" disabled={!date} onClick={() => { onFill(eventPrep(date)); setOpen(null); }}>Plan the steps</Button>
        </div>
      )}
    </div>
  );
}
