import { HydrationBoundary } from "../../query/HydrationBoundary";
import { platformKeys } from "@/features/platform";
import { StatusPage } from "../../client/status";
import { pageMetadata } from "../../server/metadata";
import { liveData } from "../../server/public";

export const metadata = pageMetadata("Status", "Whether each part of Clubroom works right now.");

/**
 * /status stays live (release-1-5-gaps.md NX-4, #1612 G-7): never prerendered or from the shared copy. liveData waits
 * for the request (connection()) and fetches with no-store, outside any "use cache", so each request renders afresh
 * and Next sends it as no-store; the page reads without JavaScript too, and the browser keeps asking every 30 s.
 * (With cacheComponents on, a `dynamic` export isn't allowed: the request-time read is what makes it dynamic.)
 */
export default async function Page() {
  const data = await liveData([[platformKeys.status, "/api/public/status"]]);
  return <HydrationBoundary state={data?.state}><StatusPage /></HydrationBoundary>;
}
