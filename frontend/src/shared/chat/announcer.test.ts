import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatAnnouncer } from "./announcer";

describe("the chat announcer queue (AO-3, #1223)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("reads single lines, sums a burst once it quiets, then reads single lines again", () => {
    const said: string[] = [];
    const a = new ChatAnnouncer("in the lounge channel", (t) => said.push(t));
    a.heard("Ana: one");
    a.heard("Rui: two");
    a.heard("Ana: three");
    expect(said).toEqual(["Ana: one", "Rui: two", "Ana: three"]);
    a.heard("Rui: four");                         // the 4th inside 5 s
    vi.advanceTimersByTime(1000);
    a.heard("Ana: five");
    expect(said).toHaveLength(3);                 // no more lines while it's busy
    vi.advanceTimersByTime(5000);
    expect(said.at(-1)).toBe("2 new messages in the lounge channel.");
    expect(said).toHaveLength(4);
    vi.advanceTimersByTime(5000);                 // quiet
    a.heard("Rui: six");
    expect(said.at(-1)).toBe("Rui: six");
  });

  it("keeps summing at most every 5 s while the chat keeps going", () => {
    const said: string[] = [];
    const a = new ChatAnnouncer("in the lounge channel", (t) => said.push(t));
    for (let i = 0; i < 12; i++) { a.heard(`line ${i}`); vi.advanceTimersByTime(1000); }
    expect(said.slice(0, 3)).toEqual(["line 0", "line 1", "line 2"]);
    expect(said.slice(3).every((t) => /^\d+ new messages in the lounge channel\.$/.test(t))).toBe(true);
    expect(said.length).toBeGreaterThan(3);
    a.stop();
  });
});
