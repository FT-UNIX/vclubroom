import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { toast } from "sonner";
import { InviteLinksPage } from "./InviteLinksPage";
import { choose, optionsOf } from "@/shared/ui/selectTesting";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn(), DELETE: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const links = [
  { id: "l1", createdBy: { displayName: "Ada" }, createdAt: "2026-11-28T10:00:00Z", expiresAt: "2026-12-05T10:00:00Z", maxUses: 10, uses: 3, state: "ACTIVE" },
  { id: "l2", createdBy: { displayName: "Bob" }, createdAt: "2026-11-01T10:00:00Z", expiresAt: "2026-11-02T10:00:00Z", uses: 1, state: "EXPIRED" },
];

function renderPage() {
  vi.mocked(api.GET).mockResolvedValue({ data: links } as never);
  vi.mocked(api.POST).mockResolvedValue({ data: { path: "/invite/tok123", details: links[0] } } as never);
  vi.mocked(api.DELETE).mockResolvedValue({} as never);
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TestRouter path="/" outletContext={{ id: "c1" }}><InviteLinksPage /></TestRouter></QueryClientProvider>);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("InviteLinksPage", () => {
  it("a link Clubroom turned off to be safe says so on its row, without its maker or end (#1486)", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: [{ ...links[0], state: "REVOKED", turnedOffByClubroomAt: "2026-12-14T09:00:00Z" }] } as never);
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TestRouter path="/" outletContext={{ id: "c1" }}><InviteLinksPage /></TestRouter></QueryClientProvider>);
    expect(await screen.findByText("Turned off by Clubroom on 14 Dec, to be safe.")).toBeTruthy();
    expect(screen.queryByText(/^By /)).toBeNull();
  });

  it("makes a link with an allowed expiry and an optional limit, and shows it once", async () => {
    renderPage();
    await choose(await screen.findByRole("combobox", { name: "Works for" }), "1 day");
    fireEvent.change(screen.getByLabelText("Use limit (optional)"), { target: { value: "5" } });
    fireEvent.click(screen.getByRole("button", { name: "Make a link" }));

    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/clubs/{clubId}/invite-links",
      { params: { path: { clubId: "c1" } }, body: { expiresInHours: 24, maxUses: 5 } }));
    expect((await screen.findByLabelText("New invite link") as HTMLInputElement).value).toBe(`${window.location.origin}/invite/tok123`);
    expect(await optionsOf(screen.getByRole("combobox", { name: "Works for" }))).toEqual(["1 day", "7 days", "30 days"]);
  });

  it("refuses a use limit outside 1-1000", async () => {
    renderPage();
    const limit = await screen.findByLabelText("Use limit (optional)");
    fireEvent.change(limit, { target: { value: "0" } });
    const make = screen.getByRole("button", { name: "Make a link" });
    expect(make.hasAttribute("disabled")).toBe(false);                               // SR-2 (PT-30): pressable, says why
    fireEvent.click(make);
    expect(screen.getByText("Use a whole number from 1 to 1,000, or leave it empty.")).toBeTruthy();
    expect(document.activeElement).toBe(limit);
    expect(api.POST).not.toHaveBeenCalled();
  });

  it("lists the links with their uses, and revokes a working one after confirming", async () => {
    renderPage();
    const list = await screen.findByRole("list", { name: "Invite links" });
    const [working, expired] = within(list).getAllByRole("listitem");
    expect(within(working).getByText("3 of 10 uses")).toBeTruthy();
    expect(within(expired).getByText("Expired")).toBeTruthy();
    expect(within(expired).queryByRole("button", { name: "Turn off…" })).toBeNull();

    fireEvent.click(within(working).getByRole("button", { name: "Turn off…" }));
    const dialog = await screen.findByRole("dialog", { name: "Turn off this invite link?" });
    expect(within(dialog).getByText("People who have it can't use it to join any more. Anyone already in stays.")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Turn off" }));
    await waitFor(() => expect(api.DELETE).toHaveBeenCalledWith("/api/clubs/{clubId}/invite-links/{linkId}",
      { params: { path: { clubId: "c1", linkId: "l1" } } }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Invite link turned off."));
  });
});
