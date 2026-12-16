import type { ComponentType } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
// eslint-disable-next-line no-restricted-imports -- the two copies are compared word for word, below the forum's public API
import * as forum from "@/features/forum/FeedParts";
import * as community from "./feedParts";

afterEach(cleanup);

type Parts = {
  NewPostsButton: ComponentType<{ count: number; onShow: () => void }>;
  PostsLoading: ComponentType;
  FeedEnd: ComponentType<{ hasNextPage: boolean; loading: boolean; onMore: () => void; any: boolean }>;
};

/** Everything the parts say, as one string per state. */
function words({ NewPostsButton, PostsLoading, FeedEnd }: Parts): string[] {
  const said = (ui: React.ReactNode) => { const { container } = render(<>{ui}</>); const text = container.textContent ?? ""; cleanup(); return text; };
  return [
    said(<NewPostsButton count={1} onShow={() => {}} />),
    said(<NewPostsButton count={3} onShow={() => {}} />),
    said(<PostsLoading />),
    said(<FeedEnd hasNextPage loading={false} onMore={() => {}} any />),
    said(<FeedEnd hasNextPage loading onMore={() => {}} any />),
    said(<FeedEnd hasNextPage={false} loading={false} onMore={() => {}} any />),
  ];
}

describe("the feed parts' copies (#1505)", () => {
  it("say the same in the forum and in Community, so a wording change can't reach only one feed", () => {
    const forumWords = words(forum);
    expect(forumWords).toEqual(["1 new post", "3 new posts", "Loading posts…", "Show older posts", "Loading…", "You're all caught up."]);
    expect(words(community)).toEqual(forumWords);
  });
});
