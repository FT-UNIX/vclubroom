import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReconnectingStrip } from "./ReconnectingStrip";

const state = vi.hoisted(() => ({ value: { client: null as object | null, connected: false } }));
vi.mock("./RealtimeProvider", () => ({ useRealtimeConnection: () => state.value }));

afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("the reconnecting strip (PD-1, #1358)", () => {
  it("says Reconnecting… after 10 s down while online, then Back online. for 3 s", () => {
    vi.useFakeTimers();
    state.value = { client: {}, connected: true };
    const { rerender } = render(<ReconnectingStrip />);
    state.value = { client: state.value.client, connected: false };
    rerender(<ReconnectingStrip />);
    act(() => { vi.advanceTimersByTime(9_000); });
    expect(screen.getByRole("status").textContent).toBe("");                 // a blip isn't said
    act(() => { vi.advanceTimersByTime(1_000); });
    expect(screen.getByRole("status").textContent).toBe("Reconnecting…");
    state.value = { client: state.value.client, connected: true };
    rerender(<ReconnectingStrip />);
    expect(screen.getByRole("status").textContent).toBe("Back online.");
    act(() => { vi.advanceTimersByTime(3_000); });
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("says Reconnecting… when the first connection hasn't come up in 10 s (F1358-1)", () => {
    vi.useFakeTimers();
    state.value = { client: {}, connected: false };
    const { rerender } = render(<ReconnectingStrip />);
    act(() => { vi.advanceTimersByTime(9_000); });
    expect(screen.getByRole("status").textContent).toBe("");                 // an ordinary first connect isn't said
    act(() => { vi.advanceTimersByTime(1_000); });
    expect(screen.getByRole("status").textContent).toBe("Reconnecting…");
    state.value = { client: state.value.client, connected: true };
    rerender(<ReconnectingStrip />);
    expect(screen.getByRole("status").textContent).toBe("Back online.");
  });

  it("says nothing while live updates are off", () => {
    vi.useFakeTimers();
    state.value = { client: null, connected: false };
    render(<ReconnectingStrip />);
    act(() => { vi.advanceTimersByTime(15_000); });
    expect(screen.getByRole("status").textContent).toBe("");
  });
});
