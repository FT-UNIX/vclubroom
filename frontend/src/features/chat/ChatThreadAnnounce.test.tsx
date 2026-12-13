import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/shared/api/client";
import { TestRouter } from "@/shared/navigation/testing";
import { ChatThread, type ThreadMessage } from "./ChatThread";

vi.mock("@/shared/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn() } }));
Element.prototype.scrollIntoView = vi.fn();
afterEach(cleanup);

const me = { id: "0b8f4c6e-1111-4c2a-9d3e-000000000001", login: "rui", displayName: "Rui" };
const ana = { id: "0b8f4c6e-2222-4c2a-9d3e-000000000002", login: "ana", displayName: "Ana Silva" };
const people = [me, ana];
const at = (id: number, author: typeof me, body: string): ThreadMessage => ({ id, author, body, createdAt: "2026-12-13T10:00:00Z", mentions: people });

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
afterEach(() => client.clear());

function Thread({ messages }: { messages: ThreadMessage[] }) {
  return (
    <QueryClientProvider client={client}>
      <TestRouter url="/messages/c1">
        <ChatThread label="Conversation: Ana Silva" me={me} messages={messages} resetKey="c1" announceWhere="from Ana Silva"
                    older={{ has: false, loading: false, load: () => undefined }} empty={<p>No messages yet</p>} />
      </TestRouter>
    </QueryClientProvider>
  );
}

describe("a DM's announcements (AO-3, #1223)", () => {
  it("reads others' new messages with @names, never on opening, my own, or older pages", () => {
    const view = render(<Thread messages={[at(10, ana, "hi")]} />);
    const live = document.querySelector('[aria-live="polite"]')!;
    expect(live.textContent).toBe("");                                                    // opening reads nothing
    view.rerender(<Thread messages={[at(10, ana, "hi"), at(11, ana, "Sure <@0b8f4c6e-1111-4c2a-9d3e-000000000001>, see you at 18:00.")]} />);
    expect(live.textContent).toBe("Ana Silva: Sure @rui, see you at 18:00.");
    view.rerender(<Thread messages={[at(10, ana, "hi"), at(11, ana, "Sure <@0b8f4c6e-1111-4c2a-9d3e-000000000001>, see you at 18:00."), at(12, me, "great")]} />);
    expect(live.textContent).toBe("Ana Silva: Sure @rui, see you at 18:00.");            // not mine
    view.rerender(<Thread messages={[at(5, ana, "older"), at(10, ana, "hi"), at(11, ana, "Sure <@0b8f4c6e-1111-4c2a-9d3e-000000000001>, see you at 18:00."), at(12, me, "great")]} />);
    expect(live.textContent).toBe("Ana Silva: Sure @rui, see you at 18:00.");            // an older page
  });

  it("never reads or counts someone I blocked (F375-1)", async () => {
    const pest = { id: "0b8f4c6e-3333-4c2a-9d3e-000000000003", login: "pest", displayName: "Pest" };
    vi.mocked(api.GET).mockImplementation(((path: string) => Promise.resolve({ data: path === "/api/me/blocks" ? [{ person: { id: pest.id } }] : [] })) as never);
    const view = render(<Thread messages={[at(10, ana, "hi")]} />);
    await waitFor(() => expect(client.getQueryData(["me", "blocks"])).toBeTruthy());     // the block list has loaded
    const live = document.querySelector('[aria-live="polite"]')!;
    view.rerender(<Thread messages={[at(10, ana, "hi"), { ...at(11, pest, "buy now"), mentions: [...people, pest] }]} />);
    expect(live.textContent).toBe("");
    view.rerender(<Thread messages={[at(10, ana, "hi"), at(11, pest, "buy now"), at(12, ana, "ok")]} />);
    expect(live.textContent).toBe("Ana Silva: ok");
    vi.mocked(api.GET).mockReset();
  });

  it("reads a message with no text and no files as sent a message (F375-2)", () => {
    const view = render(<Thread messages={[at(10, ana, "hi")]} />);
    view.rerender(<Thread messages={[at(10, ana, "hi"), at(11, ana, "")]} />);
    expect(document.querySelector('[aria-live="polite"]')!.textContent).toBe("Ana Silva sent a message");
  });
});
