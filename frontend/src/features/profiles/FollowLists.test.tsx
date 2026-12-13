import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FollowCounts, FollowPrivacyForm } from "@/features/friends";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { FollowersPage } from "./FollowListPage";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), PUT: vi.fn(), DELETE: vi.fn() }, csrfHeader: () => ({ "X-XSRF-TOKEN": "t" }) }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
vi.mock("@/features/auth", () => ({ useMe: () => ({ data: { id: "me", login: "ana" } }) }));

const ana = { id: "me", login: "ana", displayName: "Ana Lopes" };
const rui = { id: "rui", login: "rui", displayName: "Rui Costa", label: "STAFF" };
const vera = { id: "vera", login: "vera", displayName: "Vera" };

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function routeGets(list: unknown) {
  vi.mocked(api.GET).mockImplementation(async (path: string) => {
    if (path === "/api/users/by-login/{login}/profile") return { data: { person: ana } } as never;
    if (path === "/api/users/{userId}/followers") {
      if (list instanceof Error) throw list;
      return { data: list } as never;
    }
    return { data: {} } as never;
  });
}

function renderFollowers() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TestRouter url="/u/ana/followers" path="/u/:login/followers"><FollowersPage /></TestRouter>
    </QueryClientProvider>,
  );
}

describe("follower lists (E42-S07, E42-S08)", () => {
  it("lists my followers with Follows you, labels, and Remove follower that only happens when the toast goes", async () => {
    routeGets({ total: 2, items: [{ person: rui, followsMe: true, followedByMe: false }, { person: vera, followsMe: true, followedByMe: true }] });
    vi.mocked(api.DELETE).mockResolvedValue({} as never);
    renderFollowers();
    const list = await screen.findByRole("list", { name: "Followers" });
    expect(within(list).getAllByText("Follows you")).toHaveLength(4);                         // 2 people; line 1 from sm up, line 2 on phones
    expect(within(list).getByRole("button", { name: "Follow Rui Costa" })).toBeTruthy();
    expect(within(list).getByRole("button", { name: "Unfollow Vera" })).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Search this list" })).toBeNull();             // 2 people: no search

    fireEvent.click(within(list).getByRole("button", { name: "More for Rui Costa" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Remove follower" }));
    expect(screen.queryByText("Rui Costa")).toBeNull();
    expect(api.DELETE).not.toHaveBeenCalled();
    const options = vi.mocked(toast).mock.calls[0]![1] as unknown as { onAutoClose: () => void };
    options.onAutoClose();
    await waitFor(() => expect(api.DELETE).toHaveBeenCalledWith("/api/me/followers/{userId}", { params: { path: { userId: "rui" } } }));
  });

  it("Undo brings the follower back without removing them", async () => {
    routeGets({ total: 1, items: [{ person: rui, followsMe: true }] });
    renderFollowers();
    fireEvent.click(await screen.findByRole("button", { name: "More for Rui Costa" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Remove follower" }));
    const options = vi.mocked(toast).mock.calls[0]![1] as unknown as { action: { onClick: () => void }; onDismiss: () => void };
    options.action.onClick();
    options.onDismiss();
    expect(await screen.findByText("Rui Costa")).toBeTruthy();
    expect(api.DELETE).not.toHaveBeenCalled();
  });

  it("a removal still waiting for its toast is sent at once when the page goes away", async () => {
    routeGets({ total: 1, items: [{ person: rui, followsMe: true }] });
    const sent = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", sent);
    renderFollowers();
    fireEvent.click(await screen.findByRole("button", { name: "More for Rui Costa" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Remove follower" }));
    window.dispatchEvent(new Event("pagehide"));
    expect(sent).toHaveBeenCalledWith("/api/me/followers/rui", expect.objectContaining({ method: "DELETE", keepalive: true, headers: { "X-XSRF-TOKEN": "t" } }));
    const options = vi.mocked(toast).mock.calls[0]![1] as unknown as { onAutoClose: () => void };
    options.onAutoClose();                                                                      // already sent: not again
    cleanup();
    expect(sent).toHaveBeenCalledTimes(1);
    expect(api.DELETE).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("the tabs mark the open list", async () => {
    routeGets({ total: 0, items: [] });
    renderFollowers();
    expect((await screen.findByRole("link", { name: "Followers" })).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("link", { name: "Following" }).getAttribute("aria-current")).toBeNull();
  });

  it("says when a list is private, and when mine is empty", async () => {
    routeGets(new ApiError(403, { status: 403, code: "FOLLOW_LISTS_PRIVATE" }));
    renderFollowers();
    expect(await screen.findByText("Ana Lopes keeps this list private.")).toBeTruthy();
    cleanup();
    routeGets({ total: 0, items: [] });
    renderFollowers();
    expect(await screen.findByText("No followers yet.")).toBeTruthy();
    expect(screen.getByText("When people follow you, they'll show up here.")).toBeTruthy();
  });

  it("counts link to the lists, and don't show at all when the lists are hidden", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { followers: 12, following: 3, listsVisible: true } } as never);
    const client = new QueryClient();
    const { unmount } = render(<QueryClientProvider client={client}><TestRouter><FollowCounts userId="u" login="ana" /></TestRouter></QueryClientProvider>);
    expect((await screen.findByRole("link", { name: /12 followers/ })).getAttribute("href")).toBe("/u/ana/followers");
    expect(screen.getByRole("link", { name: /3 following/ }).getAttribute("href")).toBe("/u/ana/following");
    unmount();
    vi.mocked(api.GET).mockResolvedValue({ data: { followers: null, following: null, listsVisible: false } } as never);
    render(<QueryClientProvider client={new QueryClient()}><TestRouter><FollowCounts userId="v" login="vera" /></TestRouter></QueryClientProvider>);
    await waitFor(() => expect(api.GET).toHaveBeenCalledTimes(2));
    expect(screen.queryByText(/followers/)).toBeNull();
  });

  it("the setting saves who can see my lists", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { visibility: "EVERYONE" } } as never);
    vi.mocked(api.PUT).mockResolvedValue({ data: { visibility: "ONLY_ME" } } as never);
    render(<QueryClientProvider client={new QueryClient()}><TestRouter><FollowPrivacyForm login="ana" /></TestRouter></QueryClientProvider>);
    // R7B-25: a radio group named by its label, saved when changed, with "Saved." (SM-2)
    expect(await screen.findByRole("radiogroup", { name: "Who can see my followers and who I follow" })).toBeTruthy();
    await waitFor(() => expect(screen.getByRole("radio", { name: "Everyone" }).getAttribute("aria-checked")).toBe("true"));
    fireEvent.click(screen.getByRole("radio", { name: "Only me" }));
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/me/follow-privacy", { body: { visibility: "ONLY_ME" } }));
    expect(await screen.findByText("Saved.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "See your followers" }).getAttribute("href")).toBe("/u/ana/followers");
  });
});
