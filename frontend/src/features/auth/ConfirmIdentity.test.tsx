import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { confirmed } from "@/shared/lib/confirmIdentity";
import { ConfirmIdentityDialog } from "./ConfirmIdentityDialog";

vi.mock("@/shared/api/client", () => ({ api: { POST: vi.fn() } }));

const again = () => new ApiError(403, { status: 403, code: "SIGN_IN_AGAIN", detail: "Confirm it's you first." });

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("confirm it's you (SD-2, #1188)", () => {
  it("asks for the password on SIGN_IN_AGAIN, then does the action again", async () => {
    render(<ConfirmIdentityDialog />);
    const action = vi.fn().mockRejectedValueOnce(again()).mockResolvedValueOnce("token made");
    vi.mocked(api.POST).mockResolvedValue({} as never);
    let result: Promise<string> | undefined;
    act(() => { result = confirmed(action); });

    fireEvent.change(await screen.findByLabelText("Password"), { target: { value: "s3cret" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await expect(result).resolves.toBe("token made");
    expect(api.POST).toHaveBeenCalledWith("/api/me/confirm-identity", { body: { password: "s3cret" } });
    expect(action).toHaveBeenCalledTimes(2);
  });

  it("says what was wrong, offers a two-factor code, and gives the error back on Cancel", async () => {
    render(<ConfirmIdentityDialog />);
    vi.mocked(api.POST).mockRejectedValue(new ApiError(400, { status: 400, code: "PASSWORD_WRONG", detail: "That password isn't right." }));
    let result: Promise<unknown> | undefined;
    act(() => { result = confirmed(() => Promise.reject(again())); });
    fireEvent.change(await screen.findByLabelText("Password"), { target: { value: "nope" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect((await screen.findByRole("alert")).textContent).toBe("That's not your password.");
    fireEvent.click(screen.getByRole("button", { name: "Use a two-factor code" }));
    fireEvent.change(screen.getByLabelText("Two-factor or recovery code"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("That code didn't work. Try again."));   // WQ-9
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await expect(result).rejects.toMatchObject({ code: "SIGN_IN_AGAIN" });
  });

  it("sends a 42-only account to log in with 42 again", async () => {
    render(<ConfirmIdentityDialog />);
    vi.mocked(api.POST).mockRejectedValue(new ApiError(403, { status: 403, code: "PROOF_REQUIRED" }));
    act(() => { void confirmed(() => Promise.reject(again())).catch(() => undefined); });
    fireEvent.change(await screen.findByLabelText("Password"), { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Log in with 42" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  });
});
