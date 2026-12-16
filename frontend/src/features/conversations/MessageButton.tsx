import { MessageCircleIcon } from "lucide-react";
import { markOpened } from "./openedHere";
import { useNavigate } from "@/shared/navigation";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { useCanMessage, useStartConversation } from "./api";
import { toastError } from "@/shared/ui/toastError";
import { isolate } from "@/shared/lib/bidi";

/**
 * On a profile (E27-S02): shown only when this person would accept a message from me. E59-S01: a friend always would
 * (direct messages are friends-only by default), so `friend` skips asking; `name` makes an icon-only button's label.
 */
export function MessageButton({ userId, friend = false, iconOnly = false, name, className, explain = false }: {
  userId: string; friend?: boolean; iconOnly?: boolean; name?: string; className?: string;
  /** PB-1 (#1093): when they can't get my messages, show the button aria-disabled, saying why, instead of nothing. */
  explain?: boolean;
}) {
  const { data: may } = useCanMessage(friend ? undefined : userId);
  const allowed = may?.allowed;
  const start = useStartConversation();
  const navigate = useNavigate();
  // FD-5 (#1833): the line names their setting (people-privacy-search.md:12, failure-copy FRIENDS_ONLY / NO_SHARED_CLUB);
  // Add friend is beside it on the profile. Across a block there is no reason, and no button or line (person-sheet.md:39)
  if (!friend && allowed === false && explain && may?.reason) {
    const who = name ? isolate(name) : "They";
    const why = may.reason === "NO_SHARED_CLUB" ? `${who} only gets messages from friends and people in their clubs.`
      : `${who} only gets messages from friends.`;
    return (
      <span className="inline-flex flex-col items-start gap-1">
        <Button variant="outline" size="sm" aria-disabled="true" aria-describedby={`no-message-${userId}`} className={cn("opacity-60", className)}>
          <MessageCircleIcon aria-hidden="true" /> Message
        </Button>
        <span id={`no-message-${userId}`} className="text-xs text-muted-foreground">{why}</span>
      </span>
    );
  }
  if (!friend && allowed !== true) return null;
  // R7F-21: busy while starting (Button ignores presses then and keeps focus), until the conversation opens on its composer
  const go = () => start.mutate({ userIds: [userId] }, { onSuccess: (c) => { markOpened(c.id); void navigate(`/messages/${c.id}`); }, onError: (e) => toastError(e, "start the conversation") });
  return iconOnly ? (
    <Button variant="outline" size="icon" aria-label={name ? `Message ${name}` : "Message"} title="Message" busy={start.isPending} onClick={go}
            className={cn("size-9 pointer-coarse:size-11", className)}>
      <MessageCircleIcon aria-hidden="true" />
    </Button>
  ) : (
    <Button variant="outline" size="sm" busy={start.isPending} onClick={go} aria-label={name ? `Message ${name}` : undefined} className={className}>
      <MessageCircleIcon aria-hidden="true" /> Message
    </Button>
  );
}
