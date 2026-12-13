import { cleanup, render, screen } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TestRouter } from "@/shared/navigation/testing";
import { ApiError } from "@/shared/api/errors";
import { sayOutcome, testFailure, ThisDeviceCard } from "./PushSettings";

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
vi.mock("./push", () => ({
  deviceName: () => "This browser", useOnline: () => true, usePushState: () => ({ data: "blocked", isPending: false }),
  usePushDevices: () => ({ data: [] }), usePushSettings: () => ({ data: undefined }), useRemoveDevice: () => ({ mutate: vi.fn() }),
  useSavePushSettings: () => ({ mutate: vi.fn() }), useSendTest: () => ({ mutate: vi.fn(), isPending: false }),
  useTurnOffPush: () => ({ mutate: vi.fn(), isPending: false }), useTurnOnPush: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("./QuietHours", () => ({ useQuietHoursOffer: () => vi.fn() }));

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("blocked push (F1315-4)", () => {
  it("says where to allow it, with How to allow… leading to the steps", () => {
    sayOutcome("denied");
    expect(toast).toHaveBeenCalledWith("Notifications are blocked in this browser. Allow them in the browser's site settings.",
      { action: expect.objectContaining({ label: "How to allow…" }) });
  });

  it("opens the steps when Settings › Notifications is reached from that toast", () => {
    render(<TestRouter url="/settings/notifications?help=blocked" path="/settings/notifications"><ThisDeviceCard /></TestRouter>);
    expect(screen.getByRole("dialog", { name: "Allow notifications again" })).toBeTruthy();
  });
});

describe("the test push (TP-2)", () => {
  it("says the hourly limit and when to try again, in Lisbon time", () => {
    const limited = new ApiError(429, { status: 429, code: "TOO_MANY_PUSH_TESTS", retryAt: "2026-12-13T15:20:00Z" } as never);
    expect(testFailure(limited)).toBe("You can send 3 tests an hour. Try again at 15:20.");
    expect(testFailure(new Error("x"))).toBe("Couldn't send a test. Try again.");
  });
});
