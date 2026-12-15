import { HydrationBoundary } from "../../../../query/HydrationBoundary";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { OutletProvider } from "@/shared/navigation";
import { ClubLayout } from "../../../../client/club-layout";
import { clubFrame, clubOf } from "../../../../server/club";
import { isolate } from "@/shared/lib/bidi";

type Props = { children: ReactNode; params: Promise<{ slug: string }> };

/** Until the page names itself in the browser (usePageTitle: "Events · Chess Club · Clubroom"), the club's name. */
export async function generateMetadata({ params }: Pick<Props, "params">): Promise<Metadata> {
  const club = await clubOf((await params).slug);
  return { title: club?.name ? `${isolate(club.name)} · Clubroom` : "Club · Clubroom" };
}

/**
 * Every /c/:slug page (E43-S05): the club's frame, ClubLayout, with the page in its <Outlet />. Its data comes from
 * the server (server/club.ts), so the header, tabs and channel list render at once, not after a spinner.
 */
export default async function Layout({ children, params }: Props) {
  const state = await clubFrame((await params).slug);
  return (
    <HydrationBoundary state={state}>
      <OutletProvider outlet={children}><ClubLayout /></OutletProvider>
    </HydrationBoundary>
  );
}
