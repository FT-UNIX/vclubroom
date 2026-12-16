import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { TestRouter, type TestRouterHandle } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { toast } from "sonner";
import { answerConfirm, confirmAsked } from "@/shared/lib/confirmIdentity";
import { ConfirmIdentityDialog } from "./ConfirmIdentityDialog";
import { TwoFactorPanel } from "./TwoFactorPanel";

let router: TestRouterHandle;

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

/** An account with a password (#1188: its password is the proof, with a code once two-factor is on). */
function withPassword() {
  vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({
    data: path === "/api/me" ? { id: "u1", login: "ada", provider: "LOCAL" }
      : path === "/api/me/sign-in-methods" ? { fortyTwoLinked: false, passwordSet: true }
      : status,
  })) as never);
}

/** "Confirm it's you": the password, Continue, then a code (or a recovery code), Confirm. */
async function confirmWith(password: string, code: string, recovery = false) {
  const dialog = await screen.findByRole("dialog");
  fireEvent.change(await within(dialog).findByLabelText("Password"), { target: { value: password } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Continue" }));
  if (recovery) fireEvent.click(await within(dialog).findByRole("button", { name: "Use a recovery code instead" }));
  fireEvent.change(await within(dialog).findByLabelText(recovery ? "Recovery code" : "Code"), { target: { value: code } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));
}

function renderPanel() {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TestRouter url="/settings" path="/settings" routes={{ "/elsewhere": <p>elsewhere</p> }} onReady={(handle) => { router = handle; }}><TwoFactorPanel /><ConfirmIdentityDialog /></TestRouter></QueryClientProvider>);
  return router;
}

afterEach(() => {
  if (confirmAsked()) act(() => answerConfirm(false));              // no prompt left open for the next test
  cleanup();
  vi.clearAllMocks();
});

describe("TwoFactorPanel", () => {
  it("asks before leaving while the recovery codes haven't been saved (E47-S07)", async () => {
    status = { available: true, enabled: false, recoveryCodesLeft: 0 };
    backend();
    const router = renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Turn on two-factor login" }));
    fireEvent.change(await screen.findByLabelText("Enter the 6-digit code it shows"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    await screen.findByRole("list", { name: "Recovery codes" });

    await act(() => router.navigate("/elsewhere"));
    expect(await screen.findByRole("heading", { name: "Leave without saving your recovery codes?" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Stay" }));
    expect(router.location().pathname).toBe("/settings");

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
    fireEvent.click(screen.getByRole("button", { name: "Turn on two-factor login" }));                  // #404: empty, stopped here
    expect((await screen.findByRole("alert")).textContent).toBe("Enter your password.");
    expect(api.POST).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: "s3cret" } });
    fireEvent.click(screen.getByRole("button", { name: "Turn on two-factor login" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/me/two-factor", expect.objectContaining({ body: expect.objectContaining({ password: "s3cret" }) })));
  });

  it("turns on with a QR code and a first code, then shows the recovery codes once", async () => {
    status = { available: true, enabled: false, recoveryCodesLeft: 0 };
    backend();
    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Turn on two-factor login" }));
    expect((await screen.findByRole("img", { name: "QR code for your authenticator app" })).getAttribute("src"))
      .toBe("data:image/png;base64,QR");
    expect(screen.getByText("JBSW Y3DP EHPK 3PXP")).toBeTruthy();
    await waitFor(() => expect(document.activeElement?.textContent).toBe("Scan this QR code with your authenticator app."));   // A2-26

    const turnOn = screen.getByRole("button", { name: "Turn on" });
    fireEvent.change(screen.getByLabelText("Enter the 6-digit code it shows"), { target: { value: "12345" } });
    fireEvent.click(turnOn);                                          // AS-3: pressable, and says why at the field
    expect((await screen.findByRole("alert")).textContent).toBe("Enter the 6-digit code from your app.");
    expect(document.activeElement).toBe(screen.getByLabelText("Enter the 6-digit code it shows"));   // P1708-1
    expect(api.POST).not.toHaveBeenCalledWith("/api/me/two-factor/confirm", expect.anything());
    fireEvent.change(screen.getByLabelText("Enter the 6-digit code it shows"), { target: { value: "123 456" } });
    fireEvent.click(turnOn);

    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/me/two-factor/confirm", { body: { code: "123456" } }));
    expect(within(await screen.findByRole("list", { name: "Recovery codes" })).getAllByRole("listitem").map((li) => li.textContent))
      .toEqual(CODES);
    await waitFor(() => expect(document.activeElement?.textContent).toMatch(/^Save these recovery codes/));   // A2-26: heard at once
    fireEvent.click(screen.getByRole("button", { name: "I've saved them" }));
    expect(await screen.findByText(/On since/)).toBeTruthy();
    await waitFor(() => expect(document.activeElement?.textContent).toMatch(/^On since/));
    expect(screen.getByText("10 recovery codes left.")).toBeTruthy();
    expect(screen.queryByText(CODES[0])).toBeNull();
  });

  it("goes back to Turn on, with focus, when the setup is cancelled (A2-27, #1778)", async () => {
    status = { available: true, enabled: false, recoveryCodesLeft: 0 };
    backend();
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Turn on two-factor login" }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Turn on two-factor login" })));
  });

  it("says a wrong code under the code field, which gets focus, never as a toast (SR-3, #1800)", async () => {
    status = { available: true, enabled: false, recoveryCodesLeft: 0 };
    backend();
    const setupAnswer = vi.mocked(api.POST).getMockImplementation()!;
    vi.mocked(api.POST).mockImplementation(((path: string, ...rest: unknown[]) => path === "/api/me/two-factor/confirm"
      ? Promise.reject(new ApiError(400, { status: 400, code: "TWO_FACTOR_CODE_WRONG", detail: "That code isn't right. Check the time on your phone, or wait for the next code." }))
      : (setupAnswer as (...a: unknown[]) => unknown)(path, ...rest)) as never);
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Turn on two-factor login" }));
    const field = await screen.findByLabelText("Enter the 6-digit code it shows");
    fireEvent.change(field, { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    expect((await screen.findByRole("alert")).textContent).toBe("That code isn't right. Check the time on your phone, or wait for the next code.");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(field);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("sends the start step's password with the first code (#1188)", async () => {
    status = { available: true, enabled: false, recoveryCodesLeft: 0 };
    backend();
    withPassword();
    renderPanel();
    fireEvent.change(await screen.findByLabelText("Your password, to confirm it's you"), { target: { value: "s3cret" } });
    fireEvent.click(screen.getByRole("button", { name: "Turn on two-factor login" }));
    fireEvent.change(await screen.findByLabelText("Enter the 6-digit code it shows"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/me/two-factor/confirm", { body: { code: "123456", password: "s3cret" } }));
    expect(await screen.findByRole("list", { name: "Recovery codes" })).toBeTruthy();
  });

  it("asks for the password again on PROOF_REQUIRED, never as an error, and sends the same code with it (#1188)", async () => {
    status = { available: true, enabled: false, recoveryCodesLeft: 0 };
    backend();
    withPassword();
    const post = vi.mocked(api.POST).getMockImplementation()! as unknown as (path: string, init: unknown) => Promise<unknown>;
    vi.mocked(api.POST).mockImplementation(((path: string, init: { body?: { password?: string } }) =>
      path === "/api/me/two-factor/confirm" && init.body?.password !== "fresh"
        ? Promise.reject(new ApiError(403, { status: 403, code: "PROOF_REQUIRED" }))
        : post(path, init)) as never);
    renderPanel();
    fireEvent.change(await screen.findByLabelText("Your password, to confirm it's you"), { target: { value: "s3cret" } });
    fireEvent.click(screen.getByRole("button", { name: "Turn on two-factor login" }));
    fireEvent.change(await screen.findByLabelText("Enter the 6-digit code it shows"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByLabelText("Code")).toBeNull();               // the code is the setup's own
    fireEvent.change(await within(dialog).findByLabelText("Password"), { target: { value: "fresh" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(api.POST).toHaveBeenLastCalledWith("/api/me/two-factor/confirm", { body: { code: "123456", password: "fresh" } }));
    expect(await screen.findByRole("list", { name: "Recovery codes" })).toBeTruthy();
  });

  it("turns off with the password and a current code, asked in Confirm it's you; a wrong code is said there (#1188)", async () => {
    status = { available: true, enabled: true, enabledAt: "2026-11-01T10:00:00Z", recoveryCodesLeft: 2 };
    backend();
    withPassword();
    vi.mocked(api.DELETE).mockRejectedValueOnce(new ApiError(400, { status: 400, code: "TWO_FACTOR_CODE_WRONG" }));
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Turn off" }));
    // SS-2: the action's own question and what it does, before what the dialog asks
    const asked = await screen.findByRole("dialog");
    expect(within(asked).getByRole("heading", { name: "Turn off two-factor login?" })).toBeTruthy();
    expect(await within(asked).findByText("After this, your password alone logs you in. Enter your password.")).toBeTruthy();
    await confirmWith("s3cret", "000000");
    expect((await within(screen.getByRole("dialog")).findByRole("alert")).textContent).toBe("That code didn't work. Try again.");
    fireEvent.change(within(screen.getByRole("dialog")).getByLabelText("Code"), { target: { value: "654321" } });
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(api.DELETE).toHaveBeenLastCalledWith("/api/me/two-factor", { body: { code: "654321", password: "s3cret" } }));
    expect(await screen.findByRole("button", { name: "Turn on two-factor login" })).toBeTruthy();
  });

  it("makes new codes and turns off with a recovery code when the phone is lost (#957, #1147, #1188)", async () => {
    status = { available: true, enabled: true, enabledAt: "2026-11-01T10:00:00Z", recoveryCodesLeft: 2 };
    backend();
    withPassword();
    renderPanel();
    fireEvent.click(await screen.findByRole("button", { name: "New recovery codes" }));
    const asked = await screen.findByRole("dialog");
    expect(within(asked).getByRole("heading", { name: "Make new recovery codes?" })).toBeTruthy();       // SS-2
    expect(await within(asked).findByText("Your old codes stop working. Enter your password.")).toBeTruthy();
    await confirmWith("s3cret", "abcde-fghjk", true);
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/me/two-factor/recovery-codes", { body: { code: "abcde-fghjk", password: "s3cret" } }));
    expect(await screen.findByText(/Each one logs you in once if you lose your phone\./)).toBeTruthy();      // SS-1
    fireEvent.click(await screen.findByRole("button", { name: "I've saved them" }));

    fireEvent.click(await screen.findByRole("button", { name: "Turn off" }));
    await confirmWith("s3cret", "KMNPQ RSTUV", true);
    await waitFor(() => expect(api.DELETE).toHaveBeenCalledWith("/api/me/two-factor", { body: { code: "KMNPQ RSTUV", password: "s3cret" } }));
    expect(await screen.findByRole("button", { name: "Turn on two-factor login" })).toBeTruthy();
  });

  it("says so when the server has no key for it", async () => {
    status = { available: false, enabled: false, recoveryCodesLeft: 0 };
    backend();
    renderPanel();

    expect(await screen.findByText("Two-factor login isn't available yet.")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("says it couldn't load, with Try again, never that two-factor isn't available (AS-1, #1708)", async () => {
    vi.mocked(api.GET).mockRejectedValue(new ApiError(500, { status: 500 }));
    renderPanel();
    expect(await screen.findByText("Couldn't load your two-factor login.", {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.queryByText(/isn't available/)).toBeNull();
  });
});
