/**
 * The one log line for an API call that failed while a page rendered (E43-S20, #828): what was asked and how it
 * failed, never a stack. The e2e log gate (e2e/log-gate.ts) fails a normal run on these lines.
 */
export function apiFailure(what: string, error: unknown): string {
  if (isTimeout(error)) return `API timeout: ${what}`;
  const status = (error as { status?: unknown } | null)?.status;
  if (typeof status === "number") return `API error: ${what} answered ${status}`;
  return `API error: ${what} failed (${error instanceof Error ? error.message.replace(/\s+/g, " ") : "unknown"})`;
}

/** A fetch that gave up at its AbortSignal.timeout: a DOMException, not always an Error where code runs. */
export function isTimeout(error: unknown): boolean {
  return (error as { name?: unknown } | null)?.name === "TimeoutError";
}
