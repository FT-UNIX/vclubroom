import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { useLocation } from "@/shared/navigation";
import { TestRouter } from "@/shared/navigation/testing";
import { clearSessionEnded, markSessionEnded } from "@/shared/lib/sessionEnded";
import { RequireAuth } from "./RequireAuth";
import { SessionEndedBanner } from "./SessionEndedBanner";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn() } }));

function LoginProbe() {
  const location = useLocation();
  return <p>login page{location.search}</p>;
}

afterEach(() => { cleanup(); clearSessionEnded(); vi.clearAllMocks(); });

describe("switch day, client side (#1611)", () => {
  it("a fresh visit whose login the cut ended goes to Log in with why (SWW-2)", async () => {
    vi.mocked(api.GET).mockRejectedValue(new ApiError(401, { status: 401, code: "SESSION_ENDED_BY_UPDATE" } as never));
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TestRouter url="/clubs" routes={{ "/login": <LoginProbe /> }}><RequireAuth><p>members only</p></RequireAuth></TestRouter>
    </QueryClientProvider>);
    expect(await screen.findByText(/^login page\?ended=update&returnTo=/, {}, { timeout: 3000 })).toBeTruthy();
  });

  it("an open tab's banner says the same as Log in will (SWW-3)", () => {
    markSessionEnded("update");
    render(<QueryClientProvider client={new QueryClient()}><TestRouter><SessionEndedBanner /></TestRouter></QueryClientProvider>);
    expect(screen.getByRole("alert").textContent).toContain("We've updated Clubroom. Log in again to carry on.");
  });
});
