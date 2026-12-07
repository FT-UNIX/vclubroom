import { useSyncExternalStore } from "react";

/** Chromium's install event (not in the DOM types). */
interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

let deferred: BeforeInstallPromptEvent | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());

/**
 * E42-S05: keep the browser's install offer for the "Install app" menu item. Called once at startup, before React,
 * since the event can fire before anything renders. Browsers without it (Safari, Firefox) never show the item.
 */
export function listenForInstallPrompt(target: Window = window) {
  target.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();                           // no mini-infobar: the menu item offers it, quietly
    deferred = event as BeforeInstallPromptEvent;
    changed();
  });
  target.addEventListener("appinstalled", () => {
    deferred = null;
    changed();
  });
}

/** Opens the browser's install dialog; the offer can be used once. */
export async function promptInstall(): Promise<boolean> {
  const event = deferred;
  if (!event) return false;
  deferred = null;
  changed();
  await event.prompt();
  return (await event.userChoice).outcome === "accepted";
}

/** Whether the browser offers installing now. */
export function useCanInstall(): boolean {
  return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => deferred !== null, () => false);
}
