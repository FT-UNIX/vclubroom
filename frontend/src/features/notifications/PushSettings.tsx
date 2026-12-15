import { BellIcon, BellOffIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Link } from "@/shared/navigation";
import { formatDate, formatRelative } from "@/shared/lib/dates";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/shared/ui/dialog";
import { Skeleton } from "@/shared/ui/skeleton";
import { Switch } from "@/shared/ui/switch";
import { toastError } from "@/shared/ui/toastError";
import { useUndoable } from "@/shared/ui/useUndoable";
import { ApiError } from "@/shared/api/errors";
import {
  deviceName, type PushDevice, type TurnOnOutcome, useOnline, usePushDevices, usePushSettings, usePushState, useRemoveDevice,
  useSavePushSettings, useSendTest, useTurnOffPush, useTurnOnPush,
} from "./push";
import { useQuietHoursOffer } from "./QuietHours";

const BLOCKED = "Notifications are blocked in this browser.";

/**
 * After Turn on (PU-1): the browser's answer, said. Shared by Settings and the offer cards. When the browser blocks it,
 * "How to allow" opens the steps for this browser (F345-4), never a reload into Settings.
 */
export function sayOutcome(outcome: TurnOnOutcome, howToAllow: () => void, offerQuietHours?: () => unknown) {
  if (outcome === "on") {
    toast.success("Push is on for this device.");
    void offerQuietHours?.();                               // QH-1 (#1315): the one-time quiet hours offer
  }
  else if (outcome === "denied") toast(BLOCKED, { action: { label: "How to allow", onClick: howToAllow } });
}

/** F345-8: a failed test, in words (failure-copy.md FC2-1 and FX-1, until #1222's failureText). */
export function testFailure(error: unknown): string {
  if (error instanceof TypeError || (typeof navigator !== "undefined" && navigator.onLine === false)) return "You're offline. Try again when you're back.";
  if (error instanceof ApiError) {
    if (error.code === "TOO_MANY_PUSH_TESTS") return testLimit(error);   // TP-1 (#1315)
    if (error.code === "PUSH_UNAVAILABLE") return "Phone notifications aren't available on Clubroom yet.";
    if (error.code === "PUSH_ENDPOINT_NOT_ALLOWED") return "This browser can't get Clubroom notifications. Try Chrome, Firefox, Edge or Safari.";
    if (error.status === 429) return "That's a lot at once. Try again in a minute.";
    if (error.status >= 500) return "Something went wrong on our side. Try again.";
  }
  return "Couldn't send a test. Try again.";
}

/** TP-1: the test limit, with when the next one can go (Lisbon time, PT-15); "in an hour" when that's unknown (TP-3). */
function testLimit(error: ApiError): string {
  const problem = error.problem as { retryAt?: string; retryAfter?: number } | null;
  const at = problem?.retryAt ? new Date(problem.retryAt) : problem?.retryAfter ? new Date(Date.now() + problem.retryAfter * 1000) : null;
  const time = at && !Number.isNaN(at.getTime())
    ? at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Europe/Lisbon" }) : null;
  return time ? `You can send 3 tests an hour. Try again at ${time}.` : "You can send 3 tests an hour. Try again in an hour.";
}

/**
 * Settings › Notifications, top (PU-4): push on this device, with Turn on or off, Send a test, and help when the
 * browser blocks it or it needs the Home Screen app.
 */
export function ThisDeviceCard() {
  const { data: state, isPending } = usePushState();
  const { data: devices } = usePushDevices(state === "on");
  const turnOn = useTurnOnPush();
  const turnOff = useTurnOffPush();
  const test = useSendTest();
  const online = useOnline();
  const [help, setHelp] = useState<"blocked" | "install" | "test" | null>(null);
  const offerQuietHours = useQuietHoursOffer();
  // TP-1 (#1315): after a test, "Sent…" for 10 s, then "Didn't get it?"
  const [sent, setSent] = useState<"sent" | "ask" | null>(null);
  useEffect(() => {
    if (sent !== "sent") return;
    const timer = setTimeout(() => setSent("ask"), 10_000);
    return () => clearTimeout(timer);
  }, [sent]);
  const mine = devices?.find((d) => d.thisDevice);

  if (isPending) return <Skeleton className="h-20" />;
  const offline = !online && <p id="push-offline" className="text-sm text-muted-foreground">You're offline.</p>;
  // F345-10: offline, the buttons stay focusable (aria-disabled) and point at the line that says why
  const whileOffline = online ? {} : { disabled: true, focusableWhenDisabled: true, "aria-describedby": "push-offline" };

  // FC2-5: the buttons stay focusable while they work (busy), and a press then does nothing
  const [turningOn, turningOff, testing] = [turnOn.isPending, turnOff.isPending, test.isPending];
  const on = () => turnOn.mutate(undefined, {
    onSuccess: (outcome) => sayOutcome(outcome, () => setHelp("blocked"), offerQuietHours),
    onError: (error) => toastError(error, "turn on push", { retry: on }),   // F345-11
  });

  return (
    <section aria-labelledby="this-device" className="space-y-3 rounded-xl border bg-card p-4">
      <h3 id="this-device" className="font-bold">This device</h3>
      {state === "on" && (
        <div className="flex flex-wrap items-center gap-2">
          <p className="mr-auto flex items-center gap-2 text-sm"><BellIcon aria-hidden="true" className="size-4" /> Push on this device: On</p>
          {mine && (
            <Button variant="ghost" size="sm" {...whileOffline} busy={testing}
                    onClick={() => test.mutate(mine.id, { onSuccess: () => setSent("sent"), onError: (e) => toast.error(testFailure(e)) })}>
              Send a test
            </Button>
          )}
          {sent === "sent" && <p role="status" className="basis-full text-sm text-muted-foreground">Sent. It should arrive in a few seconds.</p>}
          {sent === "ask" && (
            <Button variant="link" size="sm" className="h-auto basis-full justify-start p-0" onClick={() => setHelp("test")}>Didn't get it?</Button>
          )}
          <Button variant="outline" size="sm" {...whileOffline} busy={turningOff}
                  onClick={() => turnOff.mutate(mine?.id, { onSuccess: () => toast("Push is off for this device."), onError: (error) => toastError(error, "turn off push") })}>
            Turn off
          </Button>
        </div>
      )}
      {state === "off" && (
        <div className="flex flex-wrap items-center gap-2">
          <p className="mr-auto flex items-center gap-2 text-sm"><BellOffIcon aria-hidden="true" className="size-4" /> Push on this device: Off</p>
          <Button variant="outline" size="sm" {...whileOffline} busy={turningOn} onClick={on}>Turn on</Button>
        </div>
      )}
      {state === "blocked" && (
        <div className="flex flex-wrap items-center gap-2">
          <p className="mr-auto text-sm">{BLOCKED}</p>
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
      <TestHelp open={help === "test"} onClose={() => setHelp(null)} />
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
          Off: notifications say “Sent you a message” instead of the message. Help & feedback replies never show their text.
        </span>
      </span>
      <Switch aria-describedby="message-text-help" checked={data?.showMessageText ?? true}
              // F345-9: the switch itself shows it's saved; only a failure is said (and the switch goes back)
              onCheckedChange={(on) => save.mutate(on, { onError: (error) => toastError(error, "save that") })} />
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
                      onClick={() => undo.run(device.id, { message: "Device removed.", action: "remove the device", commit: () => remove.mutateAsync(device) })}>
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** TP-1 (PU-6's checks for this device): why a test that was sent didn't show. */
function TestHelp({ open, onClose }: { open: boolean; onClose: () => void }) {
  const iPhone = typeof navigator !== "undefined" && /iPhone|iPad/.test(navigator.userAgent);
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Didn't get the test?</DialogTitle>
          <DialogDescription>Check these on this device.</DialogDescription>
        </DialogHeader>
        <ul className="list-disc space-y-1 pl-5 text-sm">
          <li>Notifications are allowed for Clubroom in the browser's or the phone's settings.</li>
          <li>The phone's Focus or Do Not Disturb is off: they hide notifications without saying so.</li>
          {iPhone && <li>Clubroom is opened from its Home Screen icon.</li>}
        </ul>
        <DialogFooter><Button onClick={onClose}>Done</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** PU-6: how to allow notifications again, for this browser only. */
export function BlockedHelp({ open, onClose }: { open: boolean; onClose: () => void }) {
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
          style={{ mask: `url(/push/${name}.svg) center / contain no-repeat`, WebkitMask: `url(/push/${name}.svg) center / contain no-repeat` }} />   // rtl-ok: a CSS url()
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
