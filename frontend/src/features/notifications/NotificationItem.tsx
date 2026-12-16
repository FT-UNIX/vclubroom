import { formatDateTime, formatRelative } from "@/shared/lib/dates";
import { cn } from "@/shared/lib/utils";
import type { Notification } from "./api";

/** Title, body and time; unread ones carry a dot (and say so to screen readers). */
export function NotificationItem({ notification, full = false }: {
  notification: Notification;
  /** The Notifications page: the body in full (security notices are never cut); the bell keeps two lines (NT-1). */
  full?: boolean;
}) {
  return (
    <span className="flex w-full items-start gap-2 text-left text-sm">
      <span aria-hidden="true" className={cn("mt-1.5 size-2 shrink-0 rounded-full", notification.read ? "bg-transparent" : "bg-primary forced-colors:bg-[CanvasText]")} />{/* VS-10 (#1758) */}
      <span className="min-w-0 flex-1">
        <span className={cn("block break-words", !notification.read && "font-medium")}>   {/* NF-5: a long word wraps in the 320 px bell */}
          {!notification.read && <span className="sr-only">Unread: </span>}
          {notification.title}
        </span>
        {notification.body && <span className={cn("block break-words text-muted-foreground", !full && "line-clamp-2")}>{notification.body}</span>}
        {notification.createdAt && (
          <time suppressHydrationWarning dateTime={notification.createdAt} title={formatDateTime(notification.createdAt)} className="block text-xs text-muted-foreground">
            {formatRelative(notification.createdAt)}
          </time>
        )}
      </span>
    </span>
  );
}
