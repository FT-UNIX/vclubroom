import { type Presence, PresenceDot } from "@/features/presence";
import { cn } from "@/shared/lib/utils";
import { ClubAvatar } from "@/shared/ui/ClubAvatar";
import type { Conversation } from "./api";
import { conversationName, othersIn } from "./names";

/**
 * A conversation's picture (E58-S06, mockup): a 1:1 shows the other person with their presence; a group its own picture,
 * or the two latest speakers stacked. `size` is in px (36 in a header, 40 in the laptop list, 48 on a phone).
 */
export function ConversationAvatar({ conversation, meId, presence, size = 40, className }: {
  conversation: Conversation; meId?: string; presence?: Map<string, Presence>; size?: number; className?: string;
}) {
  const others = othersIn(conversation, meId);
  const fill = "[&>[data-slot=avatar]]:size-full";
  if (conversation.picture?.url) {
    return <img src={conversation.picture.url} alt="" style={{ width: size, height: size }} className={cn("shrink-0 rounded-lg object-cover", className)} />;
  }
  if (conversation.kind !== "GROUP" && others.length <= 1) {
    const other = others[0];
    return (
      <span style={{ width: size, height: size }} className={cn("relative inline-flex shrink-0", fill, className)}>
        <ClubAvatar name={other?.displayName ?? other?.login ?? "?"} url={other?.avatarUrl} />
        {other?.id && presence && (
          <PresenceDot presence={presence.get(other.id)} className="absolute -right-0.5 -bottom-0.5 size-3" />
        )}
      </span>
    );
  }
  // the latest speaker first (when it isn't me), then whoever else
  const last = conversation.lastMessage?.author?.id;
  const pair = [...others.filter((p) => p.id === last), ...others.filter((p) => p.id !== last)].slice(0, 2);
  const small = Math.round(size * 0.72);
  return (
    <span role="img" aria-label={conversationName(conversation, meId)} style={{ width: size, height: size }} className={cn("relative inline-block shrink-0", className)}>
      {pair.map((p, i) => (
        <span key={p.id ?? i} style={{ width: small, height: small }}
              className={cn("absolute inline-flex rounded-full ring-2 ring-card", fill, i === 0 ? "right-0 bottom-0 z-10" : "top-0 left-0")}>
          <ClubAvatar name={p.displayName ?? p.login ?? "?"} url={p.avatarUrl} />
        </span>
      ))}
    </span>
  );
}
