import { NavLink } from "@/shared/navigation";
import { unreadConversations } from "@/shared/lib/countNames";
import { cn } from "@/shared/lib/utils";
import { CountBadge } from "@/shared/ui/CountBadge";
import { useConversationsLive, useUnreadConversations } from "./api";

/**
 * The top bar's Messages link (E27-S02), badged with the conversations that have unread messages (PM-1, E59-S10):
 * friend requests have People's badge here. It also keeps conversations live in every page.
 */
export function MessagesNavLink({ className }: { className: (state: { isActive: boolean }) => string }) {
  useConversationsLive();
  const unread = useUnreadConversations();
  return (
    <NavLink to="/messages" className={(state) => cn(className(state), "inline-flex items-center gap-1")}
             aria-label={unread > 0 ? `Messages, ${unreadConversations(unread)}` : undefined}>
      Messages
      <CountBadge count={unread} />{/* E58-S06: the shared badge, as in the list */}
    </NavLink>
  );
}
