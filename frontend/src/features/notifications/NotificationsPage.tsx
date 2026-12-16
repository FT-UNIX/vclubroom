import { useState } from "react";
import { clearPushTag } from "@/shared/lib/useClearPushTag";
import { useJumpToParam } from "@/shared/lib/useJumpToParam";
import { noticeLink } from "./noticeLink";
import { Link, useNavigate } from "@/shared/navigation";
import { Button } from "@/shared/ui/button";
import { EmptyState } from "@/shared/ui/EmptyState";
import { useMe } from "@/features/auth";
import { BusyBanner } from "@/features/presence";
import { PageHeader } from "@/shared/ui/PageHeader";
import { Skeleton } from "@/shared/ui/skeleton";
import { type Notification, useMarkAllRead, useMarkRead, useNotifications, useUnreadCount } from "./api";
import { GroupInviteActions } from "@/features/conversations";
import { NotificationItem } from "./NotificationItem";
import { ErrorState } from "@/shared/ui/ErrorState";
import { SegmentedControl } from "@/shared/ui/segmented-control";
import { BackTo } from "@/shared/ui/BackLink";
import { toastError } from "@/shared/ui/toastError";

/** /notifications: the whole inbox, newest first; All or Unread; a click opens the target and marks it read. */
export function NotificationsPage() {
  const navigate = useNavigate();
  const { data: me } = useMe();
  const [unreadOnly, setUnreadOnly] = useState(false);
  const { data, isPending, isError, refetch, isRefetching, hasNextPage, fetchNextPage, isFetchingNextPage } = useNotifications(unreadOnly);
  const { data: unread = 0 } = useUnreadCount();
  const markRead = useMarkRead();
  const markAllRead = useMarkAllRead();
  const notifications = data?.pages.flatMap((page) => page.items ?? []) ?? [];
  // MS-14 (#1070): ?notice={id}, a notice with nowhere else to go, is brought into view with its body in full
  useJumpToParam("notice", noticeRowId, !isPending);

  function open(notification: Notification) {
    // errors: opening still works; if marking fails it just stays unread
    if (!notification.read && notification.id) markRead.mutate(notification.id);
    if (notification.id) clearPushTag(`n:${notification.id}`);   // PN-1: its own push, if it had no other tag
    void navigate(noticeLink(notification));                    // MS-14: never a dead tap
  }

  return (
    <>
      <BackTo to="/" label="Home" />
      <PageHeader title="Notifications" />
      <div className="mb-4"><BusyBanner admin={!!me?.admin} /></div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <SegmentedControl label="Show" value={unreadOnly ? "unread" : "all"} onValueChange={(value) => setUnreadOnly(value === "unread")}
                          options={[{ value: "all", label: "All" }, { value: "unread", label: unread > 0 ? `Unread (${unread})` : "Unread" }]} />
        {/* #712: only while something is unread; a live notification brings it back with the count */}
        {unread > 0 && (
          // NF-3 (PT-30): busy, not disabled, so focus stays on it; a press while it works does nothing
          <Button variant="outline" size="sm" busy={markAllRead.isPending}
                  onClick={() => { if (!markAllRead.isPending) markAllRead.mutate(undefined, { onError: (e) => toastError(e, "mark them read") }); }}>
            Mark all as read
          </Button>
        )}
      </div>
      {isPending ? (
        <Skeleton className="h-40" aria-hidden="true" />
      ) : isError && !data ? (
        <ErrorState what="your notifications" onRetry={refetch} retrying={isRefetching} />
      ) : notifications.length === 0 ? (
        // NF-2 (first-run.md)
        <EmptyState pose="nap" title={unreadOnly ? "All caught up." : "No notifications yet."}
          description={unreadOnly ? undefined : "Messages, mentions, friend requests, club decisions, posts, comments and events show up here."} />
      ) : (
        <ul className="divide-y rounded-xl border">
          {notifications.map((notification) => (
            <li key={notification.id} id={noticeRowId(notification.id ?? "")}>
              <button type="button" onClick={() => open(notification)}
                className="w-full p-3 outline-hidden hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring">
                <NotificationItem notification={notification} full />
              </button>
              {notification.type === "GROUP_INVITED" && <GroupInviteActions link={notification.link ?? ""} />}
              {/* #1880 (AR-1, notifications-cold.md): after the row, never inside its button (the body says "tell us in Help &
                  feedback" as text); the bell, whose rows are links themselves, has none */}
              {notification.type === "ADMIN_PASSWORD_RESET" && (
                <p className="px-3 pb-3 ps-7 text-sm">
                  {/* 1880-1: the request lands typed, "My account or a club" */}
                  <Link to="/support/new?type=ACCOUNT" className="inline-flex items-center font-medium text-link underline underline-offset-4 pointer-coarse:min-h-11">Tell us it wasn't you</Link>
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
      {hasNextPage && (
        <div className="mt-4 flex justify-center">
          <Button variant="outline" aria-disabled={isFetchingNextPage || undefined} onClick={() => { if (!isFetchingNextPage) void fetchNextPage(); }}>
            {isFetchingNextPage ? "Loading…" : "Older notifications"}
          </Button>
        </div>
      )}
    </>
  );
}

const noticeRowId = (id: string) => `notice-${id}`;
