import { Button } from "@/shared/ui/button";
import { Skeleton } from "@/shared/ui/skeleton";

/*
 * CH-1..CH-3 (#1505, PT-18): the parts of a paged post feed. Community keeps the same in its own feedParts.tsx: one
 * module shared by the two features split Community's first-download chunk (+1.2 KB, measured), more than the copy.
 */

/**
 * CH-1 (#1505, PT-18): others' new posts wait behind this, so nothing moves under the reader; pressing it shows them,
 * at the top. Polite: arriving isn't urgent. FC-1: a pill pinned under the top bar, over the list and out of its flow
 * (the region has no height), so it never pushes what's being read and a reader further down sees it too.
 */
export function NewPostsButton({ count, onShow }: { count: number; onShow: () => void }) {
  return (
    <div role="status" className="sticky top-[calc(var(--header-offset,0px)+0.5rem)] z-20 flex h-0 justify-center overflow-visible">
      {/* DP-2 (#1822): a shadow can't show in dark, so there the pill is a lighter surface with a light edge,
          lighter still on hover (secondary, accent and muted are one colour in dark) */}
      {count > 0 && (
        <Button variant="outline" size="sm" onClick={onShow}
                className="rounded-full bg-background shadow-md dark:border-foreground/60 dark:bg-secondary dark:shadow-none dark:hover:bg-input/50">
          {count === 1 ? "1 new post" : `${count} new posts`}
        </Button>
      )}
    </div>
  );
}

/**
 * CH-1 (#1505): after "N new posts", the newest post (the first in the list marked data-feed-posts) takes focus, which
 * scrolls it into view at the top. Waits a frame for the list to show it.
 */
export function focusNewestPost() {
  requestAnimationFrame(() => {
    const list = document.querySelector<HTMLElement>("[data-feed-posts]");
    const first = list?.querySelector<HTMLElement>("[id^='post-']") ?? list?.querySelector<HTMLElement>(":scope > li");
    if (!first) return;
    if (!first.hasAttribute("tabindex")) first.setAttribute("tabindex", "-1");
    first.focus();
  });
}

/** CH-2 (#1505): the skeleton says what it waits for, to screen readers too. */
export function PostsLoading() {
  return (
    <div className="space-y-4">
      <p role="status" className="sr-only">Loading posts…</p>
      <div className="space-y-4" aria-hidden="true">{[0, 1].map((i) => <Skeleton key={i} className="h-40" />)}</div>
    </div>
  );
}

/** CH-3 (#1505, PT-18): "Show older posts" while there are some (busy, never disabled), then "You're all caught up." */
export function FeedEnd({ hasNextPage, loading, onMore, any }: { hasNextPage: boolean; loading: boolean; onMore: () => void; any: boolean }) {
  if (!hasNextPage) return any ? <p className="text-center text-sm text-muted-foreground">You're all caught up.</p> : null;
  return (
    <div className="flex justify-center">
      <Button variant="outline" aria-disabled={loading || undefined} busy={loading} onClick={() => { if (!loading) onMore(); }}>
        {loading ? "Loading…" : "Show older posts"}
      </Button>
    </div>
  );
}
