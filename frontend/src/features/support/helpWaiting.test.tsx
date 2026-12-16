import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { useHelpWaiting, useMarkHelpSeen } from "./api";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn() } }));

afterEach(() => { cleanup(); vi.clearAllMocks(); localStorage.clear(); });

function Dot({ open }: { open?: { number: number; status: string; updatedAt: string } }) {
  useMarkHelpSeen(open);
  return <p>{useHelpWaiting() ? "dot" : "no dot"}</p>;
}

describe("Help & feedback's menu dot (#1464)", () => {
  it("lights for a request waiting for me until I open it, and again when it changes", async () => {
    let updatedAt = "2026-12-16T10:00:00Z";
    vi.mocked(api.GET).mockImplementation((async () => ({ data: [{ number: 7, status: "WAITING_ON_REPORTER", updatedAt }] })) as never);
    const client = new QueryClient();
    const { rerender } = render(<QueryClientProvider client={client}><Dot /></QueryClientProvider>);
    expect(await screen.findByText("dot")).toBeTruthy();
    rerender(<QueryClientProvider client={client}><Dot open={{ number: 7, status: "WAITING_ON_REPORTER", updatedAt }} /></QueryClientProvider>);
    expect(await screen.findByText("no dot")).toBeTruthy();                      // opened: still waiting, but seen
    updatedAt = "2026-12-16T11:00:00Z";                                          // the team wrote again
    rerender(<QueryClientProvider client={client}><Dot /></QueryClientProvider>);
    await client.invalidateQueries();
    await waitFor(() => expect(screen.getByText("dot")).toBeTruthy());
  });
});
