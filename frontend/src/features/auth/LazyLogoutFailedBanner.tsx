import { useSyncExternalStore } from "react";
import { logoutFailed, subscribeLogoutFailed } from "./logoutFailed";
import { AppBanner, BANNER_RANK } from "@/shared/ui/AppBanner";
import { onDemand, retryWhenOnline } from "@/shared/ui/onDemand";

// The size budget: the banner (Try again, logging out again) loads only when a logout has failed. A logout often fails
// offline, when its file can't come either (#1753): it then shows once the device is back online, never the app's error.
const View = onDemand(() => import("./LogoutFailedBanner").then((m) => m.LogoutFailedBannerView));

/**
 * SD-3 (#1188): a failed logout must not pass unnoticed on a borrowed device, so it's a banner that stays, with Try
 * again, not a toast that fades. Mounted by the shell, above the page.
 */
export function LogoutFailedBanner() {
  const shown = useSyncExternalStore(subscribeLogoutFailed, logoutFailed, () => false);
  // HP-1: the second of the app banners; only "You're offline" outranks it
  return shown ? <AppBanner rank={BANNER_RANK.logoutFailed}><View failed={retryWhenOnline} /></AppBanner> : null;
}
