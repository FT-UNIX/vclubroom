import { useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { toast } from "sonner";
import { ApiError } from "@/shared/api/errors";
import { Input } from "@/shared/ui/input";
import { Switch } from "@/shared/ui/switch";
import { DEFAULT_QUIET_HOURS, pushSettingsQuery, type QuietHours, useOnline, usePushDevices, usePushSettings, useSaveQuietHours } from "./push";

const OFFERED = "clubroom.quietHoursOffered";
const SAVE_FAILED = "Couldn't save quiet hours. Try again.";
const INVALID = "Pick a start and an end, like 23:00 and 08:00. They can't be the same time.";
const WHOLE_TIME = /^\d{2}:\d{2}$/;

/** Whether this device keeps another clock than Lisbon's (QH-1: then "(Lisbon time)" follows the fields). */
function deviceNotInLisbon(): boolean {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone !== "Europe/Lisbon"; } catch { return false; }
}

/**
 * Settings › Notifications › Quiet hours (QH-1, #1315, U-127 A): off by default, 23:00 to 08:00, Lisbon time in 1.5.0
 * (#1325 brings the device's). Push and sounds wait until they end; emails, the bell and security notices don't.
 * Saved at once ("Saved."); a failure puts the switch back and says so. The on-call admin's extra line (U-224) waits
 * until the API says who's on call.
 */
export function QuietHoursCard() {
  const { data } = usePushSettings();
  const { data: devices } = usePushDevices();
  const save = useSaveQuietHours();
  const online = useOnline();
  const id = useId();
  const quiet = data?.quietHours ?? DEFAULT_QUIET_HOURS;
  // a half-typed time isn't saved; the field keeps it until it's a whole time
  const [typing, setTyping] = useState<Partial<Record<"from" | "to", string>>>({});
  const [invalid, setInvalid] = useState(false);
  // #1315: the card waits for the server to keep quiet hours (its answer carries them); until then, no row that can't hold
  if (!data?.quietHours) return null;

  const change = (next: QuietHours) => {
    if (next.enabled && next.from === next.to) { setInvalid(true); return; }                 // nothing saves until fixed
    setInvalid(false);
    save.mutate(next, {
      onSuccess: () => toast("Saved."),
      onError: (error) => {
        if (error instanceof ApiError && error.code === "QUIET_HOURS_INVALID") setInvalid(true);
        else toast.error(SAVE_FAILED);
      },
    });
  };
  // PT-9, PT-30: offline the controls stay focusable and say why
  const offline = online ? {} : { "aria-disabled": true as const };
  const describedBy = [!online && `${id}-offline`, invalid && `${id}-invalid`].filter(Boolean).join(" ") || undefined;

  const time = (which: "from" | "to", label: string) => (
    <Input type="time" step={900} required className="w-32" aria-label={label} aria-invalid={invalid || undefined}
           aria-describedby={describedBy} {...offline} value={typing[which] ?? quiet[which]}
           onChange={(event) => {
             if (!online) return;
             const value = event.target.value;
             setTyping((t) => ({ ...t, [which]: value }));
             if (WHOLE_TIME.test(value) && value !== quiet[which]) change({ ...quiet, [which]: value });
           }}
           onBlur={() => setTyping((t) => ({ ...t, [which]: undefined }))} />
  );

  return (
    <section aria-labelledby={`${id}-heading`} className="space-y-3 rounded-xl border bg-card p-4">
      <h3 id={`${id}-heading`} className="font-bold">Quiet hours</h3>
      <label className="flex items-start justify-between gap-4">
        <span className="grid gap-0.5">
          <span className="font-semibold">Pause push at night</span>
          <span id={`${id}-help`} className="text-sm text-muted-foreground">
            Phone notifications and sounds wait until quiet hours end. Emails still arrive, everything still shows in the
            bell, and security notices still come through.
          </span>
          {devices?.length === 0 && <span className="text-sm text-muted-foreground">Applies once a device has push on.</span>}
        </span>
        <Switch aria-describedby={[`${id}-help`, !online && `${id}-offline`].filter(Boolean).join(" ")} checked={quiet.enabled} {...offline}
                onCheckedChange={(enabled) => { if (online) change({ ...quiet, enabled }); }} />
      </label>
      {quiet.enabled && (
        <fieldset className="space-y-1">
          <legend className="sr-only">When quiet hours run</legend>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span>From</span>{time("from", "Quiet hours start")}<span>to</span>{time("to", "Quiet hours end")}
            {deviceNotInLisbon() && <span className="text-muted-foreground">(Lisbon time)</span>}
          </div>
          {invalid && <p id={`${id}-invalid`} role="alert" className="text-sm text-destructive-ink">{INVALID}</p>}
        </fieldset>
      )}
      {!online && <p id={`${id}-offline`} className="text-sm text-muted-foreground">You're offline.</p>}
    </section>
  );
}

/**
 * Right after push is turned on (QH-1): one offer, "Pause notifications at night? 23:00 to 08:00" [Turn on]
 * [Not now], once per browser, and never when quiet hours are already on. Returns what to call then.
 */
export function useQuietHoursOffer(): () => Promise<void> {
  const queryClient = useQueryClient();
  const save = useSaveQuietHours();
  return async () => {
    if (offered()) return;
    // read only now, so the pages that show push offers don't load the settings for nothing
    const settings = await queryClient.fetchQuery(pushSettingsQuery).catch(() => null);
    if (!settings?.quietHours || settings.quietHours.enabled) return;   // #1315: not before the server keeps them
    markOffered();
    toast("Pause notifications at night? 23:00 to 08:00", {
      duration: 20_000,
      action: {
        label: "Turn on",
        onClick: () => save.mutate({ ...DEFAULT_QUIET_HOURS, enabled: true }, {
          // the way to change them only when not already there
          onSuccess: () => toast(window.location.pathname.startsWith("/settings/notifications")
            ? "Quiet hours are on, 23:00 to 08:00." : "Quiet hours are on, 23:00 to 08:00. Change them in Settings › Notifications."),
          onError: () => toast.error(SAVE_FAILED),
        }),
      },
      cancel: { label: "Not now", onClick: () => {} },
    });
  };
}

function offered() {
  try { return localStorage.getItem(OFFERED) === "1"; } catch { return false; }
}
function markOffered() {
  try { localStorage.setItem(OFFERED, "1"); } catch { /* storage off: it may be offered again */ }
}
