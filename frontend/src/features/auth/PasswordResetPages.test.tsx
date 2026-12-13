import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { ForgotPasswordPage, ResetPasswordPage } from "./PasswordResetPages";

vi.mock("@/shared/api/client", () => ({ api: { POST: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function wrap(node: React.ReactNode, at = "/") {
  render(<QueryClientProvider client={new QueryClient()}><TestRouter url={at}>{node}</TestRouter></QueryClientProvider>);
}

describe("Forgot password (E37-S03)", () => {
  it("asks for a link and answers the same whatever the account", async () => {
    vi.mocked(api.POST).mockResolvedValue({} as never);
    wrap(<ForgotPasswordPage />);
    fireEvent.change(screen.getByLabelText("Name or email"), { target: { value: " rita@example.test " } });
    fireEvent.click(screen.getByRole("button", { name: "Send me a link" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/public/password-reset", { body: { loginOrEmail: "rita@example.test" } }));
    expect(await screen.findByText("Check your email")).toBeTruthy();
  });

  it("sets the new password from the link, and offers a new link when it has expired", async () => {
    vi.mocked(api.POST).mockRejectedValueOnce(new ApiError(400, { code: "RESET_LINK_INVALID", detail: "This link has expired or was already used." } as never));
    wrap(<ResetPasswordPage />, "/reset-password?token=abc");
    fireEvent.change(screen.getByLabelText("New password"), { target: { value: "brand-new-pass-1" } });
    fireEvent.change(screen.getByLabelText("New password again"), { target: { value: "brand-new-pass-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Set password" }));
    expect(await screen.findByRole("link", { name: "Ask for a new link" })).toBeTruthy();
    expect(api.POST).toHaveBeenCalledWith("/api/public/password-reset/confirm", { body: { token: "abc", newPassword: "brand-new-pass-1" } });
  });
  it("says what's wrong at the field instead of a dead button (PT-30, IV6-1, IV6-2)", async () => {
    wrap(<ForgotPasswordPage />);
    fireEvent.click(screen.getByRole("button", { name: "Send me a link" }));
    expect(api.POST).not.toHaveBeenCalled();
    expect(screen.getByText("Fill this in.")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Name or email")));
    cleanup();

    wrap(<ResetPasswordPage />, "/reset-password?token=abc");
    fireEvent.change(screen.getByLabelText("New password"), { target: { value: "brand-new-pass-1" } });
    fireEvent.change(screen.getByLabelText("New password again"), { target: { value: "brand-new-pass-2" } });
    fireEvent.click(screen.getByRole("button", { name: "Set password" }));
    expect(api.POST).not.toHaveBeenCalled();
    expect(screen.getByText("The passwords don't match.")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("New password again")));
  });

  it("a link without its token says so, with the way to a new one", () => {
    wrap(<ResetPasswordPage />, "/reset-password");
    expect(screen.getByRole("alert").textContent).toContain("This link has expired or was already used.");
    expect(screen.getByRole("link", { name: "Ask for a new link" })).toBeTruthy();
  });
});
