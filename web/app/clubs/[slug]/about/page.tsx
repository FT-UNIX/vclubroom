import { HydrationBoundary } from "../../../../query/HydrationBoundary";
import type { Metadata } from "next";
import { notFound, permanentRedirect } from "next/navigation";
import { PublicClubProfilePage } from "../../../../client/club-profile";
import { excerpt, pageMetadata } from "../../../../server/metadata";
import { clubProfile } from "../../../../server/clubs";
import { isolate } from "@/shared/lib/bidi";

type Props = { params: Promise<{ slug: string }> };

/** Search results and share previews: "Chess Club · Clubroom", the description's first 160 characters (NX-4). */
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { club } = await clubProfile((await params).slug);
  if (!club) return pageMetadata("Club isn't available", "There's no public club at this address.");
  return pageMetadata(club.name ?? "Club", excerpt(club.description) || club.tagline || `${isolate(club.name)} on Clubroom.`, { ownImage: true });
}

/**
 * /clubs/:slug/about (E43-S04): the profile comes with the HTML. A club that isn't public gets the 404 page with a real
 * 404 status (not-found.tsx, NX-3); an old address redirects to the current one (E04-S05) on the server.
 */
export default async function Page({ params }: Props) {
  const { slug } = await params;
  const { data, club } = await clubProfile(slug);
  if (data?.notFound) notFound();
  if (club?.slug && club.slug !== slug) permanentRedirect(`/clubs/${club.slug}/about`);
  return <HydrationBoundary state={data?.state}><PublicClubProfilePage /></HydrationBoundary>;
}
