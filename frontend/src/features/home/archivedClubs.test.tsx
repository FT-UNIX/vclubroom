import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { useMyClubs } from "./api";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn() } }));

describe("Home's clubs (CM2-7, #1206)", () => {
  it("lists archived clubs last, and leaves out the rest", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: [
      { clubId: "a", status: "ARCHIVED" }, { clubId: "b", status: "ACTIVE" }, { clubId: "c", status: "PENDING_APPROVAL" }, { clubId: "d", status: "ACTIVE" },
    ] } as never);
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useMyClubs(), { wrapper });
    await waitFor(() => expect(result.current.data?.map((c) => c.clubId)).toEqual(["b", "d", "a"]));
  });
});
