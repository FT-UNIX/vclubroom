import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { FriendButton } from "./FriendButton";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn(), DELETE: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function renderWith(friendship: object) {
  vi.mocked(api.GET).mockResolvedValue({ data: friendship } as never);
  vi.mocked(api.POST).mockResolvedValue({} as never);
  vi.mocked(api.DELETE).mockResolvedValue({} as never);
  render(<QueryClientProvider client={new QueryClient()}><FriendButton userId="u-bob" name="Bob" /></QueryClientProvider>);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("FriendButton (E26-S01)", () => {
  it("sends a request to someone I'm not friends with", async () => {
    renderWith({ status: "NONE" });
    fireEvent.click(await screen.findByRole("button", { name: "Add friend" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/me/friend-requests", { body: { userId: "u-bob" } }));
  });

  it("stays focusable while it works, then puts focus on what replaced it (GP2-4, #1810)", async () => {
    let answer = { status: "NONE" };
    vi.mocked(api.GET).mockImplementation((() => Promise.resolve({ data: answer })) as never);
    let finish!: () => void;
    vi.mocked(api.POST).mockReturnValue(new Promise((resolve) => { finish = () => resolve({} as never); }) as never);
    render(<QueryClientProvider client={new QueryClient()}><FriendButton userId="u-bob" name="Bob" /></QueryClientProvider>);
    const add = await screen.findByRole("button", { name: "Add friend" });
    add.focus();
    fireEvent.click(add);
    await waitFor(() => expect(add.getAttribute("aria-busy")).toBe("true"));
    expect((add as HTMLButtonElement).disabled).toBe(false);                     // PT-30: busy, not disabled
    answer = { status: "REQUESTED", requestId: "r1" } as typeof answer;
    add.blur();                                                                   // the button leaves with its focus
    finish();
    const requested = await screen.findByRole("button", { name: "Requested · Cancel the friend request" });
    await waitFor(() => expect(document.activeElement).toBe(requested));
  });

  it("cancels a request I sent", async () => {
    renderWith({ status: "REQUESTED", requestId: "r1" });
    fireEvent.click(await screen.findByRole("button", { name: /Requested/ }));
    await waitFor(() => expect(api.DELETE).toHaveBeenCalledWith("/api/me/friend-requests/{requestId}", { params: { path: { requestId: "r1" } } }));
  });

  it("accepts or declines a request I received", async () => {
    renderWith({ status: "RECEIVED", requestId: "r2" });
    fireEvent.click(await screen.findByRole("button", { name: "Decline" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/me/friend-requests/{requestId}/decline", { params: { path: { requestId: "r2" } } }));
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/me/friend-requests/{requestId}/accept", { params: { path: { requestId: "r2" } } }));
  });

  it("removes a friend only after a confirmation, in People's words (FB-1)", async () => {
    renderWith({ status: "FRIENDS" });
    fireEvent.click(await screen.findByRole("button", { name: "Friends" }));
    expect(api.DELETE).not.toHaveBeenCalled();
    expect(await screen.findByRole("heading", { name: /as a friend\?$/ })).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Remove friend" }));
    await waitFor(() => expect(api.DELETE).toHaveBeenCalledWith("/api/me/friends/{userId}", { params: { path: { userId: "u-bob" } } }));
  });

  it("shows nothing until it knows", () => {
    renderWith({});
    expect(screen.queryByRole("button")).toBeNull();
  });
});
