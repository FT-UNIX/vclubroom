import { CalendarPlusIcon, CopyIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { formatDate } from "@/shared/lib/dates";
import { Button } from "@/shared/ui/button";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger,
} from "@/shared/ui/dialog";
import { Input } from "@/shared/ui/input";
import { Skeleton } from "@/shared/ui/skeleton";
import { failedLoad } from "@/shared/ui/failedLoad";
import { useCalendarFeed, useNewCalendarFeed, useTurnOffCalendarFeed } from "./api";
import { toastError } from "@/shared/ui/toastError";
import { ConfirmResumeNote } from "@/features/auth";
import { copyText } from "@/shared/lib/copyText";

/**
 * My calendar feed (E11-S05, R-16): a secret link that calendar apps (Google, Apple, Outlook) subscribe to, showing
 * my clubs' events. The link is shown once, right after it is made; a new one replaces it, and turning it off ends it.
 */
export function CalendarFeedPanel() {
  const feedQuery = useCalendarFeed();
  const { data: feed } = feedQuery;
  const create = useNewCalendarFeed();
  const turnOff = useTurnOffCalendarFeed();
  const [url, setUrl] = useState<string | null>(null);
  // EG-5b (#1829): a new link takes focus (selected, ready to copy), after any dialog has given focus back, as a new
  // token does (DT-2); never the dialog box or the page
  useEffect(() => {
    if (!url) return;
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => document.getElementById("calendar-feed-link")?.focus()); });
    return () => cancelAnimationFrame(frame);
  }, [url]);
  const [replacing, setReplacing] = useState(false);
  const [stopping, setStopping] = useState(false);
  const active = !!feed?.createdAt;

  // errors: its callers catch, the button with .catch and ConfirmDialog with its toast
  async function makeLink() {
    const made = await create.mutateAsync();
    setUrl(made.url ?? null);
  }

  // LS-4 (#1573): Make a link replaces a link calendar apps already use, so it's offered only after a loaded "no link",
  // never while loading or after a failed load
  if (feedQuery.isPending) return <Skeleton className="h-24" aria-hidden="true" />;
  const failed = failedLoad(feedQuery, "your calendar link", { compact: true });
  if (failed) return failed;

  return (
    <div className="space-y-3 text-sm">
      <p className="text-muted-foreground">
        Add your clubs' events to Google Calendar, Apple Calendar or Outlook. They follow along as events are added,
        moved or cancelled (calendar apps refresh every few hours).
      </p>
      {url ? (
        <div className="space-y-2">
          <p className="font-medium">Your link. Copy it now: it won't be shown again.</p>
          <div className="flex gap-2">
            <Input id="calendar-feed-link" aria-label="Calendar link" readOnly value={url} className="font-mono text-base sm:pointer-fine:text-xs" onFocus={(e) => e.target.select()} />
            <Button variant="outline" onClick={() => void copyText(url, "Calendar link", { select: "calendar-feed-link" })}>
              <CopyIcon aria-hidden="true" /> Copy
            </Button>
          </div>
          <p className="text-muted-foreground">
            In your calendar app, choose "Add calendar from URL" (or "Subscribe") and paste it, or{" "}
            <a className="text-link underline underline-offset-4" href={url.replace(/^https?:/, "webcal:")}>open it in your calendar app</a>.
            Anyone with this link sees your clubs' events: keep it to yourself.
          </p>
        </div>
      ) : active ? (
        <p>You have a calendar link, made on {formatDate(feed!.createdAt!)}. Lost it? Get a new one: the old one stops working.</p>
      ) : (
        <p>You have no calendar link yet.</p>
      )}
      <ConfirmResumeNote form="calendar-link" />
      <div className="flex flex-wrap gap-2">
        {!active && !url && (
          <Button busy={create.isPending} onClick={() => void makeLink().catch((e: unknown) => toastError(e, "make the link"))}>
            <CalendarPlusIcon aria-hidden="true" /> Get my calendar link
          </Button>
        )}
        {active && <Button variant="outline" onClick={() => setReplacing(true)}>Get a new link</Button>}
        {active && <Button variant="ghost" onClick={() => setStopping(true)}>Turn off</Button>}
      </div>
      <ConfirmDialog action="get a new link" open={replacing} tone="default" onClose={() => setReplacing(false)} title="Get a new link?" confirmLabel="Get a new link"
                     description="Calendars subscribed to your current link stop updating. Subscribe again with the new one."
                     onConfirm={makeLink} />
      <ConfirmDialog action="turn off the link" open={stopping} onClose={() => setStopping(false)} title="Turn off your calendar link?" confirmLabel="Turn off"
                     description="Calendars subscribed to it stop updating. You can get a new link at any time."
                     onConfirm={async () => {
                       await turnOff.mutateAsync();
                       setUrl(null);
                     }} />
    </div>
  );
}

/** The same panel from the campus calendar, in a dialog. */
export function CalendarFeedButton() {
  return (
    <Dialog>
      {/* GP2-3 (#1810): its words wrap at 200% on a phone instead of widening the page */}
      <DialogTrigger render={<Button variant="outline" className="h-auto min-h-9 max-w-full shrink py-1.5 text-left whitespace-normal" />}>
        <CalendarPlusIcon aria-hidden="true" /> Add to my calendar app
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Your calendar link</DialogTitle>
          <DialogDescription>Your clubs' events, in the calendar app you already use.</DialogDescription>
        </DialogHeader>
        <CalendarFeedPanel />
      </DialogContent>
    </Dialog>
  );
}
