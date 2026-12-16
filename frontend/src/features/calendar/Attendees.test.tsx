import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { TestRouter } from "@/shared/navigation/testing";
import { Attendees } from "./Attendees";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn() } }));

afterEach(() => { cleanup(); vi.clearAllMocks(); });

function renderIt() {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <TestRouter><Attendees eventId="e1" /></TestRouter>
  </QueryClientProvider>);
}

describe("Who's coming (EM-6, #1734)", () => {
  it("keeps its heading with a skeleton while it loads", () => {
    vi.mocked(api.GET).mockReturnValue(new Promise(() => {}) as never);
    renderIt();
    expect(screen.getByRole("heading", { name: "Who's coming" })).toBeTruthy();
  });

  it("says it couldn't load who's coming, with Try again, and shows them once that works", async () => {
    vi.mocked(api.GET).mockRejectedValueOnce(new ApiError(500, { status: 500 } as never));
    renderIt();
    expect(screen.getByRole("heading", { name: "Who's coming" })).toBeTruthy();
    const retry = await screen.findByRole("button", { name: /Try again/ });
    expect(screen.getByText(/who's coming/i, { selector: "p, span, div" })).toBeTruthy();
    vi.mocked(api.GET).mockResolvedValueOnce({ data: [{ user: { id: "u1", displayName: "Ana Lopes", login: "alopes" }, status: "GOING" }] } as never);
    fireEvent.click(retry);
    expect(await screen.findByText("Ana Lopes")).toBeTruthy();
  });
});
