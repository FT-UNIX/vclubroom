import { CalendarClockIcon, LinkIcon, MapPinIcon, SearchXIcon } from "lucide-react";
import { useClearPushTag } from "@/shared/lib/useClearPushTag";
import { useState } from "react";
import { Link, useParams } from "@/shared/navigation";
import { toast } from "sonner";
import { MediaView } from "@/features/media";
import { ApiError } from "@/shared/api/errors";
import { formatDate, formatDateTime, formatTime } from "@/shared/lib/dates";
import { usePageTitle } from "@/shared/lib/usePageTitle";
import { cn } from "@/shared/lib/utils";
import { Badge } from "@/shared/ui/badge";
import { Button, buttonVariants } from "@/shared/ui/button";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { EmptyState } from "@/shared/ui/EmptyState";
import { FullPageSpinner } from "@/shared/ui/FullPageSpinner";
import { Markdown } from "@/shared/ui/Markdown";
import { type ClubEvent, useCancelEvent, useEvent } from "./api";
import { Attendees } from "./Attendees";
import { LazyEventDialog, preloadEventDialog, useEventDialogLoading } from "./LazyEventDialog";
import { RsvpButtons } from "./RsvpButtons";
import { BackTo } from "@/shared/ui/BackLink";
import { ErrorState } from "@/shared/ui/ErrorState";
import { copyText } from "@/shared/lib/copyText";
import { isolate } from "@/shared/lib/bidi";
import { useLisbonNote } from "@/shared/lib/useLisbonNote";
import { useClub } from "@/features/clubs";

/** "Fri 23 Oct, 18:00 – 21:00", or both dates when it spans days (Lisbon time). */
function when(event: ClubEvent): string {
  if (!event.startsAt || !event.endsAt) return "";
  const sameDay = formatDate(event.startsAt) === formatDate(event.endsAt);
  return `${formatDateTime(event.startsAt)} – ${sameDay ? formatTime(event.endsAt) : formatDateTime(event.endsAt)}`;
}

/** /events/:eventId (08-frontend §4): an event for whoever can read its space, with the answers and who is coming. */
export function EventPage() {
  const { eventId = "" } = useParams();
  useClearPushTag(eventId ? `event:${eventId}` : undefined);   // PN-1: its pushes (reminders, changes) go
  const { data: event, error, isPending, fetchStatus, refetch, isRefetching } = useEvent(eventId);
  const { data: club } = useClub(event?.clubSlug ?? "");                       // EV-1: archived closes answers
  const unavailable = error instanceof ApiError && (error.status === 403 || error.status === 404);
  usePageTitle(unavailable ? "Event isn't available" : event?.title);
  const lisbon = useLisbonNote();                                   // PT-28: "(Lisbon time)" once per screen
  const [editing, setEditing] = useState(false);
  const formLoading = useEventDialogLoading(editing);   // LD-1 (PT-30)
  const [cancelling, setCancelling] = useState(false);

  // F370-3: a load waiting offline, or a failure other than not-there, couldn't load (with Try again), never the crash page
  if (isPending && fetchStatus === "paused") return <ErrorState what="this event" onRetry={() => void refetch()} retrying={isRefetching} />;
  if (isPending) return <FullPageSpinner />;
  if (error) {
    // WQ-4: one answer for missing and not allowed, so the page never confirms that an event exists
    if (unavailable) {
      return <EmptyState icon={SearchXIcon} title="This event isn't available."
                         // a router link, never history: opened from Discord, "back" would leave Clubroom
                         action={<Link to="/calendar" className={buttonVariants({ variant: "outline" })}>← Calendar</Link>} />;
    }
    return <ErrorState what="this event" onRetry={() => void refetch()} retrying={isRefetching} />;
  }

  const cancelled = event.status === "CANCELLED";
  const ended = !!event.endsAt && new Date(event.endsAt) <= new Date();
  return (
    <article className="mx-auto max-w-2xl space-y-6">
      <BackTo to="/calendar" label="Calendar" className="-mb-4" />
      {event.cover && <MediaView media={event.cover} alt={`Cover picture for ${isolate(event.title ?? "the event")}`} />}   {/* #1678 */}
      <header className="space-y-2">
        <Link to={`/c/${event.clubSlug}`} className="text-sm font-medium text-link hover:underline">{event.clubName}</Link>
        <div className="flex flex-wrap items-center gap-2">
          <h1 dir="auto" className={cn("text-2xl font-semibold tracking-tight", cancelled && "text-muted-foreground line-through")}>
            {event.title}
          </h1>
          {cancelled && <Badge variant="destructive">Cancelled</Badge>}
        </div>
      </header>
      {cancelled && (
        <div role="status" className="rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-sm">
          <p className="font-medium">This event was cancelled</p>
          {event.cancelReason && <p className="text-muted-foreground">{event.cancelReason}</p>}
        </div>
      )}
      <dl className="space-y-2 text-sm">
        <div className="flex items-center gap-2"><dt><CalendarClockIcon className="size-4" aria-label="When" /></dt><dd>{when(event)}{lisbon}</dd></div>
        {event.location && (
          <div className="flex items-center gap-2">
            <dt><MapPinIcon className="size-4" aria-label="Where" /></dt>
            <dd className="flex flex-wrap items-center gap-x-2">{event.location}<PlaceActions place={event.location} /></dd>
          </div>
        )}
        {event.onlineUrl ? (
          <div className="flex items-center gap-2">
            <dt><LinkIcon className="size-4" aria-label="Online" /></dt>
            {/* PW-B (#1074): "Join online · meet.google.com", not the whole URL pushing the page sideways */}
            <dd className="min-w-0 wrap-anywhere"><a href={event.onlineUrl} target="_blank" rel="noreferrer" title={event.onlineUrl}
                   className="text-link hover:underline">Join online · {hostOf(event.onlineUrl)}</a></dd>
          </div>
        ) : event.hasOnlineUrl && (
          // #1119: the link is only for people going (and the host and managers). F352-1: say so only while answering
          // Going can still get it; an ended or closed event is just "Online"
          <div className="flex items-center gap-2">
            <dt><LinkIcon className="size-4" aria-label="Online" /></dt>
            <dd className="text-muted-foreground">
              {event.canRsvp && event.status !== "CANCELLED" && (!event.endsAt || new Date(event.endsAt) > new Date()) ? "Answer Going to see the link" : "Online"}
            </dd>
          </div>
        )}
      </dl>
      <RsvpButtons event={event} archivedClub={club?.status === "ARCHIVED" ? club.name : undefined} />
      {event.description && <Markdown>{event.description}</Markdown>}
      <Attendees eventId={event.id ?? ""} />
      {/* EV-3 (#1197, ED-12): from 24 h before, the people running it are pointed to where those coming will read */}
      {event.canManage && event.status !== "CANCELLED" && startsWithinADay(event.startsAt) && (
        <p className="text-sm text-muted-foreground">Need to tell people something? Post in the club's chat, so people coming see it.</p>
      )}
      {/* #1432: a cancelled event has nothing left to manage; an ended one can still be corrected, not cancelled */}
      {event.canManage && !cancelled && (
        <div className="flex gap-2">
          <Button variant="outline" busy={formLoading} onPointerEnter={preloadEventDialog} onFocus={preloadEventDialog} onClick={() => setEditing(true)}>Edit</Button>
          {!ended && <Button variant="destructive" onClick={() => setCancelling(true)}>Cancel event</Button>}
        </div>
      )}
      <LazyEventDialog clubId={event.clubId ?? ""} event={event} open={editing} onOpenChange={setEditing} />
      <CancelDialog event={event} open={cancelling} onClose={() => setCancelling(false)} />
    </article>
  );
}

function CancelDialog({ event, open, onClose }: { event: ClubEvent; open: boolean; onClose: () => void }) {
  const cancel = useCancelEvent(event.id ?? "");
  return (
    <ConfirmDialog action="cancel the event" open={open} onClose={onClose} title={`Cancel ${isolate(event.title)}?`}
                   description={told(event)}
                   reason={{ label: "Reason (optional)", hint: "Shown on the event." }}
                   confirmLabel="Cancel event" busyLabel="Cancelling…" cancelLabel="Keep it"
                   onConfirm={(reason) => cancel.mutateAsync(reason ?? "").then(() => { toast.success("Event cancelled."); })} />
  );
}

/**
 * A street address rather than a room on campus ("Cluster 2", "Auditorium"), which a maps search would send somewhere
 * else entirely (design QA, #343): a street word at the start of a word, a postal code (1100-148), or "number, town".
 * Never a link or an empty place. "Getting there" and campus-room coordinates (#1176) replace this later.
 */
const STREET_WORD = /(?:^|[^\p{L}.])(?:rua|r\.|avenida|av\.|praça|largo|travessa|tv\.|calçada|estrada|alameda|rotunda|beco|street|road)(?=\s|$)/iu;

export function isStreetAddress(place: string): boolean {
  const text = place.trim();
  if (!text || /^[a-z][a-z0-9+.-]*:\/\//i.test(text) || /^www\./i.test(text)) return false;
  return STREET_WORD.test(text) || /(?:^|\D)\d{4}-\d{3}(?!\d)/.test(text) || /\d+\s*,\s*\p{L}/u.test(text);
}

/**
 * Maps and Copy beside an event's place (#1176). Maps searches the place as written, in the phone's own maps app when
 * it has one (an https link the system hands over), only for a street address; Copy is always there.
 */
function PlaceActions({ place }: { place: string }) {
  const maps = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place)}`;
  const copy = () => copyText(place, "Place");
  return (
    <span className="inline-flex gap-1">
      {isStreetAddress(place) && (
        <a href={maps} target="_blank" rel="noopener noreferrer" aria-label={`Open ${place} in Maps`}
           className="inline-flex min-h-11 items-center rounded-md px-2 text-link hover:underline pointer-fine:min-h-8">Maps</a>
      )}
      <Button type="button" variant="ghost" size="sm" onClick={() => void copy()} aria-label={`Copy the place: ${place}`}
              className="pointer-coarse:min-h-11">Copy</Button>
    </span>
  );
}

/** The address's host ("meet.google.com"), or the address itself when it isn't a URL. */
function hostOf(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

/** ED-2: who hears about a cancellation, said before it's confirmed. */
export function told(event: ClubEvent): string {
  const going = event.going ?? 0;
  const interested = event.interested ?? 0;
  const who = [going ? `${going} going` : "", interested ? `${interested} who said Maybe` : ""].filter(Boolean).join(" and ");
  const tell = who ? `${isolate(who)} ${going + interested === 1 ? "is" : "are"} told now by notification and email. ` : "";
  return `${tell}The event stays visible, marked as cancelled. This can't be undone.`;
}

/** EV-3: from 24 h before the start until it starts. */
export function startsWithinADay(startsAt: string | undefined, now = Date.now()): boolean {
  if (!startsAt) return false;
  const start = Date.parse(startsAt);
  return now >= start - 24 * 60 * 60 * 1000 && now < start;
}
