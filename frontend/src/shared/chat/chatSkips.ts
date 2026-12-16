import { useEffect, useRef, useSyncExternalStore } from "react";

/**
 * KB-1 (AP-4, #1646): on every chat page the first Tabs reach "Skip to the message box" (left out when there's no
 * composer: read-only, archived, not a member) and "Skip to the newest message", before the app's "Skip to content".
 * The chat registers what they do; the app shell draws them, so they come first in the page.
 */
export type ChatSkips = { composer: (() => void) | null; newest: () => void };

let current: ChatSkips | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/** What the shown chat offers, or null off a chat page. */
export function useChatSkips(): ChatSkips | null {
  return useSyncExternalStore(subscribe, () => current, () => null);
}

/** A chat on screen registers its skips while it's mounted (the latest functions are always called). */
export function useRegisterChatSkips(skips: ChatSkips) {
  const latest = useRef(skips);
  latest.current = skips;
  const hasComposer = skips.composer !== null;
  useEffect(() => {
    current = {
      composer: hasComposer ? () => latest.current.composer?.() : null,
      newest: () => latest.current.newest(),
    };
    listeners.forEach((run) => run());
    return () => {
      current = null;
      listeners.forEach((run) => run());
    };
  }, [hasComposer]);
}
