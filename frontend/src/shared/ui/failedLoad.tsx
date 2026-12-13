import type { ReactNode } from "react";
import { ErrorState } from "@/shared/ui/ErrorState";

/** What failedLoad needs from a TanStack query result. */
export type LoadedQuery = { isError: boolean; data: unknown; refetch: () => unknown; isRefetching: boolean };

/**
 * PT-18 (#1137, IV2-1/IV2-2): a list whose load failed says so, with Try again, before any empty state, so an outage
 * never reads as "No open reports". Put it before the empty check:
 *
 *   const failed = failedLoad(reports, "the reports");
 *   if (failed) return failed;
 *
 * Several queries: the first that failed with nothing loaded shows, and Try again reloads every one that failed. A
 * background refresh that fails keeps what was loaded (data is still there), so it returns null.
 */
export function failedLoad(queries: LoadedQuery | LoadedQuery[], what: string, options: { compact?: boolean } = {}): ReactNode | null {
  const list = Array.isArray(queries) ? queries : [queries];
  const failed = list.filter((q) => q.isError && q.data === undefined);
  if (failed.length === 0) return null;
  return (
    <ErrorState what={what} compact={options.compact} retrying={failed.some((q) => q.isRefetching)}
                onRetry={() => { for (const q of failed) void q.refetch(); }} />
  );
}
