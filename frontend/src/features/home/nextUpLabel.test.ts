import { describe, expect, it } from "vitest";
import { nextUpLabel } from "./HomePage";

/** R7F-12: Next up says the day in words, so finding today's events needs no date sums. */
describe("nextUpLabel", () => {
  const now = new Date("2026-12-13T10:00:00Z");          // Sun 13 Dec in Lisbon
  const event = { title: "Robot Night", clubName: "Robot Lab", going: 3 };

  it("says Today, Tomorrow, or the day", () => {
    expect(nextUpLabel({ ...event, start: "2026-12-13T18:00:00Z" }, now)).toBe("Today, 18:00, Robot Night, Robot Lab, 3 going");
    expect(nextUpLabel({ ...event, start: "2026-12-14T18:00:00Z" }, now)).toBe("Tomorrow, 18:00, Robot Night, Robot Lab, 3 going");
    expect(nextUpLabel({ ...event, start: "2026-12-20T18:00:00Z", going: 0 }, now)).toBe("Sun 20 Dec, 18:00, Robot Night, Robot Lab");
  });
});
