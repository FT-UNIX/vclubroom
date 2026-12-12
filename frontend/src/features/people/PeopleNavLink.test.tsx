import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { PeopleNavLink } from "./PeopleNavLink";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderAt(path: string, received: unknown[]) {
  vi.mocked(api.GET).mockResolvedValue({ data: { received, sent: [] } } as never);
  render(<QueryClientProvider client={new QueryClient()}><TestRouter url={path}>
    <PeopleNavLink className={({ isActive }) => (isActive ? "on" : "off")} />
  </TestRouter></QueryClientProvider>);
}

describe("People in the top bar (E59-S03)", () => {
  it("counts the requests waiting for me, and says so", async () => {
    renderAt("/", [{ id: "r1" }, { id: "r2" }]);
    const link = await screen.findByRole("link", { name: "People, 2 friend requests" });
    expect(link.getAttribute("href")).toBe("/people");
    expect(link.textContent).toBe("People2");
    expect(link.className).toContain("off");
  });

  it("is current on every People tab, and plain when nobody's waiting", async () => {
    renderAt("/people/followers", []);
    const link = screen.getByRole("link", { name: "People" });
    expect(link.className).toContain("on");
    expect(link.getAttribute("aria-current")).toBe("page");
  });
});
