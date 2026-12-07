import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { useChangeBio } from "./api";

vi.mock("@/shared/api/client", () => ({ api: { PUT: vi.fn(), DELETE: vi.fn() } }));

const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;

/** E47-S06: a failed bio save is an error the caller shows, never a silent success. */
describe("bio save", () => {
  it("throws the server's reason", async () => {
    const failure = { error: { detail: "Nope." }, data: undefined };
    vi.mocked(api.PUT).mockResolvedValue(failure as never);
    vi.mocked(api.DELETE).mockResolvedValue(failure as never);
    const bio = renderHook(() => useChangeBio("ana"), { wrapper }).result.current;
    await expect(bio.mutateAsync("Hi")).rejects.toThrow("Nope.");
  });
});
