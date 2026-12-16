import { type Presence, PresenceDot } from "@/features/presence";
import { firstGrapheme } from "@/shared/lib/initials";
import { cn } from "@/shared/lib/utils";
import { Avatar, AvatarFallback, AvatarImage } from "@/shared/ui/avatar";
import { ClubAvatar } from "@/shared/ui/ClubAvatar";
import type { Conversation } from "./api";
import { conversationName, othersIn } from "./names";

/**
 * A conversation's picture (E58-S06, mockup): a 1:1 shows the other person with their presence; a group its own picture,
 * or the two latest speakers overlapping. `size` is in px (36 in a header, 40 in the list).
 */
export function ConversationAvatar({ conversation, meId, presence, size = 40, stack = 32, ring = "ring-card", className }: {
  conversation: Conversation; meId?: string; presence?: Map<string, Presence>; size?: number;
  /** A group's two avatars, each this many px (32 in the list, 28 in a header). */
  stack?: number;
  /** The ring around a group's avatars: the background they sit on. */
  ring?: string;
  className?: string;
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
  // the latest speaker first (when it isn't me), then whoever else; side by side, the second 10 px under the first, so
  // both faces read (design review), each ringed in the row's own colour
  const last = conversation.lastMessage?.author?.id;
  const pair = [...others.filter((p) => p.id === last), ...others.filter((p) => p.id !== last)].slice(0, 2);
  return (
    <span role="img" aria-label={conversationName(conversation, meId)} className={cn("inline-flex shrink-0 items-center", className)}>
      {pair.map((p, i) => (
        <span key={p.id ?? i} style={{ width: stack, height: stack }}
              className={cn("relative inline-flex rounded-full ring-2", ring, fill, i === 0 ? "z-10" : "-ml-2.5")}>
          {/* design review: one initial each (the first name's), so the back one still reads under the overlap */}
          <Avatar>
            {p.avatarUrl && <AvatarImage src={p.avatarUrl} alt="" />}
            <AvatarFallback className="text-[0.8125rem] font-semibold">{firstGrapheme(p.displayName || p.login || "?").toUpperCase()}</AvatarFallback>
          </Avatar>
        </span>
      ))}
    </span>
  );
}
