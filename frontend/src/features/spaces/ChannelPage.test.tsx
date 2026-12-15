import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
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
    if (path === "/api/clubs/{clubId}/archived-channels/{spaceSlug}/{channelSlug}") return Promise.reject(new ApiError(404, { status: 404 }));
    return Promise.reject(new Error(`unexpected GET ${path}`));
  }) as never);
}

/** Under an outlet that provides the club, like the club frame. */
function renderChannel(url: string) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TestRouter url={url} path="/c/:slug/s/:spaceSlug/:channelSlug" outletContext={{ id: "club-1", slug: "chess" }}><ChannelPage /></TestRouter>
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

    expect(await screen.findByText("No messages yet. Say hello.")).toBeTruthy();
    expect(await screen.findByText("Read-only")).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Write a message" })).toBeNull();
  });

  it("keeps a chat's back link in its own header row, on a desktop too when the screen is short (PW-69, F437-4)", async () => {
    backend();
    renderChannel("/c/chess/s/general/lounge");
    const back = await screen.findByRole("link", { name: "The club · Channels" });
    expect(back.getAttribute("href")).toBe("/c/chess/channels");
    expect(back.className).toContain("md:hidden");               // a tall desktop has the club's own rail
    cleanup();
    document.documentElement.dataset.short = "";                 // a landscape phone or a short window
    try {
      renderChannel("/c/chess/s/general/lounge");
      expect((await screen.findByRole("link", { name: "The club · Channels" })).className).not.toContain("md:hidden");
    } finally {
      delete document.documentElement.dataset.short;
    }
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

    expect(await screen.findByRole("heading", { name: "This channel isn't available." })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open the club" }).getAttribute("href")).toBe("/c/chess");
  });

  it("says isn't available, never spins, for someone who just left the club (#1288)", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string, init: { params: { query?: { includeArchived?: boolean } } }) => {
      if (path === "/api/clubs/{clubId}/spaces" && !init.params.query?.includeArchived) {
        return Promise.resolve({ data: [{ id: "s1", name: "General", slug: "general", channels: [posts] }] });   // the public part only
      }
      return Promise.reject(new ApiError(403, { status: 403, code: "FORBIDDEN" }));     // managed list, archived notice
    }) as never);
    renderChannel("/c/chess/s/general/lounge");

    expect(await screen.findByRole("heading", { name: "This channel isn't available." })).toBeTruthy();
  });

  it("says it couldn't load, with Try again, when the lookup fails for another reason (F392-1)", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string, init: { params: { query?: { includeArchived?: boolean } } }) => {
      if (path === "/api/clubs/{clubId}/spaces" && !init.params.query?.includeArchived) {
        return Promise.resolve({ data: [{ id: "s1", name: "General", slug: "general", channels: [posts] }] });
      }
      return Promise.reject(new ApiError(500, { status: 500 }));
    }) as never);
    renderChannel("/c/chess/s/general/lounge");

    expect((await screen.findByRole("alert")).textContent).toContain("Couldn't load this channel");
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.queryByText("This channel isn't available.")).toBeNull();
  });
});
