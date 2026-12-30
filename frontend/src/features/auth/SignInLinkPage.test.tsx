import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { TestRouter } from "@/shared/navigation/testing";
import { isSessionEnded, markSessionEnded } from "@/shared/lib/sessionEnded";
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

  it("keeps focus on Log in while it logs in, and a second press does nothing (LF-3, PT-30)", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { login: "rui" } } as never);
    vi.mocked(api.POST).mockReturnValue(new Promise(() => {}) as never);       // still logging in
    renderPage();
    const button = await screen.findByRole("button", { name: "Log in" });
    button.focus();
    fireEvent.click(button);
    const busy = await screen.findByRole("button", { name: "Logging in…" });
    expect(busy.getAttribute("aria-disabled")).toBe("true");
    expect(busy.hasAttribute("disabled")).toBe(false);
    expect(document.activeElement).toBe(busy);
    fireEvent.click(busy);
    expect(api.POST).toHaveBeenCalledTimes(1);
  });

  it("says when the link is spent or expired", async () => {
    vi.mocked(api.GET).mockRejectedValue(new ApiError(404, { status: 404, code: "SIGN_IN_LINK_INVALID" } as never));
    renderPage();
    expect(await screen.findByText("It was already used, or it's too old. Ask for a new one, and say an admin sent you a link.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Log in" })).toBeNull();
    expect(screen.getByText("This login link doesn't work any more")).toBeTruthy();                     // SD-9 (#1771)
    expect(screen.getByRole("link", { name: "Can't log in?" }).getAttribute("href")).toBe("/cant-log-in?what=OTHER");
    // 691-2: the code step's state: its h1 is the title and takes focus, then Go to the login page
    const title = screen.getByRole("heading", { level: 1, name: "This login link doesn't work any more" });
    await waitFor(() => expect(document.activeElement).toBe(title));
    expect(screen.getByRole("link", { name: "Go to the login page" }).getAttribute("href")).toBe("/login");
    expect(document.title).toContain("This login link doesn't work any more");
  });

  it("warns that continuing logs out whoever is logged in now (F351-4)", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({ data: { login: path === "/api/me" ? "ana" : "rui" } })) as never);
    renderPage();
    expect(await screen.findByText("You're logged in as @ana. Continuing logs you out of that account.")).toBeTruthy();
    expect(screen.getByText("Log in as @rui?")).toBeTruthy();
  });

  it("clears an ended session's banner once /me answers again (F351-5)", async () => {
    markSessionEnded();
    vi.mocked(api.GET).mockResolvedValue({ data: { login: "rui" } } as never);
    renderPage();
    await waitFor(() => expect(isSessionEnded()).toBe(false));
  });

  it("reads a used, expired or malformed link the same as an unknown one (F351-2)", async () => {
    for (const status of [400, 410]) {
      vi.mocked(api.GET).mockRejectedValue(new ApiError(status, { status } as never));
      renderPage();
      expect(await screen.findByText("It was already used, or it's too old. Ask for a new one, and say an admin sent you a link.")).toBeTruthy();
      cleanup();
    }
  });
});
