/**
 * Goal templates (E36-S03): each fills the new-goal form for editing before saving; nothing is created by itself.
 * Dates are club days as yyyy-mm-dd.
 */
import { addLisbonDays, dateNow, lisbonDay } from "@/shared/lib/dates";

export type TemplateFill = {
  title: string;
  description: string;
  kind: "MILESTONES" | "CHECKLIST" | "CHALLENGE";
  progress: "PERSONAL" | "SHARED";
  cadence?: "DAILY" | "WEEKLY";
  items: { title: string; dueOn: string }[];
};

/** Days between two day keys. */
const between = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

/**
 * A reading plan: chapters spread evenly from today to the end date, in at most 12 milestones (e.g. "Chapters 1–5"),
 * the last one due on the end date.
 */
export function readingPlan(book: string, chapters: number, endDate: string, today = dateNow()): TemplateFill {
  const start = lisbonDay(today);                                         // PT-28: today in Lisbon, not the device's
  const days = Math.max(1, between(start, endDate));
  const total = Math.max(1, Math.floor(chapters));
  const parts = Math.min(total, 12, days);
  const items = Array.from({ length: parts }, (_, i) => {
    const first = Math.floor((i * total) / parts) + 1;
    const last = Math.floor(((i + 1) * total) / parts);
    return {
      title: first === last ? `Chapter ${first}` : `Chapters ${first}–${last}`,
      dueOn: addLisbonDays(start, Math.round(((i + 1) * days) / parts)),
    };
  });
  return { title: `Read ${book.trim() || "the book"}`, description: `${total} chapters by ${endDate}.`, kind: "MILESTONES",
    progress: "PERSONAL", items };
}

export function gameJam(today = dateNow()): TemplateFill {
  const steps: [string, number][] = [["Pick the theme", 0], ["Playable prototype", 2], ["Playtest with someone", 4], ["Polish and fix", 5], ["Submit", 6]];
  return { title: "Game jam", description: "A week to make a small game, together.", kind: "CHECKLIST", progress: "SHARED",
    items: steps.map(([title, d]) => ({ title, dueOn: addLisbonDays(lisbonDay(today), d) })) };
}

export function thirtyDays(): TemplateFill {
  return { title: "30-day challenge", description: "Check in every day for 30 days. A missed day now and then is a duck nap.",
    kind: "CHALLENGE", progress: "PERSONAL", cadence: "DAILY", items: [] };
}

export function eventPrep(eventDate: string, today = dateNow()): TemplateFill {
  const days = Math.max(4, between(lisbonDay(today), eventDate));
  const steps: [string, number][] = [["Book the place", Math.round(days * 0.25)], ["Announce it", Math.round(days * 0.4)],
    ["Prepare materials", days - 2], ["Remind everyone", days - 1], ["Set up on the day", days]];
  return { title: "Event prep", description: `Getting ready for ${eventDate}.`, kind: "CHECKLIST", progress: "SHARED",
    items: steps.map(([title, d]) => ({ title, dueOn: addLisbonDays(lisbonDay(today), d) })) };
}
