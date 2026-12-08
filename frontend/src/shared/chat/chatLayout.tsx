import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

/**
 * E58-S01 (AUDIT P-3): while a chat is on screen, the app is a full-height layout. The page doesn't scroll and has no
 * footer; the chat's messages scroll in their own area and its composer stays at the bottom, above the phone tab bar.
 * Pages between the app frame and the chat fill the height when `useInChatLayout()` says so.
 */
export type ChatLayoutOptions = {
  /** Phones: the conversation takes the whole screen, without the tab bar (the mockup's DM screen). */
  hideTabsOnPhone?: boolean;
};

type Layout = { options: ChatLayoutOptions | null; set: (options: ChatLayoutOptions | null) => void };

const ChatLayoutContext = createContext<Layout>({ options: null, set: () => {} });

export function ChatLayoutProvider({ children }: { children: (options: ChatLayoutOptions | null) => ReactNode }) {
  const [options, set] = useState<ChatLayoutOptions | null>(null);
  return <ChatLayoutContext.Provider value={{ options, set }}>{children(options)}</ChatLayoutContext.Provider>;
}

/** A chat asks for the full-height layout while it's mounted. */
export function useChatLayout(options: ChatLayoutOptions = {}) {
  const { set } = useContext(ChatLayoutContext);
  const hideTabsOnPhone = !!options.hideTabsOnPhone;
  useEffect(() => {
    set({ hideTabsOnPhone });
    return () => set(null);
  }, [set, hideTabsOnPhone]);
}

/** True while a chat is on screen: wrappers around it become `FILL` so the chat gets the rest of the height. */
export function useInChatLayout() {
  return useContext(ChatLayoutContext).options !== null;
}

/** For a wrapper between the page and the chat: a column that takes the remaining height and doesn't overflow. */
export const FILL = "flex min-h-0 flex-1 flex-col";
