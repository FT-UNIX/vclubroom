import { toast } from "sonner";
import { Button } from "@/shared/ui/button";
import { busyUntilText, useMyStatus, useSaveStatus } from "./api";

/** FC-3: what still comes through Busy, in the person's words. */
const THROUGH = [
  "Security notices",
  "Cancellations and time or place changes of events you're going to",
  "Reminders for events you're going to",
  "Things waiting on your answer, like an invitation to co-own a club",
  "Replies from Help & feedback",
];

/**
 * While I'm Busy, where notifications live (Notifications, Settings › Notifications): what Busy holds back, what
 * still comes through (FC-3), and a way out. The design lead's copy for #1190.
 */
export function BusyBanner() {
  const { data: status } = useMyStatus();
                       // disappears by itself when Busy runs out: MyStatusLive is in the app shell (E44-S01)
  const save = useSaveStatus();
  if (status?.mode !== "BUSY") return null;
  return (
    <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-muted px-4 py-3 text-sm">
      <div className="min-w-0 flex-1 space-y-1">
        <p><span className="font-semibold">Busy {busyUntilText(status, { time: true })}.</span> Notifications aren't emailed or pushed. A few things still come through.</p>
        <details className="text-muted-foreground">
          <summary className="cursor-pointer font-medium text-foreground">What still comes through</summary>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">{THROUGH.map((line) => <li key={line}>{line}</li>)}</ul>
        </details>
      </div>
      <Button variant="outline" size="sm" disabled={save.isPending}
              onClick={() => save.mutate({ mode: "AUTO", text: status.text, emoji: status.emoji, expiresAt: status.expiresAt }, { onError: (e) => toast.error(e.message) })}>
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
