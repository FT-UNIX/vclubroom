import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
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
  it("a password account confirms with its password before going to 42", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { fortyTwoLinked: false, passwordSet: true, canRemovePassword: false, canUnlinkFortyTwo: false } } as never);
    vi.mocked(api.POST).mockResolvedValue({ data: { redirect: "/oauth2/authorization/fortytwo" } } as never);
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    wrap();
    expect(await screen.findByText("Not linked")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Remove" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Link 42 first, so you can still log in.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Link 42" }));
    fireEvent.change(screen.getByLabelText("Your password, to confirm"), { target: { value: "secret-pass" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/me/sign-in-methods/forty-two", { body: { password: "secret-pass" } }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith("/oauth2/authorization/fortytwo"));
    vi.unstubAllGlobals();
  });

  it("a 42 account can't unlink without a password, and is asked to sign in again when needed", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { fortyTwoLinked: true, fortyTwoLogin: "ana", passwordSet: false, canUnlinkFortyTwo: false } } as never);
    vi.mocked(api.PUT).mockRejectedValue(new ApiError(403, { code: "SIGN_IN_AGAIN", detail: "Sign in again first" } as never));
    wrap();
    expect(await screen.findByText("Linked as ana")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Unlink" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Add a password first, so you can still log in.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("New password"), { target: { value: "long-enough-1" } });
    fireEvent.change(screen.getByLabelText("New password again"), { target: { value: "long-enough-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Set password" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Log in again" })).toBeTruthy();
  });
  it("Confirm and Set password say what's wrong at the field instead of staying dead (PT-30)", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { fortyTwoLinked: false, passwordSet: true, canRemovePassword: false, canUnlinkFortyTwo: false } } as never);
    vi.mocked(api.POST).mockRejectedValue(new ApiError(400, { status: 400, code: "WRONG_PASSWORD" } as never));
    wrap();
    fireEvent.click(await screen.findByRole("button", { name: "Link 42" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(api.POST).not.toHaveBeenCalled();
    expect(screen.getByText("Fill this in.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Your password, to confirm"), { target: { value: "not-it" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(await screen.findByText("That's not your current password.")).toBeTruthy();       // at the field, not a toast
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Your password, to confirm")));
  });

  it("setting a password says the passwords don't match, at the field (IV6-2)", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { fortyTwoLinked: true, fortyTwoLogin: "ana", passwordSet: false, canUnlinkFortyTwo: false } } as never);
    wrap();
    fireEvent.change(await screen.findByLabelText("New password"), { target: { value: "long-enough-1" } });
    fireEvent.change(screen.getByLabelText("New password again"), { target: { value: "long-enough-2" } });
    fireEvent.click(screen.getByRole("button", { name: "Set password" }));
    expect(api.PUT).not.toHaveBeenCalled();
    expect(screen.getByText("The passwords don't match.")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("New password again")));
  });
});
