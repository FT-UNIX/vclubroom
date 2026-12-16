import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import type { CommunityPage, CommunityPost } from "./api";
import { communityKeys as keys } from "./keys";

/*
 * CH-1 (#1505): Community's lists changed in place after my own post, reply or delete, never read again. Loaded on first
 * use: nothing of it is needed for the list's first screen (the size budget).
 */

/** CH-1: my new post on top of every loaded list it belongs in (Everything and its topic; not Following). */
export function insertOwnPost(queryClient: QueryClient, post: CommunityPost) {
  for (const [key, data] of queryClient.getQueriesData<InfiniteData<CommunityPage>>({ queryKey: [...keys.all, "posts"] })) {
    const [, , topic, following] = key as readonly unknown[];
    if (following || (topic && topic !== post.topic?.slug) || !data?.pages.length) continue;
    if (data.pages.some((page) => page?.items?.some((item) => item.id === post.id))) continue;
    const [first, ...rest] = data.pages;
    queryClient.setQueryData<InfiniteData<CommunityPage>>(key, { ...data, pages: [{ ...first, items: [post, ...(first?.items ?? [])] }, ...rest] });
  }
}

/** Changes or removes one post wherever the loaded lists show it, the rest staying put. */
export function changeCachedPost(queryClient: QueryClient, id: string, change: (post: CommunityPost) => CommunityPost | null) {
  queryClient.setQueriesData<InfiniteData<CommunityPage>>({ queryKey: [...keys.all, "posts"] }, (data) => data && {
    ...data,
    pages: data.pages.map((page) => page && ({ ...page, items: page.items?.flatMap((item) => item.id === id ? [change(item)].filter((p): p is CommunityPost => !!p) : [item]) })),
  });
}
