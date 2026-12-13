import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, NetworkError, OFFLINE_WORDS, describeError, fieldErrorsOf } from "./errors";
import { ALREADY_DONE, useAppMutation } from "./useAppMutation";

vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

afterEach(() => vi.clearAllMocks());

function setup<T>(options: Parameters<typeof useAppMutation<T, string>>[0]) {
  const client = new QueryClient();
  const invalidate = vi.spyOn(client, "invalidateQueries");
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const { result } = renderHook(() => useAppMutation<T, string>(options), { wrapper });
  return { result, invalidate };
}

describe("useAppMutation (PT-24, #1060)", () => {
  it("counts an \"already done\" code as success, and refetches so the screen shows the true state", async () => {
    const onSuccess = vi.fn();
    const { result, invalidate } = setup({
      mutationFn: () => Promise.reject(new ApiError(409, { status: 409, code: "ALREADY_MEMBER" })),
      alreadyDone: ["ALREADY_MEMBER"], refresh: [["club", "c1"]], onSuccess,
    });
    act(() => result.current.mutate("c1"));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(onSuccess.mock.calls[0]![0]).toBe(ALREADY_DONE);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["club", "c1"] });
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("refetches after a 4xx, so a stale button doesn't keep failing, and words the toast", async () => {
    const { result, invalidate } = setup({
      mutationFn: () => Promise.reject(new ApiError(403, { status: 403, code: "NOT_A_MEMBER" })), refresh: [["club", "c1"]],
    });
    act(() => result.current.mutate("c1"));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["club", "c1"] });
    expect(toast.error).toHaveBeenCalledWith("You can't do that any more.", undefined);       // no Retry: it won't help
  });

  it("offers Retry when the network failed, and Retry sends the same thing again", async () => {
    const mutationFn = vi.fn().mockRejectedValueOnce(new NetworkError()).mockResolvedValueOnce("ok");
    const { result } = setup({ mutationFn });
    act(() => result.current.mutate("hello"));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    const [words, options] = vi.mocked(toast.error).mock.calls[0]! as [string, { action: { label: string; onClick: () => void } }];
    expect(words).toBe(OFFLINE_WORDS);
    expect(options.action.label).toBe("Retry");
    act(() => options.action.onClick());
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mutationFn.mock.calls[1]![0]).toBe("hello");
  });

  it("stays quiet where the screen shows the error itself (forms, dialogs)", async () => {
    const { result } = setup({ mutationFn: () => Promise.reject(new NetworkError()), toastOnError: false });
    act(() => result.current.mutate("x"));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(toast.error).not.toHaveBeenCalled();
  });
});

describe("describeError and fieldErrorsOf", () => {
  it("never pass on the browser's raw text, and give the server's field errors by field", () => {
    expect(describeError(new TypeError("Failed to fetch"))).toBe(OFFLINE_WORDS);
    expect(describeError(new Error("Failed to fetch dynamically imported module: /assets/x.js"))).toBe(OFFLINE_WORDS);
    expect(describeError(new ApiError(400, { status: 400, detail: "Ask for at most 62 days." }))).toBe("Ask for at most 62 days.");
    expect(fieldErrorsOf(new ApiError(400, { status: 400, errors: [{ field: "name", message: "Too long." }] }))).toEqual({ name: "Too long." });
    expect(fieldErrorsOf(new Error("x"))).toEqual({});
  });
});
