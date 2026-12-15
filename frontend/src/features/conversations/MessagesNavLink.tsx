import { NavLink } from "@/shared/navigation";
import { unreadConversations } from "@/shared/lib/countNames";
import { cn } from "@/shared/lib/utils";
import { BadgeSlot, CountBadge } from "@/shared/ui/CountBadge";
import { useConversationsLive, useUnreadConversations } from "./api";

/**
 * The top bar's Messages link (E27-S02), badged with the conversations that have unread messages (PM-1, E59-S10):
 * friend requests have People's badge here. It also keeps conversations live in every page.
 */
export function MessagesNavLink({ className, live = true }: {
  className: (state: { isActive: boolean }) => string;
  /** U-293 A (#1436): false once the session ended, so no private count asks again or stays shown */
  live?: boolean;
}) {
  useConversationsLive();                                    // (the socket itself is closed once the session ended)
  const unread = useUnreadConversations(live);
  return (
    <NavLink to="/messages" className={(state) => cn(className(state), "inline-flex items-center gap-1")}
             aria-label={unread > 0 ? `Messages, ${unreadConversations(unread)}` : undefined}>
      Messages
      <BadgeSlot><CountBadge count={unread} /></BadgeSlot>{/* E58-S06: the shared badge, as in the list */}
    </NavLink>
  );
}
