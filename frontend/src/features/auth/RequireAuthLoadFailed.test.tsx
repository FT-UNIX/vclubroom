import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RequireAuth } from "./RequireAuth";
import type { Me } from "./useMe";

// LZ-3 (#1697): the gates' and the welcome's files are gone (a deploy) or the network dropped, right after login
// (the export throws the browser's own error when read, so the import rejects with it, as in a browser)
const { gone } = vi.hoisted(() => ({ gone: (file: string) => new TypeError(`Failed to fetch dynamically imported module: /assets/${file}.js`) }));
vi.mock("./ChooseNewPasswordGate", () => ({ get ChooseNewPasswordGate() { throw gone("ChooseNewPasswordGate"); } }));
vi.mock("./WelcomeDialog", () => ({ get WelcomeDialog() { throw gone("WelcomeDialog"); } }));
vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn() } }));
vi.mock("@/shared/lib/appUpdate", async (actual) => ({ ...(await actual<object>()), whyLoadFailed: vi.fn(async () => "other") }));

afterEach(cleanup);

function renderWith(me: Me) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(["me"], me);
  render(<QueryClientProvider client={queryClient}><TestRouter url="/"><RequireAuth><p>Home</p></RequireAuth></TestRouter></QueryClientProvider>);
}

describe("RequireAuth when a gate's code can't load (LZ-3, #1697)", () => {
  it("says so as a page would, with Try again, and never shows the page behind the gate (P1697-1)", async () => {
    renderWith({ id: "u1", login: "ana", passwordChangeRequired: true });
    expect(await screen.findByRole("heading", { name: "Couldn't load this page" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Try again/ })).toBeTruthy();
    expect(screen.queryByText("Home")).toBeNull();
  });

  it("offline, it says so, and tries again by itself when the connection is back (P1697-1, PT-9)", async () => {
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    renderWith({ id: "u1", login: "ana", passwordChangeRequired: true });
    expect(await screen.findByText("You're offline.")).toBeTruthy();
    expect(screen.getByText("This page needs a connection. It loads by itself when you're back.")).toBeTruthy();
    expect(screen.queryByText("Home")).toBeNull();
    online.mockRestore();
  });

  it("skips the welcome this time and shows the page", async () => {
    renderWith({ id: "u1", login: "ana", welcomePending: true });
    expect(await screen.findByText("Home")).toBeTruthy();
    await new Promise((done) => setTimeout(done, 20));
    expect(screen.getByText("Home")).toBeTruthy();
    expect(screen.queryByText(/Couldn't load/)).toBeNull();
  });
});
