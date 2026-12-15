/**
 * PE-2 (#463): the notifications on this device's screen and the app badge go, as on logout (F345-1) but without
 * ending push. After Mark all as read. Never an error.
 */
export function clearAllPushes(): void {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  void navigator.serviceWorker.getRegistration("/")
    .then((registration) => registration?.active?.postMessage({ type: "clubroom:clear-all" }))
    .catch(() => undefined);
}
