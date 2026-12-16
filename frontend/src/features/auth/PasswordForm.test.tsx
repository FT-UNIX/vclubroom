import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { TestRouter } from "@/shared/navigation/testing";
import { PasswordForm } from "./PasswordForm";

vi.mock("@/shared/api/client", () => ({ api: { PUT: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function renderForm() {
  render(<QueryClientProvider client={new QueryClient()}><TestRouter><PasswordForm /></TestRouter></QueryClientProvider>);
}

const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const submit = () => screen.getByRole("button", { name: "Change password" }) as HTMLButtonElement;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("PasswordForm", () => {
  it("needs the current password and a long enough new one, typed twice", async () => {
    vi.mocked(api.PUT).mockResolvedValue({} as never);
    renderForm();

    fill("Current password", "temporary-123");
    fill("New password", "short");
    fill("New password, again", "short");
    expect(submit().disabled).toBe(false);                                          // F369-13: it says what's wrong instead
    fireEvent.click(submit());
    expect(screen.getByText("Use at least 10 characters.")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText("New password"));
    fill("New password", "my-own-secret");
    expect(screen.getByText("The passwords don't match.")).toBeTruthy();
    fireEvent.click(submit());
    expect(document.activeElement).toBe(screen.getByLabelText("New password, again"));
    expect(api.PUT).not.toHaveBeenCalled();
    fill("New password, again", "my-own-secret");
    fireEvent.click(submit());

    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/me/password",
      { body: { currentPassword: "temporary-123", newPassword: "my-own-secret" } }));
    await waitFor(() => expect((screen.getByLabelText("Current password") as HTMLInputElement).value).toBe(""));
  });

  it("says under the field that the current password is wrong, never as a toast", async () => {
    vi.mocked(api.PUT).mockRejectedValue(new ApiError(422, { status: 422, code: "WRONG_PASSWORD", detail: "Your current password is not right." }));
    renderForm();
    fill("Current password", "nope-nope-nope");
    fill("New password", "my-own-secret");
    fill("New password, again", "my-own-secret");
    fireEvent.click(submit());
    expect((await screen.findByRole("alert")).textContent).toBe("That's not your current password.");
    expect(document.activeElement).toBe(screen.getByLabelText("Current password"));   // #1146: focused
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("stops an empty current password here, and says how long a paused one waits (#404, PASSWORD_PAUSED)", async () => {
    vi.mocked(api.PUT).mockRejectedValue(new ApiError(429, { status: 429, code: "PASSWORD_PAUSED", retryAfter: 61 }));
    renderForm();

    fill("New password", "my-own-secret");
    fill("New password, again", "my-own-secret");
    fireEvent.click(submit());
    expect((await screen.findByRole("alert")).textContent).toBe("Enter your password.");
    expect(api.PUT).not.toHaveBeenCalled();
    fill("Current password", "again-and-again");
    fireEvent.click(submit());
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Too many tries. Wait 2 minutes and try again, or reset your password."));
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("says anything else in a toast, in our words (FC2-7)", async () => {
    vi.mocked(api.PUT).mockRejectedValue(new Error("TypeError: something raw"));
    renderForm();
    fill("Current password", "nope-nope-nope");
    fill("New password", "my-own-secret");
    fill("New password, again", "my-own-secret");
    fireEvent.click(submit());
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Couldn't change your password. Try again.", expect.anything()));
  });
});
