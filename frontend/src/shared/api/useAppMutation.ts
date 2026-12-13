import { type QueryKey, useMutation, type UseMutationOptions, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { toast } from "sonner";
import { ApiError, describeError, isRetryable } from "./errors";

/** What an "already done" answer resolves to, instead of the server's data (WA-1). */
export const ALREADY_DONE = Symbol("already done");

export type AppMutationOptions<TData, TVariables, TContext> = UseMutationOptions<TData | typeof ALREADY_DONE, Error, TVariables, TContext> & {
  /**
   * Error codes meaning what was asked is already so (ALREADY_MEMBER, ALREADY_APPROVED…): success, resolving to
   * ALREADY_DONE, and `refresh` is fetched again so the screen shows the true state.
   */
  alreadyDone?: readonly string[];
  /**
   * What shows the thing changed, fetched again after any 4xx (403, 404, 409…) so a stale button doesn't keep failing:
   * query keys, or a function that refreshes them.
   */
  refresh?: readonly QueryKey[] | (() => unknown);
  /**
   * A toast on failure (the default), in words, with Retry where it may work next time. false where the screen shows
   * the error itself: a form (field errors and a line above its buttons), a dialog (errors inside it, WA-5).
   */
  toastOnError?: boolean;
};

/**
 * PT-24 (WA-1, #1060): a mutation that fails the same way everywhere. Errors are words (describeError), never raw
 * text; network and server failures offer Retry; "already done" counts as success; any 4xx refetches `refresh`. Form
 * field errors come from fieldErrorsOf(error). The options are TanStack's, so it drops in for useMutation.
 */
export function useAppMutation<TData = unknown, TVariables = void, TContext = unknown>(
  { alreadyDone = [], refresh = [], toastOnError = true, mutationFn, onError, onSuccess, ...options }: AppMutationOptions<TData, TVariables, TContext>,
) {
  const queryClient = useQueryClient();
  const again = useRef<(variables: TVariables) => void>(() => {});
  const refetch = () => typeof refresh === "function" ? refresh()
    : Promise.all(refresh.map((queryKey) => queryClient.invalidateQueries({ queryKey })));

  const mutation = useMutation<TData | typeof ALREADY_DONE, Error, TVariables, TContext>({
    ...options,
    mutationFn: async (variables, context) => {
      try {
        return await mutationFn!(variables, context);
      } catch (error) {
        if (error instanceof ApiError && error.code && alreadyDone.includes(error.code)) return ALREADY_DONE;
        throw error;
      }
    },
    onSuccess: (data, variables, context, mutationContext) => {
      if (data === ALREADY_DONE) void refetch();
      return onSuccess?.(data, variables, context, mutationContext);
    },
    onError: (error, variables, context, mutationContext) => {
      if (error instanceof ApiError && error.status >= 400 && error.status < 500) void refetch();
      if (toastOnError) {
        toast.error(describeError(error), isRetryable(error)
          ? { action: { label: "Retry", onClick: () => again.current(variables) } } : undefined);
      }
      return onError?.(error, variables, context, mutationContext);
    },
  });
  again.current = mutation.mutate;
  return mutation;
}
