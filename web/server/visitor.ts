/*
 * #1467: the visitor's address for the API, on the calls made for them. nginx gave this app the visitor's address in
 * X-Forwarded-For; it goes back as CF-Connecting-IP, which nginx trusts from the private network (real_ip). Without
 * it every server-side call comes from this container's address and they all share one per-address limit (E20-S03),
 * so one heavy visitor could starve redirects, 404s and invite previews for everyone. The shared, cached public data
 * (server/public.ts) stays on the container's address: it's fetched for no one in particular.
 */
export function visitorHeaders(incoming: Headers): Record<string, string> {
  const visitor = incoming.get("x-forwarded-for")?.split(",")[0]?.trim();
  return visitor ? { "cf-connecting-ip": visitor } : {};
}
