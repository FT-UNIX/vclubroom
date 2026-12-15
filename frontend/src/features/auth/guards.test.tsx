import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { useLocation } from "@/shared/navigation";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RequireAdmin } from "./RequireAdmin";
import { RequireAuth } from "./RequireAuth";
import type { Me } from "./useMe";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function LoginProbe() {
  const location = useLocation();
  return <p>login page {location.search}</p>;
}

/** Renders `element` at `path` with ["me"] already in the cache, so no request is made. */
function renderAt(path: string, me: Me | null, element: React.ReactNode) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(["me"], me);
  render(
    <QueryClientProvider client={queryClient}>
      <TestRouter url={path} routes={{ "/login": <LoginProbe />, "/clubs/:slug/about": <AboutProbe /> }}>{element}</TestRouter>
    </QueryClientProvider>,
  );
}

function AboutProbe() {
  const location = useLocation();
  return <p>public page {location.pathname} {location.search}</p>;
}

const student: Me = { id: "u1", login: "jdoe", displayName: "John Doe", provider: "FORTY_TWO", admin: false };

describe("RequireAuth", () => {
  it("sends logged-out visitors to /login with the page to come back to", () => {
    renderAt("/clubs/new?draft=1", null, <RequireAuth>secret</RequireAuth>);
    expect(screen.getByText("login page ?returnTo=%2Fclubs%2Fnew%3Fdraft%3D1")).toBeTruthy();
  });

  it("keeps the part after # too, so an email's /settings/developer#tokens lands on Tokens (LO-1)", () => {
    renderAt("/settings/developer#tokens", null, <RequireAuth>secret</RequireAuth>);
    expect(screen.getByText("login page ?returnTo=%2Fsettings%2Fdeveloper%23tokens")).toBeTruthy();
  });

  it("shows a member's club link opened logged out the club's public page in its place (UXW-68, #1541)", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { slug: "robot-lab", name: "Robot Lab" } } as never);
    renderAt("/c/robot-lab/events#e1", null, <RequireAuth>secret</RequireAuth>);
    expect(await screen.findByText("public page /clubs/robot-lab/about ?returnTo=%2Fc%2Frobot-lab%2Fevents%23e1")).toBeTruthy();
  });

  it("brings an old club address back under the club's address now (P1541-3)", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { slug: "robot-lab", name: "Robot Lab" } } as never);
    renderAt("/c/robots/events", null, <RequireAuth>secret</RequireAuth>);
    expect(await screen.findByText("public page /clubs/robot-lab/about ?returnTo=%2Fc%2Frobot-lab%2Fevents")).toBeTruthy();
  });

  it("sends it to Log in when the club has no public page, or the server doesn't answer (UXW-68)", async () => {
    vi.mocked(api.GET).mockRejectedValue(new ApiError(404, { status: 404 }));
    renderAt("/c/hidden-club/events", null, <RequireAuth>secret</RequireAuth>);
    expect(await screen.findByText("login page ?returnTo=%2Fc%2Fhidden-club%2Fevents")).toBeTruthy();
    cleanup();
    vi.mocked(api.GET).mockRejectedValue(new ApiError(503, { status: 503 }));
    renderAt("/c/robot-lab", null, <RequireAuth>secret</RequireAuth>);
    expect(await screen.findByText("login page ?returnTo=%2Fc%2Frobot-lab")).toBeTruthy();   // an outage never reads as "no club"
  });

  it("shows an administrator without a second factor only its setup (E23-S03)", async () => {
    renderAt("/clubs/new", { ...student, admin: true, twoFactorSetupRequired: true }, <RequireAuth>secret</RequireAuth>);
    expect(await screen.findByText("Set up two-factor login", {}, { timeout: 5000 })).toBeTruthy();   // E21-S02: loads on demand
    expect(screen.queryByText("secret")).toBeNull();
    expect(screen.getByRole("button", { name: "Log out" })).toBeTruthy();
  }, 15_000);   // the setup page loads on demand: on a busy machine that alone took the default 5 s

  it("shows the page to logged-in users", () => {
    renderAt("/clubs/new", student, <RequireAuth>secret</RequireAuth>);
    expect(screen.getByText("secret")).toBeTruthy();
  });
});

describe("RequireAdmin", () => {
  it("tells non-admins the page is for admins only", () => {
    renderAt("/admin/approvals", student, <RequireAdmin>console</RequireAdmin>);
    expect(screen.getByText("You don't have access to this page.")).toBeTruthy();
    expect(screen.getByText("Ask an admin if you think you should have access.")).toBeTruthy();   // #822
    expect(screen.queryByText("console")).toBeNull();
  });

  it("shows the console to admins", () => {
    renderAt("/admin/approvals", { ...student, admin: true }, <RequireAdmin>console</RequireAdmin>);
    expect(screen.getByText("console")).toBeTruthy();
  });
});