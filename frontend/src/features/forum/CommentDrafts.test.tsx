import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { api } from "@/shared/api/client";
import { setSignedInAs } from "@/shared/lib/signedInAs";
import { CommunityComposer } from "@/features/community/CommunityComposer";
import type { Post } from "./api";
import { Comments } from "./Comments";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn() } }));
vi.mock("@/shared/realtime/RealtimeProvider", () => ({ useTopic: () => {} }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
vi.mock("@/features/media", () => ({ MediaPicker: () => null, MediaView: () => null }));

const now = new Date().toISOString();
const thread = [{ id: "c1", postId: "p1", author: { displayName: "Ada" }, body: "For: it is sweet", createdAt: now }];
const post: Post = { id: "p1", channelId: "ch1", commentCount: 1, readOnly: false };

function renderThread() {
  vi.mocked(api.GET).mockImplementation(((path: string) =>
    Promise.resolve({ data: path === "/api/reactions" ? [] : { items: thread, nextCursor: null } })) as never);
  vi.mocked(api.POST).mockResolvedValue({ data: { id: "new" } } as never);
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><Comments post={post} /></QueryClientProvider>);
}
const replyBox = () => screen.getByRole("textbox", { name: "Write a reply" }) as HTMLTextAreaElement;

beforeEach(() => setSignedInAs("u1"));
afterEach(() => { cleanup(); vi.clearAllMocks(); sessionStorage.clear(); setSignedInAs(undefined); });

describe("reply and quote drafts (FUB-1, #1359 review)", () => {
  it("a reply sent from a box that's gone by the answer still clears its draft (the hook does it)", async () => {
    let answer: (value: unknown) => void = () => {};
    renderThread();
    vi.mocked(api.POST).mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }) as never);
    fireEvent.click(await screen.findByRole("button", { name: "Reply" }));
    fireEvent.change(replyBox(), { target: { value: "Agreed" } });
    fireEvent.click(screen.getByRole("button", { name: "Send reply" }));
    cleanup();                                                              // left the page mid-send
    await act(async () => { answer({ data: { id: "new" } }); });
    expect(Object.values(sessionStorage)).not.toContain("Agreed");
  });

  it("a sent reply's draft is gone: Reply again on the same comment opens an empty box", async () => {
    renderThread();
    fireEvent.click(await screen.findByRole("button", { name: "Reply" }));
    fireEvent.change(replyBox(), { target: { value: "Agreed" } });
    fireEvent.click(screen.getByRole("button", { name: "Send reply" }));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Write a reply" })).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    expect(replyBox().value).toBe("");
  });

  it("Cancel discards the reply with Undo, which opens it again with the text; an empty box just closes", async () => {
    renderThread();
    fireEvent.click(await screen.findByRole("button", { name: "Reply" }));
    fireEvent.change(replyBox(), { target: { value: "Half a reply" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("textbox", { name: "Write a reply" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Reply" }));   // PT-6: back where it opened
    expect(toast).toHaveBeenCalledWith("Reply discarded.", expect.objectContaining({ action: expect.objectContaining({ label: "Undo" }) }));
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    expect(replyBox().value).toBe("");                                       // discarded, not just hidden
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(toast).toHaveBeenCalledTimes(1);                                  // empty: no toast

    const undo = (vi.mocked(toast).mock.calls[0]![1] as unknown as { action: { onClick: () => void } }).action;
    act(() => undo.onClick());
    expect(replyBox().value).toBe("Half a reply");
  });

  it("a sent quote's draft is gone though its box closes before its own effect runs", async () => {
    vi.mocked(api.POST).mockResolvedValue({ data: { id: "q1" } } as never);
    function Quote() {
      const [open, setOpen] = useOpen();
      return open ? <CommunityComposer quoteOf="p9" onDone={() => setOpen(false)} /> : <button onClick={() => setOpen(true)}>Quote</button>;
    }
    render(<QueryClientProvider client={new QueryClient()}><Quote /></QueryClientProvider>);
    fireEvent.change(screen.getByRole("textbox", { name: "Write a post" }), { target: { value: "So true" } });
    fireEvent.click(screen.getByRole("button", { name: "Quote" }));
    await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Quote" }));
    expect((screen.getByRole("textbox", { name: "Write a post" }) as HTMLTextAreaElement).value).toBe("");
  });
});

function useOpen() { return useState(true); }
