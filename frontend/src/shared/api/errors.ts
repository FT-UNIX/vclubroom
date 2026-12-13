export interface ProblemDetail {
  type?: string;
  title?: string;
  status: number;
  detail?: string;
  instance?: string;
  code?: string;
  errors?: { field: string; message: string }[];
}

/** PT-24 (WA-1): the words for a failure, never the browser's or the server's raw text. */
export const OFFLINE_WORDS = "Couldn't reach Clubroom. Check your connection.";
export const SERVER_WORDS = "Something went wrong on our side. Try again.";

/** A request that never reached the server (offline, DNS, a dropped connection): fetch's TypeError, in words. */
export class NetworkError extends Error {
  constructor(options?: { cause?: unknown }) {
    super(OFFLINE_WORDS, options);
    this.name = "NetworkError";
  }
}

/**
 * Codes whose server text isn't fit to show (R2C-6, #1079): the server names a raw permission or status
 * ("Missing club permission MEMBER_REMOVE.", "This club is ARCHIVED and is read-only.").
 */
const CODE_WORDS: Record<string, string> = {
  PERMISSION_DENIED: "You can't do this any more: your role changed.",
  CLUB_NOT_ACTIVE: "This club is archived, so nothing can change.",
};

/** A 4xx without a reason of its own, in words; a 5xx is always SERVER_WORDS (the server's text stays in `problem`). */
function wordsFor(status: number, problem: ProblemDetail | null): string {
  if (status >= 500) return SERVER_WORDS;
  if (problem?.code && CODE_WORDS[problem.code]) return CODE_WORDS[problem.code]!;
  if (problem?.detail) return problem.detail;
  if (status === 401) return "You're logged out. Log in again to carry on.";
  if (status === 403) return "You can't do that any more.";
  if (status === 404) return "It isn't there any more.";
  if (status === 409) return "Something changed meanwhile. Look again, then try again.";
  return "That didn't work. Check what you entered, then try again.";
}

export class ApiError extends Error {
  readonly status: number;
  readonly problem: ProblemDetail | null;

  constructor(status: number, problem: ProblemDetail | null) {
    super(wordsFor(status, problem));
    this.status = status;
    this.problem = problem;
  }

  get code(): string | undefined {
    return this.problem?.code;
  }
}


/** A failure worth offering Retry for: it may well work the next time (the network, the server). */
export function isRetryable(error: unknown): boolean {
  return error instanceof NetworkError || (error instanceof ApiError && (error.status >= 500 || error.status === 429))
    || isFetchFailure(error);
}

/** fetch's own failure, where it didn't go through api (a plain fetch): "Failed to fetch", "Load failed"… */
function isFetchFailure(error: unknown): boolean {
  return error instanceof TypeError && /fetch|network|load failed/i.test(error.message);
}

/**
 * What to tell people about a failure (PT-24): the API's errors carry their words already (wordsFor); a plain fetch's
 * TypeError and a lazy chunk that didn't load become the offline sentence; any other Error keeps its own message,
 * written for people where it was thrown.
 */
export function describeError(error: unknown): string {
  if (error instanceof ApiError || error instanceof NetworkError) return error.message;
  if (isFetchFailure(error) || (error instanceof Error && /dynamically imported module|Loading chunk/i.test(error.message))) {
    return OFFLINE_WORDS;
  }
  return error instanceof Error && error.message ? error.message : SERVER_WORDS;
}

/** The server's field errors (problem.errors), by field, for a form's setError (WA-1: shown on the fields). */
export function fieldErrorsOf(error: unknown): Record<string, string> {
  if (!(error instanceof ApiError)) return {};
  return Object.fromEntries((error.problem?.errors ?? []).map((e) => [e.field, e.message]));
}
