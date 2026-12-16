import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { recordPath } from "@/shared/lib/previousPath";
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
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TestRouter url={path} path="/people/:tab?" routes={{ "/messages/:id": <p>opened</p> }}><PeoplePage /></TestRouter></QueryClientProvider>);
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
    fireEvent.click(await screen.findByRole("menuitem", { name: "Remove friend…" }));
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

  it("puts focus on the request now in an accepted one's place, and keeps Accept focusable while it works (GP2-4, #1810)", async () => {
    const answers: Record<string, unknown> = { "/api/me/friends": [], "/api/presence": [], "/api/me/friend-requests": requests };
    backend(answers);
    renderAt("/people/requests");
    const forYou = await screen.findByRole("region", { name: "For you · 1" });
    const accept = within(forYou).getByRole("button", { name: "Accept" });
    accept.focus();
    answers["/api/me/friend-requests"] = { received: [], sent: requests.sent };      // the server's next answer
    fireEvent.click(accept);
    expect((accept as HTMLButtonElement).disabled).toBe(false);                        // PT-30: busy, not disabled
    await waitFor(() => expect(screen.queryByRole("region", { name: "For you · 1" })).toBeNull());
    await waitFor(() => expect(document.activeElement?.closest("li")?.textContent).toContain("João Lima"));
  });

  it("puts focus on No friend requests when the last one is answered (GP2-4a, #1810)", async () => {
    const answers: Record<string, unknown> = { "/api/me/friends": [], "/api/presence": [], "/api/me/friend-requests": { received: requests.received, sent: [] } };
    backend(answers);
    renderAt("/people/requests");
    const accept = within(await screen.findByRole("region", { name: "For you · 1" })).getByRole("button", { name: "Accept" });
    accept.focus();
    answers["/api/me/friend-requests"] = { received: [], sent: [] };
    fireEvent.click(accept);
    const empty = await screen.findByRole("heading", { name: "No friend requests" });
    await waitFor(() => expect(document.activeElement).toBe(empty));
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
    expect(document.title).toContain("Find people");
  });

  it("points an empty friends list at Find people, and an unknown tab falls back to Friends", async () => {
    backend(base);
    renderAt("/people/nonsense");
    expect(await screen.findByText("No friends yet")).toBeTruthy();
    // the tab and the empty list's button are both "Find people" now (Discover's new name), and both go there
    const links = screen.getAllByRole("link", { name: "Find people" });
    expect(links).toHaveLength(2);
    for (const link of links) expect(link.getAttribute("href")).toBe("/people/discover");
    expect(screen.getByText("Your friends, requests and the people you follow.")).toBeTruthy();
  });
});

describe("People on a phone (PM-7, E59-S11)", () => {
  it("is People at every width, without Community's old chips", async () => {
    backend({ "/api/me/friends": [], "/api/me/friend-requests": requests });
    renderAt("/people/requests");
    expect((await screen.findByRole("heading", { level: 1 })).textContent).toBe("People");
    expect(screen.queryByRole("navigation", { name: "Community" })).toBeNull();
  });
});

describe("People's back button (PM-5, E59-S12)", () => {
  function renderWithMessages() {
    backend({ "/api/me/friends": [], "/api/me/friend-requests": requests });
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TestRouter url="/people/requests" path="/people/:tab?" routes={{ "/messages": <p>messages page</p> }}><PeoplePage /></TestRouter>
    </QueryClientProvider>);
  }

  it("goes to Messages when it didn't come from there (a notification, a link, a fresh load)", async () => {
    recordPath("/notifications");
    recordPath("/people/requests");
    renderWithMessages();
    fireEvent.click(screen.getByRole("button", { name: "Back to Messages" }));
    expect(await screen.findByText("messages page")).toBeTruthy();
  });

  it("goes back in the browser's history when Messages is the page before, so its scroll and data come back", () => {
    const back = vi.spyOn(window.history, "back").mockImplementation(() => {});
    recordPath("/messages");
    recordPath("/people/requests");
    renderWithMessages();
    fireEvent.click(screen.getByRole("button", { name: "Back to Messages" }));
    expect(back).toHaveBeenCalledOnce();
    back.mockRestore();
  });

  it("offers Block and Report on a friend request (PB-1)", async () => {
    backend({ "/api/me/friends": [], "/api/presence": [], "/api/me/friend-requests": requests, "/api/people/{login}/shared-clubs": { clubs: [] } });
    renderAt("/people/requests");
    fireEvent.click(await screen.findByRole("button", { name: /^More for / }));
    expect(await screen.findByRole("menuitem", { name: /^Block .*…$/ })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: /^Report .*…$/ })).toBeTruthy();
  });
});
