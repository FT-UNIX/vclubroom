import "server-only";
import { cache } from "react";
import { communityKeys } from "@/features/community/keys";
import { conversationKeys } from "@/features/conversations/keys";
import { friendKeys } from "@/features/friends/keys";
import { profileKeys } from "@/features/profiles/keys";
import { friendRequestsKey } from "@/shared/api/friendRequestsKey";
import { serverApi } from "./api";
import { answered, type Prefetch, prefetch } from "./prefetch";

type Profile = { person?: { displayName?: string; login?: string } };

/** A profile, asked once per request for its metadata and its page (R7F-21). Undefined when the API refuses it. */
export const profileOf = cache(async (login: string): Promise<Profile | undefined> => {
  try {
    const api = await serverApi();
    return answered((await api.GET("/api/users/by-login/{login}/profile", { params: { path: { login } } })).data) as Profile | undefined;
  } catch {
    return undefined;
  }
});

/**
 * The first queries of the people pages (E43-S06): Community, a thread, Messages, a conversation, People and a
 * profile, asked on the server as the visitor and hydrated (D2). Not a conversation's messages: they're live (the
 * realtime topic), paged from the newest, and keep the reading position, so they load in the browser as before.
 */
const QUERIES = {
  community: (): Prefetch[] => [
    [communityKeys.topics, async (api) => answered((await api.GET("/api/community/topics")).data)],
    // Every topic, everyone (CommunityTab's first view): an infinite query's first page
    [communityKeys.posts("", false), async (api) => ({ pages: [answered((await api.GET("/api/community/posts", { params: { query: {} } })).data)], pageParams: [undefined] })],
  ],
  thread: ({ postId }: { postId: string }): Prefetch[] => [
    [communityKeys.thread(postId), async (api) => answered((await api.GET("/api/community/posts/{postId}", { params: { path: { postId } } })).data)],
  ],
  messages: (): Prefetch[] => [
    [conversationKeys.list, async (api) => answered((await api.GET("/api/conversations")).data)],
  ],
  conversation: ({ id }: { id: string }): Prefetch[] => [
    [conversationKeys.one(id), async (api) => answered((await api.GET("/api/conversations/{conversationId}", { params: { path: { conversationId: id } } })).data)],
  ],
  people: (): Prefetch[] => [
    [friendKeys.list, async (api) => answered((await api.GET("/api/me/friends")).data)],
    [friendRequestsKey, async (api) => answered((await api.GET("/api/me/friend-requests")).data)],
  ],
  profile: ({ login }: { login: string }): Prefetch[] => [
    [profileKeys.byLogin(login), () => profileOf(login)],   // undefined (refused) leaves it to the browser
  ],
};

type Queries = typeof QUERIES;

/** A people page's first queries, for its HydrationBoundary. A query the API refuses is left to the page's hook. */
export async function peoplePage<K extends keyof Queries>(page: K, params: Parameters<Queries[K]>[0]) {
  return prefetch((QUERIES[page] as (params: Parameters<Queries[K]>[0]) => Prefetch[])(params));
}
