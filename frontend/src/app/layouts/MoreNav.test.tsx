import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TestRouter } from "@/shared/navigation/testing";
import { MoreNav } from "./MoreNav";

vi.mock("@/features/conversations", () => ({ useUnreadConversations: () => 2 }));
vi.mock("@/shared/api/friendRequests", () => ({ usePendingFriendRequests: () => 1 }));

afterEach(cleanup);

describe("MoreNav (TL-01, #1089)", () => {
  it("holds Community, Messages and People below lg, with what's waiting in them on its name", async () => {
    render(<TestRouter url="/messages/c1" path="/messages/:id"><MoreNav /></TestRouter>);

    const trigger = screen.getByRole("button", { name: "More: Community, Messages, People, 3 waiting" });
    expect(trigger.className).toContain("bg-muted");                                  // a place inside it is open
    fireEvent.click(trigger);

    expect(await screen.findByRole("menuitem", { name: "Community" }, { timeout: 3000 })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: /^Messages/ })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: /^People/ })).toBeTruthy();
  });
});
