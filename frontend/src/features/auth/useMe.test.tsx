import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { useLocation } from "@/shared/navigation";
import { TestRouter } from "@/shared/navigation/testing";
import { RequireAuth } from "./RequireAuth";
import { TroubleBar } from "./ServerAway";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  sessionStorage.clear();
});

function LoginProbe() {
  return <p>login page {useLocation().search}</p>;
}

function renderGate() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TestRouter url="/clubs" routes={{ "/login": <LoginProbe /> }}><TroubleBar /><RequireAuth>secret</RequireAuth></TestRouter>
    </QueryClientProvider>,
  );
}

describe("who am I during a deploy (EF-1, #1136)", () => {
  it("a 502 with nobody known says Clubroom is updating, never Log in", async () => {
    vi.mocked(api.GET).mockRejectedValue(new ApiError(502, null));
    renderGate();
    expect(await screen.findByText("Clubroom is updating", {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.queryByText(/login page/)).toBeNull();
  });

  it("keeps the tab's last known person while the server is away, and says it's retrying", async () => {
    sessionStorage.setItem("clubroom.me", JSON.stringify({ id: "u1", login: "ana", displayName: "Ana" }));
    vi.mocked(api.GET).mockRejectedValue(new TypeError("Failed to fetch"));
    renderGate();
    expect(screen.getByText("secret")).toBeTruthy();
    expect(await screen.findByText("Clubroom is having trouble. Retrying…", {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.queryByText(/login page/)).toBeNull();
  });

  it("only a 401 logs out, and forgets the kept person", async () => {
    sessionStorage.setItem("clubroom.me", JSON.stringify({ id: "u1", login: "ana", displayName: "Ana" }));
    vi.mocked(api.GET).mockRejectedValue(new ApiError(401, null));
    renderGate();
    expect(await screen.findByText("login page ?returnTo=%2Fclubs")).toBeTruthy();
    expect(sessionStorage.getItem("clubroom.me")).toBeNull();
  });
});
