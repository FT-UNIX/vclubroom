import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { api } from "@/shared/api/client";
import { lastUndoToast } from "@/shared/ui/undoTesting";
import { BlockedContent } from "./BlockedContent";
import { BlockedPeople } from "./BlockedPeople";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), PUT: vi.fn(), DELETE: vi.fn() } }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

const blocks = [{ person: { id: "u-bob", login: "bob", displayName: "Bob" }, blockedAt: "2026-11-29T10:00:00Z" }];

function renderWith(ui: React.ReactNode) {
  vi.mocked(api.GET).mockResolvedValue({ data: blocks } as never);
  vi.mocked(api.DELETE).mockResolvedValue({} as never);
  render(<QueryClientProvider client={new QueryClient()}><TestRouter>{ui}</TestRouter></QueryClientProvider>);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("blocking (E25-S01)", () => {
  it("collapses what someone I blocked wrote, and shows it on request", async () => {
    renderWith(<><BlockedContent authorId="u-bob" kind="message"><p>rude words</p></BlockedContent>
      <BlockedContent authorId="u-ada" kind="message"><p>hello</p></BlockedContent></>);

    expect(await screen.findByText("A message from someone you blocked.")).toBeTruthy();
    expect(screen.queryByText("rude words")).toBeNull();
    expect(screen.getByText("hello")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show" }));
    expect(screen.getByText("rude words")).toBeTruthy();
  });

  it("lists the people I blocked; Unblock offers Undo, and unblocks when the toast goes (DC-2)", async () => {
    renderWith(<BlockedPeople />);
    expect((await screen.findByRole("link", { name: "Bob" })).getAttribute("href")).toBe("/u/bob");
    fireEvent.click(screen.getByRole("button", { name: "Unblock" }));
    expect(toast).toHaveBeenCalledWith("You unblocked Bob.", expect.objectContaining({ action: expect.objectContaining({ label: "Undo" }) }));
    expect(screen.queryByRole("link", { name: "Bob" })).toBeNull();
    expect(api.DELETE).not.toHaveBeenCalled();
    lastUndoToast(toast).undo();                                                          // Undo: back, nothing sent
    expect(await screen.findByRole("link", { name: "Bob" })).toBeTruthy();
    expect(api.DELETE).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Unblock" }));
    lastUndoToast(toast).expire();
    await vi.waitFor(() => expect(api.DELETE).toHaveBeenCalledWith("/api/me/blocks/{userId}", { params: { path: { userId: "u-bob" } } }));
  });

  it("never says nobody is blocked while the list loads or after it fails (SP-1)", async () => {
    vi.mocked(api.GET).mockRejectedValue(new Error("down"));
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TestRouter><BlockedPeople /></TestRouter></QueryClientProvider>);
    expect(document.querySelector("[aria-busy=true]")).toBeTruthy();                   // loading: never "nobody"
    expect(await screen.findByText("Couldn't load your blocked people.")).toBeTruthy();
    expect(screen.queryByText(/You haven't blocked anyone/)).toBeNull();
    vi.mocked(api.GET).mockResolvedValue({ data: [] } as never);
    fireEvent.click(screen.getByRole("button", { name: /Try again/ }));
    expect(await screen.findByText(/You haven't blocked anyone/)).toBeTruthy();
  });
});
