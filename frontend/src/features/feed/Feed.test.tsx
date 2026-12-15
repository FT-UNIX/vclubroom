import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ActivitySharingForm } from "./ActivitySharingForm";
import { FeedPage } from "./FeedPage";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), PUT: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const ada = { id: "u-ada", login: "ada", displayName: "Ada" };
const post = { id: "a1", kind: "POSTED", actor: ada, clubId: "c1", clubSlug: "chess", clubName: "Chess Club", targetId: "p1",
  title: "Openings night", excerpt: "Bring a board", link: "/posts/p1", at: "2026-12-02T10:00:00Z", friend: true };
const join = { id: "a2", kind: "JOINED_CLUB", actor: ada, clubId: "c2", clubSlug: "go", clubName: "Go Club", targetId: "m1",
  link: "/clubs/go/about", at: "2026-12-02T09:00:00Z", friend: true };

function renderPage(node: React.ReactNode) {
  render(<QueryClientProvider client={new QueryClient()}><TestRouter>{node}</TestRouter></QueryClientProvider>);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("FeedPage (E30-S02)", () => {
  it("shows each item with who, what and where, and loads more before the last", async () => {
    vi.mocked(api.GET).mockImplementation(((_path: string, init: { params: { query: { before?: string } } }) =>
      Promise.resolve({ data: init.params.query.before
        ? { items: [{ ...join, id: "a3", clubName: "Old Club", clubSlug: "old" }], nextBefore: null }
        : { items: [post, join], nextBefore: "2026-12-02T09:00:00Z" } })) as never);
    renderPage(<FeedPage />);

    const feed = await screen.findByRole("list", { name: "Feed" });
    expect(within(feed).getByRole("link", { name: "Openings night" }).getAttribute("href")).toBe("/posts/p1");
    expect(within(feed).getAllByRole("link", { name: "Ada" })[0].getAttribute("href")).toBe("/u/ada");
    expect(within(feed).getByRole("link", { name: "Go Club" }).getAttribute("href")).toBe("/clubs/go/about");
    expect(within(feed).getByText("Bring a board")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    expect(await within(feed).findByRole("link", { name: "Old Club" })).toBeTruthy();
    expect(api.GET).toHaveBeenLastCalledWith("/api/me/feed", { params: { query: { before: "2026-12-02T09:00:00Z" } } });
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  it("shows an excerpt's words without its Markdown marks", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { items: [{ ...post, excerpt: "From 19h. **Bring a clock** and _snacks_." }], nextBefore: null } } as never);
    renderPage(<FeedPage />);
    const feed = await screen.findByRole("list", { name: "Feed" });
    expect((await within(feed).findByText("From 19h. Bring a clock and snacks."))).toBeTruthy();
    expect(feed.textContent).not.toContain("**");
  });

  it("draws the post's own club emoji in its excerpt (E39-S02)", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({ data: path === "/api/clubs/{clubId}/emoji"
      ? { emoji: [{ id: "e1", name: "knight", url: "https://files.example/k.png", animated: false }], canManage: false, max: 50 }
      : { items: [{ ...post, excerpt: "Bring a **board** :knight: :nope_x:" }], nextBefore: null } })) as never);
    renderPage(<FeedPage />);
    const feed = await screen.findByRole("list", { name: "Feed" });
    expect(await within(feed).findByRole("img", { name: ":knight:" })).toBeTruthy();
    expect(feed.textContent).toContain(":nope_x:");
    expect(api.GET).toHaveBeenCalledWith("/api/clubs/{clubId}/emoji", { params: { path: { clubId: "c1" } } });
  });

  it("points to clubs when there's nothing yet", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { items: [], nextBefore: null } } as never);
    renderPage(<FeedPage />);
    expect(await screen.findByText("Nothing here yet.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Browse clubs" }).getAttribute("href")).toBe("/clubs");
  });

  it("says nothing new yet to someone in clubs, and why to someone whose clubs are all archived (HO-2, HO-4)", async () => {
    const answer = (clubs: object[]) => vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({
      data: path === "/api/me/memberships" ? clubs : { items: [], nextBefore: null } })) as never);
    answer([{ clubId: "c1", status: "ACTIVE" }]);
    renderPage(<FeedPage />);
    expect(await screen.findByText("When your clubs or friends share something, it shows up here.")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Browse clubs" })).toBeNull();
    cleanup();
    answer([{ clubId: "c1", status: "ARCHIVED" }]);
    renderPage(<FeedPage />);
    expect(await screen.findByText("Your clubs are archived, so new posts come from friends and clubs you join.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Browse clubs" })).toBeTruthy();
  });
});

describe("ActivitySharingForm (E30-S01)", () => {
  it("is on by default and saves when turned off", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { shareWithFriends: true } } as never);
    vi.mocked(api.PUT).mockResolvedValue({ data: { shareWithFriends: false } } as never);
    renderPage(<ActivitySharingForm />);
    const toggle = await screen.findByRole("switch", { name: "Share my activity with friends" });
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
    fireEvent.click(toggle);
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/me/activity-sharing", { body: { shareWithFriends: false } }));
  });

  it("keeps joins to closed clubs private unless turned on, and only while sharing is on (U-20)", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { shareWithFriends: true, shareClosedClubJoins: false } } as never);
    vi.mocked(api.PUT).mockResolvedValue({ data: { shareWithFriends: true, shareClosedClubJoins: true } } as never);
    renderPage(<ActivitySharingForm />);
    const closed = await screen.findByRole("switch", { name: "Also when I join clubs that need approval or an invite" });
    await waitFor(() => expect(closed.getAttribute("aria-checked")).toBe("false"));
    fireEvent.click(closed);
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/me/activity-sharing", { body: { shareClosedClubJoins: true } }));
  });

  it("can't share closed-club joins while sharing is off", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { shareWithFriends: false, shareClosedClubJoins: true } } as never);
    renderPage(<ActivitySharingForm />);
    const closed = await screen.findByRole("switch", { name: "Also when I join clubs that need approval or an invite" });
    await waitFor(() => expect(closed.getAttribute("aria-checked")).toBe("false"));
    expect(closed.hasAttribute("disabled") || closed.getAttribute("aria-disabled") === "true" || closed.hasAttribute("data-disabled")).toBe(true);
  });
});
