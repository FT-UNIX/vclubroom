import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { RemoveFriendDialog } from "./RemoveFriendDialog";

vi.mock("@/shared/api/client", () => ({ api: { DELETE: vi.fn(async () => ({})), POST: vi.fn(async () => ({})), GET: vi.fn(async () => ({ data: [] })) } }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("removing a friend (PF-1, #1671)", () => {
  it("asks once, in the shared words, never Unfriend, and says it's done", async () => {
    const onClose = vi.fn();
    render(<QueryClientProvider client={new QueryClient()}><RemoveFriendDialog userId="u2" name="Rui" open onClose={onClose} /></QueryClientProvider>);
    expect(screen.getByRole("heading", { name: "Remove Rui as a friend?" })).toBeTruthy();
    expect(screen.getByText("You'll no longer be friends. They aren't told, and either of you can send a new request later.")).toBeTruthy();
    expect(screen.queryByText(/Unfriend/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Remove friend" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("You and Rui are no longer friends."));
    expect(vi.mocked(api.DELETE).mock.calls.length + vi.mocked(api.POST).mock.calls.length).toBeGreaterThan(0);
  });
});
