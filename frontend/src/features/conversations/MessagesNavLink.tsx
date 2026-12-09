import { MessageCircleIcon } from "lucide-react";
import { NavLink } from "@/shared/navigation";
import { cn } from "@/shared/lib/utils";
import { CountBadge } from "@/shared/ui/CountBadge";
import { useConversationsLive, useUnreadMessages } from "./api";

/**
 * The top bar's Messages link with the total unread (E27-S02); it also keeps conversations live in every page. An icon
 * on phones, so an admin's links, the bell and the account menu still fit in 320 px.
 */
export function MessagesNavLink({ className }: { className: (state: { isActive: boolean }) => string }) {
  useConversationsLive();
  const unread = useUnreadMessages();
  return (
    <NavLink to="/messages" className={(state) => cn(className(state), "inline-flex items-center gap-1")}
             aria-label={unread > 0 ? `Messages, ${unread} unread` : "Messages"}>
      <MessageCircleIcon aria-hidden="true" className="size-4 sm:hidden" />
      <span className="hidden sm:inline">Messages</span>
      <CountBadge count={unread} />{/* E58-S06: the shared badge, as in the list */}
    </NavLink>
  );
}
