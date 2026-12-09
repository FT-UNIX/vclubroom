import { HydrationBoundary } from "../../query/HydrationBoundary";
import { platformKeys } from "@/features/platform";
import { StatusPage } from "../../client/status";
import { pageMetadata } from "../../server/metadata";
import { liveData } from "../../server/public";

export const metadata = pageMetadata("Status", "Whether each part of Clubroom works right now.");

/**
 * /status stays live (release-1-5-gaps.md NX-4): never from the shared copy. Its data is fetched for each request, so
 * the page reads without JavaScript too, and the browser keeps asking every 30 s as before.
 */
export default async function Page() {
  const data = await liveData([[platformKeys.status, "/api/public/status"]]);
  return <HydrationBoundary state={data?.state}><StatusPage /></HydrationBoundary>;
}
