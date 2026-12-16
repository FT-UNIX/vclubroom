import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setSignedInAs } from "@/shared/lib/signedInAs";
import { useJustAfterTheSwitch } from "./useJustAfterTheSwitch";

const state = vi.hoisted(() => ({ me: null as object | null, sessionsEndAt: "2026-12-20T10:00:00Z" }));
vi.mock("@/features/auth", () => ({ useMe: () => ({ data: state.me }) }));
vi.mock("./api", () => ({ useChangelog: () => ({ data: { sessionsEndAt: state.sessionsEndAt } }) }));

const DAY = 86_400_000;
const inWindow = Date.parse("2026-12-20T10:00:00Z") + 2 * DAY;
const as = (id: string, updateCardDue: boolean) => { setSignedInAs(id); state.me = { id, updateCardDue }; };
const shown = (now = inWindow) => { const { result, unmount } = renderHook(() => useJustAfterTheSwitch(now)); const value = result.current; unmount(); return value; };

afterEach(() => { cleanup(); localStorage.clear(); setSignedInAs(undefined); });

describe("Logged out once? after Home's card is dismissed (WN-2, #1861)", () => {
  it("stays for an account seen before the switch, after the card is dismissed", () => {
    as("ana", true);
    expect(shown()).toBe(true);                                      // the card's flag says so, and it's remembered
    as("ana", false);                                                 // Home's card dismissed: updateCardDue ends
    expect(shown()).toBe(true);
  });

  it("never carries over to another person on the same browser", () => {
    as("ana", true);
    shown();
    as("rui", false);                                                 // Rui's account was made after the switch
    expect(shown()).toBe(false);
  });

  it("is forgotten once the 14 days end, and isn't written for an account made after", () => {
    as("ana", true);
    shown();
    as("ana", false);
    expect(shown(inWindow + 20 * DAY)).toBe(false);                   // the window is over: the flag goes
    expect(shown()).toBe(false);                                      // so back inside, nothing remembered
    as("new", false);
    shown();
    expect(Object.keys(localStorage).some((key) => key.includes("switch.existedBefore"))).toBe(false);
  });
});
