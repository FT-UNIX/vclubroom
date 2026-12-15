import { z } from "zod/mini";   // the tree-shakable build: a form pays for the checks it uses (E43-S15)
import { fromLisbonInput, toLisbonInput } from "@/shared/lib/dates";
import type { ClubEvent, EditEventInput, ScheduleEventInput } from "./api";

const URL = /^https?:\/\/.+/;

/** Same limits as the backend's ScheduleEventRequest; times are datetime-local values in Lisbon time. */
export const eventFormSchema = z.object({
  spaceId: z.string().check(z.minLength(1, "Choose a space.")),
  title: z.string().check(z.trim(), z.minLength(1, "Give the event a title."), z.maxLength(140, "Use 140 characters or fewer.")),
  description: z.string().check(z.trim(), z.maxLength(5000, "Use 5,000 characters or fewer.")),
  location: z.string().check(z.trim(), z.maxLength(200, "Use 200 characters or fewer.")),
  onlineUrl: z.string().check(z.trim(), z.maxLength(500, "Use 500 characters or fewer."),
    z.refine((value) => value === "" || URL.test(value), "Use a link that starts with http:// or https://.")),
  startsAt: z.string().check(z.minLength(1, "Choose when it starts.")),
  endsAt: z.string().check(z.minLength(1, "Choose when it ends.")),
}).check(z.refine((values) => !values.startsAt || !values.endsAt || values.endsAt > values.startsAt,   // same format: text order is time order
  { path: ["endsAt"], message: "The event must end after it starts." }));

export type EventFormValues = z.input<typeof eventFormSchema>;

/** A new event: tomorrow 18:00–20:00 (Lisbon), in the first space. */
export function emptyEventForm(spaceId = "", now = new Date()): EventFormValues {
  const tomorrow = toLisbonInput(now.getTime() + 86_400_000).slice(0, 10);
  return { spaceId, title: "", description: "", location: "", onlineUrl: "", startsAt: `${tomorrow}T18:00`, endsAt: `${tomorrow}T20:00` };
}

export function eventToForm(event: ClubEvent): EventFormValues {
  return {
    spaceId: event.spaceId ?? "",
    title: event.title ?? "",
    description: event.description ?? "",
    location: event.location ?? "",
    onlineUrl: event.onlineUrl ?? "",
    startsAt: event.startsAt ? toLisbonInput(event.startsAt) : "",
    endsAt: event.endsAt ? toLisbonInput(event.endsAt) : "",
  };
}

export function toEventRequest(values: EventFormValues, coverMediaId?: string): ScheduleEventInput {
  return { spaceId: values.spaceId, ...toEditRequest(values), coverMediaId };
}

/** Editing sends every field again; the space and the cover stay as they are. */
export function toEditRequest(values: EventFormValues): EditEventInput {
  return {
    title: values.title.trim(),
    description: values.description.trim() || undefined,
    location: values.location.trim() || undefined,
    onlineUrl: values.onlineUrl.trim() || undefined,
    startsAt: fromLisbonInput(values.startsAt),
    endsAt: fromLisbonInput(values.endsAt),
  };
}
