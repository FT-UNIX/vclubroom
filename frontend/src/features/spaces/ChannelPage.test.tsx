import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { createMemoryRouter, Outlet, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ChannelPage } from "./ChannelPage";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn() } }));

const posts = { id: "c1", spaceSlug: "general", spaceName: "General", name: "Posts", slug: "posts", type: "FORUM", canWrite: true, currentEra: 1 };
const lounge = { id: "c2", spaceSlug: "general", spaceName: "General", name: "Lounge", slug: "lounge", type: "CHAT", canWrite: false, currentEra: 1 };

function backend() {
  vi.mocked(api.GET).mockImplementation(((path: string, init: { params: { path: { channelId?: string } } }) => {
    if (path === "/api/clubs/{clubId}/spaces") return Promise.resolve({ data: [{ id: "s1", name: "General", slug: "general", channels: [posts, lounge] }] });
    if (path === "/api/channels/{channelId}") return Promise.resolve({ data: init.params.path.channelId === "c1" ? posts : lounge });
    if (path === "/api/channels/{channelId}/posts") return Promise.resolve({ data: { items: [], nextCursor: null } });
    if (path === "/api/channels/{channelId}/messages") return Promise.resolve({ data: { items: [], nextBefore: null } });
    return Promise.reject(new Error(`unexpected GET ${path}`));
  }) as never);
}

/** Under an outlet that provides the club, like the club frame. */
function renderChannel(url: string) {
  const router = createMemoryRouter(
    [{ element: <Outlet context={{ id: "club-1", slug: "chess" }} />, children: [{ path: "/c/:slug/s/:spaceSlug/:channelSlug", element: <ChannelPage /> }] }],
    { initialEntries: [url] },
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ChannelPage", () => {
  it("opens a forum channel: the feed of E09-S01", async () => {
    backend();
    renderChannel("/c/chess/s/general/posts");

    expect(await screen.findByRole("heading", { name: "Posts" })).toBeTruthy();
    expect(await screen.findByText("No posts yet")).toBeTruthy();
    expect(screen.queryByText("Read-only")).toBeNull();
  });

  it("opens a chat channel, read-only for this viewer: the room of E10-S02, without a composer", async () => {
    backend();
    renderChannel("/c/chess/s/general/lounge");

    expect(await screen.findByText("No messages yet. Say hi.")).toBeTruthy();
    expect(await screen.findByText("Read-only")).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Write a message" })).toBeNull();
  });

  it("opens an archived channel read-only, so links and notifications into it don't dead-end (E47-S03)", async () => {
    const old = { ...lounge, id: "c3", name: "Old lounge", slug: "old-lounge", archived: true, canWrite: false };
    vi.mocked(api.GET).mockImplementation(((path: string, init: { params: { query?: { includeArchived?: boolean } } }) => {
      if (path === "/api/clubs/{clubId}/spaces") {
        return Promise.resolve({ data: [{ id: "s1", name: "General", slug: "general", channels: init.params.query?.includeArchived ? [posts, lounge, old] : [posts, lounge] }] });
      }
      if (path === "/api/channels/{channelId}") return Promise.resolve({ data: old });
      if (path === "/api/channels/{channelId}/messages") return Promise.resolve({ data: { items: [], nextBefore: null } });
      return Promise.reject(new Error(`unexpected GET ${path}`));
    }) as never);
    renderChannel("/c/chess/s/general/old-lounge");

    expect(await screen.findByRole("heading", { name: "Old lounge" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("This channel is archived.");
    expect(screen.queryByRole("textbox", { name: "Write a message" })).toBeNull();
  });

  it("tells someone who can't open archived channels what it was, without its content (E47-S03)", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string) => {
      if (path === "/api/clubs/{clubId}/spaces") return Promise.resolve({ data: [{ id: "s1", name: "General", slug: "general", channels: [posts, lounge] }] });
      if (path === "/api/clubs/{clubId}/archived-channels/{spaceSlug}/{channelSlug}") {
        return Promise.resolve({ data: { name: "Old lounge", type: "CHAT", spaceName: "General", archivedAt: "2026-11-02T10:00:00Z" } });
      }
      return Promise.reject(new Error(`unexpected GET ${path}`));
    }) as never);
    renderChannel("/c/chess/s/general/old-lounge");

    expect(await screen.findByRole("heading", { name: "This channel was archived" })).toBeTruthy();
    expect(screen.getByText(/Old lounge in General/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open the club" }).getAttribute("href")).toBe("/c/chess");
    expect(api.GET).not.toHaveBeenCalledWith("/api/channels/{channelId}", expect.anything());
  });

  it("says when a channel does not exist or cannot be read", async () => {
    backend();
    renderChannel("/c/chess/s/general/secret");

    expect(await screen.findByText("Channel not found")).toBeTruthy();
  });
});
