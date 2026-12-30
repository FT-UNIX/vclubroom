import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDateClock } from "@/shared/lib/dates";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { ClubAboutPage } from "./ClubAboutPage";
import { ClubChannelsPage } from "./ClubChannelsPage";
import { ClubHome } from "./ClubHome";
import { ClubLayout } from "./ClubLayout";
import { TestRouter } from "@/shared/navigation/testing";

beforeEach(() => setDateClock(() => new Date("2026-12-14T12:00:00Z")));   // PT-28: "this year" is 2026 here
afterEach(() => setDateClock(null));

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn() } }));

const chess = {
  id: "c1", slug: "chess-club", name: "Chess Club", tagline: "Blitz on Fridays", category: "Games", tags: ["chess"],
  description: "**Welcome** to the club", status: "ACTIVE", joinPolicy: "OPEN", currentEra: 1,
  eras: [{ number: 1, startedAt: "2026-10-18T10:00:00Z", startReason: "APPROVED" }],
};
const summary = {
  memberCount: 3,
  owners: [{ id: "u1", login: "ada", displayName: "Ada Founder" }, { id: "u2", login: "bob", displayName: "Bob Co-owner" }],
};

const spaces = [{ id: "s1", name: "General", slug: "general", readLevel: "PUBLIC", channels: [
  { id: "ch1", name: "Posts", slug: "posts", type: "FORUM" }, { id: "ch2", name: "Lounge", slug: "lounge", type: "CHAT" }] }];
const visitor = { member: false, owner: false, roles: [], permissions: [] };
const feed = [{ id: "p1", channelId: "ch1", era: 1, title: "Friday blitz", body: "Bring a clock", author: { displayName: "Ada Founder" } }];
const owner = { member: true, owner: true, roles: [{ name: "Owner" }, { name: "Member" }], permissions: ["CLUB_SETTINGS_MANAGE", "MEMBER_APPROVE"] };

/** The API answers per path, like the backend: who I am, the club, its member summary, my membership. */
function backend(club: object | ApiError, membership: object = visitor) {
  vi.mocked(api.GET).mockImplementation(((path: string) => {
    if (path === "/api/me") return Promise.resolve({ data: { id: "u9", login: "student", admin: false } });
    if (path === "/api/clubs/{idOrSlug}") return club instanceof ApiError ? Promise.reject(club) : Promise.resolve({ data: club });
    if (path === "/api/clubs/{clubId}/member-summary") return Promise.resolve({ data: summary });
    if (path === "/api/clubs/{clubId}/membership/me") return Promise.resolve({ data: membership });
    if (path === "/api/clubs/{clubId}/spaces") return Promise.resolve({ data: spaces });
    if (path === "/api/clubs/{clubId}/events") return Promise.resolve({ data: [] });          // upcoming events (E11-S02)
    if (path === "/api/clubs/{clubId}/feed") return Promise.resolve({ data: { items: feed } });   // the club feed (E09-S05)
    if (path === "/api/reactions") return Promise.resolve({ data: [] });
    return Promise.reject(new Error(`unexpected GET ${path}`));
  }) as never);
}

function renderClubPage(path = "/c/chess-club") {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TestRouter url={path} path="/c/:slug" layouts={[<ClubLayout key="club" />]} routes={{
        "/c/:slug/channels": <ClubChannelsPage />,
        "/c/:slug/about": <ClubAboutPage />,
        "/c/:slug/s/:spaceSlug/:channelSlug": <p>the channel</p>,
      }}>
        <ClubHome />
      </TestRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("club page", () => {
  it("shows the header, the member count, a newcomer's introduction and the latest posts", async () => {
    backend(chess);
    renderClubPage();

    expect(await screen.findByRole("heading", { level: 1, name: "Chess Club" })).toBeTruthy();
    expect(screen.queryByText("Active")).toBeNull();   // only a club that isn't open shows its status
    expect(screen.getByText("Blitz on Fridays")).toBeTruthy();
    expect((await screen.findByRole("link", { name: "3 members" })).getAttribute("href")).toBe("/c/chess-club/members");
    expect((await screen.findByText("Welcome")).tagName).toBe("STRONG");                     // visitors meet the description

    const post = (await screen.findByRole("heading", { name: "Friday blitz" })).closest("li")!;   // the latest posts
    expect(within(post).getByRole("link", { name: "Posts" }).getAttribute("href")).toBe("/c/chess-club/s/general/posts");   // just the channel
  });

  it("shows a visitor the join button and the public tabs (E34-S04)", async () => {
    backend(chess);
    renderClubPage();

    expect(await screen.findByRole("button", { name: "Join club" })).toBeTruthy();
    const tabs = screen.getByRole("navigation", { name: "Club" });
    expect(within(tabs).getAllByRole("link").map((a) => a.textContent)).toEqual(["Home", "Channels", "Events", "About"]);
    expect(within(tabs).getByRole("link", { name: "Home" }).getAttribute("aria-current")).toBe("page");
    expect(screen.queryByRole("link", { name: "Club settings" })).toBeNull();
    const channels = await screen.findByRole("navigation", { name: "Spaces" });           // the laptop rail (E05-S01)
    expect(within(channels).getByRole("link", { name: "Posts" }).getAttribute("href")).toBe("/c/chess-club/s/general/posts");
  });

  it("shows an owner the member menu, the Goals tab and the settings gear", async () => {
    backend(chess, owner);
    renderClubPage();

    expect(await screen.findByRole("button", { name: /Member/ })).toBeTruthy();
    const tabs = screen.getByRole("navigation", { name: "Club" });
    expect((await within(tabs).findByRole("link", { name: "Goals" })).getAttribute("href")).toBe("/c/chess-club/goals");
    expect(screen.getByRole("link", { name: "Club settings" }).getAttribute("href")).toBe("/c/chess-club/settings");
  });

  it("lists the channels in their tab, and gives a channel a way back on phones", async () => {
    backend(chess);
    renderClubPage("/c/chess-club/channels");
    const list = await screen.findByRole("navigation", { name: "Spaces" });
    expect(within(list).getByRole("link", { name: "Lounge" }).getAttribute("href")).toBe("/c/chess-club/s/general/lounge");
    expect(within(screen.getByRole("navigation", { name: "Club" })).getByRole("link", { name: "Channels" }).getAttribute("aria-current")).toBe("page");
    cleanup();

    backend(chess);
    renderClubPage("/c/chess-club/s/general/lounge");
    expect((await screen.findByRole("link", { name: /Chess Club · Channels/ })).getAttribute("href")).toBe("/c/chess-club/channels");

    // #1855: a phone's chat page hides the club header, so the club's name stays its h1 for screen readers (sr-only)
    expect(screen.getAllByRole("heading", { level: 1, name: "Chess Club" }).some((h) => h.classList.contains("sr-only"))).toBe(true);
  });

  it("tells what the club is and who runs it under About", async () => {
    backend(chess);
    renderClubPage("/c/chess-club/about");
    expect((await screen.findByText("Welcome")).tagName).toBe("STRONG");
    expect(screen.getByText("#chess")).toBeTruthy();
    expect(await screen.findByText("Ada Founder")).toBeTruthy();
    expect(screen.getByText("@bob")).toBeTruthy();
    expect(screen.getByRole("link", { name: /^History/ }).getAttribute("href")).toBe("/c/chess-club/history");
  });

  it("lets the founder edit a club waiting for approval: its profile only (OC-1, #1475)", async () => {
    backend({ ...chess, status: "PENDING_APPROVAL", eras: [] }, owner);
    renderClubPage();
    const edit = await screen.findByRole("link", { name: "Edit your request" });
    expect(edit.getAttribute("href")).toBe("/c/chess-club/settings/profile");
    expect(screen.getByRole("link", { name: "Club settings" })).toBeTruthy();                 // the gear, for its founder
    cleanup();
    backend({ ...chess, status: "PENDING_APPROVAL", eras: [] }, visitor);
    renderClubPage();
    await screen.findByText("Waiting for approval");
    expect(screen.queryByRole("link", { name: "Edit your request" })).toBeNull();
  });

  it("lets the founder reach a pending club's profile with what the server really says: not a member yet (#1876, CL-1)", async () => {
    // membership/me before approval: no membership at all; the club's founderId is who's looking (/api/me says u9)
    backend({ ...chess, status: "PENDING_APPROVAL", founderId: "u9", eras: [] }, visitor);
    renderClubPage();
    const edit = await screen.findByRole("link", { name: "Edit your request" });
    expect(edit.getAttribute("href")).toBe("/c/chess-club/settings/profile");
    expect(screen.getByRole("link", { name: "Club settings" })).toBeTruthy();
    cleanup();
    backend({ ...chess, status: "PENDING_APPROVAL", founderId: "someone-else", eras: [] }, visitor);
    renderClubPage();
    await screen.findByText("Waiting for approval");
    expect(screen.queryByRole("link", { name: "Edit your request" })).toBeNull();
  });

  it("tells the founder that a new club is waiting for approval", async () => {
    backend({ ...chess, status: "PENDING_APPROVAL", eras: [] });
    renderClubPage();

    expect(await screen.findByText("Waiting for approval")).toBeTruthy();
    expect(screen.getByText("Pending approval")).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "Club" })).toBeNull();   // nothing to browse yet
    expect(screen.queryByText("No posts yet")).toBeNull();
  });

  it("shows why a request was rejected", async () => {
    backend({ ...chess, status: "REJECTED", reviewNote: "Same as the Chess Society", eras: [] });
    renderClubPage();

    expect(await screen.findByText("This request was rejected")).toBeTruthy();
    expect(screen.getByText("Same as the Chess Society")).toBeTruthy();
  });

  it("shows an archived club read-only: banner, no join button, no settings; its member can still leave (CM2-7)", async () => {
    backend({
      ...chess, status: "ARCHIVED", reviewNote: "Inactive for a year.",
      eras: [{ number: 1, startedAt: "2026-10-18T10:00:00Z", startReason: "APPROVED", endedAt: "2026-10-19T10:00:00Z", endReason: "Inactive for a year." }],
    }, owner);
    renderClubPage();

    expect(await screen.findByText("This club is archived since Mon 19 Oct")).toBeTruthy();
    expect(screen.getByText("Inactive for a year.")).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Ask to revive…" })).toBeTruthy();   // P648-1: loads into the notice
    expect(screen.getByText("Archived")).toBeTruthy();
    expect(await within(screen.getByRole("navigation", { name: "Club" })).findByRole("link", { name: "Goals" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Club settings" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Join/ })).toBeNull();
    expect(await screen.findByRole("button", { name: /Member/ })).toBeTruthy();            // #1206: the menu with Leave club stays
  });

  it("says when a club does not exist", async () => {
    backend(new ApiError(404, { status: 404, code: "CLUB_NOT_FOUND" }));
    renderClubPage();

    expect(await screen.findByText("This page isn't available.")).toBeTruthy();       // UXW-69: the one page
    expect(document.body.textContent).not.toMatch(/does not exist|waiting for approval/);   // AP-1: nothing shows through
    expect(screen.getByRole("link", { name: "Browse clubs" }).getAttribute("href")).toBe("/clubs");
  });
});
