import { lazy, Suspense, useSyncExternalStore } from "react";
import { logoutFailed, subscribeLogoutFailed } from "./logoutFailed";
import { AppBanner, BANNER_RANK } from "@/shared/ui/AppBanner";

// The size budget: the banner (Try again, logging out again) loads only when a logout has failed
const View = lazy(() => import("./LogoutFailedBanner").then((m) => ({ default: m.LogoutFailedBannerView })));

/**
 * SD-3 (#1188): a failed logout must not pass unnoticed on a borrowed device, so it's a banner that stays, with Try
 * again, not a toast that fades. Mounted by the shell, above the page.
 */
export function LogoutFailedBanner() {
  const shown = useSyncExternalStore(subscribeLogoutFailed, logoutFailed, () => false);
  // HP-1: the second of the app banners; only "You're offline" outranks it
  return shown ? <AppBanner rank={BANNER_RANK.logoutFailed}><Suspense fallback={null}><View /></Suspense></AppBanner> : null;
}
