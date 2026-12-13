import { toast } from "sonner";
import { type ApiError, type Failure, failureText } from "@/shared/api/errors";

/**
 * FC2-2 for one-tap actions on a list or card: the failure in words as a toast (failureText), with "Try again" when the
 * same call may work and `onRetry` is given, and the Error ID under it when the server sent one. Says nothing for a
 * 401 (the session dialog takes over). Returns the failure, so the caller can refetch when `refresh` is set.
 */
export function toastError(error: unknown, { action, known, onRetry }: {
  action: string;
  known?: Record<string, string | ((error: ApiError) => string)>;
  onRetry?: () => void;
}): Failure {
  const failure = failureText(error, { action, known });
  if (failure.text) {
    toast.error(failure.text, {
      description: failure.errorId ? `Error ID ${failure.errorId}` : undefined,
      action: failure.retry && onRetry ? { label: "Try again", onClick: onRetry } : undefined,
    });
  }
  return failure;
}
