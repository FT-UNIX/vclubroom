import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";

/** A data router, like the app's (the recovery codes block leaving, E47-S07). */
const at = (element: React.ReactNode) => <TestRouter>{element}</TestRouter>;
import { afterEach, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { RequireAuth } from "./RequireAuth";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn(), PUT: vi.fn(), DELETE: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("qrcode", () => ({ default: { toDataURL: vi.fn(() => Promise.resolve("data:image/png;base64,QR")) } }));
afterEach(cleanup);

it("keeps an admin's new recovery codes on screen when 'me' is refetched before 'I've saved them'", async () => {
  let on = false;
  vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({ data: path === "/api/me"
    ? { id: "a1", login: "root", displayName: "Root", provider: "LOCAL", admin: true, twoFactorSetupRequired: !on }
    : { available: true, enabled: on, recoveryCodesLeft: on ? 10 : 0 } })) as never);
  vi.mocked(api.POST).mockImplementation(((path: string) => {
    if (path === "/api/me/two-factor") return Promise.resolve({ data: { otpauthUri: "otpauth://totp/x", secret: "JBSWY3DPEHPK3PXP" } });
    on = true;
    return Promise.resolve({ data: { recoveryCodes: ["abcde-fghjk", "mnpqr-stuvw"] } });
  }) as never);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}>{at(<RequireAuth>admin console</RequireAuth>)}</QueryClientProvider>);

  fireEvent.change(await screen.findByLabelText("Your password, to confirm it's you"), { target: { value: "secret" } });   // #376
  fireEvent.click(screen.getByRole("button", { name: "Turn on two-factor login" }));
  await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/me/two-factor", { body: { password: "secret" } }));
  fireEvent.change(await screen.findByLabelText("Enter the 6-digit code it shows"), { target: { value: "123456" } });
  fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
  await screen.findByRole("list", { name: "Recovery codes" });

  // The admin switches to a password manager to save them; coming back refetches a stale "me" (focus), as does a
  // live-connection reconnect (RealtimeProvider invalidates every query).
  await act(() => client.invalidateQueries({ queryKey: ["me"] }));
  await waitFor(() => expect(api.GET).toHaveBeenLastCalledWith("/api/me"));
  expect(screen.queryByRole("list", { name: "Recovery codes" })).not.toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "I've saved them" }));
  expect(await screen.findByText("admin console")).toBeTruthy();
});

it("moves on after 'I've saved them' even while 'me' still says a setup is needed (#376)", async () => {
  // The refetch of "me" hasn't landed yet when the admin clicks: the gate must not open again on that stale answer.
  vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({ data: path === "/api/me"
    ? { id: "a1", login: "root", displayName: "Root", provider: "LOCAL", admin: true, twoFactorSetupRequired: true }
    : { available: true, enabled: false, recoveryCodesLeft: 0 } })) as never);
  vi.mocked(api.POST).mockImplementation(((path: string) => Promise.resolve({ data: path === "/api/me/two-factor"
    ? { otpauthUri: "otpauth://totp/x", secret: "JBSWY3DPEHPK3PXP" } : { recoveryCodes: ["abcde-fghjk"] } })) as never);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}>{at(<RequireAuth>the consent page</RequireAuth>)}</QueryClientProvider>);

  fireEvent.change(await screen.findByLabelText("Your password, to confirm it's you"), { target: { value: "secret" } });
  fireEvent.click(screen.getByRole("button", { name: "Turn on two-factor login" }));
  fireEvent.change(await screen.findByLabelText("Enter the 6-digit code it shows"), { target: { value: "123456" } });
  fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
  fireEvent.click(await screen.findByRole("button", { name: "I've saved them" }));
  expect(await screen.findByText("the consent page")).toBeTruthy();
});

it("never opens two-factor's step after the account step when the server says it's done (#1841)", async () => {
  let saved = false;
  vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({ data: path === "/api/me"
    ? { id: "a1", login: "root", displayName: "Root", provider: "LOCAL", admin: true, twoFactorSetupRequired: false, adminSetup: saved ? null : "ACCOUNT" }
    : { available: true, enabled: true, recoveryCodesLeft: 10 } })) as never);
  vi.mocked(api.PUT).mockImplementation((() => { saved = true; return Promise.resolve({ data: { emailSent: true } }); }) as never);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}>{at(<RequireAuth>admin console</RequireAuth>)}</QueryClientProvider>);

  const set = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  await screen.findByLabelText("Your name", {}, { timeout: 5000 });
  set("Your name", "Ana Lopes"); set("Email", "ana@example.com");
  set("New password", "correct horse"); set("New password again", "correct horse");
  fireEvent.click(screen.getByRole("button", { name: "Save and continue" }));
  expect(await screen.findByText("admin console", {}, { timeout: 5000 })).toBeTruthy();
  expect(screen.queryByText("Set up two-factor login")).toBeNull();
});
