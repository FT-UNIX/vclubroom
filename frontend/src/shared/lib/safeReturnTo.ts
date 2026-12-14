/**
 * Only same-app paths are accepted (prevents open redirects). The path is resolved as a browser would, so "/<tab>/x",
 * "/<newline>\x" and the like, which browsers read as "//x" (tabs and line breaks are dropped from URLs), fall back
 * to "/" too.
 */
export function safeReturnTo(value: string | null): string {
  if (!value || !value.startsWith("/")) return "/";
  const here = "https://app.invalid";
  try {
    const url = new URL(value, here);
    return url.origin === here ? url.pathname + url.search + url.hash : "/";
  } catch {
    return "/";
  }
}
