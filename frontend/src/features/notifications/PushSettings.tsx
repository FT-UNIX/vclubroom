import { BellIcon, BellOffIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Link, useSearchParams } from "@/shared/navigation";
import { formatDate, formatRelative } from "@/shared/lib/dates";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/shared/ui/dialog";
import { Skeleton } from "@/shared/ui/skeleton";
import { Switch } from "@/shared/ui/switch";
import { useUndoable } from "@/shared/ui/useUndoable";
import {
  deviceName, type PushDevice, type TurnOnOutcome, useOnline, usePushDevices, usePushSettings, usePushState, useRemoveDevice,
  useSavePushSettings, useSendTest, useTurnOffPush, useTurnOnPush,
} from "./push";
import { useQuietHoursOffer } from "./QuietHours";

const BLOCKED = "Notifications are blocked in this browser. Allow them in the browser's site settings.";

/** After Turn on (PU-1): the browser's answer, said. Shared by Settings and the offer cards. */
export function sayOutcome(outcome: TurnOnOutcome, offerQuietHours?: () => unknown) {
  if (outcome === "on") {
    toast.success("Push is on for this device.");
    void offerQuietHours?.();                               // #1315: the one-time quiet hours offer
  }
  // F1315-4: the action opens the steps for this browser (Settings › Notifications' How to allow…)
  else if (outcome === "denied") toast(BLOCKED, { action: { label: "How to allow…", onClick: () => window.location.assign(`${PUSH_SETTINGS}?help=blocked`) } });
}

/**
 * Settings › Notifications, top (PU-4): push on this device, with Turn on or off, Send a test, and help when the
 * browser blocks it or it needs the Home Screen app.
 */
export function ThisDeviceCard() {
  const { data: state, isPending } = usePushState();
  const { data: devices } = usePushDevices(state === "on");
  const turnOn = useTurnOnPush();
  const offerQuietHours = useQuietHoursOffer();
  const turnOff = useTurnOffPush();
  const test = useSendTest();
  const online = useOnline();
  const [params] = useSearchParams();
  const [help, setHelp] = useState<"blocked" | "install" | null>(params.get("help") === "blocked" ? "blocked" : null);
  const mine = devices?.find((d) => d.thisDevice);

  if (isPending) return <Skeleton className="h-20" />;
  const offline = !online && <p className="text-sm text-muted-foreground">You're offline.</p>;

  const on = () => turnOn.mutate(undefined, {
    onSuccess: (outcome) => sayOutcome(outcome, offerQuietHours),
    onError: () => toast.error("Couldn't turn on push. Try again.", { action: { label: "Try again", onClick: on } }),
  });

  return (
    <section aria-labelledby="this-device" className="space-y-3 rounded-xl border bg-card p-4">
      <h3 id="this-device" className="font-bold">This device</h3>
      {state === "on" && (
        <div className="flex flex-wrap items-center gap-2">
          <p className="mr-auto flex items-center gap-2 text-sm"><BellIcon aria-hidden="true" className="size-4" /> Push on this device: On</p>
          {mine && (
            <Button variant="ghost" size="sm" disabled={!online || test.isPending}
                    onClick={() => test.mutate(mine.id, { onError: () => toast.error("Couldn't send a test. Try again.") })}>
              Send a test
            </Button>
          )}
          <Button variant="outline" size="sm" disabled={!online || turnOff.isPending}
                  onClick={() => turnOff.mutate(mine?.id, { onSuccess: () => toast("Push is off for this device."), onError: () => toast.error("Couldn't turn off push. Try again.") })}>
            Turn off
          </Button>
        </div>
      )}
      {state === "off" && (
        <div className="flex flex-wrap items-center gap-2">
          <p className="mr-auto flex items-center gap-2 text-sm"><BellOffIcon aria-hidden="true" className="size-4" /> Push on this device: Off</p>
          <Button variant="outline" size="sm" disabled={!online || turnOn.isPending} onClick={on}>Turn on</Button>
        </div>
      )}
      {state === "blocked" && (
        <div className="flex flex-wrap items-center gap-2">
          <p className="mr-auto text-sm">Blocked by your browser. {BLOCKED}</p>
          <Button variant="outline" size="sm" onClick={() => setHelp("blocked")}>How to allow…</Button>
        </div>
      )}
      {state === "install" && (
        <div className="flex flex-wrap items-center gap-2">
          <p className="mr-auto text-sm">Add Clubroom to your Home Screen to get push.</p>
          <Button variant="outline" size="sm" onClick={() => setHelp("install")}>Show me how…</Button>
        </div>
      )}
      {state === "unsupported" && <p className="text-sm">This browser can't send notifications.</p>}
      {offline}
      <BlockedHelp open={help === "blocked"} onClose={() => setHelp(null)} />
      <InstallGuide open={help === "install"} onClose={() => setHelp(null)} />
    </section>
  );
}

/** U-39: one switch for every device. Support replies never carry their text either way (#1148). */
export function MessageTextSwitch() {
  const { data } = usePushSettings();
  const save = useSavePushSettings();
  return (
    <label className="flex items-start justify-between gap-4 rounded-xl border bg-card p-4">
      <span className="grid gap-0.5">
        <span className="font-semibold">Show message text in push</span>
        <span id="message-text-help" className="text-sm text-muted-foreground">
          Off: notifications say “Sent you a message” instead of the message. Support replies never show their text.
        </span>
      </span>
      <Switch aria-describedby="message-text-help" checked={data?.showMessageText ?? true}
              onCheckedChange={(on) => save.mutate(on, { onSuccess: () => toast("Saved."), onError: () => toast.error("Couldn't save. Try again.") })} />
    </label>
  );
}

/** "Devices that get push" (PU-4): each with when it was added and last used, and Remove with Undo. */
export function PushDevices() {
  const { data: devices, isPending } = usePushDevices();
  const remove = useRemoveDevice();
  const undo = useUndoable();
  if (isPending) return <Skeleton className="h-16" />;
  const shown = (devices ?? []).filter((d) => !undo.isHidden(d.id));
  return (
    <section aria-labelledby="push-devices" className="space-y-2">
      <h3 id="push-devices" className="font-bold">Devices that get push</h3>
      {shown.length === 0 ? <p className="text-sm text-muted-foreground">No devices yet.</p> : (
        <ul className="divide-y rounded-xl border bg-card">
          {shown.map((device: PushDevice) => (
            <li key={device.id} className="flex flex-wrap items-center gap-2 px-4 py-3">
              <span className="mr-auto grid">
                <span className="flex items-center gap-2 font-medium">{deviceName(device)}{device.thisDevice && <Badge variant="secondary">This device</Badge>}</span>
                <span className="text-xs text-muted-foreground" suppressHydrationWarning>
                  Added {formatDate(device.createdAt)}{device.lastUsedAt && ` · last used ${formatRelative(device.lastUsedAt)}`}
                </span>
              </span>
              <Button variant="ghost" size="sm" aria-label={`Remove ${deviceName(device)}`}
                      onClick={() => undo.run(device.id, { message: "Device removed.", commit: () => remove.mutateAsync(device) })}>
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** PU-6: how to allow notifications again, for this browser only. */
function BlockedHelp({ open, onClose }: { open: boolean; onClose: () => void }) {
  const agent = typeof navigator === "undefined" ? "" : navigator.userAgent;
  const steps = /iPhone|iPad/.test(agent)
    ? "Open the Settings app, then Notifications, Clubroom, and turn on Allow Notifications."
    : /Firefox\//.test(agent)
      ? "Select the site controls icon (a lock) at the start of the address bar, clear “Blocked” under Permissions, then reload and tap Turn on."
      : /Android/.test(agent)
        ? "Tap the site controls icon at the start of the address bar, then Permissions, and set Notifications to Allow."
        : /Safari\//.test(agent) && !/Chrome\//.test(agent)
          ? `Open Safari › Settings › Websites › Notifications, and set ${window.location.host} to Allow.`
          : "Select the site controls icon (a lock or sliders) at the start of the address bar, then Site settings, set Notifications to Allow, and reload.";
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Allow notifications again</DialogTitle>
          <DialogDescription>{steps}</DialogDescription>
        </DialogHeader>
        <DialogFooter><Button onClick={onClose}>Done</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A PU-2 drawing: line art in the text colour (a mask, so it follows the theme), described by its step's text. */
function Drawing({ name }: { name: string }) {
  return (
    <span aria-hidden="true" className="block h-[120px] w-[240px] max-w-full bg-current"
          style={{ mask: `url(/push/${name}.svg) center / contain no-repeat`, WebkitMask: `url(/push/${name}.svg) center / contain no-repeat` }} />
  );
}

/** PU-2: iPhone and iPad send notifications only to Home Screen apps. */
export function InstallGuide({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ipad = typeof navigator !== "undefined" && (/iPad/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent className="max-h-[90svh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Add Clubroom to your Home Screen</DialogTitle>
          <DialogDescription>iPhone and iPad only send notifications to apps on the Home Screen. It takes three taps.</DialogDescription>
        </DialogHeader>
        <ol className="list-decimal space-y-3 pl-5 text-sm">
          <li>Tap Share. <span className="text-muted-foreground">In Chrome, Share is in the address bar.</span><Drawing name={ipad ? "share-ipad" : "share-iphone"} /></li>
          <li>Scroll down and tap Add to Home Screen.<Drawing name="add-to-home" /></li>
          <li>Tap Add, then open Clubroom from your Home Screen.<Drawing name="home-screen" /></li>
          <li>Turn on notifications there. <span className="block text-xs text-muted-foreground">You'll find this card again, or go to Settings › Notifications.</span></li>
        </ol>
        <DialogFooter className="flex-col items-stretch gap-2">
          <Button onClick={onClose}>Done</Button>
          <p className="text-center text-xs text-muted-foreground">Older than iOS 16.4? Notifications aren't available; you'll still get email.</p>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Settings › Notifications' "Clubroom" link from a blocked toast lands here; kept in one place for the offer cards. */
export const PUSH_SETTINGS = "/settings/notifications";
export { Link as SettingsLink };
