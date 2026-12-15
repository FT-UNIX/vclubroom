import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, ConfirmCancelled } from "@/shared/api/errors";
import { toastError } from "./toastError";

vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));
afterEach(() => vi.clearAllMocks());

describe("toastError (FC2-2)", () => {
  it("toasts the words, with Try again and the Error ID when the server failed", () => {
    const retry = vi.fn();
    toastError(new ApiError(500, { status: 500, errorId: "e-42" }), "save", { retry });
    const [text, options] = vi.mocked(toast.error).mock.calls[0]!;
    expect(text).toBe("Something went wrong on our side. Try again.");
    expect(options).toMatchObject({ description: "Error ID e-42", action: { label: "Try again" } });
  });

  it("offers no Try again when it can't help, and says nothing for a 401", () => {
    toastError(new ApiError(403, { status: 403 }), "save", { retry: vi.fn() });
    expect(vi.mocked(toast.error).mock.calls[0]![1]).toMatchObject({ action: undefined });
    toastError(new ApiError(401, { status: 401 }), "save");
    toastError(new ConfirmCancelled(), "create the token");       // a cancelled confirm (F369-1)
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it("reads the screen again when its data is out of date", () => {
    const invalidateQueries = vi.fn();
    toastError(new ApiError(404, { status: 404 }), "save your answer", { refresh: { client: { invalidateQueries } as never, keys: [["event", "e1"]] } });
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ["event", "e1"] });
  });

  it("offers a failure's link as the toast's action", () => {
    const go = vi.fn();
    toastError(new ApiError(409, { status: 409, code: "TOO_MANY_FRIEND_REQUESTS", detail: "You have 50 friend requests waiting." }), "send the request", { go });
    const action = (vi.mocked(toast.error).mock.calls[0]![1] as { action: { label: string; onClick: () => void } }).action;
    expect(action.label).toBe("Requests");
    action.onClick();
    expect(go).toHaveBeenCalledWith("/people/requests");
  });

  it("says the form needs a look when the server names fields the caller doesn't show (TF-1, #1703)", () => {
    const fields = new ApiError(400, { status: 400, errors: [{ field: "name", message: "must not be blank" }] } as never);
    toastError(fields, "save the club");
    expect(toast.error).toHaveBeenCalledWith("Couldn't save the club. Check the form and try again.");
    vi.mocked(toast.error).mockClear();
    const failure = toastError(fields, "save the club", { takesFields: true });
    expect(toast.error).not.toHaveBeenCalled();
    expect(failure.fields?.length).toBe(1);
  });
});

