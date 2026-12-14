import { HydrationBoundary } from "../query/HydrationBoundary";
import { discoveryKeys } from "@/features/discovery";
import { RootPage } from "../client/root-page";
import { publicData } from "../server/public";
import { getMe } from "../server/session";
import { redirect } from "next/navigation";

/**
 * `/`: members get their Home (U-07), visitors the landing page. The server knows which, so each downloads only its
 * own page's code (the SPA's IndexPage carries both). If the API didn't answer, IndexPage decides in the browser.
 * E43-S04: a visitor's landing page comes with its data (stats, most active and newest clubs) from the shared copy.
 */
export default async function Page({ searchParams }: { searchParams: Promise<{ source?: string }> }) {
  const me = await getMe();
  const visit = me === undefined ? "unknown" : me ? "member" : "visitor";
  // RD-3 (#1236, PA-2): the installed app (start_url /?source=app) opens on Log in when its session has ended
  // R1236-1: only the browser knows whether this device had a login; the Log in page says so if it did
  if (visit === "visitor" && (await searchParams).source === "app") redirect("/login?from=app");
  if (visit !== "visitor") return <RootPage visit={visit} />;
  const data = await publicData([[discoveryKeys.landing(), "/api/public/landing"]]);
  return <HydrationBoundary state={data?.state}><RootPage visit={visit} /></HydrationBoundary>;
}
