import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { PlatformSettingsPage } from "./PlatformSettingsPage";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), PUT: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("platform settings (#1178, NT-7)", () => {
  it("says how many people a switch emails before Save", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve(path.endsWith("/reach")
      ? { data: { emails: 1840 } }
      : { data: { mode: "SHOWN", toRename: 12 } })) as never);
    render(<QueryClientProvider client={new QueryClient()}><PlatformSettingsPage /></QueryClientProvider>);
    fireEvent.click(await screen.findByRole("radio", { name: /Hidden unless/ }));
    expect(await screen.findByText(/This emails 1,840 people\./)).toBeTruthy();
    expect(api.GET).toHaveBeenCalledWith("/api/admin/settings/forty-two-logins/reach", { params: { query: { mode: "HIDDEN" } } });
  });
});
