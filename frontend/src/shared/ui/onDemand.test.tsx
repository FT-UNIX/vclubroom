import { Component, type ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { onDemand, retryWhenOnline } from "./onDemand";

vi.mock("@/shared/lib/appUpdate", async (actual) => ({ ...(await actual<object>()), whyLoadFailed: vi.fn(async () => "other") }));

afterEach(cleanup);

const chunkGone = () => new TypeError("Failed to fetch dynamically imported module: /assets/Part.js");
const Hello = ({ name }: { name: string }) => <p>Hello {name}</p>;

class PageBoundary extends Component<{ children: ReactNode }, { error: unknown }> {
  state: { error: unknown } = { error: null };
  static getDerivedStateFromError(error: unknown) { return { error }; }
  render() { return this.state.error ? <p>The page's error</p> : this.props.children; }
}

describe("onDemand (LZ-3, LZ-4, LZ-6, #1697)", () => {
  it("shows its failed line when the code doesn't load, and Try again loads it afresh", async () => {
    const load = vi.fn<() => Promise<typeof Hello>>().mockRejectedValueOnce(chunkGone()).mockResolvedValue(Hello);
    const Part = onDemand(load);
    render(<PageBoundary><Part name="Ana" failed={(retry) => <button onClick={retry}>Try again</button>} /><p>The rest</p></PageBoundary>);
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Hello Ana")).toBeTruthy();
    expect(screen.getByText("The rest")).toBeTruthy();
    expect(screen.queryByText("The page's error")).toBeNull();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("leaves itself out by default, and the next mount tries again", async () => {
    const load = vi.fn<() => Promise<typeof Hello>>().mockRejectedValueOnce(chunkGone()).mockResolvedValue(Hello);
    const Part = onDemand(load);
    const { unmount } = render(<PageBoundary><Part name="Ana" /><p>The rest</p></PageBoundary>);
    expect(await screen.findByText("The rest")).toBeTruthy();
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    await new Promise((done) => setTimeout(done, 0));
    expect(screen.queryByText("Hello Ana")).toBeNull();
    expect(screen.queryByText("The page's error")).toBeNull();
    unmount();
    render(<Part name="Bea" />);
    expect(await screen.findByText("Hello Bea")).toBeTruthy();
  });

  it("with retryWhenOnline, shows nothing while offline and loads once the device is back (#1753)", async () => {
    const load = vi.fn<() => Promise<typeof Hello>>().mockRejectedValueOnce(chunkGone()).mockResolvedValue(Hello);
    const Part = onDemand(load);
    const listen = vi.spyOn(window, "addEventListener");
    render(<PageBoundary><Part name="Ana" failed={retryWhenOnline} /><p>The rest</p></PageBoundary>);
    await vi.waitFor(() => expect(listen).toHaveBeenCalledWith("online", expect.any(Function)));
    listen.mockRestore();
    expect(screen.getByText("The rest")).toBeTruthy();
    expect(screen.queryByText("The page's error")).toBeNull();
    expect(load).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event("online"));
    expect(await screen.findByText("Hello Ana")).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("lets a bug through to the page's error boundary: only a failed load is its to catch", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const Broken = () => { throw new Error("a bug"); };
    const Part = onDemand(async () => Broken);
    render(<PageBoundary><Part failed={() => <p>Couldn't load this</p>} /></PageBoundary>);
    expect(await screen.findByText("The page's error")).toBeTruthy();
    expect(screen.queryByText("Couldn't load this")).toBeNull();
  });
});
