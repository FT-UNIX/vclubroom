import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { DeveloperSettings, PrivacySettings, SecuritySettings, SettingsIndex, SettingsLayout } from ".";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), PUT: vi.fn() } }));

function renderAt(path: string, provider: "LOCAL" | "FORTY_TWO" = "LOCAL") {
  vi.mocked(api.GET).mockImplementation(((p: string) => Promise.resolve({
    data: p === "/api/me" ? { id: "u1", login: "nina", provider, admin: false }
      : p === "/api/me/two-factor" ? { available: true, enabled: true }
      : p === "/api/me/sign-in-methods" ? { passwordSet: provider === "LOCAL", fortyTwoLinked: provider === "FORTY_TWO" } : [],
  })) as never);
  const router = createMemoryRouter([{
    path: "/settings", element: <SettingsLayout />, children: [
      { index: true, element: <SettingsIndex /> },
      { path: "security", element: <SecuritySettings /> },
      { path: "developer", element: <DeveloperSettings /> },
      { path: "privacy", element: <PrivacySettings /> },
    ],
  }, { path: "/people/:tab", element: <p>People page</p> }], { initialEntries: [path] });
  render(<QueryClientProvider client={new QueryClient()}><RouterProvider router={router} /></QueryClientProvider>);
  return router;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Settings (E34-S05)", () => {
  it("lists the eight pages, saying how things stand", async () => {
    renderAt("/settings");
    for (const title of ["Profile", "Privacy", "Notifications", "Appearance", "Account and security",
      "Calendar", "Connected apps", "Developer"]) {
      expect(screen.getByRole("link", { name: new RegExp(`^${title}`) }).getAttribute("href")).toMatch(/^\/settings\//);
    }
    expect(screen.getByText("Follows your device")).toBeTruthy();
    expect(await screen.findByText("Two-factor sign-in is on")).toBeTruthy();
  });

  it("sends old one-page anchors to their new page", async () => {
    const router = renderAt("/settings#tokens");
    await waitFor(() => expect(router.state.location.pathname).toBe("/settings/developer"));
    expect(router.state.location.hash).toBe("#tokens");
    expect(screen.getByRole("heading", { name: "Tokens" })).toBeTruthy();       // E20-S02
    expect(screen.getByRole("heading", { name: "Your apps" })).toBeTruthy();    // E20-S04
  });

  it("sends old friend links to People's requests (E59-S04)", async () => {
    for (const old of ["/settings/privacy#friends", "/settings#friends"]) {
      const router = renderAt(old);
      await waitFor(() => expect(router.state.location.pathname).toBe("/people/requests"));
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
    expect(screen.getByRole("heading", { name: "Sign-in methods" })).toBeTruthy();
    cleanup();
    renderAt("/settings/security", "FORTY_TWO");
    expect(await screen.findByRole("heading", { name: "Two-factor sign-in" })).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByRole("heading", { name: "Change password" })).toBeNull();
  });
});
