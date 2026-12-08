import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { useDeletePost, useDeleteRoomMessage } from "./api";

vi.mock("@/shared/api/client", () => ({ api: { PUT: vi.fn(), DELETE: vi.fn() } }));

const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;

/** E47-S06: a failed delete of a Community post or room message is an error the caller shows, never a silent success. */
describe("delete of a Community post or room message", () => {
  it("throws the server's reason", async () => {
    const failure = { error: { detail: "Nope." }, data: undefined };
    vi.mocked(api.PUT).mockResolvedValue(failure as never);
    vi.mocked(api.DELETE).mockResolvedValue(failure as never);
    const post = renderHook(() => useDeletePost(), { wrapper }).result.current;
    const message = renderHook(() => useDeleteRoomMessage(), { wrapper }).result.current;
    await expect(post.mutateAsync("p1")).rejects.toThrow("Nope.");
    await expect(message.mutateAsync(7)).rejects.toThrow("Nope.");
  });
});
