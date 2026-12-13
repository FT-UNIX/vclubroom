import type { Metadata } from "next";
import { HydrationBoundary } from "../../../../query/HydrationBoundary";
import { ProfilePage } from "../../../../client/profile";
import { peoplePage, profileOf } from "../../../../server/people";

type Props = { params: Promise<{ login: string }> };

/** R7F-21: "Rui Costa (@rui) · Clubroom", as the page names itself in the browser. */
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const person = (await profileOf((await params).login))?.person;
  return { title: person?.login ? `${profileTitle(person.displayName, person.login)} · Clubroom` : "Profile · Clubroom" };
}

function profileTitle(name: string | undefined, login: string) {
  return name && name !== login ? `${name} (@${login})` : `@${login}`;
}

export default async function Page({ params }: Props) {
  return <HydrationBoundary state={await peoplePage("profile", await params)}><ProfilePage /></HydrationBoundary>;
}
