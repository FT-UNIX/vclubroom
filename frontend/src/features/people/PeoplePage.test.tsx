import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { PeoplePage } from "./PeoplePage";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn(), PUT: vi.fn(), DELETE: vi.fn() } }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

const person = (login: string, displayName: string) => ({ id: `u-${login}`, login, displayName });
const carol = person("carol", "Carol Silva"), dave = person("dave", "Dave Costa"), tomas = person("tomas", "Tomás Reis");
const alice = person("alice", "Alice Martins"), joao = person("joao", "João Lima");

function backend(answers: Record<string, unknown>) {
  vi.mocked(api.GET).mockImplementation(((path: string, init?: { params?: { path?: { login?: string } } }) => {
    if (path === "/api/users/by-login/{login}/profile") return Promise.resolve({ data: answers[`profile:${init?.params?.path?.login}`] });
    return Promise.resolve({ data: answers[path] });
  }) as never);
  for (const m of [api.POST, api.PUT, api.DELETE]) vi.mocked(m).mockResolvedValue({ data: {} } as never);
}

function renderAt(path: string) {
  const router = createMemoryRouter([{ path: "/people/:tab?", element: <PeoplePage /> }, { path: "/messages/:id", element: <p>opened</p> }], { initialEntries: [path] });
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RouterProvider router={router} /></QueryClientProvider>);
}

const requests = { received: [{ id: "r1", person: alice, sentAt: "2026-12-07T10:00:00Z" }], sent: [{ id: "r2", person: joao, sentAt: "2026-12-06T10:00:00Z" }] };

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("People (E59-S01)", () => {
  it("lists friends online first, with their status, and counts them and the requests in the tabs", async () => {
    backend({
      "/api/me/friends": [{ person: tomas }, { person: carol }, { person: dave }],
      "/api/presence": [{ userId: "u-carol", state: "ONLINE", emoji: "🎨", text: "Pixel art jam tonight" }, { userId: "u-dave", state: "BUSY" }],
      "/api/me/friend-requests": requests,
    });
    renderAt("/people");
    const online = await screen.findByRole("region", { name: "Online · 2" });
    expect(within(online).getAllByRole("listitem").map((li) => within(li).getAllByRole("link")[0]!.textContent)).toEqual(["Carol Silva", "Dave Costa"]);
    expect(online.textContent).toContain("Pixel art jam tonight");
    expect(within(screen.getByRole("region", { name: "Offline · 1" })).getByText("Tomás Reis")).toBeTruthy();
    const tabs = screen.getByRole("navigation", { name: "People" });
    expect(within(tabs).getByRole("link", { name: /^Friends/ }).textContent).toBe("Friends3");
    expect(within(tabs).getByRole("link", { name: "Requests, 1 for you" })).toBeTruthy();
    expect(screen.queryByRole("searchbox")).toBeNull();                                    // fewer than 10 friends
  });

  it("messages a friend, and removes one after asking", async () => {
    backend({ "/api/me/friends": [{ person: carol }], "/api/presence": [], "/api/me/friend-requests": { received: [], sent: [] } });
    vi.mocked(api.POST).mockResolvedValue({ data: { id: "c9" } } as never);
    renderAt("/people");
    fireEvent.click((await screen.findAllByRole("button", { name: "Message Carol Silva" }))[0]!);
    expect(await screen.findByText("opened")).toBeTruthy();
    expect(api.POST).toHaveBeenCalledWith("/api/conversations", { body: { userIds: ["u-carol"], title: undefined } });
  });

  it("asks before removing a friend", async () => {
    backend({ "/api/me/friends": [{ person: carol }], "/api/presence": [], "/api/me/friend-requests": { received: [], sent: [] } });
    renderAt("/people");
    fireEvent.click(await screen.findByRole("button", { name: "More for Carol Silva" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Remove friend" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Remove friend" }));
    await waitFor(() => expect(api.DELETE).toHaveBeenCalledWith("/api/me/friends/{userId}", { params: { path: { userId: "u-carol" } } }));
  });

  it("shows requests for me with the clubs we share, and the ones I sent", async () => {
    backend({
      "/api/me/friends": [], "/api/presence": [], "/api/me/friend-requests": requests,
      "profile:alice": { person: alice, clubs: [{ id: "k1", name: "Chess Club", shared: true }, { id: "k2", name: "Robot Lab", shared: true }, { id: "k3", name: "Choir", shared: false }] },
    });
    renderAt("/people/requests");
    const forYou = await screen.findByRole("region", { name: "For you · 1" });
    expect(await within(forYou).findByText("In Chess Club and Robot Lab with you")).toBeTruthy();
    fireEvent.click(within(forYou).getByRole("button", { name: "Accept" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/me/friend-requests/{requestId}/accept", { params: { path: { requestId: "r1" } } }));
    const sent = screen.getByRole("region", { name: "You sent · 1" });
    fireEvent.click(within(sent).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(api.DELETE).toHaveBeenCalledWith("/api/me/friend-requests/{requestId}", { params: { path: { requestId: "r2" } } }));
  });

  it("searches from 10 friends", async () => {
    const many = Array.from({ length: 10 }, (_, i) => ({ person: person(`p${i}`, `Person ${i}`) }));
    backend({ "/api/me/friends": many, "/api/presence": [], "/api/me/friend-requests": { received: [], sent: [] } });
    renderAt("/people");
    fireEvent.change(await screen.findByRole("searchbox", { name: "Find a friend" }), { target: { value: "person 7" } });
    expect(within(screen.getByRole("region", { name: "Offline · 1" })).getByText("Person 7")).toBeTruthy();
  });
});

describe("People: following, followers and Discover (E59-S02)", () => {
  const me = person("bob", "Bob Ferreira");
  const base = { "/api/me": me, "/api/me/friends": [], "/api/presence": [], "/api/me/friend-requests": { received: [], sent: [] } };

  it("shows my own following and followers, counted in the tabs, with Follow back and Remove follower", async () => {
    backend({
      ...base,
      "/api/users/{userId}/follow": { following: 2, followers: 1 },
      "/api/users/{userId}/following": { items: [{ person: carol, followedByMe: true }, { person: dave, followedByMe: true, followsMe: true }], total: 2 },
      "/api/users/{userId}/followers": { items: [{ person: alice, followedByMe: false, followsMe: true }], total: 1 },
    });
    renderAt("/people/following");
    const following = await screen.findByRole("list", { name: "Following" });
    expect(within(following).getAllByRole("listitem")).toHaveLength(2);
    expect(within(following).getAllByText("Follows you").length).toBeGreaterThan(0);     // twice in the DOM: line 1 from sm up, line 2 on phones
    const tabs = screen.getByRole("navigation", { name: "People" });
    expect(within(tabs).getByRole("link", { name: /^Following/ }).textContent).toBe("Following2");
    expect(within(tabs).getByRole("link", { name: /^Following/ }).getAttribute("aria-current")).toBe("page");
    expect(within(tabs).getByRole("link", { name: /^Followers/ }).textContent).toBe("Followers1");
    fireEvent.click(within(tabs).getByRole("link", { name: /^Followers/ }));
    const followers = await screen.findByRole("list", { name: "Followers" });
    expect(within(followers).getByRole("button", { name: "Follow Alice Martins" })).toBeTruthy();
    expect(within(followers).getByRole("button", { name: "More for Alice Martins" })).toBeTruthy();   // Remove follower: mine
    expect(api.GET).toHaveBeenCalledWith("/api/users/{userId}/followers", expect.objectContaining({ params: expect.objectContaining({ path: { userId: "u-bob" } }) }));
  });

  it("finds people in Discover: who's around now, and a search", async () => {
    backend({ ...base, "/api/presence/active": [{ person: carol, presence: { userId: "u-carol", state: "ONLINE" } }],
              "/api/users/{userId}/follow": { followers: 0, following: 1, followedByMe: true } });
    renderAt("/people/discover");
    const active = await screen.findByRole("list", { name: "Active now" });
    expect(within(active).getByText("Carol Silva")).toBeTruthy();
    expect(within(active).getByText("Online")).toBeTruthy();                                // presence on line 2
    expect(await within(active).findByRole("button", { name: "Unfollow Carol Silva" })).toBeTruthy();   // I follow her: Following
    expect(screen.getByRole("textbox", { name: "Find people" })).toBeTruthy();
    expect(document.title).toContain("Discover");
  });

  it("points an empty friends list at Discover, and an unknown tab falls back to Friends", async () => {
    backend(base);
    renderAt("/people/nonsense");
    expect(await screen.findByText("No friends yet")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Find people" }).getAttribute("href")).toBe("/people/discover");
    expect(screen.getByText("Your friends, requests and the people you follow.")).toBeTruthy();
  });
});

describe("People inside Community on a phone (E59-S03)", () => {
  it("carries Community's People · Posts chips, People current with the waiting requests counted", async () => {
    backend({ "/api/me/friends": [], "/api/me/friend-requests": requests });
    renderAt("/people/requests");
    const sections = screen.getByRole("navigation", { name: "Community" });
    const people = await within(sections).findByRole("link", { name: "People, 1 request" });
    expect(people.getAttribute("href")).toBe("/people");
    expect(people.getAttribute("aria-current")).toBe("page");
    expect(within(sections).getByRole("link", { name: "Posts" }).getAttribute("href")).toBe("/community");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("CommunityPeople");   // Community on a phone, People from sm up
  });
});
