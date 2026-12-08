/**
 * E47-S05 (interim until the one chat view of the UX audit's epic B): a chat's composer stays in view at the bottom of
 * the screen, above the phone tab bar, however long the page above it is. Its parent must contain the messages, so
 * it sticks while they're on screen.
 */
export const STICKY_COMPOSER =
  "sticky bottom-[calc(4rem+env(safe-area-inset-bottom))] z-10 bg-background sm:bottom-0";
