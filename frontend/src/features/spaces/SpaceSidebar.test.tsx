import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { SpaceSidebar } from "./SpaceSidebar";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("SpaceSidebar", () => {
  it("lists the readable spaces with their channels and marks restricted ones", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: [
        { id: "s1", name: "General", slug: "general", readLevel: "PUBLIC", channels: [
            { id: "c1", name: "Posts", slug: "posts", type: "FORUM" }, { id: "c2", name: "Lounge", slug: "lounge", type: "CHAT" }] },
        { id: "s2", name: "Board room", slug: "board-room", readLevel: "GROUPS", channels: [{ id: "c3", name: "Minutes", slug: "minutes", type: "FORUM" }] },
      ] } as never);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <TestRouter>
          <SpaceSidebar clubId="club-1" clubSlug="chess" />
        </TestRouter>
      </QueryClientProvider>,
    );

    const nav = await screen.findByRole("navigation", { name: "Spaces" });
    expect(within(nav).getByRole("link", { name: "Lounge" }).getAttribute("href")).toBe("/c/chess/s/general/lounge");
    expect(within(nav).getByRole("link", { name: "Minutes" }).getAttribute("href")).toBe("/c/chess/s/board-room/minutes");
    expect(within(nav).getByText("Board room").textContent).toContain("(restricted)");
    expect(within(nav).getByText("General").textContent).not.toContain("(restricted)");
  });

  it("shows what's new in each channel, capped at 99+, but not for the open one (E24-S02)", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({ data:
      path === "/api/clubs/{clubId}/forum-unread" ? [{ channelId: "c1", unread: 3 }, { channelId: "c3", unread: 0 }]
        : path === "/api/clubs/{clubId}/chat-unread" ? [{ channelId: "c2", unread: 100, lastReadMessageId: 7 }, { channelId: "c4", unread: 5 }]
          : [{ id: "s1", name: "General", slug: "general", readLevel: "PUBLIC", channels: [
              { id: "c1", name: "Posts", slug: "posts", type: "FORUM" }, { id: "c2", name: "Lounge", slug: "lounge", type: "CHAT" },
              { id: "c3", name: "Quiet", slug: "quiet", type: "FORUM" }, { id: "c4", name: "Open", slug: "open", type: "CHAT" }] }],
    })) as never);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <TestRouter url="/c/chess/s/general/open">
          <SpaceSidebar clubId="club-1" clubSlug="chess" />
        </TestRouter>
      </QueryClientProvider>,
    );

    const nav = await screen.findByRole("navigation", { name: "Spaces" });
    expect(await within(nav).findByLabelText("3 unread")).toBeTruthy();
    expect(within(nav).getByLabelText("99+ unread")).toBeTruthy();
    expect(within(nav).queryByLabelText("0 unread")).toBeNull();
    expect(within(nav).queryByLabelText("5 unread")).toBeNull();                 // the channel I'm in
  });
});
