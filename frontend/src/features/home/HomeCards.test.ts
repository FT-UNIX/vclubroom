import { describe, expect, it } from "vitest";
import { pickHomeCards } from "./HomeCards";

describe("Home's cards (LY-8, #1208)", () => {
  it("shows the first two that apply, in the fixed order", () => {
    expect(pickHomeCards({ quiet: true, busy: true, waiting: true })).toEqual(["waiting", "busy"]);
    expect(pickHomeCards({ busy: true, away: true })).toEqual(["busy", "away"]);
  });

  it("holds back Busy, away and quiet while Getting started shows", () => {
    expect(pickHomeCards({ gettingStarted: true, busy: true, away: true })).toEqual(["gettingStarted"]);
    expect(pickHomeCards({ waiting: true, gettingStarted: true, quiet: true })).toEqual(["waiting", "gettingStarted"]);
  });

  it("shows quiet clubs only when While you were away doesn't", () => {
    expect(pickHomeCards({ away: true, quiet: true })).toEqual(["away"]);
    expect(pickHomeCards({ quiet: true })).toEqual(["quiet"]);
  });

  it("shows nothing when nothing applies", () => {
    expect(pickHomeCards({})).toEqual([]);
  });

  it("gives AN-3's update card the second place, counting toward two but hiding nothing after it (R10R-2)", () => {
    expect(pickHomeCards({ updated: true, busy: true, quiet: true })).toEqual(["updated", "busy"]);
    expect(pickHomeCards({ waiting: true, updated: true, busy: true })).toEqual(["waiting", "updated"]);
    expect(pickHomeCards({ updated: true, gettingStarted: true })).toEqual(["updated", "gettingStarted"]);
  });
});
