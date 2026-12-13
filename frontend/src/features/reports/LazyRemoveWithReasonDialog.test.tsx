import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { noteStaleCode } from "@/shared/lib/appUpdate";
import { RemoveWithReasonDialog } from "./LazyRemoveWithReasonDialog";

vi.mock("./RemoveWithReasonDialog", () => { throw new TypeError("Failed to fetch dynamically imported module"); });
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));
vi.mock("@/shared/lib/appUpdate", () => ({ noteStaleCode: vi.fn() }));

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.clearAllMocks(); });

describe("RemoveWithReasonDialog, loaded on first open (F465-2)", () => {
  it("keeps the page when its code doesn't come: a toast says why and it closes, so the next press tries again", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const onClose = vi.fn();
    render(<><p>The feed</p><RemoveWithReasonDialog open onClose={onClose} title="Remove Ada's post?" description="" confirmLabel="Remove post"
                                                   onConfirm={() => Promise.resolve()} /></>);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("You're offline. Try again when you're back."));
    expect(onClose).toHaveBeenCalled();
    expect(screen.getByText("The feed")).toBeTruthy();
  });

  it("after a deploy, just closes: the update bar says what happened (F481-2)", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    const onClose = vi.fn();
    render(<RemoveWithReasonDialog open onClose={onClose} title="Remove Ada's post?" description="" confirmLabel="Remove post"
                                   onConfirm={() => Promise.resolve()} />);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(toast.error).not.toHaveBeenCalled();
    expect(noteStaleCode).toHaveBeenCalled();
  });
});
