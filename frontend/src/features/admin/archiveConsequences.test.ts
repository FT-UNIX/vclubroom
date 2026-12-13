import { describe, expect, it } from "vitest";
import { archiveConsequences } from "./api";

describe("the archive confirm's counts (CM2-7, #1206)", () => {
  it("says who's told and what ends, from the server's counts", () => {
    expect(archiveConsequences({ members: 40, futureEvents: 3, runningGoals: 0, pendingRequests: 1, pendingInvitations: 0, activeInviteLinks: 2 }))
      .toBe("40 members are told. 3 upcoming events are cancelled and the people going are told. "
        + "1 pending request or invitation is closed, and each person is told. 2 invite links stop working.");
    expect(archiveConsequences({ members: 5, runningGoals: 2 })).toBe("5 members are told. 2 running goals end. Members keep their progress and badges.");
    expect(archiveConsequences({ members: 1, futureEvents: 1 })).toBe("1 member is told. 1 upcoming event is cancelled and the people going are told.");
  });

  it("falls back to plain words before the counts arrive", () => {
    expect(archiveConsequences(undefined)).toBe("Members are told. Upcoming events are cancelled and the people going are told.");
  });
});
