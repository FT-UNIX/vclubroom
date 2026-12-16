import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { CantLogInPage } from "./CantLogInPage";
import { ForgotPasswordPage } from "./PasswordResetPages";
import { ChooseNewPasswordGate } from "./ChooseNewPasswordGate";

vi.mock("@/shared/api/client", () => ({ api: { POST: vi.fn(), PUT: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function wrap(node: React.ReactNode) {
  render(<QueryClientProvider client={new QueryClient()}><TestRouter>{node}</TestRouter></QueryClientProvider>);
}

describe("Recovery through support (E37-S06)", () => {
  it("someone who can't log in sends a ticket and is told we'll email them", async () => {
    vi.mocked(api.POST).mockResolvedValue({ data: { ticket: "T-9" } } as never);
    wrap(<CantLogInPage />);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));                  // CL-2 (#1666): pressable, said at the field
    expect(await screen.findByText("Enter an email address, like ana@example.com.")).toBeTruthy();
    expect(api.POST).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Your 42 login (if you have one)"), { target: { value: "alogin" } });
    fireEvent.change(screen.getByLabelText("Email we can reach you at"), { target: { value: "ana@example.test" } });
    fireEvent.click(screen.getByRole("radio", { name: "I forgot my password" }));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/public/support/cant-log-in",
      { body: expect.objectContaining({ fortyTwoLogin: "alogin", email: "ana@example.test", what: "FORGOT_PASSWORD" }) }));
    // HS-2 (#1200): the reference to quote
    const sent = await screen.findByRole("status");
    expect(sent.textContent).toBe("Request sent. We'll email you at ana@example.test.");   // #1546: no number
    // HW-1, HW-3 (#1842): it promises only the answer by email, and focus is on the line, not the page
    expect(screen.getByText("You don't need to send it again. We'll answer by email.")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(sent));
  });

  it("says an email we can't answer at its field, with focus there (SU-1, #1717)", async () => {
    vi.mocked(api.POST).mockRejectedValue(new ApiError(400, { status: 400, code: "EMAIL_MISSING" }));
    wrap(<CantLogInPage />);
    const email = screen.getByLabelText("Email we can reach you at");
    fireEvent.change(email, { target: { value: "ana@student" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Enter an email we can answer, like ana@example.com.");
    expect(email.getAttribute("aria-invalid")).toBe("true");
    await waitFor(() => expect(document.activeElement).toBe(email));
    fireEvent.change(email, { target: { value: "ana@example.test" } });
    expect(screen.queryByRole("alert")).toBeNull();                       // typing clears it
  });

  it("comes from the second-factor page's lost-phone link with that reason chosen (SR-1b)", () => {
    render(<QueryClientProvider client={new QueryClient()}><TestRouter url="/cant-log-in?what=LOST_2FA"><CantLogInPage /></TestRouter></QueryClientProvider>);
    expect((screen.getByRole("radio", { name: "I lost my phone and my recovery codes" }) as HTMLInputElement).getAttribute("aria-checked")
      ?? String((screen.getByRole("radio", { name: "I lost my phone and my recovery codes" }) as HTMLInputElement).checked)).toBe("true");
  });

  it("after a temporary password, the person picks their own before anything else", async () => {
    vi.mocked(api.PUT).mockResolvedValue({ data: {} } as never);
    wrap(<ChooseNewPasswordGate me={{ id: "u1", passwordChangeRequired: true }} />);
    // FD-6 (#1833): a real h1, and the tab says the same
    expect(screen.getByRole("heading", { level: 1, name: "Choose a new password" })).toBeTruthy();
    await waitFor(() => expect(document.title).toMatch(/^Choose a new password/));
    fireEvent.change(screen.getByLabelText("New password"), { target: { value: "my-own-password-1" } });
    fireEvent.change(screen.getByLabelText("New password, again"), { target: { value: "my-own-password-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Save password" }));
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/me/sign-in-methods/temporary-password", { body: { newPassword: "my-own-password-1" } }));
  });

describe("Can't log in's failures in our words (SX-1, #1676)", () => {
  async function sendFailing(error: unknown) {
    vi.mocked(api.POST).mockRejectedValue(error);
    wrap(<CantLogInPage />);
    fireEvent.change(screen.getByLabelText("Email we can reach you at"), { target: { value: "ana@example.test" } });
    fireEvent.click(screen.getByRole("radio", { name: "I forgot my password" }));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    return (await screen.findByRole("alert")).textContent;
  }

  it("never shows the browser's or the server's raw text", async () => {
    expect(await sendFailing(new TypeError("Failed to fetch"))).toBe("You're offline. Try again when you're back.");
    cleanup();
    expect(await sendFailing(new ApiError(502, null))).toBe("Something went wrong on our side. Try again.");
  });

  it("says the server's own line about the daily limit (CANT_LOG_IN_LIMIT)", async () => {
    expect(await sendFailing(new ApiError(429, { status: 429, code: "CANT_LOG_IN_LIMIT", detail: "You've already sent 3 requests today. We'll answer them by email." })))
      .toBe("You've already sent 3 requests today. We'll answer them by email.");
  });
});
});

describe("Can't log in with a forgotten password (CL-1, #1666)", () => {
  it("offers the self-service reset first, carrying what was typed, and keeps the request below", async () => {
    render(<QueryClientProvider client={new QueryClient()}><TestRouter url="/cant-log-in?what=FORGOT_PASSWORD"><CantLogInPage /></TestRouter></QueryClientProvider>);
    expect(await screen.findByText("You can reset it yourself in a minute: we email you a link.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Your 42 login (if you have one)"), { target: { value: "alogin" } });
    expect(screen.getByRole("link", { name: "Reset your password" }).getAttribute("href")).toBe("/forgot-password");   // P1666-1: email only
    fireEvent.change(screen.getByLabelText("Email we can reach you at"), { target: { value: "ana@example.test" } });
    expect(screen.getByRole("link", { name: "Reset your password" }).getAttribute("href")).toBe("/forgot-password?who=ana%40example.test");
    expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();                     // the request stays below
    fireEvent.click(screen.getByRole("radio", { name: "Something else" }));
    expect(screen.queryByText("You can reset it yourself in a minute: we email you a link.")).toBeNull();
  });

  it("starts Forgot your password from what Can't log in carried", () => {
    render(<QueryClientProvider client={new QueryClient()}><TestRouter url="/forgot-password?who=ana%40example.test"><ForgotPasswordPage /></TestRouter></QueryClientProvider>);
    expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe("ana@example.test");
  });
});
