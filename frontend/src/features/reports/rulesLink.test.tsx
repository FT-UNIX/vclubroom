import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ReportDialog } from "./ReportButton";

vi.mock("@/shared/api/client", () => ({ api: { POST: vi.fn() } }));
afterEach(cleanup);

describe("report dialogs (E42-S09)", () => {
  it("link to the community rules in a new tab, so the report isn't lost", async () => {
    render(<QueryClientProvider client={new QueryClient()}><ReportDialog targetType="USER" targetId="u1" open onOpenChange={() => {}} /></QueryClientProvider>);
    const link = await screen.findByRole("link", { name: "Read the community rules (opens in a new tab)" });   // the form loads on first open
    expect(link.getAttribute("href")).toBe("/rules");
    expect(link.getAttribute("target")).toBe("_blank");
  });

  it("keep Send report enabled, and without a reason say so and go to the first choice (KA-5)", async () => {
    render(<QueryClientProvider client={new QueryClient()}><ReportDialog targetType="USER" targetId="u1" open onOpenChange={() => {}} /></QueryClientProvider>);
    const send = await screen.findByRole("button", { name: "Send report" });
    expect((send as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(send);
    expect((await screen.findByRole("alert")).textContent).toBe("Choose why.");
    const first = screen.getAllByRole("radio")[0]!;
    expect(document.activeElement).toBe(first);
    expect(screen.getByRole("radiogroup").getAttribute("aria-describedby")).toBe("report-why-error");
    expect(api.POST).not.toHaveBeenCalled();
  });
});
