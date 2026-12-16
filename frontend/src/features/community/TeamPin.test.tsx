import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { TeamPinLabel, TeamPinMenu } from "./TeamPin";
import type { CommunityPost } from "./api";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), PUT: vi.fn(), DELETE: vi.fn() } }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
let admin = true;
vi.mock("@/features/auth", () => ({ useMe: () => ({ data: { id: "a1", admin } }) }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  admin = true;
});

// G-14 (#1764): the team pins an admin's post
const post = { id: "p2", body: "Welcome week", author: { displayName: "Omar" }, authorIsAdmin: true } as CommunityPost;
const wrap = (ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);
const current = (pin: object | null) => vi.mocked(api.GET).mockResolvedValue({ data: pin } as never);

describe("the Clubroom team's pin, for admins (#1669)", () => {
  it("pins a post for 7 days with Undo, and isn't offered to members or on replies and reposts", async () => {
    current(null);
    vi.mocked(api.PUT).mockResolvedValue({ data: { postId: "p2", pinnedUntil: "2027-01-19T10:00:00Z", replaced: null } } as never);
    wrap(<TeamPinMenu post={post} isPost />);
    fireEvent.click(await screen.findByRole("button", { name: "More for Omar's post" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Pin to the top for 7 days" }));
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/admin/community/posts/{postId}/team-pin", { params: { path: { postId: "p2" } }, body: {} }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Pinned to the top until Tue 19 Jan 2027.",
      expect.objectContaining({ duration: 10_000, action: expect.objectContaining({ label: "Undo" }) })));
    cleanup();
    wrap(<TeamPinMenu post={post} isPost={false} />);
    expect(screen.queryByRole("button", { name: "More for Omar's post" })).toBeNull();
    cleanup();
    admin = false;
    wrap(<TeamPinMenu post={post} isPost />);
    expect(screen.queryByRole("button", { name: "More for Omar's post" })).toBeNull();
  });

  it("isn't offered on a removed post, which can't be pinned", () => {
    current(null);
    wrap(<TeamPinMenu post={{ ...post, removal: { removedBy: null, removedAt: "2026-12-14T15:30:00Z", reason: "Spam", note: null, purged: false } } as CommunityPost} isPost />);
    expect(screen.queryByRole("button", { name: "More for Omar's post" })).toBeNull();
  });

  it("asks before replacing another pin, naming whose post stops being pinned, and Undo puts that one back", async () => {
    current({ postId: "p1", pinnedUntil: "2027-01-12T10:00:00Z", author: { displayName: "Ana Silva" }, excerpt: "Kit list for Saturday…" });
    vi.mocked(api.PUT).mockResolvedValue({ data: { postId: "p2", pinnedUntil: "2027-01-19T10:00:00Z",
      replaced: { postId: "p1", pinnedUntil: "2027-01-12T10:00:00Z" } } } as never);
    wrap(<TeamPinMenu post={post} isPost />);
    fireEvent.click(await screen.findByRole("button", { name: "More for Omar's post" }));
    await waitFor(() => expect(api.GET).toHaveBeenCalled());
    fireEvent.click(await screen.findByRole("menuitem", { name: "Pin to the top for 7 days" }));
    const dialog = await screen.findByRole("alertdialog").catch(() => screen.findByRole("dialog"));
    expect(within(dialog).getByRole("heading", { name: "Replace the pinned post?" })).toBeTruthy();
    expect(within(dialog).getByText(/Ana Silva's post “Kit list for Saturday…” stops being pinned\. This post stays at the top until/)).toBeTruthy();
    expect(api.PUT).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Pin this one" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    const options = vi.mocked(toast.success).mock.calls[0]![1] as unknown as { action: { onClick: () => void } };
    options.action.onClick();
    await waitFor(() => expect(api.PUT).toHaveBeenLastCalledWith("/api/admin/community/posts/{postId}/team-pin",
      { params: { path: { postId: "p1" } }, body: { until: "2027-01-12T10:00:00Z" } }));
  });

  it("unpins the pinned post, with Undo, even another person's (G-14)", async () => {
    current({ postId: "p2", pinnedUntil: "2027-01-19T10:00:00Z", author: { displayName: "Omar" }, excerpt: "Welcome week" });
    vi.mocked(api.DELETE).mockResolvedValue({} as never);
    wrap(<TeamPinMenu post={{ ...post, authorIsAdmin: false }} isPost />);
    fireEvent.click(await screen.findByRole("button", { name: "More for Omar's post" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Unpin" }));
    await waitFor(() => expect(api.DELETE).toHaveBeenCalledWith("/api/admin/community/posts/{postId}/team-pin", { params: { path: { postId: "p2" } } }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Unpinned.", expect.objectContaining({ duration: 10_000 })));
  });
});

describe("whose post can be pinned (G-14, #1764)", () => {
  it("offers Pin on another admin's post, and nothing on a member's that isn't the pinned one", async () => {
    current({ postId: "p1", pinnedUntil: "2027-01-12T10:00:00Z", author: { displayName: "Ana Silva" }, excerpt: "Kit list" });
    wrap(<TeamPinMenu post={{ ...post, mine: false, authorIsAdmin: true }} isPost />);
    expect(await screen.findByRole("button", { name: "More for Omar's post" })).toBeTruthy();
    cleanup();
    wrap(<TeamPinMenu post={{ ...post, mine: false, authorIsAdmin: false }} isPost />);
    await waitFor(() => expect(api.GET).toHaveBeenCalled());
    await act(async () => { await new Promise((done) => setTimeout(done, 0)); });
    expect(screen.queryByRole("button", { name: "More for Omar's post" })).toBeNull();
  });

  it("says, in the screen's words, when the server refuses a post that isn't an admin's", async () => {
    current(null);
    vi.mocked(api.PUT).mockRejectedValue(new ApiError(409, { status: 409, code: "COMMUNITY_TEAM_PIN_ADMIN_POSTS_ONLY", detail: "x" }));
    wrap(<TeamPinMenu post={post} isPost />);
    fireEvent.click(await screen.findByRole("button", { name: "More for Omar's post" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Pin to the top for 7 days" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Only a Clubroom admin's post can be pinned for the team.", expect.anything()));
  });
});

describe("the pinned post's line (TP-1's seam)", () => {
  it("says it's from the Clubroom team once the feed sends teamPinnedUntil, with until when for admins only", () => {
    wrap(<TeamPinLabel post={post} />);
    expect(screen.queryByText(/From the Clubroom team/)).toBeNull();                // today's feed: no field, no line
    cleanup();
    const { container } = wrap(<TeamPinLabel post={{ ...post, teamPinnedUntil: "2027-01-19T10:00:00Z" } as CommunityPost} />);
    expect(screen.getByText("From the Clubroom team · until Tue 19 Jan 2027")).toBeTruthy();
    expect(container.textContent!.startsWith("Pinned, from the Clubroom team.")).toBe(true);           // P1669F-3: heard first
    expect(screen.getByText("From the Clubroom team · until Tue 19 Jan 2027").getAttribute("aria-hidden")).toBe("true");
    cleanup();
    admin = false;
    wrap(<TeamPinLabel post={{ ...post, teamPinnedUntil: "2027-01-19T10:00:00Z" } as CommunityPost} />);
    expect(screen.getByText("From the Clubroom team")).toBeTruthy();
  });

  it("drops the label and its until when the pin ends, without waiting for the feed (#1669)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const until = new Date(Date.now() + 60_000).toISOString();
    wrap(<TeamPinLabel post={{ ...post, teamPinnedUntil: until } as CommunityPost} />);
    expect(screen.getByText(/From the Clubroom team/)).toBeTruthy();
    await act(async () => { vi.advanceTimersByTime(61_000); });
    expect(screen.queryByText(/From the Clubroom team/)).toBeNull();
    vi.useRealTimers();
  });
});
