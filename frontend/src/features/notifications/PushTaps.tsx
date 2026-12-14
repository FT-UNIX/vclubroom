import { useEffect } from "react";
import { useNavigate, useSearchParams } from "@/shared/navigation";
import { useMarkRead } from "./api";
import { noteFirstVisit } from "./pushOffers";

type FromWorker = { type?: string; to?: string; notificationId?: string };

/** A path on this site, or nothing: "//elsewhere" and tab or line-break tricks resolve to another origin (#1150). */
export function ownPath(to: string | undefined): string | undefined {
  if (!to?.startsWith("/")) return undefined;
  try {
    const url = new URL(to, window.location.origin);
    return url.origin === window.location.origin ? url.pathname + url.search + url.hash : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Push's part that can't wait (F531-1..3), mounted with the shell; the rest of push (PushBridge) follows once the page
 * has settled:
 * - a tap on a push while Clubroom is open: the worker asks this page to go to the link, and it marks it read, even on
 *   a tab still loading or just woken;
 * - a tap that opened a new window: the link carries ?pushRead=<id>, marked read and taken out of the address at once,
 *   so it isn't lost if the person moves on first (NT-10);
 * - PU-1's first visit is noted at once, so no offer shows in this device's first session.
 */
export function PushTaps() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { mutate } = useMarkRead();

  useEffect(noteFirstVisit, []);

  useEffect(() => {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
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

  return null;
}
