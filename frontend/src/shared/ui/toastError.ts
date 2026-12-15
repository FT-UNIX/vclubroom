import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { toast } from "sonner";
import { type ApiError, type Failure, failureText } from "@/shared/api/errors";
import { loadPage } from "@/shared/lib/loadPage";

/**
 * FC2-7: the one way a failure becomes a toast. `action` is the call site's verb phrase ("create the token"), so the
 * fallback reads "Couldn't create the token. Try again." With `retry`, the toast offers Try again when that may help;
 * with `refresh`, the screen's queries are read again when the data is out of date. Silent for a cancelled "Confirm
 * it's you", for a 401 (the session banner takes over), and whenever there is no text. (Here rather than in
 * shared/api/errors.ts, which web/'s server client loads: toasts belong to the browser.)
 */
export function toastError(error: unknown, action: string, { retry, refresh, known, go = loadPage, takesFields = false }: {
  retry?: () => void;
  /** How a failure's link opens: the screen's navigate, or a page load. */
  go?: (to: string) => void;
  refresh?: { client: QueryClient; keys: QueryKey[] };
  known?: Record<string, string | ((error: ApiError) => string)>;
  /** The caller shows the server's field errors at their fields itself (failure.fields). */
  takesFields?: boolean;
} = {}): Failure {
  const failure = failureText(error, { action, known });
  // TF-1 (#1703): a 400 that names fields has no text of its own; unless the caller shows them at the fields, say so
  // here, or the press looks dead
  if (!failure.text && failure.fields?.length && !takesFields) {
    toast.error(`Couldn't ${action}. Check the form and try again.`);
    return failure;
  }
  if (failure.text) {
    toast.error(failure.text, {
      description: failure.errorId ? `Error ID ${failure.errorId}` : undefined,
      action: failure.retry && retry ? { label: "Try again", onClick: retry }
        : failure.link ? { label: failure.link.label, onClick: () => go(failure.link!.to) } : undefined,
    });
  }
  if (failure.refresh && refresh) for (const queryKey of refresh.keys) void refresh.client.invalidateQueries({ queryKey });
  return failure;
}
