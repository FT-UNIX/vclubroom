import { describe, expect, it } from "vitest";
import { formatDayLabel } from "@/shared/lib/dates";
import { placeMessages } from "./grouping";

const now = new Date("2026-12-08T21:00:00Z");
type M = { id: number; who?: string; at: string; system?: boolean; reply?: boolean };
const place = (items: M[], firstNewId?: number) =>
  placeMessages(items, (m) => ({ id: m.id, authorId: m.who, createdAt: m.at, system: m.system, reply: m.reply }), { firstNewId, now })
    .map((p) => ({ id: p.item.id, first: p.first, day: p.day, isNew: p.isNew }));

describe("placeMessages (E58-S01)", () => {
  it("groups the same person within 5 minutes of their last message", () => {
    expect(place([
      { id: 1, who: "dave", at: "2026-12-08T22:10:00Z" },
      { id: 2, who: "dave", at: "2026-12-08T22:14:59Z" },
      { id: 3, who: "dave", at: "2026-12-08T22:19:30Z" },      // 4.5 min after the one before: still grouped
      { id: 4, who: "dave", at: "2026-12-08T22:25:00Z" },      // 5.5 min: a new group
      { id: 5, who: "carol", at: "2026-12-08T22:25:10Z" },
    ]).map((p) => p.first)).toEqual([true, false, false, true, true]);
  });

  it("a new day, the New divider, a reply or a system row starts a group", () => {
    const placed = place([
      { id: 1, who: "dave", at: "2026-12-07T23:58:00Z" },
      { id: 2, who: "dave", at: "2026-12-08T00:01:00Z" },      // Lisbon is UTC in December: a new day
      { id: 3, who: "dave", at: "2026-12-08T00:02:00Z" },
      { id: 4, who: "dave", at: "2026-12-08T00:03:00Z", reply: true },
      { id: 5, at: "2026-12-08T00:03:30Z", system: true },
      { id: 6, who: "dave", at: "2026-12-08T00:04:00Z" },
    ], 3);
    expect(placed.map((p) => p.first)).toEqual([true, true, true, true, true, true]);
    expect(placed.map((p) => p.day)).toEqual(["Yesterday", "Today", undefined, undefined, undefined, undefined]);
    expect(placed.find((p) => p.isNew)?.id).toBe(3);
  });
});

describe("formatDayLabel (E58-S01)", () => {
  it("Today, Yesterday, then the weekday and date, with the year only when it isn't this one", () => {
    expect(formatDayLabel("2026-12-08T08:00:00Z", now)).toBe("Today");
    expect(formatDayLabel("2026-12-07T08:00:00Z", now)).toBe("Yesterday");
    expect(formatDayLabel("2026-12-03T08:00:00Z", now)).toBe("Thu 3 Dec");
    expect(formatDayLabel("2025-12-03T08:00:00Z", now)).toBe("Wed 3 Dec 2025");
  });

  it("uses Lisbon's calendar day: 23:30 UTC in summer is already the next day there", () => {
    expect(formatDayLabel("2026-07-01T23:30:00Z", new Date("2026-07-02T09:00:00Z"))).toBe("Today");
  });

  it("marks the last message of each group, where a phone shows the time (HV-1, #1389)", () => {
    const placed = placeMessages([
      { id: 1, who: "ana", at: "2026-12-08T20:00:00Z" }, { id: 2, who: "ana", at: "2026-12-08T20:01:00Z" },
      { id: 3, who: "rui", at: "2026-12-08T20:02:00Z" },
      { id: 4, who: "ana", at: "2026-12-08T20:03:00Z" }, { id: 5, who: "ana", at: "2026-12-08T20:04:00Z" },
    ] as M[], (m) => ({ id: m.id, authorId: m.who, createdAt: m.at }), { now });
    expect(placed.map((p) => [p.item.id, p.first, p.last])).toEqual([[1, true, false], [2, false, true], [3, true, true], [4, true, false], [5, false, true]]);
  });
});
