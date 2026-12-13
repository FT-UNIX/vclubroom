/** ED-3, F370-2: where an event is, for one-line summaries: its place ("Lab 3"), "Online" for an online-only one, else nothing. */
export function placeOf(item: { location?: string | null; online?: boolean | null }): string | undefined {
  return item.location?.trim() || (item.online ? "Online" : undefined);
}
