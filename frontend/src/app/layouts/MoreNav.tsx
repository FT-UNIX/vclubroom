import { ChevronDownIcon } from "lucide-react";
import { lazy } from "react";
import { useLocation } from "@/shared/navigation";
import { useUnreadConversations } from "@/features/conversations";
import { usePendingFriendRequests } from "@/shared/api/friendRequests";
import { CountBadge } from "@/shared/ui/CountBadge";
import { DeferredMenu } from "@/shared/ui/deferredMenu";
import { navLinkClass } from "./navLinkClass";

const load = () => import("./MoreNavMenu");
const Menu = lazy(() => load().then((m) => ({ default: m.MoreNavMenu })));

/** The places the More menu holds, below lg: the "other people" half of the top bar (PM-1). */
export const MORE_PLACES = ["/community", "/messages", "/people"] as const;

/** "More, 3 waiting": what the trigger says, with the unread conversations and friend requests it holds. */
export function moreLabel(waiting: number): string {
  return waiting > 0 ? `More: Community, Messages, People, ${waiting} waiting` : "More: Community, Messages, People";
}

/**
 * TL-01 (#1089): from sm to lg the top bar has no room for six links plus the bell and the account menu (it needs
 * 720 to 800 px), so they went off-screen at iPad portrait, landscape phones and 200% zoom. There, Community, Messages
 * and People sit in this menu, with their counts on it. Where the phone shell ends is the owner's call (U-151); this
 * keeps everything on screen meanwhile. Its menu loads on first use, as the account menu's does (#718).
 */
export function MoreNav() {
  const { pathname } = useLocation();
  const waiting = useUnreadConversations() + usePendingFriendRequests();
  const isActive = MORE_PLACES.some((place) => pathname === place || pathname.startsWith(`${place}/`));
  const className = `${navLinkClass({ isActive })} inline-flex items-center gap-1`;
  return (
    <DeferredMenu
      load={load}
      menu={<Menu className={className} label={moreLabel(waiting)} waiting={waiting} />}
      trigger={(props) => (
        <button {...props} aria-label={moreLabel(waiting)} className={className}>
          More <CountBadge count={waiting} /><ChevronDownIcon aria-hidden="true" className="size-4" />
        </button>
      )}
    />
  );
}
