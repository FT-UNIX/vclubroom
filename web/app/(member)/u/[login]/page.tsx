import type { Metadata } from "next";
import { HydrationBoundary } from "../../../../query/HydrationBoundary";
import { ProfilePage } from "../../../../client/profile";
import { peoplePage, profileOf } from "../../../../server/people";
import { profileTitle } from "@/features/profiles";
import { docTitle, PAGE_TITLES } from "@/shared/lib/pageTitles";

type Props = { params: Promise<{ login: string }> };

/** R7F-21: "Rui Costa (@rui) · Clubroom", as the page names itself in the browser. */
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const person = (await profileOf((await params).login))?.person;
  // WP-1 (#1613): an unavailable profile is named as the SPA names it (PF-1)
  return { title: person?.login ? `${profileTitle(person.displayName, person.login)} · Clubroom` : docTitle(PAGE_TITLES.profileUnavailable) };
}


export default async function Page({ params }: Props) {
  return <HydrationBoundary state={await peoplePage("profile", await params)}><ProfilePage /></HydrationBoundary>;
}
