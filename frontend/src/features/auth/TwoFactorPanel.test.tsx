import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { TwoFactorPanel } from "./TwoFactorPanel";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn(), DELETE: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("qrcode", () => ({ default: { toDataURL: vi.fn(() => Promise.resolve("data:image/png;base64,QR")) } }));

const CODES = ["abcde-fghjk", "mnpqr-stuvw"];
let status = { available: true, enabled: false, recoveryCodesLeft: 0 } as Record<string, unknown>;

function backend() {
  vi.mocked(api.GET).mockImplementation((() => Promise.resolve({ data: status })) as never);
  vi.mocked(api.POST).mockImplementation(((path: string) => {
    if (path === "/api/me/two-factor") {
      return Promise.resolve({ data: { otpauthUri: "otpauth://totp/Virtual%20Clubroom:ada?secret=JBSWY3DPEHPK3PXP", secret: "JBSWY3DPEHPK3PXP" } });
    }
    status = { available: true, enabled: true, enabledAt: "2026-11-28T10:00:00Z", recoveryCodesLeft: 10 };
    return Promise.resolve({ data: { recoveryCodes: CODES } });
  }) as never);
  vi.mocked(api.DELETE).mockImplementation((() => {
    status = { available: true, enabled: false, recoveryCodesLeft: 0 };
    return Promise.resolve({});
  }) as never);
}

function renderPanel() {
  const router = createMemoryRouter([{ path: "/settings", element: <TwoFactorPanel /> }, { path: "/elsewhere", element: <p>elsewhere</p> }],
    { initialEntries: ["/settings"] });
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RouterProvider router={router} /></QueryClientProvider>);
  return router;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("TwoFactorPanel", () => {
  it("asks before leaving while the recovery codes haven't been saved (E47-S07)", async () => {
    status = { available: true, enabled: false, recoveryCodesLeft: 0 };
    backend();
    const router = renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Turn on two-factor sign-in" }));
    fireEvent.change(await screen.findByLabelText("Enter the 6-digit code it shows"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    await screen.findByRole("list", { name: "Recovery codes" });

    await act(() => router.navigate("/elsewhere"));
    expect(await screen.findByRole("heading", { name: "Leave without saving your recovery codes?" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Stay" }));
    expect(router.state.location.pathname).toBe("/settings");

    fireEvent.click(screen.getByRole("button", { name: "I've saved them" }));
    await act(() => router.navigate("/elsewhere"));
    expect(await screen.findByText("elsewhere")).toBeTruthy();                  // saved: no question
  });

  it("asks a 42 account for its password when it has set one (E47-S01)", async () => {
    status = { available: true, enabled: false, recoveryCodesLeft: 0 };
    backend();
    vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({
      data: path === "/api/me" ? { id: "u1", login: "ada", provider: "42" }
        : path === "/api/me/sign-in-methods" ? { fortyTwoLinked: true, passwordSet: true }
        : status,
    })) as never);
    renderPanel();
    const field = await screen.findByLabelText("Your password, to confirm it's you");
    expect(screen.getByRole("button", { name: "Turn on two-factor sign-in" }).hasAttribute("disabled")).toBe(true);
    fireEvent.change(field, { target: { value: "s3cret" } });
    fireEvent.click(screen.getByRole("button", { name: "Turn on two-factor sign-in" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/me/two-factor", expect.objectContaining({ body: expect.objectContaining({ password: "s3cret" }) })));
  });

  it("turns on with a QR code and a first code, then shows the recovery codes once", async () => {
    status = { available: true, enabled: false, recoveryCodesLeft: 0 };
    backend();
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Turn on two-factor sign-in" }));
    expect((await screen.findByRole("img", { name: "QR code for your authenticator app" })).getAttribute("src"))
      .toBe("data:image/png;base64,QR");
    expect(screen.getByText("JBSW Y3DP EHPK 3PXP")).toBeTruthy();

    const turnOn = screen.getByRole("button", { name: "Turn on" });
    fireEvent.change(screen.getByLabelText("Enter the 6-digit code it shows"), { target: { value: "12345" } });
    expect(turnOn.hasAttribute("disabled")).toBe(true);
    fireEvent.change(screen.getByLabelText("Enter the 6-digit code it shows"), { target: { value: "123 456" } });
    fireEvent.click(turnOn);

    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/me/two-factor/confirm", { body: { code: "123 456" } }));
    expect(within(await screen.findByRole("list", { name: "Recovery codes" })).getAllByRole("listitem").map((li) => li.textContent))
      .toEqual(CODES);
    fireEvent.click(screen.getByRole("button", { name: "I've saved them" }));
    expect(await screen.findByText(/On since/)).toBeTruthy();
    expect(screen.getByText("10 recovery codes left.")).toBeTruthy();
    expect(screen.queryByText(CODES[0])).toBeNull();
  });

  it("turns off with a current code", async () => {
    status = { available: true, enabled: true, enabledAt: "2026-11-01T10:00:00Z", recoveryCodesLeft: 2 };
    backend();
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Turn off" }));
    fireEvent.change(screen.getByLabelText("A code from your app, to turn it off"), { target: { value: "654321" } });
    fireEvent.click(screen.getByRole("button", { name: "Turn off" }));

    await waitFor(() => expect(api.DELETE).toHaveBeenCalledWith("/api/me/two-factor", { body: { code: "654321" } }));
    expect(await screen.findByRole("button", { name: "Turn on two-factor sign-in" })).toBeTruthy();
  });

  it("says so when the server has no key for it", async () => {
    status = { available: false, enabled: false, recoveryCodesLeft: 0 };
    backend();
    renderPanel();

    expect(await screen.findByText("Two-factor sign-in isn't available on this server yet.")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
