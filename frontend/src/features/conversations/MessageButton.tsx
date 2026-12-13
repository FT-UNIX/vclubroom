import { MessageCircleIcon } from "lucide-react";
import { useNavigate } from "@/shared/navigation";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { useCanMessage, useStartConversation } from "./api";
import { toastError } from "@/shared/ui/toastError";

/**
 * On a profile (E27-S02): shown only when this person would accept a message from me. E59-S01: a friend always would
 * (direct messages are friends-only by default), so `friend` skips asking; `name` makes an icon-only button's label.
 */
export function MessageButton({ userId, friend = false, iconOnly = false, name, className }: {
  userId: string; friend?: boolean; iconOnly?: boolean; name?: string; className?: string;
}) {
  const { data: allowed } = useCanMessage(friend ? undefined : userId);
  const start = useStartConversation();
  const navigate = useNavigate();
  if (!friend && allowed !== true) return null;
  // R7F-21: aria-disabled while starting, so focus stays on the button until the conversation opens on its composer
  const go = () => start.isPending || start.mutate({ userIds: [userId] }, { onSuccess: (c) => navigate(`/messages/${c.id}`), onError: (e) => toastError(e, "start the conversation") });
  return iconOnly ? (
    <Button variant="outline" size="icon" aria-label={name ? `Message ${name}` : "Message"} title="Message" aria-disabled={start.isPending || undefined} onClick={go}
            className={cn("size-9 pointer-coarse:size-11", className)}>
      <MessageCircleIcon aria-hidden="true" />
    </Button>
  ) : (
    <Button variant="outline" size="sm" aria-disabled={start.isPending || undefined} onClick={go} aria-label={name ? `Message ${name}` : undefined} className={className}>
      <MessageCircleIcon aria-hidden="true" /> Message
    </Button>
  );
}
