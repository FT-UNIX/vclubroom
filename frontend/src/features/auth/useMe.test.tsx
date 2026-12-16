import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readDraft } from "@/shared/chat/placeDrafts";
import { followSessionAcrossTabs, tagOf } from "@/shared/lib/sessionTabs";
import { signedInAs } from "@/shared/lib/signedInAs";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { ApiError } from "@/shared/api/errors";
import { useLocation } from "@/shared/navigation";
import { TestRouter } from "@/shared/navigation/testing";
import { RequireAuth } from "./RequireAuth";
import { TroubleBar } from "./ServerAway";
import { useWhoAmI } from "./useMe";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  sessionStorage.clear();
  localStorage.clear();
});

/** This tab last knew Ana; the tabs last said `said` (Ana herself unless another tab logged in or out since). */
function keptAna(said: string | null = "u1") {
  sessionStorage.setItem("clubroom.me", JSON.stringify({ tag: tagOf("u1"), me: { id: "u1", login: "ana", displayName: "Ana" } }));
  localStorage.setItem("clubroom-session", JSON.stringify({ who: tagOf(said), at: 1 }));
}

function LoginProbe() {
  return <p>login page {useLocation().search}</p>;
}

function renderGate() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TestRouter url="/clubs" routes={{ "/login": <LoginProbe /> }}><TroubleBar /><RequireAuth>secret</RequireAuth></TestRouter>
    </QueryClientProvider>,
  );
}

describe("who am I during a deploy (EF-1, #1136)", () => {
  it("a 503 with nobody known says Clubroom is updating, never Log in", async () => {
    vi.mocked(api.GET).mockRejectedValue(new ApiError(503, { status: 503, code: "SERVICE_UNAVAILABLE" }));
    renderGate();
    expect(await screen.findByText("Clubroom is updating", {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.getByRole("link", { name: "See Clubroom's status" }).getAttribute("href")).toBe("/status");   // F432-3
    expect(screen.queryByText(/login page/)).toBeNull();
  });

  it("any other failure says Clubroom is having trouble, not updating (WG-12, #1748)", async () => {
    vi.mocked(api.GET).mockRejectedValue(new ApiError(502, null));
    renderGate();
    expect(await screen.findByText("Clubroom is having trouble", {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.getByText("This page keeps trying by itself.")).toBeTruthy();
    expect(screen.queryByText("Clubroom is updating")).toBeNull();
  });

  it("offline, says so in the offline page's words (WG-12, #1748)", async () => {
    const onLine = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    vi.mocked(api.GET).mockRejectedValue(new TypeError("Failed to fetch"));
    renderGate();
    expect(await screen.findByText("You're offline.", {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.queryByText("Clubroom is updating")).toBeNull();
    onLine.mockRestore();
  });

  it("keeps the tab's last known person while the server is away, and says it's retrying", async () => {
    keptAna();
    vi.mocked(api.GET).mockRejectedValue(new TypeError("Failed to fetch"));
    renderGate();
    expect(screen.getByText("secret")).toBeTruthy();
    expect(await screen.findByText("Clubroom is having trouble. Trying again…", {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.queryByText(/login page/)).toBeNull();
  });

  it("only a 401 logs out, and forgets the kept person", async () => {
    keptAna();
    vi.mocked(api.GET).mockRejectedValue(new ApiError(401, null));
    renderGate();
    expect(await screen.findByText("login page ?returnTo=%2Fclubs")).toBeTruthy();
    expect(sessionStorage.getItem("clubroom.me")).toBeNull();
  });

  it("never starts as the kept person once another tab said someone else (#432 review)", async () => {
    keptAna("u2");                                             // Bea logged in in another tab since
    sessionStorage.setItem("clubroom:u:u1:draft.c1", "Ana's half thought");
    vi.mocked(api.GET).mockReturnValue(new Promise(() => {}) as never);   // the server hasn't answered
    const client = new QueryClient();
    const said = vi.spyOn(BroadcastChannel.prototype, "postMessage");
    const stop = followSessionAcrossTabs(client, vi.fn());
    function Name() { return <p>name: {useWhoAmI().me?.displayName ?? "none"}</p>; }
    render(<QueryClientProvider client={client}><TestRouter url="/clubs"><Name /></TestRouter></QueryClientProvider>);
    expect(screen.getByText("name: none")).toBeTruthy();
    expect(screen.queryByText(/Ana/)).toBeNull();
    expect(said).not.toHaveBeenCalled();                       // nobody is told it's Ana
    expect(JSON.parse(localStorage.getItem("clubroom-session")!).who).toBe(tagOf("u2"));
    expect(signedInAs()).toBeUndefined();
    expect(readDraft("c1")).toBe("");                          // Ana's drafts stay unread
    stop();
    said.mockRestore();
  });

  it("keeps only what the shell shows (F432-1)", async () => {
    vi.mocked(api.GET).mockResolvedValue({ data: { id: "u1", login: "ana", displayName: "Ana", email: "ana@example.org", admin: true } } as never);
    renderGate();
    await screen.findByText("secret");
    await waitFor(() => expect(sessionStorage.getItem("clubroom.me")).toBeTruthy());
    const kept = JSON.parse(sessionStorage.getItem("clubroom.me")!) as { me: Record<string, unknown> };
    expect(Object.keys(kept.me).filter((k) => kept.me[k] !== undefined).sort()).toEqual(["displayName", "id", "login"]);
  });

  it("says Clubroom is updating while the server answers 503 (F432-2)", async () => {
    keptAna();
    vi.mocked(api.GET).mockRejectedValue(new ApiError(503, null));
    renderGate();
    expect(await screen.findByText("Clubroom is updating. Trying again…", {}, { timeout: 4000 })).toBeTruthy();
  });
});
