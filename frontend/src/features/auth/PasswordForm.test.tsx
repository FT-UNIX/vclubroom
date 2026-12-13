import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { PasswordForm } from "./PasswordForm";

vi.mock("@/shared/api/client", () => ({ api: { PUT: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function renderForm() {
  render(<QueryClientProvider client={new QueryClient()}><PasswordForm /></QueryClientProvider>);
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
    expect(screen.queryByText("Use at least 10 characters.")).toBeNull();          // nothing red before a press
    // PT-30 (IV6-1): Change password stays enabled; a press says what's wrong and focuses it
    expect(submit().disabled).toBe(false);
    fireEvent.click(submit());
    expect(api.PUT).not.toHaveBeenCalled();
    expect(screen.getByText("Use at least 10 characters.")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("New password")));
    expect(screen.getByLabelText("New password").getAttribute("aria-invalid")).toBe("true");
    fill("New password", "my-own-secret");                                         // live from now on
    expect(screen.queryByText("Use at least 10 characters.")).toBeNull();
    expect(screen.getByText("The passwords don't match.")).toBeTruthy();            // IV6-2
    fill("New password, again", "my-own-secret");
    fireEvent.click(submit());

    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/me/password",
      { body: { currentPassword: "temporary-123", newPassword: "my-own-secret" } }));
    await waitFor(() => expect((screen.getByLabelText("Current password") as HTMLInputElement).value).toBe(""));
  });

  it("says at the field when the current password is wrong, and focuses it", async () => {
    vi.mocked(api.PUT).mockRejectedValue(new ApiError(400, { status: 400, code: "WRONG_PASSWORD" } as never));
    renderForm();

    fill("Current password", "nope-nope-nope");
    fill("New password", "my-own-secret");
    fill("New password, again", "my-own-secret");
    fireEvent.click(submit());
    expect(await screen.findByText("That's not your current password.")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Current password")));
    expect(toast.error).not.toHaveBeenCalled();
  });
});
