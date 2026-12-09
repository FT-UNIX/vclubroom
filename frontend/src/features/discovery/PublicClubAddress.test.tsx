import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { PublicClubProfilePage } from "./PublicClubProfilePage";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("An old club address (E04-S05)", () => {
  it("leads to the current one", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { clubId: "c1", slug: "ft-unix", name: "FT_UNIX" } } as never);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <TestRouter url="/clubs/unix-club/about" path="/clubs/:slug/about"><PublicClubProfilePage /></TestRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByRole("heading", { name: "FT_UNIX" })).toBeTruthy();
    expect(JSON.stringify(vi.mocked(api.GET).mock.calls)).toContain('"ft-unix"');       // fetched again at the new address
  });
});
