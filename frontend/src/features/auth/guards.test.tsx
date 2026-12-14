import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { useLocation } from "@/shared/navigation";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it } from "vitest";
import { RequireAdmin } from "./RequireAdmin";
import { RequireAuth } from "./RequireAuth";
import type { Me } from "./useMe";

afterEach(cleanup);

function LoginProbe() {
  const location = useLocation();
  return <p>login page {location.search}</p>;
}

/** Renders `element` at `path` with ["me"] already in the cache, so no request is made. */
function renderAt(path: string, me: Me | null, element: React.ReactNode) {
  const queryClient = new QueryClient();
  queryClient.setQueryData(["me"], me);
  render(
    <QueryClientProvider client={queryClient}>
      <TestRouter url={path} routes={{ "/login": <LoginProbe /> }}>{element}</TestRouter>
    </QueryClientProvider>,
  );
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