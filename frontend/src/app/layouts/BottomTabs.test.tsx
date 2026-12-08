import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createMemoryRouter, Link, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { BottomTabs } from "./BottomTabs";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn() } }));
vi.mock("@/features/conversations", () => ({ useUnreadMessages: () => 0 }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  sessionStorage.clear();
});

function renderAt(path: string, received: unknown[] = []) {
  vi.mocked(api.GET).mockResolvedValue({ data: { received, sent: [] } } as never);
  const page = <><BottomTabs /><Link to="/calendar">away</Link><Link to="/people/following">following</Link></>;
  const router = createMemoryRouter([{ path: "*", element: page }], { initialEntries: [path] });
  render(<QueryClientProvider client={new QueryClient()}><RouterProvider router={router} /></QueryClientProvider>);
}

const community = () => within(screen.getByRole("navigation", { name: "Main" })).getByRole("link", { name: /^Community/ });

describe("the phone's bottom tabs (E59-S03)", () => {
  it("mark Community on /people, where People lives on a phone", () => {
    renderAt("/people/requests");
    expect(community().getAttribute("aria-current")).toBe("page");
  });

  it("go back to the Community section I was last in, Posts the first time", () => {
    renderAt("/calendar");
    expect(community().getAttribute("href")).toBe("/community");
    fireEvent.click(screen.getByRole("link", { name: "following" }));
    fireEvent.click(screen.getByRole("link", { name: "away" }));
    expect(community().getAttribute("href")).toBe("/people/following");
    expect(community().getAttribute("aria-current")).toBeNull();
  });

  it("count the friend requests waiting on Community, up to 9+ (1.5.0 design audit)", async () => {
    renderAt("/", [{ id: "r1" }, { id: "r2" }]);
    expect(await screen.findByRole("link", { name: "Community, 2 friend requests" })).toBeTruthy();
    expect(community().textContent).toBe("Community2");
    cleanup();
    renderAt("/", [{ id: "r1" }]);
    expect(await screen.findByRole("link", { name: "Community, 1 friend request" })).toBeTruthy();
    cleanup();
    renderAt("/", Array.from({ length: 12 }, (_, i) => ({ id: `r${i}` })));
    expect((await screen.findByRole("link", { name: "Community, 12 friend requests" })).textContent).toBe("Community9+");
  });
});
