import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { TestRouter } from "@/shared/navigation/testing";
import { SignInLinkPage } from "./SignInLinkPage";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn() } }));
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

function renderPage(url = "/sign-in-link?token=t1") {
  render(<QueryClientProvider client={new QueryClient()}><TestRouter url={url}><SignInLinkPage /></TestRouter></QueryClientProvider>);
}

describe("an admin's sign-in link (R7E-3, #1221)", () => {
  it("asks first, and only Log in uses the link", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { login: "rui" } } as never);
    vi.mocked(api.POST).mockResolvedValue({ data: { next: "/settings/security?restored=1" } } as never);
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    renderPage();
    expect(await screen.findByText("Log in as @rui?")).toBeTruthy();
    expect(api.POST).not.toHaveBeenCalled();                     // opening the page (a mail scanner) spends nothing
    fireEvent.click(screen.getByRole("button", { name: "Log in" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledWith("/api/public/sign-in-link", { body: { token: "t1" } }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith("/settings/security?restored=1"));
  });

  it("says when the link is spent or expired", async () => {
    vi.mocked(api.GET).mockRejectedValue(new ApiError(404, { status: 404, code: "SIGN_IN_LINK_INVALID" } as never));
    renderPage();
    expect(await screen.findByText("This sign-in link has expired or was already used. Ask an admin for a new one.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Log in" })).toBeNull();
  });
});
