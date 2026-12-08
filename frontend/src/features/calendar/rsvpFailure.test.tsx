import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { useRsvp } from "./api";

vi.mock("@/shared/api/client", () => ({ api: { PUT: vi.fn(), DELETE: vi.fn() } }));

const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;

/** E47-S06: a failed RSVP is an error the caller shows, never a silent success. */
describe("RSVP", () => {
  it("throws the server's reason", async () => {
    const failure = { error: { detail: "Nope." }, data: undefined };
    vi.mocked(api.PUT).mockResolvedValue(failure as never);
    vi.mocked(api.DELETE).mockResolvedValue(failure as never);
    const rsvp = renderHook(() => useRsvp("e1"), { wrapper }).result.current;
    await expect(rsvp.mutateAsync("GOING")).rejects.toThrow("Nope.");
    await expect(rsvp.mutateAsync(null)).rejects.toThrow("Nope.");
  });
});
