import { lazy } from "react";
import { BellIcon } from "lucide-react";
import { CountBadge } from "@/shared/ui/CountBadge";
import { DeferredMenu } from "@/shared/ui/deferredMenu";
import { useNotifications, useNotificationsLive, useUnreadCount } from "./api";

const load = () => import("./NotificationBellMenu");
const Menu = lazy(() => load().then((m) => ({ default: m.NotificationBellMenu })));

/** The trigger's look, shared with the menu's own trigger (NotificationBellMenu.tsx). */
export const BELL_TRIGGER_CLASS = "relative inline-flex size-8 pointer-coarse:size-11 items-center justify-center rounded-lg outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50";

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
      menu={<Menu defaultOpen />}
      trigger={(props) => (
        <button {...props} aria-label={unread > 0 ? `Notifications, ${unread} unread` : "Notifications"} className={BELL_TRIGGER_CLASS}>
          <BellIcon className="size-4" />
          <CountBadge count={unread} className="absolute -top-1 -right-1.5" />
        </button>
      )}
    />
  );
}
