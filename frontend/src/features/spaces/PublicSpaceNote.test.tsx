import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TestRouter } from "@/shared/navigation/testing";
import { PublicSpaceNote } from "./PublicSpaceNote";
import { wholeText } from "@/shared/ui/wholeText";

const state = vi.hoisted(() => ({ membership: {} as { member?: boolean; owner?: boolean; permissions?: string[] } }));
vi.mock("@/features/auth", () => ({ useMe: () => ({ data: { id: "u1" } }) }));
vi.mock("@/features/membership", () => ({
  useMyMembership: () => ({ data: state.membership }),
  can: (m: { permissions?: string[] }, p: string) => !!m?.permissions?.includes(p),
  JoinButton: () => <button type="button">Join club</button>,
}));

afterEach(() => { cleanup(); localStorage.clear(); });
const club = { id: "c1", slug: "robot-lab", name: "Robot Lab" };
const note = (readLevel = "PUBLIC") => render(<TestRouter><PublicSpaceNote club={club} spaceId="s1" readLevel={readLevel} channelName="Lounge" /></TestRouter>);

describe("a space anyone can read (#1341, OW-2)", () => {
  it("tells an owner, with the way to change it, until dismissed", async () => {
    state.membership = { member: true, owner: true };
    note();
    expect(await screen.findByText("Anyone logged in to Clubroom can read Lounge.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Change who can read" }).getAttribute("href")).toBe("/c/robot-lab/settings/spaces?edit=s1&focus=read");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText(/can read Lounge/)).toBeNull();
    cleanup();
    note();
    expect(screen.queryByText(/can read Lounge/)).toBeNull();                 // remembered for this person
  });

  it("tells a visitor they're reading as one, with Join; a member who can't change it sees nothing", async () => {
    state.membership = { member: false };
    note();
    expect(await screen.findByText(wholeText("You're reading as a visitor. Join Robot Lab to write here."))).toBeTruthy();
    expect(screen.getByRole("button", { name: "Join club" })).toBeTruthy();
    cleanup();
    state.membership = { member: true, permissions: [] };
    note();
    expect(screen.queryByText(/Clubroom can read|visitor/)).toBeNull();
  });

  it("says nothing about a space for members only", () => {
    state.membership = { member: true, owner: true };
    note("CLUB_MEMBERS");
    expect(screen.queryByText(/can read/)).toBeNull();
  });
});
