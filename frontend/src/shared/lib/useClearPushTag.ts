import { useEffect } from "react";

/**
 * PN-1 (#1378, PU-5): on the page a push was about, that push goes from the device's notification list: on opening
 * the page, and again whenever the tab comes back into view. Tags as the server sets them: "post:{id}", "event:{id}",
 * "friend:{userId}" (one per person, NM-7; cleared together with `prefix`), "dm:{id}". Without a service worker (or push), nothing happens.
 */
export function useClearPushTag(tag: string | undefined, { prefix = false }: { prefix?: boolean } = {}) {
  useEffect(() => {
    if (!tag || typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    const clear = () => {
      if (document.visibilityState !== "visible") return;
      void navigator.serviceWorker.ready
        .then((registration) => registration.active?.postMessage({ type: "clubroom:clear", tag, ...(prefix ? { prefix: true } : {}) }))
        .catch(() => undefined);
    };
    clear();
    document.addEventListener("visibilitychange", clear);
    return () => document.removeEventListener("visibilitychange", clear);
  }, [tag, prefix]);
}

/**
 * PN-1: a push tagged by its own notice ("n:{notificationId}": a channel message, a goal reminder, a join request…)
 * goes when that notice is opened from the bell or the Notifications page.
 */
export function clearPushTag(tag: string): void {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  void navigator.serviceWorker.ready
    .then((registration) => registration.active?.postMessage({ type: "clubroom:clear", tag }))
    .catch(() => undefined);
}
