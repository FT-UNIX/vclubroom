import { HydrationBoundary } from "../query/HydrationBoundary";
import { discoveryKeys } from "@/features/discovery";
import { RootPage } from "../client/root-page";
import { memberHome } from "../server/home";
import { publicData } from "../server/public";
import { endedByUpdate, getMe } from "../server/session";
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
  if (visit === "visitor" && (await endedByUpdate())) redirect("/login?ended=update");   // SWW-2 (#1611)
  // R1236-2: only the browser knows whether this device had a login, so IndexPage decides there
  if (visit === "visitor" && (await searchParams).source === "app") return <RootPage visit="unknown" />;
  // PF-1 (#1733): a member's Home comes with its first screen's data
  if (visit === "member") return <HydrationBoundary state={await memberHome()}><RootPage visit={visit} /></HydrationBoundary>;
  if (visit !== "visitor") return <RootPage visit={visit} />;
  const data = await publicData([[discoveryKeys.landing(), "/api/public/landing"]]);
  return <HydrationBoundary state={data?.state}><RootPage visit={visit} /></HydrationBoundary>;
}
