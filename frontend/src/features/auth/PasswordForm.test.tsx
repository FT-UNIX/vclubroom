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
    expect(submit().disabled).toBe(true);
    fill("New password", "my-own-secret");
    expect(screen.getByText("The two don't match.")).toBeTruthy();
    fill("New password, again", "my-own-secret");
    fireEvent.click(submit());

    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/me/password",
      { body: { currentPassword: "temporary-123", newPassword: "my-own-secret" } }));
    await waitFor(() => expect((screen.getByLabelText("Current password") as HTMLInputElement).value).toBe(""));
  });

  it("says when the current password is wrong", async () => {
    vi.mocked(api.PUT).mockRejectedValue(new Error("Your current password is not right."));
    renderForm();

    fill("Current password", "nope-nope-nope");
    fill("New password", "my-own-secret");
    fill("New password, again", "my-own-secret");
    fireEvent.click(submit());
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Your current password is not right."));
  });

  it("says a wrong current password under that field, focused, not in a toast (#1146, FC2-4)", async () => {
    vi.mocked(api.PUT).mockRejectedValue(new ApiError(422, { status: 422, code: "WRONG_PASSWORD", detail: "Your current password is not right." }));
    renderForm();
    fill("Current password", "nope-nope-nope");
    fill("New password", "my-own-secret");
    fill("New password, again", "my-own-secret");
    fireEvent.click(submit());
    const field = screen.getByLabelText("Current password");
    await waitFor(() => expect(field.getAttribute("aria-invalid")).toBe("true"));
    expect(document.getElementById(field.getAttribute("aria-describedby") ?? "")?.textContent).toBeTruthy();
    expect(document.activeElement).toBe(field);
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
