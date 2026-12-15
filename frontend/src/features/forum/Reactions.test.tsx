import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { useChannelPosts } from "./api";
import { Reactions } from "./Reactions";
import { ApiError } from "@/shared/api/errors";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), PUT: vi.fn(), DELETE: vi.fn() } }));
vi.mock("emoji-picker-react", () => ({ default: ({ onEmojiClick }: { onEmojiClick: (d: { emoji: string }) => void }) =>
  <button type="button" onClick={() => onEmojiClick({ emoji: "🦆" })}>Picker duck</button> }));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

const options = [{ code: "thumbs_up", emoji: "👍" }, { code: "heart", emoji: "❤️" }, { code: "party", emoji: "🎉" }];

/** Like PostCard: the bar shows the post as it is in the channel's cached pages, so optimistic changes show up. */
function Harness({ readOnly = false }: { readOnly?: boolean }) {
  const post = useChannelPosts("ch1", null).data?.pages[0]?.items?.[0];
  return post ? (
    <Reactions target={{ kind: "post", id: "p1", channelId: "ch1" }} counts={post.reactionCounts}
      mine={post.myReactions} readOnly={readOnly} />
  ) : null;
}

function renderBar(readOnly = false) {
  vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({
    data: path === "/api/reactions" ? options
      : { items: [{ id: "p1", reactionCounts: { "🎉": 2, "❤️": 1 }, myReactions: ["🎉"] }], nextCursor: null },
  })) as never);
  render(<QueryClientProvider client={new QueryClient()}><Harness readOnly={readOnly} /></QueryClientProvider>);
}

/** A server answer the test releases when it wants, to look at the optimistic state first. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

// The first lookup waits for two queries; a cold test worker can take over the default second for that.
const chip = (name: RegExp) => screen.findByRole("button", { name }, { timeout: 3000 });

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Reactions (E32-S04: any emoji)", () => {
  it("shows the emoji used, with mine pressed", async () => {
    renderBar();
    const party = await chip(/🎉/);
    expect(party.textContent).toContain("2");
    expect(party.getAttribute("aria-pressed")).toBe("true");
    expect((await chip(/❤️/)).getAttribute("aria-pressed")).toBe("false");
  });

  it("removes mine at once, then keeps what the server says", async () => {
    const answer = deferred<object>();
    vi.mocked(api.DELETE).mockReturnValue(answer.promise as never);
    renderBar();

    fireEvent.click(await chip(/🎉/));
    await waitFor(async () => expect((await chip(/🎉/)).textContent).toContain("1"));            // before the server answers
    expect((await chip(/🎉/)).getAttribute("aria-pressed")).toBe("false");
    expect(api.DELETE).toHaveBeenCalledWith("/api/posts/{postId}/reactions/{code}", { params: { path: { postId: "p1", code: "🎉" } } });

    answer.resolve({ data: { counts: { "🎉": 3, "❤️": 1 }, mine: [] } });                        // someone else reacted meanwhile
    await waitFor(async () => expect((await chip(/🎉/)).textContent).toContain("3"));
  });

  it("rolls back when the server refuses", async () => {
    const answer = deferred<object>();
    vi.mocked(api.PUT).mockReturnValue(answer.promise as never);
    renderBar();

    fireEvent.click(await chip(/❤️/));
    await waitFor(async () => expect((await chip(/❤️/)).textContent).toContain("2"));
    answer.reject(new ApiError(409, { status: 409, code: "HISTORY_READ_ONLY", detail: "Posts from previous eras are read-only." }));

    await waitFor(async () => expect((await chip(/❤️/)).textContent).toContain("1"));
    expect(toast.error).toHaveBeenCalledWith("Posts from previous eras are read-only.", expect.anything());
  });

  it("adds a quick pick, or any emoji from the full picker", async () => {
    vi.mocked(api.PUT).mockResolvedValue({ data: { counts: { "🎉": 2, "❤️": 1, "👍": 1 }, mine: ["🎉", "👍"] } } as never);
    renderBar();

    fireEvent.click(await screen.findByRole("button", { name: "Add a reaction" }));
    // TL-10: the picker floats at the end of the page, so no chat frame or scrolling list cuts it
    expect((await screen.findByRole("dialog", { name: "Pick a reaction" })).parentElement).toBe(document.body);
    fireEvent.click(await screen.findByRole("button", { name: "React with 👍" }));
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/posts/{postId}/reactions/{code}", { params: { path: { postId: "p1", code: "👍" } } }));

    fireEvent.click(screen.getByRole("button", { name: "Add a reaction" }));
    fireEvent.click(screen.getByRole("button", { name: "More…" }));
    fireEvent.click(await screen.findByRole("button", { name: "Picker duck" }));
    await waitFor(() => expect(api.PUT).toHaveBeenCalledWith("/api/posts/{postId}/reactions/{code}", { params: { path: { postId: "p1", code: "🦆" } } }));
  });

  it("closes the picker on a tap elsewhere (pointerdown, iOS) and on Escape without closing what's under it (PT-33)", async () => {
    renderBar();
    fireEvent.click(await screen.findByRole("button", { name: "Add a reaction" }));
    expect(await screen.findByRole("dialog", { name: "Pick a reaction" })).toBeTruthy();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("dialog", { name: "Pick a reaction" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add a reaction" }));
    const under = vi.fn();
    document.addEventListener("keydown", under);
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Pick a reaction" }), { key: "Escape" });
    document.removeEventListener("keydown", under);
    expect(screen.queryByRole("dialog", { name: "Pick a reaction" })).toBeNull();
    expect(under).not.toHaveBeenCalled();
  });

  it("only shows the counts on a read-only post", async () => {
    renderBar(true);
    expect(((await chip(/🎉/)) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Add a reaction" })).toBeNull();
  });
});
