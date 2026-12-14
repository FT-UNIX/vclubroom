import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { TestRouter, type TestRouterHandle } from "@/shared/navigation/testing";
import { AboutSettings, DeveloperSettings, PrivacySettings, SecuritySettings, SettingsIndex } from ".";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), PUT: vi.fn() } }));

function renderAt(path: string, provider: "LOCAL" | "FORTY_TWO" = "LOCAL") {
  vi.mocked(api.GET).mockImplementation(((p: string) => Promise.resolve({
    data: p === "/api/me" ? { id: "u1", login: "nina", provider, admin: false }
      : p === "/api/me/two-factor" ? { available: true, enabled: true }
      : p === "/api/me/sign-in-methods" ? { passwordSet: provider === "LOCAL", fortyTwoLinked: provider === "FORTY_TWO" } : [],
  })) as never);
  // Each page on its own (on the shared TestRouter, so this runs in both apps): none of these is about the layout's list
  let router!: TestRouterHandle;
  render(<QueryClientProvider client={new QueryClient()}>
    <TestRouter url={path} path="/settings" onReady={(r) => { router = r; }} routes={{
      "/settings/security": <SecuritySettings />, "/settings/developer": <DeveloperSettings />,
      "/settings/privacy": <PrivacySettings />, "/people/:tab": <p>People page</p>,
    }}><SettingsIndex /></TestRouter>
  </QueryClientProvider>);
  return { get location() { return router.location(); } };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Settings (E34-S05)", () => {
  it("lists the pages, saying how things stand", async () => {
    renderAt("/settings");
    for (const title of ["Profile", "Privacy", "Notifications", "Appearance", "Account and security",
      "Calendar", "Connected apps", "Developer", "About"]) {
      expect(screen.getByRole("link", { name: new RegExp(`^${title}`) }).getAttribute("href")).toMatch(/^\/settings\//);
    }
    expect(screen.getByText("Follows your device")).toBeTruthy();
    expect(await screen.findByText("Two-factor login is on")).toBeTruthy();
  });

  it("sends old one-page anchors to their new page", async () => {
    const router = renderAt("/settings#tokens");
    await waitFor(() => expect(router.location.pathname).toBe("/settings/developer"));
    expect(router.location.hash).toBe("#tokens");
    expect(screen.getByRole("heading", { name: "Tokens" })).toBeTruthy();       // E20-S02
    expect(screen.getByRole("heading", { name: "Your apps" })).toBeTruthy();    // E20-S04
    await waitFor(() => expect(document.title).toBe("Settings › Developer · Clubroom"));        // R7F-14
  });

  it("sends old friend links to People's requests (E59-S04)", async () => {
    for (const old of ["/settings/privacy#friends", "/settings#friends"]) {
      const router = renderAt(old);
      await waitFor(() => expect(router.location.pathname).toBe("/people/requests"));
      cleanup();
    }
  });

  it("keeps Privacy to switches and blocked people, pointing to People for friends (E59-S04)", async () => {
    renderAt("/settings/privacy");
    expect(await screen.findByRole("heading", { name: "Privacy", level: 1 })).toBeTruthy();
    expect(screen.getByRole("link", { name: "People" }).getAttribute("href")).toBe("/people");
    for (const part of ["Activity", "Messages", "Blocked people"]) expect(screen.getByRole("heading", { name: part, level: 2 })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Friends" })).toBeNull();
  });

  it("offers a password change to accounts with a password only (E37-S01)", async () => {
    renderAt("/settings/security", "LOCAL");
    expect(await screen.findByRole("heading", { name: "Change password" }, { timeout: 3000 })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "How you log in" })).toBeTruthy();
    cleanup();
    renderAt("/settings/security", "FORTY_TWO");
    expect(await screen.findByRole("heading", { name: "Two-factor login" })).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByRole("heading", { name: "Change password" })).toBeNull();
  });

  it("About gives the version, the pages about Clubroom and Reload Clubroom (#1127)", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { current: "v1.5.0", releases: [] } } as never);
    render(<QueryClientProvider client={new QueryClient()}><TestRouter url="/settings/about"><AboutSettings /></TestRouter></QueryClientProvider>);
    expect(await screen.findByText("Clubroom App 1.5.0")).toBeTruthy();
    for (const [name, href] of [["Status", "/status"], ["What's new", "/changelog"], ["Community rules", "/rules"], ["Help & feedback", "/support"]]) {
      expect(screen.getByRole("link", { name: new RegExp(`^${name}`) }).getAttribute("href")).toBe(href);
    }
    expect(screen.getByRole("button", { name: "Reload Clubroom" })).toBeTruthy();
  });
});
