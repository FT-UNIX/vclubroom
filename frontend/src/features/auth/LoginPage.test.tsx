import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { useLocation } from "@/shared/navigation";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { loadPage } from "@/shared/lib/loadPage";
import { renderToStaticMarkup } from "react-dom/server";
import { LoginPage } from "./LoginPage";
import { loginViaLink, markLoginViaLink } from "./viaLink";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn() } }));
vi.mock("@/shared/lib/loadPage", () => ({ loadPage: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

/** Where Log in sent them, #part included (PW-2). */
function Here() {
  const { hash } = useLocation();
  return <p>club wizard{hash && ` at ${hash}`}</p>;
}

function renderLogin(path = "/login", me: object | null = null, waiting = false) {
  const queryClient = new QueryClient();
  queryClient.setQueryData(["me"], me);     // null: logged out
  queryClient.setQueryData(["auth", "two-factor"], waiting);   // no sign-in waiting for a code
  render(
    <QueryClientProvider client={queryClient}>
      <TestRouter url={path} path="/login" routes={{ "/clubs/new": <Here />, "/login/two-factor": <p>code page</p> }}><LoginPage /></TestRouter>
    </QueryClientProvider>,
  );
}

function submit(username: string, password: string) {
  fireEvent.change(screen.getByLabelText("Clubroom name"), { target: { value: username } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: password } });
  fireEvent.click(screen.getByRole("button", { name: "Log in with password" }));
}

describe("LoginPage before its code has loaded (#1564)", () => {
  it("has the page's heading (FV-5, #1741)", () => {
    renderLogin();
    expect(screen.getByRole("heading", { level: 1, name: "Log in to Clubroom" })).toBeTruthy();
  });

  it("posts the password form, never a GET with the password in the address, and says what works without JavaScript", () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(["me"], null);
    queryClient.setQueryData(["auth", "two-factor"], false);
    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}><TestRouter url="/login" path="/login"><LoginPage /></TestRouter></QueryClientProvider>,
    );
    const form = /<form[^>]*>/.exec(html)?.[0] ?? "";
    expect(form).toContain('method="post"');
    expect(form).not.toContain("action=");                              // the same address, ?returnTo= included
    expect(html).toContain("Clubroom needs JavaScript to log in.");
    expect(html).toContain('href="/oauth2/authorization/fortytwo"');
  });
});

describe("LoginPage", () => {
  it("after logging out of 42, says to log out of 42 intra too on someone else's device (SD-5, U-175 C)", async () => {
    renderLogin("/login?loggedOut=42");
    expect((await screen.findByText(/Logged in on someone else's device\? Also log out of/)).textContent)
      .toBe("Logged in on someone else's device? Also log out of 42 intra.");
    expect(screen.getByRole("link", { name: "42 intra" }).getAttribute("href")).toBe("https://intra.42.fr");
  });

  it("says once that this tab followed a logout in another (F408-3)", async () => {
    sessionStorage.setItem("clubroom:logged-out-elsewhere", "1");
    renderLogin();
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("You logged out in another tab."));
    expect(sessionStorage.getItem("clubroom:logged-out-elsewhere")).toBeNull();
    cleanup();
    renderLogin();
    expect(screen.getByRole("status").textContent).toBe("");                 // there, and empty: ready to announce
    expect(screen.queryByText("You logged out in another tab.")).toBeNull();
  });

  it("sends someone signing in to an app back to it with a full page load (E20-S05)", () => {
    const authorize = "/oauth2/authorize?response_type=code&client_id=vcr_app_x&scope=forum%3Aread";
    renderLogin(`/login?returnTo=${encodeURIComponent(authorize)}`, { id: "u-1", login: "ada" });

    expect(loadPage).toHaveBeenCalledWith(authorize, { replace: true });
  });

  it("tells someone only in the Piscine what Clubroom is for, as a notice, not an error (FD-10, #1309)", () => {
    renderLogin("/login?failure=piscine");
    // F408-3's region is always there, empty unless another tab logged out: the Piscine notice is the one with words
    const notice = screen.getAllByRole("status").find((region) => region.textContent)!;
    expect(screen.getAllByRole("status").filter((region) => region.textContent)).toHaveLength(1);
    expect(notice.textContent).toContain("Clubroom is for 42 students. It opens for you when you start the 42 cursus. Until then, you can look at clubs and campus events like any visitor.");
    expect(screen.getByRole("link", { name: "Browse clubs" }).getAttribute("href")).toBe("/clubs");
    expect(screen.queryByRole("alert")).toBeNull();                                // not a fault
    expect(within(notice).queryByRole("link", { name: "Can't log in?" })).toBeNull();   // the notice offers no help link
    // LP-1 (#1666): the page's own "Can't log in?" is there, one link to Can't log in
    expect(screen.getByRole("link", { name: "Can't log in?" }).getAttribute("href")).toBe("/cant-log-in");
  });

  it("says Clubroom was updated only to someone whose old login the cut ended (RD-2, AN-1)", () => {
    renderLogin("/login?ended=update");
    expect(screen.getByText("We've updated Clubroom. Log in again to carry on.")).toBeTruthy();
    cleanup();
    renderLogin("/login?ended=1");
    expect(screen.getByText("Your session ended. Log in again to carry on.")).toBeTruthy();
    expect(screen.queryByText(/We've updated Clubroom/)).toBeNull();
    cleanup();
    renderLogin("/login");
    expect(screen.queryByText(/We've updated Clubroom|Your session ended/)).toBeNull();      // a normal visit says nothing
  });

  it("shows only the Piscine notice, even with another reason in the address", () => {
    renderLogin("/login?failure=piscine&error=unavailable");
    expect(screen.getAllByRole("status").filter((region) => region.textContent)).toHaveLength(1);   // F408-3's stays empty
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps Log in focusable and says it's logging in while it works; a second press sends nothing (FR-1, #1702)", async () => {
    renderLogin();
    vi.mocked(api.POST).mockImplementation((() => new Promise(() => {})) as never);       // still logging in
    submit("ana", "a-long-password");
    const button = await screen.findByRole("button", { name: "Logging in…" });
    expect(button.hasAttribute("disabled")).toBe(false);
    expect(button.getAttribute("aria-busy")).toBe("true");
    fireEvent.click(button);
    expect(api.POST).toHaveBeenCalledTimes(1);
  });

  it("with the API down, shows the away state after 10 s, never the slow spinner (WR-6, #1748)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      vi.mocked(api.GET).mockRejectedValue(new ApiError(503, { status: 503, code: "SERVICE_UNAVAILABLE" }));
      render(<QueryClientProvider client={new QueryClient()}><TestRouter url="/login"><LoginPage /></TestRouter></QueryClientProvider>);
      expect(await screen.findByText("Loading…")).toBeTruthy();
      await act(async () => { await vi.advanceTimersByTimeAsync(10_500); });
      expect(await screen.findByText("Clubroom is updating")).toBeTruthy();
      expect(screen.queryByText("This is taking longer than usual.")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("tells a disabled account so, with Can't log in?, never the club-owner line (#1771, FD-1)", async () => {
    renderLogin();
    vi.mocked(api.POST).mockRejectedValue(new ApiError(403, { status: 403, code: "ACCOUNT_DISABLED", detail: "x" }));
    submit("ana", "a-long-password");
    expect(await screen.findByText("This account is disabled. If you think that's a mistake, tell us.")).toBeTruthy();
    expect(screen.getAllByRole("link", { name: "Can't log in?" }).some((a) => a.getAttribute("href") === "/cant-log-in?what=OTHER")).toBe(true);
  });

  it("says a dead login link in SD-9's words, with Can't log in? (#1771)", () => {
    renderLogin("/login?error=link");
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("This login link doesn't work any more.");
    expect(within(alert).getByRole("link", { name: "Can't log in?" })).toBeTruthy();
  });

  it("validates the form before calling the API", async () => {
    renderLogin();
    fireEvent.click(screen.getByRole("button", { name: "Log in with password" }));
    expect(await screen.findByText("Enter your Clubroom name.")).toBeTruthy();
    expect(api.POST).not.toHaveBeenCalled();
  });

  it("explains wrong credentials", async () => {
    vi.mocked(api.POST).mockRejectedValueOnce(new ApiError(401, { status: 401, code: "INVALID_CREDENTIALS" }));
    renderLogin();
    submit("admin", "wrong");
    expect(await screen.findByText("That Clubroom name or password isn't right.")).toBeTruthy();
  });

  it("says too many tries when the proxy's login limit answers (DZ-6), and the shared words otherwise", async () => {
    vi.mocked(api.POST).mockRejectedValueOnce(new ApiError(429, { status: 429, code: "LOGIN_RATE_LIMITED" }))
      .mockRejectedValueOnce(new ApiError(500, { status: 500 }));
    renderLogin();
    submit("admin", "wrong");
    expect(await screen.findByText("Too many tries. Wait a minute and try again.")).toBeTruthy();
    submit("admin", "wrong");
    expect(await screen.findByText("Something went wrong on our side. Try again.")).toBeTruthy();
  });

  it("in the tab an ended page opened, closes itself or says to go back (EF-1c, #1582)", async () => {
    const close = vi.fn();
    vi.stubGlobal("close", close);
    renderLogin("/login?ended=1&popup=1", { id: "u1", login: "admin", provider: "LOCAL" });
    expect(await screen.findByText("You're logged in. Go back to your other tab.")).toBeTruthy();
    expect(close).toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("goes back with the address's #part, which the redirect left on Log in's own address (PW-2, #1613)", async () => {
    renderLogin("/login?returnTo=%2Fclubs%2Fnew#rules", { id: "u1", login: "admin", provider: "LOCAL" });
    expect(await screen.findByText("club wizard at #rules")).toBeTruthy();
  });

  it("logs in and goes back to the page in returnTo", async () => {
    vi.mocked(api.POST).mockResolvedValueOnce({
      data: { id: "u1", login: "admin", displayName: "Administrator", provider: "LOCAL", admin: true },
    } as never);
    renderLogin("/login?returnTo=%2Fclubs%2Fnew");
    submit("admin", "secret");
    expect(await screen.findByText("club wizard")).toBeTruthy();
    expect(api.POST).toHaveBeenCalledWith("/api/auth/login", { body: { username: "admin", password: "secret" } });
  });

  it("a password login forgets an earlier link login in this tab, so its timeout says Log in again (691-1, #1400)", async () => {
    vi.mocked(api.POST).mockResolvedValueOnce({ data: { id: "u1", login: "admin", provider: "LOCAL" } } as never);
    markLoginViaLink();                                                     // a link login minutes ago, in this tab
    expect(loginViaLink()).toBe(true);
    renderLogin();
    submit("admin", "secret");
    await waitFor(() => expect(api.POST).toHaveBeenCalled());
    expect(loginViaLink()).toBe(false);
  });

  it("tells the user when Login with 42 failed", () => {
    renderLogin("/login?error");
    expect(screen.getByRole("alert").textContent).toContain("Logging in with 42 didn't work. Try again, or tell us if it keeps happening.");
  });

  it("says what went wrong with 42, with its next step (FD-1, #1195)", () => {
    renderLogin("/login?error=unavailable");
    expect(screen.getByRole("alert").textContent).toBe("42 isn't answering right now. Try again in a few minutes. If you've set a password, you can use it.");
    expect(screen.getByRole("button", { name: "Try again with 42" })).toBeTruthy();
    cleanup();
    renderLogin("/login?error=linked_elsewhere");
    expect(screen.getByRole("alert").textContent).toContain("Tell us and an admin will sort it out.");
    expect(screen.getByRole("link", { name: "Can't log in?" }).getAttribute("href")).toBe("/cant-log-in?what=OTHER");
    expect(screen.getByRole("button", { name: "Log in with 42" })).toBeTruthy();   // a permanent cause: no "Try again"
  });

  it("goes to the code page when the account has a second factor (E23-S02)", async () => {
    vi.mocked(api.POST).mockRejectedValue(new ApiError(401, { status: 401, code: "TWO_FACTOR_REQUIRED" }));
    renderLogin("/login?returnTo=%2Fclubs%2Fnew");

    submit("ada", "right-password");

    expect(await screen.findByText("code page")).toBeTruthy();
    expect(screen.queryByText("That Clubroom name or password isn't right.")).toBeNull();
  });

  it("sends a sign-in that waits for a code back to the code page", async () => {
    renderLogin("/login", null, true);

    expect(await screen.findByText("code page")).toBeTruthy();
  });

  it("says when 42 refused our app, with no Try again, and puts the cursor in the password (LG-2, #1363)", async () => {
    renderLogin("/login?error=app_rejected");
    expect(await screen.findByText(/Log in with 42 isn't working right now\. The problem is on our side/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again with 42" })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Password")));
  });

  it("warns before anyone tries when the server's 42 check says it's down (LG-3)", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string) =>
      Promise.resolve({ data: path === "/api/public/login-status" ? { fortyTwo: "refused" } : undefined })) as never);
    renderLogin();
    expect(await screen.findByText("Log in with 42 isn't working right now. We're fixing it. If you've set a password, you can use it.")).toBeTruthy();
  });
});
