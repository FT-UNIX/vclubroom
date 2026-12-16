import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { api } from "@/shared/api/client";
import type { components } from "@/shared/api/schema";
import { PUSH_OWNER, PUSH_PAUSED } from "@/shared/lib/forgetPushDevice";
import { signedInAs } from "@/shared/lib/signedInAs";

export type PushDevice = components["schemas"]["PushDevice"];

/**
 * E46 (#541, specs/push.md PU-1, PU-2, PU-4): push on this device.
 * - "unsupported": no Push API (an old browser, or iOS before 16.4).
 * - "install": iPhone or iPad in the browser: push works only from the Home Screen app (PU-2).
 * - "blocked": the person (or the browser) denied notifications.
 * - "off" or "on": whether this browser has a subscription.
 */
export type PushState = "unsupported" | "install" | "blocked" | "off" | "on";

const isIos = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const standalone = () => (navigator as Navigator & { standalone?: boolean }).standalone === true
  || window.matchMedia?.("(display-mode: standalone)").matches === true;

export function pushSupported(): boolean {
  return typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

let registering: Promise<ServiceWorkerRegistration> | null = null;
/** The service worker, registered once per page (sw.js, push only). */
export function serviceWorker(): Promise<ServiceWorkerRegistration> {
  registering ??= navigator.serviceWorker.register("/sw.js", { scope: "/" });
  return registering;
}

let resent = false;
/**
 * #1423: once per page load, while notifications are allowed and this browser still has its subscription, tell the
 * server again (POST /api/me/push-subscriptions upserts it): its seen_at stays fresh, so a device nobody opens any more
 * ages out on the server, and after logging in again the device is back without asking. No test push, no words, and
 * never an error: the next load tries again.
 */
export async function resendPushDevice(): Promise<void> {
  if (resent || !pushSupported() || Notification.permission !== "granted") return;
  resent = true;
  try {
    const registration = await serviceWorker();
    let made = await registration.pushManager.getSubscription();
    // #1436 review: a subscription still here from someone else's session (its unsubscribe failed) is theirs: drop it,
    // never hand it to the person logged in now
    const owner = localStorage.getItem(PUSH_OWNER);
    const me = signedInAs();
    if (made && owner && me && owner !== me) {
      await made.unsubscribe().catch(() => false);
      localStorage.removeItem(PUSH_OWNER);
      return;
    }
    if (!made) made = await resumePaused(registration);
    if (!made) return;                                       // off on this device: This device shows Off + Turn on
    if (me) localStorage.setItem(PUSH_OWNER, me);
    const json = made.toJSON();
    await api.POST("/api/me/push-subscriptions", {
      body: { endpoint: made.endpoint, keys: { p256dh: json.keys?.p256dh ?? "", auth: json.keys?.auth ?? "" } },
    });
  } catch {
    // no worker, offline, or logged out meanwhile
  }
}
/**
 * #1436: push paused when this person's session ended here comes back on at their next login, without asking (the
 * browser still allows it). Someone else logging in here doesn't get it: the mark goes.
 */
async function resumePaused(registration: ServiceWorkerRegistration): Promise<PushSubscription | null> {
  const paused = localStorage.getItem(PUSH_PAUSED);
  const me = signedInAs();
  if (!paused || !me) return null;
  localStorage.removeItem(PUSH_PAUSED);
  if (paused !== me) return null;
  const { data: key } = await api.GET("/api/public/push/key");
  if (!key?.publicKey) return null;
  return registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key.publicKey) });
}

/** For tests: a new page load. */
export const resetResendForTests = () => { resent = false; };

async function subscription(): Promise<PushSubscription | null> {
  if (!pushSupported()) return null;
  const registration = await navigator.serviceWorker.getRegistration("/");
  return (await registration?.pushManager.getSubscription()) ?? null;
}

/** This device's state; asks the browser, so it's a query that settles once. */
export function usePushState() {
  return useQuery({
    queryKey: ["push", "state"],
    queryFn: async (): Promise<PushState> => {
      if (isIos() && !standalone()) return "install";            // Safari or Chrome on iOS: the Home Screen app only
      if (!pushSupported()) return "unsupported";
      if (Notification.permission === "denied") return "blocked";
      return (await subscription()) ? "on" : "off";
    },
    staleTime: Infinity,
  });
}

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const padded = (base64url + "=".repeat((4 - (base64url.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

/** The outcome of Turn on: on, or why not. "dismissed": the prompt closed without a choice (counts as Not now, PU-1). */
export type TurnOnOutcome = "on" | "denied" | "dismissed";

/**
 * Turn on (PU-1): only ever from a tap on our own button. Asks the browser, subscribes, tells the server, and sends
 * the test notification ("Notifications are on").
 */
export function useTurnOnPush() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (): Promise<TurnOnOutcome> => {
      const permission = await Notification.requestPermission();
      if (permission === "denied") return "denied";
      if (permission !== "granted") return "dismissed";
      const { data: key } = await api.GET("/api/public/push/key");
      if (!key?.publicKey) throw new Error("Couldn't turn on push. Try again.");
      const registration = await serviceWorker();
      await navigator.serviceWorker.ready;
      const made = (await registration.pushManager.getSubscription())
        ?? await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key.publicKey) });
      const me = signedInAs();
      if (me) localStorage.setItem(PUSH_OWNER, me);              // #1436: whose this subscription is
      const json = made.toJSON();
      const { data: device } = await api.POST("/api/me/push-subscriptions", {
        body: { endpoint: made.endpoint, keys: { p256dh: json.keys?.p256dh ?? "", auth: json.keys?.auth ?? "" } },
      });
      if (device?.id) await api.POST("/api/me/push-subscriptions/{subscriptionId}/test", { params: { path: { subscriptionId: device.id } } });
      return "on";
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["push"] });
    },
  });
}

/** Turn off on this device only: the browser forgets the subscription, and the server the device. */
export function useTurnOffPush() {
  const queryClient = useQueryClient();
  return useMutation({
    // F345-6: the server forgets this device first (looked up when the list hasn't loaded), then the browser drops the
    // subscription; if the server can't be reached, push stays on, and says so, rather than a device it still sends to
    mutationFn: async (deviceId: string | undefined) => {
      const id = deviceId ?? (await api.GET("/api/me/push-subscriptions")).data?.find((device) => device.thisDevice)?.id;
      if (id) await api.DELETE("/api/me/push-subscriptions/{subscriptionId}", { params: { path: { subscriptionId: id } } });
      await (await subscription())?.unsubscribe();
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["push"] }),
  });
}

/** My devices that get push (PU-4), this browser's marked. */
export function usePushDevices(enabled = true) {
  return useQuery({
    queryKey: ["push", "devices"],
    queryFn: async () => (await api.GET("/api/me/push-subscriptions")).data ?? [],
    enabled,
  });
}

export function useRemoveDevice() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (device: PushDevice) => {
      if (device.thisDevice) await (await subscription())?.unsubscribe();
      await api.DELETE("/api/me/push-subscriptions/{subscriptionId}", { params: { path: { subscriptionId: device.id } } });
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["push"] }),
  });
}

/** "Send a test" (3 an hour per device, the server says so with TOO_MANY_PUSH_TESTS). */
export function useSendTest() {
  return useMutation({
    mutationFn: async (deviceId: string) => {
      await api.POST("/api/me/push-subscriptions/{subscriptionId}/test", { params: { path: { subscriptionId: deviceId } } });
    },
  });
}

export type QuietHours = components["schemas"]["QuietHours"];
/** QH-1 (#1315, U-127 A): off by default; 23:00 to 08:00 until changed, Lisbon time in 1.5.0 (#1325 brings the device's). */
export const DEFAULT_QUIET_HOURS: QuietHours = { enabled: false, from: "23:00", to: "08:00", timeZone: "Europe/Lisbon" };
/** quietHours: absent until the server keeps them (#1315's backend), so nothing offers a setting that wouldn't hold. */
type Settings = { showMessageText: boolean; quietHours?: QuietHours };
const SETTINGS = ["push", "settings"] as const;

/** The account's notification settings (U-39's message text, QH-1's quiet hours); the quiet hours offer reads it too. */
export const pushSettingsQuery = {
  queryKey: SETTINGS,
  queryFn: async (): Promise<Settings> => {
    const data = (await api.GET("/api/me/notification-settings")).data;
    return { showMessageText: data?.showMessageText ?? true, quietHours: data?.quietHours ? { ...DEFAULT_QUIET_HOURS, ...data.quietHours } : undefined };
  },
};

export function usePushSettings() {
  return useQuery(pushSettingsQuery);
}

/** Saves only what changed (a PUT keeps what it leaves out). F345-5: shown at once, put back if it fails, read again. */
function useSaveSettings<T>(toBody: (value: T) => Partial<Settings>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (value: T) => {
      await api.PUT("/api/me/notification-settings", { body: toBody(value) });
    },
    onMutate: async (value) => {
      await queryClient.cancelQueries({ queryKey: SETTINGS });
      const before = queryClient.getQueryData<Settings>(SETTINGS);
      queryClient.setQueryData<Settings>(SETTINGS, (old) => ({ showMessageText: true, quietHours: DEFAULT_QUIET_HOURS, ...old, ...toBody(value) }));
      return { before };
    },
    onError: (_error, _value, context) => queryClient.setQueryData(SETTINGS, context?.before),
    onSettled: () => queryClient.invalidateQueries({ queryKey: SETTINGS }),
  });
}

/** U-39: "Show message text in push", for every device. */
export const useSavePushSettings = () => useSaveSettings((showMessageText: boolean) => ({ showMessageText }));
/** QH-1: always with the time zone (Lisbon in 1.5.0). */
export const useSaveQuietHours = () => useSaveSettings((quietHours: QuietHours) => ({ quietHours: { ...quietHours, timeZone: "Europe/Lisbon" } }));

/** "Chrome on Android", "Safari on iPhone (Home Screen)", "Firefox on Linux": a device's name from its user agent. */
export function deviceName(device: Pick<PushDevice, "userAgent" | "platform">): string {
  const agent = device.userAgent ?? "";
  if (device.platform !== "web" && !agent) return device.platform === "apns" ? "iPhone app" : "Android app";
  const browser = /Edg\//.test(agent) ? "Edge" : /Firefox\//.test(agent) ? "Firefox" : /OPR\//.test(agent) ? "Opera"
    : /Chrome\//.test(agent) || /CriOS\//.test(agent) ? "Chrome" : /Safari\//.test(agent) ? "Safari" : "A browser";
  const system = /iPhone/.test(agent) ? "iPhone" : /iPad/.test(agent) ? "iPad" : /Android/.test(agent) ? "Android"
    : /Mac OS X|Macintosh/.test(agent) ? "Mac" : /Windows/.test(agent) ? "Windows" : /CrOS/.test(agent) ? "ChromeOS"
    : /Linux/.test(agent) ? "Linux" : "";
  return system ? `${browser} on ${system}` : browser;
}

/** Whether the device is online (PT-9: actions that need the network say so instead). */
export function useOnline(): boolean {
  return useSyncExternalStore(
    (changed) => { window.addEventListener("online", changed); window.addEventListener("offline", changed);
      return () => { window.removeEventListener("online", changed); window.removeEventListener("offline", changed); }; },
    () => navigator.onLine,
    () => true,
  );
}
