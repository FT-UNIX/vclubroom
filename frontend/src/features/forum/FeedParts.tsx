import { Button } from "@/shared/ui/button";
import { Skeleton } from "@/shared/ui/skeleton";

/**
 * CH-1 (#1505, PT-18): others' new posts wait behind this, so nothing moves under the reader; pressing it shows them,
 * at the top. Polite: arriving isn't urgent.
 */
export function NewPostsButton({ count, onShow }: { count: number; onShow: () => void }) {
  return (
    <div className="flex justify-center" role="status">
      {count > 0 && (
        <Button variant="outline" size="sm" onClick={onShow}>{count === 1 ? "1 new post" : `${count} new posts`}</Button>
      )}
    </div>
  );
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
