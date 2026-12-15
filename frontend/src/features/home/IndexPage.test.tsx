import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Me } from "@/features/auth";
import { TestRouter } from "@/shared/navigation/testing";
import { useLocation } from "@/shared/navigation";
import { noteRememberedLogin } from "@/shared/lib/sessionTabs";
import { IndexPage } from "./IndexPage";

vi.mock("./HomePage", () => ({ HomePage: () => <p>member home</p> }));
vi.mock("@/features/discovery", () => ({ LandingPage: () => <p>landing page</p> }));

afterEach(cleanup);

function LoginProbe() {
  const location = useLocation();
  return <p>login page{location.search}</p>;
}

function renderIndex(me: Me | null, url = "/") {
  const queryClient = new QueryClient();
  queryClient.setQueryData(["me"], me);
  render(<QueryClientProvider client={queryClient}>
    <TestRouter url={url} routes={{ "/login": <LoginProbe /> }}><IndexPage /></TestRouter>
  </QueryClientProvider>);
}

const student: Me = { id: "u1", login: "jdoe", displayName: "John Doe", provider: "FORTY_TWO", admin: false };

/** `/` is where a 42 login lands: Home there goes through the same gates as every member page (#1075). */
describe("IndexPage's gates (#1075)", () => {
  it("asks for a new password first, before Home", async () => {
    renderIndex({ ...student, passwordChangeRequired: true });
    expect(await screen.findByText("Choose a new password", {}, { timeout: 5000 })).toBeTruthy();   // loads on demand
    expect(screen.queryByText("member home")).toBeNull();
  });

  it("shows an administrator without a second factor only its setup", async () => {
    renderIndex({ ...student, admin: true, twoFactorSetupRequired: true });
    expect(await screen.findByText("Set up two-factor login", {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.queryByText("member home")).toBeNull();
  });

  it("welcomes a prepared student over Home", async () => {
    renderIndex({ ...student, welcomePending: true });
    expect(screen.getByText("member home")).toBeTruthy();
    expect(await screen.findByText("Welcome, John", {}, { timeout: 5000 })).toBeTruthy();
  });

  it("gives a member Home and a visitor the landing page", () => {
    renderIndex(student);
    expect(screen.getByText("member home")).toBeTruthy();
    cleanup();
    renderIndex(null);
    expect(screen.getByText("landing page")).toBeTruthy();
  });

  it("opens the installed app on Log in, saying the session ended when the device had a login (RD-3, R1236-2)", async () => {
    // the device's tabs last said someone was logged in; the app loads and /api/me answers nobody (a 401)
    localStorage.setItem("clubroom-session", JSON.stringify({ who: "t1", at: 1 }));
    noteRememberedLogin();
    localStorage.setItem("clubroom-session", JSON.stringify({ who: null, at: 2 }));   // what this tab says next
    renderIndex(null, "/?source=app");
    expect(await screen.findByText("login page?ended=1")).toBeTruthy();
    expect(screen.queryByText("landing page")).toBeNull();
    cleanup();

    localStorage.removeItem("clubroom-session");                                     // a first visit
    noteRememberedLogin();
    renderIndex(null, "/?source=app");
    expect(await screen.findByText("login page?from=app")).toBeTruthy();
  });
});
