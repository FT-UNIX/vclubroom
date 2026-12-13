import { api } from "@/shared/api/client";

/**
 * Logging out ends this browser's push (#541, from the audit): its subscription belongs to the session, so a shared
 * cluster iMac never shows the previous person's notifications. The server forgets the device, the browser drops the
 * subscription, and the notifications still on screen and the app badge go (F345-1). At most 2 s, and never an error:
 * logging out must not wait on it or fail because of it. A session that expires, or is ended from another device
 * (Your sessions), doesn't get here, and the server doesn't yet drop that session's devices either. #1423 makes them
 * age out instead: PushBridge re-sends the subscription on each page load (resendPushDevice), and the server forgets a
 * web device that hasn't been seen for a while.
 */
export async function forgetPushDevice(): Promise<void> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  const work = (async () => {
    const registration = await navigator.serviceWorker.getRegistration("/");
    // F345-1: the next person at this screen sees none of these notifications, nor the unread count on the app's icon
    registration?.active?.postMessage({ type: "clubroom:clear-all" });
    await navigator.clearAppBadge?.().catch(() => undefined);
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
