import { lazy, Suspense, useSyncExternalStore } from "react";
import { logoutFailed, subscribeLogoutFailed } from "./logoutFailed";

// The size budget: the banner (Try again, logging out again) loads only when a logout has failed
const View = lazy(() => import("./LogoutFailedBanner").then((m) => ({ default: m.LogoutFailedBannerView })));

/**
 * SD-3 (#1188): a failed logout must not pass unnoticed on a borrowed device, so it's a banner that stays, with Try
 * again, not a toast that fades. Mounted by the shell, above the page.
 */
export function LogoutFailedBanner() {
  const shown = useSyncExternalStore(subscribeLogoutFailed, logoutFailed, () => false);
  return shown ? <Suspense fallback={null}><View /></Suspense> : null;
}
