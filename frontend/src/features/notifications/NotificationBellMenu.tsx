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
import { Skeleton } from "@/shared/ui/skeleton";

/**
 * The bell's menu (08-frontend §9.3), loaded on first use (NotificationBell.tsx, E43-S03b): the unread count, live, and the five newest notifications. A click
 * marks one read and opens its target; "See all" opens the inbox.
 */
export function NotificationBellMenu({ defaultOpen }: { defaultOpen?: boolean }) {
  const navigate = useNavigate();
  const { data: unread = 0 } = useUnreadCount();
  const { data, isPending, isError, refetch, isRefetching } = useNotifications(false);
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
        <CountBadge count={unread} phoneMax={9} appear={false} className={bellBadgeClass(unread)} />{/* it replaces the light trigger's, already shown */}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-[min(20rem,calc(100vw-1rem))]" data-bell>   {/* PW-07 (#1074): never wider than the screen, with a margin */}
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
        {/* NF-1 (#1706): never "No notifications yet." under a badge while they load or after a failure */}
        {isPending && !data ? (
          <div aria-hidden="true" className="space-y-2 px-2 py-2">
            {[0, 1, 2].map((i) => <Skeleton key={i} className="h-10" />)}
          </div>
        ) : isError && !data ? (
          <div className="px-2 py-3 text-center text-sm">
            <p role="alert">Couldn't load notifications.</p>
            <DropdownMenuItem closeOnClick={false} aria-busy={isRefetching || undefined} className="mt-1 justify-center text-link"
                              onClick={() => { if (!isRefetching) void refetch(); }}>
              Try again
            </DropdownMenuItem>
          </div>
        ) : latest.length === 0
          ? <p className="px-2 py-4 text-center text-sm text-muted-foreground">No notifications yet.</p>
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
