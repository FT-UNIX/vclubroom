import { HydrationBoundary } from "../../../query/HydrationBoundary";
import type { ReactNode } from "react";
import { OutletProvider } from "@/shared/navigation";
import { MessagesPage } from "../../../client/messages-layout";
import { peoplePage } from "../../../server/people";

/**
 * /messages and /messages/:id (E43-S06): MessagesPage's two panes, the conversation list from the server, the open
 * conversation (or the prompt to pick one) in its <Outlet />.
 */
export default async function Layout({ children }: { children: ReactNode }) {
  return (
    <HydrationBoundary state={await peoplePage("messages", undefined)}>
      <OutletProvider outlet={children}><MessagesPage /></OutletProvider>
    </HydrationBoundary>
  );
}
