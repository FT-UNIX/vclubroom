import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { useMemberSearch } from "./api";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn() } }));

describe("member pickers (#1212)", () => {
  it("never offer someone across a block", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { items: [{ userId: "u2", login: "bob", displayName: "Bob" }] } } as never);
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useMemberSearch("c1", "bo"), { wrapper });
    await waitFor(() => expect(result.current.data).toHaveLength(1));
    expect(api.GET).toHaveBeenCalledWith("/api/clubs/{clubId}/members", { params: { path: { clubId: "c1" }, query: { query: "bo", size: 8, excludeBlocked: true } } });
  });
});
