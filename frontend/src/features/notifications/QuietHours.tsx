import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { Input } from "@/shared/ui/input";
import { Switch } from "@/shared/ui/switch";
import { DEFAULT_QUIET_HOURS, pushSettingsQuery, type QuietHours, usePushSettings, useSaveQuietHours } from "./push";
import { thenFocusBack } from "@/shared/ui/toastFocus";

const OFFERED = "clubroom.quietHoursOffered";
const SAVE_FAILED = "Couldn't save. Try again.";

/**
 * Settings › Notifications › Quiet hours (#1315, U-127 A, U-225 A; settings-map.md SM-3): off by default, 23:00 to
 * 08:00. During them push and sounds wait until the end and the bell still collects; only security notices (and the
 * on-call admin's alerts, U-224) come through (FB-2). Saved as you go. The on-call admin's extra line, "Urgent admin
 * alerts still reach you this week.", waits until the client can tell who's on call.
 */
export function QuietHoursCard() {
  const { data } = usePushSettings();
  const save = useSaveQuietHours();
  const quiet = data?.quietHours ?? DEFAULT_QUIET_HOURS;
  // a half-typed time isn't saved; the field keeps it until it's a whole time
  const [typing, setTyping] = useState<Partial<Record<"from" | "to", string>>>({});

  const change = (next: QuietHours) => save.mutate(next, { onSuccess: () => toast("Saved."), onError: () => toast.error(SAVE_FAILED) });
  const time = (which: "from" | "to", label: string) => (
    <label className="grid gap-1 text-sm">
      <span className="font-medium">{label}</span>
      <Input type="time" step={900} required className="w-32" value={typing[which] ?? quiet[which]}
             onChange={(event) => {
               const value = event.target.value;
               setTyping((t) => ({ ...t, [which]: value }));
               if (/^\d{2}:\d{2}$/.test(value) && value !== quiet[which]) change({ ...quiet, [which]: value });
             }}
             onBlur={() => setTyping((t) => ({ ...t, [which]: undefined }))} />
    </label>
  );

  return (
    <section aria-labelledby="quiet-hours" className="space-y-3 rounded-xl border bg-card p-4">
      <label className="flex items-start justify-between gap-4">
        <span className="grid gap-0.5">
          <span id="quiet-hours" className="font-bold">Quiet hours</span>
          <span id="quiet-hours-help" className="text-sm text-muted-foreground">
            Phone notifications and sounds wait until quiet hours end. Everything still shows in the bell. Security notices still come through.
          </span>
        </span>
        <Switch aria-describedby="quiet-hours-help" checked={quiet.enabled} onCheckedChange={(enabled) => change({ ...quiet, enabled })} />
      </label>
      {quiet.enabled && (
        <fieldset className="flex flex-wrap gap-4">
          <legend className="sr-only">When quiet hours run</legend>
          {time("from", "From")}
          {time("to", "To")}
        </fieldset>
      )}
    </section>
  );
}

/**
 * Right after push is turned on (#1315): one offer, "Pause notifications at night? 23:00 to 08:00" [Turn on]
 * [Not now], never asked again (in this browser; and never once quiet hours are on). Returns what to call then.
 */
export function useQuietHoursOffer(): () => Promise<void> {
  const queryClient = useQueryClient();
  const save = useSaveQuietHours();
  return async () => {
    if (offered()) return;
    // read only now, so the pages that show push offers don't load the settings for nothing
    const settings = await queryClient.fetchQuery(pushSettingsQuery).catch(() => null);
    if (!settings || settings.quietHours.enabled) return;
    markOffered();
    toast("Pause notifications at night? 23:00 to 08:00", {
      duration: 20_000,
      action: {
        label: "Turn on",
        onClick: thenFocusBack(() => save.mutate({ enabled: true, from: "23:00", to: "08:00" }, {
          // the way to change them only when not already there (notifications-cold.md, "Quiet hours copy")
          onSuccess: () => toast(window.location.pathname.startsWith("/settings/notifications")
            ? "Quiet hours are on, 23:00 to 08:00." : "Quiet hours are on, 23:00 to 08:00. Change them in Settings › Notifications."),
          onError: () => toast.error(SAVE_FAILED),
        })),
      },
      cancel: { label: "Not now", onClick: thenFocusBack() },                // KJ-2: back to where focus was before F6
    });
  };
}

function offered() {
  try { return localStorage.getItem(OFFERED) === "1"; } catch { return false; }
}
function markOffered() {
  try { localStorage.setItem(OFFERED, "1"); } catch { /* storage off: it may be offered again */ }
}
