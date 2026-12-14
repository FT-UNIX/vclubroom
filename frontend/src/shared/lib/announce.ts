import { useEffect } from "react";

/**
 * AX-8 (#1224): one polite, visually hidden line for the result of an action that shows no toast ("Reacted with 👍.",
 * "Going. Added to your events.", "Reply sent."), so a screen reader hears it while focus stays where it was.
 * The region is made on first use; emptying it first lets the same line be said twice in a row.
 */
let region: HTMLElement | null = null;

export function announce(text: string) {
  if (typeof document === "undefined") return;
  if (!region?.isConnected) {
    region = document.createElement("div");
    region.setAttribute("role", "status");
    region.setAttribute("aria-live", "polite");
    region.className = "sr-only";
    region.dataset.announcer = "";
    document.body.append(region);
  }
  const target = region;
  target.textContent = "";
  setTimeout(() => { target.textContent = text; }, 50);
}

/** What a reaction toggle says: "Reacted with 👍." or "Reaction removed." (R7F-5). */
export const reactionLine = (emoji: string, add: boolean) => (add ? `Reacted with ${emoji}.` : "Reaction removed.");

/**
 * R7F-9: a suggestion list says how many it holds when it opens or the count changes ("3 suggestions"), since focus
 * stays in the field and the list itself is never read.
 */
export function useAnnounceCount(count: number) {
  useEffect(() => {
    if (count > 0) announce(count === 1 ? "1 suggestion" : `${count} suggestions`);
  }, [count]);
}
