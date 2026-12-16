import { Button } from "@/shared/ui/button";
import { formatDayLabel } from "@/shared/lib/dates";
import { busyUntilText, useMyStatus, useSaveStatus } from "./api";
import { toastError } from "@/shared/ui/toastError";
import { useLisbonNote } from "@/shared/lib/useLisbonNote";

/**
 * While I'm Busy, where notifications live (Notifications, Settings › Notifications): what Busy holds back, what
 * still comes through (BB-2), and a way out.
 */
export function BusyBanner({ admin = false }: { admin?: boolean }) {
  const { data: status } = useMyStatus();
                       // disappears by itself when Busy runs out: MyStatusLive is in the app shell (E44-S01)
  const save = useSaveStatus();
  const lisbon = useLisbonNote();                                   // PT-28: "(Lisbon time)" once per screen
  if (status?.mode !== "BUSY") return null;
  return (
    <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-muted px-4 py-3 text-sm">
      {/* BB-2, status-feedback.md (2026-12-13): health alerts for admins only */}
      <p><span className="font-semibold">You're Busy {busyUntilText(status)}{status.busyUntil ? lisbon : ""}.</span> Notifications aren't emailed or pushed.
        A few things still come through: security notices, changes and reminders for events you're going to, things waiting
        on your decision{admin ? ", health alerts" : ""}, and Help &amp; feedback replies.</p>
      <Button variant="outline" size="sm" busy={save.isPending}
              onClick={() => save.mutate({ mode: "AUTO", text: status.text, emoji: status.emoji, expiresAt: status.expiresAt }, { onError: (e) => toastError(e, "change your status") })}>
        Turn off Busy
      </Button>
    </div>
  );
}

const DAY = 86_400_000;
type StatusLike = { mode?: string; busyUntil?: string; modeSince?: string };

/**
 * FC-2: which of Home's status cards applies (LY-8's card 4), if any: Busy that lasts more than a day from now;
 * Busy "Until I turn it off" on for a day or more; Invisible on for 7 days or more (R10R-1). The server stores no end
 * for the last two, so they count from when the mode was turned on (modeSince).
 */
export function homeStatusCard(status: StatusLike, now = Date.now()): "busyUntil" | "busySince" | "invisibleSince" | null {
  const since = status.modeSince ? now - Date.parse(status.modeSince) : NaN;
  if (status.mode === "BUSY" && status.busyUntil) return Date.parse(status.busyUntil) - now > DAY ? "busyUntil" : null;
  if (status.mode === "BUSY") return since >= DAY ? "busySince" : null;
  if (status.mode === "INVISIBLE") return since >= 7 * DAY ? "invisibleSince" : null;
  return null;
}

/** Whether Home's status card shows (kept for LY-8's picker). */
export function busyForDays(status: StatusLike, now = Date.now()): boolean {
  return homeStatusCard(status, now) !== null;
}

/** "Mon 14 Sep" ("yesterday" when it was). */
function sinceDay(iso: string, now: number): string {
  const day = formatDayLabel(iso, new Date(now));
  return day === "Yesterday" || day === "Today" ? day.toLowerCase() : day;
}

/** Whether Home's Busy card shows now (LY-8 picks the cards in one place). */
export function useBusyForDays(now = Date.now()): boolean {
  const { data: status } = useMyStatus();
  return !!status && busyForDays(status, now);
}

/**
 * FC-2 (#1190): Busy for more than a day shows on Home, so nobody forgets they turned it on before exams: "You're Busy
 * until Fri 20 Dec. Notifications wait until then." with End now. Shorter Busy stays in the status menu only.
 */
export function BusyHomeCard({ now = Date.now() }: { now?: number }) {
  const { data: status } = useMyStatus();
  const save = useSaveStatus();
  const kind = status ? homeStatusCard(status, now) : null;
  const lisbon = useLisbonNote();
  if (!status || !kind) return null;
  return (
    <section aria-label={kind === "invisibleSince" ? "Invisible" : "Busy"} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-4 py-3 text-sm">
      {kind === "busyUntil" && <p><span className="font-semibold">You're Busy {busyUntilText(status)}{lisbon}.</span> Notifications wait until then.</p>}
      {kind === "busySince" && (
        <p><span className="font-semibold">You've been Busy since {sinceDay(status.modeSince!, now)}.</span> Notifications wait until you turn it off.</p>
      )}
      {kind === "invisibleSince" && <p><span className="font-semibold">You've looked offline since {sinceDay(status.modeSince!, now)}.</span></p>}
      <Button variant="outline" size="sm" busy={save.isPending}
              onClick={() => save.mutate({ mode: "AUTO", text: status.text, emoji: status.emoji, expiresAt: status.expiresAt }, { onError: (e) => toastError(e, kind === "invisibleSince" ? "be online" : "end Busy") })}>
        {kind === "invisibleSince" ? "Be online" : "End now"}
      </Button>
    </section>
  );
}
