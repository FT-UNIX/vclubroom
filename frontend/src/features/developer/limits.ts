/**
 * The API's rate limits for personal tokens (#1368, AD-17): the same numbers as the backend's
 * `vclubroom.rate-limits.token` and `token-writes` (application.yml, RateLimitProperties), kept here once for the
 * API reference until #271's GET /api/public/limits serves them. A bucket holds `burst` requests and refills `perHour`.
 */
export const TOKEN_LIMITS = {
  requests: { burst: 60, perHour: 1000 },
  writes: { burst: 10, perHour: 60 },
} as const;

const n = (count: number) => count.toLocaleString("en-GB");

/** "Limits: 60 requests at once per token, then 1,000 an hour; writes: 10 at once, then 60 an hour. …" */
export function limitsLine() {
  const { requests, writes } = TOKEN_LIMITS;
  return `Limits: ${n(requests.burst)} requests at once per token, then ${n(requests.perHour)} an hour; `
    + `writes: ${n(writes.burst)} at once, then ${n(writes.perHour)} an hour. Over that, you get 429 with Retry-After.`;
}
