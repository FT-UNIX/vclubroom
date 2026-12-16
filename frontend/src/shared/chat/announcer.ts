import { useEffect, useRef, useState } from "react";

/** Arrivals this close together make a burst. */
export const BURST_WINDOW_MS = 5000;
/** The 4th message inside the window starts summing up. */
export const BURST_AT = 4;

/**
 * AO-3, SF-4 (#1223): the one announcer queue every chat uses (club chat, DMs, groups, Community rooms). Others' new
 * messages are read one by one, "Ana Silva: Sure, see you at 18:00.". From the 4th inside 5 s it stops reading lines
 * and says "5 new messages in the lounge channel." once the chat goes quiet for 5 s (or every 5 s while it keeps going), then
 * reads single lines again.
 */
export class ChatAnnouncer {
  private arrivals: number[] = [];
  private summing = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private lastSummary = 0;

  private readonly where: string;
  private readonly say: (text: string) => void;
  private readonly now: () => number;

  constructor(where: string, say: (text: string) => void, now = () => Date.now()) {
    this.where = where;
    this.say = say;
    this.now = now;
  }

  heard(line: string) {
    const at = this.now();
    this.arrivals = [...this.arrivals.filter((t) => at - t < BURST_WINDOW_MS), at];
    if (!this.summing && this.arrivals.length < BURST_AT) { this.say(line); return; }
    if (!this.summing) this.lastSummary = at;
    this.summing += 1;
    clearTimeout(this.timer);
    // quiet for 5 s, or at most 5 s since the last summary while it keeps going
    const wait = Math.min(BURST_WINDOW_MS, Math.max(0, this.lastSummary + BURST_WINDOW_MS - at));
    this.timer = setTimeout(() => this.sum(), wait);
  }

  private sum() {
    const count = this.summing;
    if (count === 0) return;
    this.say(`${count === 1 ? "1 new message" : `${count} new messages`} ${this.where}.`);
    this.lastSummary = this.now();
    // the arrivals stay: one more inside the window sums again; after 5 s of quiet, single lines
    this.summing = 0;
  }

  stop() { clearTimeout(this.timer); }
}

export type AnnouncedMessage = { id?: number; authorId?: string; line: string; skip?: boolean };

/**
 * Reads others' messages newer than the newest one seen: never my own sends, never older pages being loaded, nothing
 * on opening a chat (or a new place, `resetKey`). `where` reads "in the lounge channel"; false while nothing new can arrive
 * (an earlier era). Returns the live region's text and a number that changes with each announcement, so a repeated
 * line is read again.
 */
export function useChatAnnouncer(messages: AnnouncedMessage[], meId: string | undefined, resetKey: string, where: string | false,
                                 /** FV-2 (#1741): the history has loaded; until then nothing is the baseline. */
                                 ready = true) {
  const [said, setSaid] = useState<{ text: string; seq: number }>({ text: "", seq: 0 });
  const announcer = useRef<ChatAnnouncer | null>(null);
  useEffect(() => {
    if (where === false) return;
    const made = new ChatAnnouncer(where, (text) => setSaid((before) => ({ text, seq: before.seq + 1 })));
    announcer.current = made;
    return () => { made.stop(); if (announcer.current === made) announcer.current = null; };
  }, [where, resetKey]);
  const seen = useRef<{ key: string; newest: number } | undefined>(undefined);
  const newest = messages.reduce((top, m) => Math.max(top, m.id ?? 0), 0);
  useEffect(() => {
    // FV-2 (#1741): the empty first render isn't what was there: opening a chat read its newest message out
    if (!ready) return;
    const key = `${resetKey}:${where}`;
    const before = seen.current;
    if (!before || before.key !== key || messages.length === 0) {
      seen.current = { key, newest };
      return;
    }
    if (newest <= before.newest) return;
    messages
      .filter((m) => (m.id ?? 0) > before.newest && !m.skip && !(meId && m.authorId === meId))
      .forEach((m) => announcer.current?.heard(m.line));
    seen.current = { key, newest };
  }, [newest, resetKey, where, ready]);   // eslint-disable-line react-hooks/exhaustive-deps
  return said;
}
