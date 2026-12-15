import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { appUpdateState, resetAppUpdate } from "@/shared/lib/appUpdate";
import { CommunityRoom, setRoomImportForTests } from "./LazyCommunityRoom";

const topic = { id: "t1", slug: "help", name: "Help" };
const Room = () => <p>the room</p>;

afterEach(() => {
  cleanup();
  act(resetAppUpdate);
  vi.unstubAllGlobals();
});

describe("the Community room's own loading and failure (#1431)", () => {
  it("says it couldn't open the chat, with Try again, which loads it", async () => {
    const importRoom = vi.fn().mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValue({ CommunityRoom: Room });
    setRoomImportForTests(importRoom);
    render(<CommunityRoom topic={topic} />);
    expect((await screen.findByRole("alert")).textContent).toContain("Couldn't open the chat. Check your connection and try again.");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("the room")).toBeTruthy();
  });

  it("after a deploy, says Clubroom was updated, with Reload, and raises the update bar", async () => {
    setRoomImportForTests(() => Promise.reject(new TypeError("Failed to fetch dynamically imported module: /assets/CommunityRoom-abc.js")));
    render(<CommunityRoom topic={topic} />);
    expect((await screen.findByRole("alert")).textContent).toContain("Clubroom was updated. Reload to see the chat.");
    expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
    expect(appUpdateState().behind).toBe(true);
  });

  it("says they're offline when they are", async () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    setRoomImportForTests(() => Promise.reject(new TypeError("Failed to fetch")));
    render(<CommunityRoom topic={topic} />);
    const line = await screen.findByText("You're offline. Try again when you're back.");
    expect(line.closest("[role=alert], [role=status], [aria-live]")).toBeNull();          // HP-1: the banner says it
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});
