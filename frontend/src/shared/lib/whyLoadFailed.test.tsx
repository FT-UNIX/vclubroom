import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TestRouter } from "@/shared/navigation/testing";
import { appUpdateState, BUILD_VERSION, resetAppUpdate, setVersionCheckForTests, whyLoadFailed } from "./appUpdate";
import { ErrorView } from "@/app/ErrorView";
import { sayLoadFailed } from "@/shared/ui/deferredBoundary";

const looksStale = () => new TypeError("Failed to fetch dynamically imported module: /assets/page-1.js");
const server = (version: string | null) => vi.fn(async () => new Response("{}", { status: 401, headers: version ? { "X-Clubroom-Version": version } : {} }));

afterEach(() => {
  cleanup();
  act(resetAppUpdate);
  setVersionCheckForTests({ build: BUILD_VERSION, ask: () => fetch("/api/me") });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("why a load failed (#1699, SG-1)", () => {
  it("says offline first, whatever the words", async () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    expect(await whyLoadFailed(looksStale())).toBe("offline");
  });

  it("calls it stale only when the server's version differs from this build's", async () => {
    setVersionCheckForTests({ build: "1.5.0", ask: server("1.5.1") });
    expect(await whyLoadFailed(looksStale())).toBe("stale");
    setVersionCheckForTests({ build: "1.5.0", ask: server("1.5.0") });
    expect(await whyLoadFailed(looksStale())).toBe("other");               // a slow or dropped load, same release
    setVersionCheckForTests({ build: "1.5.0", ask: vi.fn(async () => { throw new TypeError("Failed to fetch"); }) });
    expect(await whyLoadFailed(looksStale())).toBe("other");
  });

  it("asks the server once for failures around the same moment, and a check that times out is an ordinary failure", async () => {
    const ask = server("1.5.1");
    setVersionCheckForTests({ build: "1.5.0", ask });
    expect(await Promise.all([whyLoadFailed(looksStale()), whyLoadFailed(looksStale()), whyLoadFailed(looksStale())]))
      .toEqual(["stale", "stale", "stale"]);
    expect(await whyLoadFailed(looksStale())).toBe("stale");
    expect(ask).toHaveBeenCalledTimes(1);                                // in flight, then the answer, for 10 s
    setVersionCheckForTests({ build: "1.5.0", ask: vi.fn(async () => { throw new DOMException("timed out", "TimeoutError"); }) });
    expect(await whyLoadFailed(looksStale())).toBe("other");
  });

  it("the error page shows the failed-load words while it asks, never a blank page, then the update if it changed", async () => {
    let answer!: (response: Response) => void;
    setVersionCheckForTests({ build: "1.5.0", ask: () => new Promise<Response>((resolve) => { answer = resolve; }) });
    render(<TestRouter><ErrorView error={looksStale()} onRetry={vi.fn()} /></TestRouter>);
    expect(screen.getByText("Couldn't load this page")).toBeTruthy();
    await act(async () => { answer(new Response("{}", { status: 401, headers: { "X-Clubroom-Version": "1.6.0" } })); });
    expect(await screen.findByText("Clubroom was updated.")).toBeTruthy();
  });

  it("an on-demand part's failure: a toast for the same version, the update bar for a new one", async () => {
    // the real sonner (deferredBoundary holds it, see deferredFailure.test)
    const { toast } = await vi.importActual<typeof import("sonner")>("sonner");
    const said = vi.spyOn(toast, "error").mockImplementation(() => "");
    setVersionCheckForTests({ build: "1.5.0", ask: server("1.5.0") });
    sayLoadFailed(looksStale());
    await waitFor(() => expect(said).toHaveBeenCalledWith("Couldn't open this. Try again."));
    expect(appUpdateState().behind).toBe(false);
    setVersionCheckForTests({ build: "1.5.0", ask: server("1.6.0") });
    sayLoadFailed(looksStale());
    await waitFor(() => expect(appUpdateState().behind).toBe(true));
    expect(said).toHaveBeenCalledTimes(1);
  });

  it("the error page: offline, a real update, a load that failed, or a crash (PT-9)", async () => {
    const page = () => render(<TestRouter><ErrorView error={looksStale()} onRetry={vi.fn()} /></TestRouter>);
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    page();
    expect(await screen.findByText("You're offline.")).toBeTruthy();
    expect(screen.getByText("This page needs a connection. It loads by itself when you're back.")).toBeTruthy();
    cleanup();
    vi.unstubAllGlobals();
    setVersionCheckForTests({ build: "1.5.0", ask: server("1.6.0") });
    page();
    expect(await screen.findByText("Clubroom was updated.")).toBeTruthy();
    cleanup();
    setVersionCheckForTests({ build: "1.5.0", ask: server("1.5.0") });
    page();
    expect(await screen.findByText("Couldn't load this page")).toBeTruthy();   // RL-3: ErrorState's words, never "on our side"
    expect(screen.getByText("Check your connection, then try again. If it keeps happening, it's on our side.")).toBeTruthy();
    expect(screen.queryByText("Something went wrong on our side.")).toBeNull();
    cleanup();
    render(<TestRouter><ErrorView error={new Error("a bug")} errorId="7f3a91" onRetry={vi.fn()} /></TestRouter>);
    expect(screen.getByText("Something went wrong on our side.")).toBeTruthy();   // a real crash keeps its words and ID
    expect(screen.getByText("7f3a91")).toBeTruthy();
  });
});
