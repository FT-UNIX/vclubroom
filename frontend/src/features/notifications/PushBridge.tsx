import { useEffect } from "react";
import { useUnreadCount } from "./api";
import { pushSupported, resendPushDevice, serviceWorker } from "./push";

/**
 * The page's half of push that can wait (E46, #541), loaded once the page has settled (LazyPushBridge); taps, the
 * ?pushRead link and the first visit are PushTaps', mounted with the shell (F531):
 * - keeps the service worker registered once notifications are allowed, so a new sw.js takes over;
 * - the app icon's badge follows the unread count (PU-5), where the browser has one;
 * - once per load, the subscription goes to the server again, so the device stays seen (#1423).
 */
export function PushBridge() {
  const { data: unread } = useUnreadCount();

  useEffect(() => {
    if (!pushSupported() || Notification.permission !== "granted") return;
    void serviceWorker().catch(() => {});                     // no worker: push just doesn't arrive, nothing to say here
    void resendPushDevice();                                  // #1423: once per load, keeps this device seen
  }, []);

  useEffect(() => {
    if (unread === undefined || !("setAppBadge" in navigator)) return;
    const badge = unread > 0 ? navigator.setAppBadge(unread) : navigator.clearAppBadge();
    void badge.catch(() => {});                               // not installed, or no badge on this system
  }, [unread]);

  return null;
}
