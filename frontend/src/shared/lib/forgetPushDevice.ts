import { api } from "@/shared/api/client";

/**
 * Logging out ends this browser's push (#541, from the audit): its subscription belongs to the session, so a shared
 * cluster iMac never shows the previous person's notifications. The server forgets the device and the browser drops the
 * subscription. At most 2 s, and never an error: logging out must not wait on it or fail because of it. (The server also
 * drops a session's devices when it expires or on "Log out other devices".)
 */
export async function forgetPushDevice(): Promise<void> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  const work = (async () => {
    const registration = await navigator.serviceWorker.getRegistration("/");
    const subscription = await registration?.pushManager?.getSubscription();
    if (!subscription) return;
    try {
      const { data: devices } = await api.GET("/api/me/push-subscriptions");
      const mine = devices?.find((device) => device.thisDevice);
      if (mine) await api.DELETE("/api/me/push-subscriptions/{subscriptionId}", { params: { path: { subscriptionId: mine.id } } });
    } finally {
      await subscription.unsubscribe();                     // the browser drops it even if the server didn't answer
    }
  })().catch(() => undefined);
  await Promise.race([work, new Promise((resolve) => setTimeout(resolve, 2000))]);
}
