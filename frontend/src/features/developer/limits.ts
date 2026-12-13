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

/** The design lead's words (#1368): "Limits per token: 1,000 requests an hour, in bursts of up to 60. …" */
export function limitsLine() {
  const { requests, writes } = TOKEN_LIMITS;
  return `Limits per token: ${n(requests.perHour)} requests an hour, in bursts of up to ${n(requests.burst)}. `
    + `Writes (POST, PUT, PATCH, DELETE): ${n(writes.perHour)} an hour, in bursts of up to ${n(writes.burst)}. `
    + "Over a limit you get 429, and Retry-After says how many seconds to wait.";
}
