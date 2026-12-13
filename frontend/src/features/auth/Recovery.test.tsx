import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { CantLogInPage } from "./CantLogInPage";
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
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Your 42 login (if you have one)"), { target: { value: "alogin" } });
    fireEvent.change(screen.getByLabelText("Email we can reach you at"), { target: { value: "ana@example.test" } });
    fireEvent.click(screen.getByRole("radio", { name: "I forgot my password" }));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/public/support/cant-log-in",
      { body: expect.objectContaining({ fortyTwoLogin: "alogin", email: "ana@example.test", what: "FORGOT_PASSWORD" }) }));
    // HS-2 (#1200): the reference to quote
    expect((await screen.findByRole("status")).textContent).toBe("Request T-9 sent. We'll email you at ana@example.test.");
  });

  it("comes from the second-factor page's lost-phone link with that reason chosen (SR-1b)", () => {
    render(<QueryClientProvider client={new QueryClient()}><TestRouter url="/cant-log-in?what=LOST_2FA"><CantLogInPage /></TestRouter></QueryClientProvider>);
    expect((screen.getByRole("radio", { name: "I lost my phone and my recovery codes" }) as HTMLInputElement).getAttribute("aria-checked")
      ?? String((screen.getByRole("radio", { name: "I lost my phone and my recovery codes" }) as HTMLInputElement).checked)).toBe("true");
  });

  it("after a temporary password, the person picks their own before anything else", async () => {
    vi.mocked(api.PUT).mockResolvedValue({ data: {} } as never);
    wrap(<ChooseNewPasswordGate me={{ id: "u1", passwordChangeRequired: true }} />);
    fireEvent.change(screen.getByLabelText("New password"), { target: { value: "my-own-password-1" } });
    fireEvent.change(screen.getByLabelText("New password again"), { target: { value: "my-own-password-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Save password" }));
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/me/sign-in-methods/temporary-password", { body: { newPassword: "my-own-password-1" } }));
  });

  it("the new-password gate says what's wrong at the field instead of a dead Save (PT-30, IV6-1)", async () => {
    wrap(<ChooseNewPasswordGate me={{ id: "u1", passwordChangeRequired: true }} />);
    fireEvent.change(screen.getByLabelText("New password"), { target: { value: "short" } });
    expect(screen.getByText("At least 10 characters.").className).toContain("text-muted-foreground");   // a hint, not red, while typing
    fireEvent.click(screen.getByRole("button", { name: "Save password" }));
    expect(api.PUT).not.toHaveBeenCalled();
    expect(screen.getByText("Use at least 10 characters.")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("New password")));
  });
});
