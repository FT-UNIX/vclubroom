import { CountBadge } from "@/shared/ui/CountBadge";
import { clearPushTag } from "@/shared/lib/useClearPushTag";
import { noticeLink } from "./noticeLink";
import { BellIcon } from "lucide-react";
import { useNavigate } from "@/shared/navigation";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu-real";   // already loaded on demand (#718): no second step
import { type Notification, useMarkAllRead, useMarkRead, useNotifications, useUnreadCount } from "./api";
import { NotificationItem } from "./NotificationItem";
import { BELL_TRIGGER_CLASS, bellBadgeClass } from "./NotificationBell";
import { toastError } from "@/shared/ui/toastError";

/**
 * The bell's menu (08-frontend §9.3), loaded on first use (NotificationBell.tsx, E43-S03b): the unread count, live, and the five newest notifications. A click
 * marks one read and opens its target; "See all" opens the inbox.
 */
export function NotificationBellMenu({ defaultOpen }: { defaultOpen?: boolean }) {
  const navigate = useNavigate();
  const { data: unread = 0 } = useUnreadCount();
  const { data } = useNotifications(false);
  const markRead = useMarkRead();
  const markAllRead = useMarkAllRead();
  const latest = data?.pages[0]?.items?.slice(0, 5) ?? [];

  function open(notification: Notification) {
    // errors: opening still works; if marking fails it just stays unread
    if (!notification.read && notification.id) markRead.mutate(notification.id);
    if (notification.id) clearPushTag(`n:${notification.id}`);   // PN-1: its own push, if it had no other tag
    void navigate(noticeLink(notification));                    // MS-14: never a dead tap
  }

  return (
    <DropdownMenu defaultOpen={defaultOpen}>
      <DropdownMenuTrigger
        aria-label={unread > 0 ? `Notifications, ${unread} unread` : "Notifications"}
        className={BELL_TRIGGER_CLASS}
      >
        <BellIcon className="size-4" />
        <CountBadge count={unread} appear={false} className={bellBadgeClass(unread)} />{/* it replaces the light trigger's, already shown */}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80" data-bell>
        <DropdownMenuGroup>
          <DropdownMenuLabel className="flex items-center justify-between">
            Notifications
            {unread > 0 && (
              <button type="button" className="text-xs font-normal text-link hover:underline" onClick={() => markAllRead.mutate(undefined, { onError: (e) => toastError(e, "mark them read") })}>
                Mark all as read
              </button>
            )}
          </DropdownMenuLabel>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        {latest.length === 0
          ? <p className="px-2 py-4 text-center text-sm text-muted-foreground">Nothing yet.</p>
          : latest.map((notification) => (
            <DropdownMenuItem key={notification.id} onClick={() => open(notification)}>
              <NotificationItem notification={notification} />
            </DropdownMenuItem>
          ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => void navigate("/notifications")} className="justify-center text-primary">See all</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
