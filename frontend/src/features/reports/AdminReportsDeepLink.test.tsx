import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { TestRouter } from "@/shared/navigation/testing";
import { AdminReportsPage } from "./AdminReportsPage";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn() } }));

const clubRow = {
  clubName: "Robot Lab", clubSlug: "robot-lab", reporters: 2, reportIds: ["r-club-1", "r-club-2"],
  report: { id: "r-club-1", targetType: "POST", reason: "Spam", excerpt: "Buy now" },
};

function renderAt(url: string) {
  vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({ data:
    path === "/api/admin/reports/club-content" ? { items: [clubRow], totalElements: 1 }
      : path === "/api/admin/reports" ? [{ id: "r-person", targetType: "USER", reason: "HARASSMENT", targetAuthor: { displayName: "Mo" } }]
        : path === "/api/community/reports" ? [{ id: "r-community" }] : null })) as never);
  render(<QueryClientProvider client={new QueryClient()}><TestRouter url={url}><AdminReportsPage /></TestRouter></QueryClientProvider>);
}

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("/admin/reports?report= finds the report in any queue (NM-3, #1673)", () => {
  it("opens at a club report's row, by any of the reports it stands for", async () => {
    renderAt("/admin/reports?report=r-club-2");
    const row = (await screen.findByText("Buy now")).closest("li")!;
    await waitFor(() => expect(document.activeElement).toBe(row));
    expect(row.hasAttribute("data-jump-target")).toBe(true);
    expect(screen.queryByText("This report isn't available.")).toBeNull();
  });

  it("opens at a person's report, and at Community's line for one of theirs", async () => {
    renderAt("/admin/reports?report=r-person");
    await waitFor(() => expect(document.activeElement?.textContent).toContain("Mo"));
    cleanup();
    renderAt("/admin/reports?report=r-community");
    await waitFor(() => expect(document.activeElement?.textContent).toContain("1 open Community report."));
  });

  it("says once, at the top, when no queue has it", async () => {
    renderAt("/admin/reports?report=gone");
    expect(await screen.findByText("This report isn't available.")).toBeTruthy();
    expect(screen.getAllByText("This report isn't available.")).toHaveLength(1);
  });
});
