import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { SecondFactorPage } from "./SecondFactorPage";
import { markLoginViaLink } from "./viaLink";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn() }, csrfHeader: () => ({}) }));
vi.mock("@/shared/lib/loadPage", () => ({ loadPage: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  sessionStorage.clear();
});

function renderPage(waiting: boolean, path = "/login/two-factor?returnTo=%2Fclubs%2Fnew") {
  vi.mocked(api.GET).mockResolvedValue({ data: { waiting } } as never);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <TestRouter url={path} path="/login/two-factor" routes={{ "/login": <p>login form</p>, "/clubs/new": <p>club wizard</p> }}><SecondFactorPage /></TestRouter>
    </QueryClientProvider>,
  );
  return queryClient;
}

describe("SecondFactorPage", () => {
  it("finishes signing in with the app's code, then goes on to returnTo", async () => {
    vi.mocked(api.POST).mockResolvedValue({ data: { id: "u-1", login: "ada" } } as never);
    const queryClient = renderPage(true);

    const field = await screen.findByLabelText("Code");
    expect(field.getAttribute("autocomplete")).toBe("one-time-code");
    fireEvent.change(field, { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    expect(await screen.findByText("club wizard")).toBeTruthy();
    expect(api.POST).toHaveBeenCalledWith("/api/auth/two-factor", { body: { code: "123456" } });
    expect(queryClient.getQueryData(["me"])).toEqual({ id: "u-1", login: "ada" });
  });

  it("takes a recovery code instead, and shows why a code was refused", async () => {
    vi.mocked(api.POST).mockRejectedValue(new ApiError(400, {
      status: 400, code: "TWO_FACTOR_RECOVERY_CODE_WRONG", detail: "That recovery code isn't right, or was already used.",
    }));
    renderPage(true);

    fireEvent.click(await screen.findByRole("button", { name: "Use a recovery code instead" }));
    fireEvent.change(screen.getByLabelText("Recovery code"), { target: { value: "abcde-fghjk" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    expect((await screen.findByRole("alert")).textContent).toBe("That recovery code isn't right, or was already used.");
    expect(api.POST).toHaveBeenCalledWith("/api/auth/two-factor", { body: { recoveryCode: "abcde-fghjk" } });
    // PW-C (#1147): what was typed stays, marked, for fixing a typo
    const field = screen.getByLabelText("Recovery code") as HTMLInputElement;
    expect(field.value).toBe("abcde-fghjk");
    expect(field.getAttribute("aria-invalid")).toBe("true");
  });

  it("the app's code uses the number keypad, and Continue says why it waits (#1147)", async () => {
    renderPage(true);
    const field = await screen.findByLabelText("Code");
    expect(field.getAttribute("inputmode")).toBe("numeric");
    fireEvent.change(field, { target: { value: "123" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByRole("alert").textContent).toBe("Enter all 6 digits.");
    expect(api.POST).not.toHaveBeenCalled();
    expect(screen.getAllByRole("link", { name: "Lost your phone and codes?" })).toHaveLength(1);              // one way out, not two
  });

  it("offers a way out to someone who lost their phone and their codes (SR-1b)", async () => {
    renderPage(true);
    expect((await screen.findByRole("link", { name: "Lost your phone and codes?" })).getAttribute("href")).toBe("/cant-log-in?what=LOST_2FA");
  });

  it("goes back to the login form when nothing waits for a code", async () => {
    renderPage(false);

    expect(await screen.findByText("login form")).toBeTruthy();
  });

  it("says the 5 minutes, and when they ran out says so with a way back (#1183, R5A-2)", async () => {
    vi.mocked(api.POST).mockRejectedValue(new ApiError(409, { status: 409, code: "NO_SIGN_IN_WAITING" }));
    renderPage(true);

    expect(await screen.findByText(/Enter the code within 5 minutes\./)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Code"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    const heading = await screen.findByRole("heading", { level: 1, name: "That took too long. Log in again." });   // F348-1
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(screen.getByRole("link", { name: "Log in" }).getAttribute("href")).toContain("/login?returnTo=");
    expect(document.title).toBe("Log in again · Clubroom");
  });

  it("says it couldn't check the login when the check fails, never that it took too long (F348-2)", async () => {
    vi.mocked(api.GET).mockRejectedValue(new TypeError("Failed to fetch"));
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <TestRouter url="/login/two-factor" path="/login/two-factor" routes={{ "/login": <p>login form</p> }}><SecondFactorPage /></TestRouter>
      </QueryClientProvider>,
    );
    expect((await screen.findByRole("alert")).textContent).toContain("Couldn't check your login.");
    expect(screen.getByRole("heading", { level: 1, name: "Two-factor login" })).toBeTruthy();   // F348-5
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.queryByText("That took too long. Log in again.")).toBeNull();
    expect(screen.queryByText("login form")).toBeNull();
  });

  it("says an admin's sign-in link that stopped working doesn't work any more, never a wrong code (#1400, SD-9)", async () => {
    markLoginViaLink();
    vi.mocked(api.POST).mockRejectedValue(new ApiError(404, { status: 404, code: "SIGN_IN_LINK_INVALID" }));
    renderPage(true);
    fireEvent.change(await screen.findByLabelText("Code"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    const title = await screen.findByRole("heading", { name: "This login link doesn't work any more" });
    await waitFor(() => expect(document.activeElement).toBe(title));                 // PT-2
    expect(screen.getByText("It was already used, or it's too old. Ask for a new one, and say an admin sent you a link.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Can't log in?" }).getAttribute("href")).toBe("/cant-log-in?what=OTHER");   // as /sign-in-link's
    expect(screen.getByRole("link", { name: "Go to the login page" }).getAttribute("href")).toBe("/login");
    expect(screen.queryByLabelText("Code")).toBeNull();                                // the typed code is gone
    expect(screen.queryByText(/code didn't work|isn't right/)).toBeNull();
    expect(sessionStorage.length).toBe(0);
  });

  it("asks to open the emailed link again when a link login's code step times out (SD-9)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });                                     // only the clock: the 5 minutes pass
    try {
      markLoginViaLink();
      vi.mocked(api.POST).mockRejectedValue(new ApiError(409, { status: 409, code: "NO_SIGN_IN_WAITING" }));
      renderPage(true);
      fireEvent.change(await screen.findByLabelText("Code"), { target: { value: "123456" } });
      vi.setSystemTime(Date.now() + 5 * 60 * 1000);
      fireEvent.click(screen.getByRole("button", { name: "Continue" }));
      expect(await screen.findByRole("heading", { name: "That took too long. Open the link from your email again." })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a link login whose sign-in is gone well inside the 5 minutes was used elsewhere: the dead link, not too long (691-3)", async () => {
    markLoginViaLink();
    vi.mocked(api.POST).mockRejectedValue(new ApiError(409, { status: 409, code: "NO_SIGN_IN_WAITING" }));
    renderPage(true);
    fireEvent.change(await screen.findByLabelText("Code"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("heading", { level: 1, name: "This login link doesn't work any more" })).toBeTruthy();
    expect(screen.queryByText(/That took too long/)).toBeNull();
  });

  it("says a malformed answer in its own words, and the server's line only for a wrong code (SX-2, #1676)", async () => {
    vi.mocked(api.POST).mockRejectedValue(new ApiError(400, { status: 400, code: "VALIDATION_FAILED", detail: "code: must match \\d{6}" }));
    renderPage(true);
    fireEvent.change(await screen.findByLabelText("Code"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect((await screen.findByRole("alert")).textContent).toBe("That code didn't work. Try again.");
  });
});
