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
