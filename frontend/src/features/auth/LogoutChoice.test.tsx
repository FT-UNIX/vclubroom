import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { TestRouter } from "@/shared/navigation/testing";
import { UserMenu } from "./UserMenu";
import type { Me } from "./useMe";
import { logout } from "./logout";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn(), PUT: vi.fn() } }));
vi.mock("./logout", () => ({ logout: vi.fn().mockResolvedValue(undefined) }));
vi.mock("./sessionEnd", () => ({ endSessionHere: vi.fn() }));

const me = { id: "u1", login: "ada", displayName: "Ada", admin: false, provider: "LOCAL" } as Me;

function renderMenu(otherDevices: number, laptop: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: laptop && query.includes("min-width"), addEventListener: () => {}, removeEventListener: () => {} }));
  const sessions = [{ id: "here", device: "Chrome", current: true }, ...Array.from({ length: otherDevices }, (_, i) => ({ id: `s${i}`, device: "Phone", current: false }))];
  vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({ data: path === "/api/me/sessions" ? sessions : path === "/api/me/status" ? { mode: "AUTO" } : undefined })) as never);
  vi.mocked(api.POST).mockResolvedValue({ data: { loggedOut: otherDevices } } as never);
  render(<QueryClientProvider client={new QueryClient()}><TestRouter url="/clubs"><UserMenu me={me} /></TestRouter></QueryClientProvider>);
}

async function pressLogOut() {
  fireEvent.click(screen.getByRole("button", { name: /^Account menu/ }));
  fireEvent.click(await screen.findByRole("menuitem", { name: /Log out/ }));
}

afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

describe("Log out (SD-1, UXM-26, #1188)", () => {
  it("on a laptop with no other devices, logs out at once", async () => {
    renderMenu(0, true);
    await pressLogOut();
    await waitFor(() => expect(logout).toHaveBeenCalled());
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("with other devices, offers Log out everywhere, which logs them out and then this one", async () => {
    renderMenu(2, true);
    await pressLogOut();
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("You're also logged in on 2 other devices.")).toBeTruthy();
    expect(document.getElementById(dialog.getAttribute("aria-describedby") ?? "")?.textContent).toContain("You're also logged in on 2 other devices.");
    expect(logout).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Log out everywhere" }));
    await waitFor(() => expect(logout).toHaveBeenCalled());
    expect(api.POST).toHaveBeenCalledWith("/api/me/sessions/log-out-others");
  });

  it("on a phone always asks first, even with no other devices", async () => {
    renderMenu(0, false);
    await pressLogOut();
    const sheet = await screen.findByRole("dialog");
    expect(within(sheet).getByText("Log out of Clubroom on this phone?")).toBeTruthy();
    // KB-2: a screen reader hears the line with the sheet's name
    expect(document.getElementById(sheet.getAttribute("aria-describedby") ?? "")?.textContent).toContain("Log out of Clubroom on this phone?");
    expect(within(sheet).queryByRole("button", { name: "Log out everywhere" })).toBeNull();
    fireEvent.click(within(sheet).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(logout).not.toHaveBeenCalled();
    // LC-1: focus goes back to the account menu, never the body
    await waitFor(() => expect(document.activeElement?.hasAttribute("data-account-menu")).toBe(true));
  });

  it("doesn't wait more than about 1 s for the count (LC-2)", async () => {
    renderMenu(0, true);
    vi.mocked(api.GET).mockImplementation(((path: string) => path === "/api/me/sessions" ? new Promise(() => {}) : Promise.resolve({ data: { mode: "AUTO" } })) as never);
    await pressLogOut();
    await waitFor(() => expect(logout).toHaveBeenCalled(), { timeout: 2500 });   // unknown count on a laptop: logs out
  });
});
