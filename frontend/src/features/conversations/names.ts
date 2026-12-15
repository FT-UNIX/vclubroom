import type { Conversation } from "./api";
import { plainPersonName } from "@/shared/lib/bidi";

type Person = NonNullable<Conversation["people"]>[number];

/** The people a conversation shows: everyone but me (never list the viewer, E58-S06). */
export function othersIn(conversation: Conversation | undefined, meId?: string): Person[] {
  return (conversation?.people ?? []).filter((p) => !meId || p.id !== meId);
}

const nameOf = (p: Person) => plainPersonName(p);                   // CH-1 (PD-1): never the word Someone

/**
 * A conversation's name: its title, or the other people (E27-S02, E58-S06): "Carol Silva" in a 1:1, "Carol and Dave",
 * "Carol, Dave and Eve", "Carol, Dave and 2 others". Never the viewer.
 */
export function conversationName(conversation: Conversation | undefined, meId?: string): string {
  if (!conversation) return "";
  if (conversation.title) return conversation.title;
  const others = othersIn(conversation, meId);
  // DM-2 (#1455, DL-3): a 1:1 whose other account is gone is with "Deleted account"; an emptied group has nobody else
  if (others.length === 0) return conversation.kind === "GROUP" ? "Nobody else here" : "Deleted account";
  if (others.length === 1) return nameOf(others[0]!);
  const first = (p: Person) => (p.displayName ? nameOf(p).split(" ")[0]! : nameOf(p));   // "Deleted account" whole
  if (others.length === 2) return `${first(others[0]!)} and ${first(others[1]!)}`;
  if (others.length === 3) return `${first(others[0]!)}, ${first(others[1]!)} and ${first(others[2]!)}`;
  return `${first(others[0]!)}, ${first(others[1]!)} and ${others.length - 2} others`;
}
