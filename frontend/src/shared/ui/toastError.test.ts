import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, QuietError } from "@/shared/api/errors";
import { toastError } from "./toastError";

vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));
afterEach(() => vi.clearAllMocks());

describe("toastError (FC2-2)", () => {
  it("toasts the words, with Try again and the Error ID when the server failed", () => {
    const retry = vi.fn();
    toastError(new ApiError(500, { status: 500, errorId: "e-42" }), { action: "save", onRetry: retry });
    const [text, options] = vi.mocked(toast.error).mock.calls[0]!;
    expect(text).toBe("Something went wrong on our side. Try again.");
    expect(options).toMatchObject({ description: "Error ID e-42", action: { label: "Try again" } });
  });

  it("offers no Try again when it can't help, and says nothing for a 401", () => {
    toastError(new ApiError(403, { status: 403 }), { action: "save", onRetry: vi.fn() });
    expect(vi.mocked(toast.error).mock.calls[0]![1]).toMatchObject({ action: undefined });
    toastError(new ApiError(401, { status: 401 }), { action: "save" });
    toastError(new QuietError(), { action: "create the token" });       // a cancelled confirm (F369-1)
    expect(toast.error).toHaveBeenCalledTimes(1);
  });
});
