/**
 * UXW-41 (shared-patterns, "The current row or nav link"): the current row or link is a 3 px primary bar, never the
 * muted fill alone (1.05:1 in light, 1.23:1 in dark: it reads as hovered). Hover and focus keep the fill. With
 * aria-current on the element. In forced colours the bar takes the text colour, so it stays.
 */
/** A rail link or list row: the bar at the start edge (the right in a right-to-left page). */
export const CURRENT_ROW = "relative text-foreground before:absolute before:inset-y-1.5 before:start-0 before:w-[3px] before:rounded-full before:bg-primary forced-colors:before:bg-[CanvasText]";
/** A top-nav or tab link: the bar under its label. */
export const CURRENT_TAB = "relative text-foreground after:absolute after:inset-x-3 after:bottom-0 after:h-[3px] after:rounded-full after:bg-primary forced-colors:after:bg-[CanvasText]";
/** MK-1: the phone's tab bar, whose bar sits on its top edge, next to the page. */
export const CURRENT_TAB_TOP = "relative text-foreground before:absolute before:inset-x-5 before:top-0 before:h-[3px] before:rounded-full before:bg-primary forced-colors:before:bg-[CanvasText]";
