import { Button } from "@/shared/ui/button";

/*
 * CH-1 (#1505) for Community, as the forum's FeedParts: its own copy, so the two features share no new module (a shared
 * one split Community's first-download chunk and cost more than these few lines).
 */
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
