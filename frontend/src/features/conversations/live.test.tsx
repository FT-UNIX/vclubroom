import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useTopic } from "@/shared/realtime/RealtimeProvider";
import { conversationKeys, type DirectMessage, useConversationsLive } from "./api";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn() } }));
vi.mock("@/shared/realtime/RealtimeProvider", () => ({ useTopic: vi.fn() }));

function Live() {
  useConversationsLive();
  return null;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("useConversationsLive (E27-S02)", () => {
  it("listens on my own queue, appends new messages once, and replaces edited or deleted ones in place", () => {
    const client = new QueryClient();
    const m = (id: number, body: string, deleted = false): DirectMessage => ({ id, conversationId: "c1", body, deleted });
    client.setQueryData(conversationKeys.messages("c1"), { pages: [[m(1, "one"), m(2, "two")]], pageParams: [0] });
    render(<QueryClientProvider client={client}><Live /></QueryClientProvider>);

    const [destination, handler] = vi.mocked(useTopic).mock.calls[0];
    expect(destination).toBe("/user/queue/conversations");
    const push = handler as (e: { type: string; payload: DirectMessage; sentAt: string }) => void;
    push({ type: "message.created", payload: m(3, "three"), sentAt: "" });
    push({ type: "message.created", payload: m(3, "three"), sentAt: "" });          // my own echo: once only
    push({ type: "message.deleted", payload: m(2, "", true), sentAt: "" });

    const data = client.getQueryData<{ pages: DirectMessage[][] }>(conversationKeys.messages("c1"));
    expect(data?.pages[0].map((x) => [x.id, x.deleted])).toEqual([[1, false], [2, true], [3, false]]);
  });

  it("asks again for the open thread once listening, for messages sent before the subscription (#1084)", () => {
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    render(<QueryClientProvider client={client}><Live /></QueryClientProvider>);

    const options = vi.mocked(useTopic).mock.calls[0][2] as { resync: () => void };
    options.resync();

    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["conversations", "messages"] });
    expect(conversationKeys.messages("c1").slice(0, 2)).toEqual(["conversations", "messages"]);   // a prefix of each thread's key
  });
});
