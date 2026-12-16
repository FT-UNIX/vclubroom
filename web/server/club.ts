import "server-only";
import { permanentRedirect } from "next/navigation";
import { cache } from "react";
import { headers } from "next/headers";
import { calendarKeys, upcomingRange } from "@/features/calendar/keys";
import type { Club } from "@/features/clubs";
import { clubKeys } from "@/features/clubs/keys";
import { emojiKeys } from "@/features/emoji/keys";
import { forumKeys } from "@/features/forum/keys";
import { goalKeys } from "@/features/goals/keys";
import { membershipKeys } from "@/features/membership/keys";
import { spaceKeys } from "@/features/spaces/keys";
import { PATH_HEADER } from "../proxy";
import { serverApi } from "./api";
import { ownAddress } from "./club-exists";
import { answered, type Prefetch, prefetch } from "./prefetch";

/** The club of a /c/:slug request, asked once for its metadata and its frame. Undefined when the API refuses it. */
export const clubOf = cache(async (slug: string): Promise<Club | undefined> => {
  const api = await serverApi();
  try {
    const club = answered((await api.GET("/api/clubs/{idOrSlug}", { params: { path: { idOrSlug: slug } } })).data) as Club;
    if (club?.slug === slug) ownAddress(slug);          // its own address: the proxy's next check needs no request (#821)
    return club;
  } catch {
    return undefined;
  }
});

/**
 * What every /c/:slug page's frame needs (ClubLayout, E43-S05): the club, my membership, its member count, its
 * spaces (the sidebar) and its custom emoji. An old address goes to the club's current one with a 308, keeping the rest of the path, as
 * ClubLayout did in the browser (E04-S05). A club the API refuses (404, not approved yet) seeds nothing: ClubLayout
 * shows its "This page isn't available.".
 */
export async function clubFrame(slug: string) {
  const club = await clubOf(slug);
  if (!club) return undefined;
  if (club.slug && club.slug !== slug) {
    const asked = (await headers()).get(PATH_HEADER) ?? `/c/${slug}`;
    permanentRedirect(asked.replace(`/c/${slug}`, `/c/${club.slug}`));
  }
  const clubId = club.id ?? "";
  return prefetch([
    [clubKeys.detail(slug), async () => club],
    [membershipKeys.me(clubId), async (api) => answered((await api.GET("/api/clubs/{clubId}/membership/me", { params: { path: { clubId } } })).data)],
    [membershipKeys.summary(clubId), async (api) => answered((await api.GET("/api/clubs/{clubId}/member-summary", { params: { path: { clubId } } })).data)],
    [spaceKeys.ofClub(clubId), async (api) => answered((await api.GET("/api/clubs/{clubId}/spaces", { params: { path: { clubId } } })).data)],
    // The frame's CustomEmojiProvider reads them, and so does Settings > Emoji: from the server, or the frame's own fetch
    // can land before that page hydrates and draw a list where the server sent its skeleton (#418, E59-S12). Refused
    // (not a member: 403) leaves it to the browser, as before.
    [emojiKeys.set(clubId), async (api) => answered((await api.GET("/api/clubs/{clubId}/emoji", { params: { path: { clubId } } })).data)],
  ]);
}

/** An infinite query's first page, as useInfiniteQuery keeps it. */
const firstPage = <T,>(page: T, param: unknown) => ({ pages: [page], pageParams: [param] });

/**
 * The first queries of a club's pages (E43-S05), on top of the frame's: what each shows above the fold. Not the
 * events tab (its weeks come from the browser's clock and time zone) nor a channel's messages (live, with the
 * reading position): those still load in the browser.
 */
const PAGE_QUERIES = {
  home: (club: Club): Prefetch[] => {
    const clubId = club.id ?? "";
    const range = upcomingRange();
    return [
      [forumKeys.feed(clubId, null), async (api) => firstPage(answered((await api.GET("/api/clubs/{clubId}/feed", {
        params: { path: { clubId }, query: { limit: 20 } } })).data), undefined)],
      [calendarKeys.club(clubId, range), async (api) => answered((await api.GET("/api/clubs/{clubId}/events", {
        params: { path: { clubId }, query: range } })).data)],
      [goalKeys.club(clubId, false), async (api) => answered((await api.GET("/api/clubs/{clubId}/goals", {
        params: { path: { clubId }, query: { archived: false } } })).data)],
      [spaceKeys.busy(clubId), async (api) => answered((await api.GET("/api/clubs/{clubId}/busy", { params: { path: { clubId } } })).data)],
    ];
  },
  goals: (club: Club): Prefetch[] => {
    const clubId = club.id ?? "";
    return [[goalKeys.club(clubId, false), async (api) => answered((await api.GET("/api/clubs/{clubId}/goals", {
      params: { path: { clubId }, query: { archived: false } } })).data)]];
  },
  members: (club: Club): Prefetch[] => {
    const clubId = club.id ?? "";
    return [[membershipKeys.members(clubId, ""), async (api) => firstPage(answered((await api.GET("/api/clubs/{clubId}/members", {
      params: { path: { clubId }, query: { page: 0, size: 50 } } })).data), 0)]];
  },
} satisfies Record<string, (club: Club) => Prefetch[]>;

/** A club page's own first queries, for its HydrationBoundary; nothing when the club can't be read. */
export async function clubPage(slug: string, page: keyof typeof PAGE_QUERIES) {
  const club = await clubOf(slug);
  return club ? prefetch(PAGE_QUERIES[page](club)) : undefined;
}
