import { useEffect } from "react";
import { useNavigate, useSearchParams } from "@/shared/navigation";
import { useMarkRead, useUnreadCount } from "./api";
import { noteFirstVisit } from "./pushOffers";
import { pushSupported, resendPushDevice, serviceWorker } from "./push";

type FromWorker = { type?: string; to?: string; notificationId?: string };

/** A path on this site, or nothing: "//elsewhere" and tab or line-break tricks resolve to another origin (#1150). */
function ownPath(to: string | undefined): string | undefined {
  if (!to?.startsWith("/")) return undefined;
  try {
    const url = new URL(to, window.location.origin);
    return url.origin === window.location.origin ? url.pathname + url.search + url.hash : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The page's half of push (E46, #541), mounted for someone logged in:
 * - keeps the service worker registered once notifications are allowed, so a new sw.js takes over;
 * - a tap on a push while Clubroom is open: the worker asks this page to go to the link, and it marks it read;
 * - a tap that opened a new window: the link carries ?pushRead=<id>, marked read here and then removed;
 * - the app icon's badge follows the unread count (PU-5), where the browser has one;
 * - once per load, the subscription goes to the server again, so the device stays seen (#1423).
 */
export function PushBridge() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const markRead = useMarkRead();
  const { data: unread } = useUnreadCount();
  const { mutate } = markRead;

  useEffect(noteFirstVisit, []);                             // PU-1: no offers in this device's first session

  useEffect(() => {
    if (!pushSupported() || Notification.permission !== "granted") return;
    void serviceWorker().catch(() => {});                     // no worker: push just doesn't arrive, nothing to say here
    void resendPushDevice();                                  // #1423: once per load, keeps this device seen
    const heard = (event: MessageEvent<FromWorker>) => {
      const to = ownPath(event.data?.to);
      if (event.data?.type !== "clubroom:navigate" || !to) return;
      navigate(to);
      if (event.data.notificationId) mutate(event.data.notificationId);
    };
    navigator.serviceWorker.addEventListener("message", heard);
    return () => navigator.serviceWorker.removeEventListener("message", heard);
  }, [navigate, mutate]);

  const opened = params.get("pushRead");
  useEffect(() => {
    if (!opened) return;
    mutate(opened);
    setParams((now) => { const next = new URLSearchParams(now); next.delete("pushRead"); return next; }, { replace: true });
  }, [opened, mutate, setParams]);

  useEffect(() => {
    if (unread === undefined || !("setAppBadge" in navigator)) return;
    const badge = unread > 0 ? navigator.setAppBadge(unread) : navigator.clearAppBadge();
    void badge.catch(() => {});                               // not installed, or no badge on this system
  }, [unread]);

  return null;
}
