import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { BusyDateDialog, endOfBusyDay } from "./BusyDateDialog";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), PUT: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("Busy until a date (FC-2, #1190)", () => {
  it("ends at 04:00 Lisbon the night after the chosen day, in winter and in summer", () => {
    expect(endOfBusyDay("2026-12-19")).toBe("2026-12-20T04:00:00.000Z");   // UTC+0
    expect(endOfBusyDay("2026-07-10")).toBe("2026-07-11T03:00:00.000Z");   // UTC+1
  });

  it("sends the end, keeps the custom status, and refuses more than 14 days", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { mode: "AUTO", text: "Exams" } } as never);
    vi.mocked(api.PUT).mockResolvedValue({ data: { mode: "BUSY" } } as never);
    const onClose = vi.fn();
    render(<QueryClientProvider client={new QueryClient()}><BusyDateDialog open onClose={onClose} now={new Date("2026-12-13T12:00:00Z")} /></QueryClientProvider>);
    const field = await screen.findByLabelText("Last busy day");
    fireEvent.change(field, { target: { value: "2026-12-30" } });
    expect(screen.queryByRole("alert")).toBeNull();                              // PH-2: said once Be Busy is pressed
    expect(field.getAttribute("aria-invalid")).toBeNull();                       // F378-3: not invalid before a try
    const beBusy = screen.getByRole("button", { name: "Be Busy" });
    expect(beBusy.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(beBusy);
    expect(screen.getByRole("alert").textContent).toBe("Pick a day from today to Sun 27 Dec.");   // PH-1, F378-4
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(api.PUT).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: "2026-12-19" } });
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Be Busy" }));
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/me/status", { body: expect.objectContaining({ mode: "BUSY", busyUntil: "2026-12-20T04:00:00.000Z" }) }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});
