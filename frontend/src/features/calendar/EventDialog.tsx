import { zodResolver } from "@hookform/resolvers/zod";
import { useUnsaved } from "@/shared/lib/unsaved";
import { useEffect, useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { useNavigate } from "@/shared/navigation";
import { toast } from "sonner";
import { MediaPicker } from "@/features/media";
import { useClubSpaces } from "@/features/spaces";
import { Button } from "@/shared/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/shared/ui/dialog";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";
import { Textarea } from "@/shared/ui/textarea";
import { type ClubEvent, useEditEvent, useScheduleEvent } from "./api";
import { emptyEventForm, eventFormSchema, eventToForm, toEditRequest, toEventRequest, type EventFormValues } from "./eventForm";
import { showServerErrors } from "@/shared/api/formErrors";
import { ApiError } from "@/shared/api/errors";
import { DateTimeField } from "@/shared/ui/DateField";
import { differs, useDiscardGuard } from "@/shared/ui/discardGuard";

/** R-06: an event is seen by whoever can read its space. The hint says who that is before publishing. */
const AUDIENCE: Record<string, string> = {
  PUBLIC: "Everyone can see this event, members or not.",
  CLUB_MEMBERS: "Only club members can see this event.",
  GROUPS: "Only the groups that can read this space can see this event.",
};

/**
 * Schedule an event (no event given) or edit one (08-frontend §9.3). The space decides the audience and stays
 * fixed once the event exists; times are entered in Lisbon time, like every date in the app.
 */
/** GC-1 (#1197): copy.json event.calendarCaveat; the two-sentence form waits for single-event Add to calendar (#782). */
const CALENDAR_CAVEAT = "People who subscribed with their calendar link see the change within a few hours.";

export function EventDialog({ clubId, event, open, onOpenChange }: {
  clubId: string;
  event?: ClubEvent;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  // Mounted only while open, so each opening starts from fresh values.
  // PT-33 (#1638): what was typed isn't dropped without asking; the form says whether anything changed
  const [changed, setChanged] = useState(false);
  const close = () => { setChanged(false); onOpenChange(false); };
  const guard = useDiscardGuard({ changed, line: "What you typed for this event will be lost.", close });
  return (
    <>
      <Dialog open={open} onOpenChange={guard.onOpenChange}>
        <DialogContent className="sm:max-w-lg">
          {open && <EventForm clubId={clubId} event={event} onDone={close} onCancel={guard.requestClose} onChanged={setChanged} />}
        </DialogContent>
      </Dialog>
      {guard.confirm}
    </>
  );
}

function EventForm({ clubId, event, onDone, onCancel, onChanged }: {
  clubId: string; event?: ClubEvent; onDone: () => void; onCancel: () => void; onChanged: (changed: boolean) => void;
}) {
  const navigate = useNavigate();
  // load-state: picker options in a form
  const spacesQuery = useClubSpaces(clubId);
  const { data: spaces = [] } = spacesQuery;
  const openSpaces = spaces.filter((space) => !space.archived);
  const schedule = useScheduleEvent(clubId);
  const edit = useEditEvent(event?.id ?? "");
  const [cover, setCover] = useState<{ ids: string[]; uploading: boolean }>({ ids: [], uploading: false });
  const form = useForm<EventFormValues>({
    resolver: zodResolver(eventFormSchema),
    defaultValues: event ? eventToForm(event) : emptyEventForm(openSpaces[0]?.id ?? ""),
    mode: "onSubmit",
  });
  const { errors } = form.formState;
  // the space is filled in once the spaces load: only the person's own pick of it counts as a change
  const withoutSpace = (values: object | undefined) => ({ ...values, spaceId: undefined });
  const changed = differs(withoutSpace(form.watch()), withoutSpace(form.formState.defaultValues))
    || !!form.formState.dirtyFields.spaceId || cover.ids.length > 0;
  useEffect(() => onChanged(changed), [changed, onChanged]);
  useUnsaved("event", changed);           // EF-1c (#1582): Log in opens in a new tab while it's filled in
  const spaceId = form.watch("spaceId");
  const readLevel = spaces.find((space) => space.id === spaceId)?.readLevel;
  const firstSpaceId = openSpaces[0]?.id;
  useEffect(() => {                                       // the spaces may arrive after the dialog opened
    if (!event && firstSpaceId && !form.getValues("spaceId")) form.setValue("spaceId", firstSpaceId);
  }, [event, firstSpaceId, form]);

  // EV-1: what changed against the saved event
  const original = event ? eventToForm(event) : undefined;
  const timeChanged = !!original && (form.watch("startsAt") !== original.startsAt || form.watch("endsAt") !== original.endsAt);
  const placeChanged = !!original && (form.watch("location") ?? "").trim() !== (original.location ?? "").trim();

  const submit = form.handleSubmit(async (values) => {
    try {
      if (event) {
        // errors: caught below and shown on the form
        await edit.mutateAsync(toEditRequest(values));
        toast.success("Saved.");
        onDone();
      } else {
        // errors: caught below and shown on the form
        const created = await schedule.mutateAsync(toEventRequest(values, cover.ids[0]));
        toast.success("Event scheduled.");
        onDone();
        void navigate(`/events/${created.id}`);
      }
    } catch (error) {
      // FC2-7: the failure in our words, never an exception's own message
      const action = event ? "save the event" : "schedule the event";
      // EV-4 (#1585), #1609: the space no longer lets them (SPACE_READ_DENIED) or the club took EVENT_MANAGE away
      // (PERMISSION_DENIED); other 403s (an expired XSRF cookie, a held-back admin) say their own thing
      const refused = error instanceof ApiError && error.status === 403 && (error.code === "SPACE_READ_DENIED" || error.code === "PERMISSION_DENIED");
      // EV-b (#1711): editing says change, creating says schedule
      const root = !refused ? undefined
        : event ? "You can't change events in this space any more." : "You can't schedule events in this space any more.";
      if (refused) void spacesQuery.refetch();             // P1585-2: the picker shows where they still can, without closing
      showServerErrors(form, error, action, { root });     // #1146 (FC2-4): on the fields where they belong, else at the form
    }
  });

  return (
    <form noValidate className="space-y-4"
          onSubmit={(event) => { if (form.formState.isSubmitting || cover.uploading) { event.preventDefault(); return; } void submit(event); }}>
      <DialogHeader>
        <DialogTitle>{event ? "Edit event" : "New event"}</DialogTitle>
        <DialogDescription>Times are in Lisbon time.</DialogDescription>
      </DialogHeader>
      <FieldGroup>
        <Controller
          control={form.control}
          name="spaceId"
          render={({ field, fieldState }) => (
            <Field data-invalid={fieldState.invalid}>
              <FieldLabel htmlFor="event-space">Space</FieldLabel>
              <Select
                value={field.value || null}
                onValueChange={(value) => field.onChange(value ?? "")}
                items={openSpaces.map((space) => ({ value: space.id ?? "", label: space.name ?? "" }))}
                disabled={!!event}
              >
                <SelectTrigger id="event-space" className="w-full" aria-invalid={fieldState.invalid} onBlur={field.onBlur}>
                  <SelectValue placeholder="Choose a space" />
                </SelectTrigger>
                <SelectContent>
                  {openSpaces.map((space) => <SelectItem key={space.id} value={space.id ?? ""}>{space.name}</SelectItem>)}
                </SelectContent>
              </Select>
              {readLevel && <FieldDescription>{AUDIENCE[readLevel]}</FieldDescription>}
              <FieldError errors={[fieldState.error]} />
            </Field>
          )}
        />
        <Field data-invalid={!!errors.title}>
          <FieldLabel htmlFor="event-title">Title</FieldLabel>
          <Input id="event-title" {...form.register("title")} />
          <FieldError errors={[errors.title]} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field data-invalid={!!errors.startsAt}>
            <FieldLabel htmlFor="event-starts">Starts</FieldLabel>
            {/* EO-3 (#1233): one line under the field (the field's own or the form's), and focus can reach it (field.ref) */}
            <Controller control={form.control} name="startsAt" render={({ field }) => (
              <DateTimeField id="event-starts" future timeLabel="Starts, time" calendarLabel="Choose the start date on a calendar" invalid={!!errors.startsAt}
                             error={errors.startsAt} focusRef={field.ref} value={field.value ?? ""} onChange={field.onChange} />
            )} />
          </Field>
          <Field data-invalid={!!errors.endsAt}>
            <FieldLabel htmlFor="event-ends">Ends</FieldLabel>
            <Controller control={form.control} name="endsAt" render={({ field }) => (
              // D-2 (#1815): ending on an earlier day is the date's fault, an earlier time the same day the time's
              <DateTimeField id="event-ends" future timeLabel="Ends, time" calendarLabel="Choose the end date on a calendar" invalid={!!errors.endsAt}
                             errorAt={(form.watch("endsAt") ?? "").slice(0, 10) < (form.watch("startsAt") ?? "").slice(0, 10) ? "date" : "time"}
                             error={errors.endsAt} focusRef={field.ref} value={field.value ?? ""} onChange={field.onChange} />
            )} />
          </Field>
        </div>
        {/* EV-1, GC-1 (#1197): said beside the change, before saving; one sentence until single-event Add to calendar */}
        {timeChanged && !placeChanged && <FieldDescription>{CALENDAR_CAVEAT}</FieldDescription>}
        <Field data-invalid={!!errors.location}>
          <FieldLabel htmlFor="event-location">Where (optional)</FieldLabel>
          <Input id="event-location" placeholder="Cluster 2, the cafeteria…" {...form.register("location")} />
          <FieldError errors={[errors.location]} />
          {/* ED-1, F370-5: said beside the change, before saving, not in a long toast after it */}
          {/* P1197-1: said once; with both changed, under Where, the lower of the two */}
          {placeChanged && <FieldDescription>{CALENDAR_CAVEAT}</FieldDescription>}
        </Field>
        <Field data-invalid={!!errors.onlineUrl}>
          <FieldLabel htmlFor="event-url">Online link (optional)</FieldLabel>
          <Input id="event-url" type="url" placeholder="https://…" {...form.register("onlineUrl")} />
          <FieldError errors={[errors.onlineUrl]} />
        </Field>
        <Field data-invalid={!!errors.description}>
          <FieldLabel htmlFor="event-description">Description (optional)</FieldLabel>
          <Textarea id="event-description" rows={3} {...form.register("description")} />
          <FieldDescription>Markdown works.</FieldDescription>
          <FieldError errors={[errors.description]} />
        </Field>
        {!event && (
          <Field>
            <FieldLabel>Cover image (optional)</FieldLabel>
            <MediaPicker purpose="EVENT_COVER" onChange={(ids, uploading) => setCover({ ids, uploading })} />
          </Field>
        )}
      </FieldGroup>
      {/* PH-3 (#1585): the failure sits in the sticky footer, above the buttons, so it shows with the keyboard up */}
      <DialogFooter className="sm:flex-wrap">
        <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
        {/* EV-a (#1702, PT-30): busy while it saves or the cover uploads, never disabled */}
        <Button type="submit" busy={form.formState.isSubmitting || cover.uploading}>
          {cover.uploading ? "Uploading…" : event ? "Save changes" : "Schedule event"}
        </Button>
        <FieldError errors={[errors.root]} className="order-last w-full sm:order-first sm:basis-full" />
      </DialogFooter>
    </form>
  );
}
