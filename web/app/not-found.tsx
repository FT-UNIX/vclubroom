import type { Metadata } from "next";
import { docTitle, PAGE_TITLES } from "@/shared/lib/pageTitles";
import { headers } from "next/headers";
import { ClubNotFoundPage } from "../client/club-profile";
import { NotFoundPage } from "../client/errors";
import { CLUB_PROFILE, PATH_HEADER } from "../proxy";
import { pageMetadata } from "../server/metadata";

/** Whether the 404 is for a club profile: proxy.ts sends those here when the club isn't public (E43-S04). */
async function forClub(): Promise<boolean> {
  return CLUB_PROFILE.test((await headers()).get(PATH_HEADER)?.split("?")[0] ?? "");
}

export async function generateMetadata(): Promise<Metadata> {
  return (await forClub())
    ? pageMetadata("Club isn't available", "There's no public club at this address.")
    : { title: docTitle(PAGE_TITLES.pageUnavailable) };
}

/**
 * Any address that isn't a page, with a real 404 status, inside the shell (NX-3). A club that isn't public gets its own
 * words, the same for any such club so none's existence is leaked.
 */
export default async function NotFound() {
  return <div className="mx-auto max-w-2xl py-4">{(await forClub()) ? <ClubNotFoundPage /> : <NotFoundPage />}</div>;
}
