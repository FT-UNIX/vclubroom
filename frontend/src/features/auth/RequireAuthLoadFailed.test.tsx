import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { TestRouter } from "@/shared/navigation/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RequireAuth } from "./RequireAuth";
import type { Me } from "./useMe";

// LZ-3 (#1697): the gates' and the welcome's files are gone (a deploy) or the network dropped, right after login
const { gone } = vi.hoisted(() => ({ gone: (file: string) => new TypeError(`Failed to fetch dynamically imported module: /assets/${file}.js`) }));
vi.mock("./ChooseNewPasswordGate", () => { throw gone("ChooseNewPasswordGate"); });
vi.mock("./WelcomeDialog", () => { throw gone("WelcomeDialog"); });
// vitest wraps a mock factory's throw in its own error, so here that wrapper stands for the failed load (onDemand's own
// tests use the browser's real message)
vi.mock("@/shared/lib/loadFailure", () => ({ isLoadFailure: (error: unknown) => /error when mocking a module/.test(String(error)) }));
vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn() } }));
vi.mock("@/shared/lib/appUpdate", async (actual) => ({ ...(await actual<object>()), whyLoadFailed: vi.fn(async () => "other") }));

afterEach(cleanup);

function renderWith(me: Me) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(["me"], me);
  render(<QueryClientProvider client={queryClient}><TestRouter url="/"><RequireAuth><p>Home</p></RequireAuth></TestRouter></QueryClientProvider>);
}

describe("RequireAuth when a gate's code can't load (LZ-3, #1697)", () => {
  it("says so in place, with Try again, and never shows the page behind the gate", async () => {
    renderWith({ id: "u1", login: "ana", passwordChangeRequired: true });
    expect(await screen.findByRole("heading", { name: "Couldn't load this" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Try again/ })).toBeTruthy();
    expect(screen.queryByText("Home")).toBeNull();
  });

  it("skips the welcome this time and shows the page", async () => {
    renderWith({ id: "u1", login: "ana", welcomePending: true });
    expect(await screen.findByText("Home")).toBeTruthy();
    await new Promise((done) => setTimeout(done, 20));
    expect(screen.getByText("Home")).toBeTruthy();
    expect(screen.queryByText(/Couldn't load/)).toBeNull();
  });
});
