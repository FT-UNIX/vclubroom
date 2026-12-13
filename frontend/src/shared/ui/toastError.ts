import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { toast } from "sonner";
import { type ApiError, type Failure, failureText } from "@/shared/api/errors";

/**
 * FC2-7: the one way a failure becomes a toast. `action` is the call site's verb phrase ("create the token"), so the
 * fallback reads "Couldn't create the token. Try again." With `retry`, the toast offers Try again when that may help;
 * with `refresh`, the screen's queries are read again when the data is out of date. Silent for a cancelled "Confirm
 * it's you", for a 401 (the session banner takes over), and whenever there is no text. (Here rather than in
 * shared/api/errors.ts, which web/'s server client loads: toasts belong to the browser.)
 */
export function toastError(error: unknown, action: string, { retry, refresh, known }: {
  retry?: () => void;
  refresh?: { client: QueryClient; keys: QueryKey[] };
  known?: Record<string, string | ((error: ApiError) => string)>;
} = {}): Failure {
  const failure = failureText(error, { action, known });
  if (failure.text) {
    toast.error(failure.text, {
      description: failure.errorId ? `Error ID ${failure.errorId}` : undefined,
      action: failure.retry && retry ? { label: "Try again", onClick: retry } : undefined,
    });
  }
  if (failure.refresh && refresh) for (const queryKey of refresh.keys) void refresh.client.invalidateQueries({ queryKey });
  return failure;
}
