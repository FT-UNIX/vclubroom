/**
 * Goal templates (E36-S03): each fills the new-goal form for editing before saving; nothing is created by itself.
 * Dates are club days as yyyy-mm-dd.
 */
export type TemplateFill = {
  title: string;
  description: string;
  kind: "MILESTONES" | "CHECKLIST" | "CHALLENGE";
  progress: "PERSONAL" | "SHARED";
  cadence?: "DAILY" | "WEEKLY";
  items: { title: string; dueOn: string }[];
  /** #1375 (GO-2): a challenge's length in days, counted from its start. */
  lengthDays?: 7 | 30 | 100;
};

function iso(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function addDays(from: Date, days: number) {
  const d = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  d.setDate(d.getDate() + days);
  return d;
}

/**
 * A reading plan: chapters spread evenly from today to the end date, in at most 12 milestones (e.g. "Chapters 1–5"),
 * the last one due on the end date.
 */
export function readingPlan(book: string, chapters: number, endDate: string, today = new Date()): TemplateFill {
  const end = new Date(`${endDate}T00:00:00`);
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const days = Math.max(1, Math.round((end.getTime() - start.getTime()) / 86_400_000));
  const total = Math.max(1, Math.floor(chapters));
  const parts = Math.min(total, 12, days);
  const items = Array.from({ length: parts }, (_, i) => {
    const first = Math.floor((i * total) / parts) + 1;
    const last = Math.floor(((i + 1) * total) / parts);
    return {
      title: first === last ? `Chapter ${first}` : `Chapters ${first}–${last}`,
      dueOn: iso(addDays(start, Math.round(((i + 1) * days) / parts))),
    };
  });
  return { title: `Read ${book.trim() || "the book"}`, description: `${total} chapters by ${endDate}.`, kind: "MILESTONES",
    progress: "PERSONAL", items };
}

export function gameJam(today = new Date()): TemplateFill {
  const steps: [string, number][] = [["Pick the theme", 0], ["Playable prototype", 2], ["Playtest with someone", 4], ["Polish and fix", 5], ["Submit", 6]];
  return { title: "Game jam", description: "A week to make a small game, together.", kind: "CHECKLIST", progress: "SHARED",
    items: steps.map(([title, d]) => ({ title, dueOn: iso(addDays(today, d)) })) };
}

export function thirtyDays(): TemplateFill {
  return { title: "30-day challenge", description: "Check in every day for 30 days. A missed day now and then is a duck nap.",
    kind: "CHALLENGE", progress: "PERSONAL", cadence: "DAILY", items: [], lengthDays: 30 };
}

export function eventPrep(eventDate: string, today = new Date()): TemplateFill {
  const event = new Date(`${eventDate}T00:00:00`);
  const days = Math.max(4, Math.round((event.getTime() - new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()) / 86_400_000));
  const steps: [string, number][] = [["Book the place", Math.round(days * 0.25)], ["Announce it", Math.round(days * 0.4)],
    ["Prepare materials", days - 2], ["Remind everyone", days - 1], ["Set up on the day", days]];
  return { title: "Event prep", description: `Getting ready for ${eventDate}.`, kind: "CHECKLIST", progress: "SHARED",
    items: steps.map(([title, d]) => ({ title, dueOn: iso(addDays(today, d)) })) };
}
