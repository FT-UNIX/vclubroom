import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { AdminLayout } from "./AdminLayout";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn() } }));

afterEach(cleanup);

describe("AdminLayout", () => {
  it("shows how many club and revival requests wait", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({
      data: { items: [], page: 0, size: 100, totalElements: path === "/api/admin/clubs" ? 3 : 1 },
    })) as never);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <TestRouter url="/admin/approvals">
          <AdminLayout />
        </TestRouter>
      </QueryClientProvider>,
    );
    // E34-S06: the Clubs section counts what waits in it, and its own tabs say which
    const clubs = await screen.findByRole("link", { name: "Clubs, 4 waiting" });
    expect(clubs.getAttribute("href")).toBe("/admin/clubs");
    expect(clubs.getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("link", { name: "To approve (3)" }).getAttribute("href")).toBe("/admin/approvals");
    expect(screen.getByRole("link", { name: "Revivals (1)" })).toBeTruthy();
    for (const section of ["Overview", "People", "Reports", "Apps", "Campus groups", "Community", "Health", "Audit log"]) {
      expect(screen.getByRole("link", { name: new RegExp(`^${section}`) })).toBeTruthy();
    }
  });
});
