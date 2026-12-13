import { toast } from "sonner";
import { Button } from "@/shared/ui/button";
import { busyUntilText, useMyStatus, useSaveStatus } from "./api";
import { describeError } from "@/shared/api/errors";

/**
 * While I'm Busy, where notifications live (Notifications, Settings › Notifications): what Busy does to email, and a
 * way out. Emails are skipped, not held: nothing is sent later, so the words say "aren't emailed".
 */
export function BusyBanner() {
  const { data: status } = useMyStatus();
                       // disappears by itself when Busy runs out: MyStatusLive is in the app shell (E44-S01)
  const save = useSaveStatus();
  if (status?.mode !== "BUSY") return null;
  return (
    <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-muted px-4 py-3 text-sm">
      <p><span className="font-semibold">You're Busy {busyUntilText(status)}.</span> New notifications stay here and aren't emailed. Security alerts, support replies and reminders for events you're going to still are.</p>
      <Button variant="outline" size="sm" disabled={save.isPending}
              onClick={() => save.mutate({ mode: "AUTO", text: status.text, emoji: status.emoji, expiresAt: status.expiresAt }, { onError: (e) => toast.error(describeError(e)) })}>
        Turn off Busy
      </Button>
    </div>
  );
}
