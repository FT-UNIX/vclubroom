/**
 * Added to a request's user agent by proxy.ts, and matched by next.config.ts's htmlLimitedBots: Next then renders
 * that one response's head before sending anything, as for the bots it lists, so a layout's forbidden() or
 * permanentRedirect() still sets the status (403, 308). Every other page keeps its streamed head, and its first byte
 * in about 8 ms instead of 60 to 70 (E43-S07, #715, #821). A visitor who adds it themselves only slows their own page.
 */
export const HEAD_FIRST_MARK = "ClubroomHeadFirst/1";

/** The request's headers, marked: this response waits for its head. */
export function headFirst(headers: Headers): void {
  headers.set("user-agent", `${headers.get("user-agent") ?? ""} ${HEAD_FIRST_MARK}`);
}
