import { Component, type ReactNode } from "react";
import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithRouter } from "@/shared/navigation/testing";
import { PushBridge } from "./LazyPushBridge";

vi.mock("@/shared/lib/afterPageSettles", () => ({ afterPageSettles: (run: () => void) => { run(); return () => {}; } }));
vi.mock("@/shared/lib/appUpdate", async (actual) => ({ ...(await actual<object>()), whyLoadFailed: vi.fn(async () => "offline") }));
vi.mock("./api", () => ({ useMarkRead: () => ({ mutate: () => {} }) }));
// offline right after the load: the bridge's file never comes (as React.lazy throws it where the part renders)
const tried = vi.hoisted(() => vi.fn());
vi.mock("./PushBridge", () => ({
  PushBridge: () => { tried(); throw new TypeError("Failed to fetch dynamically imported module: /assets/PushBridge.js"); },
}));

class AppBoundary extends Component<{ children: ReactNode }, { error: unknown }> {
  state: { error: unknown } = { error: null };
  static getDerivedStateFromError(error: unknown) { return { error }; }
  render() { return this.state.error ? <p>The app's error</p> : this.props.children; }
}

afterEach(cleanup);

describe("the deferred push bridge (#1753)", () => {
  it("whose file doesn't load leaves the layout up, never the app's error", async () => {
    renderWithRouter(<AppBoundary><header>Clubroom</header><PushBridge /><main>The page</main></AppBoundary>, { url: "/clubs" });
    // act: React's work after the part resolves runs only inside it in tests
    for (let i = 0; i < 20 && !tried.mock.calls.length; i++) await act(() => new Promise((done) => setTimeout(done, 50)));
    await act(() => new Promise((done) => setTimeout(done, 50)));
    expect(tried).toHaveBeenCalled();
    expect(screen.queryByText("The app's error")).toBeNull();
    expect(screen.getByText("The page")).toBeTruthy();
    expect(screen.getByText("Clubroom")).toBeTruthy();
    expect(screen.queryByText("The app's error")).toBeNull();
  });
});
