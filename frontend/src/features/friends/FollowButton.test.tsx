import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { FollowButton, FollowCounts } from "./FollowButton";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), PUT: vi.fn(), DELETE: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("FollowButton (E32-S07)", () => {
  it("follows, then shows Following with the new count", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { followers: 1, following: 0, followedByMe: false } } as never);
    vi.mocked(api.PUT).mockResolvedValue({ data: { followers: 2, following: 0, followedByMe: true } } as never);
    render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><FollowButton userId="u1" name="Ana" /><FollowCounts userId="u1" login="ana" /></MemoryRouter></QueryClientProvider>);
    expect((await screen.findByText(/follower/)).textContent).toContain("1 follower");
    fireEvent.click(await screen.findByRole("button", { name: "Follow Ana" }));
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/users/{userId}/follow", { params: { path: { userId: "u1" } } }));
    expect(await screen.findByRole("button", { name: "Unfollow Ana" })).toBeTruthy();
    expect(screen.getByText(/followers/).textContent).toContain("2 followers");
  });
});
