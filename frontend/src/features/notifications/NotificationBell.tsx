import { BellIcon } from "lucide-react";
import { CountBadge } from "@/shared/ui/CountBadge";
import { DeferredMenu } from "@/shared/ui/deferredMenu";
import { useNotifications, useNotificationsLive, useUnreadCount } from "./api";

const load = () => import("./NotificationBellMenu");

/** The trigger's look, shared with the menu's own trigger (NotificationBellMenu.tsx). */
export const BELL_TRIGGER_CLASS = "relative inline-flex size-8 pointer-coarse:size-11 items-center justify-center rounded-lg outline-hidden hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring";

/**
 * The count's place on the bell: its top right corner, or higher for "99+" (#822), so the wider badge leaves the bell
 * itself in view. Not further right: the account menu is 4 px away.
 */
export function bellBadgeClass(unread: number): string {
  return unread > 99 ? "absolute -top-1 -right-1.5 md:-top-2.5" : "absolute -top-1 -right-1.5";   // "9+" on phones fits the corner
}

/**
 * The bell in the top bar (08-frontend §9.3): the unread count, live, from the first paint. Its menu (the five newest
 * notifications) loads on first use (E43-S03b); the list itself is fetched now, so it opens filled.
 */
export function NotificationBell() {
  const { data: unread = 0 } = useUnreadCount();
  useNotifications(false);
  useNotificationsLive();
  return (
    <DeferredMenu
      load={load}
      menu={(m, open) => <m.NotificationBellMenu defaultOpen={open} />}
      trigger={(props) => (
        <button {...props} aria-label={unread > 0 ? `Notifications, ${unread} unread` : "Notifications"} className={BELL_TRIGGER_CLASS}>
          <BellIcon className="size-4" />
          {/* UXM-126 (#1809): 1 to 9, then "9+" on phones; up to "99+" in the desktop top bar */}
          <CountBadge count={unread} phoneMax={9} className={bellBadgeClass(unread)} />
        </button>
      )}
    />
  );
}
