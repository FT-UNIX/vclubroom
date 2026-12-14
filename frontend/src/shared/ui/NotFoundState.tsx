import type { ComponentProps } from "react";
import { usePageTitle } from "@/shared/lib/usePageTitle";
import { EmptyState } from "./EmptyState";

/**
 * What a page shows for an address with nothing there (E43-S20, #828): its EmptyState, and a tab title that says so
 * ("Request isn't available · Clubroom"), not the page's usual one or the bare site name. Member pages answer 200 with it
 * (they're private and noindex); a page that sets its own title passes the not-found one there instead, since a
 * page's title effect runs after its children's.
 */
export function NotFoundState({ pageTitle, ...props }: ComponentProps<typeof EmptyState> & { pageTitle: string }) {
  usePageTitle(pageTitle);
  return <EmptyState {...props} />;
}
