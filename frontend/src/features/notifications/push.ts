import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { api } from "@/shared/api/client";
import type { components } from "@/shared/api/schema";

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
    mutationFn: async (deviceId: string | undefined) => {
      await (await subscription())?.unsubscribe();
      if (deviceId) await api.DELETE("/api/me/push-subscriptions/{subscriptionId}", { params: { path: { subscriptionId: deviceId } } });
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

/** U-39: "Show message text in push", for every device. */
export type QuietHours = components["schemas"]["QuietHours"];
/** U-127 A, #1315: off by default; when turned on, 23:00 to 08:00 until changed. */
export const DEFAULT_QUIET_HOURS: QuietHours = { enabled: false, from: "23:00", to: "08:00" };
type Settings = { showMessageText: boolean; quietHours: QuietHours; timeZone: string | null };
const SETTINGS = ["push", "settings"] as const;

/** The account's notification settings; also read on demand by the quiet hours offer. */
export const pushSettingsQuery = {
  queryKey: SETTINGS,
  queryFn: async (): Promise<Settings> => {
    const data = (await api.GET("/api/me/notification-settings")).data;
    return { showMessageText: data?.showMessageText ?? true, quietHours: data?.quietHours ?? DEFAULT_QUIET_HOURS, timeZone: data?.timeZone ?? null };
  },
};

export function usePushSettings() {
  return useQuery(pushSettingsQuery);
}

/** Saves only what changed (the server keeps what a PUT leaves out), showing it at once. */
function useSaveSettings<T>(toBody: (value: T) => Partial<Settings>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (value: T) => {
      await api.PUT("/api/me/notification-settings", { body: toBody(value) });
    },
    onMutate: (value) => queryClient.setQueryData<Settings>(SETTINGS, (old) => ({
      showMessageText: true, quietHours: DEFAULT_QUIET_HOURS, timeZone: null, ...old, ...toBody(value),
    })),
    onError: () => queryClient.invalidateQueries({ queryKey: SETTINGS }),
  });
}

export const useSavePushSettings = () => useSaveSettings((showMessageText: boolean) => ({ showMessageText }));
export const useSaveQuietHours = () => useSaveSettings((quietHours: QuietHours) => ({ quietHours }));
/** #1325: null is Lisbon time; a zone is the device's, stored so reminders carry "(… your time)" too. */
export const useSaveTimeZone = () => useSaveSettings((timeZone: string | null) => ({ timeZone }));

/**
 * TZ-1: "your time", the zone from Settings › Appearance and region › Time zone: null (Lisbon) until it's loaded,
 * when logged out, or when Lisbon is chosen.
 */
export function useYourTimeZone(): string | null {
  return usePushSettings().data?.timeZone ?? null;
}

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
