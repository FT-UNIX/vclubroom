import { useEffect } from "react";
import { useNavigate, useSearchParams } from "@/shared/navigation";
import { useMarkRead, useUnreadCount } from "./api";
import { pushSupported, serviceWorker } from "./push";

type FromWorker = { type?: string; to?: string; notificationId?: string };

/**
 * The page's half of push (E46, #541), mounted for someone logged in:
 * - keeps the service worker registered once notifications are allowed, so a new sw.js takes over;
 * - a tap on a push while Clubroom is open: the worker asks this page to go to the link, and it marks it read;
 * - a tap that opened a new window: the link carries ?pushRead=<id>, marked read here and then removed;
 * - the app icon's badge follows the unread count (PU-5), where the browser has one.
 */
export function PushBridge() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const markRead = useMarkRead();
  const { data: unread } = useUnreadCount();
  const { mutate } = markRead;

  useEffect(() => {
    if (!pushSupported() || Notification.permission !== "granted") return;
    void serviceWorker().catch(() => {});                     // no worker: push just doesn't arrive, nothing to say here
    const heard = (event: MessageEvent<FromWorker>) => {
      if (event.data?.type !== "clubroom:navigate" || !event.data.to?.startsWith("/")) return;
      navigate(event.data.to);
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
