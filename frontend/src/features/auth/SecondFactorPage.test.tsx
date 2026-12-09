import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { SecondFactorPage } from "./SecondFactorPage";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn() }, csrfHeader: () => ({}) }));
vi.mock("@/shared/lib/loadPage", () => ({ loadPage: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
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
  });

  it("goes back to the login form when nothing waits for a code", async () => {
    renderPage(false);

    expect(await screen.findByText("login form")).toBeTruthy();
  });

  it("goes back to the login form when the waiting sign-in has ended", async () => {
    vi.mocked(api.POST).mockRejectedValue(new ApiError(409, { status: 409, code: "NO_SIGN_IN_WAITING" }));
    renderPage(true);

    fireEvent.change(await screen.findByLabelText("Code"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    await waitFor(() => expect(screen.getByText("login form")).toBeTruthy());
  });
});
