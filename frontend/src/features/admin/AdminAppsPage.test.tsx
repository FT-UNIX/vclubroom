import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { AdminAppsPage } from "./AdminAppsPage";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), PATCH: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("AdminAppsPage (E31-S03)", () => {
  it("lists apps and marks one Verified (U-23)", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: [{ app: { id: "a1", clientId: "vcr_app_x", name: "UC.OS", redirectUris: ["https://os.ft-unix.club/auth/callback"], trusted: false }, ownerId: "u1" }] } as never);
    vi.mocked(api.PATCH).mockResolvedValue({ data: {} } as never);
    render(<QueryClientProvider client={new QueryClient()}><AdminAppsPage /></QueryClientProvider>);
    const list = await screen.findByRole("list", { name: "Apps" });
    expect(within(list).getByText(/os\.ft-unix\.club/)).toBeTruthy();
    fireEvent.click(within(list).getByRole("button", { name: "Mark as Verified" }));
    expect(await screen.findByText("Verified only shows people that admins checked this app. It doesn't share anything more.")).toBeTruthy();
    fireEvent.change(within(screen.getByRole("dialog")).getByLabelText(/^Reason/), { target: { value: "Checked who runs it" } });   // #496
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Mark as Verified" }));
    await waitFor(() => expect(api.PATCH).toHaveBeenCalledWith("/api/admin/apps/{appId}",
      { params: { path: { appId: "a1" } }, body: { trusted: true, reason: "Checked who runs it" } }));
  });

  it("says the apps couldn't load, with Try again, never \"No apps yet\" (#1064 AC-6)", async () => {
    vi.mocked(api.GET).mockRejectedValue(new Error("down"));
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><AdminAppsPage /></QueryClientProvider>);
    expect(await screen.findByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.queryByText("No apps yet")).toBeNull();
  });
});

