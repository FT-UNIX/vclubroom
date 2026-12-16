import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/shared/api/errors";
import { sayOutcome, testFailure, ThisDeviceCard } from "./PushSettings";
import { toast } from "sonner";

const send = vi.fn();
vi.mock("./push", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./push")>()),
  usePushState: () => ({ data: "on", isPending: false }),
  usePushDevices: () => ({ data: [{ id: "d1", thisDevice: true, platform: "web", createdAt: "2026-12-01T10:00:00Z" }] }),
  useTurnOnPush: () => ({ mutate: vi.fn(), isPending: false }),
  useTurnOffPush: () => ({ mutate: vi.fn(), isPending: false }),
  useSendTest: () => ({ mutate: send, isPending: false }),
  useOnline: () => true,
}));
vi.mock("./QuietHours", () => ({ useQuietHoursOffer: () => vi.fn() }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe("Send a test (TP-1, #1315)", () => {
  it("says it was sent for 10 s, then offers help if it didn't arrive", () => {
    vi.useFakeTimers();
    send.mockImplementation((_id: string, options: { onSuccess: () => void }) => options.onSuccess());
    render(<QueryClientProvider client={new QueryClient()}><ThisDeviceCard /></QueryClientProvider>);
    fireEvent.click(screen.getByRole("button", { name: "Send a test" }));
    expect(screen.getByRole("status").textContent).toBe("Sent. It should arrive in a few seconds.");
    act(() => vi.advanceTimersByTime(10_000));
    expect(screen.queryByText("Sent. It should arrive in a few seconds.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Didn't get it?" }));
    expect(screen.getByText("The phone's Focus or Do Not Disturb is off: they hide notifications without saying so.")).toBeTruthy();
  });

  it("says when the next test can go once the limit is reached, in Lisbon time", () => {
    const limited = new ApiError(429, { status: 429, code: "TOO_MANY_PUSH_TESTS", retryAt: "2026-12-13T15:20:00Z" } as never);
    expect(testFailure(limited)).toBe("You can send 3 tests an hour. Try again at 15:20.");
    const unknown = new ApiError(429, { status: 429, code: "TOO_MANY_PUSH_TESTS" } as never);
    expect(testFailure(unknown)).toBe("You can send 3 tests an hour. Try again in an hour.");
  });
});

// from #422 (closed, superseded): the blocked toast's way out, which no other test covered
describe("blocked push (F1315-4, F345-4)", () => {
  it("says it's blocked, with How to allow opening the steps for this browser", () => {
    const howToAllow = vi.fn();
    sayOutcome("denied", howToAllow);
    expect(vi.mocked(toast).mock.calls[0]![0]).toMatch(/^Notifications are blocked in this browser\./);
    const options = vi.mocked(toast).mock.calls[0]![1] as unknown as { action: { label: string; onClick: () => void } };
    expect(options.action.label).toBe("How to allow");
    options.action.onClick();
    expect(howToAllow).toHaveBeenCalled();
  });

  it("offers quiet hours once push is on, and only then (QH-1, #1315)", () => {
    const offer = vi.fn();
    sayOutcome("on", vi.fn(), offer);
    expect(offer).toHaveBeenCalledTimes(1);
    sayOutcome("denied", vi.fn(), offer);
    expect(offer).toHaveBeenCalledTimes(1);
  });
});
