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

  it("counts every report queue on Reports, and only decisions on Clubs (#1064 AC-7)", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({ data:
      path === "/api/admin/reports/club-content" ? { items: [], totalElements: 2 }
        : path === "/api/admin/reports" ? [{ id: "p1" }, { id: "p2" }]
        : path === "/api/community/reports" ? [{ id: "c1" }]
        : path === "/api/admin/clubs" ? { items: [{ clubId: "orphan" }], page: 0, size: 100, totalElements: 3 }   // ownerless too
        : { items: [], page: 0, size: 100, totalElements: 1 },
    })) as never);
    render(<QueryClientProvider client={new QueryClient()}><TestRouter url="/admin"><AdminLayout /></TestRouter></QueryClientProvider>);
    expect(await screen.findByRole("link", { name: "Reports, 5 waiting" })).toBeTruthy();   // club content, people, Community
    expect(screen.getByRole("link", { name: "Clubs, 4 waiting" })).toBeTruthy();             // 3 to approve + 1 revival, no owner apart
  });
});

