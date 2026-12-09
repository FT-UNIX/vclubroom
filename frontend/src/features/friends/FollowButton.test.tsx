import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { api } from "@/shared/api/client";
import { FollowButton, FollowCounts } from "./FollowButton";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), PUT: vi.fn(), DELETE: vi.fn() } }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("FollowButton (E32-S07)", () => {
  it("follows, then shows Following with the new count", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { followers: 1, following: 0, followedByMe: false } } as never);
    vi.mocked(api.PUT).mockResolvedValue({ data: { followers: 2, following: 0, followedByMe: true } } as never);
    render(<QueryClientProvider client={new QueryClient()}><TestRouter><FollowButton userId="u1" name="Ana" /><FollowCounts userId="u1" login="ana" /></TestRouter></QueryClientProvider>);
    expect((await screen.findByText(/follower/)).textContent).toContain("1 follower");
    fireEvent.click(await screen.findByRole("button", { name: "Follow Ana" }));
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/users/{userId}/follow", { params: { path: { userId: "u1" } } }));
    expect(await screen.findByRole("button", { name: "Unfollow Ana" })).toBeTruthy();
    expect(screen.getByText(/followers/).textContent).toContain("2 followers");
  });

  it("reads apart from Follow when following, and unfollowing offers Undo (E59-S02)", async () => {
    vi.mocked(api.DELETE).mockResolvedValue({ data: { followers: 0, following: 0, followedByMe: false } } as never);
    vi.mocked(api.PUT).mockResolvedValue({ data: { followers: 1, following: 0, followedByMe: true } } as never);
    render(<QueryClientProvider client={new QueryClient()}><TestRouter><FollowButton userId="u1" name="Ana" following /></TestRouter></QueryClientProvider>);
    const button = screen.getByRole("button", { name: "Unfollow Ana" });                 // known by the list: nothing fetched
    expect(api.GET).not.toHaveBeenCalled();
    expect(button.textContent).toContain("Following");
    expect(button.className).toContain("min-w-28");
    fireEvent.click(button);
    await waitFor(() => expect(toast).toHaveBeenCalledWith("Unfollowed Ana.", expect.objectContaining({ action: expect.objectContaining({ label: "Undo" }) })));
    const follow = await screen.findByRole("button", { name: "Follow Ana" });
    expect(follow.className).toContain("min-w-28");
    (vi.mocked(toast).mock.calls[0]![1]!.action as unknown as { onClick: () => void }).onClick();   // Undo follows again
    await waitFor(() => expect(api.PUT).toHaveBeenCalled());
    expect(await screen.findByRole("button", { name: "Unfollow Ana" })).toBeTruthy();
  });
});
