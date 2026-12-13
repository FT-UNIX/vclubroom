import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NoChannels } from "./NoChannels";

const membership = vi.hoisted(() => ({ data: undefined as { member: boolean } | undefined }));
vi.mock("@/features/membership", () => ({
  useMyMembership: () => ({ data: membership.data }),
  JoinButton: ({ club }: { club: { name: string } }) => <button type="button">Join {club.name}</button>,
}));

afterEach(cleanup);
const club = { id: "c1", name: "Robot Lab", slug: "robot-lab", status: "ACTIVE", joinPolicy: "APPROVAL" };

describe("no readable channels (VC-1)", () => {
  it("tells an outsider the chat is for members, with the club's Join button", () => {
    membership.data = { member: false };
    render(<NoChannels club={club} />);
    expect(screen.getByText("Robot Lab's chat is for members.")).toBeTruthy();
    expect(screen.getByText("Join to read and write.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Join Robot Lab" })).toBeTruthy();
  });

  it("tells a member outside every group why there's nothing, with no button", () => {
    membership.data = { member: true };
    render(<NoChannels club={club} />);
    expect(screen.getByText("No channels for you yet.")).toBeTruthy();
    expect(screen.getByText("This club's channels are for some groups only. Ask an owner if you should be in one.")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("is two quiet lines in the laptop rail, with no button: the header's Join is beside it (FVC-1)", () => {
    membership.data = { member: false };
    render(<NoChannels club={club} compact />);
    expect(screen.getByText("Robot Lab's chat is for members.")).toBeTruthy();
    expect(screen.getByText("Join to read and write.")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
