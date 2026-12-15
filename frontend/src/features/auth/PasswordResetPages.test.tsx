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

  it("keeps Send me a link enabled, and with nothing typed says so at the field", () => {
    wrap(<ForgotPasswordPage />);
    fireEvent.click(screen.getByRole("button", { name: "Send me a link" }));
    expect(screen.getByText("Enter your Clubroom name or email.")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText("Name or email"));
    expect(api.POST).not.toHaveBeenCalled();
  });

  it("sets the new password from the link, and offers a new link when it has expired", async () => {
    vi.mocked(api.POST).mockRejectedValueOnce(new ApiError(400, { code: "RESET_LINK_INVALID", detail: "This link has expired or was already used." } as never));
    wrap(<ResetPasswordPage />, "/reset-password?token=abc");
    fireEvent.change(screen.getByLabelText("New password"), { target: { value: "brand-new-pass-1" } });
    fireEvent.change(screen.getByLabelText("New password, again"), { target: { value: "brand-new-pass-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Set password" }));
    expect(await screen.findByRole("link", { name: "Ask for a new link" })).toBeTruthy();
    expect(api.POST).toHaveBeenCalledWith("/api/public/password-reset/confirm", { body: { token: "abc", newPassword: "brand-new-pass-1" } });
  });

  it("says what's wrong at each field, and never the server's own words (LR-1)", async () => {
    vi.mocked(api.POST).mockRejectedValueOnce(new ApiError(500, { detail: "NullPointerException at line 12" } as never));
    wrap(<ResetPasswordPage />, "/reset-password?token=abc");
    const set = screen.getByRole("button", { name: "Set password" });
    fireEvent.change(screen.getByLabelText("New password"), { target: { value: "short" } });
    fireEvent.click(set);
    // the page's line and the field's error say the rule the same way (#1384)
    expect(screen.getAllByText("Use at least 10 characters.")).toHaveLength(2);
    expect(document.activeElement).toBe(screen.getByLabelText("New password"));
    fireEvent.change(screen.getByLabelText("New password"), { target: { value: "brand-new-pass-1" } });
    fireEvent.click(set);
    expect(screen.getByText("Fill this in.")).toBeTruthy();                        // F1384-1: empty, not "don't match"
    expect(document.activeElement).toBe(screen.getByLabelText("New password, again"));
    fireEvent.change(screen.getByLabelText("New password, again"), { target: { value: "brand-new-pass-2" } });
    expect(screen.getByText("The passwords don't match.")).toBeTruthy();           // IV6-2: one line
    expect(api.POST).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("New password, again"), { target: { value: "brand-new-pass-1" } });
    fireEvent.click(set);
    expect((await screen.findByRole("alert")).textContent).toBe("Something went wrong on our side. Try again.");
    expect(screen.queryByText(/NullPointer/)).toBeNull();
  });

describe("a reset link that doesn't work (#958, #1452 LG-1)", () => {
  it("says so for a link with no token, with a way to ask for a new one", () => {
    wrap(<ResetPasswordPage />, "/reset-password");
    expect(screen.getByText("This link doesn't work.")).toBeTruthy();
    expect(screen.getByText("Ask for a new one. Links work once, for 30 minutes.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Ask for a new link" }).getAttribute("href")).toBe("/forgot-password");
    expect(screen.queryByLabelText("New password")).toBeNull();
  });
});
});
