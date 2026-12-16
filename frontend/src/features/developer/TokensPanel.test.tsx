import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDateClock } from "@/shared/lib/dates";
import { api } from "@/shared/api/client";
import { TokensPanel } from "./TokensPanel";
import { TestRouter } from "@/shared/navigation/testing";

beforeEach(() => setDateClock(() => new Date("2026-12-14T12:00:00Z")));   // PT-28: "this year" is 2026 here
afterEach(() => setDateClock(null));

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn(), DELETE: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const TOKEN = "vcr_pat_k3yVa1ue0nlyOnce";
const backup = { id: "t-1", name: "Backup script", scopes: ["profile:read", "forum:read", "forum:write"], lastFour: "a1b2",
  createdAt: "2026-10-01T10:00:00Z", expiresAt: "2026-12-01T10:00:00Z", lastUsedAt: "2026-10-29T18:30:00Z", expired: false };
const bot = { id: "t-2", name: "Discord bot", scopes: ["events:read"], lastFour: "c3d4", createdAt: "2026-10-02T10:00:00Z", expired: false };
const old = { id: "t-3", name: "Old", scopes: ["chat:read"], lastFour: "e5f6", createdAt: "2026-09-01T10:00:00Z",
  expiresAt: "2026-10-01T10:00:00Z", expired: true };

function renderPanel(tokens: object[]) {
  vi.mocked(api.GET).mockResolvedValue({ data: tokens } as never);
  vi.mocked(api.POST).mockImplementation(((_path: string, { body }: { body: { name: string; scopes: string[] } }) =>
    Promise.resolve({ data: { token: TOKEN, details: { id: "t-new", name: body.name, scopes: body.scopes, lastFour: "Once", expired: false } } })) as never);
  vi.mocked(api.DELETE).mockResolvedValue({} as never);
  render(<QueryClientProvider client={new QueryClient()}><TestRouter url="/settings/developer"><TokensPanel /></TestRouter></QueryClientProvider>);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("TokensPanel", () => {
  it("lists each token's scopes, expiry and last use, without its value", async () => {
    renderPanel([backup, bot, old]);

    await screen.findByText("Backup script", {}, { timeout: 3000 });
    const list = screen.getByRole("list", { name: "Your tokens" });
    const [first, second, third] = within(list).getAllByRole("listitem");
    expect(first.textContent).toContain("vcr_pat_…a1b2");
    expect(first.textContent).toContain("Profile: read · Forum: read, write");
    expect(first.textContent).toContain("Expires Tue 1 Dec");
    expect(first.textContent).toContain("Last used Thu 29 Oct");
    expect(within(second).getByText("Never expires")).toBeTruthy();
    expect(second.textContent).toContain("Never used");
    expect(within(third).getByText("Expired")).toBeTruthy();
  });

  it("creates a token that expires in 30 days by default, and shows its value once, focused (#1140)", async () => {
    renderPanel([]);
    fireEvent.click(await screen.findByRole("button", { name: /New token/ }, { timeout: 3000 }));
    const dialog = await screen.findByRole("dialog");
    const create = within(dialog).getByRole("button", { name: "Create token" }) as HTMLButtonElement;
    fireEvent.click(create);                                                          // #1702: says what's missing at the fields
    expect(within(dialog).getByText("Give the token a name.")).toBeTruthy();                    // DC-1 (P1140-1)
    expect(within(dialog).getByText("Tick at least one scope.")).toBeTruthy();
    expect(within(dialog).getByPlaceholderText("What uses it, like My Discord bot")).toBeTruthy();
    expect(within(dialog).queryByRole("radio", { name: "Never" })).toBeNull();                  // #1140: tokens expire
    expect(within(dialog).getByRole("radio", { name: "30 days" }).getAttribute("aria-checked")).toBe("true");

    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "  Discord bot " } });
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "Events: write" }));                 // ticks read too
    expect(within(dialog).getByRole("checkbox", { name: "Events: read" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(create);

    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/me/tokens",
      { body: { name: "Discord bot", scopes: ["events:write", "events:read"], expiresAt: expect.any(String) } }));
    const sent = (vi.mocked(api.POST).mock.calls[0]![1] as { body: { expiresAt: string } }).body.expiresAt;
    expect(Math.round((Date.parse(sent) - Date.now()) / 86_400_000)).toBe(30);
    const field = (await screen.findByLabelText("New token")) as HTMLInputElement;
    expect(field.value).toBe(TOKEN);
    await waitFor(() => expect(document.activeElement).toBe(field));                          // DT-2
    expect(screen.getByText(/Copy it now: it won't be shown again/)).toBeTruthy();
  });

  it("brings the expiry date into view when A date is chosen, not under the dialog's footer (DF-6, #1815)", async () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    try {
      renderPanel([]);
      fireEvent.click(await screen.findByRole("button", { name: /New token/ }, { timeout: 3000 }));
      const dialog = await screen.findByRole("dialog");
      expect(scrolled).not.toHaveBeenCalled();
      fireEvent.click(within(dialog).getByRole("radio", { name: "A date" }));
      await waitFor(() => expect(scrolled).toHaveBeenCalledWith({ block: "nearest" }));
      expect(scrolled.mock.contexts[0]).toBe(within(dialog).getByLabelText("Expiry date"));
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it("stops at five active tokens; expired ones don't count", async () => {
    const five = [1, 2, 3, 4, 5].map((n) => ({ ...bot, id: `t-${n}`, name: `Token ${n}` }));
    renderPanel([...five, old]);

    await screen.findByText("Token 5", {}, { timeout: 3000 });
    // SR-6 (#1800, PT-30): still in the tab order, tied to why, and a press opens nothing
    const button = screen.getByRole("button", { name: /New token/ }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(document.getElementById(button.getAttribute("aria-describedby")!)?.textContent).toBe("You have 5 tokens. Revoke one to make another.");
    button.focus();
    fireEvent.click(button);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(button);                 // focus stays, so its description (why) is read
  });

  it("revokes a token after confirming", async () => {
    renderPanel([backup]);
    fireEvent.click(await screen.findByRole("button", { name: "Revoke…" }, { timeout: 3000 }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Revoke" }));

    await waitFor(() => expect(api.DELETE).toHaveBeenCalledWith("/api/me/tokens/{tokenId}", { params: { path: { tokenId: "t-1" } } }));
  });
});
