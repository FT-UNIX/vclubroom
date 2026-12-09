import { HydrationBoundary } from "../../query/HydrationBoundary";
import { platformKeys } from "@/features/platform";
import { ChangelogPage } from "../../client/changelog";
import { pageMetadata } from "../../server/metadata";
import { publicData } from "../../server/public";

export const metadata = pageMetadata("Changelog", "What changed in each release of Clubroom.");

/** /changelog (E43-S04): it changes only with a release, which starts a new server and so a new copy. */
export default async function Page() {
  const data = await publicData([[platformKeys.changelog, "/api/public/changelog"]]);
  return <HydrationBoundary state={data?.state}><ChangelogPage /></HydrationBoundary>;
}
