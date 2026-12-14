import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useAnnounceCount } from "./announce";

function Count({ n }: { n: number }) { useAnnounceCount(n); return null; }
const said = () => document.querySelector("[data-announcer]")?.textContent;

afterEach(() => vi.useRealTimers());

describe("useAnnounceCount (R7F-9)", () => {
  it("says how many suggestions there are when the list opens or changes", () => {
    vi.useFakeTimers();
    const { rerender } = render(<Count n={0} />);
    rerender(<Count n={3} />);
    act(() => { vi.advanceTimersByTime(60); });
    expect(said()).toBe("3 suggestions");
    rerender(<Count n={1} />);
    act(() => { vi.advanceTimersByTime(60); });
    expect(said()).toBe("1 suggestion");
  });
});
