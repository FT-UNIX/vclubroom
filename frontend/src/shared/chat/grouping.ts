import { formatDayLabel, lisbonDay } from "@/shared/lib/dates";

/** What grouping needs to know about a message, whichever chat it comes from. */
export type MessageFacts = {
  id: string | number;
  authorId?: string;
  createdAt?: string;
  /** A platform row (joined, renamed, goal reached): never part of a group. */
  system?: boolean;
  /** A reply shows its quote above the name, so it starts a group. */
  reply?: boolean;
};

export type PlacedMessage<T> = {
  item: T;
  /** "Today", "Yesterday", "Thu 3 Dec": set on the first message of a day. */
  day?: string;
  /** The first message where I had stopped reading: the "New" divider goes above it. */
  isNew: boolean;
  /** Starts a group: shows the avatar, name and time. The rest of the group is compact. */
  first: boolean;
  /** HV-1 (#1389): ends its group (the next one starts another, or there's none): a phone shows its time. */
  last: boolean;
};

/** E58-S01 (AUDIT P-3): messages by the same person within 5 minutes of the one before are one group. */
export const GROUP_WINDOW_MS = 5 * 60 * 1000;

export function placeMessages<T>(items: readonly T[], facts: (item: T) => MessageFacts,
                                 { firstNewId, now = new Date() }: { firstNewId?: string | number; now?: Date } = {}): PlacedMessage<T>[] {
  let previous: MessageFacts | undefined;
  let previousDay: string | undefined;
  const placed = items.map((item) => {
    const current = facts(item);
    const day = current.createdAt ? lisbonDay(current.createdAt) : previousDay;
    const newDay = day !== undefined && day !== previousDay;
    const isNew = firstNewId !== undefined && current.id === firstNewId;
    const gap = previous?.createdAt && current.createdAt
      ? Date.parse(current.createdAt) - Date.parse(previous.createdAt) : Infinity;
    const first = !previous || newDay || isNew || !!previous.system || !!current.system || !!current.reply
      || !current.authorId || previous.authorId !== current.authorId || gap > GROUP_WINDOW_MS || gap < 0;
    previous = current;
    previousDay = day;
    return { item, day: newDay && current.createdAt ? formatDayLabel(current.createdAt, now) : undefined, isNew, first, last: true };
  });
  placed.forEach((p, i) => { p.last = i === placed.length - 1 || placed[i + 1]!.first; });
  return placed;
}
