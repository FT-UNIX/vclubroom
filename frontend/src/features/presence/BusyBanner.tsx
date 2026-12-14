import { Button } from "@/shared/ui/button";
import { busyUntilText, useMyStatus, useSaveStatus } from "./api";
import { toastError } from "@/shared/ui/toastError";

/**
 * While I'm Busy, where notifications live (Notifications, Settings › Notifications): what Busy does to email, and a
 * way out. Emails are skipped, not held: nothing is sent later, so the words say "aren't emailed".
 */
export function BusyBanner({ admin = false }: { admin?: boolean }) {
  const { data: status } = useMyStatus();
                       // disappears by itself when Busy runs out: MyStatusLive is in the app shell (E44-S01)
  const save = useSaveStatus();
  if (status?.mode !== "BUSY") return null;
  return (
    <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-muted px-4 py-3 text-sm">
      {/* BB-2 */}
      <p><span className="font-semibold">You're Busy {busyUntilText(status)}.</span> Notifications aren't emailed or pushed. A few
        things still come through: security alerts, changes and reminders for events you're going to, things waiting on
        your decision{admin ? ", health alerts" : ""}, and Help &amp; feedback replies.</p>
      <Button variant="outline" size="sm" disabled={save.isPending}
              onClick={() => save.mutate({ mode: "AUTO", text: status.text, emoji: status.emoji, expiresAt: status.expiresAt }, { onError: (e) => toastError(e, "change your status") })}>
        Turn off Busy
      </Button>
    </div>
  );
}
