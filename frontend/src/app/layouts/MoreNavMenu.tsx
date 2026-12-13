import { ChevronDownIcon } from "lucide-react";
import { useUnreadConversations } from "@/features/conversations";
import { usePendingFriendRequests } from "@/shared/api/friendRequests";
import { useNavigate } from "@/shared/navigation";
import { CountBadge } from "@/shared/ui/CountBadge";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/shared/ui/dropdown-menu-real";

/** The More menu itself (MoreNav.tsx), loaded on first use: Community, Messages and People, with their counts. */
export function MoreNavMenu({ className, label, waiting }: { className: string; label: string; waiting: number }) {
  const navigate = useNavigate();
  const unread = useUnreadConversations();
  const requests = usePendingFriendRequests();
  return (
    <DropdownMenu defaultOpen>
      <DropdownMenuTrigger aria-label={label} className={className}>
        More <CountBadge count={waiting} /><ChevronDownIcon aria-hidden="true" className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-48">
        <DropdownMenuItem onClick={() => navigate("/community")}>Community</DropdownMenuItem>
        <DropdownMenuItem onClick={() => navigate("/messages")}>
          Messages <CountBadge count={unread} className="ml-auto" />
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => navigate("/people")}>
          People <CountBadge count={requests} className="ml-auto" />
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
