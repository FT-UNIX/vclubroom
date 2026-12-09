import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { InviteLinkPage } from "./InviteLinkPage";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn() } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function renderPage(preview: object | Error) {
  if (preview instanceof Error) vi.mocked(api.GET).mockRejectedValue(preview);
  else vi.mocked(api.GET).mockResolvedValue({ data: preview } as never);
  vi.mocked(api.POST).mockResolvedValue({ data: { membershipId: "m1" } } as never);
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TestRouter url="/invite/tok123" path="/invite/:token" routes={{ "/c/:slug": <p>club home</p> }}><InviteLinkPage /></TestRouter></QueryClientProvider>);
}

const base = { clubId: "c1", clubSlug: "go", clubName: "Go Club", expiresAt: "2026-12-05T10:00:00Z", alreadyMember: false };

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("InviteLinkPage", () => {
  it("joins the club and opens it", async () => {
    renderPage({ ...base, state: "ACTIVE" });
    fireEvent.click(await screen.findByRole("button", { name: "Join Go Club" }));
    expect(await screen.findByText("club home")).toBeTruthy();
    expect(api.POST).toHaveBeenCalledWith("/api/invite-links/{token}/join", { params: { path: { token: "tok123" } } });
  });

  it("says why a link no longer works, without a Join button", async () => {
    renderPage({ ...base, state: "USED_UP" });
    expect(await screen.findByText(/used as many times as it allows/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Join/ })).toBeNull();
  });

  it("tells a removed member the link can't bring them back, and points to a normal request (#376)", async () => {
    renderPage({ ...base, state: "REMOVED" });
    expect(await screen.findByText(/You were removed from this club/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Join/ })).toBeNull();
    expect(screen.getByRole("link", { name: "About the club" })).toBeTruthy();
  });

  it("sends members straight to the club", async () => {
    renderPage({ ...base, state: "ACTIVE", alreadyMember: true });
    expect(await screen.findByRole("link", { name: "Open the club" })).toBeTruthy();
  });

  it("says when a link doesn't exist", async () => {
    renderPage(new ApiError(404, { status: 404, code: "INVITE_LINK_NOT_FOUND" }));
    expect(await screen.findByText("Invite link not found")).toBeTruthy();
  });
});
