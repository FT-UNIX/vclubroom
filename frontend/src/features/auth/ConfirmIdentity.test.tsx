import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError, ConfirmCancelled } from "@/shared/api/errors";
import { confirmed } from "@/shared/lib/confirmIdentity";
import { TestRouter } from "@/shared/navigation/testing";
import { ConfirmIdentityDialog } from "./ConfirmIdentityDialog";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn() } }));

const again = () => new ApiError(403, { status: 403, code: "SIGN_IN_AGAIN", detail: "Confirm it's you first." });
const me = { id: "u1", login: "rui", provider: "LOCAL" };

/** An account with (or without) a password and two-factor login. */
function account({ password = true, twoFactor = false } = {}) {
  vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({
    data: path === "/api/me" ? { ...me, provider: password ? "LOCAL" : "FORTY_TWO" }
      : path === "/api/me/sign-in-methods" ? { passwordSet: password, fortyTwoLinked: !password }
      : path === "/api/me/two-factor" ? { available: true, enabled: twoFactor } : null,
  })) as never);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><TestRouter><ConfirmIdentityDialog /></TestRouter></QueryClientProvider>);
}

afterEach(() => { cleanup(); vi.clearAllMocks(); sessionStorage.clear(); });

describe("confirm it's you (SD-2b, #1188)", () => {
  it("asks a password account for its password, then does the action again", async () => {
    account();
    const action = vi.fn().mockRejectedValueOnce(again()).mockResolvedValueOnce("token made");
    vi.mocked(api.POST).mockResolvedValue({} as never);
    let result: Promise<string> | undefined;
    act(() => { result = confirmed(action); });

    expect(await screen.findByText("This is a sensitive change. Enter your password.")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Confirm it's you" })).toBeTruthy();         // SS-2: other actions keep the generic words
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "s3cret" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await expect(result).resolves.toBe("token made");
    expect(api.POST).toHaveBeenCalledWith("/api/me/confirm-identity", { body: { password: "s3cret" } });
    expect(action).toHaveBeenCalledTimes(2);
  });

  it("with two-factor on, asks for the password then the code, and sends both together", async () => {
    account({ twoFactor: true });
    vi.mocked(api.POST).mockResolvedValue({} as never);
    let result: Promise<string> | undefined;
    act(() => { result = confirmed(vi.fn().mockRejectedValueOnce(again()).mockResolvedValueOnce("ok")); });

    fireEvent.change(await screen.findByLabelText("Password"), { target: { value: "s3cret" } });
    fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
    fireEvent.change(await screen.findByLabelText("Code"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await expect(result).resolves.toBe("ok");
    expect(api.POST).toHaveBeenCalledWith("/api/me/confirm-identity", { body: { password: "s3cret", code: "123456" } });
  });

  it("takes a recovery code in a text field, and says why when the code isn't whole (UXM-117)", async () => {
    account({ twoFactor: true });
    vi.mocked(api.POST).mockResolvedValue({} as never);
    act(() => { void confirmed(vi.fn().mockRejectedValueOnce(again()).mockResolvedValueOnce("ok")).catch(() => undefined); });
    fireEvent.change(await screen.findByLabelText("Password"), { target: { value: "s3cret" } });
    fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
    expect((await screen.findByLabelText("Code")).getAttribute("inputmode")).toBe("numeric");
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(screen.getByRole("alert").textContent).toBe("Enter all 6 digits.");
    fireEvent.click(screen.getByRole("button", { name: "Use a recovery code instead" }));
    const field = screen.getByLabelText("Recovery code");
    expect(field.getAttribute("inputmode")).toBe("text");
    fireEvent.change(field, { target: { value: "ab12-cd34ef" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/me/confirm-identity", { body: { password: "s3cret", code: "ab12-cd34ef" } }));
  });

  it("keeps a wrong password, selected, and clears a wrong code; never the server's words", async () => {
    account({ twoFactor: true });
    vi.mocked(api.POST).mockRejectedValueOnce(new ApiError(400, { status: 400, code: "PASSWORD_WRONG", detail: "That password isn't right." }));
    act(() => { void confirmed(() => Promise.reject(again())).catch(() => undefined); });

    fireEvent.change(await screen.findByLabelText("Password"), { target: { value: "nope" } });
    fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
    fireEvent.change(await screen.findByLabelText("Code"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    // #1146: said at the field, which describes it, not as a separate alert
    expect(await screen.findByText("That password isn't right.")).toBeTruthy();
    expect(screen.getByLabelText("Password").getAttribute("aria-describedby")).toBe("confirm-password-wrong");
    expect(screen.getByLabelText("Password").getAttribute("aria-invalid")).toBe("true");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Password")));
    expect((screen.getByLabelText("Password") as HTMLInputElement).value).toBe("nope");

    vi.mocked(api.POST).mockRejectedValueOnce(new ApiError(400, { status: 400, code: "CODE_WRONG", detail: "Wrong code." }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.change(await screen.findByLabelText("Code"), { target: { value: "000000" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("That code didn't work. Try again."));
    expect((screen.getByLabelText("Code") as HTMLInputElement).value).toBe("");
  });

  it("shows a 42-only account the 42 view at once, keeping the form for the way back", async () => {
    account({ password: false });
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, pathname: "/settings/developer", search: "", hash: "", assign });
    act(() => {
      void confirmed(() => Promise.reject(again()), { form: "create-token", action: "Create the token", values: { name: "bot" } })
        .catch(() => undefined);
    });

    expect(await screen.findByText(/Log in with 42 again to confirm it's you\. You'll come back to this page/)).toBeTruthy();
    expect(screen.queryByLabelText("Password")).toBeNull();
    await waitFor(() => expect(screen.getByRole("button", { name: "Log in with 42" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Log in with 42" }));
    expect(assign).toHaveBeenCalledWith("/oauth2/authorization/fortytwo");
    expect(JSON.parse(sessionStorage.getItem("clubroom:u:u1:confirm-resume")!)).toMatchObject({ form: "create-token", values: { name: "bot" } });
    expect(JSON.parse(sessionStorage.getItem("returnTo")!).path).toBe("/settings/developer");
    vi.unstubAllGlobals();
  });

  it("comes back to the form's part of the page, not the top (SI-1)", async () => {
    account({ password: false });
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, pathname: "/settings/security", search: "", hash: "", assign });
    act(() => {
      void confirmed(() => Promise.reject(again()), { form: "login-methods", action: "Make the change", section: "sign-in-methods" })
        .catch(() => undefined);
    });
    fireEvent.click(await screen.findByRole("button", { name: "Log in with 42" }));
    expect(JSON.parse(sessionStorage.getItem("returnTo")!).path).toBe("/settings/security#sign-in-methods");
    vi.unstubAllGlobals();
  });

  it("says how long a paused password waits, with a link to reset it (PASSWORD_PAUSED)", async () => {
    account();
    vi.mocked(api.POST).mockRejectedValueOnce(new ApiError(429, { status: 429, code: "PASSWORD_PAUSED", retryAfter: 600 }));
    act(() => { void confirmed(() => Promise.reject(again())).catch(() => undefined); });
    fireEvent.change(await screen.findByLabelText("Password"), { target: { value: "nope" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Too many tries. Wait 10 minutes and try again, or reset your password.");
    expect(screen.getByRole("link", { name: "reset your password" }).getAttribute("href")).toBe("/forgot-password");
  });

  it("is silent on Cancel: the action rejects with ConfirmCancelled", async () => {
    account();
    let result: Promise<unknown> | undefined;
    act(() => { result = confirmed(() => Promise.reject(again())); });
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await expect(result).rejects.toBeInstanceOf(ConfirmCancelled);
  });
});
