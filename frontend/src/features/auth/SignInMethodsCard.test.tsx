import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { answerConfirm, confirmAsked } from "@/shared/lib/confirmIdentity";
import { SignInMethodsCard } from "./SignInMethodsCard";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn(), PUT: vi.fn(), DELETE: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function wrap() {
  render(<QueryClientProvider client={new QueryClient()}><TestRouter><SignInMethodsCard /></TestRouter></QueryClientProvider>);
}

describe("Sign-in methods (E37-S01)", () => {
  it("back from linking 42 without a reason, says the neutral line (LF-1)", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { fortyTwoLinked: false, passwordSet: true, canRemovePassword: false, canUnlinkFortyTwo: false } } as never);
    render(<QueryClientProvider client={new QueryClient()}><TestRouter url="/settings/account?link-error=forty-two"><SignInMethodsCard /></TestRouter></QueryClientProvider>);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Linking 42 didn't work. Try again, or tell us if it keeps happening."));
  });

  it("a password account confirms with its password before going to 42", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { fortyTwoLinked: false, passwordSet: true, canRemovePassword: false, canUnlinkFortyTwo: false } } as never);
    vi.mocked(api.POST).mockResolvedValue({ data: { redirect: "/oauth2/authorization/fortytwo" } } as never);
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    wrap();
    expect(await screen.findByText("Not linked")).toBeTruthy();
    const remove = screen.getByRole("button", { name: "Remove" });       // AS-4: focusable, with its reason
    expect(remove.getAttribute("aria-disabled")).toBe("true");
    expect(document.getElementById(remove.getAttribute("aria-describedby")!)!.textContent).toBe("Link 42 first, so you can still log in.");
    fireEvent.click(screen.getByRole("button", { name: "Link 42" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));                                  // #404: empty, stopped here
    expect((await screen.findByRole("alert")).textContent).toBe("Enter your password.");
    expect(api.POST).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Your password, to confirm"), { target: { value: "secret-pass" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/me/sign-in-methods/forty-two", { body: { password: "secret-pass" } }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith("/oauth2/authorization/fortytwo"));
    vi.unstubAllGlobals();
  });

  it("a 42 account can't unlink without a password, and is asked to confirm it's you when needed", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { fortyTwoLinked: true, fortyTwoLogin: "ana", passwordSet: false, canUnlinkFortyTwo: false } } as never);
    vi.mocked(api.PUT).mockRejectedValue(new ApiError(403, { code: "SIGN_IN_AGAIN", detail: "Sign in again first" } as never));
    wrap();
    expect(await screen.findByText("Linked as ana")).toBeTruthy();
    const unlink = screen.getByRole("button", { name: "Unlink" });
    expect(unlink.getAttribute("aria-disabled")).toBe("true");
    expect(document.getElementById(unlink.getAttribute("aria-describedby")!)!.textContent).toBe("Add a password first, so you can still log in.");
    fireEvent.click(unlink);
    expect(api.PUT).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("New password"), { target: { value: "long-enough-1" } });
    fireEvent.change(screen.getByLabelText("New password, again"), { target: { value: "long-enough-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Set password" }));
    await waitFor(() => expect(confirmAsked()).not.toBeNull());            // SD-2: "Confirm it's you", not a log-in-again note
    expect(screen.queryByText(/last 10 minutes/)).toBeNull();
    answerConfirm(false);
  });

  it("a first password logs out other devices too unless unticked (SD-1, #1188)", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { fortyTwoLinked: true, fortyTwoLogin: "ana", passwordSet: false, canUnlinkFortyTwo: false } } as never);
    vi.mocked(api.PUT).mockResolvedValue({ data: { fortyTwoLinked: true, passwordSet: true } } as never);
    wrap();
    const tick = await screen.findByRole("checkbox", { name: "Log out other devices too" });
    expect(tick.getAttribute("aria-checked") ?? String((tick as HTMLInputElement).checked)).toBe("true");
    fireEvent.change(screen.getByLabelText("New password"), { target: { value: "long-enough-1" } });
    fireEvent.change(screen.getByLabelText("New password, again"), { target: { value: "long-enough-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Set password" }));
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/me/sign-in-methods/password",
      { body: { newPassword: "long-enough-1", logOutOtherDevices: true } }));
  });

  it("says a password that's too long under the new password, which gets focus, never as a toast (SR-3, #1800)", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { fortyTwoLinked: true, fortyTwoLogin: "ana", passwordSet: false, canUnlinkFortyTwo: false } } as never);
    vi.mocked(api.PUT).mockRejectedValue(new ApiError(400, { status: 400, code: "PASSWORD_TOO_LONG", detail: "Password is too long." }));
    wrap();
    const field = await screen.findByLabelText("New password");
    fireEvent.change(field, { target: { value: "long-enough-1" } });
    fireEvent.change(screen.getByLabelText("New password, again"), { target: { value: "long-enough-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Set password" }));
    await waitFor(() => expect(field.getAttribute("aria-invalid")).toBe("true"));
    expect(document.getElementById(field.getAttribute("aria-describedby")!)?.textContent).toMatch(/^Use a shorter password/);
    expect(document.activeElement).toBe(field);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("is never an empty card while it loads or after a failure (AS-2, #1708)", async () => {
    vi.mocked(api.GET).mockRejectedValue(new ApiError(500, { status: 500 }));
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TestRouter><SignInMethodsCard /></TestRouter></QueryClientProvider>);
    expect(await screen.findByText("Couldn't load your login methods.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});
