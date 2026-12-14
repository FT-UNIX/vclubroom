import type { Notification } from "./api";

/**
 * Where a notice opens (MS-14, #1070): its link, or for one with none ("the notice page": a handled report, a club
 * request turned down, a removal from a club) the Notifications page with that notice in view. sw.js does the same
 * for a push.
 */
export function noticeLink(notification: Notification): string {
  return notification.link || (notification.id ? `/notifications?notice=${encodeURIComponent(notification.id)}` : "/notifications");
}
