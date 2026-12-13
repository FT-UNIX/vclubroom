import { Button } from "@/shared/ui/button";
import { busyUntilText, useMyStatus, useSaveStatus } from "./api";
import { toastError } from "@/shared/ui/toastError";

/**
 * While I'm Busy, where notifications live (Notifications, Settings › Notifications): what Busy holds back, what
 * still comes through (BB-2), and a way out.
 */
export function BusyBanner({ admin = false }: { admin?: boolean }) {
  const { data: status } = useMyStatus();
                       // disappears by itself when Busy runs out: MyStatusLive is in the app shell (E44-S01)
  const save = useSaveStatus();
  if (status?.mode !== "BUSY") return null;
  return (
    <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-muted px-4 py-3 text-sm">
      {/* BB-2, status-feedback.md (2026-12-13): health alerts for admins only */}
      <p><span className="font-semibold">You're Busy {busyUntilText(status)}.</span> Notifications aren't emailed or pushed.
        A few things still come through: security alerts, changes and reminders for events you're going to, things waiting
        on your decision{admin ? ", health alerts" : ""}, and Help &amp; feedback replies.</p>
      <Button variant="outline" size="sm" disabled={save.isPending}
              onClick={() => save.mutate({ mode: "AUTO", text: status.text, emoji: status.emoji, expiresAt: status.expiresAt }, { onError: (e) => toastError(e, "change your status") })}>
        Turn off Busy
      </Button>
    </div>
  );
}

/**
 * FC-2 (#1190): Busy for more than a day shows on Home, so nobody forgets they turned it on before exams: "You're Busy
 * until Fri 20 Dec. Notifications wait until then." with End now. Shorter Busy stays in the status menu only.
 */
export function BusyHomeCard({ now = Date.now() }: { now?: number }) {
  const { data: status } = useMyStatus();
  const save = useSaveStatus();
  if (status?.mode !== "BUSY" || !status.busyUntil || Date.parse(status.busyUntil) - now <= 86_400_000) return null;
  return (
    <section aria-label="Busy" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-4 py-3 text-sm">
      <p><span className="font-semibold">You're Busy {busyUntilText(status)}.</span> Notifications wait until then.</p>
      <Button variant="outline" size="sm" aria-disabled={save.isPending || undefined}
              onClick={() => { if (!save.isPending) save.mutate({ mode: "AUTO", text: status.text, emoji: status.emoji, expiresAt: status.expiresAt }, { onError: (e) => toast.error(e.message) }); }}>
        End now
      </Button>
    </section>
  );
}
