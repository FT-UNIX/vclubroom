import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dropHeldSends } from "@/shared/lib/heldSends";
import { LEAVE_UNDO_MS, leaveWithUndo } from "./LeaveDialog";

vi.mock("sonner", () => ({ toast: { success: vi.fn(() => "t1"), error: vi.fn(), dismiss: vi.fn() } }));

afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

const undo = () => (vi.mocked(toast.success).mock.calls.at(-1)![1] as unknown as { action: { onClick: () => void } }).action.onClick();

describe("the held leave (LC-2, MX-2)", () => {
  it("is sent when the toast goes, once", async () => {
    vi.useFakeTimers();
    const send = vi.fn().mockResolvedValue(undefined);
    leaveWithUndo("Chess Club", send);
    expect(send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(LEAVE_UNDO_MS);
    window.dispatchEvent(new Event("pagehide"));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("is sent at once when the tab closes", () => {
    vi.useFakeTimers();
    const send = vi.fn().mockResolvedValue(undefined);
    leaveWithUndo("Chess Club", send);
    window.dispatchEvent(new Event("pagehide"));
    expect(send).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(LEAVE_UNDO_MS);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("sends nothing after Undo, not even as the tab closes", () => {
    vi.useFakeTimers();
    const send = vi.fn().mockResolvedValue(undefined);
    leaveWithUndo("Chess Club", send);
    undo();
    window.dispatchEvent(new Event("pagehide"));
    vi.advanceTimersByTime(LEAVE_UNDO_MS);
    expect(send).not.toHaveBeenCalled();
  });

  it("is dropped unsent, toast and all, when the session changes in another tab (#1398)", () => {
    vi.useFakeTimers();
    const send = vi.fn().mockResolvedValue(undefined);
    leaveWithUndo("Chess Club", send);
    dropHeldSends();
    expect(toast.dismiss).toHaveBeenCalledWith("t1");
    window.dispatchEvent(new Event("pagehide"));
    vi.advanceTimersByTime(LEAVE_UNDO_MS);
    expect(send).not.toHaveBeenCalled();
  });
});
