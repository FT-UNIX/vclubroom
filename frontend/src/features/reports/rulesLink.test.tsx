import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReportDialog } from "./ReportButton";

vi.mock("@/shared/api/client", () => ({ api: { POST: vi.fn() } }));
afterEach(cleanup);

describe("report dialogs (E42-S09)", () => {
  it("link to the community rules in a new tab, so the report isn't lost", async () => {
    render(<QueryClientProvider client={new QueryClient()}><ReportDialog targetType="USER" targetId="u1" open onOpenChange={() => {}} /></QueryClientProvider>);
    const link = await screen.findByRole("link", { name: "Read the community rules" });   // the form loads on first open
    expect(link.getAttribute("href")).toBe("/rules");
    expect(link.getAttribute("target")).toBe("_blank");
  });
});
