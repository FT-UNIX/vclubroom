import { api } from "@/shared/api/client";

/**
 * Logging out ends this browser's push (#541, from the audit): its subscription belongs to the session, so a shared
 * cluster iMac never shows the previous person's notifications. The server forgets the device, the browser drops the
 * subscription, and the notifications still on screen and the app badge go (F345-1). At most 2 s, and never an error:
 * logging out must not wait on it or fail because of it. Sessions the server ends drop their devices there too
 * (another browser's logout, a password change or reset, a disable, an expiry noticed on the next request). One that
 * only times out in Redis doesn't yet: #1423 ages it out instead, since PushBridge re-sends the subscription on each
 * page load (resendPushDevice) and the server forgets a web device not seen for 14 days.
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

/** Who had push on this browser when their session ended (#1436): their next login here turns it back on. */
export const PUSH_PAUSED = "clubroom:push-paused";
/** Whose this browser's subscription is (#1436 review): a live one isn't handed to the next person who logs in. */
export const PUSH_OWNER = "clubroom:push-owner";

/**
 * #1436 (code review, LOW): a session the server ends keeps getting pushes on this browser until the device ages out
 * (#1423), so on a shared computer the next person would see them. When the session ends this does the browser's half
 * of forgetPushDevice, with no API call (there's no session to make one): the notifications on screen and the badge
 * go, and the subscription is dropped. Whose it was is remembered, so their next login here turns push on again
 * without asking (resendPushDevice); someone else's login doesn't.
 */
export async function pausePushHere(person: string | null | undefined): Promise<void> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  try {
    const registration = await navigator.serviceWorker.getRegistration("/");
    registration?.active?.postMessage({ type: "clubroom:clear-all" });
    await navigator.clearAppBadge?.().catch(() => undefined);
    const subscription = await registration?.pushManager?.getSubscription();
    if (!subscription) return;
    if (person) localStorage.setItem(PUSH_PAUSED, person);
    // if this fails, the owner mark stays and the next person's load drops the subscription (resendPushDevice)
    if (await subscription.unsubscribe()) localStorage.removeItem(PUSH_OWNER);
  } catch {
    // no worker or no storage: nothing more to do
  }
}

/** LC-3 (#1188): whether this browser has a push subscription now (false when it can't tell within 1 s). */
export async function hasPushHere(): Promise<boolean> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return false;
  const check = navigator.serviceWorker.getRegistration("/")
    .then(async (registration) => !!(await registration?.pushManager?.getSubscription()), () => false);
  return Promise.race([check, new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1000))]);
}
