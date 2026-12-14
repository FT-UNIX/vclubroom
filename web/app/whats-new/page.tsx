import { HydrationBoundary } from "../../query/HydrationBoundary";
import { platformKeys } from "@/features/platform";
import { WhatsNewPage } from "../../client/whats-new";
import { pageMetadata } from "../../server/metadata";
import { publicData } from "../../server/public";

export const metadata = pageMetadata("What's new", "What changed in each release of Clubroom, written for the people who use it.");

/** /whats-new (#1562, PA-2): the releases come with the HTML; a release starts a new server and so a new copy. */
export default async function Page() {
  const data = await publicData([[platformKeys.changelog, "/api/public/changelog"]]);
  return <HydrationBoundary state={data?.state}><WhatsNewPage /></HydrationBoundary>;
}
